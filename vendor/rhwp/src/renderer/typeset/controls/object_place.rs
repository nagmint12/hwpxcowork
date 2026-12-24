//!
//! 글 침범 판정·쪽 배치 목록·다음 쪽 대기열(조각 1).
//!
//! 조각 1 이 이 모듈로 모은 것:
//! - 문단 첫 결정(`place_paragraph_objects` — 옛 `paragraph_flow::try_place_float_host_plan_with_storage`)과 줄 계획 결정
//!   (`place_line_rows` — 옛 `try_place_reflowed_table_rows_with_storage`). 두 함수의 '받지 않음'(`object.pf.*` 9곳)은
//!   이 진입의 결정(`Verdict`)과 경계 한 자리(`boundary` — 갈래마다 처리자·제거 조건)으로 바뀌었다.
//! - 나뉘는 표(`plan_split_table` → `place_split_table` — 옛 `splitting_table_natural_start` 와 쌓인 높이 되돌림을 대신): 같은
//!   쪽 배치 목록의 겹침 피하기(`PagePlacementList::push_below_earlier`)로 원점을 정하고, 앞 개체는 흐름을 쌓지 않고
//!   그 자리에 놓으며(`emit_split_sibling`), 조각 내기(표 조각 `flow_table::place`)를 이 모듈이 부른다.
//!
//! 아직 이 모듈 밖인 것(조각 2~5): 순차 고리(`paragraph_flow::place_with_storage` 의 `ctrl_order` 고리)가 부르는 그 밖의 표·그림
//! 배치(경계 `object.pf.kind_fragment2`), 대기열 넣기·배출(경계 `object.pf.plan_deferred`), 그리기 기록.

use super::super::{TypesetEngine, TypesetState};
use crate::model::{control::Control, paragraph::Paragraph};
use crate::renderer::{
    height_measurer::MeasuredTable, layout_frame::FrameExclusion, style_resolver::ResolvedStyleSet,
};

///
/// 맡는 개체 종류가 아니다 — 다음 진입(줄 계획)이 판단한다(넘김이 아님). `Boundary` = 경계 연결부 한 자리(`boundary`)만 만든다 —
/// 처리자·제거 조건은 `Boundary` 의 갈래마다. 순차 고리에 들어가는 문단은 그 앞에서 받은 경계가 없으면 종류 경계
/// (`Boundary::ObjectKindFragment2`)를 남기고 들어간다(`sequential_reason`) — 순차 고리 진입마다 까닭이 하나다.
pub(in crate::renderer::typeset) enum Verdict {
    Placed,
    NotThisEntry,
    Boundary(Boundary),
}

/// 경계 연결부 — 다른 작업(또는 개체 결정의 뒤 조각)가 지울 넘김. 결정 기록 이름을 그대로 남긴다(M2 로 센다).
#[derive(Clone, Copy)]
pub(in crate::renderer::typeset) enum Boundary {
    /// 순차 고리가 아직 놓는 개체 종류(글 뒤/앞 장식 표·어울림 표·쪽 기준 표·캡션 그림·TAC 섞임 등) — 제거 조건 = 개체 조각 2b(본체) G2.
    ObjectKindFragment2,
    ///
    /// 제거 조건 = 개체 조각 4 G2(대기열 넣기·배출).
    ObjectPlanDeferred,
    /// 나뉘는 표(행·칸 나눔 표가 이 단을 넘음) — 원점·예산과 조각 내기 호출은 `place_split_table`(이 모듈)이 순차 고리 안에서
    /// 한다. 제거 조건 = 개체 조각 2b(본체) G2(순차 고리의 표 차례를 이 진입으로).
    ObjectPlanSplit,
    /// 계획이 문단의 표를 잴 수 없음(측정 표 없음) — 제거 조건 = 개체 조각 2b(본체) G2.
    ObjectTableUnplaced,
    /// 빈 앵커 + 자리차지 개체 하나(2b-1 진입)인 문단의 행·칸 나눔 표 — 한/글은 이 표를 차지 상자와 표 조각 예산(나눔 켠 표는 늘 예산을
    /// 받음)으로 재어 통째·첫 조각을 정하는데, 계획 길에는 표 조각 생산자가 없다. 그래서 순차 고리의 `flow_table::place`(표 조각)가
    /// 정한다 — 제거 조건 = 나뉘는 표 결정이 진입으로 오는 일(옛 2b-2, 구조 정리 3단계 — 표 조각 소비)의 G2.
    ObjectSplitTableEntry,
    /// 나뉘는 표 앞의 블록 표(순차 고리 표 길)가 쓴 흐름을 나뉘는 표 원점(문단 위)으로 되감음 — 제거 조건 = 개체 조각 3 G2.
    ObjectSplitRewindsBlockFlow,
    /// 줄 짓기 계획이 문단 줄을 짓지 못함(문단 모양·줄 상자·도형 풀이) — 제거 조건 = 줄 조각 G2.
    LineFloatHostRows,
    /// 표 줄 계획이 문단을 짓지 못함(TAC 표 줄) — 제거 조건 = 줄 조각 G2·줄 메트릭 G2(TAC 줄 메트릭).
    LineTableRowsUnbuilt,
    /// 표 조각 1개의 실제 크기·이어짐 — 제거 조건 = 표 조각 G2.
    TableRowsFragmentOwner,
    /// 후보 줄 수용(앞 단에 들어가는 앞부분·빈 단) — 제거 조건 = 단 G2(단 ① 후보 줄 수용).
    ColumnRowsPrefixOrEmptyColumn,
    /// 새 단 처음에서도 넘치는 줄 계획 — 제거 조건 = 단 G2.
    ColumnRowsPreviewOverBudget,
    /// 단을 넘긴 뒤에도 넘치는 줄 계획 — 제거 조건 = 단 G2.
    ColumnRowsAdvancedOverBudget,
    /// 개체 host 의 글줄 예산 초과 — 제거 조건 = 단 G2.
    ColumnHostRowsOverBudget,
    /// 저장 줄을 쓸 수 없음(합성·낡은 줄·빈 줄 상자 — `stored_float_host_lines_valid`) — 제거 조건 = 줄 조각 G2(저장 줄 유효성).
    LineStoredRowsMismatch,
    /// 다음 쪽으로 넘길 표의 칸에 각주 — 제거 조건 = 주석 G2(칸 각주의 쪽 몫).
    NoteDeferredCellNotes,
}

impl Boundary {
    fn site(self) -> &'static str {
        match self {
            Self::ObjectKindFragment2 => "object.pf.kind_fragment2",
            Self::ObjectPlanDeferred => "object.pf.plan_deferred",
            Self::ObjectPlanSplit => "object.pf.plan_split",
            Self::ObjectTableUnplaced => "object.pf.table_unplaced",
            Self::ObjectSplitTableEntry => "object.pf.split_table_entry",
            Self::ObjectSplitRewindsBlockFlow => "object.pf.split_rewinds_block_flow",
            Self::LineFloatHostRows => "line.pf.float_host_rows",
            Self::LineTableRowsUnbuilt => "line.pf.table_rows_unbuilt",
            Self::TableRowsFragmentOwner => "table.pf.rows_fragment_owner",
            Self::ColumnRowsPrefixOrEmptyColumn => "column.pf.rows_prefix_or_empty_column",
            Self::ColumnRowsPreviewOverBudget => "column.pf.rows_preview_over_budget",
            Self::ColumnRowsAdvancedOverBudget => "column.pf.rows_advanced_over_budget",
            Self::ColumnHostRowsOverBudget => "column.pf.host_rows_over_budget",
            Self::LineStoredRowsMismatch => "line.pf.stored_rows_mismatch",
            Self::NoteDeferredCellNotes => "note.pf.deferred_cell_notes",
        }
    }
}

/// [hwpx-cowork] 2026-11-27 개체: 다른 작업 몫 넘김의 한 자리. 이 함수만 순차 고리로 돌려보낸다.
fn boundary(_st: &TypesetState, _para_idx: usize, site: Boundary) -> Verdict {
    // 기록은 순차 고리에 실제로 들어갈 때 한 번만(`sequential_reason`) — 경계 뒤 다른 진입이 놓은 문단은 넘김이 아니다(묶음 object-b: 경계 기록이
    // 순차 고리 진입 기록에 더해져 한 넘김이 둘로 셌다).
    Verdict::Boundary(site)
}

/// [hwpx-cowork] 2026-11-27 개체: 순차 고리에 들어가는 까닭 — 앞 진입이 경계를 냈으면 그것, 아니면(두 진입 모두 종류가
/// 아님) 종류 경계 하나를 남긴다(`object.pf.kind_fragment2`).
/// [hwpx-cowork] 2026-11-27 개체: 앞 진입이 경계를 낸 문단을 순차 고리가 아닌 다른 옛 길(줄 조각 혼합 줄
/// `place_mixed_host_line`·줄 메트릭 저장 TAC `try_place_stored_tac_paragraph`)이 놓았을 때도 그 까닭 한 줄(넘김 한 번 = 기록 한 줄).
pub(in crate::renderer::typeset) fn record_handed(st: &TypesetState, para_idx: usize, handed: Option<Boundary>) {
    if let Some(site) = handed {
        st.trace_fallback(para_idx, site.site());
    }
}

pub(in crate::renderer::typeset) fn sequential_reason(st: &TypesetState, para_idx: usize, handed: Option<Boundary>) -> Boundary {
    let site = handed.unwrap_or(Boundary::ObjectKindFragment2);
    // 순차 고리 진입 한 번 = 기록 한 줄(그 까닭의 자리 이름 — 옛 `object.pf.sequential_entry` 를 까닭별로 나눈 것).
    st.trace_fallback(para_idx, site.site());
    site
}

/// [hwpx-cowork] 2026-11-27 개체: 문단 개체의 종류(글자처럼·문단 기준·다른 기준·글 뒤/앞)
/// 로 이 진입이 지금 놓는 문단인지 가른다. 조각 1 이 놓는 것 = 문단 기준 자리차지·어울림 개체로만 된 문단(줄 고리 계획
/// `inline_flow::topbottom_float_host_controls` — 저장 줄 유무와 무관, 원칙 6). TAC 표의 줄 계획은 `place_line_rows`(줄이 놓는
/// 개체 — 줄 조각/줄 메트릭 경계). 그 밖(글 뒤/앞 장식 표·어울림 표·쪽 기준 표·캡션 그림 등)은 조각 2 몫이라 순차 고리.
fn para_float_objects(para: &Paragraph) -> bool {
    // [hwpx-cowork] 2026-11-27 개체 조각 2b-1: 빈 앵커 + 자리차지 개체 하나(빈 앵커 줄 특례 후보)도 이 진입 — 옛 순차 블록 표 길을 대신.
    crate::renderer::inline_flow::topbottom_float_host_controls(para)
        || crate::renderer::inline_flow::empty_anchor_single_float(para)
}

/// [hwpx-cowork] 2026-11-27 개체 — 문단 첫 결정(옛 `try_place_float_host_plan_with_storage`, 호출 `place_with_storage` 머리).
///
///
/// 다음 쪽 대기열 넣기), 놓은 목록으로 줄을 다시 짓는다. 저장 줄이 있는 문단도 같은 결정 — 저장 줄은 글줄 자리의 정본이라 계획 줄과
/// 같을 때만 그대로 쓰고(다르면 줄 조각 경계), 개체 자리는 저장 줄과 별개(R6B 실측). 나뉘는 표(자연 자리에서 이 단을 넘고
/// 행·칸 나눔이 켜진 표)가 있으면 그 표의 조각 내기는 순차 고리의 `flow_table::place`(표 조각)가 이 모듈의 원점
/// (`split_table_origin`)으로 한다 — 조각 2b(본체)에서 이 진입으로 옮긴다.
#[allow(clippy::too_many_arguments)]
pub(in crate::renderer::typeset) fn place_paragraph_objects<S: crate::storage::Storage>(
    engine: &TypesetEngine,
    st: &mut TypesetState,
    para_idx: usize,
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    measured_tables: &[MeasuredTable],
    paragraphs_all: &[Paragraph],
    storage: &S,
) -> Result<Verdict, S::Error> {
    place_paragraph_objects_in_column(
        engine, st, para_idx, para, styles, measured_tables, paragraphs_all, false, Vec::new(), storage,
    )
}

/// 한 단에서의 문단 첫 결정. `rewound` = 앞 단에서 한 번 되감은 문단 — 다시 되감지 않는다(새 단에서도 첫 줄이 안 들어가면 단
/// 경계). `left_behind` = 그 되감기가 회수하지 않고 앞 단에 남긴 자기 개체(새 단 계획이 건너뜀).
#[allow(clippy::too_many_arguments)]
fn place_paragraph_objects_in_column<S: crate::storage::Storage>(
    engine: &TypesetEngine,
    st: &mut TypesetState,
    para_idx: usize,
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    measured_tables: &[MeasuredTable],
    paragraphs_all: &[Paragraph],
    rewound: bool,
    left_behind: Vec<usize>,
    storage: &S,
) -> Result<Verdict, S::Error> {
    if !para_float_objects(para) {
        return Ok(Verdict::NotThisEntry);
    }
    //
    // 표 조각 규칙으로 통째인지 첫 조각인지가 정해진다. 2b-1 진입(빈 앵커 + 자리차지 개체 하나 — 조각 1 의 자리차지 호스트가 아닌 문단)의 계획은
    // 그 생산자 없이 측정 높이(`MeasuredTable.total_height` — 저장 크기 맞춤일 수 있음)로 통째 놓거나 미뤄서, 쪽 끝에서 나뉠 표를 통째로
    // 두었다(tables11_resaved `3000_3000_4500_4000-0-27` 문단 210 · tables_cut `padded_last_d1242` 문단 1 · 합성 표 03 — object-i-c). 이 표는 순차
    // 고리(표 조각 `flow_table::place`)로 넘긴다(object-g 까지의 길과 같음). 조각 1 문단의 나뉘는 표는 아래 `splits_here` 그대로.
    if !crate::renderer::inline_flow::topbottom_float_host_controls(para)
        && para.controls.iter().any(|control| {
            matches!(control, Control::Table(table)
                if !table.common.treat_as_char
                    && table.common.text_wrap == crate::model::shape::TextWrap::TopAndBottom
                    && table.common.vert_rel_to == crate::model::shape::VertRelTo::Para
                    && table.layout_page_break() != crate::model::table::TablePageBreak::None)
        })
    {
        return Ok(boundary(st, para_idx, Boundary::ObjectSplitTableEntry));
    }
    // 저장 줄은 한/글 자신의 조판 증언일 때만 글줄 정본(합성 줄·편집으로 낡은 줄·빈 줄 상자 없음) — 아니면 줄 조각 경계.
    let stored = !crate::renderer::para_has_no_stored_line_segs(para);
    if stored && !crate::renderer::inline_flow::stored_float_host_lines_valid(para) {
        return Ok(boundary(st, para_idx, Boundary::LineStoredRowsMismatch));
    }
    // [hwpx-cowork] 2026-11-27 줄 조각(emptyanchor-20261127 작업의 `try_place_float_host_plan_with_storage` 고침을 이 진입으로 옮김):
    // 계획의 진행 y = 앞 문단 끝(그 마지막 줄 간격·문단 아래 간격까지) — 한/글의 줄 자리 y 는 진행 y 이고 저장 vpos 를 따르지 않는다.
    // 엔진 흐름은 앞 통 문단의 꼬리를 쪽 끝 맞춤용으로 트림해 두고(`vpos_prev_flow_trim_px`) 다음 문단 시작의 스냅이 되돌린다 — 계획 길은
    // 그 스냅을 거치지 않으므로 같은 몫을 여기서 되돌린다.
    let restored_trim = if matches!(st.current_items.last(),
        Some(crate::renderer::pagination::PageItem::FullParagraph { para_index }) if *para_index + 1 == para_idx)
    {
        st.vpos_prev_flow_trim_px
    } else {
        0.0
    };
    let mut input = st.inline_flow_input(st.current_height + restored_trim, true);
    input.stored_float_host = stored;
    input.left_behind = left_behind.clone();
    input.empty_anchor_host = true;
    let _ = crate::renderer::inline_flow::take_float_host_miss();
    let Some(mut plan) = crate::renderer::typeset::inline_flow::plan::build_plan_with_storage(
        input,
        para,
        para_idx,
        styles,
        measured_tables,
        engine.dpi,
        storage,
    )?
    else {
        // [hwpx-cowork] 2026-11-27 개체: 계획 없음을 까닭별 경계로 — 본문 제한 개체가 이 단에 안 들어감(들어감 검사 실패):
        //
        // 줄 짓기 실패(`LineFloatHostRows` — 문단 모양·줄 상자).
        let site = match crate::renderer::inline_flow::take_float_host_miss() {
            Some(miss) => match para.controls.get(miss.control) {
                Some(Control::Table(table))
                    if table.layout_page_break() != crate::model::table::TablePageBreak::None =>
                {
                    Boundary::ObjectPlanSplit
                }
                _ => Boundary::ObjectPlanDeferred,
            },
            None => Boundary::LineFloatHostRows,
        };
        return Ok(boundary(st, para_idx, site));
    };
    if stored {
        // [hwpx-cowork] 2026-11-27 줄 조각: 저장 줄 승인(함수 `line_pieces::approve_stored_rows`).
        // 계획이 물리 줄마다 정한 조각의 수·시작·폭이 저장 줄 묶음과 같으면 저장 줄의 글 나눔·메트릭을 쓰고 y 는 계획의 진행 y 로 둔다.
        // 다르면 계획의 줄을 그대로 쓴다 — 옛 경계 둘(`line.pf.stored_rows_mismatch` 의 저장 줄 대조·`line.pf.stored_origin_mismatch`)은 줄 조각 작업이 지웠다.
        let style = styles.para_styles.get(para.para_shape_id as usize);
        // [hwpx-cowork] 2026-11-29 K9d: 깎이지 않은 계획은 저장 줄마다 후보 조각과 견준다(글 나눔 줄 수와 무관).
        let carved = plan.carved;
        if let Some(rows) = plan
            .text_rows
            .as_deref()
            // [hwpx-cowork] 2026-11-28 구조 정리 K8: 저장 줄 승인 들머리 줄 조각 `recut_stored_line`(K5k) — 안에서 같은
            // `approve_stored_rows` 를 같은 값으로 부른다(결과 그대로).
            .and_then(|planned| crate::renderer::composer::recut_stored_line(&para.line_segs, planned, carved))
        {
            plan.adopt_stored_rows(
                rows,
                style.map_or(0.0, |s| s.spacing_before),
                style.map_or(0.0, |s| s.spacing_after),
                engine.dpi,
            );
        }
    }
    // [hwpx-cowork] 2026-11-27 개체 — 들어감 검사: 들어감 검사의 한계는 본문 아래끝에서 각주 몫을 뺀 자리다 — 계획은 단
    // 아래끝까지만 보므로 여기서 각주 몫까지 본다. 본문 제한(flowWithText) 개체만 검사한다(제한 끔은 검사 없이 그 자리).
    // 계획에 없는 표·넘치는 표는 이 단에 놓을 수 없는 개체(넘김 신호·나뉨) — 순차 고리(조각 2·4).
    // [hwpx-cowork] 2026-11-30 K9e: 한계 = 각주 몫까지 본 자리 + 늘림(개체 속성 — 계획의 들어감 검사와 같은 값). 늘린 한계 안 개체는
    //
    // 아래 줄 수용이 되감기(`recover_first_row` — 회수)로 보낸다. d985f8f570 이 늘림을 뺀 까닭(k9ea-1 picture-edge-0-2000 쪽
    // 7 → 8)은 계획이 그림을 끌어올린 자리에 둔 탓이었고 9feb61657a(원래 자리)가 고쳤다.
    let limit = crate::renderer::px_to_hwpunit(
        st.inline_flow_column().y + st.available_height() + st.restricted_object_limit_extension(styles),
        engine.dpi,
    );
    let unplaced_table = para.controls.iter().enumerate().any(|(index, control)| {
        matches!(control, Control::Table(_)) && !plan.own_floats.iter().any(|own| own.control == index)
    });
    let overflowing = plan.own_floats.iter().any(|own| {
        !own.deferred
            && own.occupied.vertical.end > limit
            && para
                .controls
                .get(own.control)
                .and_then(crate::renderer::page_placement_list::control_common)
                .is_some_and(|common| common.flow_with_text)
    });
    // [hwpx-cowork] 2026-11-27 개체: 행·칸 나눔 표의 높이 예산은 본문 제한(flowWithText)과 무관하다. 제한을 끈 표도
    //
    // 보지 않음). 제한 끔이 생략하는 것은 들어감 검사뿐이다. 그래서 자연 자리에서 이 단을 넘는 나뉘는 표(`split_candidate_box` 와
    // 같은 조건 — 문단 기준·자리차지·비TAC·나눔 켬)는 제한과 관계없이 나뉨 경계(`ObjectPlanSplit` — 순차 고리의 `flow_table::place`·
    // 대기열이 조각 내기·다음 쪽을 정함)다. 계획은 제한 끈 표를 들어감 검사 없이 이 자리에 놓으므로 여기서 가른다(floats2
    // `fl2-bigrow-table-noflow`: 빈 앵커 + 70000 한 행 표 — 한/글 표만 다음 쪽, 앵커 줄 1980·뒤 글 3960 은 이 쪽).
    // [hwpx-cowork] 2026-11-28 개체: 나뉨 판정은 `split_candidate_box` 하나로 — 자연 자리(문단 위 + 세로 오프셋, 겹침 피하기 전)에서 본다.
    //
    // `ObjectPlanDeferred`)이다(G2 지적 1 — 계획의 밀린 자리 `own.occupied` 로 보면 PlanSplit 이 되었다). 계획 길의 문단 위 =
    // 계획 입력과 같은 `current_height + restored_trim`.
    let state: &TypesetState = st;
    let natural_top = state.current_height + restored_trim;
    let splits_here = plan.own_floats.iter().any(|own| {
        !own.deferred
            && matches!(para.controls.get(own.control), Some(Control::Table(table))
                if split_candidate_box(
                    state,
                    para,
                    para_idx,
                    own.control,
                    table,
                    natural_top,
                    styles,
                    measured_tables,
                    engine.dpi,
                )
                .is_some())
    });
    //
    if unplaced_table {
        return Ok(boundary(st, para_idx, Boundary::ObjectTableUnplaced));
    }
    if splits_here {
        return Ok(boundary(st, para_idx, Boundary::ObjectPlanSplit));
    }
    if overflowing {
        return Ok(boundary(st, para_idx, Boundary::ObjectPlanDeferred));
    }
    let style = styles.para_styles.get(para.para_shape_id as usize);
    let spacing_before = style.map_or(0.0, |s| s.spacing_before);
    // [hwpx-cowork] 2026-12-01 K9e 줄 범위: 줄 고리가 문단을 나눌 때 이 단에 드는 앞 줄 수 — 아래 넘침 갈래가 정한다.
    let mut split_rows: Option<usize> = None;
    // [hwpx-cowork] 2026-11-28 단 K9d-p2a: 수용은 하나(허용치 없음 — `exceeds_row_budget`).
    let mut fit_end = plan.page_fit_end(spacing_before, engine.dpi);
    // [hwpx-cowork] 한/글 2022: 표 밑의 빈 앵커도 마지막 글줄의 본체로 판정한다.
    // 고정 줄간격이 작아도(10pt 글자·1pt 전진) 표와 함께 다음 쪽으로 갈 수 있다.
    if !stored && crate::renderer::inline_flow::empty_anchor_single_float(para)
        && plan.own_floats.iter().any(|own| matches!(para.controls.get(own.control),
            Some(Control::Table(t)) if t.common.flow_with_text && t.common.allow_overlap))
    {
        if let Some(end) = plan.first_row_end(spacing_before, engine.dpi) {
            fit_end = fit_end.max(end);
        }
    }
    if plan.exceeds_row_budget(fit_end, st.available_height(), engine.dpi) {
        // [hwpx-cowork] 2026-11-27 개체: 넘친 줄은 되감기 대상이다. 넘친 줄이 이 문단 첫 줄이고 이 단에
        // 앞 내용이 있으면 되감기 목표는 이 문단 첫 줄(목표 조정은 첫 줄 목표를 바꾸지 않음 — 앞 문단으로 넓히는 것은
        // 앞 문단 '다음 문단과 함께' 때만이라 그때는 단 경계) — 개체 쪽 회수는 개체(`recover_first_row`). 그 밖(둘째 줄부터 넘침 =
        // 문단 나눔, 단 첫 줄, 이미 되감은 문단)은 단 후보 줄 수용 경계. 이 자리의 호출자(줄 수용)는 단 ① 이 옮길 때 바꾼다.
        let first_row_over = plan.first_row_end(spacing_before, engine.dpi).is_some_and(|end| {
            plan.exceeds_row_budget(end, st.available_height(), engine.dpi)
        });
        let previous_keeps_with_next = para_idx
            .checked_sub(1)
            .and_then(|index| paragraphs_all.get(index))
            .and_then(|previous| styles.para_styles.get(previous.para_shape_id as usize))
            .is_some_and(|previous| previous.keep_with_next);
        if first_row_over && !rewound && !st.current_items.is_empty() && !previous_keeps_with_next {
            let left = recover_first_row(st, para_idx, para, &plan, storage)?;
            st.advance_column_or_new_page_with_storage(storage)?;
            return place_paragraph_objects_in_column(
                engine, st, para_idx, para, styles, measured_tables, paragraphs_all, true, left, storage,
            );
        }
        // [hwpx-cowork] 2026-12-01 K9e 줄 범위 — 되감기: 첫 줄은 들고 뒤 줄이 넘치면 문단을 나눈다 — 개체(이 단 목록에 놓인
        // 표·그림)와 든 앞 줄은 이 단에, 넘친 줄부터 다음 단에서 잇는다(`TypesetEngine::continue_plan_rows`). 한/글 2022 값 사용자 문서
        // mwoa36214251ee 구역 1·2 문단 279(위 캡션 자리차지 표 + host 글 3줄, 앞 문단 keepWithNext): 표 쪽 52 56068, 첫 줄(글자 없는 앵커 줄
        // 글 높이 100) 쪽 52 64997 — 쪽 사용 65097, 둘째·셋째 줄 쪽 53 0·992. 종전에는 이 경계로 옛 표 길이 host 줄 셋을 모두 다음 쪽으로 보냈다.
        split_rows = if first_row_over {
            None
        } else {
            crate::renderer::typeset::inline_flow::plan_split_rows(st, &plan, para, styles, engine.dpi)
        };
        if split_rows.is_none() {
            return Ok(boundary(st, para_idx, Boundary::ColumnHostRowsOverBudget));
        }
    }
    let start = plan.start;
    let deferred: Vec<usize> = plan
        .own_floats
        .iter()
        .filter(|own| own.deferred)
        .map(|own| own.control)
        .collect();
    let cell_notes = |table: &crate::model::table::Table| {
        table.cells.iter().any(|cell| {
            cell.paragraphs
                .iter()
                .any(|p| p.controls.iter().any(|c| matches!(c, Control::Footnote(_))))
        })
    };
    if deferred
        .iter()
        .any(|&index| matches!(para.controls.get(index), Some(Control::Table(table)) if cell_notes(table)))
    {
        return Ok(boundary(st, para_idx, Boundary::NoteDeferredCellNotes));
    }
    let ladder_dirty = st.vpos_ladder_dirty;
    // [hwpx-cowork] 2026-12-01 K9e 줄 범위: 나누는 문단은 앞 줄만 이 단에 확정하고(개체 기록은 아래에서 이 단 목록에), 남은 줄은 개체를 다 끼운 뒤 잇는다.
    let rest_rows = match split_rows {
        Some(fitting) => {
            let rest = crate::storage::try_clone(&plan, storage)?;
            crate::renderer::typeset::inline_flow::commit_plan_head(
                st, para_idx, para, plan, fitting, spacing_before, engine.dpi, storage,
            )?;
            Some((rest, fitting))
        }
        None => {
            st.commit_inline_flow_with_storage(para_idx, para, plan, storage)?;
            None
        }
    };
    if restored_trim > 0.0 {
        st.consume_prev_flow_trim();
    }
    if stored && rest_rows.is_none() {
        // 계획 줄 = 저장 줄이라 저장 사다리는 그대로 유효하다(뒤 문단의 저장 원점 읽기를 끄지 않음).
        st.record_vpos_ladder_validity(ladder_dirty);
    }
    // 개체 기록은 문서 차례로 목록에 끼운다(계획이 같은 차례로 잰 자리).
    for (index, control) in para.controls.iter().enumerate() {
        // 개체: 되감기가 앞 단에 남긴 개체는 이미 그 단에 놓였다(`recover_first_row`) — 이 단에서 다시 내지 않는다.
        if left_behind.contains(&index) {
            continue;
        }
        match control {
            Control::Table(table) if deferred.contains(&index) => {
                //
                let Some(measured) = measured_tables
                    .iter()
                    .find(|m| m.para_index == para_idx && m.control_index == index)
                else {
                    continue;
                };
                let table_top =
                    crate::renderer::hwpunit_to_px(i32::from(table.outer_margin_top), engine.dpi);
                let occupied_bottom = table_top
                    + measured.total_height
                    + crate::renderer::hwpunit_to_px(i32::from(table.outer_margin_bottom), engine.dpi);
                st.mark_pre_emitted_host(para_idx);
                st.defer_stored_frame(crate::renderer::typeset::DeferredStoredFrameControl {
                    kind: crate::renderer::typeset::DeferredStoredFrameKind::Table,
                    para_index: para_idx,
                    control_index: index,
                    placement: crate::renderer::float_placement::ParagraphFloatPlacement {
                        flow: crate::renderer::float_placement::ParagraphFloatFlow::EmptyHost,
                        anchor_y: 0.0,
                        stored_host_origin: None,
                        stored_successor_line_origin: None,
                        table_left: None,
                        table_top,
                        occupied_bottom,
                    },
                    following_body_para_index: None,
                });
            }
            Control::Table(table) => {
                st.register_planned_own_table(para_idx, index, para, styles);
                // [hwpx-cowork] 2026-11-26 R6B: 칸 안 각주는 표를 놓은 뒤 이 쪽 각주로(종전 표 경로와 같은 등록 — 각주 몫).
                super::super::notes::register_unqueued_table_cells(st, table, para_idx, index, |st, footnote, source| {
                    engine.register_unqueued_table_footnote(st, footnote, source, paragraphs_all, styles);
                });
            }
            Control::Picture(_) | Control::Shape(_) | Control::Equation(_) if deferred.contains(&index) => {
                //
                // 본문 맨 위(대기열 — #8660 넘김과 같은 자리 `next_page_top_placement`). 글줄은 이 쪽에 이미 놓였다.
                if let Some(placement) = crate::renderer::float_placement::next_page_top_placement(control, true, engine.dpi) {
                    st.defer_computed_frame(crate::renderer::typeset::DeferredStoredFrameControl {
                        following_body_para_index: None,
                        kind: crate::renderer::typeset::DeferredStoredFrameKind::Picture,
                        para_index: para_idx,
                        control_index: index,
                        placement,
                    });
                }
            }
            Control::Picture(_) | Control::Shape(_) | Control::Equation(_) => {
                st.append_item_with_storage(
                    crate::renderer::pagination::PageItem::Shape {
                        para_index: para_idx,
                        control_index: index,
                    },
                    storage,
                )?;
                // [hwpx-cowork] 2026-11-27 개체 — 겹침 피하기: 글 뒤·글 앞 개체는 줄 고리 뒤에 놓인다 —
                // 줄을 밀지 않고 겹침 피하기 비교에서도 빠진다(목록 비교 면제). 자리는 자기 기준(쪽·종이·문단 위 + 오프셋).
                let avoid = !crate::renderer::inline_flow::skipped_by_line_pieces(control);
                st.register_side_wrap_picture(para_idx, index, para, Some(start), styles, avoid);
            }
            _ => {}
        }
    }
    if let Some((rest, fitting)) = rest_rows {
        engine.continue_plan_rows(
            st, para_idx, para, rest, fitting, spacing_before, styles, measured_tables, paragraphs_all, storage,
        )?;
    }
    Ok(Verdict::Placed)
}

/// [hwpx-cowork] 2026-11-27 개체 — 쪽 배치 목록 끼우기: 줄이 놓는 개체(TAC 표·쪽 기준 어울림 표)의 줄 계획 결정 — 옛
/// `try_place_reflowed_table_rows_with_storage`(앞 단·넘긴 단). 줄 계획(줄 조각·줄 메트릭)이 받는 문단인지는
/// 개체 종류(`supports_table_text_rows`·`supports_page_square_table_rows`)로 한 번 가른다. 넘치면 단 후보 줄 수용 경계 —
/// 새 단 처음 후보와 넘긴 단의 후보는 한 결정이다(계획이 없으면 그 단에 들어가지 않는 것과 같다 — 단 경계로).
#[allow(clippy::too_many_arguments)]
pub(in crate::renderer::typeset) fn place_line_rows<S: crate::storage::Storage>(
    engine: &TypesetEngine,
    st: &mut TypesetState,
    para_idx: usize,
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    measured_tables: &[MeasuredTable],
    storage: &S,
) -> Result<Verdict, S::Error> {
    if !crate::renderer::inline_flow::supports_table_text_rows_with_storage(para, storage)?
        && !crate::renderer::inline_flow::supports_page_square_table_rows(para)
    {
        return Ok(Verdict::NotThisEntry);
    }
    // [hwpx-cowork] 2026-12-08 rel-square r2: 나누는(행·칸 나눔) 쪽·종이 기준 어울림 표가 틀(쪽 = 본문, 종이 = 용지) 아래끝을 넘으면
    //
    // 표(NONE)는 넘친 채 그 쪽에 남는다(개체 크기·자리 들어감 평가는 문단 기준만). 한/글 2022 실측 fl_rel(원본·재저장 같음):
    // b-page-v47000-cell 47283 + 18095 → 다음 쪽 283 + 6905, b-page-v47000-h20000(NONE) 47283 + 20000 그 쪽.
    if para.controls.iter().enumerate().any(|(index, control)| {
        matches!(control, Control::Table(table)
            if crate::renderer::typeset::page_square_split_kind(table)
                && st.page_square_table_overflows_frame(
                    table,
                    measured_tables
                        .iter()
                        .find(|m| m.para_index == para_idx && m.control_index == index)
                        .map(|m| m.total_height),
                ))
    }) {
        return Ok(boundary(st, para_idx, Boundary::TableRowsFragmentOwner));
    }
    let build = |st: &TypesetState, start: f64, preceding: bool| {
        crate::renderer::typeset::inline_flow::plan::build_plan_with_storage(
            st.inline_flow_input(start, preceding),
            para,
            para_idx,
            styles,
            measured_tables,
            engine.dpi,
            storage,
        )
    };
    let Some(mut plan) = build(st, st.current_height, true)? else {
        // 줄 계획이 문단을 짓지 못함(줄 조각·TAC 줄 메트릭) — 순차 고리의 TAC 표 길(`object.table.sequential_tac`).
        return Ok(boundary(st, para_idx, Boundary::LineTableRowsUnbuilt));
    };
    // [hwpx-cowork] 2026-11-28 단 K9d-p2a: 수용은 하나(허용치 없음 — `exceeds_row_budget`).
    let exceeds = |plan: &crate::renderer::inline_flow::InlineFlowPlan, bottom, available| {
        plan.exceeds_row_budget(bottom, available, engine.dpi)
    };
    if exceeds(&plan, plan.occupied_end(), st.available_height()) {
        // 단독 행 나눔 표도 전체가 들어가면 공백과 같은 물리 줄을 공유한다.
        // 들어가지 않는 조각은 상태를 바꾸기 전에 기존 분할 소유자에게 돌려준다.
        if crate::renderer::inline_flow::standalone_table_fragment_owner_with_storage(para, storage)? {
            return Ok(boundary(st, para_idx, Boundary::TableRowsFragmentOwner));
        }
        if st.current_items.is_empty()
            || plan
                .rows
                .first()
                .is_none_or(|row| !exceeds(&plan, row.y + row.height, st.available_height()))
        {
            return Ok(boundary(st, para_idx, Boundary::ColumnRowsPrefixOrEmptyColumn));
        }
        let fits_fresh = build(st, 0.0, false)?
            .is_some_and(|candidate| !exceeds(&candidate, candidate.occupied_end(), st.base_available_height()));
        if !fits_fresh {
            return Ok(boundary(st, para_idx, Boundary::ColumnRowsPreviewOverBudget));
        }
        // 단 전진은 단 ① 의 몫(경계) — 여기서는 그 결과 단에서 한 번 더 짓는다.
        st.advance_column_or_new_page_with_storage(storage)?;
        match build(st, st.current_height, true)? {
            Some(candidate) if !exceeds(&candidate, candidate.occupied_end(), st.available_height()) => {
                plan = candidate;
            }
            _ => return Ok(boundary(st, para_idx, Boundary::ColumnRowsAdvancedOverBudget)),
        }
    }
    let anchor_start = st.current_height;
    st.commit_inline_flow_with_storage(para_idx, para, plan, storage)?;
    for (control, item) in para.controls.iter().enumerate() {
        if let Control::Table(table) = item {
            st.register_page_anchored_square_table_with_storage(para_idx, control, para, table, anchor_start, storage)?;
        }
    }
    Ok(Verdict::Placed)
}

///
/// 글자 범위(첫 줄)에 앵커가 든 비TAC 문단 기준 본문 제한 개체 — 쪽 목록·단 대기열의 기록을 지우고 문단과 함께 다음 단에서 다시 놓는다
/// (계획은 아직 이 단 상태에 쓰지 않았으므로 지울 기록은 없다 — 다음 쪽으로 넘겨 대기열에 갈 표도 넣지 않은 채 함께 간다). 그 밖의 첫 줄 개체
/// (본문 제한 끔)는 회수하지 않아 떠나는 단에 계획 자리로 남는다(`leave_object_on_leaving_column`). 둘째 줄부터 앵커가 든 개체는 줄
/// 고리가 아직 놓지 않은 개체라 문단과 함께 간다. 한/글 2022 값 object-s2_gaps `object-g-recover-0`(그림 17000×10000 제한 켬·그림 10000×4000
/// 제한 끔·표 3000 이 빈 쪽 끝 문단에 — 제한 끈 그림만 그 쪽 55440, 큰 그림 다음 쪽 0·표 10000·앵커 줄 13000)·`object-g-recover-1`(둘 다
/// 제한 켬 — 셋 다 다음 쪽 0·0·10000, 줄 13000)·object-s2 `object-none-0`(제한 끈 NONE 표 24000 이 47520 에 남고 앵커 줄만 다음 쪽 0),
/// compatlimit* `forward-table-*`. 반환 = 남긴 개체(새 단 계획이 건너뜀).
fn recover_first_row<S: crate::storage::Storage>(
    st: &mut TypesetState,
    para_idx: usize,
    para: &Paragraph,
    plan: &crate::renderer::inline_flow::InlineFlowPlan,
    storage: &S,
) -> Result<Vec<usize>, S::Error> {
    let starts: Vec<u32> = plan
        .text_rows
        .as_deref()
        .map(|rows| rows.iter().map(|row| row.text_start).collect())
        .unwrap_or_default();
    let mut stay = Vec::new();
    for own in plan.own_floats.iter().filter(|own| !own.deferred) {
        let Some(control) = para.controls.get(own.control) else {
            continue;
        };
        let Some(common) = crate::renderer::page_placement_list::control_common(control) else {
            continue;
        };
        let line = if starts.len() < 2 {
            0
        } else {
            crate::renderer::composer::control_slot_line_index_with_starts_with_storage(
                para,
                own.control,
                starts.iter().copied(),
                storage,
            )?
            .unwrap_or(0)
        };
        // 회수 대상 = 비TAC · 문단 기준 · 본문 제한. 첫 줄 밖 개체는 아직 놓이지 않았다.
        let recovered = !common.treat_as_char
            && common.vert_rel_to == crate::model::shape::VertRelTo::Para
            && common.flow_with_text;
        if line == 0 && !recovered {
            stay.push(own.control);
        }
    }
    for &index in &stay {
        let Some(own) = plan.own_floats.iter().find(|own| own.control == index) else {
            continue;
        };
        let Some(common) = para
            .controls
            .get(index)
            .and_then(crate::renderer::page_placement_list::control_common)
        else {
            continue;
        };
        let occupied = crate::storage::try_clone(&own.occupied, storage)?;
        let table = match para.controls.get(index) {
            Some(Control::Table(table)) => Some(&**table),
            _ => None,
        };
        st.leave_object_on_leaving_column(para_idx, index, common, occupied, table, storage)?;
    }
    Ok(stay)
}

/// [hwpx-cowork] 2026-11-27 개체 조각 2b-2 — 나뉘는 표의 원점(세로 오프셋, 겹침 피하기 밀림)·첫 조각 남은 높이·차지 상자
///
/// - `origin_hu` = 차지 상자 위끝(문단 위 + 세로 오프셋, 같은 쪽 앞 개체가 밀면 그 아래 — 쪽 배치 목록 겹침 피하기).
/// - `budget_hu` = 첫 조각 남은 높이 A(단 높이 − 1 − 문단 위 − 세로 오프셋, 본문 제한이면 각주 몫 뺀 가용 높이) − 바깥 위아래 여백 −
///   위/아래 캡션(간격 + 줄; 첫 조각이라 위 캡션도) — 음수면 0. 표 조각 예산은 A − (noAdjust 면 1, 아니면 100)이다.
///
///   이어 놓는 표(조각 4)가 참을 준다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[allow(dead_code)] // 칸은 표 조각 소비 커밋(블록 표 진입)이 읽는다 — 그 커밋에서 지운다.
pub(in crate::renderer::typeset) struct SplitTableDecision {
    pub origin_hu: i32,
    pub budget_hu: i32,
    pub force_first_row: bool,
}

/// 문단에서 새로 놓는 나뉘는 표(`split_table_origin` 과 같은 대상 — 자연 자리에서 이 단을 넘는 문단 기준 자리차지 비TAC 표, 행·칸 나눔
/// 켬)의 결정. 대상이 아니면 `None`.
#[allow(clippy::too_many_arguments)]
pub(in crate::renderer::typeset) fn split_table_decision(
    st: &TypesetState,
    para: &Paragraph,
    para_idx: usize,
    ctrl_idx: usize,
    table: &crate::model::table::Table,
    para_start_height: f64,
    styles: &ResolvedStyleSet,
    measured_tables: &[MeasuredTable],
    dpi: f64,
) -> Option<SplitTableDecision> {
    let (own, holder) = split_candidate_box(st, para, para_idx, ctrl_idx, table, para_start_height, styles, measured_tables, dpi)?;
    let common = &table.common;
    let column_top_hu = crate::renderer::px_to_hwpunit(holder.column.y, dpi);
    let candidate = crate::renderer::page_placement_list::PlacementCandidate::from_common(
        para_idx,
        ctrl_idx,
        common,
        own.horizontal.clone(),
        own.vertical.clone(),
    );
    let top = st.placement_list.push_below_earlier(&candidate, styles.flow_options.require_both_overlap);
    let para_top_hu = crate::renderer::px_to_hwpunit(para_start_height, dpi);
    let offset = crate::renderer::object_alignment::vertical_offset_hu(common, styles.flow_options.extend_vert_limit);
    let caption = crate::renderer::composer::tac_caption_extra_height_hu(table.caption.as_ref());
    let margins = i32::from(table.outer_margin_top).max(0) + i32::from(table.outer_margin_bottom).max(0);
    // 세로 예산 = 본문(단) 높이 − 1: 본문 제한이면 각주 몫을 뺀 가용 높이, 제한 끔은 각주를 빼지 않는다.
    let column_height = if common.flow_with_text { st.available_height() } else { st.base_available_height() };
    let available_hu = crate::renderer::px_to_hwpunit(column_height, dpi).saturating_sub(1);
    let budget_hu = available_hu
        .saturating_sub(para_top_hu)
        .saturating_sub(offset)
        .saturating_sub(margins)
        .saturating_sub(caption)
        .max(0);
    Some(SplitTableDecision {
        origin_hu: top.saturating_sub(column_top_hu),
        budget_hu,
        force_first_row: false,
    })
}

/// 단 하나의 자리식 틀(`ObjectPlacementFrame` — 문단 위·단·쪽·종이)과 그 안의 나뉘는 표 후보의 차지 상자.
pub(in crate::renderer::typeset) struct SplitCandidateFrame {
    column: crate::renderer::page_layout::LayoutRect,
    container: crate::renderer::page_layout::LayoutRect,
    paper: crate::renderer::page_layout::LayoutRect,
    body: crate::renderer::page_layout::LayoutRect,
    paragraph_y: f64,
    alignment: crate::model::style::Alignment,
    dpi: f64,
    extend_vert_limit: bool,
}

impl SplitCandidateFrame {
    /// 이 단에서 문단 위(`para_start_height` — 단 상대 px)에 놓는 문단 기준 개체의 자리식 틀(문단 위 + 세로 오프셋 — 문단 여백 안 단).
    fn at_paragraph(
        st: &TypesetState,
        para: &Paragraph,
        para_start_height: f64,
        styles: &ResolvedStyleSet,
        dpi: f64,
    ) -> Self {
        let column = st.inline_flow_column();
        let style = styles.para_styles.get(para.para_shape_id as usize);
        let left = style.map_or(0.0, |s| s.margin_left);
        let right = style.map_or(0.0, |s| s.margin_right);
        SplitCandidateFrame {
            container: crate::renderer::page_layout::LayoutRect {
                x: column.x + left,
                width: (column.width - left - right).max(0.0),
                ..column
            },
            column,
            paper: crate::renderer::page_layout::LayoutRect {
                x: 0.0,
                y: 0.0,
                width: st.layout.page_width,
                height: st.layout.page_height,
            },
            body: st.layout.body_area,
            paragraph_y: column.y + para_start_height,
            alignment: style.map_or(crate::model::style::Alignment::Left, |s| s.alignment),
            dpi,
            extend_vert_limit: styles.flow_options.extend_vert_limit,
        }
    }

    fn frame(&self) -> crate::renderer::float_placement::ObjectPlacementFrame<'_> {
        crate::renderer::float_placement::ObjectPlacementFrame {
            container: &self.container,
            column: &self.column,
            body: &self.body,
            paper: &self.paper,
            paragraph_y: self.paragraph_y,
            alignment: self.alignment,
            dpi: self.dpi,
            extend_vert_limit: self.extend_vert_limit,
        }
    }
}

/// [hwpx-cowork] 2026-11-27 개체 — 나뉘는 표 원점(G2 2b-2 ② — 원점 셈 하나): 나뉘는 표 후보(문단 기준 자리차지
/// 비TAC 표, 행·칸 나눔 켬)가 자연 자리(문단 위 + 세로 오프셋)에서 이 단 아래끝을 넘으면 그 차지 상자(쪽 절대 HU)와 자리식 틀.
/// `split_table_origin`(앞 개체와의 겹침 피하기)과 `split_table_decision`(표 조각에 넘길 원점·첫 조각 예산)이 같은 상자를 쓴다.
#[allow(clippy::too_many_arguments)]
fn split_candidate_box(
    st: &TypesetState,
    para: &Paragraph,
    para_idx: usize,
    ctrl_idx: usize,
    table: &crate::model::table::Table,
    para_start_height: f64,
    styles: &ResolvedStyleSet,
    measured_tables: &[MeasuredTable],
    dpi: f64,
) -> Option<(FrameExclusion, SplitCandidateFrame)> {
    use crate::model::shape::{TextWrap, VertRelTo};
    let common = &table.common;
    if common.treat_as_char
        || common.text_wrap != TextWrap::TopAndBottom
        || common.vert_rel_to != VertRelTo::Para
        || table.layout_page_break() == crate::model::table::TablePageBreak::None
    {
        return None;
    }
    let column = st.inline_flow_column();
    let frame = SplitCandidateFrame::at_paragraph(st, para, para_start_height, styles, dpi);
    let measured = measured_tables
        .iter()
        .find(|m| m.para_index == para_idx && m.control_index == ctrl_idx);
    let own = crate::renderer::inline_flow::table_occupied(&frame.frame(), table, measured)?;
    // remaining_height: 자연 자리에서 이 단을 넘는 표만 나뉜다(들어가는 표는 이 결정의 대상이 아니다).
    // [hwpx-cowork] 2026-12-08 첫 줄 한/글 차례: '넘는다'의 한계는 개체 예산(`object_available_height`) — 본문 제한 0 문단 기준 표는
    // 이 쪽에 이미 선 각주 몫을 보지 않는다(개체 크기·자리는 본문 제한 1 개체만 잰다). 한/글 2022 fl_note line-f0: 표 끝 55586 이
    // 각주를 뺀 본문 끝(55325)을 넘어도 표는 통째로 이 쪽(51586, h4000), 넘는 것은 host 둘째 줄(다음 쪽 vpos 0 — 줄 고리 되감기).
    // 종전 한계(`available_height`)로는 이 표가 나뉨 경계로 가서 계산 host 꼬리가 사라졌다.
    // [hwpx-cowork] 겹침 허용 + 본문 제한인 단독 표도 빈 앵커의 줄을 놓기 전에
    // remaining_height → 표 조각 하나로 마지막 행의 여분을 먼저 판정한다. 한/글 2022에서
    // 본문 잔여 101 HU면 그대로, 100 HU면 끝 행만 1 HU 줄고, 셀 내용과 안 여백이
    // 안 들어가면 행이 나뉜다. 표 자체가 들어간다는 이유로 줄 고리가 통째로 넘기지 않게 한다.
    let mut bottom = crate::renderer::px_to_hwpunit(column.y + st.object_available_height(common), dpi);
    if common.flow_with_text && common.allow_overlap
        && crate::renderer::inline_flow::empty_anchor_single_float(para)
        && crate::renderer::para_has_no_stored_line_segs(para)
    {
        let inset = crate::renderer::float_placement::rowbreak_fragment_bottom_inset_hu(table);
        // 조각을 맞추고도 빈 줄 본체가 하단 여유보다 크면 줄 고리의 회수가 우선이다.
        if para.line_segs.first().is_some_and(|line| line.line_height <= inset) {
            bottom = bottom.saturating_sub(inset).saturating_sub(1);
        }
    }
    if own.vertical.end <= bottom {
        return None;
    }
    Some((own, frame))
}

/// 나뉘는 표의 원점 결정 — 앞 개체 기록(그리기 자리)과 함께.
pub(in crate::renderer::typeset) struct SplitTableOrigin {
    /// 같은 문단에서 이 표보다 먼저 놓인 개체(문서 차례·순차 고리 차례 모두 앞) — (조판 부호 번호, 차지 상자 쪽 절대 HU).
    pub siblings: Vec<(usize, FrameExclusion)>,
}

/// [hwpx-cowork] 2026-11-27 개체 — 겹침 피하기: 나뉘는 표의 원점. 옛 길(같은 문단 앞 개체와의
/// 2차원 겹침을 따로 판정)와 쌓인 높이 되돌림을 대신한다. 표 = 문단 기준 자리차지 비TAC, 행·칸 나눔 켬, 자연 자리(문단 위 +
/// 세로 오프셋)에서 이 단 아래끝을 넘는 표(나뉘는 표). 원점은 같은 쪽 배치 목록(사본)에 앞 개체를 끼운 뒤의
/// 겹침 피하기 결과다: 본문 제한 끈 표는 겹침 단계를 건너뛰어 자연 자리 그대로(한/글 2022 object-s2 `object-over-0`·`object-apart-0`:
/// 표 47520 → 18141 + 5859), 본문 제한 표는 앞 개체가 밀지 않으면 자연 자리(`object-apart-1`·r6b3 `r6b3-side-split`), 밀면
/// `None`(밀린 자리에서 들어가지 않으면 넘김 — `object-over-1`, 대기열은 조각 4 전까지 순차 고리). 앞 개체 = 문서 차례로 앞이고
/// 순차 고리에서도 먼저 나오는 그림·도형·표(문서 위치 차례). 글 뒤/앞·TAC 앞 개체는 목록 비교에서 빠진다.
#[allow(clippy::too_many_arguments)]
pub(in crate::renderer::typeset) fn split_table_origin(
    st: &TypesetState,
    para: &Paragraph,
    para_idx: usize,
    ctrl_idx: usize,
    table: &crate::model::table::Table,
    placed_before: &[usize],
    para_start_height: f64,
    styles: &ResolvedStyleSet,
    measured_tables: &[MeasuredTable],
    dpi: f64,
) -> Option<SplitTableOrigin> {
    let (own, holder) = split_candidate_box(st, para, para_idx, ctrl_idx, table, para_start_height, styles, measured_tables, dpi)?;
    let frame = holder.frame();
    let measured = |ci: usize| {
        measured_tables
            .iter()
            .find(|m| m.para_index == para_idx && m.control_index == ci)
    };
    let common = &table.common;
    let mut list = st.placement_list.clone();
    let mut siblings = Vec::new();
    // 앞 개체가 없으면 순차 고리의 흐름이 곧 자연 자리다(쌓인 흐름 없음) — 원점을 다시 줄 일이 없다.
    let mut earlier = 0usize;
    for &ci in placed_before.iter().filter(|&&ci| ci < ctrl_idx) {
        let Some(control) = para.controls.get(ci) else {
            continue;
        };
        let Some(sibling) = crate::renderer::page_placement_list::control_common(control) else {
            continue;
        };
        if sibling.treat_as_char {
            continue;
        }
        let occupied = match control {
            Control::Picture(picture) => frame.picture_occupied(picture, para, ci, styles),
            Control::Shape(shape) => frame.shape_occupied(shape),
                Control::Equation(equation) => frame.equation_occupied(equation),
            Control::Table(prev) => crate::renderer::inline_flow::table_occupied(&frame, prev, measured(ci)),
            _ => None,
        };
        let Some(occupied) = occupied else {
            continue;
        };
        earlier += 1;
        let candidate = crate::renderer::page_placement_list::PlacementCandidate::from_common(
            para_idx,
            ci,
            sibling,
            occupied.horizontal.clone(),
            occupied.vertical.clone(),
        );
        // 이미 다른 규칙이 그 개체의 기록을 두었으면 목록 자리는 그 기록이 맞다(덮지 않는다).
        if list.get(para_idx, ci).is_none() {
            let _ = list.insert_with_storage(
                crate::renderer::page_placement_list::PlacedObject::from_candidate(
                    &candidate,
                    sibling.z_order,
                    Some(occupied.clone()),
                ),
                &crate::storage::Unbounded,
            );
        }
        if matches!(control, Control::Picture(_) | Control::Shape(_) | Control::Equation(_)) {
            siblings.push((ci, occupied));
        }
    }
    let candidate = crate::renderer::page_placement_list::PlacementCandidate::from_common(
        para_idx,
        ctrl_idx,
        common,
        own.horizontal.clone(),
        own.vertical.clone(),
    );
    let top = list.push_below_earlier(&candidate, styles.flow_options.require_both_overlap);
    if earlier == 0 || top > own.vertical.start {
        return None;
    }
    Some(SplitTableOrigin { siblings })
}

/// [hwpx-cowork] 2026-11-27 개체: 표 문단 순차 고리의 나뉘는 표 결정 — 고리가 개체를 놓기 전에 한 번(G2 3번 — 앞 개체를
/// 흐름에 쌓은 뒤 되돌리지 않는다). 문서 차례(`ctrl_order`)로 처음 나뉘는 표(`split_table_origin`)와, 그보다 앞서 같은 쪽 목록에
/// 놓이는 그림·도형의 차지 상자(자리식 — 문단 위 + 세로 오프셋), 그리고 그 표의 원점(문단 위 — 앞 개체가 밀지 않았음을
/// `split_table_origin` 이 확인). 앞 표가 있으면 그 표는 순차 고리의 블록 표 진입이 놓고 흐름을 쓰지만(조각 3 이 지움), 나뉘는
/// 표의 원점은 이 결정의 값이다(묶음 object-b: 첫 표만 보던 시안은 사본 표 #1 을 앞 표 흐름 997HU 아래에 놓았다 — 한/글 13628)
/// — 이 모듈의 겹침 피하기.
pub(in crate::renderer::typeset) struct SplitTablePlan {
    pub table: usize,
    origin: f64,
    siblings: Vec<(usize, FrameExclusion)>,
}

impl SplitTablePlan {
    /// 나뉘는 표의 흐름 출발점(단 상대 px — 문단 위).
    pub fn origin(&self) -> f64 {
        self.origin
    }

    fn sibling(&self, control: usize) -> Option<&FrameExclusion> {
        self.siblings.iter().find(|(ci, _)| *ci == control).map(|(_, occupied)| occupied)
    }
}

#[allow(clippy::too_many_arguments)]
pub(in crate::renderer::typeset) fn plan_split_table(
    st: &TypesetState,
    para: &Paragraph,
    para_idx: usize,
    ctrl_order: &[usize],
    para_start_height: f64,
    styles: &ResolvedStyleSet,
    measured_tables: &[MeasuredTable],
    dpi: f64,
) -> Option<SplitTablePlan> {
    ctrl_order.iter().enumerate().find_map(|(pos, &table_idx)| {
        let Some(Control::Table(table)) = para.controls.get(table_idx) else {
            return None;
        };
        let origin = split_table_origin(
            st,
            para,
            para_idx,
            table_idx,
            table,
            &ctrl_order[..pos],
            para_start_height,
            styles,
            measured_tables,
            dpi,
        )?;
        Some(SplitTablePlan { table: table_idx, origin: para_start_height, siblings: origin.siblings })
    })
}

/// [hwpx-cowork] 2026-11-27 개체 — 쪽 배치 목록 끼우기: 나뉘는 표보다 먼저 놓인 그림·도형은 결정한 차지
/// 상자(자리식 — 겹침 피하기로 밀리지 않은 자리)에 놓고 흐름을 쓰지 않는다 — 뒤 흐름 원점 = 문단 위(옛 쌓인 높이 되돌림을 대신
/// — 한/글 2022 r6b3 `r6b3-side-split`: 그림 47520, 표 47520). 순차 고리의 도형 길(`place_table_host_shape_with_storage`)은 이
/// 개체에 오지 않는다. 그 개체가 이 결정의 앞 개체가 아니면 `SiblingEmit::NotSibling`(순차 고리의 도형 길이 놓음 — 기록
/// `object.pf.sequential_shape`, 개체마다 한 줄 — 진입 한 줄과 따로 세는 개체 단위 기록).
pub(in crate::renderer::typeset) enum SiblingEmit {
    Emitted,
    NotSibling,
}

#[allow(clippy::too_many_arguments)]
pub(in crate::renderer::typeset) fn emit_split_sibling<S: crate::storage::Storage>(
    st: &mut TypesetState,
    plan: Option<&SplitTablePlan>,
    para_idx: usize,
    ctrl_idx: usize,
    para: &Paragraph,
    para_start_height: f64,
    styles: &ResolvedStyleSet,
    storage: &S,
) -> Result<SiblingEmit, S::Error> {
    let Some(occupied) = plan.and_then(|plan| plan.sibling(ctrl_idx)).cloned() else {
        return Ok(SiblingEmit::NotSibling);
    };
    st.append_item_with_storage(
        crate::renderer::pagination::PageItem::Shape {
            para_index: para_idx,
            control_index: ctrl_idx,
        },
        storage,
    )?;
    st.register_side_wrap_picture(para_idx, ctrl_idx, para, Some(para_start_height), styles, false);
    st.record_line_loop_float_placement(
        para_idx,
        ctrl_idx,
        para,
        &occupied,
        para_start_height,
        para_start_height,
        styles,
    );
    Ok(SiblingEmit::Emitted)
}

/// [hwpx-cowork] 2026-11-30 K9e (mwoi74 표 291) — 되풀이 머리행
/// (repeatHeader 이고 pageBreak ≠ 나누지 않음)은 행 예산 없이 첫 조각에 행 안 자름 없이 통째로 든다.
///
/// 첫 조각의 최소 내용은 머리행 전체다. `rows_h` = 행 공간 표의 행 높이(측정·컷의 큰 값),
/// `remaining` = 캡션·여백을 뺀 이 쪽의 행 자리(px). 머리행이 없거나 나누지 않는 표·글자처럼 표면 None.
/// 한/글 2022 값 mwoi74 구역 1 표 291(5열, 머리행 두 줄 2212, 위 캡션 1100 + 850): 쪽 52 남은 3919 에 캡션 + 머리행이 안 들어
/// 표는 쪽 53 에 통째로.
pub(in crate::renderer::typeset) fn repeated_header_rows_overflow(
    table: &crate::model::table::Table,
    rows_h: &[f64],
    cell_spacing: f64,
    remaining: f64,
) -> bool {
    repeated_header_rows_height(table, rows_h, cell_spacing).is_some_and(|header_h| header_h > remaining + 0.5)
}

/// 되풀이 머리행(repeatHeader 이고 pageBreak ≠ 나누지 않음, 글자처럼 아님)의 높이 합(px). 아니면 None.
pub(in crate::renderer::typeset) fn repeated_header_rows_height(
    table: &crate::model::table::Table,
    rows_h: &[f64],
    cell_spacing: f64,
) -> Option<f64> {
    if !table.repeat_header
        || table.common.treat_as_char
        || matches!(table.layout_page_break(), crate::model::table::TablePageBreak::None)
    {
        return None;
    }
    let header_rows = table.leading_header_rows();
    if header_rows.is_empty() {
        return None;
    }
    Some(
        header_rows
            .iter()
            .map(|&row| rows_h.get(row).copied().unwrap_or(0.0))
            .sum::<f64>()
            + cell_spacing * header_rows.len().saturating_sub(1) as f64,
    )
}

/// 새 배치 조각 0 에 들어야 하는 최소 행 몫(px) — 되풀이 머리행이면 머리행 전체,
/// 아니면 첫 행. 쪽 넘김 판정(`table/block/prepare.rs`)과 '다음 문단과 함께'(`section/heading.rs`)가 같이 읽는다.
pub(in crate::renderer::typeset) fn first_piece_min_rows_height(
    table: &crate::model::table::Table,
    rows_h: &[f64],
    cell_spacing: f64,
) -> f64 {
    repeated_header_rows_height(table, rows_h, cell_spacing)
        .unwrap_or_else(|| rows_h.first().copied().unwrap_or(0.0))
}

///
/// 쪽 목록의 앞 개체에 밀리면(겹침 피하기가 위끝을 내림) 밀린 자리에서 나누지 않고 표를 통째로 다음 쪽(단) 대기열로 보낸다.
///
/// 표(오프셋 3000)는 14쪽 0..65661 + 15쪽 0..6339, 앵커 글 13쪽 7980, 뒤 글 54 = 13쪽 9960. 목록은 지금 단의 쪽 배치 목록(들머리가 앞 개체를 끼운 뒤).
#[allow(clippy::too_many_arguments)]
pub(in crate::renderer::typeset) fn split_table_pushed_by_earlier(
    st: &TypesetState,
    para: &Paragraph,
    para_idx: usize,
    ctrl_idx: usize,
    table: &crate::model::table::Table,
    para_start_height: f64,
    styles: &ResolvedStyleSet,
    measured_tables: &[MeasuredTable],
    dpi: f64,
) -> bool {
    let Some((own, _)) =
        split_candidate_box(st, para, para_idx, ctrl_idx, table, para_start_height, styles, measured_tables, dpi)
    else {
        return false;
    };
    let candidate = crate::renderer::page_placement_list::PlacementCandidate::from_common(
        para_idx,
        ctrl_idx,
        &table.common,
        own.horizontal.clone(),
        own.vertical.clone(),
    );
    st.placement_list.push_below_earlier(&candidate, styles.flow_options.require_both_overlap) > own.vertical.start
}

///
/// 겹침 피하기를 한다 — 단 위끝에 놓은 차지 상자가 그 단 목록의 앞 개체(먼저 꺼낸 띠 대기열 조각 등)에 밀리고, 밀린 자리에서 단을 넘으면
/// 나누지 않고 다시 대기열(다음 단/쪽). 한/글 2022 값 mwk6n90e88937c 문단 3 표: 쪽 1~3(앞 표 조각이 단 전체)·쪽 4(앞 표 끝 조각
/// 0..17881 아래로 밀려 넘침) 넘어가 쪽 5 맨 위에 놓임. 문단 16 표(캡션 위): 쪽 21(앞 표 끝 조각 0..49609) 넘어가 쪽 22 맨 위.
pub(in crate::renderer::typeset) fn queued_table_pushed_at_column_top(
    st: &TypesetState,
    para: &Paragraph,
    para_idx: usize,
    ctrl_idx: usize,
    table: &crate::model::table::Table,
    whole_height: f64,
    styles: &ResolvedStyleSet,
    dpi: f64,
) -> bool {
    if st.placement_list.entries().is_empty() {
        return false;
    }
    let Some(own) = st.square_table_fragment_exclusion(para, table, styles, 0.0, whole_height) else {
        return false;
    };
    let candidate = crate::renderer::page_placement_list::PlacementCandidate::from_common(
        para_idx,
        ctrl_idx,
        &table.common,
        own.horizontal.clone(),
        own.vertical.clone(),
    );
    let top = st.placement_list.push_below_earlier(&candidate, styles.flow_options.require_both_overlap);
    if top <= own.vertical.start {
        return false;
    }
    let column = st.inline_flow_column();
    let limit = crate::renderer::px_to_hwpunit(column.y + st.base_available_height(), dpi);
    top + (own.vertical.end - own.vertical.start) > limit
}

/// [hwpx-cowork] 2026-12-01 K9e — 세로 오프셋으로 내려온 나뉘는 표의 띠 위 조각: 이 단을 넘는 나뉘는 표가
/// 앞 개체에 밀리지 않고 세로 오프셋으로 내려와, 차지 상자 위끝(바깥 위 여백 포함)이 앵커 줄 아래끝(`anchor_bottom` — 단 상대 px)보다
/// 아래에 있으면 참 — 그 사이가 뒤 문단 줄이 드는 띠 위 자리다. 오프셋 0 이면 위끝 = 앵커 줄 위라 거짓(종전 길 그대로).
/// 한/글 2022 값 mwk6n90e88937c 문단 1: 앵커 줄 1600..2600, 표 12479(오프셋 10879) — 뒤 문단 2~7 첫 줄이 2600~11280 에 든다.
#[allow(clippy::too_many_arguments)]
pub(in crate::renderer::typeset) fn split_table_leaves_band_room(
    st: &TypesetState,
    para: &Paragraph,
    para_idx: usize,
    ctrl_idx: usize,
    table: &crate::model::table::Table,
    para_start_height: f64,
    anchor_bottom: f64,
    styles: &ResolvedStyleSet,
    measured_tables: &[MeasuredTable],
    dpi: f64,
) -> bool {
    if crate::renderer::float_placement::signed_hwpunit(table.common.vertical_offset) <= 0 {
        return false;
    }
    let Some((own, frame)) =
        split_candidate_box(st, para, para_idx, ctrl_idx, table, para_start_height, styles, measured_tables, dpi)
    else {
        return false;
    };
    let candidate = crate::renderer::page_placement_list::PlacementCandidate::from_common(
        para_idx,
        ctrl_idx,
        &table.common,
        own.horizontal.clone(),
        own.vertical.clone(),
    );
    if st.placement_list.push_below_earlier(&candidate, styles.flow_options.require_both_overlap) > own.vertical.start {
        return false;
    }
    own.vertical.start > crate::renderer::px_to_hwpunit(frame.column.y + anchor_bottom, dpi)
}

/// [hwpx-cowork] 2026-12-01 X-square-side — 문단 개체를 문서 차례로 쪽 배치 목록에 놓고, 앵커 줄은
/// 목록의 어울림 상자를 옆으로 피하고 자리차지 띠 위에 남으며, 나뉘는 표는 다음 쪽 대기열로: 띠 대기열(`TopBottomBand`) 갈래가 받는 앵커 문단 —
/// 저장 줄 없고 보이는 글이 없으며, 이 표(`ctrl_idx`) 말고는 구역·단 정의와 이 표 앞에서 이 단에 이미 통째로 놓인 글자처럼 아닌
/// 옆·글 뒤·글 앞 표(어울림·글 뒤·글 앞 — 앵커 줄을 세로로 밀지 않고 옆으로만 깎음)만 든 문단. 그 밖의 개체·조판 부호가 있으면 거짓(종전 길).
/// 한/글 2022 값 mwy9ont77526ec 문단 0(구역·단 정의 + 위 캡션 어울림 표 + 오프셋 13345 자리차지 나뉘는 표): 앵커 줄 쪽 0 y 0
/// horzpos 19305(어울림 표 차지 폭 = 18739 + 바깥 여백 283·283), 뒤 문단 1·2 가 쪽 0 띠 위(1600·3200), 표는 쪽 0 13345 ~ 쪽 1 0.
/// 종전(빈 앵커·조판 부호 하나만)은 mwk6n90e88937c 문단 1 — 이 판정은 그 꼴을 그대로 받는다.
pub(in crate::renderer::typeset) fn band_anchor_host_controls(
    st: &TypesetState,
    para: &Paragraph,
    para_idx: usize,
    ctrl_idx: usize,
) -> bool {
    use crate::model::shape::TextWrap;
    // [hwpx-cowork] 2026-12-09 held-cases: '저장 줄 없음' 조건을 걷었다 — 한/글 2022 실측 fl_minkeep t-r1240~1876 재저장본(앵커 빈 줄에 저장 줄
    // 있음)이 원본과 바이트까지 같다(뒤 첫 문단 1980 은 띠 위 제자리, 띠에 걸린 둘째 문단은 이어진 조각 아래). 종전 저장 줄 앵커는 띠 대기열을
    // 타지 않아 이어진 조각을 첫 조각 바로 뒤에 놓고 뒤 첫 문단까지 그 아래로 밀었다(25560).
    //
    // 모든 글줄을 표 띠 위에 이미 확정했으면(`FullParagraph` + `inline_flow_plans`) 빈 앵커와 같이
    // 남은 띠 위 공간에 뒤 문단 줄이 들어올 수 있다(한/글 2022 실측 probe_objects_splithost_band
    // p15..p17: p15 1줄 0..1100, 표 vOff=4500 → p16 쪽 14 y=1980 표 위, p17 쪽 15 y=25282 끝 조각 뒤).
    if crate::renderer::typeset::para_has_visible_text(para) {
        let host_committed_above = st.inline_flow_plans.contains_key(&para_idx)
            && st.current_items.iter().any(|item| {
                matches!(item, crate::renderer::pagination::PageItem::FullParagraph { para_index }
                    if *para_index == para_idx)
            });
        if !host_committed_above {
            return false;
        }
    }
    para.controls.iter().enumerate().all(|(ci, control)| {
        if ci == ctrl_idx {
            return true;
        }
        match control {
            Control::SectionDef(_)
            | Control::ColumnDef(_)
            | Control::Header(_)
            | Control::Footer(_)
            | Control::PageNumberPos(_)
            | Control::PageNumCtrl(_)
            | Control::Field(_) => true,
            other if crate::renderer::composer::control_is_zero_width_line_item(other) => true,
            Control::Table(t) => {
                ci < ctrl_idx
                    && !t.common.treat_as_char
                    && matches!(
                        t.layout_text_wrap(),
                        TextWrap::Square | TextWrap::BehindText | TextWrap::InFrontOfText
                    )
                    && st.current_items.iter().any(|item| {
                        matches!(item, crate::renderer::pagination::PageItem::Table { para_index, control_index }
                            if *para_index == para_idx && *control_index == ci)
                    })
            }
            _ => false,
        }
    })
}

/// [hwpx-cowork] 2026-12-07 틀 길 host 들머리(`place_frame_host_objects`)의 결과. `AdvanceColumn` 은 이 문단의 첫 글줄이 이 단에
/// 들지 않아(단 하나 채우기 줄 수용 → 되감기 — 개체/: 넘친 줄이 문단 첫 줄이고 이 단에 앞 내용이 있으면 되감기 목표 =
/// 이 문단 첫 줄) 문단 전체를 다음 단에서 다시 놓아야 한다는 뜻이다 — 아무것도 확정하지 않은 채 돌아오고, 부르는 쪽이 단을 넘긴다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in crate::renderer::typeset) enum FrameHostEntry {
    NotHandled,
    Handled,
    AdvanceColumn,
}

/// [hwpx-cowork] 2026-11-30 K9e (B)② 1차 — 단 하나 채우기 → 차수별 개체 놓기(차수 1, 개체 놓기 — 개체 크기·자리 자리식·겹침 피하기·쪽 배치 목록 끼우기 목록) →
/// line_build(줄 짓기 — 줄 자리·가로 조각 깎기가 목록의 자리차지 띠를 피함) → 줄 간격·격자 셈: 표 host 문단의 들머리를
/// 문단 하나에서 정한다. 문단의 개체가 모두 글자처럼 아닌 자리차지·문단 기준·세로 오프셋 0 의 표·그림·도형이고(칸 안 각주 없음), 보이는
/// 글이 있고, 머리를 틀 길이 받고, 그 개체들이 겹침 피하기로 쌓인 자리에서 모두 이 단 안에서 끝나고(1차 — 나뉘는 표가 있으면 옛 길),
/// 틀 길 글줄 계획이 이 단에 들어가면: 개체를 그 자리로 목록에 끼우고(줄 조각 배제 = 단 전폭 띠) 그리기 항목·배치 기록을
/// 내며(`leave_object_on_leaving_column` — 표는 `Exclusion` 기록, 그림·도형은 줄 고리 기록 — 자리는 이 결정의 차지 상자 하나), 고리가
/// 다시 놓지 않게 표시하고, host 줄은 고리 끝 들머리(`place_object_host_text_with_storage` — ①)가 짓게 맡긴다(`set_frame_host_line_owed`).
/// 흐름은 개체 높이로 따로 밀지 않는다 — 흐름 끝 = 마지막 줄 기록 끝 + 아래 간격 한 번. 차지 상자는 줄 고리 계획(`plan_float_host`)과 같은
/// 자리식(`picture_occupied`·`shape_occupied`·`inline_flow::table_occupied` — 표 높이 = MeasuredTable). 남긴 갈래(옛 길): 글자처럼·어울림·
/// 쪽/종이/단 기준·오프셋 ≠ 0 개체, 수식·각주 등 다른 조판 부호, 글 없는 host(① 끝 조각 길), 이 단을 넘는 개체, 앞 쪽에 글을 낸 문단.
/// 참이면 고리 끝까지 이 문단의 표·그림·도형 차례는 건너뛴다.
#[allow(clippy::too_many_arguments)]
pub(in crate::renderer::typeset) fn place_frame_host_objects<S: crate::storage::Storage>(
    engine: &TypesetEngine,
    st: &mut TypesetState,
    para_idx: usize,
    para: &Paragraph,
    ctrl_order: &[usize],
    para_start_height: f64,
    styles: &ResolvedStyleSet,
    measured_tables: &[MeasuredTable],
    paragraphs_all: &[Paragraph],
    storage: &S,
) -> Result<FrameHostEntry, S::Error> {
    use crate::model::shape::{TextWrap, VertRelTo};
    let dpi = engine.dpi;
    let cell_notes = |table: &crate::model::table::Table| {
        table.cells.iter().any(|cell| {
            cell.paragraphs.iter().any(|p| {
                p.controls.iter().any(|c| matches!(c, Control::Footnote(_) | Control::Endnote(_)))
            })
        })
    };
    // [hwpx-cowork] 2026-11-30 K9e ④ · 2026-12-07 조각 하나 채우기 → 조각 채움 걸음 · 각주 검사·주석 영역:
    // 글줄 안의 각주·미주·필드와 폭 0 구조/머리말·꼬리말 부호는 개체가 아니다 — 글줄 계획(line_build)이
    // 폭 0 으로 다루고 각주·머리말 등록은 기존 자리 하나가 한다.
    // [hwpx-cowork] 2026-12-07 폭 0 구조·머리말/꼬리말 부호를 받는 것은 저장 줄 없는 문단만(고침 c3f4ce2566 이 적은 범위 — '저장 줄 있는
    // 문단은 그대로'). 저장 줄 있는 문단은 종전처럼 옛 길(저장 줄 자리)로 둔다 — 그 문단까지 틀 길로 보내면 앞 문단의 기존 오차를 물려받았다
    // (한/글 2022 줄 기록 housing-lease-standard-form 문단 35: 꼬리말 부호가 든 표 host, 한/글 47588 · 옛 길 47588 · 틀 길 47355).
    // [hwpx-cowork] 2026-12-08 첫 줄 한/글 차례 정리: 위 두 판정을 줄 안 역할 하나(`inline_flow::line_content_control`)로 — 기록과 줄 상자 겹침이
    // 대조하는 것은 글자처럼 아닌 개체 기록뿐이고 나머지 부호(자동 번호·덧말·글자 겹침·숨은 설명·글자처럼 그림 포함)는 첫 글자 수용·조각 채움의 글 내용이다.
    // 저장 줄 유무로 나누지 않는다 — 한/글 2022 줄 기록 fl_ctrl·fl_sec 원본과 한/글 재저장본(저장 줄 있음)의 결과가 같다
    // (`artifacts/firstline-ref-20261208/probe`). 저장 줄 있는 문단을 옛 길로 두던 12-07 범위는 위 housing-lease 문단 35 꼴의 앞 문단 오차를
    // 가리던 것이라 그 원인 쪽에서 본다.
    let no_stored_lines = crate::renderer::para_has_no_stored_line_segs(para);
    let note_or_field = |control: &Control| crate::renderer::inline_flow::line_content_control(control);
    let mut objects = 0usize;
    for control in &para.controls {
        if note_or_field(control) {
            continue;
        }
        if !matches!(control, Control::Table(_) | Control::Picture(_) | Control::Shape(_) | Control::Equation(_)) {
            return Ok(FrameHostEntry::NotHandled);
        }
        let Some(common) = crate::renderer::page_placement_list::control_common(control) else {
            return Ok(FrameHostEntry::NotHandled);
        };
        if common.treat_as_char
            || common.text_wrap != TextWrap::TopAndBottom
            || common.vert_rel_to != VertRelTo::Para
            // [hwpx-cowork] 2026-11-30 K9e ②: 세로 오프셋이 양수인 개체도 — 개체 자리에 오프셋을 더하고 글줄 계획이 띠 위·아래
            // 조각을 고른다. 음수 오프셋은 문단 위로 올라가는 개체라 남긴다.
            || crate::renderer::float_placement::signed_hwpunit(common.vertical_offset) < 0
            || matches!(control, Control::Table(table) if cell_notes(table))
        {
            return Ok(FrameHostEntry::NotHandled);
        }
        objects += 1;
    }
    let accepts_head = styles
        .para_styles
        .get(para.para_shape_id as usize)
        .is_some_and(|style| crate::renderer::inline_flow::inline_plan_accepts_head(para, style));
    if objects == 0
        || ctrl_order
            .iter()
            .filter(|&&ci| para.controls.get(ci).is_some_and(|c| !note_or_field(c)))
            .count()
            != objects
        || !crate::renderer::float_placement::para_has_real_text(para)
        || !accepts_head
        || st.frame_host_line_owed(para_idx)
        || st.pre_emitted_host_paras.contains(&para_idx)
        || st.defer_host_line_item_para == Some(para_idx)
        || st.current_items.iter().any(|item| item.para_index() == para_idx)
        // 되감기가 앞 단에 남긴 개체가 있는 문단(본문 제한 끈 개체)은 옛 길(1차 밖 — 남긴 개체·앞 단 글의 짝을 아직 안 봄).
        || ctrl_order.iter().any(|&ci| st.has_spilled_page_tail_float(para_idx, ci))
    {
        return Ok(FrameHostEntry::NotHandled);
    }
    let holder = SplitCandidateFrame::at_paragraph(st, para, para_start_height, styles, dpi);
    let column = holder.column;
    let container = holder.container;
    let limit = crate::renderer::px_to_hwpunit(column.y + st.available_height(), dpi);
    let mut list = st.placement_list.clone();
    let mut boxes: Vec<(usize, FrameExclusion)> = Vec::new();
    {
        let frame = holder.frame();
        for &ci in ctrl_order {
            let Some(control) = para.controls.get(ci) else {
                return Ok(FrameHostEntry::NotHandled);
            };
            if note_or_field(control) {
                continue;
            }
            let Some(common) = crate::renderer::page_placement_list::control_common(control) else {
                return Ok(FrameHostEntry::NotHandled);
            };
            let natural = match control {
                Control::Picture(picture) => frame.picture_occupied(picture, para, ci, styles),
                Control::Shape(shape) => frame.shape_occupied(shape),
                Control::Equation(equation) => frame.equation_occupied(equation),
                Control::Table(table) => crate::renderer::inline_flow::table_occupied(
                    &frame,
                    table,
                    measured_tables.iter().find(|m| m.para_index == para_idx && m.control_index == ci),
                ),
                _ => None,
            };
            let Some(mut occupied) = natural else {
                return Ok(FrameHostEntry::NotHandled);
            };
            let candidate = crate::renderer::page_placement_list::PlacementCandidate::from_common(
                para_idx,
                ci,
                common,
                occupied.horizontal.clone(),
                occupied.vertical.clone(),
            );
            let top = list.push_below_earlier(&candidate, styles.flow_options.require_both_overlap);
            let dy = top - occupied.vertical.start;
            occupied.vertical = occupied.vertical.start + dy..occupied.vertical.end + dy;
            // 1차: 개체가 이 단 안에서 끝나는 문단만(넘치는 개체 = 나뉨·넘김 — 옛 길).
            // [hwpx-cowork] 2026-11-30 K9e (B)② 2차 — 나뉘는 표 host 문단: 문단의 개체가 행·칸 나눔 표 하나뿐이고 이 단을 넘으면
            // 표는 순차 고리의 표 조각 조각 내기가 놓고(첫 조각 = 이 단 끝까지 띠 — 앵커 줄이 들 자리 없음), host 줄은 끝 조각 뒤에서 틀 길이
            // 짓는다(한/글 2022 값 object-s2 `object-row-1` 문단 51: 표 47520 + 16000 / 다음 쪽 0..8000, 앵커 글 줄 = 다음 쪽 8000, 뒤 글 9980).
            // 끝 조각(`emit.rs`)이 계획을 지어 보고 맡는다 — 못 지으면 그 자리가 표지를 거두어 옛 길 그대로. 앞 쪽에 host 글을 낸 갈래
            // (`mark_pre_emitted_host` — 저장 틀·계산 host 앞 글)도 끝 조각이 옛 길로 둔다.
            if occupied.vertical.end > limit {
                // [hwpx-cowork] 2026-11-30 K9e ③: 앞 개체에 밀려 넘치는 나뉘는 표(문단의 마지막 개체)는 넘긴다 — 표는 다음 쪽 대기열
                // (조각 내기 `prepare.rs` 가 `split_table_pushed_by_earlier` 로 같은 판정을 읽어 통째로 미룸), 이 쪽에는 앞 개체와 host 글줄
                // (틀 길 — 아래 계획 지어 보기가 이 단에 들어야 함).
                let pushed_split_table = dy > 0
                    && ctrl_order
                        .iter()
                        .rev()
                        .find(|&&o| para.controls.get(o).is_some_and(|c| !note_or_field(c)))
                        == Some(&ci)
                    && matches!(control, Control::Table(table)
                        if table.layout_page_break() != crate::model::table::TablePageBreak::None);
                if pushed_split_table {
                    break;
                }
                let single_split_table = objects == 1
                    && matches!(control, Control::Table(table)
                        if table.layout_page_break() != crate::model::table::TablePageBreak::None);
                if single_split_table {
                    //
                    //
                    // → 상태 2 단 끝냄): 먼저 이 단의 앞 목록(`list`)만으로 host 글줄을 지어 표 조판 부호가 놓인
                    // 앵커 줄 위치(`anchor_shift_hu` — `inline_flow.rs` `anchor_line_offset_hu` 와 같은 식, 예:
                    // `C-mwtaqv` 구역 6 문단 50 1번 줄 8000 + 오프셋 1300 = 9300)를 구한 뒤, 표 바깥 위끝(`band_top`,
                    // 바깥 여백 전)과 줄 본체 아래끝을 한 줄씩 대조한다(반열린 경계: `line_body_bottom <= band_top`
                    // 은 띠 위 수용, `band_top < line_body_bottom` 은 상태 2).
                    // - 모든 줄이 띠 위(`fitting == total`): 이 쪽에 `FullParagraph` 확정 + 표 첫 조각 원점 전달.
                    // - 앞부분만 띠 위(`0 < fitting < total`): 이 쪽에 `[0, fitting)` 을 `PartialParagraph` 로 확정하고
                    //   남은 `[fitting, total)` 은 끝 조각 뒤로 이월(`frame_host_line_tail`, 한/글 2022 실측
                    //
                    // - 한 줄도 띠 위 불가(`fitting == 0`, 예: vOff=0 또는 1099 < 1100): 전체를 끝 조각 뒤 틀 길(표지).
                    let saved = st.replace_placement_list(list.clone());
                    let mut input = st.inline_flow_input(st.current_height, true);
                    input.host_text_only = true;
                    input.line_grid = crate::renderer::typeset::paragraph::grid::paragraphs_line_grid(paragraphs_all);
                    let trace_len = crate::renderer::layout_trace_log::len();
                    let plan = crate::renderer::typeset::inline_flow::plan::build_plan_with_storage(
                        input, para, para_idx, styles, measured_tables, dpi, storage,
                    )?;
                    let spacing_before = styles.para_styles.get(para.para_shape_id as usize).map_or(0.0, |s| s.spacing_before);
                    let anchor_shift_hu = plan
                        .as_ref()
                        .and_then(|p| p.text_rows.as_deref())
                        .and_then(|rows| {
                            if rows.is_empty() {
                                return None;
                            }
                            let line = if rows.len() < 2 {
                                0
                            } else {
                                crate::renderer::composer::control_slot_line_index_with_starts_with_storage(
                                    para,
                                    ci,
                                    rows.iter().map(|r| r.text_start),
                                    storage,
                                )
                                .ok()
                                .flatten()
                                .unwrap_or(0)
                            };
                            rows.get(line).map(|r| r.vertical_pos.max(0))
                        })
                        .unwrap_or(0);
                    let band_top = if anchor_shift_hu > 0 {
                        let shifted = FrameExclusion {
                            horizontal: occupied.horizontal.clone(),
                            vertical: occupied.vertical.start.saturating_add(anchor_shift_hu)
                                ..occupied.vertical.end.saturating_add(anchor_shift_hu),
                            policy: occupied.policy,
                        };
                        let cand = crate::renderer::page_placement_list::PlacementCandidate::from_common(
                            para_idx,
                            ci,
                            common,
                            shifted.horizontal.clone(),
                            shifted.vertical.clone(),
                        );
                        list.push_below_earlier(&cand, styles.flow_options.require_both_overlap)
                    } else {
                        occupied.vertical.start
                    };
                    let band_top_px = crate::renderer::hwpunit_to_px(band_top, dpi) - column.y;
                    let band_top_col_hu = band_top - crate::renderer::px_to_hwpunit(column.y, dpi);
                    let col_avail = st.available_height();
                    // [hwpx-cowork] 2026-12-07 첫 줄이 띠가 아니라 단 끝에 걸려 멈췄는가(`first_row_over_column`) —(상태 2, 표 끝 조각
                    // 뒤)와 줄 수용(단 하나 채우기 → 되감기)은 다른 갈래다. 단 끝을 넘는 첫 줄은 이 단에 표 첫 조각도 서지 않으므로(앵커 줄이
                    // 다음 단으로 감) 아래에서 문단째 다음 단으로 넘긴다. 한/글 2022 줄 기록 `oda-1092000-201600017` 문단 1281
                    // (위아래 표 Para+7225, 128쪽 바닥 65738 에서 첫 줄 1200 이 단 65764 를 넘음): 한/글 = 129쪽 y 300 에 3줄, 표는 그 아래에서
                    // 다음 쪽으로 나뉨. 이 갈래 없이 끝 조각 뒤로 보내면 130쪽으로 밀려 뒤 문단 전체가 7283 HU 내려갔다(161쪽/159쪽).
                    let mut first_row_over_column = false;
                    let (total, fitting) = plan.as_ref().map_or((0usize, 0usize), |p| {
                        let before = p.text_spacing_before.unwrap_or(spacing_before);
                        let rows = p.text_rows.as_deref().unwrap_or(&[]);
                        let mut k = 0usize;
                        while k < rows.len() {
                            let body = p.text_line_body.get(k).copied().unwrap_or(rows[k].line_height);
                            let row_bottom_px = p.start
                                + before
                                + crate::renderer::hwpunit_to_px(rows[k].vertical_pos.saturating_add(body), dpi);
                            let row_bottom_hu = crate::renderer::px_to_hwpunit(row_bottom_px, dpi);
                            let over_band = row_bottom_hu > band_top_col_hu;
                            let over_column =
                                !crate::renderer::typeset::fit_boundary::body_fits_below(row_bottom_px, col_avail, dpi);
                            if over_band || over_column {
                                first_row_over_column = k == 0 && over_column;
                                break;
                            }
                            k += 1;
                        }
                        (rows.len(), k)
                    });
                    let previous_keeps_with_next = para_idx
                        .checked_sub(1)
                        .and_then(|index| paragraphs_all.get(index))
                        .and_then(|previous| styles.para_styles.get(previous.para_shape_id as usize))
                        .is_some_and(|previous| previous.keep_with_next);
                    // [hwpx-cowork] 2026-12-07 첫 줄이 단 끝을 넘을 때 문단째 다음 단으로 가는 것은 표가 '본문 영역으로 제한'(flowWithText)일 때뿐이다.
                    // 되감기: 되감기가 거둬 다시 놓는 개체는 글자처럼 아닌 문단 기준 + 본문 제한 개체뿐이고, 그 밖의 표는 개체 크기·자리가 넣은
                    // 다음 쪽 대기열(넘김 신호 — 쪽 맨 위, 세로 오프셋 없이)에 남는다 — host 줄은 다음 쪽에서 그 표 아래로 흐른다(아래 끝 조각 뒤 틀 길).
                    // 한/글 2022 실측 `probe_objects_splithost_overflow`(scripts/layout-probe-sets/splithost_overflow.mjs) 14사례: 문단 시작이
                    // 단 안(65340)이든 밖(66240·66420)이든, 표가 한 쪽에 들든 나뉘든 flowWithText 1 = 줄 y 0 · 표 오프셋 그대로(6사례),
                    // flowWithText 0 = 표 다음 쪽 y 0 · host 줄 표 아래 15570(8사례). 실제 문서: oda-1092000-201600017 문단 1281(1 — 문단째),
                    // page_opening_host_below_table 구역 1 문단 11(0 — 표 아래).
                    if plan.is_some()
                        && total > 0
                        && fitting == 0
                        && first_row_over_column
                        && common.flow_with_text
                        && !st.current_items.is_empty()
                        && !previous_keeps_with_next
                    {
                        crate::renderer::layout_trace_log::truncate(trace_len);
                        let _ = st.replace_placement_list(saved);
                        return Ok(FrameHostEntry::AdvanceColumn);
                    }
                    if let Some(plan) = plan {
                        if total > 0 && fitting == total && !no_stored_lines {
                            // [hwpx-cowork] 2026-12-07 저장 줄 있는 문단의 '모든 줄 띠 위'는 host 줄을 종전 길(625417e44b 까지 — K9e ②)로
                            // 짓는다. 저장 줄은 한/글 단 하나 채우기 결과의 기록이라, 다시 지은 줄(`list` 만으로 지은 계획)의 앵커 줄과
                            // `record_pre_emitted_host_height` 로 바꾸면 기록과 어긋난다 — 한/글 2022 줄 기록
                            // 1613000-202500122_urban_mixed_use_report 구역 1 문단 674(저장 3줄 — 다시 지으면 2줄, 앵커 줄 2200 → 표 −2197).
                            // 표 첫 조각 원점은 아래에서 띠 위끝으로 넘기되 앵커 줄은 저장 줄에서 읽고, 배치 기록의 흐름 꼴은
                            // `prepare.rs` 가 종전 길 그대로 둔다. 앞부분만 띠 위(아래 갈래 — moved_table_tail_line 문단 10)와
                            // 첫 줄이 단을 넘는 갈래(위 — oda 문단 1281)는 저장 줄 문단에도 한/글과 같아 그대로 둔다.
                            crate::renderer::layout_trace_log::truncate(trace_len);
                            let old_band_top = occupied.vertical.start;
                            let band_line = crate::renderer::inline_flow::topbottom_line_band(
                                &FrameExclusion {
                                    horizontal: occupied.horizontal.clone(),
                                    vertical: old_band_top..limit.max(old_band_top),
                                    policy: occupied.policy,
                                },
                                &column,
                                &container,
                                dpi,
                            );
                            let mut above = list.clone();
                            above.place_settled_with_storage(para_idx, ci, common, occupied.clone(), band_line, storage)?;
                            let _ = st.replace_placement_list(above);
                            let mut input = st.inline_flow_input(st.current_height, true);
                            input.host_text_only = true;
                            input.line_grid = crate::renderer::typeset::paragraph::grid::paragraphs_line_grid(paragraphs_all);
                            let old_len = crate::renderer::layout_trace_log::len();
                            let old_plan = crate::renderer::typeset::inline_flow::plan::build_plan_with_storage(
                                input, para, para_idx, styles, measured_tables, dpi, storage,
                            )?;
                            let old_band_px = crate::renderer::hwpunit_to_px(old_band_top, dpi) - column.y;
                            let old_plan = old_plan.filter(|p| {
                                crate::renderer::typeset::fit_boundary::body_fits_below(
                                    p.page_fit_end(spacing_before, dpi),
                                    old_band_px,
                                    dpi,
                                )
                            });
                            let rows_above = old_plan.is_some();
                            if let Some(p) = old_plan {
                                st.commit_inline_flow_with_storage(para_idx, para, p, storage)?;
                                // [hwpx-cowork] 2026-12-07 표 첫 조각 원점은 위 갈래와 같이 띠 위끝 + 바깥 위 여백(`prepare.rs`
                                // `frame_host_band_top`)으로 넘기되, 앵커 줄은 다시 지은 줄이 아니라 저장 줄 기록에서 읽는다
                                // (`anchor_line_offset_hu` — 차수별 개체 놓기 줄 오프셋). 종전 길의 첫 조각은 바깥 위 여백을 빠뜨렸다:
                                // 한/글 2022 줄 기록 사용자 문서 mwswlj3pb500c6·mwszfczs154fc6 구역 6 문단 45(위아래 표,
                                // 12쪽 표 바깥 위끝 6100 + 바깥 위 여백 → 한/글 6383, 종전 6098). 앵커 줄을 다시 지은 줄에서 읽으면
                                // 저장 줄과 줄 나눔이 다를 때 자리가 어긋난다(위 urban 구역 1 문단 674 꼴).
                                let stored_shift_hu = crate::renderer::inline_flow::anchor_line_offset_hu(
                                    para,
                                    ci,
                                    &para.line_segs,
                                    storage,
                                )?;
                                let table_band_top = if stored_shift_hu > 0 {
                                    let cand = crate::renderer::page_placement_list::PlacementCandidate::from_common(
                                        para_idx,
                                        ci,
                                        common,
                                        occupied.horizontal.clone(),
                                        occupied.vertical.start.saturating_add(stored_shift_hu)
                                            ..occupied.vertical.end.saturating_add(stored_shift_hu),
                                    );
                                    list.push_below_earlier(&cand, styles.flow_options.require_both_overlap)
                                } else {
                                    old_band_top
                                };
                                st.set_frame_host_table_band_top(
                                    para_idx,
                                    ci,
                                    crate::renderer::hwpunit_to_px(table_band_top, dpi) - column.y,
                                );
                            } else {
                                crate::renderer::layout_trace_log::truncate(old_len);
                            }
                            let _ = st.replace_placement_list(saved);
                            if !rows_above {
                                st.set_frame_host_line_owed(para_idx, true);
                            }
                            return Ok(FrameHostEntry::Handled);
                        }
                        if total > 0 && fitting == total {
                            let host_h = (plan.end - para_start_height).max(0.0);
                            let host_content_h =
                                (plan.page_fit_end(spacing_before, dpi) - para_start_height).max(0.0);
                            st.commit_inline_flow_with_storage(para_idx, para, plan, storage)?;
                            st.record_pre_emitted_host_height(para_idx, host_h, host_content_h);
                            st.set_frame_host_table_band_top(para_idx, ci, band_top_px);
                            let _ = st.replace_placement_list(saved);
                            return Ok(FrameHostEntry::Handled);
                        }
                        // [hwpx-cowork] 2026-12-08 첫 줄 한/글 차례: 다단도 단 폭이 같으면 같은 나눔( 상태 2 → 다음 단) — 꼬리 줄은 앞 단에서
                        // 지은 계획이라 폭이 다른 단에는 잇지 않는다. 한/글 2022 줄 기록 fl_geom g6-2col-split-f1(2단 같은 폭, fwt1):
                        // 0번 줄 1단 표 위 1980, 1·2번 줄 2단 표 끝 조각 뒤 23828·25808.
                        let can_split_host_rows = fitting > 0
                            && fitting < total
                            && (st.col_count == 1 || st.columns_share_width())
                            && plan.text_rows.is_some()
                            && plan.rows.is_empty()
                            && plan.floating_shapes.is_empty()
                            && plan.square_host_control.is_none();
                        if can_split_host_rows {
                            let rest = crate::storage::try_clone(&plan, storage)?;
                            // [hwpx-cowork] 2026-12-08 첫 줄 한/글 차례 — 표 위에 확정하는 앞 줄 `[0, fitting)` 이 참조한 각주는 그 줄의 쪽
                            // 각주다. 단 하나 채우기는 개체 자리(차수별 개체 놓기 → 개체 크기·자리/remaining_height 나뉨)를 줄보다 먼저 정하고 줄을 받은 뒤(각주 검사·주석 영역)
                            // 그 줄의 각주를 등록하므로, 표 첫 조각은 이 각주 몫을 빼지 않은 높이에서 나뉘고 각주는 같은 쪽에 선다 —
                            // 각주 등록은 표 첫 조각을 낸 뒤(`emit.rs`, `FrameHostLineTail::head_notes`). 종전에는 각주가 든 host 를 이
                            // 갈래에서 빼서(문단 끝 등록) 첫 줄이 다음 쪽 끝 조각 뒤로 갔다. 한/글 2022 실측 fl_ctrl footnote-split·
                            // endnote-split·fl_sec s7: 한/글 줄 기록 0번 줄 표 위 y 0, 표 첫 조각 63434(각주 없는 none-split 과 같음),
                            // PDF 각주는 같은 쪽 바닥(표 끝과 겹침). 미주는 쪽 공간을 쓰지 않아 등록할 것이 없다(문단 끝 차례 그대로).
                            let head_notes: Vec<usize> = {
                                let starts: Vec<u32> = plan
                                    .text_rows
                                    .as_deref()
                                    .unwrap_or(&[])
                                    .iter()
                                    .map(|r| r.text_start)
                                    .collect();
                                let mut found = Vec::new();
                                for (fci, control) in para.controls.iter().enumerate() {
                                    if !matches!(control, Control::Footnote(_))
                                        || st.line_registered_notes.contains(&(para_idx, fci))
                                    {
                                        continue;
                                    }
                                    let row = if starts.len() < 2 {
                                        Some(0)
                                    } else {
                                        crate::renderer::composer::control_slot_line_index_with_starts_with_storage(
                                            para,
                                            fci,
                                            starts.iter().copied(),
                                            storage,
                                        )?
                                    };
                                    if row.is_some_and(|row| row < fitting) {
                                        found.push(fci);
                                    }
                                }
                                found
                            };
                            crate::renderer::typeset::inline_flow::commit_plan_head(
                                st, para_idx, para, plan, fitting, spacing_before, dpi, storage,
                            )?;
                            let host_h = (st.current_height - para_start_height).max(0.0);
                            st.record_pre_emitted_host_height(para_idx, host_h, host_h);
                            st.set_frame_host_table_band_top(para_idx, ci, band_top_px);
                            st.set_frame_host_line_tail(crate::renderer::typeset::state::FrameHostLineTail {
                                para_index: para_idx,
                                start_row: fitting,
                                spacing_before,
                                plan: rest,
                                head_notes,
                            });
                            let _ = st.replace_placement_list(saved);
                            st.set_frame_host_line_owed(para_idx, true);
                            return Ok(FrameHostEntry::Handled);
                        }
                    }
                    crate::renderer::layout_trace_log::truncate(trace_len);
                    let _ = st.replace_placement_list(saved);
                    st.set_frame_host_line_owed(para_idx, true);
                    return Ok(FrameHostEntry::Handled);
                }
                return Ok(FrameHostEntry::NotHandled);
            }
            let line = crate::renderer::inline_flow::topbottom_line_band(&occupied, &column, &container, dpi);
            list.place_settled_with_storage(para_idx, ci, common, occupied.clone(), line, storage)?;
            storage.push(&mut boxes, (ci, occupied))?;
        }
    }
    // 글줄 계획을 지어 본다(확정 없이 — 결정 기록은 버림). 목록은 개체를 끼운 사본으로 바꿔 두고, 안 서면 되돌린다.
    let saved = st.replace_placement_list(list);
    let line_grid = crate::renderer::typeset::paragraph::grid::paragraphs_line_grid(paragraphs_all);
    let trace_len = crate::renderer::layout_trace_log::len();
    let end = engine.place_object_host_text_with_storage(st, para_idx, para, styles, measured_tables, line_grid, false, storage)?;
    crate::renderer::layout_trace_log::truncate(trace_len);
    let spacing_after = styles.para_styles.get(para.para_shape_id as usize).map_or(0.0, |s| s.spacing_after);
    let fits = end.is_some_and(|end| {
        crate::renderer::typeset::fit_boundary::body_fits_below(end - spacing_after, st.available_height(), dpi)
    });
    if !fits {
        let _ = st.replace_placement_list(saved);
        return Ok(FrameHostEntry::NotHandled);
    }
    for (ci, occupied) in boxes {
        let Some(control) = para.controls.get(ci) else {
            continue;
        };
        let Some(common) = crate::renderer::page_placement_list::control_common(control) else {
            continue;
        };
        let table = match control {
            Control::Table(table) => Some(&**table),
            _ => None,
        };
        let band = st.placement_list.get(para_idx, ci).and_then(|entry| entry.line.clone());
        st.leave_object_on_leaving_column(para_idx, ci, common, occupied.clone(), table, storage)?;
        st.set_placement_line(para_idx, ci, band);
        if table.is_none() {
            st.record_line_loop_float_placement(para_idx, ci, para, &occupied, para_start_height, para_start_height, styles);
        }
    }
    st.set_frame_host_line_owed(para_idx, true);
    Ok(FrameHostEntry::Handled)
}

/// [hwpx-cowork] 2026-11-30 K9e — 되감기 때 떠나는 단에 남는 개체:
/// 첫 줄에 앵커가 든 개체는 그 줄을 짓는 단에서 문서 차례로 놓인다 — 나뉘는 표(이 단을 넘는 자리차지 표)보다 뒤 차례인 개체도 같은 단이다.
/// 본문 제한을 끈 그림·도형(비TAC·문단 기준·자리차지/어울림)은 겹침 피하기(본문 제한 개체만)도 들어감 검사도 받지
/// 않아 문단 위 + 오프셋 그 자리에 놓이고, 표 띠에 막힌 앵커 줄이 다음 쪽으로 넘어갈 때 한/글은 이 개체를 함께 넘기지 않는다
/// (회수 대상 = TAC·문단 기준 + 본문 제한·글 뒤/앞) — 떠나는 단에 남는다. 한/글 2022 값 probe_objects_object-s2 `object-after-cell-0` 문단 311:
/// 그림(flowWithText=0) placedPage 23 · y 47520(표 첫 조각과 같은 문단 위), host 줄 = 다음 쪽 표 나머지 끝 5859. 본문 제한 그림
/// (r6b3 `r6b3-split-then-pic` 51 — flowWithText=1)은 회수되어 넘김 길(순차 도형 길) 그대로. 종전에는 순차 도형 길이 표를 다 낸 뒤
/// 끝 쪽에 놓아 그림이 다음 쪽 표 나머지 아래(5858..11858)에 갔다. 표를 놓기 전에 부른다(남긴 개체는 `has_spilled_page_tail_float` 표시 —
/// 순차 도형 길이 건너뜀).
#[allow(clippy::too_many_arguments)]
pub(in crate::renderer::typeset) fn leave_unrestricted_after_split_table<S: crate::storage::Storage>(
    st: &mut TypesetState,
    para: &Paragraph,
    para_idx: usize,
    table_idx: usize,
    table: &crate::model::table::Table,
    later: &[usize],
    para_start_height: f64,
    styles: &ResolvedStyleSet,
    measured_tables: &[MeasuredTable],
    dpi: f64,
    storage: &S,
) -> Result<(), S::Error> {
    let Some((_, holder)) =
        split_candidate_box(st, para, para_idx, table_idx, table, para_start_height, styles, measured_tables, dpi)
    else {
        return Ok(());
    };
    let starts: Vec<u32> = para.line_segs.iter().map(|seg| seg.text_start).collect();
    let mut left = Vec::new();
    {
        let frame = holder.frame();
        for &ci in later {
            let Some(control) = para.controls.get(ci) else {
                continue;
            };
            let Some(common) = crate::renderer::page_placement_list::control_common(control) else {
                continue;
            };
            if !matches!(control, Control::Picture(_) | Control::Shape(_) | Control::Equation(_))
                || common.treat_as_char
                || common.flow_with_text
                || common.vert_rel_to != crate::model::shape::VertRelTo::Para
                || !matches!(
                    common.text_wrap,
                    crate::model::shape::TextWrap::TopAndBottom | crate::model::shape::TextWrap::Square
                )
                || st.has_spilled_page_tail_float(para_idx, ci)
            {
                continue;
            }
            let line = if starts.len() < 2 {
                0
            } else {
                crate::renderer::composer::control_slot_line_index_with_starts_with_storage(
                    para,
                    ci,
                    starts.iter().copied(),
                    storage,
                )?
                .unwrap_or(0)
            };
            if line != 0 {
                continue;
            }
            let occupied = match control {
                Control::Picture(picture) => frame.picture_occupied(picture, para, ci, styles),
                Control::Shape(shape) => frame.shape_occupied(shape),
                Control::Equation(equation) => frame.equation_occupied(equation),
                _ => None,
            };
            if let Some(occupied) = occupied {
                storage.push(&mut left, (ci, occupied))?;
            }
        }
    }
    for (ci, occupied) in left {
        let Some(common) = para.controls.get(ci).and_then(crate::renderer::page_placement_list::control_common) else {
            continue;
        };
        st.leave_object_on_leaving_column(para_idx, ci, common, occupied.clone(), None, storage)?;
        st.record_line_loop_float_placement(para_idx, ci, para, &occupied, para_start_height, para_start_height, styles);
    }
    Ok(())
}

///
/// 이 결정(`plan_split_table` — 앞 개체가 흐름을 쓰지 않아 고리의 흐름이 곧 문단 위)이고, 첫 조각 예산(이 단 아래끝까지)과 행·칸
/// 자르기는 표 조각(`flow_table::place` → 블록 표 진입)가 한다. 조각을 낸 뒤 빈 앵커 줄 자리(`finish_split_anchor_line`).
pub(in crate::renderer::typeset) fn place_split_table(
    engine: &TypesetEngine,
    st: &mut TypesetState,
    plan: &SplitTablePlan,
    input: super::flow_table::FlowTableInput<'_>,
    lanes: &mut crate::renderer::float_placement::FloatLaneSet,
    page_count_before: usize,
) -> bool {
    // 조각 내기는 이 결정의 원점에서 시작한다(순차 고리가 앞 표로 쓴 흐름과 무관 — 자리식). 앞 블록 표(순차 고리의
    // 표 길)가 흐름을 썼으면 그 흐름을 되감는다 — 그 몫은 경계(G2 재점검 조건 1, 제거 조건 = 개체 조각 3 G2: 이 흐름을 쓰지 않게).
    let (para_idx, ctrl_idx, para, table, styles) =
        (input.para_idx, input.ctrl_idx, input.para, input.table, input.styles);
    if (st.current_height - plan.origin).abs() > crate::renderer::hwpunit_to_px(1, engine.dpi) {
        st.trace_fallback(para_idx, Boundary::ObjectSplitRewindsBlockFlow.site());
    }
    st.align_flow_to(plan.origin);
    let advance = input.fmt.line_heights.first().copied().unwrap_or(0.0)
        + input.fmt.line_spacings.first().copied().unwrap_or(0.0);
    let break_after = super::flow_table::place(engine, st, input, lanes);
    finish_split_anchor_line(st, para_idx, ctrl_idx, para, table, styles, page_count_before, advance);
    break_after
}

///
/// 시작해 바로 다음 쪽에서 끝났고(이어지는 조각이 다음 쪽 처음에 배출됨) 문단에 보이는 글이 없으면, 빈 앵커 줄은 그 줄을 덮은 띠(이 쪽
/// 표 조각, 다음 쪽 표 나머지) 아래 — 다음 쪽 나머지 끝에 놓는다(`advance` = 앵커 줄 높이 + 줄 간격). 한/글 2022 값 r6b3
/// `r6b3-side-split`·object-s2 `object-apart-1`·`object-apart-0`·`object-over-0`: 앵커 줄 = 다음 쪽 표 나머지 끝 5859, 뒤 글 7839. 글이 있는 문단은
/// 표 조각 내기(표 조각)가 글줄을 낸다(`object-cell-1`: 5859). 빈 앵커 줄 특례(첫 줄·머리 없음·개체 하나 — 그 줄은 제자리)는 줄 판정
/// (줄 조각 — 줄 짓기 계획과 같은 `topbottom_float_host_controls`)과 같은 판정을 쓴다(G2 3번).
#[allow(clippy::too_many_arguments)]
fn finish_split_anchor_line(
    st: &mut TypesetState,
    para_idx: usize,
    ctrl_idx: usize,
    para: &Paragraph,
    table: &crate::model::table::Table,
    styles: &ResolvedStyleSet,
    page_count_before: usize,
    advance: f64,
) {
    // [hwpx-cowork] 2026-11-30 표 조각 K9e (B): 끝 조각이 이 문단의 host 줄을 줄 짓기 틀 길에 맡겼으면(`frame_host_line_owed` — 문단 개체 고리
    // 끝의 `place_object_host_text_with_storage` 가 띠 아래에 앵커 줄을 짓고 흐름 끝을 그 줄 끝으로 둔다) 여기서 앵커 줄 몫을 또 더하지
    // 않는다(이중 금지 — k9eb-4 r6b3 문단 25: 이 자리 +1980 뒤 틀 길이 한 번 더 지어 줄 7838, 한/글 5859).
    if st.frame_host_line_owed(para_idx) {
        return;
    }
    if para.text.chars().any(|c| c > '\u{001F}' && c != '\u{FFFC}') {
        return;
    }
    // 빈 문단의 앵커 줄은 늘 그 문단 첫 줄이다. 머리(번호·글머리표)가 없고 줄 판정이 특례(개체 하나, '본문 제한 + 겹침 허용' 아님)로
    // 보면 줄은 제자리 — 띠 아래로 가지 않는다.
    let head_none = styles
        .para_styles
        .get(para.para_shape_id as usize)
        .is_none_or(|style| style.head_type == crate::model::style::HeadType::None);
    if head_none && !crate::renderer::inline_flow::topbottom_float_host_controls(para) {
        return;
    }
    let rows = table.row_count as usize;
    // `pages` 의 끝은 지금 짓는 쪽이다 — 떠난 쪽은 그 앞.
    let opened = page_count_before > 0
        && st.pages.len() == page_count_before + 1
        && st.pages.get(page_count_before - 1).is_some_and(|page| {
            page.column_contents.iter().flat_map(|c| c.items.iter()).any(|item| {
                matches!(item, crate::renderer::pagination::PageItem::PartialTable { para_index, control_index, is_continuation: false, .. }
                    if *para_index == para_idx && *control_index == ctrl_idx)
            })
        });
    let piece = st.table_pieces.get(&(para_idx, ctrl_idx)).map(|piece| &**piece); // [hwpx-cowork] 2026-12-23
    let ended_here = st.current_items.iter().any(|item| {
        matches!(item, crate::renderer::pagination::PageItem::PartialTable { para_index, control_index, is_continuation: true, .. }
            if *para_index == para_idx && *control_index == ctrl_idx && item.ends_table(rows, piece))
    });
    if opened && ended_here {
        st.align_flow_to(st.current_height + advance);
        st.record_stored_paragraph_flow_end(para_idx, st.current_height);
    }
}

///
/// 글자처럼 개체 차지 상자 미리 재기 들머리. 1단계는 지금 자리(캡션 든 TAC 표 점유 `stored_tac::owned_row::prepare_occupied`)를
/// 그대로 부르는 감싸기만 — 부르는 자리 바꾸기는 K5p(단). 수식(`equation::flow_occupied_metrics_hwp`)·TAC 표 측정 기억은 줄 짓기가
/// 부르는 자리라 이 들머리에 넣지 않는다(기준선은 줄 메트릭/E1).
#[allow(dead_code)] // K5p 가 부르기 전까지 쓰는 곳 없음
#[allow(clippy::too_many_arguments)]
pub(in crate::renderer::typeset) fn measure_tac_objects(
    para: &Paragraph,
    table: &crate::model::table::Table,
    control: usize,
    composed: Option<&crate::renderer::composer::ComposedParagraph>,
    line_heights: &[f64],
    measured_height: f64,
    styles: &ResolvedStyleSet,
    dpi: f64,
) -> Option<super::stored_tac::owned_row::OwnedRow> {
    super::stored_tac::owned_row::prepare_occupied(
        para,
        table,
        control,
        composed,
        line_heights,
        measured_height,
        styles,
        dpi,
    )
}
