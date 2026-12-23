//! 계산한 빈 글줄과 자리차지 표의 바깥 상자를 같은 원점에서 점유한다.

use super::BlockTableInput;
use crate::renderer::float_placement::{
    computed_empty_table_host, signed_hwpunit, ParagraphFloatFlow, ParagraphFloatPlacement,
};

pub(super) fn resolve(
    input: BlockTableInput<'_>,
    origin: f64,
    dpi: f64,
) -> Option<ParagraphFloatPlacement> {
    resolve_with(input, origin, false, dpi)
}

/// [hwpx-cowork] 2026-11-26 R8fix-2: 저장 줄 있는 빈 앵커 + 세로 오프셋 > 0 위아래 표 하나도 같은 프레임(앵커 줄은 제자리, 표는
/// 앵커 줄 + 오프셋 — 앞 개체와 겹치면 `HostPlacementConstraint` 가 겹침 피하기로 내림, 흐름은 앵커 줄 끝)으로 놓는다. 한/글은 저장
/// 줄과 별개로 개체 자리를 다시 정한다(개체 자리·겹침 피하기, R6B '저장 줄의 계약'). [hwpx-cowork] 2026-11-27 개체 조각 3 — 줄 자리·가로 조각 깎기·
/// 기록과 줄 상자 겹침: 원점은 늘 흐름 원점(진행 y — 줄 자리 y 는 저장 vpos 를 따르지 않음, 줄 조각)이고, 저장
/// 사다리가 흐름과 같은지(옛 `stored_origin_agrees`)로 가르지 않는다(원칙 6). 앞 문단을 새 진입이 놓아 사다리를 더럽히면 옛 갈래가 이
/// 프레임을 버리고 순차 전진(`typeset.rs` 표 높이 전진)을 탔다 — 대기자_신청서(HWP5 계보 mwypiy87c06962) 문단 1→2 −321HU(한/글 48629 =
/// 5759 + 38 + 140 + 42552 + 140). 오프셋 0 은 앵커 줄이 표에 덮이는 종전 저장 계약(줄 자리·가로 조각 깎기 특례)이라 아직 받지 않는다(재지 않은 갈래). 한/글 2022 재저장본 한/글 기준값 r8fix: ob-big-text-empty 표 B 15980·뒤 글 5940,
/// ob-text-empty 앵커 줄 11280·표 12580, ob-empty-empty 둘째 앵커 줄 11280, ob-pageend 앵커 줄 63280·표 다음 쪽.
pub(super) fn resolve_stored_offset_host(
    input: BlockTableInput<'_>,
    origin: f64,
    float_stack: bool,
    dpi: f64,
) -> Option<ParagraphFloatPlacement> {
    let BlockTableInput { para, table, .. } = input;
    if !stored_offset_empty_table_host(para, table, float_stack) {
        return None;
    }
    resolve_with(input, origin, true, dpi)
}

/// 저장 줄 하나뿐인 빈 앵커 + 문단 기준 위아래 표 하나(세로 오프셋 > 0, 위 정렬).
pub(super) fn stored_offset_empty_table_host(
    para: &crate::model::paragraph::Paragraph,
    table: &crate::model::table::Table,
    float_stack: bool,
) -> bool {
    let mut objects = para.controls.iter().filter(|control| {
        !crate::renderer::float_placement::control_leaves_table_anchor_empty(control)
            && !crate::renderer::float_placement::is_non_flow_decoration(control)
    });
    let only_table = matches!(objects.next(), Some(crate::model::control::Control::Table(_)))
        && objects.next().is_none();
    para.text.is_empty()
        && !para.layout_object_projection
        && !para.stored_text_partition_is_dirty()
        && !para.cell_format_vpos_dirty
        && matches!(para.line_segs.as_slice(), [line]
            if line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
                && line.line_height > 0)
        && only_table
        && crate::renderer::float_placement::is_para_topbottom_float(&table.common)
        && matches!(table.common.layout_vert_align(), crate::model::shape::VertAlign::Top)
        // [hwpx-cowork] 2026-12-21 E-next(E-4 연쇄 갈래 2, 저장 줄 길): HWPX 빈 앵커 스택(`float_placement::hwpx_empty_para_float_anchor_stack`)의
        // 앞 host 는 오프셋 0 이어도 같은 프레임 — 흐름은 앵커 줄 끝, 표 바깥 상자가 띠(뒤 host 의 줄은 그 띠 끝, 원점은 줄 − 앞 간격).
        // 종전(오프셋 0 = 흐름을 표 바깥 아래끝으로)에서는 뒤 host 의 원점이 띠 끝이 되어 뒤 표가 앞 간격만큼 아래였다. 한/글 2022 e3chain
        // 재저장본(앞 간격 700, 오프셋 1000/0/1000): 오프셋 0 host 뒤 host 줄 13524 = 앞 표 바깥 아래끝, 그 표 위 13965 = 13524 − 700 + 141 + 1000
        // (엔진 종전 14665). 홀로 선 오프셋 0 빈 앵커(스택 아님)는 재지 않아 종전 그대로.
        && (signed_hwpunit(table.common.vertical_offset) > 0
            || (float_stack && signed_hwpunit(table.common.vertical_offset) == 0))
}

fn resolve_with(
    input: BlockTableInput<'_>,
    origin: f64,
    stored: bool,
    dpi: f64,
) -> Option<ParagraphFloatPlacement> {
    let BlockTableInput {
        ctrl_idx,
        para,
        table,
        ft,
        fmt,
        styles,
        ..
    } = input;
    // 실제 저장 줄의 원점은 다른 소유자가 검증한다. 계산 줄을 지우거나
    // 저장 줄로 승격하지 않고, 이미 format한 줄 점유를 그대로 함께 사용한다.
    if !stored && !computed_empty_table_host(para, table) {
        return None;
    }
    // [hwpx-cowork] 2026-11-28 구조 정리 K5i: 표 차지 상자(위끝·흐름 끝·바깥 상자 위/아래)는 개체
    // `object_alignment::computed_host_table_box` — 옮기기 전 몸통의 식·더하는 차례 그대로.
    let table_box = crate::renderer::object_alignment::computed_host_table_box(
        table,
        origin,
        ft.host_spacing.before,
        ft.effective_height,
        ft.host_spacing.after,
        dpi,
    );
    let table_top = table_box.table_top;
    let table_end = table_box.table_end;
    let outer_box_top = table_box.outer_box_top;
    let line_end = origin + fmt.total_height;
    if ![origin, table_top, outer_box_top, table_end, line_end]
        .iter()
        .all(|value| value.is_finite())
    {
        return None;
    }
    // [hwpx-cowork] 2026-11-28 줄 조각 K5h: 앵커 줄 내림(빈 앵커 특례가 아니면 표 바깥 상자 아래끝으로)은 줄 조각 `line_pieces/records.rs`
    // `host_line_drop`(옮긴 주석·근거는 그곳). 넘기는 값은 옮기기 전 몸통의 식 그대로.
    let host_line_drop = crate::renderer::composer::host_line_drop(para, ctrl_idx, styles, stored, fmt.line_count(), origin + fmt.spacing_before, fmt.line_heights.first().copied().unwrap_or(0.0), outer_box_top, table_box.outer_box_bottom);
    // 내려간 앵커 줄의 줄 상자 아래끝까지가 이 문단의 수용 프레임이다(앵커 줄이 쪽 끝을 넘으면 문단·개체를 함께
    // 다음 쪽으로). 줄간격은 쪽 끝 판정에 넣지 않는다.
    let pushed_line_bottom = (host_line_drop > 0.0).then(|| {
        origin + fmt.spacing_before + host_line_drop + fmt.line_heights.first().copied().unwrap_or(0.0)
    });
    // 같은 호스트의 계산 줄과 표는 병렬 점유다. 둘의 높이를 합산하지 않는다.
    let occupied_bottom = pushed_line_bottom.map_or(table_end.max(line_end), |bottom| table_end.max(bottom));
    // [hwpx-cowork] 2026-12-01 — 줄 자리·가로 조각 깎기·줄 간격·격자 셈(ff9f6ca6cc `block_table_host_band_share` 와 같은 규칙, 본문 쪽): 뒤 문단 원점 =
    // max(host 줄 + 문단 아래 간격, 띠 끝). 표 뒤 몫(`host_spacing.after`)이 바깥 아래 여백 + 아래 간격뿐이면 host 줄은 앵커 자리에 남은 것 —
    // 띠는 바깥 상자 아래끝이고 아래 간격은 앵커 줄 끝 뒤 흐름(`paragraph_end`)에만 든다. 표 뒤 몫에 host 줄이 들었으면(줄이 표 아래로 —
    // `host_line_tail`) 그 줄 + 아래 간격까지가 띠다(종전 그대로). 한/글 2022 값 mwu2xx1g9127bb 구역 3: 문단 217(줄 제자리, 표 39005..46592,
    // 아래 간격 500) 뒤 문단 218 = 46592(종전 47092), 문단 82(줄이 표 아래 33318) 뒤 문단 83 = 35798 = 33318 + 1100 + 880 + 500.
    let host_line_rides_below = ft.host_spacing.after
        - ft.host_spacing.spacing_after_only
        - crate::renderer::hwpunit_to_px(i32::from(table.outer_margin_bottom), dpi)
        > 0.01
        // [hwpx-cowork] 2026-12-22 ups093b: 제자리 앵커 줄이 표 바깥 상자 위에서 끝나면(세로 오프셋 ≥ 줄 높이) 그 줄은 표 아래로 가지 않는다 —
        // 표 뒤 몫에 든 줄 높이를 띠에 더하면 뒤 문단의 표가 그만큼 아래로 밀린다. 한/글 2022 issue8859 문단 11(오프셋 3629, 줄 0..1400):
        // 띠 끝 40580 = 3629 + 141 + 36669 + 141, 문단 13 의 표 40849 = 40580 + 128 + 141(종전 42249 → 다음 쪽).
        && !(host_line_drop <= 0.0
            && origin + fmt.spacing_before + fmt.line_heights.first().copied().unwrap_or(0.0) <= outer_box_top + 0.01);
    let band_bottom = if host_line_rides_below { occupied_bottom } else { table_box.outer_box_bottom.min(occupied_bottom) };
    Some(ParagraphFloatPlacement {
        flow: ParagraphFloatFlow::ComputedEmptyHost {
            line_advance: fmt.total_height,
            outer_box_top,
            band_bottom,
            host_line_drop,
        },
        anchor_y: origin,
        stored_host_origin: None,
        stored_successor_line_origin: None,
        table_left: None,
        table_top,
        occupied_bottom,
    })
}
