//! 읽기 전용 단/배제 영역에서 inline 배치 후보를 계산한다. 페이지 상태는 변경하지 않는다.

use crate::model::paragraph::Paragraph;
use crate::renderer::float_placement::ObjectPlacementFrame;
use crate::renderer::height_measurer::MeasuredTable;
use crate::renderer::inline_flow::{self, InlineFlowPlan};
use crate::renderer::layout_frame::{FrameExclusion, FrameExclusionPolicy};
use crate::renderer::page_layout::LayoutRect;
use crate::renderer::style_resolver::ResolvedStyleSet;

/// 참조만 보관하며 배제 영역 복사는 기존 스타일 조회 이후에 수행한다.
pub(in crate::renderer::typeset) struct InlineFlowInput<'a> {
    pub column: LayoutRect,
    pub body: &'a LayoutRect,
    pub page_width: f64,
    pub page_height: f64,
    pub start: f64,
    /// [hwpx-cowork] R4A: 쪽 배치 목록 — 줄 조각 배제와 겹침 피하기의 단일 출처.
    pub exclusions: Option<&'a crate::renderer::page_placement_list::PagePlacementList>,
    pub visible_float_exclusions: Option<&'a [super::super::VisibleFloatExclusion]>,
    /// [hwpx-cowork] 2026-11-26 R4P3: 이 단의 쪽·종이 기준 자리차지 띠(앵커 문단 자기 줄까지 줄마다 피함).
    pub page_bands: Option<&'a [super::super::VisibleFloatExclusion]>,
    /// [#8282] 증언 없는 앞 어울림 개체를 피하도록 저장 줄 있는 본문도 재조판한다.
    pub reflow_stored_text: bool,
    /// [hwpx-cowork] 2026-11-26 R6C: 구역 줄 격자(HU, 0 = 없음) — 줄마다 줄 간격·격자 셈(`grid::line_cell`).
    pub line_grid: i32,
    /// [hwpx-cowork] 2026-11-26 R6B: 저장 줄 있는 표 문단의 자기 떠 있는 개체 host 계획(줄은 부른 쪽이 저장 줄과 견줌).
    pub stored_float_host: bool,
    /// [hwpx-cowork] 2026-11-27 개체: 되감기가 앞 단에 남긴 자기 개체(`InlineFlowFrame::left_behind`).
    pub left_behind: Vec<usize>,
    /// [hwpx-cowork] 2026-11-27 개체 조각 2b-1: 표 문단 진입이 빈 앵커 + 개체 하나 문단을 계획에 맡김(`InlineFlowFrame::empty_anchor_host`).
    pub empty_anchor_host: bool,
    /// [hwpx-cowork] 2026-11-30 K9e (B): 개체는 이미 놓였고 글줄만 짓는다(`inline_flow::plan_host_text_rows_with_storage`).
    pub host_text_only: bool,
    /// [hwpx-cowork] 2026-11-30 K9e (A)·개체: 본문 제한 개체 들어감 검사의 한계 늘림 몫(px — 쪽 배치의 꼬리말 영역 높이).
    /// 늘림을 쓸지(extendVertLimitToPageMargins)는 계획이 호환 옵션으로 가른다(`TypesetState::object_limit_extension_px`).
    pub footer_area_height: f64,
}

pub(in crate::renderer::typeset) fn build_plan_with_storage<S: crate::storage::Storage>(
    input: InlineFlowInput<'_>,
    para: &Paragraph,
    para_index: usize,
    styles: &ResolvedStyleSet,
    tables: &[MeasuredTable],
    dpi: f64,
    storage: &S,
) -> Result<Option<InlineFlowPlan>, S::Error> {
    let mut exclusions: Vec<_> = if let Some(list) = input.exclusions {
        storage.collect(list.line_exclusions())?
    } else {
        Vec::new()
    };
    let placed = match input.exclusions {
        Some(list) => crate::storage::try_clone(list, storage)?,
        None => Default::default(),
    };
    if let Some(zones) = input.visible_float_exclusions {
        storage.extend(
            &mut exclusions,
            zones
                .iter()
                .filter(|zone| zone.para_index != para_index)
                .map(|zone| FrameExclusion {
                    horizontal: crate::renderer::px_to_hwpunit(input.column.x, dpi)
                        ..crate::renderer::px_to_hwpunit(input.column.x + input.column.width, dpi),
                    vertical: crate::renderer::px_to_hwpunit(input.column.y + zone.top, dpi)
                        ..crate::renderer::px_to_hwpunit(input.column.y + zone.bottom, dpi),
                    policy: FrameExclusionPolicy::BothSides,
                }),
        )?;
    }
    // [hwpx-cowork] 2026-11-26 R4P3: 쪽·종이 기준 자리차지 띠는 앵커 문단 자기 줄도 막는다(띠는 앵커 첫 줄 전에 놓인다).
    // 띠에 걸린 줄은 띠 아래끝으로(자리차지 — 단 전폭).
    if let Some(bands) = input.page_bands {
        storage.extend(
            &mut exclusions,
            bands.iter().map(|zone| FrameExclusion {
                horizontal: crate::renderer::px_to_hwpunit(input.column.x, dpi)
                    ..crate::renderer::px_to_hwpunit(input.column.x + input.column.width, dpi),
                vertical: crate::renderer::px_to_hwpunit(input.column.y + zone.top, dpi)
                    ..crate::renderer::px_to_hwpunit(input.column.y + zone.bottom, dpi),
                policy: FrameExclusionPolicy::BothSides,
            }),
        )?;
    }

    build_in_frame_with_storage(
        inline_flow::InlineFlowFrame {
            column: input.column,
            body: *input.body,
            page_width: input.page_width,
            page_height: input.page_height,
            start: input.start,
            reflow_stored_text: input.reflow_stored_text,
            stored_float_host: input.stored_float_host,
            exclusions,
            placed,
            line_grid: input.line_grid,
            left_behind: input.left_behind,
            empty_anchor_host: input.empty_anchor_host,
            host_text_only: input.host_text_only,
            object_limit_extension_hu: crate::renderer::px_to_hwpunit(
                super::super::TypesetState::object_limit_extension_px(input.footer_area_height, styles),
                dpi,
            ),
        },
        para,
        para_index,
        styles,
        tables,
        dpi,
        storage,
    )
}

// [hwpx-cowork] 이전 쪽부터 전부 재분할하지 않고 이전 조판이 실제로 사용한 프레임을 재사용한다.
pub(crate) fn replay_inline_owner(
    plan: &InlineFlowPlan,
    para: &Paragraph,
    index: usize,
    styles: &ResolvedStyleSet,
    tables: &[MeasuredTable],
    dpi: f64,
) -> Option<InlineFlowPlan> {
    let input = plan.source_frame.as_ref()?.as_ref().clone();
    build_in_frame_with_storage(
        input,
        para,
        index,
        styles,
        tables,
        dpi,
        &crate::storage::Unbounded,
    )
    .unwrap_or_else(|never| match never {})
}

fn build_in_frame_with_storage<S: crate::storage::Storage>(
    input: inline_flow::InlineFlowFrame,
    para: &Paragraph,
    para_index: usize,
    styles: &ResolvedStyleSet,
    tables: &[MeasuredTable],
    dpi: f64,
    storage: &S,
) -> Result<Option<InlineFlowPlan>, S::Error> {
    let column = input.column;
    let Some(style) = styles.para_styles.get(para.para_shape_id as usize) else {
        return Ok(None);
    };
    let mut container = LayoutRect {
        x: column.x + style.margin_left,
        width: (column.width - style.margin_left - style.margin_right).max(0.0),
        ..column
    };
    // 정상 저장본의 일정한 줄 폭은 실제 사용한 가로 프레임이다. 용지 여백의
    // 환산 폭으로 넓히면 정확히 경계에 놓인 TAC가 앞 앵커와 같은 줄로 합쳐진다.
    // 줄 소속은 다시 계산하되 유효한 가로 프레임은 보존한다. 편집·합성 줄이나
    // 어울림으로 폭이 달라진 저장 줄은 이 단축의 근거가 아니다.
    if inline_flow::supports_page_square_table_rows(para)
        && !para.stored_text_partition_is_dirty()
        && !para.cell_format_vpos_dirty
    {
        if let Some(first) = para.line_segs.first().filter(|first| {
            first.segment_width > 0
                && first.column_start == 0
                && para.line_segs.iter().all(|line| {
                    line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
                        && line.column_start == first.column_start
                        && line.segment_width == first.segment_width
                })
        }) {
            container.width = container
                .width
                .min(crate::renderer::hwpunit_to_px(first.segment_width, dpi));
        }
    }
    let paper = LayoutRect {
        x: 0.0,
        y: 0.0,
        width: input.page_width,
        height: input.page_height,
    };
    let source_frame = if para.controls.iter().any(|c| c.is_treat_as_char_object()) {
        Some(std::sync::Arc::new(crate::storage::try_clone(
            &input, storage,
        )?))
    } else {
        None
    };
    let mut exclusions = input.exclusions;
    let placed = input.placed;
    let frame = ObjectPlacementFrame {
        container: &container,
        column: &column,
        body: &input.body,
        paper: &paper,
        paragraph_y: column.y + input.start,
        alignment: style.alignment,
        dpi,
        extend_vert_limit: styles.flow_options.extend_vert_limit,
    };
    // 쪽·종이 기준 표는 앵커 줄의 y와 독립적인 상자다. 같은 문단의
    // 줄 구성도 이 프레임의 배제 영역을 소비하며 paint는 아래 확정 좌표를 쓴다.
    for control in &para.controls {
        if let crate::model::control::Control::Table(table) = control {
            if let Some(exclusion) = frame.page_anchored_square_table_exclusion(table) {
                storage.push(&mut exclusions, exclusion)?;
            }
        }
    }
    if input.host_text_only {
        // [hwpx-cowork] 2026-11-30 표 조각 K9e (B): 글줄만 짓는 계획도 다른 계획처럼 단 상대 좌표로 돌려준다(`relative_to` — 빠지면 줄이 단 위끝만큼
        // 아래로 그려지고 흐름 끝도 그만큼 밀린다: k9eb-1 r6b3 51 줄 21773 = 11858 + 본문 위 9915).
        let Some(mut plan) =
            inline_flow::plan_host_text_rows_with_storage(para, styles, &frame, &exclusions, input.line_grid, storage)?
        else {
            return Ok(None);
        };
        plan.relative_to(column.x, column.y);
        return Ok(Some(plan));
    }
    let plan = if inline_flow::supports_plain_text(para)
        // [hwpx-cowork] 2026-12-08 rel-square r6: 구역·단 정의만 품은 글 문단도 배제가 있으면 글 계획(`supports_plain_text_with_markers`).
        || (inline_flow::supports_plain_text_with_markers(para) && !exclusions.is_empty())
        || (input.reflow_stored_text
            && (inline_flow::supports_stored_plain_text(para) || inline_flow::supports_stored_layered_text(para)))
    {
        // [hwpx-cowork] 2026-11-28 줄 조각 K9d-p1(R1): 글 계획도 구역 줄 격자로(그림 줄 계획과 같은 값).
        inline_flow::plan_plain_text_with_storage(para, styles, &frame, &exclusions, input.line_grid, storage)?
    } else if inline_flow::supports_float_host(para)
        || (input.stored_float_host
            && (inline_flow::supports_stored_topbottom_float_host(para) || inline_flow::supports_stored_float_host(para)))
        || (input.empty_anchor_host && inline_flow::empty_anchor_single_float(para))
    {
        // [hwpx-cowork] 2026-11-26 R4P2: 자기 떠 있는 개체 host(어울림 + 앵커 줄을 덮는 자리차지) — 줄 고리 차례.
        inline_flow::plan_float_host_with_storage(
            para,
            para_index,
            styles,
            tables,
            &frame,
            &exclusions,
            &placed,
            input.stored_float_host,
            &input.left_behind,
            input.empty_anchor_host,
            input.object_limit_extension_hu,
            input.line_grid, // [hwpx-cowork] 2026-11-28 줄 조각 K9d-p1(R1)
            storage,
        )?
    } else {
        inline_flow::plan_with_storage(
            para,
            para_index,
            styles,
            tables,
            &frame,
            &exclusions,
            input.line_grid,
            storage,
        )?
    };
    let Some(mut plan) = plan else {
        return Ok(None);
    };
    let Some(resolved) = inline_flow::floating_shapes::resolve_with_storage(
        plan,
        para,
        para_index,
        styles,
        tables,
        &frame,
        &exclusions,
        input.line_grid,
        storage,
    )?
    else {
        return Ok(None);
    };
    plan = resolved;
    for item in &mut plan.boxes {
        let inline_flow::InlineFlowContent::FloatingTable {
            control,
            resolved_position,
        } = &mut item.content
        else {
            continue;
        };
        let crate::model::control::Control::Table(table) = &para.controls[*control] else {
            continue;
        };
        if frame.page_anchored_square_table_exclusion(table).is_some() {
            let margin = |value: i16| crate::renderer::hwpunit_to_px(i32::from(value), dpi);
            let width = crate::renderer::hwpunit_to_px(table.common.width as i32, dpi)
                + margin(table.outer_margin_left)
                + margin(table.outer_margin_right);
            let height = crate::renderer::hwpunit_to_px(table.common.height as i32, dpi)
                + margin(table.outer_margin_top)
                + margin(table.outer_margin_bottom);
            let (left, top) = frame.position(&table.common, width, height);
            *resolved_position = Some((
                left + margin(table.outer_margin_left),
                top + margin(table.outer_margin_top),
            ));
        }
    }
    plan.source_frame = source_frame;
    plan.relative_to(column.x, column.y);
    Ok(Some(plan))
}
