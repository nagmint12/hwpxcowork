//! 표를 소유한 문단의 진입·컨트롤 순회·후처리 조정.
//! 개별 경로의 조회/배치 담당자를 순서대로 연결하며 새 조판 규칙은 정의하지 않는다.

use super::super::{controls, notes, TypesetEngine, TypesetState};
use super::object_place;
use crate::model::{control::Control, paragraph::Paragraph};
use crate::renderer::{
    composer::ComposedParagraph, float_placement::FloatLaneSet, height_measurer::MeasuredTable,
    style_resolver::ResolvedStyleSet,
};

pub(in crate::renderer::typeset) struct TableParagraphInput<'a> {
    pub para_idx: usize,
    pub para: &'a Paragraph,
    pub composed: Option<&'a ComposedParagraph>,
    pub next_para: Option<&'a Paragraph>,
    pub styles: &'a ResolvedStyleSet,
    pub measured_tables: &'a [MeasuredTable],
    pub paragraphs_all: &'a [Paragraph],
    pub composed_all: &'a [ComposedParagraph],
}

pub(in crate::renderer::typeset) fn place(
    engine: &TypesetEngine,
    st: &mut TypesetState,
    input: TableParagraphInput<'_>,
) {
    match place_with_storage(engine, st, input, &crate::storage::Unbounded) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(in crate::renderer::typeset) fn place_with_storage<S: crate::storage::Storage>(
    engine: &TypesetEngine,
    st: &mut TypesetState,
    input: TableParagraphInput<'_>,
    storage: &S,
) -> Result<(), S::Error> {
    let TableParagraphInput {
        para_idx,
        para,
        composed,
        next_para,
        styles,
        measured_tables,
        paragraphs_all,
        composed_all,
    } = input;
    st.trace_table_paragraph_entry(para_idx);
    // [hwpx-cowork] 2026-11-27 개체 조각 1: 개체 결정 단일 진입(`object_place`). 표가 든 글 문단도 줄 고리 차례
    // (개체를 놓고 줄을 다시 나눔) — 글 문단 계획과 같은 길.
    // [hwpx-cowork] 2026-11-27 개체: 진입이 낸 경계(까닭 하나)를 순차 고리 진입까지 들고 간다.
    let mut handed: Option<object_place::Boundary> = None;
    match object_place::place_paragraph_objects(
        engine,
        st,
        para_idx,
        para,
        styles,
        measured_tables,
        paragraphs_all,
        storage,
    )? {
        object_place::Verdict::Placed => return Ok(()),
        object_place::Verdict::Boundary(site) => handed = Some(site),
        object_place::Verdict::NotThisEntry => {}
    }
    // [#2322] 자리차지 float(양수 v_off) 표가 만든 배타 영역을 표 문단 경로도
    // 소비한다 — 종전에는 텍스트 경로(typeset_paragraph)만 소비해, 후속 표
    // 문단의 블록 표 fit 이 존 위에 겹쳐 배치됐다 (19439117: 870px 서식 표
    // 존 [31..902] 위에 866px 표가 y≈36 에 통배치 → 1쪽, 한글 2쪽).
    let host_col_w = st.prepare_table_paragraph_column(para_idx);
    if st.place_mixed_host_line(para_idx, para, styles, measured_tables, engine.dpi) {
        // [hwpx-cowork] 2026-11-27 개체: 앞 진입이 낸 경계를 옛 길(줄 조각 혼합 줄)이 받아 놓아도 그 까닭 한 줄.
        object_place::record_handed(st, para_idx, handed);
        return Ok(());
    }
    // [hwpx-cowork] 2026-11-27 개체 조각 1: 줄이 놓는 개체(TAC 표)의 줄 계획 결정(`object_place::place_line_rows`).
    match object_place::place_line_rows(
        engine,
        st,
        para_idx,
        para,
        styles,
        measured_tables,
        storage,
    )? {
        object_place::Verdict::Placed => return Ok(()),
        object_place::Verdict::Boundary(site) => handed = Some(site),
        object_place::Verdict::NotThisEntry => {}
    }
    let mut fmt = engine.format_paragraph_for_flow_with_storage(
        para,
        composed,
        styles,
        Some(host_col_w),
        styles.hwp3_variant,
        false,
        storage,
    )?;
    // [hwpx-cowork] 2026-11-26 R8fix-2: 빈 앵커 줄이 앞 계산 빈 호스트의 띠에 걸리면 띠 아래.
    st.push_empty_anchor_line_below_computed_bands(para_idx, para, &fmt);
    // 문서의 다른 개체를 편집해도 이 호스트의 저장 줄과 현재 표 프레임은 유효할 수 있다.
    // 계획이 현재 측정 높이와 앞뒤 저장 원점을 검증하므로 문서 전체 편집 플래그로 거절하지 않는다.
    let stored_body_wide_host = st
        .profile
        .hwp5_container()
        .then(|| st.stored_body_wide_host_frame())
        .flatten()
        .and_then(|(body, page_height)| {
            crate::renderer::inline_flow::plan_stored_body_wide_host(
                para,
                next_para?,
                styles,
                &body,
                page_height,
                engine.dpi,
                para_idx,
                measured_tables,
            )
        });

    if let Some(plan) = crate::renderer::inline_flow::plan_square_table_host(
        para,
        para_idx,
        styles,
        measured_tables,
        host_col_w,
        engine.dpi,
    ) {
        if let Some(origin) = super::square_host_frame::stored_host_origin(
            st,
            para_idx,
            paragraphs_all,
            composed_all,
            engine.dpi,
        ) {
            // fit 전에 같은 원점을 선택한다. 이월 뒤에는 새 프레임의 흐름을 사용한다.
            st.align_flow_to(origin);
        }
        fmt.use_square_host_plan(plan, engine.dpi);
    }
    engine.observe_stored_table_origin(st, para_idx, paragraphs_all, composed_all, styles);
    if controls::try_place_stored_tac_paragraph(
        st,
        para_idx,
        para,
        &fmt,
        measured_tables,
        engine,
        paragraphs_all,
        styles,
        composed,
    ) {
        // [hwpx-cowork] 2026-11-27 개체: 경계를 옛 길(줄 메트릭 저장 TAC)이 받아 놓아도 그 까닭 한 줄.
        object_place::record_handed(st, para_idx, handed);
        return Ok(());
    }
    let controls::tac_fit::TacFitPlan {
        tac_count,
        has_tac,
        measured_tac_floor,
        ..
    } = controls::prepare_tac_paragraph(
        st,
        para_idx,
        para,
        &fmt,
        measured_tables,
        engine.tac_flow_query(),
    );

    st.ensure_page_with_storage(storage)?;
    // 저장 줄 없는 글앞/글뒤 표 host(서식 머리의 제목과 작은 표)는 자기 줄과 거기 앵커된
    // 표가 함께 남은 자리에 들어가야 한다. 데코 경로는 표·host 줄을 fit 없이 방출하므로
    // 쪽 끝에서 host 만 남으면 표가 꼬리 글자와 겹치거나 작은 표의 행이 쪽 경계에서
    // 쪼개진다. 한/글은 이 블록을 통째로 다음 쪽에 둔다. 표가 쪽 하나보다 크면 넘겨도
    // 들어가지 않으므로 그 자리에 둔다.
    // 묶음은 host 줄 안에서 시작하는 표만이다 — 문단에서 멀리 떨어진 위치 지정 표는
    // host 줄과 한 블록이 아니어서 그 높이로 host 를 새 쪽으로 밀면 한/글에 없는 쪽이
    // 생긴다.
    if crate::renderer::para_is_unstored_overlay_table_host(para)
        && st.table_control_page().has_items
    {
        let need = para
            .controls
            .iter()
            .filter_map(|c| match c {
                Control::Table(t)
                    if matches!(t.common.vert_rel_to, crate::model::shape::VertRelTo::Para)
                        && crate::renderer::hwpunit_to_px(
                            t.common.vertical_offset as i32,
                            engine.dpi,
                        ) < fmt.height_for_fit =>
                {
                    Some(crate::renderer::hwpunit_to_px(
                        t.common.vertical_offset as i32 + t.common.height as i32,
                        engine.dpi,
                    ))
                }
                _ => None,
            })
            .fold(fmt.height_for_fit, f64::max);
        if st.decoration_table_flow_height() + need > st.available_height()
            && need <= st.base_available_height()
        {
            st.advance_column_or_new_page_with_storage(storage)?;
        }
    }
    // [hwpx-cowork] #9025: Hancom moves an overflowing overlay title to the
    // next page with its table. The table's height does not determine this fit.
    if super::decoration_host::unstored_overlay_title_host(para)
        && st.table_control_page().has_items
        && st.decoration_table_flow_height() + fmt.height_for_fit > st.available_height() + 0.5
        && fmt.height_for_fit <= st.base_available_height()
    {
        st.advance_column_or_new_page_with_storage(storage)?;
    }
    // [hwpx-cowork] 0.9.0의 «같은 서식 머리의 자리차지 작은 표» 묶음 규칙 — 저장 줄 없는
    // 글 host 의 문단 기준 자리차지 표가 host 줄 아래(오프셋이 줄 fit 높이~문단 높이)에서 시작하면
    // 쪽 끝에서 host 줄과 표를 통째로 다음 쪽(단)으로 넘기던 것 — 을 뺐다. 한/글 2022 는 표만
    // 다음 쪽(단) 위로 넘기고 앵커 글과 뒤 문단은 이 쪽에 둔다(회귀 B·W 본문/다단 tbl·tblNone·
    // 래퍼 straddle textPrev offset-positive 생성본: 앵커 54290·다음 56270 이 0쪽(단), 표 상자는
    // 다음 쪽(단) 본문 위). 0.9.0 근거(한/글 2020/2024 인쇄)와 갈리는 곳은 사용자 지시(2026-11-09)
    // 대로 한/글 2022 를 따른다. 표만 넘기는 배치는 아래 표 경로가 맡는다.

    // A candidate rejected in the previous column does not describe the new
    // column. Recompose at its origin so fit and paint still consume one plan.
    // [hwpx-cowork] 2026-11-27 개체 조각 1: 줄이 놓는 개체(TAC 표)의 줄 계획 결정(`object_place::place_line_rows`).
    match object_place::place_line_rows(
        engine,
        st,
        para_idx,
        para,
        styles,
        measured_tables,
        storage,
    )? {
        object_place::Verdict::Placed => return Ok(()),
        object_place::Verdict::Boundary(site) => handed = Some(site),
        object_place::Verdict::NotThisEntry => {}
    }

    // pre-fit가 단을 넘겼으면 그 단의 원점·예산으로 확정 줄 배치를 다시 계산한다.
    // 앞 단에서 거절된 후보를 이유로 새 단에서도 legacy 높이 상한을 쓰지 않는다.
    engine.observe_stored_table_origin(st, para_idx, paragraphs_all, composed_all, styles);
    if controls::try_place_stored_tac_paragraph(
        st,
        para_idx,
        para,
        &fmt,
        measured_tables,
        engine,
        paragraphs_all,
        styles,
        composed,
    ) {
        // [hwpx-cowork] 2026-11-27 개체: 경계를 옛 길(줄 메트릭 저장 TAC)이 받아 놓아도 그 까닭 한 줄.
        object_place::record_handed(st, para_idx, handed);
        return Ok(());
    }

    let (height_before, page_count_before) = st.table_paragraph_flow_position();
    // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — 순차 고리 진입 한 번에 까닭 한 줄(옛 `object.pf.sequential_entry` 를 까닭별 자리로 나눔 —
    // `object_place::sequential_reason`).
    let _ = object_place::sequential_reason(st, para_idx, handed);
    let column_before = st.current_column;
    // [hwpx-cowork] #8948: only the TAC line's over-advance can be removed
    // by its height cap. A block table that already grew keeps its flow.
    let mut block_table_flow_bottom: Option<f64> = None;
    let para_start_height = height_before;
    let mut para_float_lanes = FloatLaneSet::new();

    let controls::order::ControlPlacementOrder {
        ctrl_order,
        first_placed_table,
        last_placed_table,
    } = controls::order::for_paragraph_with_storage(
        para,
        &fmt,
        engine.tac_flow_query(),
        st.base_available_height(),
        storage,
    )?;

    // [#703 잔여] 데코레이션(글앞/글뒤) 표 단축은 표만 방출하고 흐름을 0
    // 소비했다. host 문단에 제목 등 가시 텍스트가 있으면 그 텍스트가
    // 발행되지 않아 렌더에서 통째로 사라지고(제목 미노출), 텍스트 높이가
    // 흐름에 안 실려 다음 표가 위로 붙는다(표 틀어짐). 단축 진입 시 host
    // 텍스트를 한 번 발행하도록 문단 단위로 추적한다.
    let mut decoration_host_text_pending = false;
    let mut flow_table_owns_host_text = false;
    // [hwpx-cowork] 2026-11-27 개체: 나뉘는 표의 원점·앞 개체 자리는 고리가 개체를 놓기 전에 개체 진입이
    // 정한다(`object_place::plan_split_table` — 고리는 그 결정을 소비만 하고 흐름을 쌓거나 되돌리지 않는다, G2 3번).
    let split_plan = object_place::plan_split_table(
        st,
        para,
        para_idx,
        &ctrl_order,
        para_start_height,
        styles,
        measured_tables,
        engine.dpi,
    );
    // [hwpx-cowork] 2026-11-30 K9e (B)② 1차 — 문단 개체 놓기 들머리: 문단 하나에서 '틀 길 host' 로 정하면(모든 개체가
    // 이 단 안에서 끝남 — 나뉘는 표가 있는 문단은 옛 길) 개체는 그 결정의 차지 상자로 놓이고 고리의 표·그림·도형 차례는 건너뛰며(다시
    // 놓지 않음 표시), host 줄은 고리 끝 들머리(①)가 개체 아래에 짓는다 — 옛 자리(`place_table_with_text` 의 앞·뒤 글과 표 전진, 순차 그림
    // 전진, 장식 host 글)는 이 문단에서 서지 않는다.
    // [hwpx-cowork] 2026-11-30 K9e (B)② 2차: 나뉨 경계(`ObjectPlanSplit`·`ObjectSplitTableEntry` — 행·칸 나눔 표 문단의 순차 고리 진입)도 들머리를
    // 본다 — 이 단에 통째로 드는 표는 1차와 같은 길, 이 단을 넘는 표는 들머리 함수가 그 꼴을 가른다.
    if split_plan.is_none() {
        object_place::place_frame_host_objects(
            engine,
            st,
            para_idx,
            para,
            &ctrl_order,
            para_start_height,
            styles,
            measured_tables,
            paragraphs_all,
            storage,
        )?;
    }
    for (order_pos, ctrl_idx) in ctrl_order.iter().copied().enumerate() {
        let ctrl = &para.controls[ctrl_idx];
        match ctrl {
            // [hwpx-cowork] 2026-11-27 개체: 되감기가 앞 단에 남긴 표(`object_place::recover_first_row`)는 다시 놓지 않는다
            // — 도형 길(`place_table_host_shape_with_storage`)과 같은 표시.
            Control::Table(_) if st.has_spilled_page_tail_float(para_idx, ctrl_idx) => {}
            Control::Table(table) => {
                if controls::prepare_table_control_with_storage(
                    st,
                    para,
                    table,
                    para_idx,
                    ctrl_idx,
                    order_pos,
                    next_para,
                    measured_tables,
                    has_tac,
                    host_col_w,
                    engine.dpi,
                    || !engine.profile.get().hwp5_stored_pagination_layout(),
                    storage,
                )? {
                    controls::place_decoration_table_with_storage(
                        st,
                        para_idx,
                        ctrl_idx,
                        para,
                        table,
                        next_para,
                        paragraphs_all,
                        engine.dpi,
                        None,
                        |is_column_top| {
                            engine.format_table_with_storage(
                                para,
                                para_idx,
                                ctrl_idx,
                                table,
                                measured_tables,
                                styles,
                                composed,
                                next_para,
                                is_column_top,
                                // 장식(글앞·글뒤) 표 — 단 폭 판정 대상(어울림) 아님.
                                None,
                                storage,
                            )
                        },
                        engine,
                        styles,
                        storage,
                    )?;
                    // [#703 잔여] host 문단의 가시 텍스트(제목 등)를 흐름 문단으로
                    // 방출한다. 종전에는 표만 방출하고 `continue` 해서 이 텍스트를
                    // 위한 PageItem 이 어디에서도 발행되지 않아 렌더에서 통째로
                    // 사라졌고(제목 미노출), 텍스트 높이가 흐름에 실리지 않아 뒤
                    // 문단·표가 제목 자리로 올라붙었다(표 겹침).
                    //
                    // 방출은 **표 배치와 흐름 전진을 모두 끝낸 뒤**여야 한다 —
                    // 이 표의 앵커(위 anchor_y)는 vert=Para 의 문단 시작 기준
                    // 좌표라, 텍스트를 먼저 전진시키면 글앞으로 표가 제목 높이만큼
                    // 아래로 밀려 본문표를 파고든다(실측 +44px 겹침).
                    // PartialParagraph = 텍스트 줄만이고 표는 Shape 가 따로
                    // 그리므로 중복 렌더는 없다(place_table_with_text 의 pre-text
                    // 발행과 같은 계약).
                    // 모든 공동 앵커 표가 원점과 이월 경계를 계산한 뒤
                    // 호스트 글줄을 한 번 방출한다.
                    decoration_host_text_pending = true;
                    continue;
                }
                // 일반/TAC 경로는 지연 방출과 배치 폴백까지 호스트 글줄을 소유한다.
                // 혼합 컨트롤에 전체 PartialParagraph를 다시 추가하지 않는다.
                flow_table_owns_host_text = true;
                // 앞 개체가 단·쪽을 넘겼으면(앞 개체는 흐름을 쓰지 않으므로 고리 밖 개체 — TAC·글 뒤/앞) 결정한 쪽이 아니다 — 블록 표 진입.
                let split_here = split_plan.as_ref().filter(|plan| {
                    plan.table == ctrl_idx
                        && st.flow_table_page_count() == page_count_before
                        && st.current_column == column_before
                });
                // 나뉘는 표의 흐름 출발점 = 개체 결정이 정한 원점(앞 표가 쓴 흐름이 아님).
                let flow_before_table = split_here.map_or(st.current_height, |plan| plan.origin());
                let input = controls::flow_table::FlowTableInput {
                    para_idx,
                    ctrl_idx,
                    para,
                    table,
                    fmt: &fmt,
                    measured_tables,
                    styles,
                    composed,
                    next_para,
                    tac_count,
                    first_placed_table,
                    last_placed_table,
                    para_start_height,
                    paragraphs_all,
                    composed_all,
                    ctrl_order: &ctrl_order,
                    order_pos,
                    // [hwpx-cowork] 2026-11-27 개체 조각 2b-2: 나뉘는 표의 원점·첫 조각 예산(개체 결정 — 표 조각이 소비). 진입이 나뉘는 표 경계
                    // (`ObjectPlanSplit`)를 낸 문단만 셈한다(G2 ② — 표 차례마다 셈하지 않음).
                    split_decision: matches!(
                        handed,
                        Some(object_place::Boundary::ObjectPlanSplit | object_place::Boundary::ObjectSplitTableEntry)
                    )
                        .then(|| {
                            object_place::split_table_decision(
                                st,
                                para,
                                para_idx,
                                ctrl_idx,
                                table,
                                para_start_height,
                                styles,
                                measured_tables,
                                engine.dpi,
                            )
                        })
                        .flatten(),
                };
                // [hwpx-cowork] 2026-11-30 K9e — 되감기: 나뉘는 표보다 뒤 차례인 본문 제한 끈 그림·도형(flowWithText=0 —
                // 밀리지도 검사받지도 않음)은 이 단의 문단 위 자리에 남는다(object-s2 문단 311: 그림 쪽 23 · 47520). 개체 함수가 표를 놓기 전에 남긴다.
                object_place::leave_unrestricted_after_split_table(
                    st, para, para_idx, ctrl_idx, table, &ctrl_order[order_pos + 1..], para_start_height, styles,
                    measured_tables, engine.dpi, storage,
                )?;
                // [hwpx-cowork] 2026-11-27 개체: 나뉘는 표는 개체 진입이 조각 내기(표 조각)까지 부른다(G2 2번).
                let break_after_current_table = if let Some(plan) = split_here {
                    object_place::place_split_table(engine, st, plan, input, &mut para_float_lanes, page_count_before)
                } else {
                    controls::flow_table::place(engine, st, input, &mut para_float_lanes)
                };

                notes::register_unqueued_table_cells(
                    st,
                    table,
                    para_idx,
                    ctrl_idx,
                    |st, footnote, source| {
                        engine.register_unqueued_table_footnote(
                            st,
                            footnote,
                            source,
                            paragraphs_all,
                            styles,
                        );
                    },
                );
                if !table.common.treat_as_char
                    && st.flow_table_page_count() == page_count_before
                    && st.current_height > flow_before_table
                    && !stored_ladder_routes_around_block_table(paragraphs_all, para_idx, table)
                {
                    block_table_flow_bottom = Some(block_table_flow_bottom
                        .map_or(st.current_height, |bottom| bottom.max(st.current_height)));
                }
                if break_after_current_table {
                    break;
                }
            }
            Control::Shape(_) | Control::Picture(_) | Control::Equation(_) => {
                // [hwpx-cowork] 2026-11-30 K9e (B)②: 이미 자리를 정해 놓은 개체(틀 길 host 들머리·되감기가 남긴 개체 — 다시 놓지 않음 표시)는
                // 순차 도형 길로 가지 않는다(종전에도 그 길이 표시를 보고 바로 돌아갔다 — 옛 길 넘김 기록만 남지 않게 여기서 건너뜀).
                if st.has_spilled_page_tail_float(para_idx, ctrl_idx) {
                    continue;
                }
                // [hwpx-cowork] 2026-11-27 개체: 나뉘는 표의 앞 개체는 개체 결정 자리에 — 흐름을 쓰지 않는다.
                if !matches!(ctrl, Control::Equation(_))
                    && matches!(
                        object_place::emit_split_sibling(
                            st,
                            split_plan.as_ref(),
                            para_idx,
                            ctrl_idx,
                            para,
                            para_start_height,
                            styles,
                            storage,
                        )?,
                        object_place::SiblingEmit::Emitted
                    )
                {
                    continue;
                }
                // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — object.pf.sequential_shape
                st.trace_fallback(para_idx, "object.pf.sequential_shape");
                controls::place_table_host_shape_with_storage(
                    st,
                    para_idx,
                    ctrl_idx,
                    ctrl,
                    para,
                    para_start_height,
                    styles,
                    engine.dpi,
                    storage,
                )?;
            }
            _ => {}
        }
    }

    // [hwpx-cowork] 2026-11-30 표 조각 K9e (B) ①: 표 끝 조각이 host 줄을 맡긴 빈 host 문단 —
    // 이 문단의 개체(끝 조각·뒤 형제 그림)를 모두 쪽 배치 목록에 놓은 지금, 줄 짓기 틀 길이 흐름 y 에서 host 줄을 개체 아래에 짓고
    //
    // `place_object_host_text_with_storage`). 계획을 못 지으면(줄 상자) 그 줄 기록의 전진만큼 민다 — 넘김 기록 table.table.frame_host_line_none.
    // 흐름 끝은 문단 끝 정리(`finish_paragraph_float_flow` — 배치 기록·저장 흐름 끝으로 다시 맞춤)가 덮지 않게 저장 흐름 끝에도 그 값을
    // 적고, 맡김 표지는 그 정리가 거두어 간다(`take_frame_host_line`).
    // [hwpx-cowork] 2026-11-30 K9e (B)② 2차: 들머리가 맡긴 문단이라도 옛 길이 이미 이 문단의 글 항목을 냈으면(나뉘는 표가 끝 조각 없이 통째로
    // 다음 쪽으로 가거나 다른 자리에서 host 줄을 낸 갈래: 그 자리에 앞 쪽 글 표시·글 항목이 남는다) 틀 길은 줄을 또 짓지 않고 표지를
    // 거둔다(한 문단에서 두 번 그림 금지 — k9eb2-5 floats2 fl2-bigrow-table-text 문단 130: 줄 1980·3960).
    if st.frame_host_line_owed(para_idx)
        && (st.pre_emitted_host_paras.contains(&para_idx)
            || st.current_items.iter().any(|item| {
                matches!(item,
                    crate::renderer::pagination::PageItem::FullParagraph { para_index }
                    | crate::renderer::pagination::PageItem::PartialParagraph { para_index, .. }
                    if *para_index == para_idx)
            }))
    {
        st.set_frame_host_line_owed(para_idx, false);
    }
    if st.frame_host_line_owed(para_idx) {
        let line_grid = crate::renderer::typeset::paragraph::grid::paragraphs_line_grid(paragraphs_all);
        if let Some(end) = engine
            // [hwpx-cowork] 2026-12-01 K9e 줄 범위: 확정은 줄마다 수용하는 갈래로(넘치면 앞 줄만 이 단 — `commit_object_host_text_rows_with_storage`).
            .commit_object_host_text_rows_with_storage(st, para_idx, para, styles, measured_tables, paragraphs_all, line_grid, storage)?
        {
            st.record_stored_paragraph_flow_end(para_idx, end);
            // [hwpx-cowork] 2026-11-30 K9e (B)② 2차: 나뉜 표의 앞 쪽 조각은 host 글을 그리지 않는다 — 이 문단의 글 항목은 이 쪽의 틀 길
            // FullParagraph 하나(그리기의 첫 조각 host 글 갈래는 '앞 쪽에 글을 낸 문단' 표시를 본다 — 쪽을 건너 남는 기록).
            // [hwpx-cowork] 2026-11-30 K9e ③: 표가 다음 쪽 대기열로 간 문단(쪽은 그대로)도 — 이어 놓는 조각의 옛 host 글 갈래가 다시 내지 않게.
            if crate::renderer::float_placement::para_has_real_text(para) {
                st.mark_pre_emitted_host(para_idx);
            }
        } else {
            // [hwpx-cowork] 2026-11-30 표 조각 K9e (B): 끝 조각이 지어 본 계획(같은 문단·같은 입력)이 서야 맡기므로 여기에 오지 않는다 —
            // 오면 줄 기록 전진만큼 민다(옛 경로 넘김 기록 — table.table.frame_host_line_none).
            st.trace_fallback(para_idx, "table.table.frame_host_line_none");
            st.advance_flow_by(crate::renderer::typeset::line_advance::rows_advance_px(&para.line_segs, engine.dpi));
        }
    }

    // 모든 컨트롤 원점이 정해진 뒤, TAC 높이 조정 전에 호스트 글줄을 한 번 방출한다.
    controls::place_decoration_host_text_with_storage(
        st,
        para_idx,
        para,
        next_para,
        &fmt,
        decoration_host_text_pending,
        flow_table_owns_host_text,
        styles,
        engine.dpi,
        || {
            engine.profile.get().hwp5_stored_pagination_layout()
                || engine.profile.get().hwpx_stored_layout()
        },
        storage,
    )?;

    if let Some(plan) = stored_body_wide_host {
        // 최초 host의 모든 글줄이 같은 단에 실제 수용됐을 때만 원점과 끝을 확정한다.
        st.commit_stored_body_wide_host_with_storage(para_idx, para, plan, storage)?;
    }

    // TAC 표 높이 보정 (Paginator engine.rs:123-179 동일)
    // [#2319] 저장 lineseg 없는(기계생성) 문단은 스킵 — cap 의 두 축(tac_seg_total
    // 의 seg.lh, fallback 의 fmt.total_height)이 모두 lineseg/컴포즈에 표 높이가
    // 반영돼 있음을 전제한다. lineseg 없는 텍스트-host 문단에서는 fmt 가 표를
    // 모르므로 cap 이 측정 높이(예: 858px)를 텍스트 줄합(34.7px)으로 되감아
    // 서식 문서 과소분할을 만든다 (20544835 r15 재검증 −1 계열).
    if has_tac
        && fmt.total_height > 0.0
        && !para.line_segs.is_empty()
        && st.flow_table_page_count() == page_count_before
    {
        controls::reconcile_tac_height(
            st,
            para_idx,
            para,
            next_para,
            &fmt,
            styles,
            measured_tables,
            tac_count,
            height_before,
            measured_tac_floor,
            engine.tac_flow_query(),
        );
        if let Some(bottom) = block_table_flow_bottom {
            st.restore_block_table_flow_bottom(bottom);
        }
    }

    if st.flow_table_page_count() == page_count_before && st.current_column == column_before {
        st.finish_empty_float_lines(
            para_idx, para, &fmt, &para_float_lanes, height_before, engine.dpi,
        );
    }
    Ok(())
}

/// 저장 사다리가 이 블록 표(글 위아래, 문단 기준)를 돌아 흐르는가 — 뒤 문단의 저장 줄이
/// 표의 저장 띠 안쪽에 있다가 같은 저장 쪽 안에서 띠 아래로 건너뛰면, 그 사다리는 표를
/// 비켜 가는 줄 위치를 담고 있으므로 그대로 따른다(36374873: 뒤 문단 첫 줄 vpos 13575 가
/// 표 띠 안, 둘째 줄 67877 이 표 아래). 뒤 문단이 띠 아래에서 시작하거나(36481164: 선언 높이로
/// 계상한 사다리) 띠 안에만 머무르는(표를 계상하지 않은 사다리) 경우는 측정 높이로 자란 표의
/// 흐름 끝이 뒤 흐름의 하한이다.
fn stored_ladder_routes_around_block_table(
    paragraphs: &[Paragraph],
    host_index: usize,
    table: &crate::model::table::Table,
) -> bool {
    use crate::renderer::float_placement::signed_hwpunit;
    if !matches!(
        table.common.vert_rel_to,
        crate::model::shape::VertRelTo::Para
    ) || !matches!(
        table.common.text_wrap,
        crate::model::shape::TextWrap::TopAndBottom
    ) {
        return true;
    }
    let Some(host_top) = paragraphs
        .get(host_index)
        .and_then(|host| host.line_segs.first())
        .filter(|line| !crate::renderer::typeset::is_synthetic_line_seg(line))
        .map(|line| i64::from(line.vertical_pos))
    else {
        return true;
    };
    let band_top = host_top + i64::from(signed_hwpunit(table.common.vertical_offset));
    let band_bottom = band_top
        + i64::from(table.outer_margin_top)
        + i64::from(table.common.height)
        + i64::from(table.outer_margin_bottom);
    let mut inside_band = false;
    let mut previous = host_top;
    for paragraph in &paragraphs[host_index + 1..] {
        for line in &paragraph.line_segs {
            if crate::renderer::typeset::is_synthetic_line_seg(line) {
                return true;
            }
            let top = i64::from(line.vertical_pos);
            if top < previous {
                // 다음 저장 쪽으로 넘어갔다 — 이 쪽 안에서 띠 아래로 건너뛴 줄이 없었다.
                return false;
            }
            previous = top;
            if top >= band_bottom {
                return inside_band;
            }
            inside_band = true;
        }
    }
    false
}
