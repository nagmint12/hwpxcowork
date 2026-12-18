//! 쪽 제한을 켠 나누지 않는 표와 앞쪽에 남는 호스트 글줄을 분리한다.

use super::BlockTableInput;
use crate::model::table::TablePageBreak;
use crate::renderer::float_placement::{
    computed_empty_table_host, control_leaves_table_anchor_empty, is_para_topbottom_float,
    signed_hwpunit, ParagraphFloatFlow, ParagraphFloatPlacement,
};
use crate::renderer::hwpunit_to_px;
use crate::renderer::pagination::PageItem;
use crate::renderer::typeset::{DeferredStoredFrameControl, DeferredStoredFrameKind, TypesetState};

pub(super) fn try_defer(st: &mut TypesetState, input: BlockTableInput<'_>, dpi: f64) -> bool {
    let BlockTableInput {
        para,
        table,
        ft,
        fmt,
        para_idx,
        ctrl_idx,
        ..
    } = input;
    // 나누지 않는 개체가 현재 글줄 사이에 들어가지 않으면 글줄은 현재 쪽에서
    // 계속 흐르고 개체만 다음 쪽 상단을 소유한다. 저장 좌표 대신 현재 구성을 쓴다.
    let computed_visible_host = fmt.host_composition.is_some()
        && input.is_first_placed
        && input.is_last_placed
        && fmt.computed_host_lines.as_deref().is_some_and(|lines| {
            ParagraphFloatPlacement::from_split_computed_host(
                para,
                table,
                ctrl_idx,
                st.current_height + fmt.spacing_before,
                lines,
                ft.effective_height,
                dpi,
            )
            .is_some()
        });
    // [hwpx-cowork] 2026-11-25: 셀 단위로 나누는 표(HWPX TABLE)라도 첫 행이 빈 단 높이보다 크면
    //
    // 표만 다음 쪽 맨 위로 넘기며 앵커 줄·뒤 글은 이 쪽에 남는다(나누지 않음과 같다). 한/글 2022 실측 floats2
    // fl2-bigrow-table·-table-lead·-table-text·-noflow(한 행 70000 > 본문 65762): 앵커·뒤 글 이 쪽, 표 다음 쪽 0.
    // 첫 행이 빈 쪽에는 들어가는 경우(남은 높이만 모자람)는 재지 않아 종전 경로에 둔다. 행이 둘 이상이면 한/글은
    // 다음 쪽에서 첫 행을 강제로 놓고 둘째 행부터 그다음 쪽으로 나누는데(fl2-bigrow-table-2rows), 이월 프레임은 표를
    // 통째 그리므로 한 행 표만 받는다.
    let first_row_exceeds_column = table.layout_page_break() == TablePageBreak::CellBreak
        && table.row_count == 1
        && input
            .mt
            .and_then(|mt| mt.row_heights.first().copied())
            .is_some_and(|row| row > st.available_height() + 0.5);
    // [hwpx-cowork] 2026-11-25 표 갈래(겹침 피하기로 내린 개체의 들어감 검사는
    // 기록의 온전한 차지 높이로 한다 — 쪼갤 수 있는 표도 남은 높이로 나누지 않고 넘김 신호 → 통째 다음 쪽 맨 위).
    // 같은 빈 문단에서 문서 차례로 앞선 자리차지 그림·도형에 밀린 표가 여기 온다(차례는 controls/order.rs).
    // 한/글 2022 floats2 fl2-push-table-none·-cell(채움 24줄 뒤 그림 30000×10000 + 표 2행 4000): 표 다음 쪽 0,
    // 앵커 줄 59500(그림 아래), 뒤 글 61480 — 나눔 방식(CELL·NONE)과 상관없이 같다.
    let pushed_whole = pushed_by_order_one_sibling(st, &input, dpi);
    if st.col_count != 1
        || !(table.layout_page_break() == TablePageBreak::None
            || first_row_exceeds_column
            || pushed_whole)
        // 본문 제한을 끈 표도 첫 행이 쪽보다 크면 같다(실측 fl2-bigrow-table-noflow) — 나누지 않음은 재지 않았다.
        || !(table.common.flow_with_text || first_row_exceeds_column)
        || !is_para_topbottom_float(&table.common)
        || table.common.layout_vert_align() != crate::model::shape::VertAlign::Top
        || !(computed_empty_table_host(para, table)
            || saved_host_matches_current_frame(st, input, dpi)
            || computed_visible_host
            || pushed_whole)
        || signed_hwpunit(table.common.vertical_offset) != 0
        || table.caption.is_some()
        || !ft.table_footnotes.is_empty()
        || fmt.line_count() == 0
    {
        // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — object.defer.table_unsupported
        st.trace_fallback(para_idx, "object.defer.table_unsupported");
        return false;
    }
    // 호스트의 문단 간격·빈 줄은 현재 쪽의 점유다. 다음 쪽의 표 프레임에
    // 다시 더하지 않으며, 그 쪽은 표의 바깥 여백과 실제 셀 상자를 소유한다.
    let table_top = hwpunit_to_px(i32::from(table.outer_margin_top), dpi);
    let bottom =
        table_top + ft.effective_height + hwpunit_to_px(i32::from(table.outer_margin_bottom), dpi);
    let available = st.available_height();
    if !bottom.is_finite()
        || st.current_height + bottom <= available
        || st.current_height + fmt.height_for_fit > available
    {
        // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — object.defer.table_fit_gate
        st.trace_fallback(para_idx, "object.defer.table_fit_gate");
        return false;
    }
    if computed_visible_host {
        st.record_host_text_fragment(para_idx, 0..fmt.line_count(), para, fmt, dpi);
    }
    st.append_item(PageItem::PartialParagraph {
        para_index: para_idx,
        start_line: 0,
        end_line: fmt.line_count(),
    });
    st.advance_flow_by(fmt.total_height);
    st.mark_pre_emitted_host(para_idx);
    // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — object.defer.table_host_frame
    st.trace_fallback(para_idx, "object.defer.table_host_frame");
    st.defer_stored_frame(DeferredStoredFrameControl {
        kind: DeferredStoredFrameKind::Table,
        para_index: para_idx,
        control_index: ctrl_idx,
        placement: ParagraphFloatPlacement {
            flow: ParagraphFloatFlow::EmptyHost,
            anchor_y: 0.0,
            stored_host_origin: None,
            stored_successor_line_origin: None,
            table_left: None,
            table_top,
            occupied_bottom: bottom,
        },
        following_body_para_index: None,
    });
    true
}

/// [hwpx-cowork] 2026-11-25 표 갈래: 이 표가 같은 빈 문단의 문서 차례로 앞선 문단 기준 자리차지
/// 그림·도형에 밀려(가로로 겹치고 면제 아님) 흐름이 앵커 아래로 내려왔고, 온전한 표는 빈 쪽에 들어가는가.
/// 실측이 덮는 꼴만: 저장 줄 없는 빈 문단, 글자처럼 개체 없음, 표 하나 + 앞선 그림·도형, 같은 가로 기준·왼쪽 정렬·
/// 세로 오프셋 0. 그 밖은 종전 경로(나눔·흐름)에 둔다.
fn pushed_by_order_one_sibling(st: &TypesetState, input: &BlockTableInput<'_>, dpi: f64) -> bool {
    pushed_by_order_sibling_extent(st, input, dpi)
        .is_some_and(|table_bottom| table_bottom <= st.base_available_height() + 0.5)
}

/// [hwpx-cowork] 2026-11-27 R8T15 Q3: 같은 문단의 앞 자리차지 그림·도형에 밀린 쪼갤 수 있는 표가 빈 쪽보다 커도
/// 이 쪽 남은 자리에서 쪼개지 않는다 — 들어감 검사는 온전한 차지 높이로 하고( 와 같음) 안 들면 넘김 신호 → 표를 다음 쪽
/// 대기열로, 다음 쪽 처음에서 보통 나눔(R4B1). 앵커 줄·뒤 글은 이 쪽(그림 아래). 한/글 2022 실측 r6b3-pic-big
/// (그림 30000×6000 → CELL 표 18행 72000: 표 8쪽 0 65661 + 9쪽 0 6339, 앵커 줄 7980·뒤 글 9960 은 7쪽). 빈 쪽에 드는 표는
/// (`try_defer` 저장 프레임 이월)가 맡는다. 소비: `block/prepare.rs` 이월 게이트.
pub(super) fn pushed_by_order_sibling_oversize(
    st: &TypesetState,
    input: &BlockTableInput<'_>,
    dpi: f64,
) -> bool {
    st.col_count == 1
        && pushed_by_order_sibling_extent(st, input, dpi)
            .is_some_and(|table_bottom| table_bottom > st.base_available_height() + 0.5)
}

/// 밀린 표(앞 그림·도형이 가로로 겹쳐 흐름이 앵커 아래로 내려옴)이면 표의 온전한 차지 높이(px).
fn pushed_by_order_sibling_extent(
    st: &TypesetState,
    input: &BlockTableInput<'_>,
    dpi: f64,
) -> Option<f64> {
    use crate::model::control::Control;
    use crate::model::shape::HorzAlign;
    let (para, table, ctrl_idx) = (input.para, input.table, input.ctrl_idx);
    let common = &table.common;
    if !para.text.is_empty()
        || !crate::renderer::para_has_no_stored_line_segs(para)
        || !is_para_topbottom_float(common)
        || !common.flow_with_text
        || common.horz_align != HorzAlign::Left
        || signed_hwpunit(common.vertical_offset) != 0
        || table.caption.is_some()
        || st.current_height <= input.para_start_height + 0.5
    {
        return None;
    }
    let horz_range = |c: &crate::model::shape::CommonObjAttr, width: i64, left: i64, right: i64| {
        let x = i64::from(signed_hwpunit(c.horizontal_offset));
        (x, x + width + left + right)
    };
    let (tx0, tx1) = horz_range(
        common,
        i64::from(common.width),
        i64::from(table.outer_margin_left),
        i64::from(table.outer_margin_right),
    );
    let require_both = input.styles.flow_options.require_both_overlap;
    let mut pushers = 0usize;
    for (ci, control) in para.controls.iter().enumerate() {
        let sibling = match control {
            _ if control_leaves_table_anchor_empty(control) => continue,
            Control::Table(_) if ci == ctrl_idx => continue,
            Control::Picture(p)
                if ci < ctrl_idx && p.caption.is_none() && is_para_topbottom_float(&p.common) =>
            {
                &p.common
            }
            Control::Shape(s) if ci < ctrl_idx && is_para_topbottom_float(s.common()) => s.common(),
            _ => return None,
        };
        if sibling.horz_rel_to != common.horz_rel_to || sibling.horz_align != HorzAlign::Left {
            return None;
        }
        let m = &sibling.margin;
        let (sx0, sx1) = horz_range(
            sibling,
            i64::from(sibling.width),
            i64::from(m.left),
            i64::from(m.right),
        );
        // 면제: 앞 개체도 본문 제한이고 겹침 허용이 (호환 MS_WORD 면 둘 다, 아니면) 하나라도 켜짐.
        let allowed = if require_both {
            sibling.allow_overlap && common.allow_overlap
        } else {
            sibling.allow_overlap || common.allow_overlap
        };
        if sibling.flow_with_text && allowed {
            return None;
        }
        if sx0 < tx1 && tx0 < sx1 {
            pushers += 1;
        }
    }
    let table_bottom = hwpunit_to_px(i32::from(table.outer_margin_top), dpi)
        + input.ft.effective_height
        + hwpunit_to_px(i32::from(table.outer_margin_bottom), dpi);
    (pushers > 0).then_some(table_bottom)
}

/// 저장 호스트와 뒤 본문이 같은 쪽의 연속 글줄임을 실제 저장 사다리로 확인한다.
/// 개체만 이월될 때에도 이 줄들은 현재 쪽에 남는다. 계산 줄을 저장 줄로 간주하지 않는다.
fn saved_host_matches_current_frame(
    st: &TypesetState,
    input: BlockTableInput<'_>,
    dpi: f64,
) -> bool {
    let para = input.para;
    if st.profile.session_edited()
        || !(st.profile.hwp5_stored_pagination_layout() || st.profile.hwpx_stored_layout())
        || !para.text.is_empty()
        || para.stored_text_partition_is_dirty()
        || para.cell_format_vpos_dirty
        || para
            .controls
            .iter()
            .filter(|c| !control_leaves_table_anchor_empty(c))
            .count()
            != 1
    {
        return false;
    }
    let ([host], Some(next)) = (
        para.line_segs.as_slice(),
        input.paragraphs_all.get(input.para_idx + 1),
    ) else {
        return false;
    };
    let Some(line) = next.line_segs.first() else {
        return false;
    };
    let real_line = |line: &crate::model::paragraph::LineSeg| {
        line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
            && line.vertical_pos >= 0
            && line.line_height > 0
    };
    let Some(style) = input.styles.para_styles.get(next.para_shape_id as usize) else {
        return false;
    };
    let base = st.vpos_page_base.or(st.vpos_lazy_base).unwrap_or(0);
    let Some(host_vpos) = host.vertical_pos.checked_sub(base) else {
        return false;
    };
    let Some(next_bottom) = line
        .vertical_pos
        .saturating_add(line.line_height)
        .checked_sub(base)
    else {
        return false;
    };
    let host_origin = st.vpos_col_anchor + hwpunit_to_px(host_vpos, dpi);
    let next_end = st.vpos_col_anchor + hwpunit_to_px(next_bottom, dpi);
    let gap = crate::renderer::px_to_hwpunit(input.fmt.spacing_after + style.spacing_before, dpi);
    real_line(host)
        && real_line(line)
        && next.controls.is_empty()
        && !next.stored_text_partition_is_dirty()
        && !next.cell_format_vpos_dirty
        && next.column_type == crate::model::paragraph::ColumnBreakType::None
        && input.fmt.line_count() == 1
        && (host_origin - st.current_height - input.fmt.spacing_before).abs() <= dpi / 7200.0
        && (input.fmt.line_advances_sum(0..1)
            - hwpunit_to_px(host.line_height.saturating_add(host.line_spacing), dpi))
        .abs()
            <= dpi / 7200.0
        && next_end <= st.base_available_height()
        && i64::from(line.vertical_pos)
            == i64::from(host.vertical_pos)
                + i64::from(host.line_height)
                + i64::from(host.line_spacing)
                + i64::from(gap)
}
