//! 표 레이아웃 (layout_table + 셀 높이/줄범위 계산)

// [hwpx-cowork] 2026-11-28 표 조각 K5a: 칸 유닛·행 컷·칸 줄 자르기·저장 닫힘 메서드는 표 조각(표 조각) 파일로 옮김(결과 그대로).
#[path = "../typeset/table/piece/cut.rs"]
mod piece_cut;
// [hwpx-cowork] 2026-11-28 구조 정리 K5b: 칸 안 개체 띠 메서드는 개체 파일로 옮김(결과 그대로).
mod cell_object_band;
mod block_host_lines;
// [hwpx-cowork] 2026-11-28 칸 K10b: 칸 조각 세로 정렬 옮김·사용 높이 셈.
pub(crate) mod cell_piece_shift;
mod cut_alignment;
mod declared_first_frame;
mod deferred_flow_units;
mod empty_line_flow;
mod nested_empty_line_flow;
mod nested_header_frame;
mod plain_cell_flow;
// [hwpx-cowork] 2026-11-09 K4: 첫 저장 조각 행 프레임(`stored_plain_opening_row_frame`)도 같은 흡수 상한을 쓴다.
pub(crate) use plain_cell_flow::COMPLETE_ROW_BLANK_TAIL_ABSORB_HU;
mod reflow_block_frames;
pub(crate) use reflow_block_frames::ReflowBlockTableKey; // [hwpx-cowork] 2026-12-24
mod reflow_external_cut;
mod reflow_external_flow;
pub(in crate::renderer) use reflow_external_cut::ReflowExternalCutFrame;
mod reflow_fragment_content;
mod reflow_nested_band;
mod reflowed_nested_row;
mod row_block_cut;
mod row_defaults;
mod row_physical_band;
mod stored_block_frames;
mod stored_body_closed_frame;
mod stored_column_boundaries;
mod stored_complete_block_cut;
mod stored_deferred_picture_frame;
mod stored_empty_frame_restart;
mod stored_first_line_restart;
mod stored_frame_picture_lines;
mod stored_inline_closing_frame;
mod stored_inline_row_frame;
mod stored_intra_paragraph_frame;
mod stored_mixed_opening_frame;
mod stored_nested_fragment_frame;
mod stored_nested_frame;
mod stored_nested_host_flow;
mod stored_nested_outer_frame;
mod stored_nested_padding;
mod stored_nested_source_cut;
mod stored_nested_text_frames;
mod stored_ordinary_row_frame;
mod stored_overlay_text_frame;
mod stored_page_unit_frames;
mod stored_plain_cell_minimum;
mod stored_plain_row_frame;
mod stored_shared_cell_frame;
mod stored_span_content;
mod stored_span_reservation;
mod stored_span_row_owner;
mod stored_terminal_row_frame;
mod stored_text_frame_owner;
mod stored_wrapper_opening_frame;
mod stored_zero_origin;
mod straddle_continuation;
mod tac_host_end;
pub(crate) use stored_zero_origin::SavedZeroOriginWitness;
pub(super) mod unit_diagnostics;
mod wrapper_cell_viewport;
pub(super) use stored_nested_host_flow::StoredNestedHostFlow;

use super::super::composer::{compose_paragraph, ComposedLine, ComposedParagraph};
use super::super::height_measurer::{
    fit_measured_table_declared_tail_to_declared_height,
    fit_measured_table_nested_tail_to_declared_height,
    single_table_wrapper_has_vertical_alignment_space, stored_nested_table_empty_wrap_spacer,
    stored_nested_table_wrap_successor, stored_square_picture_empty_anchor_advance,
    stored_square_picture_has_adjacent_text, stored_square_picture_wrap_anchor_for_para,
    MeasuredTable,
};
use super::super::page_layout::LayoutRect;
use super::nested_table_origin::NestedTableOrigin;
mod rowspan_fragment_height;

use super::super::render_tree::*;
use super::super::style_resolver::{ResolvedBorderStyle, ResolvedStyleSet};
use crate::model::bin_data::BinDataContent;
use crate::model::control::Control;
use crate::model::paragraph::Paragraph;
use crate::model::style::{Alignment, BorderLine, CenterLine};
use crate::model::table::{TablePageBreak, VerticalAlign};
use crate::renderer::float_placement::{
    original_hwpx_column_rowbreak_equal_outer_margin_hu, signed_hwpunit,
    topbottom_float_outer_margin_left_hu, topbottom_flow_vertical_offset_hu,
};

const ROWBREAK_OBJECT_BOTTOM_BLEED_TOLERANCE_PX: f64 = 64.0;
/// [#3738 Stage 19] native HWP5가 빈 1×1 RowBreak picture table에 남기는 stale page
/// origin은 일반적인 local offset보다 한 페이지 단위로 크다. 이 값보다 작은 음수는
/// 일반 그림 위치일 수 있으므로 절대 보정하지 않는다.
const ROWBREAK_STALE_PAGE_SCALE_PICTURE_OFFSET_MIN_HU: i32 = -40_000;

// [hwpx-cowork] 2026-11-27 : 행 컷의 0.1px 여유(`ROW_CUT_CAPACITY_FP_EPSILON_PX`)는 지웠다 — 칸 줄 수용은
// 칸 줄 수용의 HU 정수 비교 한 규칙(`typeset::table_piece::cell_line_fits_hu` 'E2').
/// 쪽 스케일 칸 바닥값 — `cell_units` 쪽 프레임 판정과 같다. 이보다 작은 칸은
/// 한 쪽에 들어가므로 [#6114] TAC 그림 높이 회계를 적용하지 않는다.
const PAGE_SCALE_CELL_HEIGHT_PX: f64 = 800.0;

/// Paint-only extent of the character border owned by an object row.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct TableCharBorder {
    fill_id: u16,
    before: f64,
    after: f64,
}

/// [#2424 프로파일] 분할 표 컷 프리미티브 실측 카운터 — `RHWP_2424_PROFILE` 전용, 동작 불변.
/// 프로세스 누적이며 `RHWP_2424_STEP_PROFILE` 출력(typeset.rs)이 스냅샷을 읽는다.
pub(crate) static ISSUE2424_ADVANCE_ROW_CUT_CALLS: std::sync::atomic::AtomicU64 =
    std::sync::atomic::AtomicU64::new(0);
pub(crate) static ISSUE2424_ADVANCE_ROW_CUT_NANOS: std::sync::atomic::AtomicU64 =
    std::sync::atomic::AtomicU64::new(0);
pub(crate) static ISSUE2424_CELL_UNITS_HITS: std::sync::atomic::AtomicU64 =
    std::sync::atomic::AtomicU64::new(0);
pub(crate) static ISSUE2424_CELL_UNITS_MISSES: std::sync::atomic::AtomicU64 =
    std::sync::atomic::AtomicU64::new(0);
pub(crate) static ISSUE2424_CELL_UNITS_MISS_NANOS: std::sync::atomic::AtomicU64 =
    std::sync::atomic::AtomicU64::new(0);

/// [#2424 프로파일] env 게이트 1회 판정. wasm 은 항상 false 라 `Instant::now` 가
/// 호출되지 않는다 (`paginate_pass` 의 게이트 패턴과 동일 규약).
pub(crate) fn issue2424_profile_enabled() -> bool {
    #[cfg(target_arch = "wasm32")]
    {
        false
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        static ENABLED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
        *ENABLED.get_or_init(|| {
            std::env::var("RHWP_2424_PROFILE").is_ok_and(|value| !value.is_empty() && value != "0")
        })
    }
}

/// [Task #548] paragraph 의 line N 에 적용되는 effective margin_left.
/// paragraph_layout.rs 의 line_indent 산식과 동일 (단일 룰).
/// - positive indent: line 0 에만 +indent 적용 (첫줄 들여쓰기)
/// - negative indent (hanging): line N≥1 에 +|indent| 적용
/// - indent=0: 모든 line 에 margin_left 만 적용
pub(super) fn effective_margin_left_line(margin_left: f64, indent: f64, line_n: usize) -> f64 {
    let line_indent = if indent > 0.0 {
        if line_n == 0 {
            indent
        } else {
            0.0
        }
    } else if indent < 0.0 {
        if line_n == 0 {
            0.0
        } else {
            indent.abs()
        }
    } else {
        0.0
    };
    margin_left + line_indent
}

/// [hwpx-cowork] 2026-11-26 R7C: 위·아래 캡션의 가로 띠(x, 폭 — px). fullSz(모델 `include_margin`)면
/// 개체 차지 상자 폭(표 + 좌우 바깥 여백)이고 x 는 왼쪽 바깥 여백만큼 앞 — 캡션 자리는 차지 상자(`occupied_box`) 안에서 정한다.
/// 한/글 2022 tacobj2-caption-width ㄷ(표 30000 + 여백 3000×2, fullSz 1): 캡션 줄 폭 36000, x = 표 x − 3000
/// — 종전 엔진 폭 30000·x +3004). 줄 나눔 폭은 이미 같은 규칙(`document.rs` 캡션 합성).
/// 나눈 표의 첫·끝 조각(`table_partial.rs`)도 같은 띠를 쓴다.
pub(crate) fn top_bottom_caption_band(
    table: &crate::model::table::Table,
    caption: &crate::model::shape::Caption,
    table_x: f64,
    table_width: f64,
    dpi: f64,
) -> (f64, f64) {
    if !caption.include_margin {
        return (table_x, table_width);
    }
    let left = hwpunit_to_px(i32::from(table.outer_margin_left).max(0), dpi);
    let right = hwpunit_to_px(i32::from(table.outer_margin_right).max(0), dpi);
    (table_x - left, table_width + left + right)
}

/// [hwpx-cowork] 투명 1×1 상자(안쪽 표 하나만 든 바깥 표)의 가로 음수 오프셋 보정(px).
/// 한/글 2022 실측(조판 회귀 A, 본문·단·칸의 wrapper·표·그림·도형 h-offset -1500): 떠 있는 개체의
/// 음수 가로 오프셋은 0 자리에 놓인다. 상자 원점은 `compute_table_x_position` 이 음수를 그대로
/// 쓰므로, 안쪽 표가 상자 원점을 따르게 된 뒤에도 종전처럼 단 왼쪽에 남도록 상자만 보정한다.
fn wrapper_negative_offset_correction(table: &crate::model::table::Table, dpi: f64) -> f64 {
    use crate::model::shape::HorzAlign;
    let common = &table.common;
    let off = crate::renderer::float_placement::signed_hwpunit(common.horizontal_offset);
    // 실측은 단 기준뿐이므로 문단·단 기준에만 적용한다.
    if common.treat_as_char
        || off >= 0
        || !matches!(
            common.horz_rel_to,
            crate::model::shape::HorzRelTo::Para | crate::model::shape::HorzRelTo::Column
        )
    {
        return 0.0;
    }
    let fix = hwpunit_to_px(-off, dpi);
    match crate::renderer::float_placement::effective_table_horz_align(common.horz_align) {
        HorzAlign::Right | HorzAlign::Outside => -fix,
        _ => fix,
    }
}

/// [#6353] 머리말·바탕쪽 셀 오른쪽 TAC 는 저장 줄 폭(sw)에 붙인다.
/// 본문 표는 셀 내폭을 유지해 issue_617 exam_kor 본문 스냅샷을 흔들지 않는다.
fn header_cell_tac_right_box_w(
    para: &Paragraph,
    line_idx: usize,
    inner_width: f64,
    dpi: f64,
    in_header_or_master: bool,
) -> f64 {
    if !in_header_or_master {
        return inner_width;
    }
    para.line_segs
        .get(line_idx)
        .filter(|seg| seg.segment_width > 0)
        .map(|seg| hwpunit_to_px(seg.segment_width, dpi))
        .filter(|&sw| sw + 0.5 < inner_width)
        .unwrap_or(inner_width)
}

fn cell_para_line_anchor_y(
    base_y: f64,
    content_cell_y: f64,
    pad_top: f64,
    vertical_pos_hu: i32,
    dpi: f64,
    use_top_vpos_anchor: bool,
    upper_clip_line_reservation: f64,
) -> f64 {
    if use_top_vpos_anchor {
        // Top/vpos 앵커는 평상시 `base_y`의 vertical-align offset을 의도적으로
        // 무시한다. 단, RowBreak continuation의 page-clip 보정은 바로 이
        // absolute vpos 경로에도 적용해야 한다. 그렇지 않으면 text_y_start에
        // 예약값을 더해도 실제 문단은 종전 y에 남아 첫 줄이 clip 밖에서 사라진다.
        content_cell_y + pad_top + hwpunit_to_px(vertical_pos_hu, dpi) + upper_clip_line_reservation
    } else {
        base_y + hwpunit_to_px(vertical_pos_hu, dpi)
    }
}

/// [#6114] 쪽 나눔이 허용되고 선언 높이가 쪽 규모인 칸.
/// 이 칸의 그림-only TAC 줄만 페인트 높이로 조각 회계·흐름을 민다.
fn cell_is_page_split_candidate(
    cell: &crate::model::table::Cell,
    table: &crate::model::table::Table,
    dpi: f64,
) -> bool {
    !matches!(table.layout_page_break(), TablePageBreak::None)
        && hwpunit_to_px(cell.height.min(i32::MAX as u32) as i32, dpi) >= PAGE_SCALE_CELL_HEIGHT_PX
}

/// [#6697] 칸 안 **문단 기준 자리차지** 중첩 표가 호스트 문단 상단에서 내려앉는 몫.
///
/// 본문 경로는 이 오프셋을 앵커 y 에 더하는데(`#6104`) 셀 경로는 한 번도 읽지 않아
/// 표가 호스트 줄과 같은 y 에 놓였다(80550 30쪽: 지시 +40.8px, rhwp 0 — 한/글이
/// 31쪽으로 넘기는 표를 30쪽 바닥에 밀어 넣는다).
///
/// ⚠ `vertical_offset` 은 `u32` 에 담긴 **부호 있는** 값이다(`4294944683` = −22613HU).
/// `signed_hwpunit` 없이 `> 0` 을 보면 음수가 통과해 표가 위로 튄다(3184241 −301.5px).
///
/// ⚠ 범위는 텍스트를 밀어내는 **어울림**(`TopAndBottom`·`Square`) 로 한정한다. 두
/// wrap 모두 문단 기준 `vertOffset` 을 따르는데, 셀 안 제목 줄이 어울림 표를 안으면
/// (`#6697` 이 그 제목 줄을 그리기 시작한 뒤) `Square` 표만 오프셋이 빠져 표가 제목
/// 줄과 같은 y 에 겹친다. 글 앞/뒤 overlay(`InFrontOfText`·`BehindText`) 표는 세로
/// 배치 계약이 따로 있어 제외한다 — 그쪽까지 먹이면 편람 1×1 안내 상자가 본문 글자
/// 위로 내려앉는다(`text_overlap` 18 → 22).
#[doc(hidden)]
pub fn para_relative_float_table_lead(table: &crate::model::table::Table, dpi: f64) -> f64 {
    if table.common.treat_as_char
        || !matches!(table.common.vert_rel_to, VertRelTo::Para)
        || !matches!(
            table.layout_text_wrap(), // [hwpx-cowork] 2026-11-04 표 TIGHT/THROUGH = SQUARE
            TextWrap::TopAndBottom | TextWrap::Square
        )
    {
        return 0.0;
    }
    let offset = signed_hwpunit(table.common.vertical_offset);
    if offset <= 0 {
        return 0.0;
    }
    hwpunit_to_px(offset, dpi)
}

fn reflow_nested_table_has_outer_frame(
    para: &Paragraph,
    table: &crate::model::table::Table,
) -> bool {
    crate::renderer::para_has_no_stored_line_segs(para)
        && !table.common.treat_as_char
        && table.common.text_wrap == TextWrap::TopAndBottom
        && matches!(
            table.common.horz_rel_to,
            HorzRelTo::Para | HorzRelTo::Column
        )
}

fn has_initial_tac_shape_host(paragraphs: &[Paragraph]) -> bool {
    paragraphs.first().is_some_and(|para| {
        para.text.trim().is_empty()
            && para
                .controls
                .iter()
                .any(|ctrl| matches!(ctrl, Control::Shape(shape) if shape.common().treat_as_char))
    })
}

/// native HWP5와 original HWPX의 빈 RowBreak 그림 표가 fresh page로 이월된 뒤에도, 내부 picture가
/// 이월 전 outer host 좌표를 상쇄하지 않도록 하는 정확한 형상 판정이다.
///
/// `host_stored_vpos_hu`는 table의 소유 문단에서만 얻을 수 있으며 셀 paragraph의
/// vpos와 다르다. 이 값을 table-cell 경로까지 명시적으로 전달해, page-scale 음수
/// picture offset이 의도한 일반 음수 위치인지와 page boundary 상쇄인지 구분한다.
fn stored_layout_relocated_empty_rowbreak_picture_resets_offset(
    stored_layout: bool,
    native_hwp5_layout: bool,
    host_stored_vpos_hu: Option<i32>,
    table: &crate::model::table::Table,
    cell: &crate::model::table::Cell,
    para: &Paragraph,
    picture: &crate::model::image::Picture,
) -> bool {
    let Some(host_vpos) = host_stored_vpos_hu else {
        return false;
    };
    if !stored_layout
        || host_vpos <= 0
        || table.layout_page_break() != TablePageBreak::RowBreak
        || table.common.treat_as_char
        || !matches!(table.common.text_wrap, TextWrap::TopAndBottom)
        || !matches!(table.common.vert_rel_to, VertRelTo::Para)
        || table.row_count != 1
        || table.col_count != 1
        || table.cells.len() != 1
        || cell.row != 0
        || cell.col != 0
        || cell.row_span != 1
        || cell.col_span != 1
        || cell.paragraphs.len() != 1
        || !para.text.trim().is_empty()
        || para.controls.len() != 1
        || para.line_segs.len() != 1
        || para.line_segs[0].vertical_pos != 0
        || !matches!(picture.common.text_wrap, TextWrap::TopAndBottom)
        || picture.common.treat_as_char
        || !picture.common.flow_with_text
        || !matches!(picture.common.vert_rel_to, VertRelTo::Para)
    {
        return false;
    }

    let table_offset = signed_hwpunit(table.common.vertical_offset);
    let picture_offset = signed_hwpunit(picture.common.vertical_offset);
    let relocated_page_ladder = table_offset > 0
        && picture_offset < 0
        && (host_vpos as i64 + table_offset as i64 + picture_offset as i64).abs() <= 8;
    // HWP p25 (pi=357)는 table vOffset=0인데 picture에만 stale -50000 HU가 남았다.
    // 이는 다음 쪽 ladder가 아니라 같은 물리 쪽의 page-scale stale origin이다. HWPX
    // stored-layout에는 이 HWP5 직렬화 서명이 없으므로 native 경로에만 한정한다.
    let same_page_stale_hwp5_picture = native_hwp5_layout
        && table_offset == 0
        && picture_offset <= ROWBREAK_STALE_PAGE_SCALE_PICTURE_OFFSET_MIN_HU;
    relocated_page_ladder || same_page_stale_hwp5_picture
}

use super::super::composer::effective_text_for_metrics;
use super::super::{hwpunit_to_px, ShapeStyle};
use super::border_rendering::{
    apply_table_border_overrides, build_row_col_x, collect_cell_borders, create_border_line_nodes,
    mark_cell_span_interior_covered, render_cell_diagonal, render_edge_borders,
    render_spaced_cell_borders, render_transparent_borders,
};
use super::text_measurement::{estimate_text_width, resolved_to_text_style};
use super::utils::find_bin_data_bytes;
use super::{para_has_visible_text, CellContext, CellPathEntry, LayoutEngine};

// 표 수평 정렬: model::shape 타입 사용
use crate::model::shape::{
    Caption, CaptionDirection, CommonObjAttr, HorzAlign, HorzRelTo, TextWrap, VertAlign, VertRelTo,
};

/// 투명 1×1 래퍼 `outer`를 펼쳐 `drawn`을 그릴 때 그 셀 내용이 쓸 주소의 기준.
///
/// 화면에서 펼친 래퍼도 논리 주소의 한 단계다. 래퍼 자신의 주소(`enclosing`, 없으면
/// 본문 `table_meta`)에서 `drawn`까지 래퍼마다 유일한 셀 `(0, 0)`과 그 문단의 첫 표
/// 컨트롤 단계를 잇는다. 배치 분기와 `TableNode` 좌표는 계속 래퍼의 문맥을 쓴다.
pub(super) fn unwrapped_table_cell_ctx(
    enclosing: Option<&CellContext>,
    table_meta: Option<(usize, usize)>,
    outer: &crate::model::table::Table,
    drawn: &crate::model::table::Table,
) -> Option<CellContext> {
    let mut ctx = enclosing.cloned().or_else(|| {
        table_meta.map(|(parent_para_index, control_index)| CellContext {
            in_textbox: false,
            parent_para_index,
            path: vec![CellPathEntry {
                control_index,
                cell_index: 0,
                cell_para_index: 0,
                text_direction: 0,
            }],
        })
    })?;
    let mut table = outer;
    while !std::ptr::eq(table, drawn) {
        let cell = table.cells.first()?;
        let (control_index, nested) = cell
            .paragraphs
            .first()?
            .controls
            .iter()
            .enumerate()
            .find_map(|(index, control)| match control {
                Control::Table(nested) => Some((index, nested.as_ref())),
                _ => None,
            })?;
        if let Some(wrapper) = ctx.path.last_mut() {
            wrapper.cell_index = 0;
            wrapper.cell_para_index = 0;
            wrapper.text_direction = cell.text_direction;
        }
        ctx.path.push(CellPathEntry {
            control_index,
            cell_index: 0,
            cell_para_index: 0,
            text_direction: 0,
        });
        table = nested;
    }
    Some(ctx)
}

/// A clipped table cell still has to expose an immediately nested table's
/// *outer border*. A nested table can begin after the host cell's left padding
/// while retaining its stored width, which puts that right border just beyond
/// the host cell's logical content rectangle. A completed nested table can
/// likewise end one border-width below an ancestor wrapper clip. Clipping at
/// the logical rectangle then removes the entire border even though the table
/// layout emitted it (issue2007 p2-p4, p9).
///
/// Do not expand to every descendant: a RowBreak continuation deliberately
/// keeps future-page text below its physical cell clip. This is restricted to
/// direct nested `Table` outer vertical `Line`s. When the outer clip expands,
/// direct nested `TableCell` content remains bounded by the host's original
/// horizontal viewport so the border exception cannot reveal a text tail.
/// The vertical correction is separately bounded to a terminal border that
/// misses the clip by at most six pixels.
///
/// [#5587] The exposure is for a nested table whose *stored width* still fits
/// the host cell and only leaves the clip because it starts after the cell's
/// left padding (42065: nested width <= host cell width).  A nested table that
/// declares a width wider than its host cell is a different source shape —
/// 00387's dotted 46,490HU box inside a 45,359HU cell — and 한글 paints it cut
/// at the parent's edge.  Widening the clip for that shape would drag the
/// dotted frame past the outer table border, so it keeps the host viewport.
/// [#6861] **저장 사다리가 자리를 잡아 준 과폭 중첩 표**의 셀·문단·컨트롤 소유.
///
/// `#5587` 은 "부모 셀보다 넓게 저장된 중첩 표는 한글도 부모 경계에서 자른다"로 정리했다.
/// 그런데 `3194097` 1쪽은 정반대다 — 한글이 바깥 표 오른쪽 끝을 **30.15px 넘겨** 중첩 표
/// 테두리를 그대로 그린다.
///
/// 갈림은 **저장 줄 폭**이 준다. 호스트 문단의 `LINE_SEG.segment_width` 가 중첩 표의
/// 선언 폭을 품고 있으면 한글이 그 폭만큼 **자리를 잡아 준 것**이고, 못 품으면 자리를
/// 안 준 것이다.
///
/// ```text
///   3194097   sw 50,440 >= 중첩 50,170   → 자리를 잡아 줬다 → 넘겨 그린다
///   #5587     sw 34,160 <  중첩 35,144   → 안 잡아 줬다     → 부모 경계에서 자른다
/// ```
///
/// 문턱 상수가 없다 — 문서가 스스로 두 값을 준다(환산 오차 0.5 HU 허용은 없다,
/// 둘 다 HWPUNIT 정수 비교다).
pub(super) fn tables_with_ladder_reserved_nested_overflow(
    table: &crate::model::table::Table,
) -> std::collections::HashSet<(u32, usize, usize)> {
    let mut reserved = std::collections::HashSet::new();
    for (index, cell) in table.cells.iter().enumerate() {
        let Ok(index) = u32::try_from(index) else {
            continue;
        };
        for (para_index, para) in cell.paragraphs.iter().enumerate() {
            for (control_index, control) in para.controls.iter().enumerate() {
                let Control::Table(nested) = control else {
                    continue;
                };
                // [hwpx-cowork] 과폭 중첩 표가 있는 칸만 행의 호스트 사다리를 확인한다.
                // 일반 텍스트 칸마다 표 전체를 다시 훑으면 현재 한 쪽 그리기도 제곱 시간이 든다.
                if crate::renderer::typeset::is_reparsed_single_column_cell_split_row(
                    table,
                    usize::from(cell.row),
                ) {
                    continue;
                }
                // 같은 셀의 다른 문단이나 같은 문단의 다른 줄이 예약한 폭을
                // 빌리지 않는다. 실제 컨트롤 슬롯의 저장 줄만 근거로 사용한다.
                let stored_width = super::control_line_seg_index(para, control_index)
                    .and_then(|line| para.line_segs.get(line))
                    .map_or(0, |segment| segment.segment_width);
                if nested.common.width > 0
                    && i64::from(stored_width) >= i64::from(nested.common.width)
                {
                    reserved.insert((index, para_index, control_index));
                }
            }
        }
    }
    reserved
}

fn extend_clipped_cell_horizontal_clip_to_nested_table_borders(
    cell_node: &mut RenderNode,
    ladder_reserved_tables: &std::collections::HashSet<(u32, usize, usize)>,
    // [#6861] 넓힌 clip 의 상한 — 본문 우단. 사다리가 자리를 잡아 줬어도 **용지 밖까지**
    // 내보내지는 않는다(1480000-201200206: 상한 없이 켜면 용지 밖 2 → 9).
    ladder_reserved_clip_right_limit: f64,
) {
    let RenderNodeType::TableCell(cell_meta) = &cell_node.node_type else {
        return;
    };
    if !cell_meta.clip {
        return;
    }
    if cell_meta.closed_reflow_frame {
        return;
    }

    let host_clip_left = cell_node.bbox.x;
    let host_clip_right = cell_node.bbox.x + cell_node.bbox.width;
    let host_clip_width = host_clip_right - host_clip_left;
    let mut clip_left = host_clip_left;
    let mut clip_right = host_clip_right;

    for table_node in &mut cell_node.children {
        let RenderNodeType::Table(table_meta) = &table_node.node_type else {
            continue;
        };
        let table_left = table_node.bbox.x;
        let table_right = table_node.bbox.x + table_node.bbox.width;
        // [#5587] 부모 셀보다 넓게 저장된 중첩표는 clip 확장 대상이 아니다.
        // [#6861] 단, **저장 사다리가 그 폭만큼 자리를 잡아 준** 경우는 예외다 —
        // 한글도 그때는 부모 경계를 넘겨 그린다(위 헬퍼의 판별).
        let ladder_reserved = cell_meta
            .model_cell_index
            .zip(table_meta.para_index)
            .zip(table_meta.control_index)
            .is_some_and(|((cell, para), control)| {
                ladder_reserved_tables.contains(&(cell, para, control))
            });
        // 사다리가 잡아 준 자리라도 본문 우단을 넘어서까지 열어 주지는 않는다.
        let ladder_reserved = ladder_reserved
            && table_node.bbox.x + table_node.bbox.width
                <= ladder_reserved_clip_right_limit + NESTED_OVER_WIDE_EPSILON_PX;
        // [hwpx-cowork] 과폭 판정은 저장 폭 그대로(HU→px 환산 오차만 허용) 한다. 0.5px 허용이면
        // 칸보다 37HU 이하로 넓은 표가 clip 을 칸 밖으로 넓혀 넘친 부분이 보였다 — 한/글 2022 는
        // 그 넘침을 칸 상자에서 자른다(vendor/README 72 "넘친 부분은 잘린다"; regression-20261104
        // W 폭 축 wide: 칸 42000HU 안 42034HU 표, 한/글 보이는 오른끝 673 = 칸 상자 오른끝 673.4,
        // 확장 clip 이면 677.7). 저장 폭이 칸 이하인 표(#5587 42065 안 여백 이동)는 종전대로다.
        let over_wide = table_node.bbox.width > host_clip_width + NESTED_OVER_WIDE_STORED_EPSILON_PX
            && !ladder_reserved;
        let mut found_outer_vertical_border = false;

        if !over_wide {
            for border_node in &table_node.children {
                let RenderNodeType::Line(line) = &border_node.node_type else {
                    continue;
                };
                // Cell-content lines can be arbitrary.  Only a near-vertical
                // table edge that sits on the nested table's left/right boundary
                // is eligible to enlarge the clipping viewport.
                if (line.x1 - line.x2).abs() > 0.01 || (line.y1 - line.y2).abs() < 1.0 {
                    continue;
                }
                let x = line.x1;
                let outer_edge_tolerance = (line.style.width + 1.0).max(2.0);
                if (x - table_left).abs() > outer_edge_tolerance
                    && (x - table_right).abs() > outer_edge_tolerance
                {
                    continue;
                }
                let half_stroke = line.style.width / 2.0;
                clip_left = clip_left.min(x - half_stroke);
                clip_right = clip_right.max(x + half_stroke);
                found_outer_vertical_border = true;
            }

            if !found_outer_vertical_border {
                // 일부 normal/partial 표는 현재 부모 subtree가 최종 edge `Line`을
                // 붙이기 전에도 직접 child Table bbox를 완성한다(42065 p2-p3). 이
                // bbox는 table의 물리 stored-width 경계이므로 작은 stroke 여유만
                // 포함해 가로 clip의 fallback으로 쓸 수 있다. 세로 bbox는 전혀
                // 확장하지 않아 다음 쪽 continuation tail은 계속 가려진다.
                const FALLBACK_BORDER_HALF_STROKE_PX: f64 = 1.0;
                clip_left = clip_left.min(table_left - FALLBACK_BORDER_HALF_STROKE_PX);
                clip_right = clip_right.max(table_right + FALLBACK_BORDER_HALF_STROKE_PX);
            }
        }

        if table_left < host_clip_left - NESTED_FRAGMENT_EDGE_EPSILON_PX
            || table_right > host_clip_right + NESTED_FRAGMENT_EDGE_EPSILON_PX
        {
            // Keep the direct child table's frame visible through the expanded
            // host clip, but never let its cell content paint past the parent
            // grid edge. The table's `Line` children stay outside this clamp.
            for nested_cell in &mut table_node.children {
                let RenderNodeType::TableCell(nested_meta) = &nested_cell.node_type else {
                    continue;
                };
                if !nested_meta.clip {
                    continue;
                }
                let content_left = nested_cell.bbox.x.max(host_clip_left);
                let content_right = (nested_cell.bbox.x + nested_cell.bbox.width)
                    .min(host_clip_right)
                    .max(content_left);
                nested_cell.bbox.x = content_left;
                nested_cell.bbox.width = content_right - content_left;
            }
        }
    }

    cell_node.bbox.x = clip_left;
    cell_node.bbox.width = (clip_right - clip_left).max(0.0);
}

/// A terminal table border may be just outside a *wrapper ancestor* clip even
/// though its direct host cell contains it. This is distinct from a real
/// continuation: allowing an arbitrary descendant's vertical extent would
/// reveal future-page text, but a completed outer horizontal border within a
/// few pixels is paint-only. Preserve exactly that stroke interval (42065 p9).
const NESTED_COMPLETED_BORDER_CLIP_OVERFLOW_PX: f64 = 6.0;

fn extend_clipped_cell_vertical_clip_to_nearby_nested_table_borders(cell_node: &mut RenderNode) {
    let RenderNodeType::TableCell(cell_meta) = &cell_node.node_type else {
        return;
    };
    if !cell_meta.clip {
        return;
    }

    fn scan_table_borders(
        node: &RenderNode,
        clip_top: f64,
        clip_bottom: f64,
        extended_top: &mut f64,
        extended_bottom: &mut f64,
    ) {
        if matches!(node.node_type, RenderNodeType::Table(_)) {
            let table_left = node.bbox.x;
            let table_right = table_left + node.bbox.width;
            let table_top = node.bbox.y;
            let table_bottom = table_top + node.bbox.height;
            for child in &node.children {
                let RenderNodeType::Line(line) = &child.node_type else {
                    continue;
                };
                if (line.y1 - line.y2).abs() > NESTED_FRAGMENT_EDGE_EPSILON_PX
                    || (line.x1.min(line.x2) - table_left).abs() > NESTED_FRAGMENT_EDGE_EPSILON_PX
                    || (line.x1.max(line.x2) - table_right).abs() > NESTED_FRAGMENT_EDGE_EPSILON_PX
                {
                    continue;
                }
                let is_outer_top = (line.y1 - table_top).abs() <= NESTED_FRAGMENT_EDGE_EPSILON_PX;
                let is_outer_bottom =
                    (line.y1 - table_bottom).abs() <= NESTED_FRAGMENT_EDGE_EPSILON_PX;
                if !is_outer_top && !is_outer_bottom {
                    continue;
                }
                let half_stroke = line.style.width.max(NESTED_FRAGMENT_EDGE_EPSILON_PX) / 2.0;
                let paint_top = line.y1 - half_stroke;
                let paint_bottom = line.y1 + half_stroke;
                if paint_top < clip_top
                    && clip_top - paint_top <= NESTED_COMPLETED_BORDER_CLIP_OVERFLOW_PX
                {
                    *extended_top =
                        (*extended_top).min(paint_top - NESTED_FRAGMENT_FRAME_INSET_EPSILON_PX);
                }
                if paint_bottom > clip_bottom
                    && paint_bottom - clip_bottom <= NESTED_COMPLETED_BORDER_CLIP_OVERFLOW_PX
                {
                    *extended_bottom = (*extended_bottom)
                        .max(paint_bottom + NESTED_FRAGMENT_FRAME_INSET_EPSILON_PX);
                }
            }
        }
        for child in &node.children {
            scan_table_borders(child, clip_top, clip_bottom, extended_top, extended_bottom);
        }
    }

    let clip_top = cell_node.bbox.y;
    let clip_bottom = clip_top + cell_node.bbox.height;
    let mut extended_top = clip_top;
    let mut extended_bottom = clip_bottom;
    for child in &cell_node.children {
        scan_table_borders(
            child,
            clip_top,
            clip_bottom,
            &mut extended_top,
            &mut extended_bottom,
        );
    }
    cell_node.bbox.y = extended_top;
    cell_node.bbox.height = (extended_bottom - extended_top).max(0.0);
}

/// A table's logical stored width can end just inside a direct cell whose
/// horizontal paint extent was widened for a nested table border.  Preserve
/// that direct-cell extent on the table node before its parent cell computes
/// the next clip.  Without the post-order propagation, p10-p16's 1x1
/// continuation chain stops at the first table: the grandchild right edge is
/// correct, but the outer Cell and Body clips still cut it away.
///
/// Only direct `TableCell` children participate.  This deliberately does not
/// union arbitrary descendants (which could include next-page continuation
/// tails); it forwards the same horizontal paint boundary that the immediate
/// table already owns.
fn extend_table_horizontal_bbox_to_direct_cell_paint(table_node: &mut RenderNode) {
    if !matches!(table_node.node_type, RenderNodeType::Table(_)) {
        return;
    }

    let mut left = table_node.bbox.x;
    let mut right = table_node.bbox.x + table_node.bbox.width;
    for child in &table_node.children {
        if matches!(child.node_type, RenderNodeType::TableCell(_)) {
            left = left.min(child.bbox.x);
            right = right.max(child.bbox.x + child.bbox.width);
        }
    }
    table_node.bbox.x = left;
    table_node.bbox.width = (right - left).max(0.0);
}

/// [#6122] 칸 안 인라인(TAC) 개체를 다음 줄로 내릴지 판정할 때의 폭 여유.
/// 저장 폭과 렌더 폭의 반올림 차이로 한 줄에 딱 맞는 개체가 밀려나지 않게 한다.
pub(super) const INLINE_WRAP_WIDTH_EPSILON_PX: f64 = 0.5;

const NESTED_FRAGMENT_EDGE_EPSILON_PX: f64 = 0.5;
/// [#5587] 중첩표가 부모 셀보다 이만큼 넘게 넓으면 "부모보다 넓게 저장된 표"로
/// 본다. 42065의 padding 이동 케이스는 저장 폭이 부모 셀 이하라 걸리지 않는다.
const NESTED_OVER_WIDE_EPSILON_PX: f64 = 0.5;
/// [hwpx-cowork] clip 확장의 과폭 판정용 — 저장 폭 비교의 부동소수 오차만 흡수한다(1HU = 0.0133px).
const NESTED_OVER_WIDE_STORED_EPSILON_PX: f64 = 0.01;
/// A table that leaks less than this distance into a clipped continuation cell
/// is the terminal border of the previous fragment, not content for this page.
/// Keeping it paints a stray horizontal line at the next page's top (42065
/// p10/p13), while the corresponding text is already correctly clipped away.
///
/// A native 1px border may be rasterized just below the logical clip by up to
/// roughly 5px at the renderer's layout scale.  Six pixels remains below the
/// smallest real continuation fragment in this fixture, so it only suppresses
/// that paint residue rather than current-page table content.
const NESTED_FRAGMENT_RESIDUAL_BORDER_PX: f64 = 6.0;

/// SVG and Canvas both clip a stroke by its painted area, rather than by the
/// centerline.  Keep a reconstructed frame's whole stroke a hair inside the
/// viewport: a centreline exactly on the clip boundary loses its anti-aliased
/// outer half, and can disappear entirely at a fractional device scale.
const NESTED_FRAGMENT_FRAME_INSET_EPSILON_PX: f64 = 0.05;
const NESTED_FRAGMENT_FRAME_TARGET_EPSILON_PX: f64 = 0.05;

fn push_fragment_border_line(
    tree: &mut PageLayoutContext,
    table_node: &mut RenderNode,
    x1: f64,
    y1: f64,
    x2: f64,
    y2: f64,
    style: crate::renderer::LineStyle,
) {
    let line = LineNode::new(x1, y1, x2, y2, style);
    // [#6269] 상자는 잉크 범위로 잡되, 종전처럼 축 길이가 0 에 가까운 조각도
    // 최소 한 획은 차지하게 바닥을 둔다.
    let ink = line.ink_bbox();
    let bbox = BoundingBox::new(
        ink.x,
        ink.y,
        ink.width.max(NESTED_FRAGMENT_EDGE_EPSILON_PX),
        ink.height.max(NESTED_FRAGMENT_EDGE_EPSILON_PX),
    );
    table_node.children.push(RenderNode::new(
        tree.next_id(),
        RenderNodeType::Line(line),
        bbox,
    ));
}

fn has_fragment_border_line(table_node: &RenderNode, x1: f64, y1: f64, x2: f64, y2: f64) -> bool {
    table_node.children.iter().any(|child| {
        matches!(
            &child.node_type,
            RenderNodeType::Line(line)
                if (line.x1 - x1).abs() <= NESTED_FRAGMENT_EDGE_EPSILON_PX
                    && (line.y1 - y1).abs() <= NESTED_FRAGMENT_EDGE_EPSILON_PX
                    && (line.x2 - x2).abs() <= NESTED_FRAGMENT_EDGE_EPSILON_PX
                    && (line.y2 - y2).abs() <= NESTED_FRAGMENT_EDGE_EPSILON_PX
        )
    })
}

/// Return the reconstructed frame coordinate whose full painted stroke stays
/// inside the active clip. `at_top` selects the clip's upper or lower edge.
fn fragment_horizontal_frame_y(
    clip_top: f64,
    clip_bottom: f64,
    style: &crate::renderer::LineStyle,
    at_top: bool,
) -> f64 {
    let inset = style.width.max(NESTED_FRAGMENT_EDGE_EPSILON_PX) / 2.0
        + NESTED_FRAGMENT_FRAME_INSET_EPSILON_PX;
    if at_top {
        clip_top + inset
    } else {
        clip_bottom - inset
    }
}

/// Only the borderless 1×1 RowBreak continuation contract needs a synthetic
/// bottom edge at a physical page clip.  A multi-cell nested table owns real
/// row boundaries on later fragments; turning a purely geometric
/// `ends_after_clip` result into a full-width rule exposes a premature terminal
/// border on the preceding page (#4159, issue2007 p2).
fn reconstructs_clipped_fragment_bottom(table_node: &RenderNode) -> bool {
    matches!(
        &table_node.node_type,
        RenderNodeType::Table(TableNode {
            row_count: 1,
            col_count: 1,
            ..
        })
    )
}

/// Make one full-width fragment edge paint-safe without producing a double
/// rule. Native table layout commonly leaves the source border exactly on the
/// clip edge.  The old broad `has_fragment_border_line` tolerance treated that
/// clipped source line as equivalent to the reconstructed one, so no usable
/// frame was emitted (issue2007 p11/p14).  Prefer moving that exact source
/// line inward; add a line only when the source did not retain one.
fn ensure_fragment_horizontal_frame_inside_clip(
    tree: &mut PageLayoutContext,
    table_node: &mut RenderNode,
    table_left: f64,
    table_right: f64,
    clip_edge_y: f64,
    frame_y: f64,
    style: crate::renderer::LineStyle,
) {
    let has_target = table_node.children.iter().any(|child| {
        matches!(
            &child.node_type,
            RenderNodeType::Line(line)
                if child.visible
                    && (line.y1 - line.y2).abs() <= NESTED_FRAGMENT_EDGE_EPSILON_PX
                    && (line.x1.min(line.x2) - table_left).abs()
                        <= NESTED_FRAGMENT_EDGE_EPSILON_PX
                    && (line.x1.max(line.x2) - table_right).abs()
                        <= NESTED_FRAGMENT_EDGE_EPSILON_PX
                    && (line.y1 - frame_y).abs()
                        <= NESTED_FRAGMENT_FRAME_TARGET_EPSILON_PX
        )
    });
    if has_target {
        return;
    }

    if let Some(source_line) = table_node.children.iter_mut().find(|child| {
        matches!(
            &child.node_type,
            RenderNodeType::Line(line)
                if child.visible
                    && (line.y1 - line.y2).abs() <= NESTED_FRAGMENT_EDGE_EPSILON_PX
                    && (line.x1.min(line.x2) - table_left).abs()
                        <= NESTED_FRAGMENT_EDGE_EPSILON_PX
                    && (line.x1.max(line.x2) - table_right).abs()
                        <= NESTED_FRAGMENT_EDGE_EPSILON_PX
                    && (line.y1 - clip_edge_y).abs()
                        <= NESTED_FRAGMENT_EDGE_EPSILON_PX
        )
    }) {
        let delta_y = frame_y - source_line.bbox.y;
        if let RenderNodeType::Line(line) = &mut source_line.node_type {
            line.y1 += delta_y;
            line.y2 += delta_y;
        }
        source_line.bbox.y += delta_y;
        return;
    }

    push_fragment_border_line(
        tree,
        table_node,
        table_left,
        frame_y,
        table_right,
        frame_y,
        style,
    );
}

pub(super) fn translate_render_subtree_y(node: &mut RenderNode, delta_y: f64) {
    node.bbox.y += delta_y;
    // 선(`x1/y1–x2/y2`)과 경로(`commands`)는 자기 좌표를 들고 다니므로 함께 옮긴다.
    super::LayoutEngine::translate_node_payload_y(node, delta_y);
    for child in &mut node.children {
        translate_render_subtree_y(child, delta_y);
    }
}

/// A `vpos=0` line with no text is the explicit empty spacer stored between
/// a completed nested table and its following source block.
fn is_empty_vpos_spacer_line(node: &RenderNode) -> bool {
    matches!(&node.node_type, RenderNodeType::TextLine(line) if line.vpos == Some(0))
        && node.children.iter().all(|child| {
            matches!(&child.node_type, RenderNodeType::TextRun(run) if run.text.trim().is_empty())
        })
}

/// A non-empty direct text line immediately followed by a nested table is a
/// heading/table group, not independent bottom-of-page prose.  HWP5 can keep
/// the heading in the preceding RowBreak fragment while putting the table's
/// first usable row only in the next fragment.  That paints the heading twice:
/// once at the prior page bottom and once above the next cell clip
/// (issue2007 p7--p8).  Keep the group together at the actual viewport that
/// can paint the table.
const NESTED_HEADING_WITH_TABLE_MAX_GAP_PX: f64 = 32.0;
const NESTED_HEADING_WITH_TABLE_TOP_INSET_PX: f64 = 4.0;

/// A text bbox is the layout line box.  Canvas glyph ink can extend slightly
/// above it, so the first line of a clipped cell needs a small paint-safe
/// inset rather than a centreline exactly on the clip boundary.
const CLIPPED_TEXT_INK_TOP_OVERFLOW_PX: f64 = 4.0;
const CLIPPED_TEXT_INK_TOP_INSET_PX: f64 = 0.25;

fn text_line_has_non_whitespace_text(node: &RenderNode) -> bool {
    matches!(node.node_type, RenderNodeType::TextLine(_))
        && node.children.iter().any(|child| {
            matches!(&child.node_type, RenderNodeType::TextRun(run) if !run.text.trim().is_empty())
        })
}

/// A complete source line belongs to the next RowBreak fragment when only a
/// sub-glyph sliver reaches the current clipped cell.  SVG/Canvas would still
/// paint that sliver because clipping works on ink geometry, producing a
/// duplicate heading at the preceding page bottom (issue2007 p16 -> p17).
///
/// Limit this to the same six-pixel residue window used for a future table
/// border: it never hides a usable line, and the successor fragment remains
/// responsible for the full line.
fn suppress_bottom_clipped_text_residue(node: &mut RenderNode, clip_bottom: f64) {
    for child in &mut node.children {
        if !child.visible || !text_line_has_non_whitespace_text(child) {
            continue;
        }
        let line_top = child.bbox.y;
        let line_bottom = line_top + child.bbox.height;
        let visible_sliver = clip_bottom - line_top;
        if line_top < clip_bottom - NESTED_FRAGMENT_EDGE_EPSILON_PX
            && line_bottom > clip_bottom + NESTED_FRAGMENT_EDGE_EPSILON_PX
            && visible_sliver < NESTED_FRAGMENT_RESIDUAL_BORDER_PX
        {
            child.visible = false;
        }
    }
}

/// A continued nested-cell line can retain its prior-page absolute y while a
/// one-pixel ink tail reaches this physical cell.  The outer page clip then
/// hides the full line even though the source owner is this fragment
/// (`rowbreak-problem-pages.hwpx` p8).  Rebase only that crossing line to the
/// cell top; older, wholly off-page sibling lines remain hidden.
///
/// This is deliberately independent of the cell's `clip` flag.  A nested
/// table can inherit its effective viewport from an ancestor RowBreak cell,
/// leaving the inner cell itself unclipped in the render tree.
fn rebase_nested_cell_top_residue_line(node: &mut RenderNode) {
    if !matches!(node.node_type, RenderNodeType::TableCell(_)) {
        return;
    }

    let cell_top = node.bbox.y;
    let has_wholly_off_top_predecessor = node.children.iter().any(|child| {
        child.visible
            && text_line_has_non_whitespace_text(child)
            && child.bbox.y + child.bbox.height < cell_top - NESTED_FRAGMENT_EDGE_EPSILON_PX
    });
    if !has_wholly_off_top_predecessor {
        return;
    }

    for child in &mut node.children {
        if !child.visible || !text_line_has_non_whitespace_text(child) {
            continue;
        }
        let line_top = child.bbox.y;
        let line_bottom = line_top + child.bbox.height;
        if line_top < cell_top
            && cell_top - line_top <= CLIPPED_TEXT_INK_TOP_OVERFLOW_PX * 4.0
            && line_bottom >= cell_top - NESTED_FRAGMENT_EDGE_EPSILON_PX
        {
            translate_render_subtree_y(child, cell_top + CLIPPED_TEXT_INK_TOP_INSET_PX - line_top);
        }
    }
}

/// Preserve source ownership at a clipped cell's title/table seam and keep a
/// first visible glyph out of the ancestor Canvas/SVG clip.
///
/// This operates only on direct source siblings.  It never grows the clip:
/// prior-page text remains hidden and a future-page tail cannot be exposed.
fn repair_clipped_cell_text_table_seam(node: &mut RenderNode, suppress_bottom_text_residue: bool) {
    let is_clipped_cell = matches!(
        &node.node_type,
        RenderNodeType::TableCell(TableCellNode { clip: true, .. })
    );
    if !is_clipped_cell {
        return;
    }

    let clip_top = node.bbox.y;
    let clip_bottom = clip_top + node.bbox.height;

    for table_index in 0..node.children.len() {
        if !node.children[table_index].visible
            || !matches!(
                node.children[table_index].node_type,
                RenderNodeType::Table(_)
            )
        {
            continue;
        }
        let table_top = node.children[table_index].bbox.y;
        let title_index = (0..table_index).rev().find(|&index| {
            node.children[index].visible && text_line_has_non_whitespace_text(&node.children[index])
        });
        let Some(title_index) = title_index else {
            continue;
        };
        // A real intervening text paragraph owns its own page boundary.  Only
        // a title followed by empty host lines and the next table is movable.
        if node.children[title_index + 1..table_index]
            .iter()
            .any(text_line_has_non_whitespace_text)
        {
            continue;
        }
        let title_top = node.children[title_index].bbox.y;
        let title_bottom = title_top + node.children[title_index].bbox.height;
        if table_top + NESTED_FRAGMENT_EDGE_EPSILON_PX < title_bottom
            || table_top - title_bottom > NESTED_HEADING_WITH_TABLE_MAX_GAP_PX
        {
            continue;
        }

        if table_top >= clip_bottom - NESTED_FRAGMENT_EDGE_EPSILON_PX
            && title_top >= clip_top - NESTED_FRAGMENT_EDGE_EPSILON_PX
            && title_bottom <= clip_bottom + NESTED_FRAGMENT_EDGE_EPSILON_PX
        {
            // The table has no paintable content in this fragment.  Its title
            // belongs to the next fragment with the table rather than to this
            // page's last line.
            for child in &mut node.children[title_index..=table_index] {
                child.visible = false;
            }
            continue;
        }

        if title_top < clip_top
            && clip_top - title_top <= NESTED_HEADING_WITH_TABLE_MAX_GAP_PX
            && table_top >= clip_top - NESTED_FRAGMENT_EDGE_EPSILON_PX
        {
            // Move the complete source group, retaining its title-to-table
            // spacing.  Moving only the text would detach it from the table;
            // expanding the cell clip would replay preceding-page content.
            let target_top = clip_top + NESTED_HEADING_WITH_TABLE_TOP_INSET_PX;
            let delta_y = target_top - title_top;
            for child in &mut node.children[title_index..=table_index] {
                translate_render_subtree_y(child, delta_y);
            }
        }
    }

    for child in &mut node.children {
        if !child.visible || !text_line_has_non_whitespace_text(child) {
            continue;
        }
        let line_top = child.bbox.y;
        if line_top < clip_top && clip_top - line_top <= CLIPPED_TEXT_INK_TOP_OVERFLOW_PX {
            translate_render_subtree_y(child, clip_top + CLIPPED_TEXT_INK_TOP_INSET_PX - line_top);
        }
    }
    if suppress_bottom_text_residue {
        suppress_bottom_clipped_text_residue(node, clip_bottom);
    }
}

/// Suppress a next-fragment table whose first border only grazes the current
/// clipped cell.  A Canvas clip can still anti-alias a fraction of that border
/// even when the table's logical top is just below the clip, leaving a stray
/// horizontal rule at the preceding page's bottom (issue2007 p8).
///
/// A separate page render owns that table with a fresh viewport; no
/// current-page text or usable table area is discarded here.
///
/// [#5863] 억제는 테두리 잔여물에서 끝나지 않는다. 잘린 셀의 clip 바닥 **아래에서
/// 시작하는** 중첩 표는 그 셀 안에서 보일 수 있는 부분이 아예 없다 — 다음 쪽 조각이다.
/// 그런데 셀 clip 이 이 표에 걸리지 않는 경로가 있어(`hwpx_sample2.hwp` 8쪽), 표가
/// **본문 clip 까지** 그려지며 글줄이 가로로 반 잘린 채 남고, 그 아래 40자는 본문 밖에
/// 찍혀 사라진다. 같은 표가 9쪽에 온전히 다시 그려지므로(한글 2024 정본도 9쪽에 둔다)
/// 이 조각은 순수한 중복이다.
///
/// 종전에는 억제 창이 테두리 안티에일리어싱 폭(6px)뿐이라 34px 아래에서 시작하는 이
/// 조각을 놓쳤다. clip 바닥 아래에서 시작하는 표는 거리와 무관하게 **현재 쪽에서 보일
/// 근거가 없으므로** 창 상한을 두지 않는다.
fn suppress_future_nested_table_border_residue(node: &mut RenderNode, clip_bottom: f64) {
    for child in &mut node.children {
        if !child.visible {
            continue;
        }
        if matches!(child.node_type, RenderNodeType::Table(_))
            && child.bbox.y >= clip_bottom - NESTED_FRAGMENT_EDGE_EPSILON_PX
        {
            child.visible = false;
            continue;
        }
        suppress_future_nested_table_border_residue(child, clip_bottom);
    }
}

/// Reconstruct one table's physical fragment frame inside an ancestor
/// `TableCell` clip.  A 1×1 RowBreak wrapper often has no border of its own:
/// the paintable frame belongs to a deeper table in its cell.  Consequently
/// this helper intentionally accepts the ancestor clip rather than requiring
/// the table itself to own it (42065 p10-p14).
fn reconstruct_nested_table_fragment_frame(
    tree: &mut PageLayoutContext,
    table_node: &mut RenderNode,
    clip_top: f64,
    clip_bottom: f64,
) {
    let table_top = table_node.bbox.y;
    let table_bottom = table_top + table_node.bbox.height;
    if table_bottom <= clip_top + NESTED_FRAGMENT_EDGE_EPSILON_PX
        || table_top >= clip_bottom - NESTED_FRAGMENT_EDGE_EPSILON_PX
    {
        return;
    }
    let starts_before_clip = table_top < clip_top - NESTED_FRAGMENT_EDGE_EPSILON_PX;
    let ends_after_clip = table_bottom > clip_bottom + NESTED_FRAGMENT_EDGE_EPSILON_PX;
    if !starts_before_clip && !ends_after_clip {
        return;
    }

    let fragment_top = table_top.max(clip_top);
    let fragment_bottom = table_bottom.min(clip_bottom);
    let fragment_height = fragment_bottom - fragment_top;
    if fragment_height <= NESTED_FRAGMENT_EDGE_EPSILON_PX {
        return;
    }
    // Preserve the source-flow seam rule from the direct wrapper repair. A
    // sub-line tail belongs to the preceding page, even when its visible
    // border is owned by a deeper descendant table; rebuilding it here would
    // turn that tail into a false top frame on p10/p13.
    if starts_before_clip && fragment_height < NESTED_FRAGMENT_RESIDUAL_BORDER_PX {
        return;
    }

    let table_left = table_node.bbox.x;
    let table_right = table_left + table_node.bbox.width;
    let mut horizontal_style = None;
    let mut left_style = None;
    let mut right_style = None;
    for child in &table_node.children {
        let RenderNodeType::Line(line) = &child.node_type else {
            continue;
        };
        let horizontal = (line.y2 - line.y1).abs() <= NESTED_FRAGMENT_EDGE_EPSILON_PX;
        let vertical = (line.x2 - line.x1).abs() <= NESTED_FRAGMENT_EDGE_EPSILON_PX;
        if horizontal
            && (line.x1.min(line.x2) - table_left).abs() <= NESTED_FRAGMENT_EDGE_EPSILON_PX
            && (line.x1.max(line.x2) - table_right).abs() <= NESTED_FRAGMENT_EDGE_EPSILON_PX
            && horizontal_style.is_none()
        {
            horizontal_style = Some(line.style.clone());
        }
        if vertical && (line.x1 - table_left).abs() <= NESTED_FRAGMENT_EDGE_EPSILON_PX {
            left_style.get_or_insert_with(|| line.style.clone());
        }
        if vertical && (line.x1 - table_right).abs() <= NESTED_FRAGMENT_EDGE_EPSILON_PX {
            right_style.get_or_insert_with(|| line.style.clone());
        }
    }

    // Keep the horizontal centreline inside the clip by half a stroke.  A
    // centreline exactly at the SVG/Canvas clip edge otherwise loses its
    // anti-aliased outer half, and at some device scales the entire rule.
    let frame_top = horizontal_style.as_ref().map_or(fragment_top, |style| {
        if starts_before_clip {
            fragment_horizontal_frame_y(clip_top, clip_bottom, style, true)
        } else {
            fragment_top
        }
    });
    let frame_bottom = horizontal_style.as_ref().map_or(fragment_bottom, |style| {
        if ends_after_clip {
            fragment_horizontal_frame_y(clip_top, clip_bottom, style, false)
        } else {
            fragment_bottom
        }
    });

    if let Some(style) = horizontal_style.as_ref() {
        if starts_before_clip {
            ensure_fragment_horizontal_frame_inside_clip(
                tree,
                table_node,
                table_left,
                table_right,
                clip_top,
                frame_top,
                style.clone(),
            );
        }
        if ends_after_clip && reconstructs_clipped_fragment_bottom(table_node) {
            ensure_fragment_horizontal_frame_inside_clip(
                tree,
                table_node,
                table_left,
                table_right,
                clip_bottom,
                frame_bottom,
                style.clone(),
            );
        }
    }
    if let Some(style) = left_style {
        if !has_fragment_border_line(table_node, table_left, frame_top, table_left, frame_bottom) {
            push_fragment_border_line(
                tree,
                table_node,
                table_left,
                frame_top,
                table_left,
                frame_bottom,
                style,
            );
        }
    }
    if let Some(style) = right_style {
        if !has_fragment_border_line(
            table_node,
            table_right,
            frame_top,
            table_right,
            frame_bottom,
        ) {
            push_fragment_border_line(
                tree,
                table_node,
                table_right,
                frame_top,
                table_right,
                frame_bottom,
                style,
            );
        }
    }
}

/// Visit only descendants: the direct child is handled by the original seam
/// repair first, while this pass reaches the real bordered table below an
/// unbordered RowBreak wrapper.
fn reconstruct_nested_table_descendant_fragment_frames(
    tree: &mut PageLayoutContext,
    node: &mut RenderNode,
    clip_top: f64,
    clip_bottom: f64,
) {
    for child in &mut node.children {
        if matches!(child.node_type, RenderNodeType::Table(_)) {
            reconstruct_nested_table_fragment_frame(tree, child, clip_top, clip_bottom);
        }
        reconstruct_nested_table_descendant_fragment_frames(tree, child, clip_top, clip_bottom);
    }
}

/// 조각 clip 바닥에서 이만큼(줄 높이 배수) 안쪽에서 시작한 줄까지만 "잘려 나간 그 줄"로 본다.
const SPLIT_FRAGMENT_RECOVER_LINE_GAP_RATIO: f64 = 1.5;

/// [#5862] 쪽 분할 조각 셀이 **자기가 배치한 직계 글줄**을 clip 밖에 남기지 않게 한다.
///
/// 조각 셀의 clip 높이는 괘선이 아니라 쪽 컷 부기(`start_cut`/`end_cut`)가 정한다.
/// 그 부기와 실제 조판 배치가 어긋나면 조각이 이미 자기 자식으로 붙인 마지막 글줄이
/// clip 아래로 내려간다. 그 줄은 **다음 쪽이 다시 그리지도 않으므로** 어느 쪽에도
/// 남지 않는다 — `samples/hwpx_sample2.hwp` 8쪽에서 clip 바닥 985.7 대 직계 글줄
/// 바닥 1,018.2 로 `[청약신청주택] … 관리번호 …` 한 줄이 통째로 사라졌다(그 구간 잉크
/// rhwp 0px / 한글 2024 정본 2,946px).
///
/// 세 겹으로 좁힌다.
/// 1. `page_fragment` 셀만 — 일반 셀의 clip 은 괘선 그 자체라 넘기면 아래 칸을 침범한다.
/// 2. **직계 `TextLine`** 만 — 중첩 표 자손은 다음 쪽 조각일 수 있다(#5863 이 억제한다).
/// 3. 이미 배치된 것만 보이게 할 뿐, 새 콘텐츠를 만들지도 옮기지도 않는다.
///
/// 같은 파일의 `extend_clipped_cell_vertical_clip_to_nearby_nested_table_borders`(테두리
/// stroke 포섭)와 같은 결의 보정이다.
pub(super) fn expand_page_fragment_clip_to_own_text_lines(
    node: &mut RenderNode,
    page_bottom: f64,
    terminal_fragment: bool,
) {
    let RenderNodeType::TableCell(meta) = &node.node_type else {
        return;
    };
    if !meta.clip || !meta.page_fragment {
        return;
    }
    let clip_bottom = node.bbox.y + node.bbox.height;

    // 조각이 자기 자식으로 붙여 놓고 clip 밖으로 흘린 **바로 다음 한 줄**만 되살린다.
    //
    // 아래 줄을 전부 포섭하면 조각이 159px 까지 늘어나 뒤 내용이 통째로 밀리고,
    // `hwpx_sample2.hwpx` 10쪽에서 글자 102개가 종이 밖으로 나갔다
    // (`overflow_cell_baseline` 원장이 3줄 증가로 잡는다). 컷 부기와 조판이 어긋나는
    // 폭은 줄 하나 남짓이므로 되살릴 대상도 줄 하나로 못박는다.
    let mut recovered: Option<&RenderNode> = None;
    for child in &node.children {
        if !child.visible || !matches!(child.node_type, RenderNodeType::TextLine(_)) {
            continue;
        }
        let candidate_edge = if terminal_fragment {
            child.bbox.y + child.bbox.height
        } else {
            child.bbox.y
        };
        if candidate_edge <= clip_bottom {
            continue;
        }
        if terminal_fragment && page_bottom > 0.0 && candidate_edge > page_bottom {
            continue;
        }
        // 윗변이 이미 쪽 하단 밖인 줄은 어느 부분도 그려지지 않는다 — 되살릴 것이 없다.
        if page_bottom > 0.0 && child.bbox.y > page_bottom {
            continue;
        }
        // clip 바닥에서 한 줄 남짓 안쪽에서 시작한 줄만 "잘려 나간 그 줄"로 본다.
        if child.bbox.y - clip_bottom > child.bbox.height * SPLIT_FRAGMENT_RECOVER_LINE_GAP_RATIO {
            continue;
        }
        if recovered.is_none_or(|best| child.bbox.y < best.bbox.y) {
            recovered = Some(child);
        }
    }

    let Some(line) = recovered else {
        return;
    };
    let mut owned_bottom = line.bbox.y + line.bbox.height;
    if page_bottom > 0.0 {
        owned_bottom = owned_bottom.min(page_bottom);
    }
    if owned_bottom > clip_bottom + NESTED_FRAGMENT_EDGE_EPSILON_PX {
        node.bbox.height = owned_bottom - node.bbox.y;
    }
}

/// Repair the frame and source-flow seam of a true nested-table continuation.
///
/// A direct nested table keeps its document-global coordinates even when its
/// owning 1×1 RowBreak cell is a clipped page fragment. SVG/Canvas therefore
/// naturally retains old table geometry, but loses the new fragment's frame:
/// the source top or bottom can lie beyond the physical clip rectangle. A
/// few-pixel terminal remnant is the inverse case and must be suppressed.
///
/// The source also retains the completed table's following empty `vpos=0`
/// spacer.  If only a sub-line table tail reaches the new viewport, that
/// consumed spacer otherwise starts a second time in the new cell and moves
/// the next real source block down by one line advance (42065 p10/p13).
/// Normalize that exact two-line seam after layout; it changes neither the
/// pagination cut nor a non-empty text line's ownership.
///
/// This runs after native table edges are emitted. It never changes a table
/// with current-page content, and the small source-spacer translation is
/// limited to the direct siblings following a suppressed residual tail.
fn repair_clipped_nested_table_fragment_frame(
    tree: &mut PageLayoutContext,
    node: &mut RenderNode,
    suppress_bottom_text_residue: bool,
    repair_unclipped_hwpx_top_residue: bool,
) {
    if repair_unclipped_hwpx_top_residue {
        rebase_nested_cell_top_residue_line(node);
    }
    let is_clipped_cell = matches!(
        &node.node_type,
        RenderNodeType::TableCell(TableCellNode { clip: true, .. })
    );
    if !is_clipped_cell {
        return;
    }

    let clip_top = node.bbox.y;
    let clip_bottom = node.bbox.y + node.bbox.height;
    repair_clipped_cell_text_table_seam(node, suppress_bottom_text_residue);
    suppress_future_nested_table_border_residue(node, clip_bottom);
    expand_page_fragment_clip_to_own_text_lines(node, tree.page_size().1, false);
    for table_index in 0..node.children.len() {
        if !node.children[table_index].visible
            || !matches!(
                node.children[table_index].node_type,
                RenderNodeType::Table(_)
            )
        {
            continue;
        }

        let table_node = &mut node.children[table_index];

        let table_top = table_node.bbox.y;
        let table_bottom = table_top + table_node.bbox.height;
        if table_bottom <= clip_top + NESTED_FRAGMENT_EDGE_EPSILON_PX
            || table_top >= clip_bottom - NESTED_FRAGMENT_EDGE_EPSILON_PX
        {
            continue;
        }
        let starts_before_clip = table_top < clip_top - NESTED_FRAGMENT_EDGE_EPSILON_PX;
        let ends_after_clip = table_bottom > clip_bottom + NESTED_FRAGMENT_EDGE_EPSILON_PX;
        if !starts_before_clip && !ends_after_clip {
            continue;
        }
        let fragment_top = table_top.max(clip_top);
        let fragment_bottom = table_bottom.min(clip_bottom);
        let fragment_height = fragment_bottom - fragment_top;
        if fragment_height <= NESTED_FRAGMENT_EDGE_EPSILON_PX {
            continue;
        }

        if starts_before_clip && fragment_height < NESTED_FRAGMENT_RESIDUAL_BORDER_PX {
            // Only a sub-line tail reaches this page. Hiding its source edge
            // prevents the previous table's bottom border from appearing as a
            // false top border without affecting any current-page content.
            table_node.visible = false;

            // The tail's following empty `vpos=0` source line was consumed on
            // the preceding fragment.  The renderer still lays it out at the
            // new cell's top, so its line box and following advance are
            // incorrectly paid twice. Drop that empty spacer and shift its
            // following source siblings by precisely those two stored
            // advances. This is
            // deliberately tighter than a global continuation offset: p9 has
            // a real spacer at its new block and must retain it, while p10/p13
            // have an actual table tail in this viewport.
            let following_lines: Vec<(f64, f64)> = node
                .children
                .iter()
                .skip(table_index + 1)
                .filter(|child| child.visible && child.bbox.y >= clip_top)
                .filter(|child| matches!(child.node_type, RenderNodeType::TextLine(_)))
                .map(|child| (child.bbox.y, child.bbox.height))
                .collect();
            if let (Some((spacer_y, _)), Some((next_line_y, _))) =
                (following_lines.first(), following_lines.get(1))
            {
                let spacer_index = node
                    .children
                    .iter()
                    .enumerate()
                    .skip(table_index + 1)
                    .find(|(_, child)| {
                        child.visible
                            && (child.bbox.y - *spacer_y).abs() <= NESTED_FRAGMENT_EDGE_EPSILON_PX
                    })
                    .map(|(index, _)| index);
                let line_advance = next_line_y - spacer_y;
                if spacer_index
                    .is_some_and(|index| is_empty_vpos_spacer_line(&node.children[index]))
                    && spacer_y - clip_top <= 24.0
                    && line_advance > NESTED_FRAGMENT_EDGE_EPSILON_PX
                    && line_advance <= 16.0
                {
                    let source_seam_height = line_advance * 2.0;
                    let spacer_index = spacer_index.expect("checked empty spacer index");
                    node.children[spacer_index].visible = false;
                    for child in node.children.iter_mut().skip(spacer_index + 1) {
                        translate_render_subtree_y(child, -source_seam_height);
                    }
                }
            }
            continue;
        }

        let table_left = table_node.bbox.x;
        let table_right = table_left + table_node.bbox.width;
        let mut horizontal_style = None;
        let mut left_style = None;
        let mut right_style = None;
        for child in &table_node.children {
            let RenderNodeType::Line(line) = &child.node_type else {
                continue;
            };
            let horizontal = (line.y2 - line.y1).abs() <= NESTED_FRAGMENT_EDGE_EPSILON_PX;
            let vertical = (line.x2 - line.x1).abs() <= NESTED_FRAGMENT_EDGE_EPSILON_PX;
            if horizontal
                && (line.x1.min(line.x2) - table_left).abs() <= NESTED_FRAGMENT_EDGE_EPSILON_PX
                && (line.x1.max(line.x2) - table_right).abs() <= NESTED_FRAGMENT_EDGE_EPSILON_PX
                && horizontal_style.is_none()
            {
                horizontal_style = Some(line.style.clone());
            }
            if vertical && (line.x1 - table_left).abs() <= NESTED_FRAGMENT_EDGE_EPSILON_PX {
                left_style.get_or_insert_with(|| line.style.clone());
            }
            if vertical && (line.x1 - table_right).abs() <= NESTED_FRAGMENT_EDGE_EPSILON_PX {
                right_style.get_or_insert_with(|| line.style.clone());
            }
        }

        // Place reconstructed horizontal centerlines half a stroke inside the
        // clip. SVG clipPath and Canvas clip both otherwise remove half (and
        // at some device scales all) of a line placed exactly on the boundary.
        // The sub-pixel inset retains the physical edge while keeping paint
        // independent of browser anti-aliasing rules.
        let frame_top = horizontal_style.as_ref().map_or(fragment_top, |style| {
            if starts_before_clip {
                fragment_horizontal_frame_y(clip_top, clip_bottom, style, true)
            } else {
                fragment_top
            }
        });
        let frame_bottom = horizontal_style.as_ref().map_or(fragment_bottom, |style| {
            if ends_after_clip {
                fragment_horizontal_frame_y(clip_top, clip_bottom, style, false)
            } else {
                fragment_bottom
            }
        });

        // The original vertical sides already intersect the cell clip in most
        // renderers. Emit them again at fragment boundaries nevertheless: an
        // SVG/Canvas clip exactly on the edge otherwise yields an open frame.
        if let Some(style) = horizontal_style.as_ref() {
            if starts_before_clip {
                ensure_fragment_horizontal_frame_inside_clip(
                    tree,
                    table_node,
                    table_left,
                    table_right,
                    clip_top,
                    frame_top,
                    style.clone(),
                );
            }
            if ends_after_clip && reconstructs_clipped_fragment_bottom(table_node) {
                ensure_fragment_horizontal_frame_inside_clip(
                    tree,
                    table_node,
                    table_left,
                    table_right,
                    clip_bottom,
                    frame_bottom,
                    style.clone(),
                );
            }
        }
        if let Some(style) = left_style {
            if !has_fragment_border_line(
                table_node,
                table_left,
                frame_top,
                table_left,
                frame_bottom,
            ) {
                push_fragment_border_line(
                    tree,
                    table_node,
                    table_left,
                    frame_top,
                    table_left,
                    frame_bottom,
                    style,
                );
            }
        }
        if let Some(style) = right_style {
            if !has_fragment_border_line(
                table_node,
                table_right,
                frame_top,
                table_right,
                frame_bottom,
            ) {
                push_fragment_border_line(
                    tree,
                    table_node,
                    table_right,
                    frame_top,
                    table_right,
                    frame_bottom,
                    style,
                );
            }
        }
    }

    // The immediate 1×1 RowBreak table can be an unbordered structural
    // wrapper.  Its descendant table owns the visible rule, so apply the same
    // physical fragment-frame contract below that wrapper as well.
    reconstruct_nested_table_descendant_fragment_frames(tree, node, clip_top, clip_bottom);
}

/// Run the narrow horizontal clip correction only after every nested table in
/// the current subtree has emitted its border edges. Calling the single-cell
/// helper during the parent cell loop is too early for normal edge rendering:
/// p2-p3's 4×2/9×2 tables append their `Line`s after that loop and therefore
/// retained the undersized wrapper clip. The traversal stays post-order and
/// only delegates to the direct-child-table helper above, so it cannot widen a
/// continuation's vertical viewport or reveal a future-page text tail.
pub(super) fn extend_completed_nested_table_border_clips(
    tree: &mut PageLayoutContext,
    node: &mut RenderNode,
    suppress_bottom_text_residue: bool,
    repair_unclipped_hwpx_top_residue: bool,
    // [#6861] 저장 사다리가 과폭 중첩 표의 자리를 잡아 준 소유 경로들과, 그때 열어 줄
    // 오른쪽 상한(용지 우단).
    ladder_reserved_tables: &std::collections::HashSet<(u32, usize, usize)>,
    ladder_reserved_clip_right_limit: f64,
) {
    // 셀 번호는 각 표 안에서 다시 시작한다. 하위 표는 자신의 layout에서
    // 계산한 예약만 사용하며, 상위 표의 같은 번호를 물려받지 않는다.
    let no_inherited_reservations = std::collections::HashSet::new();
    for child in &mut node.children {
        extend_completed_nested_table_border_clips(
            tree,
            child,
            suppress_bottom_text_residue,
            repair_unclipped_hwpx_top_residue,
            if matches!(child.node_type, RenderNodeType::Table(_)) {
                &no_inherited_reservations
            } else {
                ladder_reserved_tables
            },
            ladder_reserved_clip_right_limit,
        );
    }
    extend_table_horizontal_bbox_to_direct_cell_paint(node);
    extend_clipped_cell_horizontal_clip_to_nested_table_borders(
        node,
        ladder_reserved_tables,
        ladder_reserved_clip_right_limit,
    );
    extend_clipped_cell_vertical_clip_to_nearby_nested_table_borders(node);
    repair_clipped_nested_table_fragment_frame(
        tree,
        node,
        suppress_bottom_text_residue,
        repair_unclipped_hwpx_top_residue,
    );
}

/// 표 캡션은 중첩 깊이와 무관하게 그린다.
///
/// [#5875] 종전에는 `depth == 0` 만 그리고, #1585 가 `depth == 1` 을 "캡션 안에 위/아래
/// 그림이 있을 때"로만 열어 두었다. 그래서 셀 안 중첩 표의 **글자 캡션**은 통째로 버려졌다
/// (2181727 7·8쪽 `<표 1>·<표 2>·<표 3>·<표 5>·<표 7>` 제목 5개가 렌더·텍스트추출 양쪽에서 소실).
///
/// 높이 측정기(`height_measurer::measure_table_impl`)는 처음부터 깊이와 무관하게 캡션
/// 높이·간격을 표 총 높이에 넣는다. 즉 어긋난 쪽은 렌더 게이트 하나였고, 그 결과 캡션이
/// 차지했어야 할 띠가 표 아래 빈칸으로 남았다(표3 하단→`라.` 첫 줄 한글 12.2px ↔ rhwp 60.6px).
/// 측정 쪽 계약에 맞춰 깊이 게이트를 없앤다.
fn should_render_table_caption(table: &crate::model::table::Table) -> bool {
    table.caption.is_some()
}

fn caption_flow_extra(caption: &Option<Caption>, caption_height: f64, caption_spacing: f64) -> f64 {
    let is_lr_caption = caption.as_ref().is_some_and(|cap| {
        matches!(
            cap.direction,
            CaptionDirection::Left | CaptionDirection::Right
        )
    });
    if is_lr_caption || caption_height <= 0.0 {
        0.0
    } else {
        caption_height + caption_spacing
    }
}

fn top_caption_flow_extra(
    caption: &Option<Caption>,
    caption_height: f64,
    caption_spacing: f64,
) -> f64 {
    if caption
        .as_ref()
        .is_some_and(|cap| matches!(cap.direction, CaptionDirection::Top))
    {
        caption_flow_extra(caption, caption_height, caption_spacing)
    } else {
        0.0
    }
}

fn render_cell_box_borders(
    tree: &mut PageLayoutContext,
    bs: &ResolvedBorderStyle,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
) -> Vec<RenderNode> {
    let mut nodes = Vec::new();
    nodes.extend(create_border_line_nodes(
        tree,
        &bs.borders[2],
        x,
        y,
        x + w,
        y,
    ));
    nodes.extend(create_border_line_nodes(
        tree,
        &bs.borders[3],
        x,
        y + h,
        x + w,
        y + h,
    ));
    nodes.extend(create_border_line_nodes(
        tree,
        &bs.borders[0],
        x,
        y,
        x,
        y + h,
    ));
    nodes.extend(create_border_line_nodes(
        tree,
        &bs.borders[1],
        x + w,
        y,
        x + w,
        y + h,
    ));
    nodes
}

/// 셀 간격이 있으면 표 외곽과 칸 외곽은 서로 다른 네 변이다.
/// 칸·cellzone의 선을 표 스타일로 대체하지 않고 표 자신의 프레임을 추가한다.
pub(super) fn render_spaced_table_outer_frame(
    tree: &mut PageLayoutContext,
    table: &crate::model::table::Table,
    styles: &ResolvedStyleSet,
    frame: BoundingBox,
    open_top: bool,
) -> Vec<RenderNode> {
    if table.cell_spacing == 0 {
        return Vec::new();
    }
    let Some(style) = table
        .border_fill_id
        .checked_sub(1)
        .and_then(|index| styles.border_styles.get(usize::from(index)))
    else {
        return Vec::new();
    };
    let mut border = style.clone();
    if open_top {
        border.borders[2].line_type = crate::model::style::BorderLineType::None;
    }
    render_cell_box_borders(tree, &border, frame.x, frame.y, frame.width, frame.height)
}

pub(crate) fn border_style_has_diagonal(bs: &ResolvedBorderStyle) -> bool {
    let slash_bits = (bs.diagonal_attr >> 2) & 0x07;
    let backslash_bits = (bs.diagonal_attr >> 5) & 0x07;
    (slash_bits != 0 || backslash_bits != 0 || bs.center_line != CenterLine::None)
        && bs.diagonal.diagonal_type != 0
}

fn border_style_has_center_line_only(bs: &ResolvedBorderStyle) -> bool {
    let slash_bits = (bs.diagonal_attr >> 2) & 0x07;
    let backslash_bits = (bs.diagonal_attr >> 5) & 0x07;
    bs.diagonal.diagonal_type != 0
        && bs.center_line != CenterLine::None
        && slash_bits == 0
        && backslash_bits == 0
}

/// cellzone 대각선은 영역 전체에 한 번 그리고, 원본 중복 BF가 붙는 시작 셀만 숨긴다.
fn mark_cellzone_diagonal_origin_coverage(
    covered: &mut [Vec<bool>],
    start_row: usize,
    start_col: usize,
) {
    if let Some(row) = covered.get_mut(start_row) {
        if let Some(cell) = row.get_mut(start_col) {
            *cell = true;
        }
    }
}

fn cell_span_has_cellzone_diagonal(
    covered: &[Vec<bool>],
    row: usize,
    col: usize,
    row_span: usize,
    col_span: usize,
    row_count: usize,
    col_count: usize,
) -> bool {
    let end_row = (row + row_span).min(row_count);
    let end_col = (col + col_span).min(col_count);
    (row..end_row).any(|rr| {
        (col..end_col).any(|cc| {
            covered
                .get(rr)
                .and_then(|cells| cells.get(cc))
                .copied()
                .unwrap_or(false)
        })
    })
}

fn border_style_has_center_line(bs: &ResolvedBorderStyle) -> bool {
    bs.center_line != CenterLine::None && bs.diagonal.diagonal_type != 0
}

fn table_grid_cell_has_own_diagonal(
    table: &crate::model::table::Table,
    styles: &ResolvedStyleSet,
    row: usize,
    col: usize,
    zone_border_fill_id: u16,
) -> bool {
    table.cells.iter().any(|cell| {
        let start_row = cell.row as usize;
        let end_row = start_row + cell.row_span as usize;
        let start_col = cell.col as usize;
        let end_col = start_col + cell.col_span as usize;
        if row < start_row
            || row >= end_row
            || col < start_col
            || col >= end_col
            || cell.border_fill_id == 0
            || cell.border_fill_id == zone_border_fill_id
        {
            return false;
        }
        styles
            .border_styles
            .get((cell.border_fill_id as usize).saturating_sub(1))
            .is_some_and(border_style_has_diagonal)
    })
}

fn cellzone_diagonal_fully_overridden_by_cells(
    table: &crate::model::table::Table,
    styles: &ResolvedStyleSet,
    start_row: usize,
    end_row: usize,
    start_col: usize,
    end_col: usize,
    zone_border_fill_id: u16,
) -> bool {
    start_row < end_row
        && start_col < end_col
        && (start_row..end_row).all(|row| {
            (start_col..end_col).all(|col| {
                table_grid_cell_has_own_diagonal(table, styles, row, col, zone_border_fill_id)
            })
        })
}

/// [Task #993] 분할 표 행 컷 — 행에 속한 셀(col 오름차순)별 "소비한 콘텐츠 유닛 수".
/// 빈 Vec = 처음부터(아무것도 소비 안 함).
pub(crate) type RowCut = Vec<usize>;

/// [Task #993] `advance_row_cut` 결과.
#[derive(Debug, Clone)]
pub(crate) struct RowCutResult {
    /// 셀별 소비 유닛 수 (전진 후).
    pub end_cut: RowCut,
    /// 어느 셀이든 vpos 리셋(hard break)에서 멈췄는가.
    pub hit_hard_break: bool,
    /// 모든 셀이 모든 유닛을 소비했는가.
    pub fully_consumed: bool,
    /// 이 프래그먼트의 콘텐츠 높이 (셀별 표시 높이의 최댓값, 패딩 제외).
    pub consumed_height: f64,
    /// 행 오프셋 컷의 실제 점유 높이. 부분 컷의 기존 최소 높이와 구분한다.
    pub physical_height: Option<f64>,
}

impl RowCutResult {
    pub(crate) fn occupied_height(&self) -> f64 {
        self.physical_height.unwrap_or(self.consumed_height)
    }
}

/// 재귀 1×1 block 앞의 source 문단 묶음 역할.
///
/// 부모 `RowCut`으로 투영한 뒤에는 자식 문단 인덱스가 사라지므로, 빈 구분 문단과
/// 바로 뒤 한 줄 제목을 높이나 텍스트 휴리스틱 없이 함께 넘기기 위해 보존한다.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
enum RecursiveBlockPreludeRole {
    #[default]
    None,
    EmptySeparator,
    ExplicitPageBreakSeparator,
    OneLineHeadingBeforeSingleCellTable,
}

/// 저장 그림 컷의 같은 내용 프레임을 정렬과 실제 개체 배치에 공유한다.
pub(super) struct StoredPictureCutFrame {
    source: crate::renderer::float_placement::StoredPictureCellFlow,
    shift_hu: f64,
    pub(super) content_height: f64,
}

impl StoredPictureCutFrame {
    pub(super) fn picture_y(&self, paragraph: usize, control: usize, dpi: f64) -> f64 {
        (f64::from(self.source.picture_start_hu(paragraph, control)) + self.shift_hu) * dpi / 7200.0
    }

    pub(super) fn line_y(&self, paragraph: usize, stored: i32, dpi: f64) -> f64 {
        (f64::from(self.source.line_start_hu(paragraph, stored)) + self.shift_hu) * dpi / 7200.0
    }
}

/// [Task #993] 한 셀의 콘텐츠 유닛 — 합성 줄 1개 또는 중첩 표 atom 1개.
#[derive(Clone)]
pub(super) struct CellUnit {
    /// 유닛 높이 (px). [#5880] table_partial 의 조각 원점 보정이 소비분 합산에 읽는다.
    pub(super) height: f64,
    /// 실제 합성 글줄 뒤 다음 줄로 가는 간격. 컷 끝의 잉크 점유와 구분한다.
    following_line_advance: f64,
    /// 현재 줄은 원본 저장 슬롯 대신 재조판 프레임이 발행한 줄인가.
    reflowed_line_slot: bool,
    /// 마지막 자식 내용과 함께 예약하는 부모 호스트 종료 줄. 자식 viewport에는 포함하지 않는다.
    nested_host_closing_line_height: f64,
    /// 이 유닛 앞에 vpos 리셋(셀 내부 페이지 분할)이 있는가.
    hard_break_before: bool,
    /// 같은 문단의 줄 사이에서 페이지 하단까지 진행한 저장 vpos가
    /// 상단으로 되돌아가며 프레임이 바뀌는 경계인가.
    /// 이 경계를 흡수하면 렌더러의 줄 좌표가 역행하므로 부모 컷에서도
    /// 반드시 보존한다. 문단 사이 reset의 orphan/sliver 완화 계약과 구분한다.
    stored_frame_break_before: bool,
    /// [#6923] `#1488` 의 가시-텍스트 게이트를 적용하기 **전**의 vpos 되감김 사실.
    ///
    /// 빈 문단의 되감김은 페이지를 강제 분할하지 않는다(그 게이트는 그대로다). 다만
    /// 한/글이 적어 둔 **쪽 프레임**이 빈 문단에 실리는 저장본이 있어(148738070:
    /// p70 끝 68190HU → p71 vpos=0), 컷이 그 경계를 알아볼 수단이 필요하다.
    /// 판정은 `reset_before` 와 같은 기하(겹치는 줄 상자 가드 포함)이고, 소비는
    /// 쪽 규모 판별자와 함께 하는 곳으로 한정한다.
    page_frame_reset_before: bool,
    vpos_gap_before: bool,
    /// 이 유닛이 속한 문단 인덱스 (셀 내). [#4149] 커서 프로브 계획이 창 문단
    /// 범위를 계산할 때 형제 모듈(table_partial)에서 읽는다.
    pub(super) para_idx: usize,
    /// 이 유닛이 visible 일 때 기여하는 문단 내 줄 범위 `[vis_start, vis_end)`.
    /// 텍스트 줄 유닛 = `(li, li+1)`, 중첩/빈 atom = `(0, line_count.max(1))`.
    vis_start: usize,
    vis_end: usize,
    /// [Task #1073] 이 유닛이 중첩 표의 한 행을 표현하면 그 행 인덱스. 텍스트/일반 유닛은 None.
    /// 분할 행에서 컷 → `NestedTableSplit`(중첩행 범위) 매핑에 사용.
    nested_row: Option<usize>,
    /// 같은 행 생산자가 계상한 호스트 공간. 자식 내용 컷의 물리 높이와 분리한다.
    nested_row_flow_edges: Option<reflowed_nested_row::NestedRowFlowEdges>,
    /// [#4069] `CELL` 분할 중첩 표의 한 행을 셀별 cursor로 더 잘게 나눈 조각.
    /// 바깥 CellUnit 컷이 이 조각을 선택하면 렌더러도 같은 자식 컷을 사용한다.
    nested_table_fragment: Option<NestedTableUnitCut>,
    mixed_nested_fragment: bool,
    mixed_nested_trailing: bool,
    mixed_nested_content_height: f64,
    /// [#4069] 이 mixed fragment가 자식 1×1 표의 canonical CellUnit을 그대로
    /// 투영한 것인지 표시한다. true이면 렌더도 같은 자식 컷 범위를 재귀 사용한다.
    mixed_nested_recursive: bool,
    /// 이 fragment의 첫 실제 콘텐츠가 직전 중첩 표 다음 문단에서 시작하는가.
    /// 새 block은 이전 viewport의 예약 줄이 아니므로 continuation origin에서
    /// 건너뛰지 않는다(42065 p9).
    mixed_nested_starts_after_table: bool,
    /// `mixed_nested_fragment`를 만든 immediate child cell의 source paragraph.
    /// 상위 host의 `para_idx`와 분리해 중첩 표 control의 정확한 원본 경계를 보존한다.
    mixed_nested_source_para_idx: Option<usize>,
    /// 자식 source 문단의 재귀 block prelude 역할. 재귀 투영 단계에서도 보존한다.
    recursive_block_prelude_role: RecursiveBlockPreludeRole,
    top_and_bottom_flow: bool,
    empty_spacer: bool,
    /// 컷 생산자가 인증한 원본 프레임 직전의 빈 줄. 줄 상자와 끝 간격을 따로 소비한다.
    owns_stored_closing_line: bool,
    /// Square/Tight/Through non-inline flow fragment가 걸친 원 문단 control index 범위
    /// (inclusive). 높이·unit 경계는 바꾸지 않고 partial renderer의 page owner 판단에만 쓴다.
    non_inline_control_range: Option<(usize, usize)>,
    /// 중첩 표 host 문단의 마지막 행 유닛이 host 줄의 줄간격을 계상했는가.
    ///
    /// 저장 사다리가 다음 문단까지 `lh + ls` 를 전진했다고 증언할 때만 계상한다(#6126·
    /// #7140). 되감김은 증언이 아니다. [#7114] 저장 되쓰기가 옮겨 없앤 되감김 자리를
    /// 채울 때 이 판정을 그대로 보존해야 재열기가 편집 직후와 같은 유닛 높이를 쓴다.
    host_trailing_spacing_charged: bool,
    /// [#8715] 글 문단이 품은 중첩 표의 첫 행 조각이 앞에 소유한 호스트 글줄 끝→표 위끝
    /// 오프셋 공간. 호스트 글줄이 앞 조각에 남고 표가 새 조각을 시작하면 한/글은 넘어온
    /// 표를 조각 위끝에 붙인다(오프셋을 버린다). 그때 컷 높이와 조각 높이에서 뺀다.
    carried_float_lead: f64,
}

impl CellUnit {
    /// 원본 개체 프레임의 남은 빈 띠는 앞 글줄의 문단을 참조하되 그 잉크를 소유하지 않는다.
    pub(super) fn is_stored_blank_frame_tail(&self) -> bool {
        self.empty_spacer
            && self.stored_frame_break_before
            && self.vis_start == self.vis_end
            && self.nested_row.is_none()
            && !self.mixed_nested_fragment
            && self.non_inline_control_range.is_none()
    }

    /// 자식 행 내부의 글줄 컷과 새 자식 행의 시작 경계를 구분한다.
    pub(super) fn starts_nested_row(&self) -> bool {
        self.nested_row.is_some()
            && self
                .nested_table_fragment
                .as_ref()
                .is_none_or(|child| child.start_cut.iter().all(|&unit| unit == 0))
    }

    /// 가시 줄을 닫고 바로 다음 문단의 첫 줄로 넘어가는 실제 유닛 경계.
    pub(super) fn closes_before_next_paragraph(&self, following: &Self) -> bool {
        self.vis_start < self.vis_end
            && following.para_idx == self.para_idx + 1
            && following.vis_start == 0
    }

    pub(super) fn continues_same_paragraph(&self, following: &Self) -> bool {
        self.vis_start < self.vis_end
            && self.para_idx == following.para_idx
            && self.vis_end == following.vis_start
    }

    /// 문단의 표 존재와 현재 유닛의 표 소유를 구분한다.
    pub(super) fn owns_table_in_paragraph(&self, para: &Paragraph) -> bool {
        if self.nested_row.is_some() || self.mixed_nested_fragment {
            return true;
        }
        para.controls.iter().enumerate().any(|(index, control)| {
            let Control::Table(table) = control else {
                return false;
            };
            !table.common.treat_as_char
                || super::table_partial::stored_control_owned_by_line_window(
                    para,
                    index,
                    self.vis_start,
                    self.vis_end,
                )
                .is_none_or(|owned| owned)
        })
    }
}

/// mixed nested unit의 source-owner 판정에 필요한 최소 의미 정보.
///
/// `CellUnit` 전체를 helper에 노출하지 않아도 viewport reservation 규칙을 독립적으로
/// 회귀 고정할 수 있게 한다.
#[derive(Debug, Clone, Copy)]
struct MixedNestedOwnerMarker {
    para_idx: usize,
    fragment: bool,
    trailing: bool,
    content_height: f64,
    height: f64,
}

impl From<&CellUnit> for MixedNestedOwnerMarker {
    fn from(unit: &CellUnit) -> Self {
        Self {
            para_idx: unit.para_idx,
            fragment: unit.mixed_nested_fragment,
            trailing: unit.mixed_nested_trailing,
            content_height: unit.mixed_nested_content_height,
            height: unit.height,
        }
    }
}

/// 현재 cut 바로 뒤의 빈 trailing reservation이 mixed stream의 최종 source owner
/// 다음에 놓였을 때만 그 높이를 반환한다.
///
/// 뒤에 실제 source unit이 하나라도 남아 있으면 scalar child renderer는 명시적인
/// end-cut이 없으므로 viewport 확장이 미래 콘텐츠를 현재 쪽에 노출할 수 있다.
fn trailing_reservation_after_final_source_owner(
    para_idx: usize,
    successor: Option<MixedNestedOwnerMarker>,
    later_units: impl IntoIterator<Item = MixedNestedOwnerMarker>,
) -> f64 {
    let Some(successor) = successor.filter(|unit| {
        unit.para_idx == para_idx && unit.fragment && unit.trailing && unit.content_height <= 0.5
    }) else {
        return 0.0;
    };

    let has_later_source_owner = later_units.into_iter().any(|unit| {
        unit.para_idx == para_idx && unit.fragment && (!unit.trailing || unit.content_height > 0.5)
    });
    if has_later_source_owner {
        0.0
    } else {
        successor.height
    }
}

/// [#8715] 글 문단이 품은 `CELL` 분할 중첩 표의 행·칸별 컷 조각.
struct NestedRowFragment {
    row: usize,
    cut: NestedTableUnitCut,
    height: f64,
    hard_break_before: bool,
    stored_frame_break_before: bool,
}

/// [#4069] 중첩 표의 셀 흐름을 바깥 셀 컷 원장으로 투영한 한 조각.
///
/// 기존 `(height, trailing, content_height)` 튜플은 내부 셀의 강제 쪽 경계를
/// 잃어버렸다. 특히 42065의 1×1 중첩 셀은 저장된 vpos가 쪽마다 0으로
/// 리셋되므로, 그 경계까지 함께 투영해야 첫 조각과 continuation이 같은 원장을 쓴다.
#[derive(Debug, Clone, Copy)]
pub(super) struct NestedFlowFragment {
    height: f64,
    hard_break_before: bool,
    stored_frame_break_before: bool,
    trailing: bool,
    content_height: f64,
    recursive: bool,
    starts_after_table: bool,
    /// Immediate child cell의 source paragraph. 1×1 host를 outer cell unit으로
    /// 평탄화할 때 table-control 경계(p20 등)를 잃지 않기 위한 provenance다.
    /// `None`은 기존 synthetic/row aggregate fragment이며 layout 값은 바꾸지 않는다.
    source_para_idx: Option<usize>,
    recursive_block_prelude_role: RecursiveBlockPreludeRole,
}

/// 저장된 중첩 단일 행의 첫 물리 상자와 이어받은 내용의 동일 컷.
/// 빈 정렬 밴드는 내용 유닛이 아니므로 컷을 하나 더 만들지 않는다.
struct SavedNestedRowFrames {
    reset_cut: usize,
    opening_height: f64,
    closing_height: f64,
}

/// Native HWP5 terminal RowBreak child 뒤의 비가시 host Enter가 보존한
/// trailing line spacing.
///
/// 이 값은 child/outer-table bbox가 아니라 terminal fragment 뒤의 flow advance다.
/// 따라서 일반 `CellUnit` 높이에 섞지 않고 typeset/layout이 마지막 fragment를
/// 실제로 방출한 뒤 한 번만 소비한다. 구조 gate는
/// `native_terminal_rowbreak_child_source_cursor_eligible`와 의도적으로 같다.
pub(crate) fn native_terminal_child_host_line_spacing(
    hwp5_stored_pagination_layout: bool,
    current_frame_reflowed: bool,
    table: &crate::model::table::Table,
    dpi: f64,
) -> f64 {
    if !hwp5_stored_pagination_layout
        || current_frame_reflowed
        || table.common.treat_as_char
        || !matches!(table.common.text_wrap, TextWrap::TopAndBottom)
        || !matches!(table.common.vert_rel_to, VertRelTo::Para)
        || !matches!(table.layout_page_break(), TablePageBreak::RowBreak)
        || table.row_count <= 1
    {
        return 0.0;
    }

    table
        .cells
        .iter()
        .filter(|cell| cell.row_span == 1 && cell.row as usize + 1 == table.row_count as usize)
        .filter_map(|cell| {
            let host = cell.paragraphs.first()?;
            let mut children = host.controls.iter().filter_map(|control| match control {
                Control::Table(child) => Some(child.as_ref()),
                _ => None,
            });
            let child = children.next()?;
            if !host.text.trim().is_empty()
                || children.next().is_some()
                || child.row_count != 1
                || child.col_count != 1
                || child.common.treat_as_char
                || child.cells.len() != 1
                || !cell.paragraphs.iter().skip(1).all(|paragraph| {
                    paragraph.text.trim().is_empty()
                        && paragraph.controls.is_empty()
                        && paragraph.line_segs.len() <= 1
                })
            {
                return None;
            }
            cell.paragraphs
                .iter()
                .skip(1)
                .rev()
                .find_map(|paragraph| paragraph.line_segs.last())
                .filter(|segment| segment.line_spacing > 0)
                .map(|segment| hwpunit_to_px(segment.line_spacing, dpi))
        })
        .fold(0.0, f64::max)
}

/// [#7114] 셀 유닛이 저장 `LINE_SEG` 사다리에서 여는 줄.
///
/// pagination 이 기록한 컷(`PageItem::PartialTable::start_cut`)은 유닛 서수인데 저장
/// 프레임은 줄 좌표다. 유닛과 줄은 1:1 이 아니라 세 갈래로 갈린다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CellUnitLineAnchor {
    /// 이 유닛이 `(셀 문단 인덱스, 문단 내 줄 인덱스)` 를 **새로 연다**. 조각이 여기서
    /// 시작하면 그 줄이 조각의 첫 줄이다.
    Opens(usize, usize),
    /// 줄을 차지하지 않는다(`vis_start == vis_end`) — 자리차지 개체 유닛이다. 조각이
    /// 여기서 시작하면 첫 **줄**은 뒤의 첫 `Opens` 다. 이 유닛의 `para_idx` 는 앵커
    /// 문단을 가리켜 흐름 순서와도 어긋나므로(실측: 유닛 533 이 문단 315·316 사이에서
    /// `para=310, h=216.3px`) 그 값을 줄 자리로 쓰면 안 된다.
    NoLineOfItsOwn,
    /// **이미 열린 줄 안**이다 — host 문단의 한 줄을 여러 유닛이 나눠 가질 때의 뒤 유닛이며,
    /// 중첩 표 행이 여기 해당한다(실측: 문단 81 의 중첩 표 3행이 전부 `(81, 0)`).
    ///
    /// 조각이 여기서 시작하면 그 경계는 **host 사다리로 표현할 수 없다**. 뒤의 host 줄을
    /// 대신 적으면 "경계가 그 구조 뒤에 있다"는 거짓을 쓰는 것이고, 읽는 쪽의 꼬리 흡수가
    /// 그 말을 믿어 중첩 행을 앞 쪽으로 끌어올린다(실측 74.9px, 허용치 48px 안).
    InsideAnOpenLine,
}

#[derive(Debug, Clone)]
struct NestedTableUnitCut {
    start_cut: RowCut,
    end_cut: RowCut,
    terminal: bool,
}

/// [hwpx-cowork] 2026-12-22 `nested_cut_height` 기억의 열쇠: 표·스타일 주소, 본문 높이, 선언 높이 신뢰, 컷 전체, 쓰임.
#[derive(Clone, PartialEq, Eq, Hash)]
pub(crate) struct NestedCutHeightKey {
    table: usize,
    styles: usize,
    body_height: u64,
    declared_trust: bool,
    rows: (usize, usize),
    cuts: (RowCut, RowCut),
    block: (bool, bool),
    purpose: row_physical_band::CutHeight,
}

#[derive(Debug, Clone)]
pub(crate) struct NestedTableCut {
    pub start_row: usize,
    pub end_row: usize,
    pub start_cut: RowCut,
    pub end_cut: RowCut,
    pub is_block_split: bool,
    /// [#6935] 시작 컷의 인덱스 공간 — 끝 컷과 다를 수 있다. 중첩 표 컷은 단일 행
    /// 공간이라 언제나 `false` 지만, 소비자가 두 공간을 구별해 읽도록 함께 싣는다.
    pub start_cut_is_block: bool,
}

/// 중첩 표 부분 렌더링을 위한 행 범위 정보
#[derive(Clone)]
pub(crate) struct NestedTableSplit {
    pub start_row: usize,
    pub end_row: usize,
    /// 실제 표시할 높이 (마지막 행이 부분적으로 보일 때 전체 행 높이 대신 사용)
    pub visible_height: f64,
    /// 다음 셀 내용의 흐름 위치를 전진시킬 높이. 일반 split 에서는 visible_height 와 같고,
    /// mixed nested tail 에서는 표시 bbox 보다 큰 원래 flow slice 를 유지할 수 있다.
    pub flow_height: f64,
    /// start_row 내부 오프셋: 이미 이전 페이지에 렌더링된 start_row 상단 부분의 높이
    pub offset_within_start: f64,
    /// 셀 유닛 스트림에서 이 조각이 시작하는 원본 소비 위치. mixed nested tail은
    /// 물리 y 보정 때문에 `offset_within_start`에 첫 가시 유닛을 더할 수 있으므로,
    /// 다음 깊이의 동일한 유닛 컷을 재구성할 때는 이 원본 값을 사용한다.
    pub content_offset: f64,
    /// 부모 native short-parent-child fragment가 이미 소비한 source unit을 terminal
    /// child viewport에서도 다시 그리지 않도록 한다. 일반 terminal tail은 종전처럼
    /// source cut을 끈다; native short-parent-child와 p33→34류 terminal rowbreak
    /// source cursor를 함께 OR한 값이므로 두 형상 모두 unit 컷 자체는 켠다.
    pub force_source_start_cut: bool,
    /// native short-parent-child(76076 p81→82)에서만 true. `force_source_start_cut`이
    /// p33→34류 terminal rowbreak source cursor만으로 true인 경우에는 false를 유지해
    /// 이미 소유가 끝난 마지막 unit을 다음 조각에서 중복 페인트하지 않는다.
    pub replay_terminal_boundary_unit: bool,
    /// [#3658] 이 조각이 해당 셀 콘텐츠의 **마지막** 조각인가 (컷이 마지막 유닛까지
    /// 포함 — end_cut 종료). true 면 이어받을 continuation 이 없으므로 셀 하단 초과
    /// 줄 드롭(다음 쪽 소속 줄 제외용)을 적용하지 않는다 — 꼬리 문단 유실 방지.
    pub terminal: bool,
    /// [#4069] 중첩 표의 자식 행·CellUnit 범위. Some이면 scalar clip 대신
    /// `layout_partial_table`에 동일 컷을 넘겨 측정과 렌더의 fragment 권위를 통일한다.
    pub recursive_cut: Option<NestedTableCut>,
}

/// [#4698] 셀 안 문단을 한컴이 저장한 **조각(fragment)** 단위로 묶는다.
///
/// 병합 셀이 쪽 경계에 걸리면 한컴은 그 셀의 문단을 쪽별로 나눠 놓고, 각 조각의
/// 첫 문단 `LINE_SEG.vpos` 를 다시 0 부터 기록한다 (kps-ai 셀[39]:
/// `[0, 1920, 3840, 0, 1920]` = 앞쪽 3 문단 + 다음 쪽 2 문단). 즉 두 번째 이후
/// 문단의 `vpos == 0` 은 "조각이 여기서 시작한다"는 저장된 사실이다.
///
/// 모든 문단이 `vpos == 0` 인 셀(앵커 미기록 센티널)은 조각 정보가 아니므로
/// 제외한다 — 각 조각의 저장 extent 가 0 인지로 가른다.
fn stored_cell_fragment_groups(cell: &crate::model::table::Cell) -> Vec<(usize, usize)> {
    let mut groups: Vec<(usize, usize)> = Vec::new();
    let mut start = 0usize;
    for (idx, para) in cell.paragraphs.iter().enumerate() {
        let restarts = idx > 0
            && para
                .line_segs
                .first()
                .is_some_and(|seg| seg.vertical_pos == 0);
        if restarts {
            groups.push((start, idx));
            start = idx;
        }
    }
    if start < cell.paragraphs.len() {
        groups.push((start, cell.paragraphs.len()));
    }
    groups
}

/// 조각의 저장 높이(HWPUNIT) — 조각 안 줄들의 `vpos + line_height` 최댓값.
fn stored_fragment_extent_hu(cell: &crate::model::table::Cell, group: (usize, usize)) -> i32 {
    cell.paragraphs[group.0..group.1]
        .iter()
        .flat_map(|para| para.line_segs.iter())
        .filter(|seg| seg.vertical_pos >= 0)
        .map(|seg| seg.vertical_pos.saturating_add(seg.line_height.max(0)))
        .max()
        .unwrap_or(0)
}

/// 중첩 표에서 pixel offset/space를 행 범위로 변환한다.
/// 공간이 부족한 마지막 행은 제외하여 다음 페이지에서 렌더링되도록 한다.
pub(crate) fn calc_nested_split_rows(
    row_heights: &[f64],
    cell_spacing: f64,
    offset: f64,
    space: f64,
) -> NestedTableSplit {
    let row_count = row_heights.len();
    if row_count == 0 {
        return NestedTableSplit {
            start_row: 0,
            end_row: 0,
            visible_height: 0.0,
            flow_height: 0.0,
            offset_within_start: 0.0,
            content_offset: 0.0,
            force_source_start_cut: false,
            replay_terminal_boundary_unit: false,
            terminal: false,
            recursive_cut: None,
        };
    }

    // row_y 누적 배열 (layout_table과 동일 방식)
    let mut row_y = vec![cell_spacing; row_count + 1];
    for i in 0..row_count {
        row_y[i + 1] = row_y[i] + row_heights[i] + cell_spacing;
    }

    // offset에 해당하는 시작 행 찾기
    let mut start_row = 0;
    if offset > 0.0 {
        start_row = row_count;
        for r in 0..row_count {
            if row_y[r] + row_heights[r] > offset {
                start_row = r;
                break;
            }
        }
    }

    // space에 해당하는 끝 행 찾기
    let visible_end = offset + space;
    let mut end_row = row_count;
    if space > 0.0 && space < f64::MAX {
        for r in 0..row_count {
            if row_y[r] + row_heights[r] >= visible_end {
                end_row = r + 1;
                break;
            }
        }
    }

    // 마지막 행이 거의 들어가지 않으면 제외하여 다음 페이지에서 온전하게 렌더링
    if end_row > start_row {
        let last_r = end_row - 1;
        let last_row_top = row_y[last_r];
        let available_for_last = visible_end - last_row_top;
        let last_h = row_heights[last_r];
        let min_threshold = (last_h * 0.5).min(10.0);
        if available_for_last < last_h && available_for_last < min_threshold {
            end_row -= 1;
        }
    }

    // visible_height: 포함된 행의 실제 높이 (start_row 전체 포함)
    let range_height = if end_row > start_row {
        row_y[end_row] - row_y[start_row]
    } else {
        0.0
    };
    // 연속 페이지(offset>0): start_row를 처음부터 완전히 렌더링하므로
    // offset_within_start=0, visible_height=range_height (포함된 행 전체 높이)
    // 첫 페이지(offset==0): 가용 공간으로 캡
    let visible_height = if offset > 0.0 {
        range_height
    } else {
        space.min(range_height)
    };

    NestedTableSplit {
        start_row,
        end_row,
        visible_height,
        flow_height: visible_height,
        offset_within_start: 0.0,
        content_offset: offset.max(0.0),
        force_source_start_cut: false,
        replay_terminal_boundary_unit: false,
        terminal: false,
        recursive_cut: None,
    }
}

/// 초기화된 저장 앵커를 순차 배치한 셀-상대 좌표. 측정과 paint가 함께 소비한다.
struct SequentialNestedCellLayout {
    origins: Vec<Vec<Option<f64>>>,
    bottom: f64,
    paragraph_origins: Option<Vec<f64>>,
    reflowed: Option<crate::renderer::float_placement::ReflowBlockCellFlow>,
}

/// [#2089] 가로쓰기 셀 본문 배치의 셀-스코프 스칼라 묶음.
#[derive(Clone, Copy)]
struct HorizontalCellVars {
    cell_idx: usize,
    r: usize,
    cell_y: f64,
    cell_h: f64,
    content_cell_y: f64,
    pad_top: f64,
    inner_x: f64,
    inner_width: f64,
    inner_height: f64,
    /// [hwpx-cowork] 칸 상자(안 여백 포함)의 왼끝·폭 — 칸 안 종이 기준 개체의 기준 영역.
    cell_box_x: f64,
    cell_box_w: f64,
    text_y_start: f64,
    /// [hwpx-cowork] 저장 칸 프레임 줄의 원점(칸 글 위). text_y_start 가 첫 저장 줄 vpos 를 품으면 그만큼 뺀 값.
    stored_frame_origin_y: f64,
    use_top_vpos_anchor: bool,
    /// Physical page-clip continuation이 저장 vpos 앵커도 함께 내려야 하는 높이.
    upper_clip_line_reservation: f64,
    /// [Task #2211] 저장 LINE_SEG 흐름이 자체 스택 합보다 압축된 셀 —
    /// 문단 배치를 저장 vpos 스냅으로 강제한다 (valign 무관).
    trust_stored_cell_flow: bool,
    has_nested_table: bool,
    section_index: usize,
    outline_numbering_id: u16,
    depth: usize,
    clamp_header_negative_para_offset: bool,
    /// [#6353] 머리말/꼬리말/바탕쪽 표 칸 — 오른쪽 TAC 는 저장 sw 를 쓴다.
    header_or_master_cell: bool,
    /// root-body table owner의 첫 저장 LINE_SEG vpos. nested/header/footer 호출은 None.
    outer_host_stored_vpos_hu: Option<i32>,
    inline_table_flow_y_shift: f64,
    /// 이 1×1 표가 앞 페이지에서 일부 흐름을 이미 소비한 continuation인가.
    /// 단순 row filter의 첫 조각과 구분해, 미래 중첩 표의 위치 상한을 풀 수 있는
    /// 유일한 문맥으로 쓴다 (#2007/#3637).
    single_row_continuation: bool,
    /// 부모 RowBreak 조각이 이 1×1 표에 명시적으로 전달한 물리 viewport인가.
    /// 첫 조각(offset=0)도 포함한다. 표 셀의 유닛 컷을 재구성할 때 continuation과
    /// 구분하지 않고 같은 소유 범위를 적용해야 한다.
    single_row_fragment: bool,
    /// 현재 1행 continuation이 앞 조각에서 이미 소비한 높이. 중첩 표도 같은
    /// 물리 viewport를 이어 그리려면 이 누적 오프셋을 그대로 받아야 한다.
    single_row_continuation_offset: Option<f64>,
    /// 같은 조각의 원본 unit 소비 위치. 물리 y 보정과 분리해 다음 중첩 표의
    /// unit 경계를 계산한다.
    single_row_fragment_content_offset: Option<f64>,
    /// native short-parent child의 terminal continuation도 이미 소비한 source
    /// prefix를 건너뛰게 하는 명시 신호. 일반 terminal tail에는 false다.
    force_source_start_cut: bool,
    /// true면 마지막 source unit을 다음 조각에서 재생한다 (76076 p81→82 형상만 해당).
    replay_terminal_boundary_unit: bool,
    /// [#3658] 분할 렌더(row_filter)가 이 셀 콘텐츠의 마지막 조각인가.
    /// true 면 셀 하단 초과 줄 드롭(다음 쪽 소속 줄 제외)을 적용하지 않는다 —
    /// 이어받을 continuation 이 없어 드롭된 꼬리 줄은 영구 유실되기 때문.
    split_terminal: bool,
}

/// 칸 첫 줄 뒤의 0→0 되감김(앞 줄도 vpos 0)이 쪽 경계 증거인지. 다음 줄이 다시 0 이고,
/// 그 뒤 저장 줄이 되감긴 줄에서 정확히 `줄 높이 + 줄간격` 전진해 새 프레임의 사다리를
/// 이어 갈 때만 인정한다(#6761: 사다리 전진 확인이 없는 0 은 증거가 아니다). 문단을 넘는
/// 0→0 은 `cross_paragraph_frame`(HWP5 저장 조판)일 때만 같은 확인을 거친다(#7685).
/// 앞 줄 vpos 가 양수인 일반 되감김은 그대로 증거다.
fn stored_zero_restart_is_confirmed(
    cell: &crate::model::table::Cell,
    closing_para: usize,
    last: &crate::model::paragraph::LineSeg,
    next_para: usize,
    next_line: usize,
    cross_paragraph_frame: bool,
) -> bool {
    if last.vertical_pos > 0 {
        return true;
    }
    // HWP5 저장 조판(#7685)은 칸 첫 문단(vpos 0) 뒤 다음 문단이 다시 0 에서 시작하고 그 뒤
    // 줄이 정확히 `줄 높이 + 줄간격` 전진하면 문단 지역 원점이 아니라 새 프레임이다.
    // HWPX 의 문단 지역 0 원점(#6035)은 종전대로 증거로 쓰지 않는다.
    if closing_para != next_para && !cross_paragraph_frame {
        return false;
    }
    let Some(para) = cell.paragraphs.get(next_para) else {
        return false;
    };
    let Some(first) = para.line_segs.get(next_line) else {
        return false;
    };
    let following = para.line_segs.get(next_line + 1).or_else(|| {
        cell.paragraphs
            .get(next_para + 1)
            .and_then(|next| next.line_segs.first())
    });
    following.is_some_and(|after| {
        after.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
            && (i64::from(after.vertical_pos)
                - i64::from(first.vertical_pos)
                - i64::from(first.line_height)
                - i64::from(first.line_spacing.max(0)))
            .abs()
                <= 2
    })
}

/// Control-free line boxes that advance the same original cell coordinate frame.
/// Paragraph-local zero origins alone do not establish this contract.
fn stored_text_paragraphs_share_vpos_frame(
    cell: &crate::model::table::Cell,
    styles: &ResolvedStyleSet,
    dpi: f64,
) -> bool {
    cell.paragraphs.windows(2).any(|pair| {
        let previous = &pair[0];
        let next = &pair[1];
        if !previous.controls.is_empty()
            || !next.controls.is_empty()
            || previous.stored_text_partition_is_dirty()
            || next.stored_text_partition_is_dirty()
            || previous.cell_format_vpos_dirty
            || next.cell_format_vpos_dirty
        {
            return false;
        }
        previous
            .line_segs
            .last()
            .zip(next.line_segs.first())
            .is_some_and(|(before, after)| {
                let stored = |line: &crate::model::paragraph::LineSeg| {
                    line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
                };
                stored(before)
                    && stored(after)
                    && before.vertical_pos >= 0
                    && before.line_height > 0
                    && after.vertical_pos > 0
                    && styles
                        .para_styles
                        .get(previous.para_shape_id as usize)
                        .zip(styles.para_styles.get(next.para_shape_id as usize))
                        .is_some_and(|(previous_style, next_style)| {
                            let paragraph_gap = crate::renderer::px_to_hwpunit(
                                previous_style.spacing_after + next_style.spacing_before,
                                dpi,
                            );
                            i64::from(after.vertical_pos)
                                == i64::from(before.vertical_pos)
                                    + i64::from(before.line_height)
                                    + i64::from(before.line_spacing.max(0))
                                    + i64::from(paragraph_gap)
                        })
            })
    })
}

/// 원본 셀의 변경되지 않은 글줄 사이에서 확인한 물리 프레임 되감김.
/// 빈 문단도 저장 줄 상자를 소유하며 실제 프레임을 닫을 수 있다.
/// 양수 원점은 원본 간격과 공유 셀 좌표계의 인증을 함께 소비한다.
fn stored_plain_text_paragraph_frame_reset(
    previous: &crate::model::paragraph::Paragraph,
    next: &crate::model::paragraph::Paragraph,
    styles: &ResolvedStyleSet,
    dpi: f64,
) -> bool {
    previous.controls.is_empty()
        && next.controls.is_empty()
        && !previous.stored_text_partition_is_dirty()
        && !next.stored_text_partition_is_dirty()
        && !previous.cell_format_vpos_dirty
        && !next.cell_format_vpos_dirty
        && previous
            .line_segs
            .last()
            .zip(next.line_segs.first())
            .is_some_and(|(before, after)| {
                let stored = |line: &crate::model::paragraph::LineSeg| {
                    line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
                };
                stored(before)
                    && stored(after)
                    && before.vertical_pos > 0
                    && after.vertical_pos >= 0
                    && after.vertical_pos < before.vertical_pos
                    && styles
                        .para_styles
                        .get(next.para_shape_id as usize)
                        .is_some_and(|style| {
                            after.vertical_pos
                                == crate::renderer::px_to_hwpunit(style.spacing_before, dpi)
                        })
            })
}

// [hwpx-cowork] 2026-12-22 rhwp 0.9.3 385e049106에서 옮김.
/// 바뀌지 않은 글 문단 안에서 `li` 번째 저장 줄이 원점 0으로 되감긴다.
fn stored_plain_text_line_frame_reset(
    para: &crate::model::paragraph::Paragraph,
    li: usize,
) -> bool {
    let stored = |line: &crate::model::paragraph::LineSeg| {
        line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
            && line.line_height > 0
    };
    para.controls.is_empty()
        && !para.stored_text_partition_is_dirty()
        && !para.cell_format_vpos_dirty
        && li > 0
        && para
            .line_segs
            .get(li - 1)
            .zip(para.line_segs.get(li))
            .is_some_and(|(before, after)| {
                stored(before)
                    && stored(after)
                    && after.text_start > before.text_start
                    && before.vertical_pos > 0
                    && after.vertical_pos == 0
            })
}

/// A reset inside an unchanged paragraph is a source frame boundary, too.
/// Paragraph-local zero origins do not establish a boundary between paragraphs.
fn stored_plain_text_cell_has_frame_reset(
    cell: &crate::model::table::Cell,
    styles: &ResolvedStyleSet,
    dpi: f64,
) -> bool {
    cell.paragraphs
        .windows(2)
        .any(|pair| stored_plain_text_paragraph_frame_reset(&pair[0], &pair[1], styles, dpi))
        || cell.paragraphs.iter().any(|para| {
            para.controls.is_empty()
                && !para.stored_text_partition_is_dirty()
                && !para.cell_format_vpos_dirty
                && para.line_segs.windows(2).any(|pair| {
                    let stored = |line: &crate::model::paragraph::LineSeg| {
                        line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
                            == 0
                            && line.line_height > 0
                    };
                    stored(&pair[0])
                        && stored(&pair[1])
                        && pair[1].text_start > pair[0].text_start
                        && pair[0].vertical_pos > 0
                        && pair[1].vertical_pos == 0
                })
        })
}

impl LayoutEngine {
    /// Parallel cell cursors can restart at zero even when a page cuts after
    /// their first line. An in-paragraph restart of two distinct text ranges
    /// establishes the boundary; paragraph-local zeros alone do not. The
    /// original row boxes must also exceed the object frame, and every cell
    /// in this row must carry the same two-slot boundary.
    fn stored_joint_zero_origin_boundary(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
    ) -> Option<(usize, usize)> {
        use crate::model::paragraph::LineSeg;
        if table.common.treat_as_char
            || table.layout_page_break() != TablePageBreak::RowBreak
            || self
                .render_normalization
                .borrow()
                .row_frame_reflowed(table, usize::from(cell.row))
        {
            return None;
        }
        let mut target = None;
        let mut in_paragraph_restart = false;
        let mut columns = 0usize;
        // [hwpx-cowork] 저장 줄 원점은 같은 행의 칸만 소유한다. 표 행 색인이 그 원본 순서를 보존한다.
        for peer in self.cells_starting_on_row(table, usize::from(cell.row)) {
            if peer.row_span != 1 || peer.paragraphs.is_empty() {
                return None;
            }
            let mut slots = Vec::new();
            for (pi, paragraph) in peer.paragraphs.iter().enumerate() {
                if !paragraph.controls.is_empty()
                    || paragraph.text.trim().is_empty()
                    || paragraph.stored_text_partition_is_dirty()
                    || paragraph.cell_format_vpos_dirty
                {
                    return None;
                }
                for (li, line) in paragraph.line_segs.iter().enumerate() {
                    if line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
                        || line.vertical_pos != 0
                        || line.line_height <= 0
                        || line.segment_width <= 0
                    {
                        return None;
                    }
                    slots.push((pi, li, line));
                }
            }
            let [first, second] = slots.as_slice() else {
                return None;
            };
            if first.2.column_start != second.2.column_start
                || first.2.segment_width != second.2.segment_width
            {
                return None;
            }
            if first.0 == second.0 {
                if second.2.text_start <= first.2.text_start {
                    return None;
                }
                in_paragraph_restart = true;
            }
            if peer.col == cell.col {
                target = Some((second.0, second.1));
            }
            columns += usize::from(peer.col_span);
        }
        // 표 전체 행 상자를 훑는 조각 판정은 이 행이 후보일 때만 한다.
        // 셀마다 불리므로 앞에서 하면 표 크기의 제곱이 된다.
        (in_paragraph_restart && columns == usize::from(table.col_count))
            .then_some(target)
            .flatten()
            .filter(|_| self.indexed_stored_row_boxes_exceed_object_frame(table))
    }

    /// The first jointly reset row ends the saved opening object frame. Its
    /// unused physical band belongs to that fragment, not to a content cursor.
    pub(super) fn stored_joint_row_opening_height(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        rows: &[f64],
        start_cut: &[usize],
        end_cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> Option<f64> {
        if start_cut.iter().any(|cut| *cut != 0)
            || table.cells.iter().any(|cell| {
                usize::from(cell.row) < row
                    && self
                        .stored_joint_zero_origin_boundary(cell, table)
                        .is_some()
            })
        {
            return None;
        }
        let mut peers: Vec<_> = table
            .cells
            .iter()
            .filter(|cell| usize::from(cell.row) == row)
            .collect();
        peers.sort_by_key(|cell| cell.col);
        if peers.is_empty() || end_cut.len() != peers.len() {
            return None;
        }
        let mut minimum = 0.0_f64;
        for (cell, end) in peers.iter().zip(end_cut) {
            let boundary = self.stored_joint_zero_origin_boundary(cell, table)?;
            let units = self.cell_units(cell, table, styles);
            let next = units.get(*end)?;
            if *end == 0 || (next.para_idx, next.vis_start) != boundary {
                return None;
            }
            let (_, _, top, bottom) = self.resolve_cell_padding(cell, table);
            minimum = minimum
                .max(units[..*end].iter().map(|unit| unit.height).sum::<f64>() + top + bottom);
        }
        let prefix = rows.get(..row)?.iter().sum::<f64>()
            + hwpunit_to_px(table.cell_spacing as i32, self.dpi) * row as f64
            + hwpunit_to_px(table.outer_cell_spacing_hu() as i32, self.dpi);
        let band = hwpunit_to_px(table.common.height as i32, self.dpi) - prefix;
        (band >= minimum && band <= *rows.get(row)?).then_some(band)
    }

    /// Direct, unchanged text cells certify an original fragment coordinate
    /// frame. A nested object owns another composition/cut domain; the parent's
    /// object height cannot certify that recursive domain's line budget.
    pub(crate) fn stored_plain_fragment_table(&self, table: &crate::model::table::Table) -> bool {
        (self.profile.get().hwp5_stored_pagination_layout()
            || self.profile.get().hwpx_stored_layout())
            && !self.profile.get().session_edited()
            && !table.common.treat_as_char
            && table.layout_page_break() == TablePageBreak::RowBreak
            && !self
                .render_normalization
                .borrow()
                .table_text_reflowed(table)
            && self.plain_fragment_source_is_current(table)
    }

    // [hwpx-cowork] 한/글의 저장 열과 글줄 증거는 불변 표마다 한 번만 읽는다.
    // 조판 프로필과 재조판 여부는 위에서 매번 판정한다.
    fn plain_fragment_source_is_current(&self, table: &crate::model::table::Table) -> bool {
        let read_source = || crate::renderer::float_placement::stored_complete_column_frame(table)
            && self.indexed_stored_row_boxes_exceed_object_frame(table)
            && table.cells.iter().all(|cell| {
                !cell.dirty_flag
                    && cell.text_direction == 0
                    && !cell.paragraphs.is_empty()
                    && cell.paragraphs.iter().all(|para| {
                        para.controls.is_empty()
                            && para.column_type == crate::model::paragraph::ColumnBreakType::None
                            && !para.stored_text_partition_is_dirty()
                            && !para.cell_format_vpos_dirty
                            && !para.line_segs.is_empty()
                            && para.line_segs.iter().all(|line| {
                                line.tag
                                    & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
                                    == 0
                                    && line.vertical_pos >= 0
                                    && line.line_height > 0
                                    && line.line_spacing >= 0
                            })
                    })
            });
        match self.table_row_index_cache.lookup(table) {
            Some(rows) => rows.plain_fragment_source(read_source),
            None => read_source(),
        }
    }

    /// 나눔 금지 문단을 가진 걸침 셀의 첫 저장 프레임을 보호한다.
    /// 연속 저장 줄만으로 문단 나눔 금지를 추정하지 않는다. 나눌 수 있는
    /// 문단은 공통 줄 컷과 carry가 소유하며, 새 단보다 큰 프레임도 강제하지 않는다.
    pub(crate) fn stored_initial_plain_text_frame_height(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> Option<f64> {
        let para = cell.paragraphs.first()?;
        let para_style = styles.para_styles.get(para.para_shape_id as usize)?;
        if !para_style.keep_lines {
            return None;
        }
        if !(self.profile.get().hwp5_stored_pagination_layout()
            || self.profile.get().hwpx_stored_layout())
            || self.profile.get().session_edited()
            || table.common.treat_as_char
            || table.layout_page_break() != TablePageBreak::RowBreak
            || self
                .render_normalization
                .borrow()
                .cell_frame_reflowed(table, cell)
            || cell.dirty_flag
            || cell.text_direction != 0
            || !para.controls.is_empty()
            || para.column_type != crate::model::paragraph::ColumnBreakType::None
            || para.stored_text_partition_is_dirty()
            || para.cell_format_vpos_dirty
        {
            return None;
        }
        let first = para.line_segs.first()?;
        let mut previous = None;
        let mut bottom = 0_i64;
        for line in &para.line_segs {
            if line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
                || line.line_height <= 0
                || line.line_spacing < 0
                || line.vertical_pos < 0
                || line.column_start != first.column_start
                || line.segment_width != first.segment_width
                || line.segment_width <= 0
            {
                return None;
            }
            if let Some(prior) = previous {
                let prior: &crate::model::paragraph::LineSeg = prior;
                if line.vertical_pos == 0 && line.text_start > prior.text_start {
                    break;
                }
                if i64::from(line.vertical_pos)
                    != i64::from(prior.vertical_pos)
                        + i64::from(prior.line_height)
                        + i64::from(prior.line_spacing)
                {
                    return None;
                }
            }
            bottom = i64::from(line.vertical_pos) + i64::from(line.line_height);
            previous = Some(line);
        }
        let (_, _, top, bottom_padding) = self.resolve_cell_padding(cell, table);
        let before = para_style.spacing_before;
        (first.vertical_pos == crate::renderer::px_to_hwpunit(before, self.dpi))
            .then_some(hwpunit_to_px(bottom as i32, self.dpi) + top + bottom_padding)
    }

    /// A stored object box smaller than its complete original row boxes describes
    /// a fragment. Share this source-space fact with both unit production and scan.
    pub(crate) fn stored_row_boxes_exceed_object_frame(table: &crate::model::table::Table) -> bool {
        let mut row_heights = vec![None; usize::from(table.row_count)];
        for cell in &table.cells {
            if cell.row_span == 1 && cell.height > 0 && cell.height < 0x8000_0000 {
                if let Some(row_height) = row_heights.get_mut(usize::from(cell.row)) {
                    *row_height = Some(row_height.unwrap_or(0).max(i64::from(cell.height)));
                }
            }
        }
        // Rows owned entirely by spanning cells have no ordinary row box.
        // The sum of known boxes is still a lower bound on the full table.
        // A lower bound already exceeding the object is sufficient evidence
        // of a fragment; missing unrelated boxes cannot invalidate that fact.
        let height: i64 = row_heights.into_iter().flatten().sum();
        table.common.height > 0
            && height + i64::from(table.cell_spacing) * i64::from(table.row_count.saturating_sub(1))
                > i64::from(table.common.height)
    }

    /// 저장 표 개체 높이가 앞 `k`개 행 상자의 합과 같으면 그 `k`를 반환한다.
    ///
    /// 한/글은 쪽에서 갈린 중첩 표의 개체 높이로 첫 조각 프레임만 저장한다. 행 상자
    /// 합이 개체 높이를 넘는 조각 증거(`stored_row_boxes_exceed_object_frame`)
    /// 가운데, 개체 높이가 정확히 어떤 행 경계에서 닫히는 경우만 그 경계를 쪽 경계로
    /// 본다. 상자 없는 행(병합만 있는 행·높이 0 선언)이 있으면 경계를 셀 수 없고,
    /// 병합 칸이 가로지르는 경계도 증거로 쓰지 않는다. 한/글은 HWPUNIT 정수 합으로 저장하므로 근사 일치는 증거로 쓰지 않는다.
    pub(crate) fn stored_object_frame_row_count(
        &self,
        table: &crate::model::table::Table,
    ) -> Option<usize> {
        if !self.native_stored_table_has_fragment_frames(table) {
            return self.stored_measured_object_frame_row_count(table);
        }
        let rows = usize::from(table.row_count);
        if rows < 2 || table.common.height == 0 || table.common.height >= 0x8000_0000 {
            return None;
        }
        let mut row_heights = vec![None; rows];
        for cell in &table.cells {
            if cell.row_span == 1 && cell.height > 0 && cell.height < 0x8000_0000 {
                if let Some(row_height) = row_heights.get_mut(usize::from(cell.row)) {
                    *row_height = Some(row_height.unwrap_or(0).max(i64::from(cell.height)));
                }
            }
        }
        let declared = i64::from(table.common.height);
        let spacing = i64::from(table.cell_spacing);
        let mut prefix = 0i64;
        for (index, row_height) in row_heights.iter().enumerate().take(rows - 1) {
            prefix += (*row_height)? + if index > 0 { spacing } else { 0 };
            if prefix == declared {
                // 병합 칸이 가로지르는 경계는 닫힌 행 경계가 아니다. 그 칸의 상자가
                // 경계 앞뒤를 함께 소유하므로 개체 높이가 조각을 증언하지 못한다.
                let boundary = index + 1;
                let crossed = table.cells.iter().any(|cell| {
                    let top = usize::from(cell.row);
                    top < boundary && top + usize::from(cell.row_span.max(1)) > boundary
                });
                return (!crossed).then_some(boundary);
            }
            if prefix > declared {
                return self
                    .render_normalization
                    .borrow()
                    .stored_opening_row_frame(table)
                    .map(|frame| frame.end_row)
                    .or_else(|| self.stored_measured_object_frame_row_count(table));
            }
        }
        self.stored_measured_object_frame_row_count(table)
    }

    pub(crate) fn native_stored_row_has_text_frame_boundary(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        styles: &ResolvedStyleSet,
    ) -> bool {
        // 다른 행의 정규화로 표 전체가 재조판 표시되더라도 이 행의 원본 프레임은
        // 보존될 수 있다. 행을 덮는 셀이나 앞 흐름이 바뀐 경우에는 수용하지 않는다.
        !self
            .render_normalization
            .borrow()
            .row_frame_reflowed(table, row)
            // [hwpx-cowork] 2026-11-27 행마다 불린다 — 그 행의 칸만(행 색인, 같은 칸 집합·any 라 순서 무관).
            && self.cells_starting_on_row(table, row).any(|cell| {
                self.original_stored_text_frame_cell(cell, table, styles)
                    && stored_plain_text_cell_has_frame_reset(cell, styles, self.dpi)
            })
    }

    pub(crate) fn native_stored_table_has_text_frame_boundaries(
        &self,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> bool {
        self.profile.get().hwp5_stored_pagination_layout()
            && Self::stored_row_boxes_exceed_object_frame(table)
            && table.cells.iter().any(|cell| {
                self.original_stored_text_frame_cell(cell, table, styles)
                    && stored_plain_text_cell_has_frame_reset(cell, styles, self.dpi)
            })
    }

    /// Physical source row frames own their blank bottom band as well as text
    /// cuts. Both input formats reserve the same fragment bottom which paint
    /// consumes; a paragraph-local or configuration reset cannot certify it.
    pub(crate) fn stored_table_has_physical_text_frames(
        &self,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> bool {
        self.native_stored_table_has_text_frame_boundaries(table, styles)
            || (self.profile.get().hwpx_stored_layout()
                && !self.profile.get().session_edited()
                && self.indexed_stored_row_boxes_exceed_object_frame(table)
                && table.cells.iter().any(|cell| {
                    cell.row_span == 1
                        && !self
                            .render_normalization
                            .borrow()
                            .cell_frame_reflowed(table, cell)
                        && self.direct_hwpx_cell_has_declared_stored_frame(cell, table)
                        && self.direct_hwpx_cell_has_progressing_source_frames(cell)
                }))
    }

    pub(crate) fn row_cut_units_exhausted(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        start_cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> bool {
        // Block cuts use spanning-owner indices, not ordinary row-unit indices.
        // [hwpx-cowork] 2026-11-27 걸침 칸만(행 색인, 같은 값).
        if self.spanning_cells(table).any(|cell| {
            cell.row_span > 1
                && usize::from(cell.row) <= row
                && row < usize::from(cell.row) + usize::from(cell.row_span)
        }) {
            return false;
        }
        let owners = self.indexed_row_cut_cell_order(table, row);
        !owners.is_empty()
            && owners.iter().enumerate().all(|(index, owner)| {
                start_cut.get(index).copied().unwrap_or(0)
                    >= self.cell_units(&table.cells[*owner], table, styles).len()
            })
    }

    /// The original empty host's stored line includes its paragraph-before band.
    /// Recover the object origin once for both the first-fragment budget and paint.
    pub(crate) fn native_text_frame_first_fragment_saved_top(
        &self,
        host: &Paragraph,
        previous: Option<&Paragraph>,
        table: &crate::model::table::Table,
        column: &LayoutRect,
        styles: &ResolvedStyleSet,
    ) -> Option<f64> {
        if !self.stored_table_has_physical_text_frames(table, styles)
            || para_has_visible_text(host)
            || !matches!(host.controls.as_slice(), [Control::Table(_)])
            || host.stored_text_partition_is_dirty()
            || host.cell_format_vpos_dirty
            || !matches!(table.common.text_wrap, TextWrap::TopAndBottom)
            || !matches!(table.common.vert_rel_to, VertRelTo::Para)
            || table.common.vertical_offset != 0
        {
            return None;
        }
        let [line] = host.line_segs.as_slice() else {
            return None;
        };
        let previous = previous?;
        let is_synthetic = |seg: &crate::model::paragraph::LineSeg| {
            seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        };
        if !previous.controls.is_empty()
            || previous.stored_text_partition_is_dirty()
            || previous.cell_format_vpos_dirty
            || previous.line_segs.iter().any(is_synthetic)
            || is_synthetic(line)
        {
            return None;
        }
        let previous_line = previous.line_segs.last()?;
        // 빈 글줄도 원본 LineSeg의 양의 줄 상자를 점유한다. 바로 앞 빈 줄의
        // 내용 가시성을 객체 원점 인증의 대용으로 사용하지 않는다.
        if previous_line.line_height <= 0
            || line.vertical_pos <= 0
            || line.vertical_pos
                < previous_line
                    .vertical_pos
                    .saturating_add(previous_line.line_height)
        {
            return None;
        }
        let top = column.y + hwpunit_to_px(line.vertical_pos, self.dpi)
            - styles
                .para_styles
                .get(host.para_shape_id as usize)?
                .spacing_before;
        let bottom = top + hwpunit_to_px(table.common.height as i32, self.dpi);
        (top >= column.y && bottom <= column.y + column.height + 0.5).then_some(top)
    }

    /// A successor in the terminal stored frame owns the distance from its box.
    /// Host paragraph spacing belongs to the original anchor and must not be
    /// appended again over that successor's independently stored line box.
    pub(crate) fn native_text_frame_terminal_successor_gap(
        &self,
        host: &Paragraph,
        next: &Paragraph,
        table: &crate::model::table::Table,
        column: &LayoutRect,
        fragment_bottom: f64,
        styles: &ResolvedStyleSet,
    ) -> Option<f64> {
        if let Some(gap) = self.text_host_terminal_successor_gap(
            host,
            next,
            table,
            column,
            fragment_bottom,
            styles,
        ) {
            return Some(gap);
        }
        let original_plain_frame = self.stored_plain_fragment_table(table);
        let legacy_text_frame = self.stored_table_has_physical_text_frames(table, styles)
            && table.common.vertical_offset == 0
            && styles
                .para_styles
                .get(host.para_shape_id as usize)
                .is_some_and(|style| style.spacing_after > 0.0);
        if !fragment_bottom.is_finite()
            || !(original_plain_frame || legacy_text_frame)
            || para_has_visible_text(host)
            || !matches!(host.controls.as_slice(), [Control::Table(_)])
            || !matches!(table.common.text_wrap, TextWrap::TopAndBottom)
            || !matches!(table.common.vert_rel_to, VertRelTo::Para)
            || host.stored_text_partition_is_dirty()
            || host.cell_format_vpos_dirty
            || next.stored_text_partition_is_dirty()
            || next.cell_format_vpos_dirty
            // 글자처럼 개체는 다음 문단 자기 저장 줄 안에 놓여 그 줄의 원점을 바꾸지 않는다
            // (1790387 57쪽: 글자처럼 표 문단 pi238 vpos 15555 = 앞 표 끝 조각 아래 + 바깥 아래 여백).
            || !next
                .controls
                .iter()
                .all(crate::model::control::Control::is_treat_as_char_object)
            || !matches!(
                next.column_type,
                crate::model::paragraph::ColumnBreakType::None
            )
        {
            return None;
        }
        let [host_line] = host.line_segs.as_slice() else {
            return None;
        };
        let next_line = next.line_segs.first()?;
        let synthetic = crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY;
        if host_line.tag & synthetic != 0
            || next_line.tag & synthetic != 0
            || next_line.vertical_pos <= 0
            || next_line.vertical_pos >= host_line.vertical_pos
        {
            return None;
        }
        let next_before = styles
            .para_styles
            .get(next.para_shape_id as usize)?
            .spacing_before;
        // A natural successor after the host's saved coordinate rewind owns
        // its source origin even without paragraph spacing. The object's
        // positive anchor offset belongs to the opening fragment; it cannot
        // disqualify the final fragment's independently stored successor.
        // Recover discrete source units after pixel arithmetic, so floating
        // roundoff at a closed box does not create a new paragraph gap.
        let occupied_hu = ((fragment_bottom - column.y + next_before) / hwpunit_to_px(1, self.dpi))
            .round() as i32;
        let gap_hu = next_line.vertical_pos.checked_sub(occupied_hu)?;
        (gap_hu >= 0 && fragment_bottom <= column.y + column.height)
            .then(|| hwpunit_to_px(gap_hu, self.dpi))
    }

    /// 글자가 있는 호스트도, 호스트 글줄이 모두 표 위에서 끝나는 문단 기준 자리차지 표라면 표의
    /// 마지막 조각 뒤 다음 문단은 마지막 조각 쪽의 자기 저장 원점(vpos)을 따른다. 자리차지 표가 밀어낸
    /// 그 줄은 표 아래에 바로 놓이고, 호스트 아래 간격과 그 문단 위 간격은 표 영역에 흡수된다 —
    /// 간격은 다음 문단 위 간격만큼 음수일 수 있지만 줄 윗변은 조각 아래보다 올라가지 않는다
    /// (1613000 186쪽: 호스트 "과목 1: 훈련의 구성" · 29×3 표 마지막 조각 아래 166.3 + 바깥 아래
    /// 3.77, 빈 문단 줄 = vpos 7069 = 169.85px 로 한/글 2020 정본과 같다. 위 간격 40·호스트 아래 24 없음.
    /// issue1880 2쪽: 표 조각 아래 960 뒤 빈 문단 줄 = vpos 68152 = 965.4px, 한/글 2024 정본).
    /// 저장 vpos 는 그 쪽 원점 기준이라 호스트 vpos 보다 클 수도 있다. 저장 줄이 조각 아래 간격을
    /// 기본보다 넓히는 경우(다른 쪽 나눔의 낡은 vpos)는 증거로 쓰지 않는다 — 간격은 0 이하만 받는다.
    pub(crate) fn text_host_terminal_successor_gap(
        &self,
        host: &Paragraph,
        next: &Paragraph,
        table: &crate::model::table::Table,
        column: &LayoutRect,
        fragment_bottom: f64,
        styles: &ResolvedStyleSet,
    ) -> Option<f64> {
        self.text_host_terminal_successor_gap_with_emitted_siblings(
            host,
            next,
            table,
            column,
            fragment_bottom,
            styles,
            false,
        )
    }

    /// 선행 쪽에서 다른 호스트 표가 모두 완료된 사실은 페이지네이터만 전달한다.
    pub(crate) fn text_host_terminal_successor_gap_with_emitted_siblings(
        &self,
        host: &Paragraph,
        next: &Paragraph,
        table: &crate::model::table::Table,
        column: &LayoutRect,
        fragment_bottom: f64,
        styles: &ResolvedStyleSet,
        siblings_emitted: bool,
    ) -> Option<f64> {
        let profile = self.profile.get();
        if !fragment_bottom.is_finite()
            || !(profile.hwp5_stored_pagination_layout() || profile.hwpx_stored_layout())
            || profile.session_edited()
            || self
                .render_normalization
                .borrow()
                .table_text_reflowed(table)
            || (!siblings_emitted && !matches!(host.controls.as_slice(), [Control::Table(_)]))
            || table.common.treat_as_char
            || !matches!(table.common.text_wrap, TextWrap::TopAndBottom)
            || !matches!(table.common.vert_rel_to, VertRelTo::Para)
            || host.stored_text_partition_is_dirty()
            || host.cell_format_vpos_dirty
            || next.stored_text_partition_is_dirty()
            || next.cell_format_vpos_dirty
            || !next.controls.is_empty()
            || !matches!(
                next.column_type,
                crate::model::paragraph::ColumnBreakType::None
            )
        {
            return None;
        }
        let synthetic = crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY;
        let (Some(host_first), Some(host_last)) = (host.line_segs.first(), host.line_segs.last())
        else {
            return None;
        };
        let next_line = next.line_segs.first()?;
        if host.line_segs.iter().any(|line| line.tag & synthetic != 0)
            || next_line.tag & synthetic != 0
            || next_line.vertical_pos < 0
        {
            return None;
        }
        // 호스트 글줄이 표 위에서 끝나야 표가 그 글줄을 지나 다음 쪽으로 이어진 것이다.
        let host_text_bottom = i64::from(host_last.vertical_pos) + i64::from(host_last.line_height)
            - i64::from(host_first.vertical_pos);
        // 빈 호스트의 글줄은 글자를 담지 않으므로 표 위에 남을 내용이 없다.
        if para_has_visible_text(host)
            && i64::from(signed_hwpunit(table.common.vertical_offset)) < host_text_bottom
        {
            return None;
        }
        let next_before = styles
            .para_styles
            .get(next.para_shape_id as usize)?
            .spacing_before;
        let line_top = column.y + hwpunit_to_px(next_line.vertical_pos, self.dpi);
        if line_top + 0.5 < fragment_bottom
            || fragment_bottom > column.y + column.height
            || line_top > column.y + column.height
        {
            return None;
        }
        // 빈 호스트에서는 뒤 문단이 이 쪽에 저장 줄 그대로 놓인다는 증거가 따로 없다. 그 줄 상자
        // (줄간격·아래 간격 포함)가 본문 안에 들어야 한다. 넘치면 그 문단은 빈 줄 감추기나 다음 쪽
        // 이월로 이 쪽에 놓이지 않아 흡수할 위 간격도 없다(1613000 190쪽 `pi=8`).
        if !para_has_visible_text(host) {
            let next_after = styles
                .para_styles
                .get(next.para_shape_id as usize)
                .map_or(0.0, |style| style.spacing_after);
            let line_box = hwpunit_to_px(
                next_line.line_height + next_line.line_spacing.max(0),
                self.dpi,
            );
            if line_top + line_box + next_after > column.y + column.height + 0.5 {
                return None;
            }
        }
        let gap = line_top - next_before - fragment_bottom;
        (gap >= -next_before - 0.5 && gap <= 0.5).then_some(gap)
    }

    /// 셀 안 비-TAC 자리차지 개체가 표 흐름에 요구하는 세로 범위.
    ///
    /// 한컴의 `쪽 영역 안으로 제한`은 세로 기준이 문단일 때 개체를 쪽 영역 안에
    /// 남기도록 흐름 높이에 반영된다. 반대로 제한이 꺼진 문단 기준 floating
    /// 개체는 표 행 높이를 밀지 않는다.
    pub(crate) fn non_inline_control_flow_height(&self, common: &CommonObjAttr) -> f64 {
        let object_height = hwpunit_to_px(common.height as i32, self.dpi)
            + hwpunit_to_px(common.margin.top as i32, self.dpi)
            + hwpunit_to_px(common.margin.bottom as i32, self.dpi);
        self.non_inline_flow_height_with(common, object_height)
    }

    /// [hwpx-cowork] 2026-12-02 개체를 아는 판 — 개체 높이 = 차지 상자 기록(위/아래 캡션 포함, `object_flow_box_height_px`).
    /// 측정 `HeightMeasurer::non_inline_control_flow_height` 와 같은 값이다(K11b 가 측정만 바꿔 그리기 띠가 캡션을 빼던 것).
    /// 개체를 모르는 옛 판(`non_inline_control_flow_height`)은 표 조각 자르기(`typeset/table/piece/cut.rs`) 같은 곳에 남아 있다.
    pub(crate) fn non_inline_control_flow_height_of(
        &self,
        control: &Control,
        common: &CommonObjAttr,
    ) -> f64 {
        let object_height =
            crate::renderer::object_alignment::object_flow_box_height_px(control, common, self.dpi);
        self.non_inline_flow_height_with(common, object_height)
    }

    fn non_inline_flow_height_with(&self, common: &CommonObjAttr, object_height: f64) -> f64 {
        if common.treat_as_char || !matches!(common.text_wrap, TextWrap::TopAndBottom) {
            return 0.0;
        }
        // [hwpx-cowork] 그릇(칸) 안 쪽·종이 기준 개체는 그릇을 벗어나 쪽 좌표에 놓이고 칸 글 흐름을
        // 밀지 않는다(한/글 2022 회귀 시험 cell·splitCell v-PAGE/v-PAPER: 앵커·뒤 문단 저장 줄이
        // 개체 높이만큼 밀리지 않는다). 이 함수는 칸·글상자 내용의 흐름 높이에만 쓰인다.
        if crate::renderer::float_placement::nested_float_escapes_to_page(common) {
            return 0.0;
        }
        if matches!(common.vert_rel_to, VertRelTo::Para) {
            if common.flow_with_text {
                hwpunit_to_px(topbottom_flow_vertical_offset_hu(common), self.dpi) + object_height
            } else {
                0.0
            }
        } else {
            object_height
        }
    }

    pub(crate) fn cell_non_inline_control_flow_height(&self, common: &CommonObjAttr) -> f64 {
        let top_and_bottom_height = self.non_inline_control_flow_height(common);
        if top_and_bottom_height > 0.0 || common.treat_as_char {
            return top_and_bottom_height;
        }

        if !matches!(
            common.text_wrap,
            TextWrap::Square | TextWrap::Tight | TextWrap::Through
        ) || crate::renderer::float_placement::nested_float_escapes_to_page(common)
        {
            return 0.0;
        }

        hwpunit_to_px(common.height as i32, self.dpi)
            + hwpunit_to_px(common.margin.top as i32, self.dpi)
            + hwpunit_to_px(common.margin.bottom as i32, self.dpi)
    }

    pub(crate) fn paragraph_top_and_bottom_non_inline_flow_height(
        &self,
        controls: &[Control],
    ) -> f64 {
        self.paragraph_top_and_bottom_non_inline_flow_height_within(controls, None)
    }

    /// [hwpx-cowork] 2026-11-10 S1: 자리차지 수식도 그림·도형과 같은 띠(`cell_flow_object_common`), 폭
    /// `cell_width_hu` 칸 밖에서 시작하는 개체는 띠가 없다(`float_placement::cell_float_starts_beyond_cell`).
    pub(crate) fn paragraph_top_and_bottom_non_inline_flow_height_within(
        &self,
        controls: &[Control],
        cell_width_hu: Option<u32>,
    ) -> f64 {
        controls
            .iter()
            .map(|ctrl| {
                crate::renderer::float_placement::cell_flow_object_common_within(
                    ctrl,
                    cell_width_hu,
                )
                // [hwpx-cowork] 2026-12-02 차지 상자(위/아래 캡션 포함) — 측정과 같은 값.
                .map_or(0.0, |common| self.non_inline_control_flow_height_of(ctrl, common))
            })
            .fold(0.0, f64::max)
    }

    /// 빈 호스트의 그림·캡션은 행 컷 장부가 이미 한 번 예약한 문단 전진을 쓴다.
    /// 호스트 줄과 개체 band가 같은 조각에 모두 있을 때만 그 문단을 닫는다.
    /// 그림만 이월된 조각이나 떨어져 예약된 유닛은 별도의 소유 경로를 유지한다.
    pub(super) fn cell_picture_host_flow_advance(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        cut: Option<(usize, usize)>,
        para_index: usize,
    ) -> Option<f64> {
        crate::renderer::float_placement::reflow_picture_host_advance(
            cell.paragraphs.get(para_index)?,
            self.dpi,
        )?;
        let units = self.cell_units(cell, table, styles);
        let first = units.iter().position(|unit| unit.para_idx == para_index)?;
        let last = units.iter().rposition(|unit| unit.para_idx == para_index)?;
        let (start, end) = cut.unwrap_or((0, units.len()));
        let paragraph_units = &units[first..=last];
        if start > first
            || end <= last
            || paragraph_units.iter().any(|unit| {
                unit.para_idx != para_index || !unit.height.is_finite() || unit.height < 0.0
            })
        {
            return None;
        }
        // 문단 앞뒤 간격과 호스트 줄의 겹친 몫도 같은 장부에 이미 들어 있다.
        // 캡션 높이를 버린 generic 그림 높이에 호스트 줄을 다시 더하지 않는다.
        let advance = paragraph_units.iter().map(|unit| unit.height).sum::<f64>();
        (advance > 0.0).then_some(advance)
    }

    pub(crate) fn paragraph_cell_non_inline_controls_flow_height(
        &self,
        controls: &[Control],
    ) -> f64 {
        let (top_and_bottom_h, other_h) =
            self.paragraph_cell_non_inline_control_flow_parts(controls, None);
        top_and_bottom_h + other_h
    }

    fn paragraph_cell_non_inline_control_flow_parts(
        &self,
        controls: &[Control],
        cell_width_hu: Option<u32>,
    ) -> (f64, f64) {
        let mut top_and_bottom_h = 0.0f64;
        let mut other_h = 0.0f64;
        for ctrl in controls {
            // [hwpx-cowork] 2026-11-10 S1: 자리차지 수식도 칸 유닛 원장의 띠(`cell_flow_object_common`).
            let Some(common) = crate::renderer::float_placement::cell_flow_object_common(ctrl)
            else {
                continue;
            };
            // [hwpx-cowork] 2026-11-10 S1: 칸 밖에서 시작하는 자리차지 개체는 띠가 없다
            // (`float_placement::cell_float_starts_beyond_cell`, 한/글 2022 h-offset-70000 = 개체 없는 칸).
            if matches!(common.text_wrap, TextWrap::TopAndBottom)
                && cell_width_hu.is_some_and(|width| {
                    crate::renderer::float_placement::cell_float_starts_beyond_cell(common, width)
                })
            {
                continue;
            }
            if common.treat_as_char {
                continue;
            }
            if matches!(common.text_wrap, TextWrap::TopAndBottom) {
                // [hwpx-cowork] 2026-12-02 차지 상자(위/아래 캡션 포함) — 측정과 같은 값.
                top_and_bottom_h =
                    top_and_bottom_h.max(self.non_inline_control_flow_height_of(ctrl, common));
            } else {
                other_h += self.cell_non_inline_control_flow_height(common);
            }
        }
        (top_and_bottom_h, other_h)
    }

    /// 텍스트 없는 legacy HWP5 host 문단에 수평으로 나란히 놓인 Square/Tight/Through
    /// 개체들의 vertical flow band. 일반 경로는 control 높이를 합산한다. 여기서는
    /// 모든 개체가 paragraph-relative offset이고 interval이 공통으로
    /// 겹친다는 좁은 증거가 있을 때만, paragraph origin부터 가장 먼 bottom까지의
    /// physical band를 반환한다. 서로 다른 세로 band는 `None`으로 돌린다.
    /// 정상 저장본에도 음수 오프셋이 있으므로 저장 줄의 존재만으로 띠를 해체하지 않는다.
    /// 띠 판정에는 signed offset을, 요구 높이에는 기존 셀 측정의 visual bottom을 쓴다.
    fn paragraph_parallel_other_non_inline_flow_band_height(
        &self,
        controls: &[Control],
    ) -> Option<f64> {
        crate::renderer::float_placement::parallel_cell_float_band_height(controls, self.dpi)
    }

    /// 문단의 TopAndBottom 셀-flow 그림/도형 control 범위. atomic unit 에 붙여
    /// 쪽을 걸친 셀 조각에서 같은 그림을 한 번만 emit 한다 (#4468).
    fn paragraph_cell_top_and_bottom_control_range(
        &self,
        controls: &[Control],
    ) -> Option<(usize, usize)> {
        let mut first = None;
        let mut last = None;
        for (control_idx, control) in controls.iter().enumerate() {
            // [hwpx-cowork] 2026-11-10 S1: 자리차지 수식도 띠 유닛의 주인(`cell_flow_object_common`).
            let Some(common) = crate::renderer::float_placement::cell_flow_object_common(control)
            else {
                continue;
            };
            if common.treat_as_char || !matches!(common.text_wrap, TextWrap::TopAndBottom) {
                continue;
            }
            if self.non_inline_control_flow_height(common) <= 0.5 {
                continue;
            }
            first.get_or_insert(control_idx);
            last = Some(control_idx);
        }
        first.zip(last)
    }

    /// Square/Tight/Through cell-flow의 control별 높이. 기존 aggregate 높이 계산과 같은
    /// contract를 유지하되, 16px fragment unit이 어떤 source control에 해당하는지 복원한다.
    fn paragraph_cell_other_non_inline_control_heights(
        &self,
        controls: &[Control],
    ) -> Vec<(usize, f64)> {
        controls
            .iter()
            .enumerate()
            .filter_map(|(control_idx, control)| {
                // [hwpx-cowork] 2026-11-10 b4: 어울림 수식도 같은 채움 유닛의 주인(`cell_flow_object_common`).
                let common = crate::renderer::float_placement::cell_flow_object_common(control)?;
                if common.treat_as_char || matches!(common.text_wrap, TextWrap::TopAndBottom) {
                    return None;
                }
                let height = self.cell_non_inline_control_flow_height(common);
                (height > 0.5).then_some((control_idx, height))
            })
            .collect()
    }

    fn cell_has_top_and_bottom_non_inline_flow(&self, cell: &crate::model::table::Cell) -> bool {
        // [hwpx-cowork] 2026-11-10 S1: 칸 밖에서 시작하는 개체는 띠가 아니다(`cell_float_starts_beyond_cell`).
        cell.paragraphs.iter().any(|para| {
            self.paragraph_top_and_bottom_non_inline_flow_height_within(
                &para.controls,
                Some(cell.width),
            ) > 0.5
        })
    }

    pub(crate) fn calc_non_inline_controls_flow_height(&self, paragraphs: &[Paragraph]) -> f64 {
        paragraphs
            .iter()
            .map(|p| {
                crate::renderer::float_placement::paragraph_picture_band(p, self.dpi).map_or_else(
                    || self.paragraph_top_and_bottom_non_inline_flow_height(&p.controls),
                    |band| band.height,
                )
            })
            .sum()
    }

    /// 셀 세로 정렬 기준 콘텐츠 높이에 들어가는 비-flow 개체의 시각 bottom.
    ///
    /// [Issue #5593] 글 앞으로(`InFrontOfText`)·글 뒤로(`BehindText`) 개체도 포함한다.
    /// 이 둘은 줄 흐름을 밀지 않으므로 저장 LINE_SEG 에도 흡수되지 않는다 — 종전처럼
    /// 빼 두면 세로 가운데 정렬 셀이 **글자 줄 높이만으로** 중앙을 잡아, 줄보다 큰
    /// 개체(바코드·도장)가 줄 위치에 그려지며 칸 아래로 밀려난다(00425: 칸 85.0px,
    /// 줄 16.0px, 그림 77.5px → 칸 밖 27px).
    ///
    /// `TopAndBottom` 은 여기서 제외한 채로 둔다. 그 개체는 줄을 실제로 밀어 한컴이
    /// 저장 vpos 에 흡수하므로(#1486 악보 셀), 여기서 다시 세면 이중 계상이 된다.
    ///
    /// [hwpx-cowork] 2026-12-22 ups093b: 세로 기준이 쪽·종이인 개체는 칸이 아니라 쪽 좌표에 놓이므로(`nested_float_escapes_to_page`)
    /// 칸 높이에 세지 않는다 — 한/글 2022 개체 기록 pk40991 paper_front·paper_square(칸 1765 안 종이 기준 사각형 12000): 바깥 표 65745
    /// = 선언 그대로, 한 쪽. 종전에는 그 칸이 12285 로 커져 마지막 행이 다음 쪽으로 넘어갔다.
    fn cell_wrap_object_visual_bottom(&self, common: &CommonObjAttr) -> f64 {
        if common.treat_as_char || crate::renderer::float_placement::nested_float_escapes_to_page(common) {
            return 0.0;
        }
        if !matches!(
            common.text_wrap,
            TextWrap::Square
                | TextWrap::Tight
                | TextWrap::Through
                | TextWrap::InFrontOfText
                | TextWrap::BehindText
        ) {
            return 0.0;
        }

        let object_height = hwpunit_to_px(common.height as i32, self.dpi);
        let top_offset = if matches!(common.vert_rel_to, VertRelTo::Para) {
            hwpunit_to_px(
                crate::renderer::float_placement::cell_wrap_vertical_offset_hu(common),
                self.dpi,
            )
        } else {
            0.0
        };
        top_offset + object_height
    }

    pub(crate) fn calc_cell_wrap_objects_bottom_height(
        &self,
        paragraphs: &[Paragraph],
        styles: &ResolvedStyleSet,
    ) -> f64 {
        let saved_picture_extent =
            crate::renderer::float_placement::stored_cell_flow_picture_extent_hu(
                paragraphs,
                !self.profile.get().session_edited()
                    && (self.profile.get().hwp5_stored_pagination_layout()
                        || self.profile.get().hwpx_stored_layout()),
            )
            .map(|hu| hwpunit_to_px(hu, self.dpi))
            .unwrap_or(0.0);
        // [Task #2226] TopAndBottom flow 개체 보유 문단의 para_top 은 사다리 기반
        // 문단 시작 — height_measurer::cell_wrap_objects_bottom_height 와 동일 정정.
        let mut prev_extent = 0.0f64;
        paragraphs
            .iter()
            .enumerate()
            .map(|(pi, p)| {
                let first_vpos = p
                    .line_segs
                    .first()
                    .map(|s| hwpunit_to_px(s.vertical_pos, self.dpi))
                    .unwrap_or(0.0);
                // 개체가 문단 시작~줄 상단 구간을 채우는 배치(줄이 개체 아래로
                // 밀림)면 first_vpos 는 문단 시작이 아니다 — 기하 판정으로 전환.
                let probe_object_bottom = p
                    .controls
                    .iter()
                    .map(|ctrl| match ctrl {
                        Control::Picture(pic) => self.cell_wrap_object_visual_bottom(&pic.common),
                        Control::Shape(shape) => {
                            self.cell_wrap_object_visual_bottom(shape.common())
                        }
                        _ => 0.0,
                    })
                    .fold(0.0f64, f64::max);
                let objects_above_line = probe_object_bottom > 0.0
                    && prev_extent + probe_object_bottom <= first_vpos + 0.5;
                let before = crate::renderer::cell_paragraph_spacing::paragraph_before(
                    p,
                    pi,
                    styles
                        .para_styles
                        .get(p.para_shape_id as usize)
                        .map_or(0.0, |s| s.spacing_before),
                    self.dpi,
                );
                let para_top = if objects_above_line {
                    prev_extent
                } else {
                    before.stored_anchor_top(first_vpos)
                };
                let para_extent = p
                    .line_segs
                    .iter()
                    .map(|s| {
                        hwpunit_to_px(
                            s.vertical_pos.saturating_add(s.line_height.max(0)),
                            self.dpi,
                        )
                    })
                    .fold(prev_extent, f64::max);
                prev_extent = para_extent;
                let object_bottom = p
                    .controls
                    .iter()
                    .map(|ctrl| match ctrl {
                        Control::Picture(pic) => self.cell_wrap_object_visual_bottom(&pic.common),
                        Control::Shape(shape) => {
                            self.cell_wrap_object_visual_bottom(shape.common())
                        }
                        _ => 0.0,
                    })
                    .fold(0.0f64, f64::max);
                let object_bottom =
                    crate::renderer::float_placement::parallel_cell_picture_band_height(
                        p, self.dpi,
                    )
                    .unwrap_or(object_bottom);
                // 겹침 허용 안 함으로 쌓인 그림은 맨 아래 그림까지가 개체 범위다.
                let object_bottom =
                    crate::renderer::float_placement::cell_paragraph_no_overlap_square_stack(
                        paragraphs, pi, self.dpi,
                    )
                    .map_or(object_bottom, |stack| object_bottom.max(stack.bottom));
                if object_bottom > 0.0 {
                    para_top + object_bottom
                } else {
                    0.0
                }
            })
            .fold(saved_picture_extent, f64::max)
    }

    /// A stored object row owns its character border and adjacent spaces.
    /// Visible text on another row is irrelevant; mixed visible text/object
    /// rows remain with their line owner and are not decorated a second time.
    pub(super) fn standalone_table_char_border_fill(
        para: Option<&Paragraph>,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> TableCharBorder {
        let Some(para) = para else {
            return TableCharBorder::default();
        };
        if !table.common.treat_as_char
            || para
                .controls
                .iter()
                .filter(|c| {
                    matches!(
                        c,
                        Control::Table(_)
                            | Control::Picture(_)
                            | Control::Shape(_)
                            | Control::Equation(_)
                    )
                })
                .count()
                != 1
        {
            return TableCharBorder::default();
        }
        let Some(ci) = para
            .controls
            .iter()
            .position(|c| matches!(c, Control::Table(_)))
        else {
            return TableCharBorder::default();
        };
        // The object owns the style at its raw control slot. The next visible
        // character can start a different run after the eight-unit control.
        let char_id = para.control_utf16_positions().get(ci).and_then(|raw| {
            para.char_shapes
                .iter()
                .rev()
                .find(|shape| shape.start_pos <= *raw)
                .or_else(|| para.char_shapes.first())
                .map(|shape| shape.char_shape_id)
        });
        let fill_id = char_id
            .and_then(|id| styles.char_styles.get(id as usize))
            .filter(|style| {
                style.border_fill_id > 0
                    && styles
                        .border_styles
                        .get(usize::from(style.border_fill_id) - 1)
                        .is_some_and(|border| {
                            border.borders.iter().any(|edge| {
                                edge.line_type != crate::model::style::BorderLineType::None
                            })
                        })
            })
            .map_or(0, |style| style.border_fill_id);
        if fill_id == 0 {
            return TableCharBorder::default();
        }
        let mut border = TableCharBorder {
            fill_id,
            ..Default::default()
        };
        // The stored/composed row owns the decoration. Text on another row of
        // the same paragraph must not suppress the table's character border.
        let composed = crate::renderer::composer::compose_paragraph_in_context(para, styles);
        let Some(line) =
            super::control_line_seg_index(para, ci).and_then(|line| composed.lines.get(line))
        else {
            // No saved row: preserve the standalone-object contract. A raw
            // control or U+FFFC is an object marker, not visible paragraph text.
            return if para
                .text
                .chars()
                .all(|ch| ch <= '\u{001f}' || ch == '\u{fffc}' || ch.is_whitespace())
            {
                border
            } else {
                TableCharBorder::default()
            };
        };
        if line
            .runs
            .iter()
            .flat_map(|run| run.text.chars())
            .any(|ch| ch > '\u{001f}' && ch != '\u{fffc}' && !ch.is_whitespace())
        {
            // Mixed visible text/object rows are painted by their line owner.
            return TableCharBorder::default();
        }
        let position = para.control_text_positions()[ci];
        let mut index = line.char_start;
        let mut before = Vec::new();
        let mut after = Vec::new();
        for run in &line.runs {
            let matching_border = styles
                .char_styles
                .get(run.char_style_id as usize)
                .is_some_and(|style| style.border_fill_id == fill_id);
            for ch in run.text.chars() {
                if ch != '\u{fffc}' && ch > '\u{001f}' {
                    let width = (matching_border && ch == ' ').then(|| {
                        super::estimate_text_width_unrounded(" ", &run.text_style(styles))
                    });
                    if index < position {
                        before.push(width);
                    } else {
                        after.push(width);
                    }
                }
                index += 1;
            }
        }
        // A differently decorated space breaks the run; do not bridge it to
        // a later space just because that later run has the same border ID.
        border.before = before.into_iter().rev().map_while(|width| width).sum();
        border.after = after.into_iter().map_while(|width| width).sum();
        border
    }

    fn paint_standalone_table_char_border(
        &self,
        tree: &mut PageLayoutContext,
        node: &mut RenderNode,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        border: TableCharBorder,
        bounds: BoundingBox,
    ) {
        let Some(style) = styles.border_styles.get(usize::from(border.fill_id) - 1) else {
            return;
        };
        // Hancom 2020 independent PDFs: vertical character-decoration margins
        // have a 2.5 mm floor (708 HWPUNIT). 700/800 HU and one/both-side
        // 1000/2000 HU controls distinguish this from a fixed bottom offset.
        // See tests/fixtures/pr7200_hancom_recomposed/README.md. This is a paint
        // contract, not the physical outer margin used by table layout.
        const MIN_DECORATION_MARGIN_HU: i32 = 708;
        let top = i32::from(table.outer_margin_top);
        let bottom = i32::from(table.outer_margin_bottom);
        let y = bounds.y - hwpunit_to_px(top, self.dpi);
        let height = bounds.height
            + hwpunit_to_px(
                top.max(MIN_DECORATION_MARGIN_HU) + bottom.max(MIN_DECORATION_MARGIN_HU),
                self.dpi,
            );
        let x = bounds.x - border.before;
        let right = bounds.x + bounds.width + border.after;
        for (index, x1, y1, x2, y2) in [
            (0, x, y, x, y + height),
            (1, right, y, right, y + height),
            (2, x, y, right, y),
            (3, x, y + height, right, y + height),
        ] {
            node.children
                .extend(super::border_rendering::create_border_line_nodes(
                    tree,
                    &style.borders[index],
                    x1,
                    y1,
                    x2,
                    y2,
                ));
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn layout_table(
        &self,
        tree: &mut PageLayoutContext,
        col_node: &mut RenderNode,
        table: &crate::model::table::Table,
        section_index: usize,
        styles: &ResolvedStyleSet,
        outline_numbering_id: u16,
        col_area: &LayoutRect,
        y_start: f64,
        bin_data_content: &[BinDataContent],
        measured_table: Option<&MeasuredTable>,
        depth: usize,
        table_meta: Option<(usize, usize)>,
        host_alignment: Alignment,
        enclosing_cell_ctx: Option<CellContext>,
        host_margin_left: f64,
        host_margin_right: f64,
        inline_x_override: Option<f64>,
        nested_split: Option<&NestedTableSplit>,
        para_y: Option<f64>,
        outer_host_stored_vpos_hu: Option<i32>,
        allow_para_top_bleed: bool,
        clamp_header_negative_para_offset: bool,
        physical_outer_box_paint_inset_px: f64,
        resolved_table_origin: Option<(Option<f64>, f64)>,
        host_char_border_fill_id: TableCharBorder,
    ) -> f64 {
        // [hwpx-cowork] 2026-12-23 새 길로 짠 본문 글자처럼 표는 그 기록을 그대로 그린다. 본문 단을 그리는 중이 아니거나 옛 길이면 상태도 마디 번호도
        // 건드리지 않고 아래로 간다.
        if let Some(at) = table_meta.filter(|_| depth == 0 && enclosing_cell_ctx.is_none() && nested_split.is_none()) {
            let decorate = |tree: &mut PageLayoutContext, node: &mut RenderNode, bounds: BoundingBox| {
                self.paint_standalone_table_char_border(tree, node, table, styles, host_char_border_fill_id, bounds);
            };
            let host = super::record_paint::PieceHost {
                section: section_index,
                at: Some(at),
                cell_ctx: None,
                styles,
                bins: bin_data_content,
                outline_numbering_id,
                body_top: self.is_body_flow_col_area(col_area).then_some(col_area.y),
                decorate: (host_char_border_fill_id.fill_id > 0).then_some(&decorate),
            };
            let place = super::record_paint::WholeAt {
                area: col_area,
                y: y_start,
                inline_x: inline_x_override,
                resolved: resolved_table_origin,
                align: host_alignment,
                host_margins: (host_margin_left, host_margin_right),
            };
            if let Some(bottom) = self.paint_body_table(tree, col_node, table, &host, &place) {
                return bottom;
            }
        }
        // [hwpx-cowork] 2026-12-24 새 길의 측정은 옛 그리기가 읽지 않는다 — 칸마다의 줄이 없고, 여기까지 왔으면 앞 표의 것이다. 스스로 잰다.
        let measured_table = measured_table.filter(|measured| !measured.is_record());
        // [hwpx-cowork] 2026-11-04 칸 안 개체의 INSIDE/OUTSIDE 는 쪽 홀짝으로 뒤집지 않는다(float_placement).
        let _table_depth_scope = crate::renderer::float_placement::table_layout_depth_scope();
        let _rows = self.table_rows_scope(table);
        let _host = self.reflow_block_host_scope(
            depth == 0 && enclosing_cell_ctx.is_none(),
            col_area.x + host_margin_left,
            y_start,
        );
        self.layout_table_with_wrapper_margin(
            tree,
            col_node,
            table,
            section_index,
            styles,
            outline_numbering_id,
            col_area,
            y_start,
            bin_data_content,
            measured_table,
            depth,
            table_meta,
            host_alignment,
            enclosing_cell_ctx,
            host_margin_left,
            host_margin_right,
            inline_x_override,
            nested_split,
            para_y,
            outer_host_stored_vpos_hu,
            allow_para_top_bleed,
            clamp_header_negative_para_offset,
            physical_outer_box_paint_inset_px,
            resolved_table_origin,
            host_char_border_fill_id,
            false,
            None,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn layout_table_with_wrapper_margin(
        &self,
        tree: &mut PageLayoutContext,
        col_node: &mut RenderNode,
        table: &crate::model::table::Table,
        section_index: usize,
        styles: &ResolvedStyleSet,
        outline_numbering_id: u16,
        col_area: &LayoutRect,
        y_start: f64,
        bin_data_content: &[BinDataContent],
        measured_table: Option<&MeasuredTable>,
        depth: usize,
        table_meta: Option<(usize, usize)>,
        host_alignment: Alignment,
        enclosing_cell_ctx: Option<CellContext>,
        host_margin_left: f64,
        host_margin_right: f64,
        inline_x_override: Option<f64>,
        nested_split: Option<&NestedTableSplit>,
        para_y: Option<f64>,
        outer_host_stored_vpos_hu: Option<i32>,
        allow_para_top_bleed: bool,
        clamp_header_negative_para_offset: bool,
        physical_outer_box_paint_inset_px: f64,
        resolved_table_origin: Option<(Option<f64>, f64)>,
        host_char_border_fill_id: TableCharBorder,
        wrapper_margin_already_applied: bool,
        // 펼친 투명 래퍼 대신 그리는 표의 셀 내용 주소 기준. 그 밖에는 None이다.
        unwrapped_cell_ctx: Option<CellContext>,
    ) -> f64 {
        // [hwpx-cowork] 2026-11-04 중첩 자리(표 칸·머리말·꼬리말·각주) 표도 본문처럼 측정기
        // (`HeightMeasurer`)의 행 높이로 그린다. 측정 없이 오던 대체 셈은 안 여백·칸 여백 위아래를
        // '비정상 여백' 가드로 줄여(inMargin 1000: 한/글 5100, 엔진 3218) 측정과 그리기가 갈렸다.
        // 쪽에 걸친 조각(nested_split)은 부른 쪽이 행을 이미 나눴으므로 종전 셈을 쓴다.
        let caller_supplied_measurement = measured_table.is_some();
        let owned_measured_table;
        let measured_table = match measured_table {
            Some(mt) => Some(mt),
            None if nested_split.is_none() => {
                owned_measured_table = self.measure_table_for_layout(table, styles, depth);
                Some(&owned_measured_table)
            }
            None => None,
        };
        // [#6929] 진입 시점의 단 상태 — 이후 이 함수가 자식을 붙이므로 먼저 찍어 둔다.
        let column_is_empty_on_entry = col_node.children.is_empty();
        // 확정된 자식 원점으로 배치하면서 가용 높이만 이전 흐름 원점에서 재면,
        // 이미 들어가는 온전한 마지막 행에도 가짜 컷이 생긴다. 같은 부모 하단과
        // 확정 원점으로 viewport를 구성해 행 수용과 실제 배치가 함께 소비한다.
        // 명시적인 소스 컷은 자체 이어받기 viewport를 소유한다.
        let resolved_nested_area = resolved_table_origin
            .filter(|_| depth > 0 && nested_split.is_none())
            .map(|(_, top)| LayoutRect {
                x: col_area.x,
                y: top,
                width: col_area.width,
                height: (col_area.y + col_area.height - top).max(0.0),
            });
        let col_area = resolved_nested_area.as_ref().unwrap_or(col_area);
        // 중첩 표도 최상위 측정과 같은 부모 행/외부 자식 분리를 소비한다.
        let reflow_measured = measured_table
            .is_none()
            .then(|| self.measured_reflow_block_table(table, styles))
            .flatten();
        let measured_table = measured_table.or(reflow_measured.as_deref());
        if table.cells.is_empty() {
            if depth == 0 {
                return y_start;
            } else {
                return 0.0;
            }
        }
        // 1x1 래퍼 표 감지: 외곽 표를 무시하고 내부 표를 직접 렌더링.
        // (Task #688) 셀 paragraphs 가 2개 이상이면 첫 nested 표만 unwrap 시 나머지
        // paragraph 의 nested 표가 누락되므로 paragraphs.len() == 1 가드를 둔다.
        // 정렬 마커는 허용하되 배치 소유자가 여러 개면 외곽 셀을 유지한다.
        // 측정·whole·partial 경로는 같은 단일 자식 계약을 사용한다.
        if host_char_border_fill_id.fill_id == 0
            // [hwpx-cowork] X2 flow0: 본문에 놓인 래퍼의 물리 상자는 안쪽 표와 별도다.
            && self.fixed_cell_rowbreak_table.get() != Some(table as *const _ as usize)
            && table.row_count == 1
            && table.col_count == 1
            && table.cells.len() == 1
            && !crate::renderer::height_measurer::wrapper_owns_paint_or_horizontal_frame(
                table, styles,
            )
        {
            let cell = &table.cells[0];
            if cell.paragraphs.len() == 1 {
                let p = &cell.paragraphs[0];
                let has_visible_text = p
                    .text
                    .chars()
                    .any(|ch| !ch.is_whitespace() && ch != '\r' && ch != '\n');
                if !has_visible_text {
                    if let Some(nested) =
                        crate::renderer::height_measurer::sole_nested_table_in_paragraph(p).filter(
                            |nested| {
                                crate::renderer::height_measurer::unrestricted_wrapper_frame(
                                    table, nested, self.dpi,
                                )
                                .is_some()
                                    || !single_table_wrapper_has_vertical_alignment_space(
                                        table, nested,
                                    )
                            },
                        )
                    {
                        // [hwpx-cowork] 2026-11-05 물리 외곽의 최소 높이는 펼친 자식 행에 없으므로
                        // 원점·외곽선·뒤 흐름이 같은 외곽 측정을 소비한다. 한/글: 자식 2000HU가
                        // 든 1×1 칸 최소 높이 10000HU → host 줄 10000, 뒤 문단 11620.
                        // 외부 측정은 분할용 자식 행일 수 있다. 내부에서 얻은 물리 측정은 재사용한다.
                        let physical_wrapper_height = if table.common.hwpx_size_rule && nested_split.is_none() {
                            let physical_measurement;
                            let mt = match (caller_supplied_measurement, measured_table) {
                                (false, Some(mt)) => mt,
                                _ => {
                                    physical_measurement = self.measure_table_for_layout(table, styles, depth);
                                    &physical_measurement
                                }
                            };
                            Some(self.resolve_row_heights(table, 1, 1, Some(mt), styles, true).iter().sum::<f64>())
                        } else {
                            None
                        };
                        // [Task #1658 v3] 외곽 1×1 래퍼가 페이지/용지 앵커 자리차지
                        // (절대배치) 표면, unwrap 이 외곽의 절대 y 를 소실시키고 내부 표를
                        // flow 커서(y_start)에 렌더하던 결함 교정 — 외곽 표 속성으로 절대
                        // y 를 계산해 내부 표 시작점으로 사용한다 (하단 고정 결재/서명 틀이
                        // 본문 상단에 그려지던 문제, #1653 RCA 패턴 B).
                        // [hwpx-cowork] 호출자가 원점을 확정했으면(영역 틀 개체) 다시 풀지 않는다.
                        let y_start = if let Some((_, top)) = resolved_table_origin {
                            top
                        } else if depth == 0
                            && !table.common.treat_as_char
                            && matches!(
                                table.common.text_wrap,
                                crate::model::shape::TextWrap::TopAndBottom
                            )
                            && matches!(
                                table.common.vert_rel_to,
                                crate::model::shape::VertRelTo::Page
                                    | crate::model::shape::VertRelTo::Paper
                            ) {
                            let outer_h = hwpunit_to_px(
                                crate::renderer::float_placement::signed_hwpunit(
                                    table.common.height,
                                )
                                .max(0),
                                self.dpi,
                            );
                            // [Issue #1858] valign=Bottom 하단앵커는 한컴이 **실측
                            // 내용 높이**로 박스 하단을 anchor 하단에 밀착시킨다.
                            // 선언높이(common.height)가 실측보다 크면(stale) 선언
                            // 기준 top 이 위로 떠서 결재/발신명의 코퍼스 전반이
                            // −30.5pt 상향(36389312 계열, 18건 중 13건 동일 상수).
                            // MeasuredTable(캡션 제외 행높이 합) 사용, 부재 시 선언 유지.
                            let effective_h = if matches!(
                                table.common.layout_vert_align(),
                                crate::model::shape::VertAlign::Bottom
                                    | crate::model::shape::VertAlign::Outside
                            ) {
                                physical_wrapper_height.or_else(|| measured_table
                                    .map(|mt| (mt.total_height - mt.caption_height).max(0.0))
                                    .filter(|h| *h > 0.0))
                                    .unwrap_or(outer_h)
                            } else {
                                outer_h
                            };
                            self.compute_table_y_position(
                                table,
                                effective_h,
                                y_start,
                                col_area,
                                depth,
                                0.0,
                                0.0,
                                para_y,
                                outer_host_stored_vpos_hu,
                                allow_para_top_bleed,
                                column_is_empty_on_entry,
                            )
                        } else {
                            y_start
                        };
                        // [hwpx-cowork] 칸 안 떠 있는 1×1 상자(래퍼)를 펼칠 때도 상자 자신의 자리(칸 그릇 규칙의
                        // 가로 원점, 쪽·종이 기준이면 쪽 좌표)를 안쪽 표가 물려받는다. 종전에는 칸 글 영역
                        // 왼끝에 붙어 가운데·오른쪽 정렬·오프셋·쪽 기준이 사라졌다(회귀 시험 cell wrapper).
                        let nested_float_wrapper = depth > 0
                            && !table.common.treat_as_char
                            && inline_x_override.is_none()
                            && self.nested_float_frame.get().is_some();
                        let y_start = if nested_float_wrapper {
                            resolved_table_origin.map_or(y_start, |(_, y)| y)
                        } else {
                            y_start
                        };
                        // [Task: nested-table-border] 자료 박스 외곽 테두리 추가:
                        // 외부 1x1 표가 wrapper 라도 padding + border_fill 에 테두리선이
                        // 정의된 경우 (자료 박스 외곽), 외곽 4개 라인을 별도 추가하여 시각 정합.
                        // 외곽 박스의 size 는 nested layout 의 실제 결과 (y_end - y_start) 와
                        // nested 표의 측정 width 를 사용하여 내부 표 영역과 정확히 정합.
                        // (exam_social.hwp pi=15 4번 자료 박스: 외부 1x1 padding=(850,850,850,850)
                        //  border_fill_id=6, 내부 6x3 대화체 셀.)
                        let outer_y = y_start;
                        let outer_border_meta = if depth == 0 {
                            let has_outer_padding = cell.padding.left != 0
                                || cell.padding.right != 0
                                || cell.padding.top != 0
                                || cell.padding.bottom != 0;
                            if has_outer_padding {
                                // border_fill_id 는 1-based(borderFillIDRef), border_styles 는
                                // 0-based Vec 이므로 -1 변환한다. (일반 셀/표/zone lookup 과 동일)
                                if let Some(bs) = styles
                                    .border_styles
                                    .get((cell.border_fill_id as usize).saturating_sub(1))
                                {
                                    let any_border = bs.borders.iter().any(|b| {
                                        b.line_type != crate::model::style::BorderLineType::None
                                    });
                                    if any_border {
                                        Some(bs.borders)
                                    } else {
                                        None
                                    }
                                } else {
                                    None
                                }
                            } else {
                                None
                            }
                        } else {
                            None
                        };

                        // [#6621] 상자를 unwrap 해도 상자 셀의 안 여백은 남는다. 한/글은 안쪽 표를
                        // 여백만큼 안쪽(+pad_l, +pad_t)에 놓고, 상자 테두리는 바깥 표 선언 폭과
                        // "안쪽 표 높이 + 상하 여백"으로 그리며, 뒤 흐름도 아래 여백만큼 더 내려간다.
                        // exam_social 1쪽 pi=15 실측: 여백 850HU=11.3px, 안쪽 표·그림 5장이
                        // (+11.3, +11.3), 상자 높이 +22.7px. 여백 0 이면 종전과 같다.
                        let (pad_l, pad_r, _, _) =
                            self.resolve_cell_padding_for_context(cell, table);
                        // nested 표 위치/size 미리 결정 (nested layout 의 위치 결정 logic 동일)
                        let pw_now = self.current_paper_width.get();
                        let paper_w = if pw_now > 0.0 { Some(pw_now) } else { None };
                        let nested_w = hwpunit_to_px(nested.common.width as i32, self.dpi)
                            * self.render_table_width_scale(nested);
                        let outer_w_declared = hwpunit_to_px(table.common.width as i32, self.dpi)
                            * self.render_table_width_scale(table);
                        let outer_w_for_box = if outer_w_declared > 0.5 {
                            outer_w_declared
                        } else {
                            nested_w + pad_l + pad_r
                        };
                        // [#7063] 상자 테두리는 공통 원점 계산에서 여백을 받는다.
                        // 안쪽 표의 기준 영역에도 같은 몫을 전달하되, 부모가 이미
                        // 적용했다면 다시 더하지 않는다. 아래 inner_area에는 자식의
                        // 여백도 포함하므로 재귀 호출은 그 소유 사실을 넘긴다.
                        // 테두리와 자식의 여백을 따로 재가산하면 #6643이 회귀한다.
                        let wrapper_left_inset = if !wrapper_margin_already_applied
                            && depth == 0
                            && inline_x_override.is_none()
                        {
                            topbottom_float_outer_margin_left_hu(table)
                                .map(|hu| hwpunit_to_px(hu, self.dpi))
                                .unwrap_or(0.0)
                        } else {
                            0.0
                        };
                        // 칸 안(depth>0) 확정 원점은 음수 오프셋을 그대로 실은 것이라 같은 보정을
                        // 받는다. depth 0 확정 원점(영역 틀 개체)은 이미 음수를 0 으로 본 값이다.
                        let outer_x_for_box = resolved_table_origin
                            .and_then(|(left, _)| left)
                            .map(|x| {
                                if depth > 0 {
                                    x + wrapper_negative_offset_correction(table, self.dpi)
                                } else {
                                    x
                                }
                            })
                            .unwrap_or_else(|| {
                                self.compute_table_x_position(
                                    table,
                                    outer_w_for_box,
                                    col_area,
                                    depth,
                                    host_alignment,
                                    host_margin_left,
                                    host_margin_right,
                                    inline_x_override,
                                    wrapper_margin_already_applied,
                                    paper_w,
                                ) + wrapper_negative_offset_correction(table, self.dpi)
                            });
                        // [#6648] 안쪽 표의 바깥 여백도 셀 안 여백 안쪽에 그대로 남는다. 아래
                        // `layout_table` 호출은 상자와 같은 depth(본문이면 0)·inline 위치로 안쪽
                        // 표를 놓아 `compute_table_y_position` 의 중첩 표 분기(om_top)와
                        // `physical_outer_box_paint_inset`(om_left)을 타지 않으므로 여기서 더한다.
                        // k-water 17쪽 실측: 셀 pad (510,510,141,141) + 안쪽 표 om 141 → 한/글 점선은
                        // 실선에서 (8.7, 3.8) 안쪽 (90.6, 587.0); om 없이는 (88.7, 585.2).
                        let om_l = hwpunit_to_px(nested.outer_margin_left as i32, self.dpi);
                        let om_r = hwpunit_to_px(nested.outer_margin_right as i32, self.dpi);
                        // 안쪽 표가 여백을 뺀 내용 상자보다 조금 넓게 저장된 문서(exam_social:
                        // 1.4px)는 한/글처럼 오른쪽 여백으로 흘러넘기고 축소하지 않는다.
                        // [hwpx-cowork] 안쪽 표는 바깥 상자의 실제 원점(정렬·오프셋·기준 반영)
                        // 안에 놓인다. 종전 `col_area.x + 여백` 은 바깥 상자가 왼쪽·오프셋 0 일
                        // 때만 맞아, 가운데·오른쪽·종이 기준·오프셋 상자에서 안쪽 표만 단 왼쪽에
                        // 남았다(조판 회귀 A wrapper: 본문·머리말·바탕쪽 모두). 바깥 원점에는
                        // 위 `wrapper_left_inset`(바깥 왼여백)이 이미 들어 있다.
                        let _ = wrapper_left_inset;
                        let inner_area = LayoutRect {
                            x: outer_x_for_box + pad_l + om_l,
                            y: col_area.y,
                            width: (col_area.width - pad_l - pad_r - om_l - om_r).max(nested_w),
                            height: col_area.height,
                        };
                        let wrapper_frame =
                            crate::renderer::height_measurer::TableWrapperVerticalFrame::new(
                                table,
                                nested,
                                self.dpi,
                                self.profile.get().hwp5_stored_pagination_layout(),
                            );
                        let inner_y_start = y_start + wrapper_frame.child_top;
                        // 흐름 제한이 없는 자식은 셀 여백이 아닌 부모의 확정 원점을 참조한다.
                        // 가로·세로 오프셋을 한 번 적용한 결과를 재귀 배치에도 전달한다.
                        let independent_child_origin = wrapper_frame.unrestricted().then(|| {
                            (
                                Some(
                                    outer_x_for_box
                                        + hwpunit_to_px(
                                            signed_hwpunit(nested.common.horizontal_offset),
                                            self.dpi,
                                        ),
                                ),
                                inner_y_start,
                            )
                        });
                        // 글자처럼 상자는 x 를 줄 배치가 준 inline_x_override 로 받으므로 그 값도 옮긴다.
                        let inner_inline_x = if nested_float_wrapper {
                            Some(
                                resolved_table_origin
                                    .and_then(|(x, _)| x)
                                    .unwrap_or(outer_x_for_box)
                                    + pad_l
                                    + om_l,
                            )
                        } else {
                            inline_x_override.map(|x| x + pad_l + om_l)
                        };
                        let nested_cell_ctx = unwrapped_table_cell_ctx(
                            unwrapped_cell_ctx.as_ref().or(enclosing_cell_ctx.as_ref()),
                            table_meta,
                            table,
                            nested,
                        );

                        let first_child = col_node.children.len();
                        let y_end = self.layout_table_with_wrapper_margin(
                            tree,
                            col_node,
                            nested,
                            section_index,
                            styles,
                            outline_numbering_id,
                            &inner_area,
                            inner_y_start,
                            bin_data_content,
                            None,
                            depth,
                            table_meta,
                            host_alignment,
                            enclosing_cell_ctx,
                            host_margin_left,
                            host_margin_right,
                            inner_inline_x,
                            nested_split,
                            para_y,
                            None,
                            allow_para_top_bleed,
                            clamp_header_negative_para_offset,
                            0.0,
                            independent_child_origin,
                            TableCharBorder::default(),
                            true,
                            nested_cell_ctx,
                        );

                        // 펼친 자식은 가시 내용의 최소 높이를 결정하지만 더 큰 외곽 선언
                        // 높이를 지우지 않는다. 관측 가능한 상자는 여전히 외곽1×1표다.
                        // 뒤 흐름과 아래 테두리는 자식·여백과 저장 외곽 높이 중 큰 값을
                        // 함께 소비한다(#6621).
                        let child_height = y_end - inner_y_start;
                        let y_end = y_start + wrapper_frame.height(child_height).max(physical_wrapper_height.unwrap_or(0.0));
                        // 펼침은 셀의 물리 경계를 지우지 않는다. 흐름에 참여하는 자식은
                        // 부모 셀의 영역을 소비하고, 제한 없는 자식은 기존 원점을 유지한다.
                        // 쪽 조각은 별도의 컷이 클리핑 영역을 소유한다.
                        if nested_split.is_none()
                            && (nested.common.treat_as_char || nested.common.flow_with_text)
                        {
                            wrapper_cell_viewport::retain(
                                tree,
                                col_node,
                                cell,
                                first_child,
                                BoundingBox::new(
                                    outer_x_for_box,
                                    outer_y,
                                    outer_w_for_box,
                                    wrapper_frame.border_height(child_height).max(physical_wrapper_height.unwrap_or(0.0)),
                                ),
                            );
                        }
                        if let Some(bs_borders) = outer_border_meta {
                            let outer_h_actual = wrapper_frame.border_height(child_height).max(physical_wrapper_height.unwrap_or(0.0));
                            if outer_h_actual > 0.0 {
                                use super::border_rendering::create_border_line_nodes;
                                // 좌
                                col_node.children.extend(create_border_line_nodes(
                                    tree,
                                    &bs_borders[0],
                                    outer_x_for_box,
                                    outer_y,
                                    outer_x_for_box,
                                    outer_y + outer_h_actual,
                                ));
                                // 우
                                col_node.children.extend(create_border_line_nodes(
                                    tree,
                                    &bs_borders[1],
                                    outer_x_for_box + outer_w_for_box,
                                    outer_y,
                                    outer_x_for_box + outer_w_for_box,
                                    outer_y + outer_h_actual,
                                ));
                                // 상
                                col_node.children.extend(create_border_line_nodes(
                                    tree,
                                    &bs_borders[2],
                                    outer_x_for_box,
                                    outer_y,
                                    outer_x_for_box + outer_w_for_box,
                                    outer_y,
                                ));
                                // 하
                                col_node.children.extend(create_border_line_nodes(
                                    tree,
                                    &bs_borders[3],
                                    outer_x_for_box,
                                    outer_y + outer_h_actual,
                                    outer_x_for_box + outer_w_for_box,
                                    outer_y + outer_h_actual,
                                ));
                            }
                        }
                        return y_end;
                    }
                }
            }
        }

        let col_count = table.col_count as usize;
        let row_count = table.row_count as usize;
        let cell_spacing = hwpunit_to_px(table.cell_spacing as i32, self.dpi);

        // ── 1. 열 폭 + 행 높이 계산 ──
        let mut col_widths = self.resolve_column_widths(table, col_count);
        let row_heights = self.resolve_row_heights(
            table,
            col_count,
            row_count,
            measured_table,
            styles,
            depth > 0 || table.common.treat_as_char,
        );
        let source_reservation_height = measured_table
            .and_then(|measured| measured.row_frame_heights.as_ref())
            .filter(|rows| nested_split.is_none() && rows.len() == row_count)
            .map(|_| row_heights.iter().sum::<f64>() + cell_spacing * (row_count + 1) as f64);
        let row_heights = measured_table
            .and_then(|measured| measured.row_frame_heights.as_ref())
            .filter(|rows| nested_split.is_none() && rows.len() == row_count)
            .cloned()
            .unwrap_or(row_heights);
        if std::env::var("RHWP_DIAG_TAC").is_ok() {
            let decl: Vec<f64> = table
                .cells
                .iter()
                .filter(|c| c.row_span == 1)
                .map(|c| hwpunit_to_px(c.height as i32, self.dpi))
                .collect();
            eprintln!(
                "[DIAG_TAC layout_table] tac={} depth={} mt={} meta={:?} rows={} y_start={:.1} decl_common_h={:.1} row_heights={:?} decl_cell_h={:?}",
                table.common.treat_as_char,
                depth,
                measured_table.is_some(),
                table_meta,
                row_count,
                y_start,
                hwpunit_to_px(table.common.height as i32, self.dpi),
                row_heights
                    .iter()
                    .map(|h| (h * 10.0).round() / 10.0)
                    .collect::<Vec<_>>(),
                decl.iter()
                    .map(|h| (h * 10.0).round() / 10.0)
                    .collect::<Vec<_>>(),
            );
        }

        // ── 2. 누적 위치 계산 ──
        let mut col_x = vec![cell_spacing; col_count + 1];
        for i in 0..col_count {
            col_x[i + 1] = col_x[i] + col_widths[i] + cell_spacing;
        }
        let mut row_y = vec![cell_spacing; row_count + 1];
        for i in 0..row_count {
            row_y[i + 1] = row_y[i] + row_heights[i] + cell_spacing;
        }

        // 부모 셀 조각이 전달한 viewport보다 큰 손자 표는, source-unit split이 따로
        // 없는 경우에도 이 조각에서 실제 보이는 행까지만 생성한다. 종전에는 이 경우
        // 전체 행을 RenderTree에 넣은 다음 조상 Cell clip으로만 숨겼다. clip은 SVG
        // 잉크는 가리지만 쪽 하단 밖 TextLine까지 없애지는 않아, 다음 쪽 소유인 줄이
        // 현재 쪽의 `LAYOUT_OVERFLOW_CELL`로 계상됐다(#3637 p28).
        //
        // 저장된 split은 source 소유를 표현하므로 항상 우선한다. 여기의 geometry
        // fallback은 split 부재 + 실제 중첩 표(depth>0)로 한정한다. 저장 파일은 이
        // 크기의 표에도 `treat_as_char` 비트를 남길 수 있으므로 그 비트로 제외하지
        // 않으며, 다음 조각은 부모 RowBreak viewport가 다시 호출해 소유한다.
        let inferred_viewport_split = if nested_split.is_none()
            && depth > 0
            && col_area.height > 0.0
            && row_y.last().copied().unwrap_or(0.0) > col_area.height + 0.5
        {
            Some(calc_nested_split_rows(
                &row_heights,
                cell_spacing,
                0.0,
                col_area.height,
            ))
        } else {
            None
        };
        if std::env::var("RHWP_DIAG_TAC").is_ok() {
            eprintln!(
                "[DIAG_TAC viewport] depth={} meta={:?} col_area=({:.1},{:.1},{:.1},{:.1}) y_start={:.1} row_y_end={:.1} explicit_split={:?} inferred={:?}",
                depth,
                table_meta,
                col_area.x,
                col_area.y,
                col_area.width,
                col_area.height,
                y_start,
                row_y.last().copied().unwrap_or(0.0),
                nested_split.map(|s| (s.start_row, s.end_row, s.visible_height)),
                inferred_viewport_split
                    .as_ref()
                    .map(|s| (s.start_row, s.end_row, s.visible_height)),
            );
        }
        let nested_split = nested_split.or(inferred_viewport_split.as_ref());
        let repeated_headers = self.nested_header_frame(
            table,
            nested_split.map_or(0, |split| split.start_row),
            &row_heights,
        );

        // 중첩 표 부분 렌더링: row_y를 시프트하여 보이는 행만 표시
        let (row_y_shift, split_row_range, split_y_offset) = if let Some(split) = nested_split {
            let sr = split.start_row.min(row_count);
            let er = split.end_row.min(row_count);
            let shift = row_y[sr];
            let header_end = repeated_headers.rows.last().map_or(0, |row| row + 1);
            let header_y = row_y[..=header_end].to_vec();
            // 제목행은 새 조각 상단에 반복하고, 선택한 본문은 그 예약 공간 뒤에서 시작한다.
            for y in row_y.iter_mut() {
                *y += repeated_headers.height - shift;
            }
            if header_end > 0 {
                row_y[..=header_end].copy_from_slice(&header_y);
            }
            // [hwpx-cowork] Scalar continuation offsets apply to cell content.
            // Hancom keeps the continued grid height for an ordinary nested
            // table. Saved row cuts  take the partial-table path.
            // end_row 이후의 모든 row_y를 캡하여 spanning 셀이 보이는 영역을 초과하지 않도록 함
            let cap_y = if split.visible_height > 0.0 {
                split.visible_height.min(row_y[er])
            } else {
                row_y[er]
            };
            for i in er..=row_count {
                row_y[i] = cap_y;
            }
            // start_row 내부 오프셋: 이미 이전 페이지에 표시된 부분만큼 위로 올림
            (shift, Some((sr, er)), split.offset_within_start)
        } else {
            (0.0, None, 0.0)
        };
        // [#3658] 종료 조각 여부 — 셀 하단 초과 줄 드롭 예외 판정에 사용.
        let split_terminal = nested_split.is_some_and(|s| s.terminal);
        // PR #4122의 재귀 child cursor가 있으면 자식 RowCut이 continuation 소유권을
        // 직접 결정한다. 기존 1×1 위치/정렬 보정은 그 cursor가 없는 scalar fallback
        // continuation에서만 적용해 같은 흐름 오프셋을 두 번 소비하지 않는다.
        let scalar_single_row_fragment = nested_split.is_some_and(|split| {
            row_count == 1
                && col_count == 1
                && split.start_row == 0
                && split.end_row >= 1
                && split.recursive_cut.is_none()
        });
        let scalar_single_row_continuation_offset = nested_split.and_then(|split| {
            (scalar_single_row_fragment && split.offset_within_start > 0.5)
                .then_some(split.offset_within_start)
        });
        let scalar_single_row_fragment_content_offset = nested_split
            .filter(|_| scalar_single_row_fragment)
            .map(|split| split.content_offset);
        let scalar_force_source_start_cut = nested_split
            .is_some_and(|split| scalar_single_row_fragment && split.force_source_start_cut);
        let scalar_replay_terminal_boundary_unit = nested_split
            .is_some_and(|split| scalar_single_row_fragment && split.replay_terminal_boundary_unit);
        let scalar_single_row_continuation = scalar_single_row_continuation_offset.is_some();
        let mut row_col_x = match build_row_col_x(
            table,
            &col_widths,
            col_count,
            row_count,
            cell_spacing,
            self.dpi,
            self.render_table_width_scale(table),
        ) {
            Ok(grid) => grid,
            Err(_) => return if depth == 0 { y_start } else { 0.0 },
        };
        let independent_col_row_y: Option<Vec<Vec<f64>>> = None;

        let mut table_width = row_col_x
            .iter()
            .map(|rx| rx.last().copied().unwrap_or(0.0))
            .fold(col_x.last().copied().unwrap_or(0.0), f64::max);
        // [Issue #5590] 모든 행이 표 선언 폭에 정확히 맞춰 자기 열 구획을 완결했으면
        // 표 상자 폭도 그 선언 폭이다. 행별 구획이 서로 어긋나는 표에서는 전역 col_x
        // 합이 선언 폭보다 커질 수 있는데(어긋난 행 기준으로 앞 열을 풀고 남은 폭을
        // 떠넘긴 결과), 그 값을 표 폭으로 쓰면 행의 오른쪽 끝과 표 오른쪽 테두리가
        // 어긋나 표 안에 빈 띠가 남는다.
        // [hwpx-cowork] 2026-11-04 HWPX 표는 기록 폭을 표 상자 폭으로 갈아끼우지 않는다(`declared_width_hu`, E2).
        let declared_table_width = if let Some(declared_w) = table.declared_width_hu() {
            hwpunit_to_px(declared_w as i32, self.dpi)
                * self.render_table_width_scale(table)
        } else {
            0.0
        };
        let mut table_width = super::table_grid_width::resolved_table_width(
            &row_col_x,
            col_x.last().copied().unwrap_or(0.0),
            declared_table_width,
        );
        // [#4042 버그 A] 셀 안 중첩 표(depth>0, 비-TAC)의 렌더 폭은 표 선언 폭(=부모 셀
        // full 폭)으로 결정되는데, 호출자(table_partial.rs:1309 continuation, table_layout.rs
        // 정상 비-TAC 셀 경로)는 이미 패딩을 뺀 col_area(inner_width)를 넘기고 원점도
        // compute_table_x_position 이 패딩 반영(inner_x)해 잡는다. 빠진 단계는 폭을 그
        // 안쪽 내용 상자(col_area.width)에 맞춰 clamp 하는 것뿐이라, 원점은 패딩만큼 우측
        // 이동했는데 폭은 full 이라 우측이 pad_left 만큼 셀 밖으로 넘쳐 클립됐다. col_area
        // 에 맞춰 균일 축소해 좌우 원점·폭을 정합시킨다. table_width < col_area.width 인
        // 정상/좁은 표(#3308 가운데 배치)와 TAC 표는 조건상 no-op. 지역변수 스케일링뿐이라
        // cell_units/projection 캐시를 재계산하지 않아 단일 패스 성능 불변.
        // row_col_x 를 함께 축소하지 않으면 셀 내용만 줄고 테두리 세로선이 full 로 남아
        // 우측 세로선이 어긋나므로 col_widths·col_x·row_col_x·table_width 를 동일 fit 로 축소.
        // fit 타깃은 col_area.width 가 아니라 원점 로직(compute_table_x_position depth>0
        // 분기, 2573-2575)이 실제로 쓰는 가용 폭 `area_w = col_area.width - om_left` 와
        // 정확히 일치시킨다. 표 원점이 col_area.x + om_left 로 밀리므로, 폭을 col_area.width
        // 로 맞추면 om_left(예: 조문대비표 ≈1.9px)만큼 우측이 여전히 초과한다. area_w 로
        // 맞추면 표 우측 = (col_area.x + om_left) + area_w = col_area.x + col_area.width 로
        // 셀 내용 우측에 정확히 flush 된다.
        let fit_om_left = hwpunit_to_px(table.outer_margin_left as i32, self.dpi);
        let fit_avail_w = (col_area.width - fit_om_left).max(0.0);
        // [hwpx-cowork] 이 인증값의 유일한 소비자는 다열 중첩 표의 축소 분기다.
        // 본문 표의 쪽마다 모든 행의 원본 열 지도를 다시 만들 필요가 없다.
        let original_column_grid = depth > 0 && table.col_count > 1 && !table.common.treat_as_char
            && table_width > fit_avail_w + 0.5 && (self.profile.get().hwp5_stored_pagination_layout()
            || self.profile.get().hwpx_stored_layout())
            && !self
                .render_normalization
                .borrow()
                .table_text_reflowed(table)
            // 같은 원본의 셀·열 너비가 닫는 수평 그리드를 사용한다. 저장 글줄이
            // 없어도 측정이 쓰던 원본 너비를 paint에서만 내용 상자로 줄이지 않는다.
            && crate::renderer::float_placement::complete_declared_column_grid(table);
        // 안 여백은 내용의 시작점이며 원본 개체 폭의 축소 명령이 아니다.
        // 같은 원점에서 원본 표가 부모의 물리 셀 안에 들어가면 저장 열 구획을 유지한다.
        let original_width_fits_cell = depth > 0
            && matches!(col_node.node_type, RenderNodeType::TableCell(_))
            && table.common.width > 0
            && !self.profile.get().session_edited()
            && (self.profile.get().hwpx_stored_layout()
                || self.profile.get().hwp5_stored_pagination_layout())
            && !self
                .render_normalization
                .borrow()
                .table_text_reflowed(table)
            && table.cells.iter().all(|cell| {
                !cell.dirty_flag
                    && cell.paragraphs.iter().all(|paragraph| {
                        !paragraph.stored_text_partition_is_dirty()
                            && !paragraph.cell_format_vpos_dirty
                    })
            })
            && {
                let source_x = resolved_table_origin
                    .and_then(|(left, _)| left)
                    .unwrap_or_else(|| {
                        self.compute_table_x_position(
                            table,
                            table_width,
                            col_area,
                            depth,
                            host_alignment,
                            host_margin_left,
                            host_margin_right,
                            inline_x_override,
                            wrapper_margin_already_applied,
                            None,
                        )
                    });
                source_x.is_finite()
                    && table_width.is_finite()
                    && source_x >= col_node.bbox.x
                    && source_x + table_width <= col_node.bbox.x + col_node.bbox.width
            };
        // [#4042 버그 A] 다중열(col_count>1) 중첩 표만 대상. 1×1(단일 셀) 중첩 표는
        // 셀 자체가 표 폭이라 render_normalization 이 부모 셀에 맞춰 스트레치(#2195/#4058
        // 76076)하는 것이 정답 기하이며, 여기서 col_area.width 로 되축소하면 그 스트레치
        // 를 되돌려 nested fragment 기하가 어긋난다(issue_2308 회귀). 우측 클립 defect 는
        // 열 경계 합이 셀 내용 상자를 넘는 다중열 표의 증상이므로 col_count>1 로 한정한다
        // (케이스별 구조 가드).
        if depth > 0
            && table.col_count > 1
            && !table.common.treat_as_char
            && !original_column_grid
            && table_width > fit_avail_w + 0.5
            && !original_width_fits_cell
            // [hwpx-cowork] 한/글 2022의 HWPX 중첩 표는 부모 칸을 넘어가는
            // 완결된 물리 열 구획을 유지한다. 예를 들어 1303 HU 두 열은 부모
            // 칸의 안쪽 폭으로 축소되지 않고, 부모 경계 밖인 부분만 잘린다.
            && !(table.common.hwpx_size_rule && table.closed_cell_grid_width_hu().is_some())
        {
            let fit = fit_avail_w / table_width;
            for w in col_widths.iter_mut() {
                *w *= fit;
            }
            for x in col_x.iter_mut() {
                *x *= fit;
            }
            row_col_x.scale(fit);
            table_width *= fit;
        }
        let table_height = if let Some(col_row_y) = independent_col_row_y.as_ref() {
            col_row_y
                .iter()
                .filter_map(|cy| cy.last().copied())
                .fold(row_y.last().copied().unwrap_or(0.0), f64::max)
        } else if let Some((_, er)) = split_row_range {
            row_y[er].max(0.0)
        } else {
            row_y.last().copied().unwrap_or(0.0)
        };

        // ── 3. 위치 결정 ──
        let pw = self.current_paper_width.get();
        let paper_w = if pw > 0.0 { Some(pw) } else { None };
        // 확정된 원점에는 가로 오프셋과 바깥여백이 이미 포함된다.
        // 인라인 pen 폴백에서 그 값을 다시 더하지 않는다.
        let mut table_x = resolved_table_origin
            .and_then(|(left, _)| left)
            .unwrap_or_else(|| {
                self.compute_table_x_position(
                    table,
                    table_width,
                    col_area,
                    depth,
                    host_alignment,
                    host_margin_left,
                    host_margin_right,
                    inline_x_override,
                    wrapper_margin_already_applied,
                    paper_w,
                )
            });

        let render_caption = should_render_table_caption(table);
        let (caption_height, caption_spacing) = if render_caption {
            let ch = self.calculate_caption_height(&table.caption, styles);
            let cs = table
                .caption
                .as_ref()
                .map(|c| hwpunit_to_px(c.spacing as i32, self.dpi))
                .unwrap_or(0.0);
            (ch, cs)
        } else {
            (0.0, 0.0)
        };

        // Left 캡션: 표를 캡션 크기만큼 오른쪽으로 이동
        if render_caption {
            if let Some(ref cap) = table.caption {
                if matches!(cap.direction, crate::model::shape::CaptionDirection::Left) {
                    let cap_w = hwpunit_to_px(cap.width as i32, self.dpi);
                    table_x += cap_w + caption_spacing;
                }
            }
        }
        // [#7063] 가로 inset 은 여기서 더하지 않는다 — `compute_table_x_position` 의
        // 단 기준 분기가 `topbottom_float_outer_margin_left_hu` 로 이미 싣는다.
        // `native_empty_host_physical_outer_box_paint_inset` 의 술어(자리차지 T&B ·
        // `HorzRelTo::Column` · `HorzAlign::Left` · 오프셋 0 · `outer_margin_left > 0`)는
        // 그 일반 규칙의 **부분집합**이라, 둘 다 실으면 여백이 두 번 든다
        // (`tac-img-02.hwp` 1쪽 표가 본문 75.6 에서 79.4 가 아니라 83.1 로 갔다).
        // 세로 위여백도 확정 원점에 이미 포함됐다면 반복하지 않는다. 호출자는
        // 확정 계획이 없는 저장 바깥 상자에만 physical_outer_box_paint_inset_px 를 전달한다.

        let table_text_wrap = if depth == 0 {
            table.common.text_wrap
        } else {
            crate::model::shape::TextWrap::Square
        };
        let inline_top_caption_offset = if inline_x_override.is_some() && render_caption {
            top_caption_flow_extra(&table.caption, caption_height, caption_spacing)
        } else {
            0.0
        };

        // inline_x_override가 있으면 외부에서 inline 위치를 계산했으므로 x/y 기준은 유지한다.
        // 단, Top 캡션은 표 본문 위의 별도 영역이므로 표 본문 y 에 캡션 높이만큼 반영한다.
        let flow_table_y = if let Some((_, table_top)) = resolved_table_origin {
            // typeset에서 fit과 예약까지 확정한 표 상단은 다시 해석하지 않는다.
            // 위 캡션은 예약된 상자의 내부이며 표 본체 앞에 놓는다.
            table_top
                + if render_caption {
                    top_caption_flow_extra(&table.caption, caption_height, caption_spacing)
                } else {
                    0.0
                }
        } else if inline_x_override.is_some() {
            y_start + inline_top_caption_offset
        } else {
            let computed_y = self.compute_table_y_position(
                table,
                table_height,
                y_start,
                col_area,
                depth,
                caption_height,
                caption_spacing,
                para_y,
                outer_host_stored_vpos_hu,
                allow_para_top_bleed,
                column_is_empty_on_entry,
            );
            if depth > 0 && render_caption {
                computed_y + top_caption_flow_extra(&table.caption, caption_height, caption_spacing)
            } else {
                computed_y
            }
        };
        let mut table_y = flow_table_y + physical_outer_box_paint_inset_px;
        // [hwpx-cowork] 2026-11-26 R7A: 표 조각 기록 위끝으로 옮긴 몫(읽기 켬일 때만 0 아님) — 흐름 전진(어울림·글자처럼 갈래)도 함께.
        let mut record_top_shift = 0.0f64;
        // [hwpx-cowork] 2026-11-26 R7A: 쪽 나눔이 쓴 표 기록(그리기는 읽기만 —
        //과 그린 자리를 견준다(본문 단의 최상위 표만 — 기록 열쇠는 본문 문단 번호). 조각 기록 = 본체 위끝·높이,
        // 쪽 배치 목록 기록 = 차지 상자 원점.
        if depth == 0 && matches!(col_node.node_type, RenderNodeType::Column(_)) {
            if let Some((pi, ci)) = table_meta {
                if let Some(record) = self.placement_records.borrow().get(&(pi, ci)) {
                    if let Some(fragment) = record.fragment.as_ref() {
                        if let Some(top) = crate::renderer::page_placement_list::table_fragment_check(
                            fragment, pi, ci, table_y, table_height, self.dpi,
                        ) {
                            record_top_shift = top - table_y;
                            table_y = top;
                        }
                    }
                    let occupied = crate::renderer::object_alignment::OccupiedBox::table(
                        table,
                        table_width,
                        table_height,
                        if render_caption { caption_height } else { 0.0 },
                        self.dpi,
                    );
                    crate::renderer::page_placement_list::table_box_check(
                        record,
                        pi,
                        ci,
                        table_x - occupied.inner_left(),
                        table_y - occupied.inner_top(),
                        self.dpi,
                    );
                }
            }
        }
        let inline_table_flow_y_shift = if inline_x_override.is_some() {
            para_y
                .map(|anchor_y| (flow_table_y - anchor_y).max(0.0))
                .unwrap_or(0.0)
        } else {
            0.0
        };

        // ── 4. 표 노드 생성 ──
        let table_id = tree.next_id();
        let mut table_node = RenderNode::new(
            table_id,
            RenderNodeType::Table(TableNode {
                row_count: table.row_count,
                col_count: table.col_count,
                border_fill_id: table.border_fill_id,
                section_index: Some(section_index),
                para_index: table_meta.map(|(pi, _)| pi),
                control_index: table_meta.map(|(_, ci)| ci),
                // [#4334] 셀 안에 중첩된 표(nested table)의 문서 경로 — 최외곽 표는 None.
                cell_context: enclosing_cell_ctx.clone(),
            }),
            BoundingBox::new(table_x, table_y, table_width, table_height),
        );

        Self::publish_table_paint_layer(table, &mut table_node);

        // ── 4-1. 표 배경 렌더링 (표 > 배경 > 색 > 면색) ──
        if table.border_fill_id > 0 {
            let tbl_idx = (table.border_fill_id as usize).saturating_sub(1);
            if let Some(tbl_bs) = styles.border_styles.get(tbl_idx) {
                self.render_cell_background(
                    tree,
                    &mut table_node,
                    Some(tbl_bs),
                    table_x,
                    table_y,
                    table_width,
                    table_height,
                    bin_data_content,
                );
            }
        }

        // ── 4-2. cellzone 배경 렌더링 (zone 전체 영역에 한 번) ──
        let mut cellzone_diagonal_nodes = Vec::new();
        let mut cellzone_diagonal_origin_covered = vec![vec![false; col_count]; row_count];
        for zone in &table.zones {
            if zone.border_fill_id == 0 {
                continue;
            }
            let zone_idx = (zone.border_fill_id as usize).saturating_sub(1);
            if let Some(zone_bs) = styles.border_styles.get(zone_idx) {
                // zone 영역의 좌표 계산
                // 끝 주소는 그리드 좌표가 아니라 칸 주소다(#6619, 테두리와 같은 환산).
                // 끝 칸이 병합돼 있으면 그 span 끝까지가 배경 영역이다.
                let end_cell = table.cells.iter().find(|c| {
                    c.row as usize == zone.end_row as usize
                        && c.col as usize == zone.end_col as usize
                });
                let sc = zone.start_col as usize;
                let ec = end_cell
                    .map(|c| c.col as usize + (c.col_span as usize).max(1))
                    .unwrap_or(zone.end_col as usize + 1)
                    .min(col_count);
                let sr = zone.start_row as usize;
                let er = end_cell
                    .map(|c| c.row as usize + (c.row_span as usize).max(1))
                    .unwrap_or(zone.end_row as usize + 1)
                    .min(row_count);
                if sc < col_count && sr < row_count {
                    let zone_x = table_x
                        + row_col_x
                            .get(sr)
                            .and_then(|r| r.get(sc))
                            .copied()
                            .unwrap_or(0.0);
                    let zone_y = table_y + row_y.get(sr).copied().unwrap_or(0.0);
                    let zone_x_end = table_x
                        + row_col_x
                            .get(sr)
                            .and_then(|r| {
                                if ec < r.len() {
                                    Some(r[ec])
                                } else {
                                    r.last().map(|&last_x| {
                                        // 마지막 열 끝 = 마지막 열 시작 + 해당 셀 너비
                                        let last_col = r.len() - 1;
                                        table
                                            .cells
                                            .iter()
                                            .find(|c| {
                                                c.row as usize == sr && c.col as usize == last_col
                                            })
                                            .map(|c| {
                                                last_x + hwpunit_to_px(c.width as i32, self.dpi)
                                            })
                                            .unwrap_or(last_x)
                                    })
                                }
                            })
                            .unwrap_or(0.0);
                    let zone_y_end = table_y
                        + row_y.get(er).copied().unwrap_or_else(|| {
                            // 마지막 행 끝 = 마지막 행 시작 + 해당 행 높이
                            row_y.get(er - 1).copied().unwrap_or(0.0)
                                + table
                                    .row_sizes
                                    .get(er - 1)
                                    .map(|&h| hwpunit_to_px(h as i32, self.dpi))
                                    .unwrap_or(0.0)
                        });
                    let zone_w = (zone_x_end - zone_x).max(0.0);
                    let zone_h = (zone_y_end - zone_y).max(0.0);
                    // [Task #429] 단색/패턴/그라데이션 + 이미지 채우기 (zone 의 별도 image fill 처리는
                    // render_cell_background 가 통합 처리하므로 제거)
                    self.render_cell_background(
                        tree,
                        &mut table_node,
                        Some(zone_bs),
                        zone_x,
                        zone_y,
                        zone_w,
                        zone_h,
                        bin_data_content,
                    );
                    if border_style_has_diagonal(zone_bs)
                        && !cellzone_diagonal_fully_overridden_by_cells(
                            table,
                            styles,
                            sr,
                            er,
                            sc,
                            ec,
                            zone.border_fill_id,
                        )
                    {
                        mark_cellzone_diagonal_origin_coverage(
                            &mut cellzone_diagonal_origin_covered,
                            sr,
                            sc,
                        );
                        cellzone_diagonal_nodes.extend(render_cell_diagonal(
                            tree, zone_bs, zone_x, zone_y, zone_w, zone_h,
                        ));
                    }
                }
            }
        }

        // ── 5. 셀 레이아웃 ──
        let mut h_edges: Vec<Vec<Option<super::border_rendering::BorderEdge>>> =
            vec![vec![None; col_count]; row_count + 1];
        let mut v_edges: Vec<Vec<Option<super::border_rendering::BorderEdge>>> =
            vec![vec![None; row_count]; col_count + 1];
        // 병합 등으로 편집되어 h_edges/v_edges에 기록되지 않는 span 내부 위치를
        // 투명선 가이드에서 제외하기 위한 커버리지 그리드 (§투명선/셀 편집 정합성).
        let mut h_span_covered: Vec<Vec<bool>> = vec![vec![false; col_count]; row_count + 1];
        let mut v_span_covered: Vec<Vec<bool>> = vec![vec![false; row_count]; col_count + 1];

        self.layout_table_cells(
            tree,
            &mut table_node,
            table,
            section_index,
            styles,
            outline_numbering_id,
            col_area,
            bin_data_content,
            depth,
            table_meta,
            outer_host_stored_vpos_hu,
            enclosing_cell_ctx.clone(),
            unwrapped_cell_ctx.or_else(|| enclosing_cell_ctx.clone()),
            &row_col_x,
            &row_y,
            independent_col_row_y.as_deref(),
            col_count,
            row_count,
            table_x,
            table_y,
            &mut h_edges,
            &mut v_edges,
            &mut h_span_covered,
            &mut v_span_covered,
            split_row_range,
            &repeated_headers.rows,
            row_y_shift,
            split_y_offset,
            scalar_single_row_continuation,
            scalar_single_row_continuation_offset,
            scalar_single_row_fragment,
            scalar_single_row_fragment_content_offset,
            scalar_force_source_start_cut,
            scalar_replay_terminal_boundary_unit,
            split_terminal,
            clamp_header_negative_para_offset,
            matches!(
                col_node.node_type,
                RenderNodeType::Header | RenderNodeType::Footer | RenderNodeType::MasterPage
            ),
            inline_table_flow_y_shift,
            // HWP5에서 표 안의 비글자 1×1 표가 `inMargin=(0,0,141,141)`를
            // 갖더라도 셀의 작은 좌우 저장 margin을 계속 적용하는 형상이 있다.
            // 일반 최상위 표의 #2195 pad 사다리는 유지하고, 실제 셀 내부 중첩에만
            // 문맥을 제한한다. 단, `applyInnerMargin=false`이면서 literal-space
            // 들여쓰기/구간별 tracking을 복원하는 장문 1×1 child는 table
            // content box 전체가 PDF 오라클이다(#3128 p34).
            depth > 0
                && !table.common.treat_as_char
                && !self
                    .render_normalization_overlay()
                    .uses_owner_content_box(table)
                && !self.long_indented_tracking_uses_table_content_box(table, styles)
                && !matches!(
                    col_node.node_type,
                    RenderNodeType::Header | RenderNodeType::Footer | RenderNodeType::MasterPage
                ),
            &cellzone_diagonal_origin_covered,
        );

        if !cellzone_diagonal_nodes.is_empty() {
            table_node.children.extend(cellzone_diagonal_nodes);
        }

        // ── 5. cellzone 테두리 덮어쓰기(#6619)·표 외곽 테두리 보충(#6311) ──
        // 셀 테두리 그리드가 다 찬 다음에 덮어써야 셀 고유 선을 이긴다.
        apply_table_border_overrides(
            &mut h_edges,
            &mut v_edges,
            table.border_fill_id,
            &table.zones,
            &table.cells,
            styles,
        );

        // ── 6. 테두리 렌더링 ──
        if table.cell_spacing > 0 {
            let borders = render_spaced_cell_borders(
                tree,
                table,
                styles,
                &table_node.children,
                None,
                self.show_transparent_borders.get(),
            );
            table_node.children.extend(borders);
            table_node.children.extend(render_spaced_table_outer_frame(
                tree,
                table,
                styles,
                table_node.bbox,
                false,
            ));
        } else if independent_col_row_y.is_none() {
            if let Some((start, end)) =
                split_row_range.filter(|_| !repeated_headers.rows.is_empty())
            {
                let header_end = repeated_headers.rows.last().map_or(0, |row| row + 1);
                // 제목행 밴드 안으로 이동한 미선택 본문의 선·투명 가이드를 다시 그리지 않는다.
                for (row, edges) in h_edges.iter_mut().enumerate() {
                    if row > header_end && (row < start || row > end) {
                        edges.fill(None);
                        h_span_covered[row].fill(true);
                    }
                }
                for (column, edges) in v_edges.iter_mut().enumerate() {
                    for (row, edge) in edges.iter_mut().enumerate() {
                        if !repeated_headers.rows.contains(&row) && (row < start || row >= end) {
                            *edge = None;
                            v_span_covered[column][row] = true;
                        }
                    }
                }
            }
            let body_top_clip = (depth == 0
                && self.is_body_flow_col_area(col_area)
                && (table_y - col_area.y).abs() <= 0.5)
                .then_some(col_area.y);
            table_node.children.extend(render_edge_borders(
                tree,
                &h_edges,
                &v_edges,
                &row_col_x,
                &row_y,
                table_x,
                table_y,
                body_top_clip,
            ));
            if self.show_transparent_borders.get() {
                table_node.children.extend(render_transparent_borders(
                    tree,
                    &h_edges,
                    &v_edges,
                    &h_span_covered,
                    &v_span_covered,
                    &row_col_x,
                    &row_y,
                    table_x,
                    table_y,
                ));
            }
        }

        // Cell children may complete normal table-edge rendering only after
        // the parent cell loop. Correct their horizontal clip at this point
        // without changing the vertical continuation viewport.
        extend_completed_nested_table_border_clips(
            tree,
            &mut table_node,
            self.profile.get().hwp5_stored_pagination_layout()
                || self.profile.get().hwp5_origin_hwpx(),
            self.profile.get().hwpx_container(),
            &tables_with_ladder_reserved_nested_overflow(table),
            // 상한은 **용지**다 — 한글은 본문 밖·용지 안에 그린다(3194097: 본문 우단
            // 720.0, 그림 749.4, 용지 793.7). 본문으로 잡으면 이 축이 통째로 닫힌다.
            self.current_paper_width.get(),
        );

        // Object character decoration uses the final physical table box. Its
        // minimum decoration margins must never feed row height or flow advance.
        if nested_split.is_none() && host_char_border_fill_id.fill_id > 0 {
            self.paint_standalone_table_char_border(
                tree,
                &mut table_node,
                table,
                styles,
                host_char_border_fill_id,
                BoundingBox::new(table_x, table_y, table_width, table_height),
            );
        }

        col_node.children.push(table_node);

        // ── 7. 캡션 렌더링 ──
        if render_caption {
            if let Some(ref caption) = table.caption {
                use crate::model::shape::{CaptionDirection, CaptionVertAlign};
                let (band_x, band_w) =
                    top_bottom_caption_band(table, caption, table_x, table_width, self.dpi);
                let (cap_x, cap_w, cap_y) = match caption.direction {
                    // [hwpx-cowork] 2026-11-26 R7A: 위 캡션은 차지 상자(occupied_box) 안 표 바로 위 — 표 위끝 − (캡션 높이 + 간격). 흐름 y 가
                    // 아니다: 쪽 기준 가운데·아래 정렬 표는 표가 흐름 자리에서 멀리 놓인다(한/글 2022 capvalign capv-table-page-center-top·
                    // bottom-top 한/글 캡션 줄 = 표 위, 엔진은 앵커 줄 자리 −27,973·−57,929HU).
                    // [hwpx-cowork] n9 병합: 가로는 R7C fullSz 캡션 띠(band), 세로는 R7A 표 바로 위.
                    CaptionDirection::Top => (
                        band_x,
                        band_w,
                        table_y - top_caption_flow_extra(&table.caption, caption_height, caption_spacing),
                    ),
                    CaptionDirection::Bottom => (
                        band_x,
                        band_w,
                        table_y + table_height + caption_spacing,
                    ),
                    CaptionDirection::Left | CaptionDirection::Right => {
                        let cw = hwpunit_to_px(caption.width as i32, self.dpi);
                        let cx = if caption.direction == CaptionDirection::Left {
                            table_x - cw - caption_spacing
                        } else {
                            table_x + table_width + caption_spacing
                        };
                        let cy = match caption.vert_align {
                            CaptionVertAlign::Top => table_y,
                            CaptionVertAlign::Center => {
                                table_y + (table_height - caption_height).max(0.0) / 2.0
                            }
                            CaptionVertAlign::Bottom => {
                                table_y + (table_height - caption_height).max(0.0)
                            }
                        };
                        (cx, cw, cy)
                    }
                };
                // [hwpx-cowork] 2026-12-02 중첩 표 캡션의 편집 경로 — 칸 안 표는 바깥 칸 경로(끝 = 이 표)의 끝을 캡션(65534)으로,
                // 본문 표만 table_meta 평면 경로. 종전 차례는 upstream #4334 가 중첩 표에도 table_meta(칸 문단·컨트롤 번호)를 넘긴 뒤
                // 중첩 표 캡션이 [{ci,65534,0}] 평면 경로가 되어, 편집기가 '본문 문단의 그 컨트롤 캡션'으로 읽고 글 넣기·지우기·Enter 가
                // 모두 실패했다(운영 문서 사본 mx5pxlyqffa22b '[표 2] Sample' — '지정된 컨트롤이 표, 글상자 또는 그림이 아닙니다',
                // `artifacts/caption-overlap-20261202/cmd-error-20261202/`). 나뉜 표 길(`table_partial.rs`)은 이미 이 차례다.
                let cap_cell_ctx = enclosing_cell_ctx
                    .as_ref()
                    .map(|ctx| {
                        let mut cc = ctx.clone();
                        if let Some(last) = cc.path.last_mut() {
                            last.cell_index = 65534;
                            last.cell_para_index = 0;
                        }
                        cc
                    })
                    .or_else(|| {
                        table_meta.map(|(pi, ci)| CellContext {
                            in_textbox: false,
                            parent_para_index: pi,
                            path: vec![CellPathEntry {
                                control_index: ci,
                                cell_index: 65534, // 캡션 식별 센티널
                                cell_para_index: 0,
                                text_direction: 0,
                            }],
                        })
                    });
                // [hwpx-cowork] 2026-11-04 캡션 영역을 넘는 캡션 내용은 그 영역으로 잘라 그린다(한/글 실측).
                self.layout_table_caption_clipped(
                    tree,
                    col_node,
                    caption,
                    styles,
                    col_area,
                    cap_x,
                    cap_w,
                    cap_y,
                    &mut crate::renderer::AutoNumberCounter::new(),
                    bin_data_content,
                    cap_cell_ctx,
                    CaptionOwner::new(
                        Some(section_index),
                        table_meta.map(|(pi, _)| pi),
                        table_meta.map(|(_, ci)| ci),
                        CaptionControlKind::Table,
                    ),
                    BoundingBox::new(table_x, table_y, table_width, table_height),
                );
            }
        }

        // ── 8. 반환값 ──
        if depth == 0 {
            // Left/Right 캡션은 표 높이에 영향 없음
            let is_lr_cap = table.caption.as_ref().map_or(false, |c| {
                use crate::model::shape::CaptionDirection;
                matches!(
                    c.direction,
                    CaptionDirection::Left | CaptionDirection::Right
                )
            });
            let caption_extra = if is_lr_cap {
                0.0
            } else {
                caption_height
                    + if caption_height > 0.0 {
                        caption_spacing
                    } else {
                        0.0
                    }
            };
            if matches!(
                table_text_wrap,
                crate::model::shape::TextWrap::BehindText
                    | crate::model::shape::TextWrap::InFrontOfText
            ) && !table.common.treat_as_char
            {
                // 부동 글앞/글뒤 개체만 흐름을 소비하지 않는다. TAC는 줄 점유를 반환한다.
                y_start
            } else if matches!(table_text_wrap, crate::model::shape::TextWrap::TopAndBottom)
                && !table.common.treat_as_char
            {
                // 자리차지: 표 아래쪽까지 y_offset 진행 (절대 위치 기준)
                // table_y already includes the Top caption band. Only a Bottom
                // caption extends the physical table's lower edge; adding the
                // Top band again moves following content by a phantom band.
                let caption_below = caption_extra
                    - top_caption_flow_extra(&table.caption, caption_height, caption_spacing);
                let table_bottom =
                    table_y + source_reservation_height.unwrap_or(table_height) + caption_below;
                table_bottom.max(y_start)
            } else {
                let total_height =
                    source_reservation_height.unwrap_or(table_height) + caption_extra;
                y_start + record_top_shift + total_height
            }
        } else {
            // 중첩 표: outer_margin 포함 높이 반환
            let om_top = hwpunit_to_px(table.outer_margin_top as i32, self.dpi);
            let om_bottom = hwpunit_to_px(table.outer_margin_bottom as i32, self.dpi);
            (table_height
                + caption_flow_extra(&table.caption, caption_height, caption_spacing)
                + om_top
                + om_bottom)
                .max(0.0)
        }
    }

    /// 열 폭 계산 (단일 셀 + 병합 셀 해결)
    pub(crate) fn resolve_column_widths(
        &self,
        table: &crate::model::table::Table,
        col_count: usize,
    ) -> Vec<f64> {
        let width_scale = self.render_table_width_scale(table);
        // [hwpx-cowork] 2026-11-26 Axis: HWPX 표는 열 경계 격자 B[0..=col_count]
        // 에서 각 열 폭 `B[c+1] - B[c] - spacing` 을 직접 구한다(낡은 hp:sz@width·1800HU 폴백 무시).
        if table.common.hwpx_size_rule && col_count == usize::from(table.col_count) {
            if let Some(bounds) = table.hancom_column_boundaries_hu() {
                let spacing = i64::from(table.cell_spacing);
                return bounds
                    .windows(2)
                    .map(|pair| {
                        hwpunit_to_px((pair[1] - pair[0] - spacing) as i32, self.dpi) * width_scale
                    })
                    .collect();
            }
        }
        // 1단계: col_span==1인 셀에서 개별 열 폭 추출
        // [hwpx-cowork] 떠 있는 HWPX 표도 글자처럼 취급한 표와 같은 열 폭을 쓴다.
        let closed_grid_width = table.closed_cell_grid_width_hu();
        let invalid_rows = if closed_grid_width.is_some() {
            std::collections::BTreeSet::new()
        } else {
            table.invalid_declared_width_rows()
        };
        let mut col_widths = vec![0.0f64; col_count];
        for cell in &table.cells {
            if invalid_rows.contains(&cell.row) {
                continue;
            }
            if cell.col_span == 1 && (cell.col as usize) < col_count {
                let w = hwpunit_to_px(table.physical_cell_width_hu(cell) as i32, self.dpi)
                    * width_scale;
                if w > col_widths[cell.col as usize] {
                    col_widths[cell.col as usize] = w;
                }
            }
        }

        // 2단계: 병합 셀에서 미지 열 폭을 반복적으로 해결
        {
            let mut constraints: Vec<(usize, usize, f64)> = Vec::new();
            for cell in &table.cells {
                if invalid_rows.contains(&cell.row) {
                    continue;
                }
                let c = cell.col as usize;
                let span = cell.col_span as usize;
                if span > 1 && c + span <= col_count {
                    let total_w =
                        hwpunit_to_px(table.physical_cell_width_hu(cell) as i32, self.dpi)
                            * width_scale
                            - hwpunit_to_px(i32::from(table.cell_spacing), self.dpi)
                                * span.saturating_sub(1) as f64;
                    if let Some(existing) = constraints.iter_mut().find(|x| x.0 == c && x.1 == span)
                    {
                        if total_w > existing.2 {
                            existing.2 = total_w;
                        }
                    } else {
                        constraints.push((c, span, total_w));
                    }
                }
            }
            constraints.sort_by_key(|&(_, span, _)| span);

            let max_iter = col_count + constraints.len();
            for _ in 0..max_iter {
                let mut progress = false;
                for &(c, span, total_w) in &constraints {
                    let known_sum: f64 = (c..c + span).map(|i| col_widths[i]).sum();
                    let unknown_cols: Vec<usize> =
                        (c..c + span).filter(|&i| col_widths[i] == 0.0).collect();
                    if unknown_cols.len() == 1 {
                        let remaining = (total_w - known_sum).max(0.0);
                        col_widths[unknown_cols[0]] = remaining;
                        progress = true;
                    }
                }
                if !progress {
                    break;
                }
            }

            for &(c, span, total_w) in &constraints {
                let known_sum: f64 = (c..c + span).map(|i| col_widths[i]).sum();
                let unknown_cols: Vec<usize> =
                    (c..c + span).filter(|&i| col_widths[i] == 0.0).collect();
                if !unknown_cols.is_empty() {
                    let remaining = (total_w - known_sum).max(0.0);
                    let per_col = remaining / unknown_cols.len() as f64;
                    for i in unknown_cols {
                        col_widths[i] = per_col;
                    }
                }
            }

            // 병합 셀 제약이 이미 값이 있는 열들로만 구성되어도 총합이 더 클 수 있다.
            // 한컴은 이 경우 뒤쪽 열을 확장해 병합 셀 폭을 만족시킨다.
            for &(c, span, total_w) in &constraints {
                let known_sum: f64 = (c..c + span).map(|i| col_widths[i]).sum();
                let deficit = total_w - known_sum;
                if deficit > 0.5 {
                    let target_col = c + span - 1;
                    if target_col < col_widths.len() {
                        col_widths[target_col] += deficit;
                    }
                }
            }
        }

        // 3단계: 여전히 폭이 0인 열에 기본값 할당
        for c in 0..col_count {
            if col_widths[c] <= 0.0 {
                col_widths[c] = hwpunit_to_px(1800, self.dpi);
            }
        }

        // 4단계: 위 해석이 저장 칸 폭과 모순되면(병합 제약 균등 분배가 다른 행의 칸이
        // 정한 경계를 덮어쓴 경우) 행별 칸 폭 누적으로 푼 열 경계로 바꾼다.
        let constraints = stored_column_boundaries::StoredCellSpans::collect(
            table,
            col_count,
            &invalid_rows,
            self.dpi,
            width_scale,
        );
        if let Some(constraints) = constraints {
            if !constraints.satisfied_by(&col_widths) {
                if let Some(solved) = constraints.solve() {
                    col_widths = solved;
                } else if let Some(boundaries) = (closed_grid_width.is_none())
                    .then(|| table.contradictory_column_boundaries_hu())
                    .flatten()
                {
                    // 행마다 칸 경계가 엇갈리는 표: 다른 행이 고정한 경계를 지키고
                    // 짧은 행의 칸이 남는 폭을 흡수하는 하한 해(문단 폭과 같은 경계).
                    let spacing = i64::from(table.cell_spacing);
                    col_widths = boundaries
                        .windows(2)
                        .map(|pair| {
                            hwpunit_to_px((pair[1] - pair[0] - spacing) as i32, self.dpi)
                                * width_scale
                        })
                        .collect();
                }
            }
        }
        let declared_width = closed_grid_width
            .or_else(|| table.declared_width_hu())
            .unwrap_or(0);
        let target_width = if declared_width > 0 {
            (hwpunit_to_px(declared_width as i32, self.dpi) * width_scale
                - hwpunit_to_px(i32::from(table.cell_spacing), self.dpi) * (col_count + 1) as f64)
                .max(0.0)
        } else {
            0.0
        };
        if target_width > 0.0 {
            let current: f64 = col_widths.iter().sum();
            let residual = target_width - current;
            if residual > 0.5 {
                if let Some(last) = col_widths.last_mut() {
                    *last += residual;
                }
            }
        }
        col_widths
    }

    /// 행 높이 계산 (MeasuredTable 우선, 없으면 셀/병합/컨텐츠 기반)
    pub(crate) fn resolve_row_heights(
        &self,
        table: &crate::model::table::Table,
        col_count: usize,
        row_count: usize,
        measured_table: Option<&MeasuredTable>,
        styles: &ResolvedStyleSet,
        relaxed_pad: bool,
    ) -> Vec<f64> {
        self.resolve_row_heights_trusting_declared(
            table,
            col_count,
            row_count,
            measured_table,
            styles,
            relaxed_pad,
            true,
        )
    }

    /// [#3386] `allow_declared_trust=false` 면 선언 높이 신뢰(합 가드 완화)를 끈다.
    ///
    /// **조각(fragment) 렌더 경로 전용**이다. 조각은 자식 내용을 감싸려고 노드를
    /// `content_bottom` 까지 키우는데(`table_partial.rs`), 행을 선언으로 줄이면 칸
    /// 내용이 그 행에 안 들어가 정확히 `pad_top`(1.88px) 만큼 삐져나온다
    /// (`issue_2439` 실측). 분할되지 않은 표에는 그 성장 경로가 없고 실제로도 넘치지
    /// 않는다(`issue1663` 글자 baseline 이 행 바닥보다 9px 위).
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn resolve_row_heights_trusting_declared(
        &self,
        table: &crate::model::table::Table,
        col_count: usize,
        row_count: usize,
        measured_table: Option<&MeasuredTable>,
        styles: &ResolvedStyleSet,
        relaxed_pad: bool,
        allow_declared_trust: bool,
    ) -> Vec<f64> {
        self.declared_trust_allowed.set(allow_declared_trust);
        let out = self.resolve_row_heights_with_common_fit(
            table,
            col_count,
            row_count,
            measured_table,
            styles,
            true,
            relaxed_pad,
            false,
        );
        self.declared_trust_allowed.set(true);
        // 재귀 측정은 자체 paint 높이를 반환하되, 스캔이 명시적으로 게시한
        // 앞 행의 물리 원점까지 다른 계획으로 덮어쓰지 않는다.
        self.seed_stored_frame_rows(table, &out);
        out
    }

    /// [Task #2211] 셀의 전 문단이 저장 LINE_SEG 를 보유하는지 — 보유 셀은
    /// 한컴이 저장 시 셀 h 를 콘텐츠에 맞춰 확정했으므로 행 성장 판정에서
    /// 저장 지오메트리를 그대로 신뢰한다 (#2112 계보). 합성 seg(tag bit31)는
    /// 저장으로 치지 않는다 — height_measurer 와 동일 술어.
    fn cell_has_stored_line_segs(cell: &crate::model::table::Cell) -> bool {
        !cell.paragraphs.is_empty()
            && cell
                .paragraphs
                .iter()
                .all(|p| !crate::renderer::para_has_no_stored_line_segs(p))
    }

    /// 앞 행의 저장 상자와 현재 줄 끝이 선언된 첫 표 frame을 닫는가.
    /// 잉크 뒤 빈 밴드도 그 frame에 속하지만 다음 원점0 줄은 별도 소유다.
    /// 작은 행 내부 reset도 전체 표의 물리 경계일 수 있다. 셀 자체가 본문
    /// 절반보다 작은지만 보면 2+2 저장 줄을 3+1 또는 4+0으로 소비한다.
    /// 선행 행은 control-free 저장 줄만으로 계산 가능해야 하며, 그 안에
    /// 이미 reset이 있으면 첫 frame의 합을 증명할 수 없어 적용하지 않는다.
    fn stored_row_reset_closes_declared_frame(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        previous: &crate::model::paragraph::LineSeg,
    ) -> bool {
        if !(self.profile.get().hwp5_stored_pagination_layout()
            || self.profile.get().hwpx_stored_layout())
            || cell.row == 0
            || cell.row_span != 1
            || !Self::cell_has_stored_line_segs(cell)
            || cell.paragraphs.iter().any(|p| !p.controls.is_empty())
            || table.common.treat_as_char
            || table.common.height == 0
            || !matches!(
                table.layout_page_break(),
                crate::model::table::TablePageBreak::RowBreak
            )
        {
            return false;
        }
        let mut preceding_vpos = None;
        let mut found_previous = false;
        for seg in cell.paragraphs.iter().flat_map(|p| &p.line_segs) {
            if seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
                || preceding_vpos.is_some_and(|vpos| seg.vertical_pos < vpos)
            {
                return false;
            }
            if std::ptr::eq(seg, previous) {
                found_previous = true;
                break;
            }
            preceding_vpos = Some(seg.vertical_pos);
        }
        if !found_previous {
            return false;
        }
        let mut prefix = 0i64;
        for row in 0..cell.row {
            let mut row_height = None;
            for prior in table
                .cells
                .iter()
                .filter(|c| c.row == row && c.row_span == 1)
            {
                if !Self::cell_has_stored_line_segs(prior)
                    || prior.paragraphs.iter().any(|p| !p.controls.is_empty())
                {
                    return false;
                }
                let mut previous_vpos = None;
                let mut ink_end = 0i64;
                for seg in prior.paragraphs.iter().flat_map(|p| &p.line_segs) {
                    if seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
                        || previous_vpos.is_some_and(|vpos| seg.vertical_pos < vpos)
                    {
                        return false;
                    }
                    previous_vpos = Some(seg.vertical_pos);
                    ink_end = ink_end.max(i64::from(seg.vertical_pos) + i64::from(seg.line_height));
                }
                let padding = prior.effective_padding(&table.padding);
                let height = (ink_end + i64::from(padding.top) + i64::from(padding.bottom))
                    .max(i64::from(prior.height));
                row_height = Some(row_height.unwrap_or(0i64).max(height));
            }
            let Some(height) = row_height else {
                return false;
            };
            prefix += height + i64::from(table.cell_spacing);
        }
        let padding = cell.effective_padding(&table.padding);
        let frame_end = prefix
            + i64::from(previous.vertical_pos)
            + i64::from(previous.line_height)
            + i64::from(padding.top)
            + i64::from(padding.bottom);
        let declared_frame = i64::from(table.common.height);
        if (frame_end - declared_frame).abs() <= 2 {
            return true;
        }
        if self.profile.get().session_edited()
            || self
                .render_normalization
                .borrow()
                .cell_frame_reflowed(table, cell)
            || cell.dirty_flag
            || previous.vertical_pos <= 0
            || previous.line_spacing < 0
            || cell.height > i32::MAX as u32
            || table
                .cells
                .iter()
                .filter(|prior| prior.row <= cell.row && prior.row_span == 1)
                .any(|prior| {
                    prior.dirty_flag
                        || prior.paragraphs.iter().any(|para| {
                            para.stored_text_partition_is_dirty() || para.cell_format_vpos_dirty
                        })
                })
        {
            return false;
        }
        // A reset inside this paragraph proves a different source owner. The
        // first frame may retain blank space after its ink, but cannot consume
        // the next line's full occupancy as if its local origin had advanced.
        cell.paragraphs.iter().any(|para| {
            para.line_segs.windows(2).any(|pair| {
                let next = &pair[1];
                std::ptr::eq(&pair[0], previous)
                    && next.vertical_pos == 0
                    && next.line_height > 0
                    && next.text_start > previous.text_start
                    && next.column_start == previous.column_start
                    && next.segment_width > 0
                    && next.segment_width == previous.segment_width
                    && next.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
                    && frame_end < declared_frame
                    && declared_frame
                        < frame_end + i64::from(previous.line_spacing) + i64::from(next.line_height)
                    && declared_frame < prefix + i64::from(cell.height)
                    && self.stored_row_cut_has_shared_ink_end(
                        table,
                        cell,
                        previous,
                        declared_frame - prefix,
                    )
            })
        })
    }

    /// 전체 행이 남은 공간에 들어가더라도 선언 frame이 행 중간에서 끝나면
    /// 먼저 RowCut을 선택해야 한다. 일반 whole-row fast path도 같은 원장을 본다.
    pub(crate) fn row_has_declared_stored_frame(
        &self,
        table: &crate::model::table::Table,
        row: usize,
    ) -> bool {
        self.cells_starting_on_row(table, row).filter(|cell| cell.row_span == 1)
            .any(|cell| {
                cell.paragraphs.iter().any(|para| {
                    para.line_segs.windows(2).any(|pair| {
                        pair[1].vertical_pos < pair[0].vertical_pos
                            && self.stored_row_reset_closes_declared_frame(cell, table, &pair[0])
                    })
                })
            })
    }

    /// [#3386] 모든 행의 측정 높이가 정확히 `선언 + 그 셀의 상하 안 여백` 인가.
    ///
    /// 이 서명이면 측정기가 선언 높이를 **내용 높이**로 오해해 여백을 덧붙인 것이다
    /// (한/글은 `cellSz height` 를 여백 포함으로 쓴다). 행마다 같은 상수가 붙는 것이
    /// 판별자다 — 한 행이라도 어긋나면 실콘텐츠 성장이 섞인 표이므로 손대지 않는다.
    fn every_row_is_declared_plus_cell_padding(
        &self,
        table: &crate::model::table::Table,
        row_count: usize,
        decl: &[f64],
        rh: &[f64],
    ) -> bool {
        let mut pad_v = vec![f64::NAN; row_count];
        for cell in &table.cells {
            let r = cell.row as usize;
            if r >= row_count {
                return false;
            }
            let p = hwpunit_to_px(cell.padding.top as i32, self.dpi)
                + hwpunit_to_px(cell.padding.bottom as i32, self.dpi);
            if pad_v[r].is_nan() {
                pad_v[r] = p;
            } else if (pad_v[r] - p).abs() > 0.01 {
                // 같은 행 안에서 여백이 갈리면 서명이 아니다.
                return false;
            }
        }
        if pad_v.iter().any(|p| p.is_nan() || *p <= 0.01) {
            return false;
        }
        (0..row_count).all(|r| (rh[r] - (decl[r] + pad_v[r])).abs() <= 0.5)
    }

    /// [#3386] MeasuredTable 행높이를 행별 저장 선언(cellSz)으로 교정한다.
    /// 발동 조건(전부 충족 시에만):
    /// - 모든 셀이 row_span==1 이고, 저장 LINE_SEG를 보유하거나 모든 **내용 셀**이
    ///   저장 LINE_SEG 없는 ViewText 격자다(빈 셀의 synthetic LINE_SEG는 제외)
    /// - 모든 행에 유효 선언 높이 존재(cell.height < 0x8000_0000)
    /// - 선언 합 == 측정 합 (±1.5px; 총높이 보존 → 쪽수·후속 흐름 불변)
    /// - 행별 |선언-측정| <= max(12px, 선언의 15%) (실콘텐츠 성장 행 보호)
    fn trust_declared_row_heights(
        &self,
        table: &crate::model::table::Table,
        row_count: usize,
        rh: &mut [f64],
    ) {
        if row_count == 0 || rh.len() < row_count || !self.declared_trust_allowed.get() {
            return;
        }
        let viewtext_content_grid = table.cells.iter().all(|cell| {
            // 저장 줄 없는 ViewText 텍스트 격자만 선언 프레임을 재사용한다.
            // 빈 문자열인 그림/표 호스트도 실제 점유 높이가 있다. 그 높이가
            // 우연히 cellSz와 같다고 안 여백까지 중복으로 판정하면, 측정에서
            // 확보한 개체와 여백의 공간을 paint에서 다시 줄이게 된다 (#8576).
            let has_object = cell.paragraphs.iter().any(|paragraph| {
                paragraph.controls.iter().any(|control| {
                    matches!(
                        control,
                        Control::Picture(_)
                            | Control::Shape(_)
                            | Control::Table(_)
                            | Control::Equation(_)
                            | Control::Form(_)
                    )
                })
            });
            let has_visible_content = cell.paragraphs.iter().any(|paragraph| {
                paragraph
                    .text
                    .chars()
                    .any(|ch| ch > '\u{001F}' && ch != '\u{FFFC}')
            });
            !has_object
                && (!has_visible_content
                    || cell
                        .paragraphs
                        .iter()
                        .all(crate::renderer::para_has_no_stored_line_segs))
        });
        let mut decl = vec![f64::NAN; row_count];
        for cell in &table.cells {
            if cell.row_span != 1 {
                return;
            }
            if !viewtext_content_grid && !Self::cell_has_stored_line_segs(cell) {
                return;
            }
            let r = cell.row as usize;
            if r >= row_count || cell.height >= 0x8000_0000 {
                return;
            }
            let h = hwpunit_to_px(cell.height as i32, self.dpi);
            if decl[r].is_nan() || h > decl[r] {
                decl[r] = h;
            }
        }
        if decl.iter().any(|d| d.is_nan()) {
            return;
        }
        // [hwpx-cowork] 2026-11-26 R7B: 저장 줄 없는 칸이 있는 격자는 한/글이
        // 칸 글을 다시 짓고 행 높이 = max(선언, 위 여백 + 글 높이 + 아래 여백)이다(R7C master-table 64/64 검산).
        // 쪽 나눔(MeasuredTable)도 그 값으로 흐름을 잡으므로,
        // 내용이 선언을 넘는 행을 그리기에서만 선언으로 줄이면 측정과 그리기가 갈린다(compatlimitw MS_WORD 떠 있는 표:
        // 쪽 나눔 4,245 / 그리기 3,998; #3386 의 '선언 + 안 여백' 서명이 0.49px 로 우연히 맞았다).
        // 저장 줄이 모두 있는 칸(한/글이 저장한 행 상자)은 종전 그대로 선언을 믿는다.
        if viewtext_content_grid
            && !table.cells.iter().all(Self::cell_has_stored_line_segs)
            && (0..row_count).any(|r| rh[r] > decl[r] + 0.5)
        {
            return;
        }
        let decl_sum: f64 = decl.iter().sum();
        let measured_sum: f64 = rh[..row_count].iter().sum();
        // The object box can independently confirm content plus padding.
        // Uniform `cellSz + padding` is not, by itself, evidence that padding
        // was counted twice: Hancom also stores minimum cellSz values under a
        // larger, content-sized object box. Preserve the measured rows when
        // that box agrees with their sum, rather than shrinking only paint.
        if table.common.height > 0
            && table.common.height < 0x8000_0000
            && crate::renderer::px_to_hwpunit(measured_sum, self.dpi) == table.common.height as i32
            && crate::renderer::px_to_hwpunit(decl_sum, self.dpi) != table.common.height as i32
        {
            return;
        }
        if (decl_sum - measured_sum).abs() > 1.5 {
            // [#3386] 합이 다른데도 신뢰해야 하는 한 갈래 — **모든 행이 정확히
            // `선언 + 셀 상하 안 여백`** 인 경우다.
            //
            // `samples/issue1663_coanchored_float_orphan.hwpx` 2쪽(21행 2열) 실측:
            //
            // ```text
            // 선언 cellSz height=2800HU=37.33px · cellMargin top/bottom 141+141=282HU=3.76px
            // 한/글 행 간격 37.3 (2020·2024·재생성 세 판 동일)
            // rhwp  행 간격 41.09 = 37.33 + 3.76        ← 전 행 균일
            // ```
            //
            // 한/글은 `cellSz height` 를 **여백 포함 행 높이**로 쓰는데 측정기가
            // 내용 높이로 보고 여백을 덧붙인 것이다. 행마다 같은 상수가 붙으므로
            // 합 보존 가드에 걸려 종전에는 교정되지 않았다.
            //
            // ⚠ 총높이가 줄어드는 방향이라 쪽수에 영향을 줄 수 있다. 그래서
            // **전 행이 같은 서명**일 때로만 좁힌다 — 한 행이라도 실콘텐츠로 자란
            // 표는 여기 걸리지 않는다.
            if !self.every_row_is_declared_plus_cell_padding(table, row_count, &decl, rh) {
                return;
            }
        }
        for r in 0..row_count {
            if (decl[r] - rh[r]).abs() > (decl[r] * 0.15).max(12.0) {
                return;
            }
        }
        rh[..row_count].copy_from_slice(&decl);
    }

    // `col_count` 는 본문에서 쓰이지 않고 재귀 호출로만 넘어가지만, 두 래퍼와
    // 시그니처를 맞춰 두는 편이 호출부를 읽기 쉽다 (#6442 의 재시도 경로가
    // 이 재귀를 만들었다).
    #[allow(clippy::only_used_in_recursion)]
    fn resolve_row_heights_with_common_fit(
        &self,
        table: &crate::model::table::Table,
        col_count: usize,
        row_count: usize,
        measured_table: Option<&MeasuredTable>,
        styles: &ResolvedStyleSet,
        fit_common_height: bool,
        relaxed_pad: bool,
        suppress_unused_padding: bool,
    ) -> Vec<f64> {
        // 줄 구성, 중첩 본체 높이 조회와 실제 배치가 같은 재조판 측정을 소비한다.
        // [hwpx-cowork]. 표 기록 20000HU에서도 한/글이 그린 9300HU의
        // 보호 행들을 그대로 배치한다. 첫 300HU 행도 내용 높이만큼 늘리지 않는다.
        if let Some(rows) = table.protected_plain_grid_rows() {
            return rows.map(|h| hwpunit_to_px(h, self.dpi)).collect();
        }
        // layout_table 진입점에서만 공급하면 중간 높이 조회가 옛 선언으로 되돌린다.
        let inline_measured = measured_table
            .is_none()
            .then(|| {
                crate::renderer::composer::measured_reflow_inline_table(table, styles, self.dpi)
            })
            .flatten();
        let measured_table = measured_table.or(inline_measured.as_ref());
        // None으로 들어오는 중첩 본체 조회에는 예약 전량이 아니라 실제 물리 행을 준다.
        // 명시적인 MeasuredTable 소비자는 기존 예약/paint 분리 경로를 유지한다.
        if measured_table.is_none() {
            if let Some(frames) = self
                .measured_reflow_block_table(table, styles)
                .and_then(|measured| measured.row_frame_heights.clone())
            {
                return frames;
            }
        }
        let stored_opening_frame = (!self.profile.get().session_edited()
            && (self.profile.get().hwpx_stored_layout()
                || self.profile.get().hwp5_stored_pagination_layout())
            && !self
                .render_normalization
                .borrow()
                .table_text_reflowed(table))
        .then(|| {
            self.render_normalization
                .borrow()
                .stored_opening_row_frame(table)
        })
        .flatten();
        if !self.profile.get().session_edited()
            && (self.profile.get().hwpx_stored_layout()
                || self.profile.get().hwp5_stored_pagination_layout())
            && !self
                .render_normalization
                .borrow()
                .table_text_reflowed(table)
        {
            if let Some(rows) = crate::renderer::float_placement::stored_complete_row_frame_heights(
                table,
            )
            .or_else(|| {
                crate::renderer::float_placement::stored_plain_object_row_frame_heights(table)
            }) {
                return rows
                    .iter()
                    .map(|height| hwpunit_to_px(*height, self.dpi))
                    .collect();
            }
        }
        if let Some(mt) = measured_table {
            let picture_frame = (self.profile.get().hwpx_stored_layout()
                && !self.profile.get().session_edited())
            .then(|| {
                crate::renderer::height_measurer::fit_stored_inline_picture_frame(
                    mt, table, self.dpi,
                )
            })
            .flatten();
            let mt = picture_frame.as_ref().unwrap_or(mt);
            let hwpx_no_adjust_fitted = (self.profile.get().hwpx_stored_layout()
                && !self.profile.get().session_edited())
            .then(|| {
                crate::renderer::height_measurer::fit_stored_hwpx_no_adjust_rowspans(
                    mt, table, self.dpi,
                )
            })
            .flatten();
            let mt = hwpx_no_adjust_fitted.as_ref().unwrap_or(mt);
            let hwpx_inline_fitted = (self.profile.get().hwpx_stored_layout()
                && !self.profile.get().session_edited())
            .then(|| {
                crate::renderer::height_measurer::trim_stored_hwpx_inline_row_trailing_spacing(
                    mt, table, self.dpi,
                )
            })
            .flatten();
            let mt = hwpx_inline_fitted.as_ref().unwrap_or(mt);
            // `TypesetEngine::format_table` uses this same narrow replacement for
            // native HWP5 empty RowBreak hosts.  Layout must consume the identical
            // row geometry: otherwise pagination reserves the declared tail height
            // but the SVG layout paints the old over-measured table and moves every
            // following table back down (76076 p81→82).  The helper verifies the
            // actual last-row 1×1 block-child shape and the bounded drift; this
            // outer gate confines it to the native TopAndBottom RowBreak contract.
            let native_rowbreak_nested_tail = self.profile.get().hwp5_stored_pagination_layout()
                && !table.common.treat_as_char
                && matches!(table.common.text_wrap, TextWrap::TopAndBottom)
                && matches!(table.common.vert_rel_to, VertRelTo::Para)
                && matches!(table.layout_page_break(), TablePageBreak::RowBreak)
                && table.row_count > 1
                && table.cells.iter().all(|cell| cell.row_span == 1);
            // [#5906] 마지막 행이 저장 선언으로만 잡힌 표의 초과분 회수도 같은
            // 이유로 조판/페인트가 함께 봐야 한다 — typeset 은 줄어든 tail 로
            // 쪽을 잡는데 페인트가 원래 높이를 그리면 표가 본문 밖으로 넘친다.
            let native_rowbreak_declared_tail = !self.profile.get().session_edited()
                && (self.profile.get().hwp5_stored_pagination_layout()
                    || self.profile.get().hwpx_stored_layout())
                && !self
                    .render_normalization
                    .borrow()
                    .table_text_reflowed(table)
                && !self
                    .render_normalization
                    .borrow()
                    .nested_table_has_reflowed_host(table)
                && !table.common.treat_as_char
                && matches!(table.common.text_wrap, TextWrap::TopAndBottom)
                && matches!(table.common.vert_rel_to, VertRelTo::Para)
                && matches!(
                    table.layout_page_break(),
                    TablePageBreak::RowBreak | TablePageBreak::CellBreak
                )
                && table.row_count > 1;
            let tail_fitted = native_rowbreak_nested_tail
                .then(|| fit_measured_table_nested_tail_to_declared_height(mt, table, self.dpi))
                .flatten()
                .or_else(|| {
                    native_rowbreak_declared_tail
                        .then(|| {
                            fit_measured_table_declared_tail_to_declared_height(mt, table, self.dpi)
                        })
                        .flatten()
                });
            let measured = tail_fitted.as_ref().unwrap_or(mt);
            let mut rh = measured.row_heights.clone();
            rh.resize(row_count, hwpunit_to_px(400, self.dpi));
            // [#3386] 행별 저장-선언 신뢰(렌더 전용): 전 셀이 rowspan 없이 저장
            // LINE_SEG 를 보유하고 행별 선언(cellSz)이 모두 존재하며, 선언 합이
            // 측정 합과 일치(±1.5px)하고 행별 편차가 max(12px,15%) 이내면 행
            // 경계는 선언을 따른다. 한글 PDF 실측(156678235 p5 pi=46): 한글
            // 행경계 == cellSz [22.4,41.9,69.4], rhwp 측정 재분배 [19.8,44.8,
            // 69.1] 은 폰트 메트릭 차로 행 경계만 드리프트 — 총높이 동일.
            self.trust_declared_row_heights(table, row_count, &mut rh);
            // 측정된 TAC 행은 셀 내용과 저장 프레임을 이미 반영한다.
            // 여기서 개체 선언을 최소 높이로 다시 적용하면 회수한 낡은
            // 프레임이 paint에서 부활하여 조판과 실제 표 높이가 달라진다.
            if fit_common_height && !table.common.treat_as_char && stored_opening_frame.is_none() {
                self.fit_row_heights_to_common_height(table, &mut rh);
            }
            if let Some(frame) = &stored_opening_frame {
                frame.apply_to(&mut rh, self.dpi);
            }
            return rh;
        }

        // 1단계: row_span==1인 셀에서 개별 행 높이 추출
        let coincident_source_height = |cell: &crate::model::table::Cell| {
            ((self.profile.get().hwp5_stored_pagination_layout()
                || self.profile.get().hwpx_stored_layout())
                && !self.profile.get().session_edited()
                && !self
                    .render_normalization
                    .borrow()
                    .table_text_reflowed(table))
            .then(|| {
                crate::renderer::float_placement::stored_coincident_empty_cell_height(cell, table)
            })
            .flatten()
            .map(|height| hwpunit_to_px(height, self.dpi))
        };
        let mut row_heights = vec![0.0f64; row_count];
        // 행별 **컨텐츠** 하한 — 2단계 축소 규칙(#5910)의 바닥. HeightMeasurer 미러.
        let mut content_row_floor = vec![0.0f64; row_count];
        for cell in &table.cells {
            if cell.row_span == 1 && (cell.row as usize) < row_count {
                let r = cell.row as usize;
                if cell.height < 0x80000000 {
                    let h = coincident_source_height(cell)
                        .unwrap_or_else(|| hwpunit_to_px(cell.height as i32, self.dpi));
                    if h > row_heights[r] {
                        row_heights[r] = h;
                    }
                }
            }
        }

        // 1-b단계: 셀 내 실제 컨텐츠 높이 계산
        for cell in &table.cells {
            if cell.row_span == 1 && (cell.row as usize) < row_count {
                let r = cell.row as usize;
                let (pad_left, pad_right, pad_top, pad_bottom) =
                    self.resolve_cell_padding(cell, table);

                // LINE_SEG의 line_height에 이미 셀 내 중첩 표 높이가 반영되어 있으므로
                // controls_height를 별도로 더하면 이중 계산됨
                // [Task #2211] 저장 LINE_SEG 보유 셀의 줄 흐름은 성장 판정에 pad 를
                // 더하지 않는다 — 한컴 저장 h 는 콘텐츠에 꽉 맞게 저장되며(빈 셀
                // lh=h), pad 가산 시 그런 행마다 +pad 상하합(주보 p1: 행당 +282HU)씩
                // 부풀어 하단이 절단된다. 개체 기반 지오메트리(Square bottom 등,
                // #1486 p19)와 LINE_SEG 부재(합성 줄) 셀은 pad 포함 유지.
                let required_height = if let Some(frame) =
                    self.stored_inline_content_frame(cell, table)
                {
                    hwpunit_to_px(frame.body_height_hu, self.dpi)
                } else if cell.text_direction != 0 {
                    // 세로쓰기: line_seg.segment_width가 열의 세로 길이
                    self.calc_vertical_cell_content_height(&cell.paragraphs) + pad_top + pad_bottom
                } else {
                    let cell_w_px = hwpunit_to_px(cell.width as i32, self.dpi)
                        * self.render_table_width_scale(table);
                    let inner_width = crate::renderer::composer::cell_inner_text_width(
                        cell_w_px, pad_left, pad_right, self.dpi,
                    );
                    let (line_based, object_based) = self.calc_cell_paragraphs_content_parts(
                        &cell.paragraphs,
                        styles,
                        inner_width,
                        cell.composition_line_wrap(crate::renderer::px_to_hwpunit(inner_width, self.dpi)),
                    );
                    // [#3386] 저장 cellSz 가 저장 줄 흐름보다 작은 모순 셀은 한글이
                    // 줄 흐름 + 상하 여백으로 재성장한다 (156678235 p5 내부 표 r0:
                    // cellSz 3.8px·lineseg 14.7px → 한글 PDF 실측 18.4px = 14.7+1.9×2).
                    // 선언이 줄 흐름을 수용하는 셀은 종전대로 pad 미가산 (#2211 유지).
                    let stored_frame_end =
                        crate::renderer::float_placement::stored_hwpx_no_adjust_cell_content_end(
                            cell,
                            table,
                            self.dpi,
                            self.profile.get().hwpx_stored_layout(),
                            self.profile.get().session_edited(),
                            self.render_normalization
                                .borrow()
                                .table_text_reflowed(table),
                            relaxed_pad,
                        );
                    let line_req = if let Some(height) =
                        self.stored_plain_closed_cell_height(cell, table, styles)
                    {
                        height
                    } else if let Some(end) = stored_frame_end {
                        end
                    } else if relaxed_pad && Self::cell_has_stored_line_segs(cell) {
                        let decl_h = if cell.height < 0x8000_0000 {
                            hwpunit_to_px(cell.height as i32, self.dpi)
                        } else {
                            f64::MAX
                        };
                        // [#7972] 모순 셀의 재성장 여백은 **실효** 안 여백이다 — `hasMargin=0`
                        // 칸의 보존 cellMargin 은 한/글이 쓰지 않는다. 표 안 여백 141HU 인
                        // 156678235(#3386: 14.7 + 1.9×2 = 18.4px)와 표 안 여백 0 인 #7872 〈보기〉
                        // (12.0px, 보존 cellMargin 141 무시)가 같은 규칙이다. 걸침 칸 경로(아래
                        // 1-c)와 측정(`Cell::effective_padding`)도 이미 실효 여백을 쓴다.
                        let effective_pad_v = hwpunit_to_px(
                            cell.effective_vertical_padding_hu(&table.padding),
                            self.dpi,
                        );
                        let pad_v = (pad_top + pad_bottom).max(effective_pad_v);
                        self.stored_plain_cell_content_minimum(
                            cell,
                            table,
                            line_based,
                            effective_pad_v,
                        )
                        .unwrap_or_else(|| {
                            crate::renderer::float_placement::stored_text_cell_required_height(
                                line_based, decl_h, pad_v,
                            )
                        })
                    } else {
                        line_based + pad_top + pad_bottom
                    };
                    let object_req = if object_based > 0.0 {
                        object_based + pad_top + pad_bottom
                    } else {
                        0.0
                    };
                    line_req.max(object_req)
                };
                let required_height = coincident_source_height(cell).unwrap_or(required_height);
                if required_height > content_row_floor[r] {
                    content_row_floor[r] = required_height;
                }
                if required_height > row_heights[r] {
                    row_heights[r] = required_height;
                }
            }
        }

        // The fallback consumes the same source opening frame as measurement.
        for (row, height) in row_heights.iter_mut().enumerate() {
            if let Some(frame) = self.stored_span_opening_frame(table, row) {
                let minimum = hwpunit_to_px(frame.height_hu, self.dpi);
                *height = height.max(minimum);
                content_row_floor[row] = content_row_floor[row].max(minimum);
            }
        }

        let initial_span_rows = row_heights.clone();
        let mut span_content_requirements = Vec::new();
        // 2단계: 병합 셀에서 미지 행 높이를 반복적으로 해결
        {
            let mut constraints: Vec<(usize, usize, f64)> = Vec::new();
            for cell in &table.cells {
                let r = cell.row as usize;
                let span = cell.row_span as usize;
                if span > 1 && r + span <= row_count && cell.height < 0x80000000 {
                    // 제약은 순수 행 높이 합이다. 셀 선언에 포함된 내부 행 간격은
                    // 측정과 배치에서 같은 방식으로 먼저 제외한다.
                    let total_h = hwpunit_to_px(cell.height as i32, self.dpi)
                        - hwpunit_to_px(1, self.dpi) * table.inner_cell_spacing_hu(span) as f64;
                    if let Some(existing) = constraints.iter_mut().find(|x| x.0 == r && x.1 == span)
                    {
                        if total_h > existing.2 {
                            existing.2 = total_h;
                        }
                    } else {
                        constraints.push((r, span, total_h));
                    }
                }
            }
            constraints.sort_by_key(|&(_, span, _)| span);
            crate::renderer::height_measurer::solve_rowspan_row_heights(
                &constraints,
                &mut row_heights,
            );
            // [#5910] 반대 방향 모순(병합 선언 < 걸친 행들의 단일행 선언 합)은
            // 마지막 걸침 행을 줄여 닫는다 — HeightMeasurer 2-b 와 동일 규칙.
            let shrink = self.indexed_rowspan_declared_overflow_shrink(table);
            for (r, &hu) in shrink.iter().enumerate().take(row_count) {
                if hu == 0 {
                    continue;
                }
                let shrunk = row_heights[r] - hwpunit_to_px(hu as i32, self.dpi);
                row_heights[r] = shrunk.max(content_row_floor[r]);
            }
        }

        // 2-b단계: 병합 셀 컨텐츠 높이 > 결합 행 높이이면 마지막 행 확장
        for (cell_index, cell) in table.cells.iter().enumerate() {
            let r = cell.row as usize;
            let span = cell.row_span as usize;
            if span > 1 && r + span <= row_count {
                let (pad_left, pad_right, pad_top, pad_bottom) =
                    self.resolve_cell_padding(cell, table);
                let cell_w_px = hwpunit_to_px(cell.width as i32, self.dpi)
                    * self.render_table_width_scale(table);
                let inner_width = crate::renderer::composer::cell_inner_text_width(
                    cell_w_px, pad_left, pad_right, self.dpi,
                );
                // LINE_SEG의 line_height에 이미 셀 내 중첩 표 높이가 반영되어 있으므로
                // controls_height를 별도로 더하면 이중 계산됨
                // [Task #2211] 1-b 와 동일 — 저장 LINE_SEG 줄 흐름은 pad 미가산,
                // 개체 기반 지오메트리는 pad 가산 유지.
                let (line_based, object_based) =
                    self.calc_cell_paragraphs_content_parts(&cell.paragraphs, styles, inner_width, cell.composition_line_wrap(crate::renderer::px_to_hwpunit(inner_width, self.dpi)));
                // [#3386] 1-b 와 동일 — 모순 선언(span 합) 초과 성장 시 여백 가산.
                let stored_frame_end =
                    crate::renderer::float_placement::stored_hwpx_no_adjust_cell_content_end(
                        cell,
                        table,
                        self.dpi,
                        self.profile.get().hwpx_stored_layout(),
                        self.profile.get().session_edited(),
                        self.render_normalization
                            .borrow()
                            .table_text_reflowed(table),
                        relaxed_pad,
                    );
                let line_req = if let Some(height) =
                    self.stored_plain_closed_cell_height(cell, table, styles)
                {
                    height
                } else if let Some(end) = stored_frame_end {
                    end
                } else if relaxed_pad && Self::cell_has_stored_line_segs(cell) {
                    let decl_h = if cell.height < 0x8000_0000 {
                        hwpunit_to_px(cell.height as i32, self.dpi)
                    } else {
                        f64::MAX
                    };
                    let raw_pad_v =
                        hwpunit_to_px(cell.effective_vertical_padding_hu(&table.padding), self.dpi);
                    let pad_v = (pad_top + pad_bottom).max(raw_pad_v);
                    self.stored_plain_cell_content_minimum(cell, table, line_based, raw_pad_v)
                        .unwrap_or_else(|| {
                            crate::renderer::float_placement::stored_text_cell_required_height(
                                line_based, decl_h, pad_v,
                            )
                        })
                } else {
                    line_based + pad_top + pad_bottom
                };
                let object_req = if object_based > 0.0 {
                    object_based + pad_top + pad_bottom
                } else {
                    0.0
                };
                let required_height = line_req.max(object_req);
                span_content_requirements.push((cell_index, required_height));
                let combined: f64 = (r..r + span).map(|i| row_heights[i]).sum::<f64>()
                    + hwpunit_to_px(1, self.dpi) * table.inner_cell_spacing_hu(span) as f64;
                #[cfg(not(target_arch = "wasm32"))]
                if std::env::var_os("RHWP_DIAG_ROWH").is_some() {
                    eprintln!(
                        "DIAG_SPANH layout id={} r={r} c={} span={span} declared={:.6} lines={line_based:.6} objects={object_based:.6} required={required_height:.6} combined={combined:.6}",
                        table.common.instance_id, cell.col,
                        hwpunit_to_px(cell.height as i32, self.dpi)
                    );
                }
                if required_height > combined {
                    let deficit = required_height - combined;
                    row_heights[r + span - 1] += deficit;
                }
            }
        }

        if let Some(heights) = Self::resolve_span_content_requirements(
            table,
            &span_content_requirements,
            &initial_span_rows,
            &content_row_floor,
            &self.indexed_rowspan_declared_overflow_shrink(table),
            self.dpi,
            &self.render_normalization.borrow(),
        ) {
            row_heights = heights;
        }

        // 3단계: 측정과 같은 저장 그리드의 미결 행 기본값을 소비한다.
        let profile = self.profile.get();
        let stored = !profile.session_edited()
            && (profile.hwp5_stored_pagination_layout() || profile.hwpx_stored_layout())
            && !self
                .render_normalization
                .borrow()
                .table_text_reflowed(table);
        for r in 0..row_count {
            if row_heights[r] <= 0.0 {
                row_heights[r] =
                    hwpunit_to_px(Self::unresolved_row_default_hu(table, r, stored), self.dpi);
            }
        }
        // [#6442] 쓰이지 않는 안 여백 필드(`apply_inner_margin=false`)의 쓰레기값이
        // 행을 부풀려 표가 **자기 선언 높이 밖으로** 나갔으면, 그 값을 빼고 한 번 다시
        // 잰다. 값만 보면 정상 문서(#1921 59043)의 같은 형상과 구분되지 않으므로
        // **결과**로 가른다 — 표가 제 선언 안에 들어가는 한 종전 값을 그대로 쓴다.
        if !suppress_unused_padding
            && self.unused_padding_overflows_declared_table(table, &row_heights)
        {
            return self.resolve_row_heights_with_common_fit(
                table,
                col_count,
                row_count,
                measured_table,
                styles,
                fit_common_height,
                relaxed_pad,
                true,
            );
        }
        // 캐시 없는 중첩 표도 측정 경로와 같은 끝 행의 저장 내용 하한을 쓴다.
        // 앞 행을 비례 축소하지 않고 선언 총높이 안의 빈 여유만 회수한다.
        if stored
            && !self
                .render_normalization
                .borrow()
                .nested_table_has_reflowed_host(table)
            && !table.common.treat_as_char
            && matches!(table.common.text_wrap, TextWrap::TopAndBottom)
            && matches!(table.common.vert_rel_to, VertRelTo::Para)
            && matches!(
                table.layout_page_break(),
                TablePageBreak::RowBreak | TablePageBreak::CellBreak
            )
        {
            if let Some(fitted) =
                crate::renderer::height_measurer::fit_stored_declared_tail_row_heights(
                    &row_heights,
                    hwpunit_to_px(table.cell_spacing as i32, self.dpi),
                    table,
                    self.dpi,
                )
            {
                row_heights = fitted;
            }
        }
        if fit_common_height && stored_opening_frame.is_none() {
            // [hwpx-cowork] 2026-11-04 측정표 없는 경로(표 칸·글상자·머리말·꼬리말·각주 안 표)는 아직
            // 표 안 여백·칸 여백을 행 높이에 넣지 않는다(개체 변수 검정 X9 — r5/nested 과제). 그 모자람을
            // 지금은 `hp:sz height` 가 메우고 있어(재저장본 머리말 표 3360 ↔ 기록값 없이 3218), 이 경로만
            // 종전대로 기록 높이를 최소 높이로 쓴다. X9 가 고쳐지면 `fit_row_heights_to_common_height` 로 바꾼다.
            self.fit_row_heights_to_height_hu(table, &mut row_heights, table.declared_height_hu().or(
                (table.common.height > 0).then_some(table.common.height),
            ));
        }
        if let Some(frame) = &stored_opening_frame {
            frame.apply_to(&mut row_heights, self.dpi);
        }
        if stored && (profile.hwp5_stored_pagination_layout() || profile.hwp5_origin_hwpx()) {
            crate::renderer::table_row_frame::project_first_rowspan_frame(
                table,
                &mut row_heights,
                &content_row_floor,
                &span_content_requirements,
                self.dpi,
            );
        }
        row_heights
    }

    /// [#6442] 표 선언 높이 대비 이 배수를 넘으면 "표가 제 선언을 감당 못 한다"로 본다.
    /// 대산항 출입증 중첩표는 선언 366.4px 에 행 합 약 4400px — **12배**다.
    const UNUSED_PADDING_OVERFLOW_FACTOR: f64 = 2.0;

    /// [#6442] 쓰이지 않는 안 여백 쓰레기값이 표를 자기 선언 높이 밖으로 밀어냈는가.
    ///
    /// 후보 셀이 하나도 없으면 즉시 거짓이라 일반 표에는 비용도 영향도 없다.
    fn unused_padding_overflows_declared_table(
        &self,
        table: &crate::model::table::Table,
        row_heights: &[f64],
    ) -> bool {
        // 행이 하나면 배분할 행이 없다 — 선언 높이 맞춤
        // (`fit_row_heights_to_common_height`)이 이미 다루는 형상이라 건드리지 않는다.
        // #1921 59043 의 1행 표가 같은 배수(10.3)를 내지만 한글 실측 핀에 맞는 상태다.
        if table.common.height == 0 || row_heights.len() < 2 {
            return false;
        }
        let has_candidate = table.cells.iter().any(|cell| {
            cell.stored_vertical_padding_hu()
                != (cell.padding.top as i32).saturating_add(cell.padding.bottom as i32)
        });
        if !has_candidate {
            return false;
        }
        let declared = hwpunit_to_px(table.common.height as i32, self.dpi);
        let sum: f64 = row_heights.iter().sum();
        declared > 0.0 && sum > declared * Self::UNUSED_PADDING_OVERFLOW_FACTOR
    }

    fn fit_row_heights_to_common_height(
        &self,
        table: &crate::model::table::Table,
        row_heights: &mut [f64],
    ) {
        self.fit_row_heights_to_height_hu(table, row_heights, table.declared_height_hu());
    }

    fn fit_row_heights_to_height_hu(
        &self,
        table: &crate::model::table::Table,
        row_heights: &mut [f64],
        declared_height_hu: Option<u32>,
    ) {
        if row_heights.is_empty()
            || crate::renderer::float_placement::reflow_table_uses_row_height_constraints(table)
            || (!self.profile.get().session_edited()
                && crate::renderer::table_row_frame::stored_rows_own_body(
                    table,
                    row_heights,
                    self.dpi,
                ))
        {
            return;
        }
        // [hwpx-cowork] 2026-11-04 표 높이 기록값은 `declared_height_hu` 가 정한다 — HWPX 는 protect=1 일 때만(한/글 규칙 E1).
        let target_height = declared_height_hu
            .map(|h| hwpunit_to_px(h as i32, self.dpi))
            .unwrap_or(0.0);
        // 크기 고정(protect=1) HWPX 표는 한/글이 내용과 상관없이 그 높이를 지킨다(작으면 줄여 그림, T125).
        if target_height > 0.0 && table.common.hwpx_size_rule && table.common.size_protect {
            let cell_spacing = hwpunit_to_px(table.cell_spacing as i32, self.dpi);
            let target_row_sum = (target_height
                - cell_spacing * row_heights.len().saturating_sub(1) as f64)
                .max(0.0);
            let current: f64 = row_heights.iter().sum();
            if current > 0.5 && (target_row_sum - current).abs() > 0.5 {
                let scale = target_row_sum / current;
                for h in row_heights.iter_mut() {
                    *h *= scale;
                }
            }
            return;
        }
        if target_height > 0.0 {
            // `common.height` is the stored outer table height: it already
            // contains the gaps between adjacent rows.  `row_heights`, on the
            // other hand, is consumed together with `cell_spacing` when row_y
            // is built.  Giving the full common height to the row sum adds the
            // same gaps a second time, making every multi-row stored table
            // taller by `(row_count - 1) * cell_spacing` at paint time.
            let cell_spacing = hwpunit_to_px(table.cell_spacing as i32, self.dpi);
            let target_row_sum =
                (target_height - cell_spacing * (row_heights.len() + 1) as f64).max(0.0);
            let current: f64 = row_heights.iter().sum();
            let residual = target_row_sum - current;
            if residual > 0.5 {
                // [#7418] 측정 경로(`Some(mt)` 가지)는 글자처럼 취급(TAC) 표에 이 보정을 하지 않는다 —
                // 측정된 TAC 행이 셀 내용과 저장 프레임을 이미 반영하기 때문이다. 미측정 경로(머리글/
                // 꼬리글)의 TAC 표도 칸 선언(cellSz)이 모든 행을 이미 담고(내용이 어느 행도 키우지 않고)
                // 표 선언(`common.height`)이 칸 선언 합의 `STALE_COMMON_HEIGHT_FACTOR` 배를 넘으면 표
                // 선언을 낡은 값으로 보고 늘리지 않는다. 법제처 HWPX 머리글/꼬리글(1×1·1×3)은 cellSz
                // 26.4px 인데 `hp:sz` 가 758.0px 로 남아 있어, 이 검사가 없으면 행이 758.0px 로 부풀고
                // 꼬리글이 쪽 밖으로 밀린다.
                // 배수 기준 미만의 격차(샘플 코퍼스에서 최대 9%)는 반올림·측정 오차 범위로 보고 종전대로
                // 표 선언까지 늘린다. 떠 있는(비-TAC) 표도 대상이 아니다 — 쪽 아래 정렬 고정 틀은 표
                // 선언이 바깥 높이를 정하고 배치가 그 높이를 쓴다(issue_1658 관악구: 선언 357.2px·칸 합
                // 351.4px, 한글 실측으로 쪽 하단 배치를 고정한 시험). 비-TAC 에서 칸 선언을 권위로 삼을
                // 근거는 이 변경에서 확보하지 못했다(코퍼스의 비-TAC 격차는 최대 1.09배).
                if table.common.treat_as_char
                    && self.table_height_is_stale_against_cell_rows(
                        table,
                        row_heights.len(),
                        current,
                        target_row_sum,
                    )
                {
                    return;
                }
                if let Some(last) = row_heights.last_mut() {
                    *last += residual;
                }
            }
        }
    }

    /// [#7418] 표 선언 높이가 칸 선언 행합의 이 배수를 넘으면 반올림·측정 오차가 아니라 낡은 값으로 본다.
    /// 샘플 코퍼스 전수 조사(시간 초과 8개·암호 문서 3개 제외)에서 칸 선언이 내용을 담고도 표 선언이 더 큰
    /// 표 66건(31개 문서)의 (표 선언 ÷ 칸 선언 합)은 1.006~1.09배였고, 법제처 HWPX 머리글/꼬리글은 28.7배
    /// (758.0px 대 26.4px)였다. 같은 파일의 `UNUSED_PADDING_OVERFLOW_FACTOR`(2.0)도 표 선언 대비 이상치를
    /// 같은 배수로 가른다.
    const STALE_COMMON_HEIGHT_FACTOR: f64 = 2.0;

    /// [#7418] 표 선언(`common.height`)이 칸 선언(cellSz)에 비해 낡은 값인가.
    ///
    /// Why: `fit_row_heights_to_common_height` 가 낡은 표 선언으로 마지막 행을 부풀리지 않게 한다.
    /// `HeightMeasurer::measure_table` 의 "칸 선언이 모든 행을 담으면 칸 선언이 권위" 원칙을 미측정 경로의
    /// TAC 표에 적용하되, 표 선언이 칸 선언 합의 `STALE_COMMON_HEIGHT_FACTOR` 배를 넘는 경우로 한정한다.
    /// 참 조건: 앞 `row_count` 행이 모두 유효한 선언(0 도 미설정 센티넬 0x8000_0000 이상도 아님)을 갖고,
    /// 내용 반영 행합(`content_row_sum`)이 선언 합 + 0.5px 이내(내용이 행을 키우지 않음)이며,
    /// 표 선언이 가리키는 행합(`target_row_sum`)이 선언 합의 배수 기준을 넘는다.
    /// 시험: `tests/cases/header_footer_table_stale_common_height_contract.rs`.
    fn table_height_is_stale_against_cell_rows(
        &self,
        table: &crate::model::table::Table,
        row_count: usize,
        content_row_sum: f64,
        target_row_sum: f64,
    ) -> bool {
        let raw_rows = self.indexed_raw_row_heights(table);
        let all_rows_declared = raw_rows.len() >= row_count
            && raw_rows
                .iter()
                .take(row_count)
                .all(|&height| height > 0 && height < 0x8000_0000);
        if !all_rows_declared {
            return false;
        }
        let declared_row_sum: f64 = raw_rows
            .iter()
            .take(row_count)
            .map(|&height| hwpunit_to_px(height as i32, self.dpi))
            .sum();
        content_row_sum <= declared_row_sum + 0.5
            && target_row_sum >= declared_row_sum * Self::STALE_COMMON_HEIGHT_FACTOR
    }

    /// [Task #2211] 셀 콘텐츠 높이를 (줄 기반, 개체 기반)으로 분리 반환.
    /// 행 성장 판정에서 저장 LINE_SEG 줄 흐름은 pad 미가산, 개체(중첩 표·
    /// TopAndBottom flow·Square bottom) 지오메트리는 pad 가산이 한컴 정합 —
    /// 두 축의 pad 취급이 다르다 (#1486 p19 Square 그림 캘리브레이션).
    pub(crate) fn calc_cell_paragraphs_content_parts(
        &self,
        paragraphs: &[Paragraph],
        styles: &ResolvedStyleSet,
        cell_inner_width_px: f64,
        cell_line_wrap: u8,
    ) -> (f64, f64) {
        let composed_paras: Vec<_> = paragraphs
            .iter()
            .map(|p| {
                let mut comp = crate::renderer::composer::compose_paragraph_in_context(p, styles);
                // [Task #671] line_segs 비어 있는 셀 paragraph 의 단일 ComposedLine
                // 압축 결과를 셀 가용 너비에 맞춰 다중 ComposedLine 으로 재분할.
                // 측정/렌더링 일관성 보장 (table_layout.rs:1226 의 렌더링 경로와 동일).
                crate::renderer::composer::recompose_cell_lines_with_nested_tables(
                    &mut comp,
                    p,
                    cell_inner_width_px,
                    cell_line_wrap,
                    styles,
                    self.dpi,
                    self.profile.get().stored_geometry_policy(),
                    self.profile.get().native_hwp5_layout(),
                    &self.single_line_overflow_cache,
                    |nested| self.nested_table_body_height(nested, styles),
                );
                comp
            })
            .collect();
        let line_based_height =
            self.calc_composed_paras_content_height(&composed_paras, paragraphs, styles);
        let object_based = self
            .calc_nested_controls_bottom_height(&composed_paras, paragraphs, styles)
            .max(self.calc_non_inline_controls_flow_height(paragraphs))
            .max(self.calc_cell_wrap_objects_bottom_height(paragraphs, styles));
        (line_based_height, object_based)
    }

    /// pre-composed 문단들의 콘텐츠 높이 합산 (compose 생략)
    pub(crate) fn calc_composed_paras_content_height(
        &self,
        composed_paras: &[ComposedParagraph],
        paragraphs: &[Paragraph],
        styles: &ResolvedStyleSet,
    ) -> f64 {
        if let Some(flow) = self.reflow_block_cell_flow_composed(paragraphs, composed_paras, styles)
        {
            return flow.bottom;
        }
        if let Some(flow) = self.stored_single_column_cell_flow(paragraphs) {
            return hwpunit_to_px(flow.content_end_hu, self.dpi);
        }
        let cell_para_count = paragraphs.len();
        composed_paras
            .iter()
            .zip(paragraphs.iter())
            .enumerate()
            .map(|(pidx, (comp, para))| {
                let frame_paragraph = comp.paragraph_with_frame_geometry(para);
                let para = frame_paragraph.as_ref();
                self.calc_para_lines_height(
                    &comp.lines,
                    para,
                    self.profile.get().hwp3_layout()
                        && para.line_segs.is_empty()
                        && !para.text.is_empty(),
                    !para.line_segs.is_empty(),
                    pidx,
                    cell_para_count,
                    styles.para_styles.get(para.para_shape_id as usize),
                    styles,
                )
            })
            .sum()
    }

    pub(super) fn stored_single_column_cell_flow(
        &self,
        paragraphs: &[Paragraph],
    ) -> Option<crate::renderer::float_placement::StoredSingleColumnCellFlow> {
        if self.profile.get().hwp3_external_realign()
            || !(self.profile.get().native_hwp5_layout() || self.profile.get().hwpx_stored_layout())
        {
            return None;
        }
        self.section_column_spacing_hu.get().and_then(|spacing| {
            crate::renderer::float_placement::stored_single_column_cell_flow(paragraphs, spacing)
        })
    }

    /// 단일 문단의 줄 높이 합산 (공통 로직)
    ///
    /// [Task #674] line_height 측정에 corrected_line_height 보정 적용.
    /// line_segs 부재 paragraph 의 fallback line_height (400 HU = 5.33 px) 가
    /// max_fs 보다 작은 경우 ParaShape 의 line_spacing_type + line_spacing 으로
    /// 보정. height_measurer.rs:570-587 와 동일 로직 — 측정/layout 일관성 보장.
    /// [#2112] `trust_stored_lh`: 실제 저장 LINE_SEG 를 보유한 문단은 저장 줄높이를
    /// 그대로 신뢰한다. 한글은 압축 줄높이(lh < 글자크기)를 저장값대로 렌더하는데,
    /// #674 보정(fs×줄간격% 대체)이 저장 줄에도 적용되어 셀 행높이가 부풀었다
    /// (39607: 행별 +3.8~+76.8px, 표 합계 +335.5px → 다쪽 표 쪽수 밀림).
    /// 보정은 line_segs 부재 폴백(400HU 합성 줄, #671/#674 원 목적)에만 유지.
    pub(super) fn calc_para_lines_height(
        &self,
        lines: &[crate::renderer::composer::ComposedLine],
        para: &Paragraph,
        hwp3_variant_synthetic: bool,
        trust_stored_lh: bool,
        pidx: usize,
        total_para_count: usize,
        para_style: Option<&crate::renderer::style_resolver::ResolvedParaStyle>,
        styles: &ResolvedStyleSet,
    ) -> f64 {
        let is_last_para = pidx + 1 == total_para_count;
        let spacing_before = crate::renderer::cell_paragraph_spacing::paragraph_before(
            para,
            pidx,
            para_style.map(|s| s.spacing_before).unwrap_or(0.0),
            self.dpi,
        )
        .occupied_before();
        let spacing_after = if !is_last_para || styles.flow_options.keep_cell_tail(para) {
            para_style.map(|s| s.spacing_after).unwrap_or(0.0)
        } else {
            0.0
        };
        if lines.is_empty() {
            // [#2169] NO_LS 순수 빈 문단 = em 줄박스 (한글 공식).
            let h = if crate::renderer::para_has_no_stored_line_segs(para)
                && para.controls.is_empty()
            {
                self.reflow_empty_cell_line_metrics(para, styles, para_style, is_last_para)
                    .0
            } else {
                hwpunit_to_px(400, self.dpi)
            };
            spacing_before + h + spacing_after
        } else {
            let cell_ls_val = para_style.map(|s| s.line_spacing).unwrap_or(160.0);
            let cell_ls_type = para_style
                .map(|s| s.line_spacing_type)
                .unwrap_or(crate::model::style::LineSpacingType::Percent);
            let line_count = lines.len();
            let lines_total: f64 = lines
                .iter()
                .enumerate()
                .map(|(i, line)| {
                    let raw_lh = hwpunit_to_px(line.line_height, self.dpi);
                    let max_fs = line
                        .runs
                        .iter()
                        .map(|r| {
                            styles
                                .char_styles
                                .get(r.char_style_id as usize)
                                .map(|cs| cs.font_size)
                                .unwrap_or(0.0)
                        })
                        .fold(0.0f64, f64::max);
                    // [#2169] NO_LS 순수 빈 문단 — 문단 char shape fs 폴백 (em 줄박스).
                    let max_fs = if max_fs <= 0.0
                        && crate::renderer::para_has_no_stored_line_segs(para)
                        && para.controls.is_empty()
                    {
                        para.char_shapes
                            .first()
                            .and_then(|cs| styles.char_styles.get(cs.char_shape_id as usize))
                            .map(|cs| cs.font_size)
                            .unwrap_or(0.0)
                    } else {
                        max_fs
                    };
                    let is_cell_last_line = is_last_para && i + 1 == line_count;
                    let h = if trust_stored_lh {
                        raw_lh
                    } else {
                        // [#2150/#2148] 셀 마지막 줄 em 공식 — #2195 축 정합 세트로
                        // 정식화됨 (종전 "[정식화 보류]" 주석은 stage3 실험기 잔재).
                        // [#2070] NO_LS 단일 문단·단일 줄 셀 = em — 한글은 1줄 셀에서
                        // 줄간격(Percent/Fixed)을 완전 무시 (fixed_ladder 실측).
                        crate::renderer::corrected_line_height_for_variant_synthetic(
                            raw_lh,
                            max_fs,
                            cell_ls_type,
                            cell_ls_val,
                            hwp3_variant_synthetic || is_cell_last_line,
                        )
                    };
                    if !is_cell_last_line || styles.flow_options.keep_cell_tail(para) {
                        h + hwpunit_to_px(line.line_spacing, self.dpi)
                    } else {
                        h
                    }
                })
                .sum();
            spacing_before + lines_total + spacing_after
        }
    }

    /// 세로쓰기 셀의 콘텐츠 높이 계산
    /// 세로쓰기에서 line_seg.segment_width = 열의 세로 길이 (HWPUNIT)
    /// 셀 높이 = 최대 segment_width
    fn calc_vertical_cell_content_height(&self, paragraphs: &[Paragraph]) -> f64 {
        let mut max_seg_height: f64 = 0.0;
        for para in paragraphs {
            for ls in &para.line_segs {
                let h = hwpunit_to_px(ls.segment_width, self.dpi);
                if h > max_seg_height {
                    max_seg_height = h;
                }
            }
        }
        if max_seg_height <= 0.0 {
            // fallback: 기본 높이
            hwpunit_to_px(400, self.dpi)
        } else {
            max_seg_height
        }
    }

    /// 내용 컷의 패딩 축소만으로 설명되는 전체 행 높이 차이인가.
    /// 저장 프레임/문단 advance 등 다른 차이까지 MeasuredTable로 대체하면
    /// 여러 줄을 가진 행의 기존 분할 소유권을 바꾼다. 여기서는 동일 content
    /// offset에 빠진 패딩만 복원할 수 있는지, 실제 paint 높이와 대조한다.
    pub(crate) fn whole_row_height_diff_is_padding_reduction(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        cut_height: f64,
        painted_height: f64,
    ) -> bool {
        if painted_height <= cut_height {
            return false;
        }
        let lost_padding = self.cells_starting_on_row(table, row).filter(|cell| cell.row_span == 1)
            .map(|cell| {
                let raw = cell.effective_padding(&table.padding);
                let (_, _, top, bottom) = self.resolve_cell_padding(cell, table);
                hwpunit_to_px(i32::from(raw.top) + i32::from(raw.bottom), self.dpi) - top - bottom
            })
            .fold(0.0f64, f64::max);
        lost_padding > 0.0
            && crate::renderer::typeset::table_piece::same_hu(painted_height, cut_height + lost_padding, self.dpi)
    }

    pub(crate) fn stored_inline_content_frame(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
    ) -> Option<crate::renderer::float_placement::StoredInlineContentFrame> {
        if !(self.profile.get().native_hwp5_layout() || self.profile.get().hwpx_stored_layout())
            || self.profile.get().hwp3_external_realign()
            || self.profile.get().session_edited()
            || self
                .render_normalization
                .borrow()
                .cell_frame_reflowed(table, cell)
        {
            return None;
        }
        crate::renderer::float_placement::stored_inline_content_frame(cell, table)
    }

    /// 미편집 원본 셀의 닫힌 그림·빈 줄 프레임을 측정과 같은 판별로 얻는다.
    pub(crate) fn stored_empty_picture_cell_frame(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
    ) -> Option<crate::renderer::float_placement::StoredEmptyPictureCellFrame> {
        let profile = self.profile.get();
        if !(profile.hwp5_stored_pagination_layout() || profile.hwpx_stored_layout())
            || profile.hwp3_external_realign()
            || profile.session_edited()
            || self
                .render_normalization
                .borrow()
                .cell_frame_reflowed(table, cell)
        {
            return None;
        }
        crate::renderer::float_placement::stored_empty_picture_cell_frame(cell, table)
    }

    /// 실제 셀 재조판 뒤 온전한 행의 예약도 배치와 같은 측정 결과를 소비한다.
    /// 저장 프레임의 유효성이나 행 내부 내용 컷을 이 판정으로 대신하지 않는다.
    pub(crate) fn reflowed_fragment_row_uses_measured_height(
        &self,
        table: &crate::model::table::Table,
        row: usize,
    ) -> bool {
        // Original NO_LS cells already use reflow, even when normalization
        // did not invalidate a saved table. Their complete rows paint the
        // measured frame too; reserving only content units drops that frame.
        self.row_uses_reflow_physical_frame(table, row)
            && self.whole_fragment_row_uses_measured_height(table, row)
    }

    /// 일반 부분 표의 온전한 행에서 MeasuredTable이 실제 paint 높이를 소유한다.
    /// 시작/끝 내용 컷 또는 rowspan 블록 컷에는 적용하지 않는다.
    /// 예약과 배치가 별도 조건으로 다른 높이를 선택하지 않도록 owner를 공유한다.
    pub(crate) fn whole_fragment_row_uses_measured_height(
        &self,
        table: &crate::model::table::Table,
        row: usize,
    ) -> bool {
        let row_has_nested = self.cells_starting_on_row(table, row).any(|cell| {
            cell.row as usize == row
                && cell.row_span == 1
                && cell.paragraphs.iter().any(|paragraph| {
                    paragraph
                        .controls
                        .iter()
                        .any(|control| matches!(control, Control::Table(_)))
                })
        });
        let stored_nested_row = self.profile.get().hwp5_stored_pagination_layout()
            && !self.profile.get().session_edited()
            && !self
                .render_normalization
                .borrow()
                .table_text_reflowed(table)
            && self.cells_starting_on_row(table, row).all(|cell| {
                cell.height > 0
                    && cell.height < 0x8000_0000
                    && Self::cell_has_stored_line_segs(cell)
                    && crate::renderer::cell_vpos_ladder_is_intact(&cell.paragraphs)
            });
        !row_has_nested
            // Complete reflow rows own their measured physical frame, including
            // the intentional empty line after a nested table. Interior cuts
            // remain owned by the selected units. Reservation uses this owner too.
            || self.row_uses_reflow_physical_frame(table, row)
            || stored_nested_row
            || (self.profile.get().hwp5_stored_pagination_layout()
                && matches!(
                    table.layout_page_break(),
                    crate::model::table::TablePageBreak::RowBreak
                )
                && self.cells_starting_on_row(table, row).any(|cell| {
                    cell.row as usize == row
                        && cell.row_span == 1
                        && cell
                            .paragraphs
                            .iter()
                            .enumerate()
                            .any(|(para_index, paragraph)| {
                                paragraph
                                    .controls
                                    .iter()
                                    .enumerate()
                                    .any(|(control_index, _)| {
                                        stored_square_picture_has_adjacent_text(
                                            cell,
                                            para_index,
                                            control_index,
                                        )
                                    })
                            })
                }))
    }

    /// 셀 패딩 계산
    pub(crate) fn resolve_cell_padding(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
    ) -> (f64, f64, f64, f64) {
        self.resolve_cell_padding_for_context(cell, table)
    }

    /// Native HWP5의 긴 1×1 child 중 `applyInnerMargin=false`이고 table 좌우
    /// inMargin이 0인 경우, 저장 cell margin은 편집 원장일 뿐 PDF paint
    /// viewport에 덧적용하지 않는다. 같은 문단의 literal-space 들여쓰기와
    /// 단일 metric/구간별 tracking 신호를 함께 요구해 기존 중첩 표 호환
    /// margin 경로와 분리한다(#3128 p34).
    pub(crate) fn long_indented_tracking_uses_table_content_box(
        &self,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> bool {
        if table.common.treat_as_char
            || table.row_count != 1
            || table.col_count != 1
            || table.cells.len() != 1
            || table.padding.left != 0
            || table.padding.right != 0
        {
            return false;
        }
        let cell = &table.cells[0];
        !cell.apply_inner_margin
            && cell.padding.left.max(cell.padding.right) > 0
            && cell.padding.left.max(cell.padding.right) < 2500
            && cell.paragraphs.iter().any(|paragraph| {
                crate::renderer::composer::missing_lineseg_indented_cell_has_uniform_metrics_with_tracking(
                    paragraph,
                    styles,
                )
            })
    }

    fn resolve_cell_padding_for_context(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
    ) -> (f64, f64, f64, f64) {
        // 문단 프레임·높이 측정과 같은 유효 여백을 소비한다.
        // hasMargin=false이면 셀 보존값으로 표 기본 0을 덮어쓰지 않는다.
        //
        // [#8067] 위·아래 안 여백 합이 칸 선언 높이를 넘어도 줄이지 않는다. 한/글 2024
        // 합성 대조(선언 1000HU, 안 여백 1500HU 두 축): 한 줄 칸 상자 53px = 40 + 13.3,
        // 첫 줄은 칸 위 20px — 저장 여백 그대로다. 예전 축소 가드(#501)의 근거였던
        // mel-001 셀[21] 은 hasMargin=false 라 그 1700HU 가 애초에 유효 여백이 아니다.
        let padding = cell.effective_padding(&table.padding);
        (
            hwpunit_to_px(padding.left as i32, self.dpi),
            hwpunit_to_px(padding.right as i32, self.dpi),
            hwpunit_to_px(padding.top as i32, self.dpi),
            hwpunit_to_px(padding.bottom as i32, self.dpi),
        )
    }

    /// 셀 텍스트가 오버플로우할 때 좌우 패딩을 축소하여 공간을 확보한다.
    /// composed 문단의 각 줄 텍스트 폭을 측정하여 최대값이 가용 폭을 초과하면
    /// 패딩을 비례 축소한다 (최소 1px 보장).
    ///
    /// [Task #617] 다중 줄(2 줄 이상) 단락이 있는 셀은 HWP 가 가용 폭에 자간을
    /// 분배·줄바꿈을 확정한 상태이므로 padding 을 보존한다 (자연 폭 추정으로
    /// 다시 깎으면 본문이 테두리에 닿는 시각 오류 발생 — exam_kor.hwp
    /// 16/27/36번 보기 박스). 단일 줄 셀(좁은 수치 셀에서 오버플로우 가능성
    /// 있음) 은 종전 휴리스틱으로 보호한다.
    pub(crate) fn shrink_cell_padding_for_overflow(
        &self,
        pad_left: f64,
        pad_right: f64,
        cell_w: f64,
        inner_height_px: f64,
        composed_paras: &[ComposedParagraph],
        paragraphs: &[Paragraph],
        styles: &ResolvedStyleSet,
        preserve_cell_padding: bool,
        line_wrap_squeeze: bool,
    ) -> (f64, f64) {
        // [#2279 axis B] 규칙 본체는 composer::shrunk_cell_horizontal_padding 로 이동 —
        // cut(cell_units)/mt(HeightMeasurer) 측정과 단일 출처 공유 (규칙이 갈리면
        // 측정 줄수와 실제 렌더 줄수가 어긋난다).
        crate::renderer::composer::shrunk_cell_horizontal_padding(
            pad_left,
            pad_right,
            cell_w,
            inner_height_px,
            composed_paras,
            paragraphs,
            styles,
            preserve_cell_padding,
            line_wrap_squeeze,
            self.profile.get().stored_geometry_policy(),
            self.dpi,
        )
    }

    /// 셀 배경 렌더링 (fill_color + pattern + gradient)
    pub(crate) fn render_cell_background(
        &self,
        tree: &mut PageLayoutContext,
        cell_node: &mut RenderNode,
        border_style: Option<&crate::renderer::style_resolver::ResolvedBorderStyle>,
        cell_x: f64,
        cell_y: f64,
        cell_w: f64,
        cell_h: f64,
        bin_data_content: &[BinDataContent],
    ) {
        cell_node.children.extend(
            Self::border_fill_background_nodes(
                tree,
                border_style,
                BoundingBox::new(cell_x, cell_y, cell_w, cell_h),
                bin_data_content,
            )
            .into_iter()
            .map(|mut background| {
                background.table_background_paint = true;
                background
            }),
        );
    }

    /// 표 수평 위치 결정.
    /// unwrap의 기준 영역에 이미 포함된 자리차지 표 여백은 다시 더하지 않는다.
    /// 중첩 표 자체 배치와 달리 unwrap은 부모와 같은 depth를 사용하므로 소유를 명시한다.
    /// A reflowed floating host has no saved line anchor. Resolve its declared
    /// paragraph/column anchor and outer margins once for full and cut rendering.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn reflow_nested_table_origin(
        &self,
        para: &Paragraph,
        styles: &ResolvedStyleSet,
        table: &crate::model::table::Table,
        area: &LayoutRect,
        width: f64,
        flow_top: f64,
        opens_outer_frame: bool,
    ) -> Option<(f64, f64)> {
        reflow_nested_table_has_outer_frame(para, table).then(|| {
            let style = styles.para_styles.get(para.para_shape_id as usize);
            // [hwpx-cowork] 칸 안이면 저장 줄 유무와 관계없이 같은 한/글 규칙으로 가로 원점을 정한다
            // (본문 규칙은 오른쪽 정렬에서 바깥 오른여백을 빼지 않는다).
            let x = self
                .nested_float_frame
                .get()
                .and_then(|frame| {
                    crate::renderer::float_placement::nested_float_origin_x(
                        &table.common,
                        width,
                        hwpunit_to_px(table.outer_margin_left as i32, self.dpi),
                        hwpunit_to_px(table.outer_margin_right as i32, self.dpi),
                        &frame,
                        self.dpi,
                    )
                })
                .unwrap_or_else(|| {
                    self.compute_table_x_position(
                        table,
                        width,
                        area,
                        0,
                        Alignment::Left,
                        style.map_or(0.0, |style| style.margin_left),
                        style.map_or(0.0, |style| style.margin_right),
                        None,
                        false,
                        None,
                    )
                });
            (
                x,
                flow_top
                    + if opens_outer_frame {
                        hwpunit_to_px(table.outer_margin_top as i32, self.dpi)
                    } else {
                        0.0
                    },
            )
        })
    }

    /// [hwpx-cowork] 2026-11-24 표의 왼/오른 캡션이 가로로 차지하는 폭(캡션 폭 + 간격, px). 위/아래 캡션은 0.
    fn side_caption_extra_px(&self, table: &crate::model::table::Table) -> f64 {
        hwpunit_to_px(
            crate::renderer::composer::tac_caption_extra_width_hu(table.caption.as_ref()),
            self.dpi,
        )
    }

    pub(crate) fn compute_table_x_position(
        &self,
        table: &crate::model::table::Table,
        table_width: f64,
        col_area: &LayoutRect,
        depth: usize,
        host_alignment: Alignment,
        host_margin_left: f64,
        host_margin_right: f64,
        inline_x_override: Option<f64>,
        topbottom_outer_margin_already_applied: bool,
        paper_width: Option<f64>,
    ) -> f64 {
        if let Some(ix) = inline_x_override {
            // inline_x_override: 外部(テキストフロー)で既に正しい位置が計算済み
            // TAC表のh_offsetはテキストフロー位置には不要 (非TAC表のみ加算)
            if table.common.treat_as_char {
                ix
            } else {
                let h_offset = hwpunit_to_px(table.common.horizontal_offset as i32, self.dpi);
                ix + h_offset
            }
        } else if depth == 0 && table.common.treat_as_char {
            // 글자처럼 취급(treat_as_char)
            // TAC 표의 위치는 텍스트 플로우에 의해 결정되므로 h_offset 미적용
            let ref_x = col_area.x + host_margin_left;
            let ref_w = col_area.width - host_margin_left - host_margin_right;
            // [hwpx-cowork] 2026-11-24 왼/오른 캡션이 있으면 표 + 간격 + 캡션 상자 전체를 정렬한다(한/글 2022 —
            // `composer::tac_caption_extra_width_hu`). 왼 캡션의 표 이동(캡션 폭 + 간격)은 호출자가 더한다.
            let box_width = table_width + self.side_caption_extra_px(table);
            match host_alignment {
                Alignment::Center | Alignment::Distribute => {
                    ref_x + (ref_w - box_width).max(0.0) / 2.0
                }
                Alignment::Right => ref_x + (ref_w - box_width).max(0.0),
                _ => ref_x,
            }
        } else if depth == 0 {
            // 표 자체 위치 속성
            let horz_rel_to = table.common.horz_rel_to;
            let horz_align = crate::renderer::float_placement::effective_table_horz_align(table.common.horz_align);
            let h_offset = hwpunit_to_px(table.common.horizontal_offset as i32, self.dpi);
            let (ref_x, ref_w) = match horz_rel_to {
                HorzRelTo::Paper => {
                    let paper_w = paper_width.unwrap_or({
                        // fallback: col_area 기반 추정 (paper_width 미전달 시)
                        if table_width > col_area.width {
                            col_area.x * 2.0 + table_width
                        } else {
                            col_area.x * 2.0 + col_area.width
                        }
                    });
                    // 용지/쪽 기준 글앞·글뒤 표도 오프셋은 바깥여백 상자의
                    // 원점이다. 측정의 horizontal_range와 같은 여백을 한 번
                    // 소비하고, 표 자체의 저장 폭과 세로 절대 배치는 보존한다.
                    let om_l =
                        crate::renderer::float_placement::overlay_table_outer_margin_left_hu(table)
                            .filter(|_| !topbottom_outer_margin_already_applied)
                            .map(|hu| hwpunit_to_px(hu, self.dpi))
                            .unwrap_or(0.0);
                    (om_l, paper_w - om_l)
                }
                HorzRelTo::Page => {
                    // Task #347: 본문 영역(body_area) 기준. 미설정 시 col_area 폴백.
                    let body = self.current_body_area.get();
                    let (ref_x, ref_w) = if body.2 > 0.0 {
                        (body.0, body.2)
                    } else {
                        (col_area.x, col_area.width)
                    };
                    let om_l =
                        crate::renderer::float_placement::overlay_table_outer_margin_left_hu(table)
                            .filter(|_| !topbottom_outer_margin_already_applied)
                            .map(|hu| hwpunit_to_px(hu, self.dpi))
                            .unwrap_or(0.0);
                    (ref_x + om_l, ref_w - om_l)
                }
                HorzRelTo::Para => {
                    // [#7063] 왼쪽 정렬 자리차지 표의 저장 `horzOffset` 은 **바깥
                    // 여백 상자**의 왼끝을 가리킨다 — 표 자신의 왼끝은 거기서
                    // `outMargin.left` 만큼 안쪽이다. `#6887` 이 어울림(Square) 표
                    // 경로에서 확정한 규칙이고 이 경로만 빠져 있었다.
                    let om_l = if matches!(
                        table.common.text_wrap,
                        TextWrap::Square | TextWrap::BehindText | TextWrap::InFrontOfText
                    ) {
                        crate::renderer::float_placement::para_relative_left_aligned_outer_margin_left_hu(table)
                    } else {
                        topbottom_float_outer_margin_left_hu(table)
                    }
                        .filter(|_| !topbottom_outer_margin_already_applied)
                        .map(|hu| hwpunit_to_px(hu, self.dpi))
                        .unwrap_or(0.0);
                    (
                        col_area.x + host_margin_left + om_l,
                        col_area.width - host_margin_left - om_l,
                    )
                }
                _ => {
                    // [#6378] 원본 HWPX 단 기준 RowBreak 1열 자리차지 표만
                    // outMargin.left 를 싣는다. 같은 문서 HWP 경로는 283HU=
                    // 3.8px 안쪽에 둔다(tac-img-02 1쪽 Table x 79.4 vs 75.6).
                    // HWP5 저장 조판 계약과 연속 block 표(#1133)는 여기서
                    // 더하지 않는다 — 이중 가산·간격 회귀 금지.
                    let om_l = original_hwpx_column_rowbreak_equal_outer_margin_hu(
                        !self.profile.get().hwp5_stored_pagination_layout(),
                        table,
                        // [hwpx-cowork] 2026-12-01 ③: 세로 오프셋은 vertical_offset 값(세로 자리 갈래와 같은 판정).
                        crate::renderer::object_alignment::vertical_offset_hu(&table.common, self.extend_vert_limit.get()),
                    )
                    // [#7063] 단 기준 왼쪽 정렬 자리차지 표도 같은 여백을 받는다 —
                    // 위 `#6378` 술어는 그 부분집합(원본 HWPX·RowBreak·사방 균등)이다.
                    .or_else(|| topbottom_float_outer_margin_left_hu(table))
                    // [hwpx-cowork] 단 기준 왼쪽 정렬 어울림 표도 같은 여백을 받는다.
                    .or_else(|| {
                        crate::renderer::float_placement::square_column_left_outer_margin_left_hu(
                            table,
                        )
                    })
                    .or_else(|| {
                        crate::renderer::float_placement::overlay_table_outer_margin_left_hu(table)
                    })
                    .filter(|_| !topbottom_outer_margin_already_applied)
                    .map(|hu| hwpunit_to_px(hu, self.dpi))
                    .unwrap_or(0.0);
                    (col_area.x + om_l, col_area.width)
                }
            };
            // [hwpx-cowork] 2026-11-24 왼/오른 캡션이 있는 자리차지 표의 가운데·오른쪽 정렬은 표 + 간격 + 캡션
            // 상자 전체를 기준으로 한다 — 한/글 2022 COM 실측(probe_objects_captalign, 단 기준 가운데 21000 표 +
            // 캡션 8503·간격 850): 오른 캡션 표 x 194, 왼 캡션 319px(엔진은 표만 가운데에 두어 256.9·381.6).
            // 왼 캡션의 표 이동(캡션 폭 + 간격)은 호출자가 더한다. 왼쪽 정렬은 같은 식이 종전과 같다.
            // [hwpx-cowork] 2026-11-24 가운데 정렬 자리차지 표(문단·단 기준)도 바깥 여백 두 변을 차지 상자에 넣고, 그 상자의
            // 왼끝에서 왼쪽 여백만큼 들어가 그린다 — 한/글 개체 차지 상자 = 안쪽 크기 + 바깥 여백 4변 + 캡션
            //, 한/글 2022 COM 실측 probe_objects_capvalign(단 가운데,
            // 21000 표 + 오른 캡션 8503·간격 850 + 바깥 왼 1700·오른 850): 표 x 200px(여백을 빼면 194.5). 왼쪽·오른쪽 정렬은
            // 위 여백 갈래(`topbottom_float_outer_margin_left_hu`·`_right_hu`)가 이미 같은 상자를 쓴다.
            let center_outer_margins = (!table.common.treat_as_char
                && matches!(table.common.text_wrap, crate::model::shape::TextWrap::TopAndBottom)
                && matches!(
                    horz_rel_to,
                    crate::model::shape::HorzRelTo::Para | crate::model::shape::HorzRelTo::Column
                )
                && matches!(horz_align, crate::model::shape::HorzAlign::Center)
                && !topbottom_outer_margin_already_applied)
                .then(|| {
                    (
                        hwpunit_to_px(i32::from(table.outer_margin_left), self.dpi),
                        hwpunit_to_px(i32::from(table.outer_margin_right), self.dpi),
                    )
                })
                .filter(|(left, right)| *left > 0.0 || *right > 0.0)
                .unwrap_or((0.0, 0.0));
            crate::renderer::object_alignment::aligned_horizontal_origin(
                ref_x,
                ref_w,
                table_width
                    + self.side_caption_extra_px(table)
                    + center_outer_margins.0
                    + center_outer_margins.1,
                horz_align,
                h_offset,
            ) + center_outer_margins.0
                // [hwpx-cowork] 2026-12-08 rel-square r9: 오른쪽 정렬 어울림 표는 차지 상자(바깥 여백 포함, occupied_box)의 오른끝을 기준 영역
                // 오른끝에 맞춘다(개체 정렬) — 표 = 기준 오른끝 − 바깥 오른 여백 − 폭. 쪽 나눔의 줄 조각 배제(`page_anchored_square_table_exclusion`·
                // `plan_square_table_host`)와 통째 표 계획(`plan.rs resolved_position`)은 이미 이 상자를 쓰고, 나뉜 조각 그리기만 여백을 뺐다.
                // 한/글 2022 실측(여백 283, 원본·재저장 같음): 문단 기준 fl_geom g7-square-tbl-right-split·fl_rel e-para-right-split-f0,
                // 쪽 기준 c-page-right-split-f0 표 x 27237 = 42520 − 283 − 15000(엔진 27518), 종이 기준 c-paper-right-split-f0 35741(엔진 36023).
                // 왼쪽 정렬은 종전 갈래(`square_column_left_outer_margin_left_hu`)가 맞고(283), 가운데 정렬은 재지 않아 그대로 둔다.
                - if !table.common.treat_as_char
                    && table.layout_text_wrap() == TextWrap::Square
                    && matches!(horz_align, crate::model::shape::HorzAlign::Right)
                    && !topbottom_outer_margin_already_applied
                {
                    hwpunit_to_px(i32::from(table.outer_margin_right), self.dpi)
                } else {
                    0.0
                }
        } else {
            // [hwpx-cowork] 칸 안 떠 있는 표는 한/글 실측 규칙 하나로 놓는다 — 문단/단/쪽/종이 기준 ×
            // 왼쪽/가운데/오른쪽 × 오프셋이 배치 방식과 무관하게 같은 식을 따른다
            // (`nested_float_origin_x`). 아래 갈래들(#3308 "좁으면 가운데"·#5787 어울림 양수
            // 오프셋·#6787 자리차지 문단 기준·글 앞/뒤)은 그 규칙의 일부만 옮겨 와서, 단 기준
            // 자리차지 표의 오프셋을 버리고 가운데에 두었다(upstream #8322). 세로 기준이 쪽·종이인
            // 표는 이 규칙 밖이라 종전 갈래를 그대로 쓴다.
            if !table.common.treat_as_char {
                if let Some(frame) = self.nested_float_frame.get() {
                    if let Some(x) = crate::renderer::float_placement::nested_float_origin_x(
                        &table.common,
                        table_width,
                        hwpunit_to_px(table.outer_margin_left as i32, self.dpi),
                        hwpunit_to_px(table.outer_margin_right as i32, self.dpi),
                        &frame,
                        self.dpi,
                    ) {
                        return x;
                    }
                }
            }
            // 중첩 표: outer_margin_left 적용 + host_alignment에 따라 셀 내에서 정렬
            let om_left = hwpunit_to_px(table.outer_margin_left as i32, self.dpi);
            let area_x = col_area.x + om_left;
            let area_w = (col_area.width - om_left).max(0.0);
            // 글 앞/뒤 표는 셀의 텍스트 흐름과 별개인 부동 개체다. 자리차지
            // 표의 가운데 배치 호환 규칙을 적용하면 명시한 LEFT/RIGHT 앵커가
            // 사라진다. 한컴 PDF에서도 문단 기준 LEFT/offset=0은 셀 왼끝이다.
            if !table.common.treat_as_char
                && matches!(
                    table.common.text_wrap,
                    TextWrap::BehindText | TextWrap::InFrontOfText
                )
                && matches!(
                    table.common.horz_rel_to,
                    HorzRelTo::Para | HorzRelTo::Column
                )
            {
                let offset =
                    hwpunit_to_px(signed_hwpunit(table.common.horizontal_offset), self.dpi);
                // [hwpx-cowork] 2026-11-26 R5A: 정렬은 자리 식 하나(개체 정렬 `aligned_horizontal_origin`).
                return crate::renderer::object_alignment::aligned_horizontal_origin(
                    area_x,
                    area_w,
                    table_width,
                    crate::renderer::float_placement::effective_table_horz_align(table.common.horz_align),
                    offset,
                );
            }
            // 문단/단 기준 자리차지 표의 가로 앵커는 같은 셀 안쪽 영역을 쓴다.
            // 저장 LEFT/offset을 부모 문단 정렬이나 표 폭으로 대체하지 않는다.
            // 넓은 안내문과 좁은 직인 표의 실제 한컴 경계가 이 원점을 공유한다.
            if !table.common.treat_as_char
                && matches!(table.common.text_wrap, TextWrap::TopAndBottom)
                && matches!(
                    table.common.horz_rel_to,
                    HorzRelTo::Para | HorzRelTo::Column
                )
            {
                // Paragraph-relative objects use the paragraph box, not its
                // first-line (possibly hanging) indent or the whole cell box.
                let (area_x, area_w) = if table.common.horz_rel_to == HorzRelTo::Para {
                    (
                        area_x + host_margin_left,
                        (area_w - host_margin_left - host_margin_right).max(0.0),
                    )
                } else {
                    (area_x, area_w)
                };
                let offset =
                    hwpunit_to_px(signed_hwpunit(table.common.horizontal_offset), self.dpi);
                // [hwpx-cowork] 2026-11-26 R5A: 정렬은 자리 식 하나(개체 정렬 `aligned_horizontal_origin`).
                return crate::renderer::object_alignment::aligned_horizontal_origin(
                    area_x,
                    area_w,
                    table_width,
                    crate::renderer::float_placement::effective_table_horz_align(table.common.horz_align),
                    offset,
                );
            }
            // [#5787] 칸 안 **어울림(SQUARE)** 중첩 표가 양의 horzOffset 을 선언하고
            // 그 자리로 표가 셀 안에 온전히 들어가면 한글은 저장 오프셋을 그대로
            // 쓴다 (2025571 당직근무 일지: 칸 왼끝+안여백+7975HU = 576.19 ↔ 한글
            // 실측 576.17, 0.02px). TopAndBottom의 명시 앵커는 위 공통 경로가
            // 소비한다. 이 분기는 어울림의 기존 셀 내부 수용 계약이다.
            let h_offset = hwpunit_to_px(table.common.horizontal_offset as i32, self.dpi);
            if !table.common.treat_as_char
                && matches!(table.layout_text_wrap(), TextWrap::Square)
                && h_offset >= 0.0
                && matches!(table.common.horz_align, HorzAlign::Left | HorzAlign::Inside)
                && h_offset + table_width <= area_w + 0.5
            {
                return area_x + h_offset;
            }
            // [#3308/#3820] 비-TAC 중첩 표는 저장 폭을 유지하고, 부모 셀보다 좁으면
            // 저장 h_offset(편집기 대화상자 표시값)과 무관하게 셀 안 가운데에 배치한다.
            // 76076 p34의 near-fit 1×1 표도 이 계약을 따른다. 부모 폭으로의 확장은
            // PDF 줄바꿈·조각 높이를 바꾸므로 적용하지 않는다.
            if !table.common.treat_as_char
                && table_width
                    < area_w * crate::renderer::render_normalization::NESTED_STRETCH_MIN_RATIO
            {
                return area_x + (area_w - table_width).max(0.0) / 2.0;
            }
            match host_alignment {
                Alignment::Center | Alignment::Distribute => {
                    area_x + (area_w - table_width).max(0.0) / 2.0
                }
                Alignment::Right => area_x + (area_w - table_width).max(0.0),
                _ => area_x,
            }
        }
    }

    /// 표 세로 위치 결정 (text_wrap + v_offset + 캡션)
    pub(super) fn compute_table_y_position(
        &self,
        table: &crate::model::table::Table,
        table_height: f64,
        y_start: f64,
        col_area: &LayoutRect,
        depth: usize,
        caption_height: f64,
        caption_spacing: f64,
        para_y: Option<f64>,
        // [#6598] 앵커 문단의 저장 흐름 상단(HWPUNIT). `para_y` 가 칼럼 상단으로 들어오는
        // 경로를 이 값으로 바로잡는다.
        stored_anchor_vpos_hu: Option<i32>,
        allow_para_top_bleed: bool,
        // [#6929] 이 단(column)에 아직 아무것도 안 놓였나 — 공동 앵커 형제 쌓임과
        // 앵커 자신의 줄 예약을 가른다.
        column_is_empty: bool,
    ) -> f64 {
        let table_treat_as_char = table.common.treat_as_char;
        let table_text_wrap = if depth == 0 {
            table.common.text_wrap
        } else {
            crate::model::shape::TextWrap::Square
        };

        if depth == 0
            && !table_treat_as_char
            && matches!(
                table_text_wrap,
                crate::model::shape::TextWrap::TopAndBottom
                    | crate::model::shape::TextWrap::BehindText
                    | crate::model::shape::TextWrap::InFrontOfText
            )
        {
            // 자리차지(1) / 글뒤로(2) / 글앞으로(3): v_offset 기반 절대 위치

            // [hwpx-cowork] 2026-12-01 ③ T-tb-margin: 음수 세로 오프셋은 `object_alignment::vertical_offset_hu`(글자처럼 아님·
            // 문단 기준·본문 제한·호환 extendVertLimitToPageMargins 꺼짐이면 0, 개체 size 실측)으로 읽는다 — 그림·도형 자리(`shape_layout`)와
            // 같은 판정. 한/글 2022 실측 mwoip342183149 구역 3 표 804(vertOffset −99): 상자 위끝 = 문단 위 + 바깥 위 여백 283.
            let v_offset_hu =
                crate::renderer::float_placement::captioned_table_flow_vertical_offset_hu(table);
            let v_offset_hu = if v_offset_hu < 0 {
                crate::renderer::object_alignment::vertical_offset_hu(&table.common, self.extend_vert_limit.get())
            } else {
                v_offset_hu
            };
            let v_offset = hwpunit_to_px(v_offset_hu, self.dpi);
            // 문단 기준일 때 para_y 사용 (같은 문단의 여러 표가 동일 기준점 공유)
            let anchor_y = para_y.unwrap_or(y_start);
            // bit 13: VertRelTo가 'para'일 때 본문 영역으로 제한

            let page_h_approx = col_area.y * 2.0 + col_area.height;
            let vert_rel_to = table.common.vert_rel_to;
            // [#6598] 문단 기준 표의 저장 흐름 상단. `Some` 이면 아래 `ref_y` 와
            // `om_top_px` 가 같이 그 기준으로 옮겨간다(둘을 따로 켜면 1.9px 어긋난다).
            //
            // ⚠⚠ **입력이 모순인 경우만** 고친다. `para_y` 가 칼럼 상단과 같다는 것은
            // "이 문단이 단의 첫 줄"이라는 뜻인데, 저장 사다리는 그 문단이 더 아래에서
            // 시작한다고 적는다 — 둘 중 `para_y` 가 틀린 것이다.
            //
            // 이 두 조건을 다 요구하지 않고 "저장 vpos 가 para_y 보다 아래"만으로
            // 넓히면 자리차지 표 핀 **57건**이 깨진다(실측). 정상 문서에서는 저장 vpos
            // 가 문단 흐름 위치와 다른 게 오히려 흔하기 때문이다.
            let para_anchor_y = para_y.unwrap_or(y_start);
            let para_anchor_is_column_top = (para_anchor_y - col_area.y).abs() <= 0.5;
            // ⚠ 흐름(`y_start`)이 이미 칼럼 상단을 지났다는 **독립 증거**가 있어야 한다.
            // `y_start` 도 칼럼 상단이면 `para_y` 가 틀렸다고 볼 근거가 없다 — 이월된
            // 표의 빈 host 가 정확히 그 형상이고(#6032: para_y=y_start=col_y,
            // stored 65212=869.5px 는 **앞 쪽 말미** 좌표), 그때 저장 vpos 로 옮기면
            // 그 축의 계약이 깨진다.
            let flow_advanced_past_column_top = y_start > para_anchor_y + 0.5;
            let para_stored_anchor_y =
                if matches!(vert_rel_to, crate::model::shape::VertRelTo::Para)
                    && para_anchor_is_column_top
                    && flow_advanced_past_column_top
                {
                    stored_anchor_vpos_hu
                        .filter(|hu| *hu > 0)
                        .map(|hu| col_area.y + hwpunit_to_px(hu, self.dpi))
                        .filter(|y| *y > para_anchor_y + 0.5)
                        // ⚠⚠ 저장값이 **흐름을 뒷받침**할 때만 쓴다.
                        //
                        // 옳은 사례(2744465)는 저장 138.3 ↔ 흐름 139.9 로 1.6px 안이다 —
                        // `para_y` 만 낡았고 나머지 둘은 같은 곳을 가리킨다. 반대로
                        // `issue6147/156741101_press_release_band.hwpx` 는 저장 492.0 ↔
                        // 흐름 135.8/323.4 로 169~356px 벌어져 있다. 그 저장값은 이
                        // 배치와 무관한 좌표이고, 그걸 기준점으로 삼으면 뒤 내용이
                        // 용지 밖으로 밀려 **off-canvas 10건**이 났다.
                        .filter(|y| (*y - y_start).abs() <= 4.0)
                } else {
                    None
                };
            // Task #297: Page는 본문 영역(body area) 기준, Paper는 용지 전체 기준
            // (HWP 스펙: Page=쪽 본문, Paper=용지 전체). 바탕쪽 문맥에서는
            // col_area = paper_area이므로 두 경로 결과가 동일하여 회귀 없음.
            let (ref_y, ref_h) = match vert_rel_to {
                crate::model::shape::VertRelTo::Page => {
                    // Task #347: 본문 영역(body_area) 기준. 미설정 시 col_area 폴백.
                    let body = self.current_body_area.get();
                    if body.3 > 0.0 {
                        (body.1, body.3)
                    } else {
                        (col_area.y, col_area.height)
                    }
                }
                crate::model::shape::VertRelTo::Para => {
                    // [#6598] 문단 기준 오프셋의 기준점은 **앵커 문단의 흐름 상단**이다.
                    //
                    // 그런데 `para_y` 가 **칼럼 상단**으로 들어오는 경로가 있다
                    // (`2744465` 1쪽: 표는 문단 1 의 컨트롤인데 `para_index=1`,
                    // `y_offset=para_y=108.5=col_area.y`). 그러면 `v_offset` 전체가
                    // 앵커 문단 진행량만큼 위로 뜬다 — 테두리 그림은 제자리인데 그 안
                    // 양식이 통째로 31.3px 올라갔다.
                    //
                    // 저장 사다리가 그 문단의 흐름 상단을 정확히 적고 있다
                    // (`vertpos=2240HU=29.87px`, 108.5+29.87=138.4). 그것을 기준점으로
                    // 쓴다 — 한/글 실측 171.5 ≈ 138.4 + v_offset 31.41 + om_top 1.88.
                    //
                    // ⚠ **아래로만 움직인다.** 저장 vpos 가 현재 앵커보다 위를 가리키면
                    // 종전 경로를 그대로 둔다(되감김·재배치 문서를 건드리지 않는다).
                    let base_y = para_stored_anchor_y.unwrap_or(anchor_y);
                    (base_y, col_area.height - (base_y - col_area.y).max(0.0))
                }
                crate::model::shape::VertRelTo::Paper => {
                    // [#6874] 용지 기준 표의 세로 기준 높이는 **실제 용지 높이**다.
                    // `page_h_approx` 는 상·하 여백이 같다고 가정하는데 코퍼스 10k 의
                    // 48.0%(4,779건)가 그렇지 않다. 어긋난 문서에서는 `Bottom` 정렬이
                    // `ref_y + ref_h - …` 로 그대로 아래로 밀린다 — 위 30mm·아래 20mm
                    // 문서에서 1160.3px 대 실제 1122.5px = +37.8px(#6266 실측).
                    // 가로축은 이미 같은 자리에서 실제 용지 너비를 쓴다(`HorzRelTo::Paper`).
                    //
                    // ⚠ 아래 쪽 맞춤 가드(`pushed + table_height <= page_h_approx`)는
                    // 자리차지·글뒤로·글앞으로 **모든 표**가 타므로 건드리지 않는다.
                    // 이 기준 높이를 실제로 소비하는 `VertRelTo::Paper` 표는 10k 중
                    // 113문서·637개뿐이고, 그중 상≠하 문서는 6건(표 26개)이다.
                    let ph = self.current_page_height.get();
                    (0.0, if ph > 0.0 { ph } else { page_h_approx })
                }
            };
            // Top 캡션: 표 위치를 캡션 높이만큼 아래로 이동
            let caption_top_offset = if let Some(ref cap) = table.caption {
                use crate::model::shape::CaptionDirection;
                if matches!(cap.direction, CaptionDirection::Top) {
                    caption_height
                        + if caption_height > 0.0 {
                            caption_spacing
                        } else {
                            0.0
                        }
                } else {
                    0.0
                }
            } else {
                0.0
            };
            let vert_align = table.common.layout_vert_align();
            // [Task #898] Paper-relative 표는 v_offset 이 외곽 박스 (outer_margin 포함) 기준이므로
            // 가시 표 상단 = v_offset + outer_margin_top. 한컴 PDF (exam_math.hwp 바탕쪽 쪽번호 박스) 정합.
            // [#6598] `Para` 도 저장 기준점으로 옮긴 경우에는 바깥여백 위를 더한다 —
            // 한/글 실측 171.5 = 저장 상단 138.4 + v_offset 31.41 + om_top 1.88.
            // 앞 host 글 조각에서 받은 문단 상단도 바깥 상자의 원점이다.
            // 그 글의 내용 바닥은 push floor이며, 문단 오프셋에 위여백이
            // 들어 있다는 뜻은 아니다. 저장 앵커 재선택 여부와 분리한다.
            let om_top_px = if matches!(vert_rel_to, crate::model::shape::VertRelTo::Paper)
                || para_stored_anchor_y.is_some()
                || (matches!(vert_rel_to, crate::model::shape::VertRelTo::Para)
                    && matches!(table_text_wrap, TextWrap::TopAndBottom)
                    && self.table_push_floor.get().is_some())
                || (matches!(vert_rel_to, crate::model::shape::VertRelTo::Para)
                    && matches!(
                        table_text_wrap,
                        TextWrap::BehindText | TextWrap::InFrontOfText
                    )) {
                hwpunit_to_px(table.outer_margin_top as i32, self.dpi)
            } else {
                0.0
            };
            let om_bottom_px = if matches!(vert_rel_to, crate::model::shape::VertRelTo::Paper) {
                hwpunit_to_px(table.outer_margin_bottom as i32, self.dpi)
            } else {
                0.0
            };
            let raw_y = if matches!(
                vert_rel_to,
                crate::model::shape::VertRelTo::Page | crate::model::shape::VertRelTo::Paper
            ) {
                // [hwpx-cowork] 2026-11-24 쪽·종이 기준 세로 가운데·아래 정렬은 차지 상자(표 + 바깥 위·아래 여백 + 위/아래
                // 캡션과 간격)를 정렬하고, 표는 그 상자에서 위 여백(+ 위 캡션)만큼 내려 그린다 — 개체 차지 상자 규칙
                //, 한/글 2022 COM 실측 probe_objects_capvalign(쪽 가운데
                // 21000×4000 표: 아래 캡션 532px·위 캡션 556px, 쪽 아래 + 위 캡션 표 아래끝 = 본문 아래끝 1009px). 종전에는
                // 표만 정렬하고 위 캡션을 뒤에 더해 가운데는 캡션 절반만큼 아래, 아래 정렬은 본문 밖으로 밀렸다.
                // 그림은 같은 규칙을 이미 쓴다(같은 시험지의 그림 사례 모두 일치). 위 정렬은 종전 식과 같다.
                let caption_bottom_extent = table.caption.as_ref().map_or(0.0, |cap| {
                    if matches!(cap.direction, crate::model::shape::CaptionDirection::Bottom)
                        && caption_height > 0.0
                    {
                        caption_height + caption_spacing
                    } else {
                        0.0
                    }
                });
                let offset = hwpunit_to_px(
                    crate::renderer::float_placement::signed_hwpunit(table.common.vertical_offset),
                    self.dpi,
                );
                let om_t = hwpunit_to_px(i32::from(table.outer_margin_top), self.dpi);
                let om_b = hwpunit_to_px(i32::from(table.outer_margin_bottom), self.dpi);
                match crate::renderer::float_placement::effective_vert_align(vert_rel_to, vert_align) {
                    crate::model::shape::VertAlign::Center => {
                        let occupied =
                            table_height + om_t + om_b + caption_top_offset + caption_bottom_extent;
                        ref_y + (ref_h - occupied) / 2.0 + offset + om_t + caption_top_offset
                    }
                    crate::model::shape::VertAlign::Bottom
                    | crate::model::shape::VertAlign::Outside => {
                        ref_y + ref_h - offset - om_b - caption_bottom_extent - table_height
                    }
                    _ => {
                        crate::renderer::float_placement::absolute_table_vertical_geometry(
                            table,
                            ref_y,
                            ref_h,
                            table_height,
                            self.dpi,
                        )
                        .0 + caption_top_offset
                    }
                }
            } else {
                match crate::renderer::float_placement::effective_vert_align(vert_rel_to, vert_align) {
                    crate::model::shape::VertAlign::Top
                    | crate::model::shape::VertAlign::Inside => {
                        ref_y + v_offset + caption_top_offset + om_top_px
                    }
                    crate::model::shape::VertAlign::Center => {
                        ref_y + (ref_h - table_height) / 2.0 + v_offset + caption_top_offset
                    }
                    crate::model::shape::VertAlign::Bottom
                    | crate::model::shape::VertAlign::Outside => {
                        ref_y + ref_h - table_height - v_offset + caption_top_offset - om_bottom_px
                    }
                }
            };
            // Para 기준 + bit 13: 본문 영역으로 제한
            // 앞선 표/텍스트가 차지한 영역(y_start) 아래로 밀어내고, 본문 영역 내로 클램핑
            // Task #347: TopAndBottom 만 y_start 이하로 밀어냄. 글뒤로(BehindText) /
            // 글앞으로(InFrontOfText) 표는 절대 위치 오버레이이므로 push-down 미적용.
            if matches!(vert_rel_to, crate::model::shape::VertRelTo::Para) {
                let body_top = col_area.y;
                let body_bottom = col_area.y + col_area.height - table_height;
                let declared_height = hwpunit_to_px(table.common.height as i32, self.dpi).max(0.0);
                let allow_rowbreak_object_bottom_bleed =
                    matches!(table.layout_page_break(), TablePageBreak::RowBreak)
                        && !table.common.treat_as_char
                        && table.row_count == 1
                        && table.col_count == 1
                        && table.cells.len() == 1
                        && signed_hwpunit(table.common.vertical_offset) <= 0
                        && declared_height > 0.0
                        && table_height
                            > declared_height + ROWBREAK_OBJECT_BOTTOM_BLEED_TOLERANCE_PX;
                // [#6929] 앵커가 칼럼 맨 위면 push-down 의 기준은 **앵커 자신**이다.
                //
                // `#347` 의 push-down 은 "앞선 표·텍스트 아래로 민다"인데, 앵커 문단이
                // 칼럼 최상단에 있으면 앞선 것이 없다. 그때 `y_start` 가 앵커보다 아래인
                // 것은 **앵커 문단 자신의 줄 예약**뿐이고, 그 아래로 밀면 문단 기준
                // `vert_offset` 이 통째로 무시된다. 실측(`samples/issue6929/148776468_…​.hwp`
                // 1쪽): 본문 상단 94.5 + 저장 `vertOffset` 433 HU(5.77px) = 100.3 인데
                // `y_start` 118.5(= 94.5 + 앵커 줄 24.0)로 밀려, 표 아래끝이 제목 문단을
                // 18.2px 침범했다. 한/글 2020 정본은 100.2 에 그린다.
                //
                // ⚠ **단이 비었을 때만**이다. 한 문단에 자리차지 표가 여럿 달리면
                // (co-anchored) 그 쌓임을 만드는 것이 `y_start` 다 — `#1639` 가 그 순서를,
                // `#1549` 가 "보이는 host 제목 아래로 민다"를 잠그고 있다. 둘 다 이 조건에서
                // 빠진다(앞자는 형제가 이미 놓여 단이 비지 않았고, 뒷자는 제목 줄이 먼저 놓인다).
                let anchor_at_column_top = (anchor_y - col_area.y).abs() <= 0.5;
                let push_floor = if anchor_at_column_top
                    && column_is_empty
                    && matches!(vert_align, crate::model::shape::VertAlign::Top)
                    && v_offset > 0.0
                {
                    anchor_y
                } else {
                    // [#7418] 바로 앞이 이 표의 host 글 조각이면 바닥은 그 글의 **내용 바닥**
                    // 이다. `y_start` 는 host 마지막 줄의 줄간격까지 지난 흐름 y 라, 문단 기준
                    // 오프셋이 그 줄간격 띠 안을 가리키는 표를 띠 아래로 밀었다. 한/글은 띠
                    // 안에 둔다 — 78494 9쪽 pi=90: host 공백 줄 175.9..195.9(줄간격 12px 로
                    // 흐름 207.9), 표 위끝 한/글 199.3 = 문단 상단 175.9 + 오프셋 21.65 + 1.9.
                    // 다른 앞 항목(앞 문단·같은 문단의 앞 표)은 값이 없어 종전대로 `y_start`.
                    self.table_push_floor
                        .get()
                        .filter(|floor| *floor < y_start)
                        .unwrap_or(y_start)
                };
                let pushed =
                    if matches!(table_text_wrap, crate::model::shape::TextWrap::TopAndBottom) {
                        raw_y.max(push_floor)
                    } else {
                        raw_y
                    };
                let min_y = if allow_para_top_bleed && v_offset < 0.0 {
                    body_top + v_offset
                } else {
                    body_top
                } + if matches!(
                    table_text_wrap,
                    TextWrap::BehindText | TextWrap::InFrontOfText
                ) {
                    // 본문 제한도 원점과 같은 바깥 상자 좌표계로 적용한다.
                    // 괘선 상단을 본문 상단에 제한하면 이미 소비한 위여백이 사라진다.
                    om_top_px
                } else {
                    0.0
                };
                // [#4514] 문단 기준 다행 RowBreak overlay(글앞/글뒤) 표는 상향 클램프를
                // 걸지 않는다. 앵커가 쪽 하단 부근이면 body_bottom 클램프가 표를 수백
                // px 위로 끌어올려 선행 표 위에 겹쳐 그렸다(8쪽: 880→491.4, 555.5px
                // 겹침 — 판독 불가). 한컴은 이 표를 쪽 경계에서 행 분할한다. 분할
                // 페인트 전 단계로, 앵커 위치를 보존하고 하단 bleed 는 쪽에서 잘리게
                // 둔다(겹침 해소가 우선). 1×1 장식 래퍼는 종전 클램프 유지.
                let overlay_multirow_rowbreak = matches!(
                    table_text_wrap,
                    crate::model::shape::TextWrap::InFrontOfText
                        | crate::model::shape::TextWrap::BehindText
                ) && table.row_count > 1
                    && matches!(table.layout_page_break(), TablePageBreak::RowBreak);
                // [#6267] 관문 ①의 예외 — 호스트 문단이 **이미 그린 글**을 가진
                // 자리차지 표. #1658/#1858 의 "하단 고정 틀"(결재·발신명의)은 빈
                // 문단이 host 라 클램프가 흐름을 거슬러 올라가도 겹칠 텍스트가 없고,
                // 그래서 offset 을 "쪽 하단 핀" 으로 읽어도 무해했다. 반면 글이 있는
                // host 에서는 클램프 상향이 곧 그 글과의 겹침이므로, offset 값과
                // 무관하게 "자리차지는 텍스트와 겹칠 수 없다"는 J3 계약이 이긴다.
                // 156726353 1쪽 문단 8 실측: offset 9507HU 표가 raw 954.0 → 클램프 937.0 로
                // 끌려와 직전 줄(926.4..945.1)을 8.1px 침범(한글 952.9).
                let host_has_painted_text = self.para_float_host_has_text.get();
                if allow_rowbreak_object_bottom_bleed || overlay_multirow_rowbreak {
                    pushed.max(min_y)
                } else {
                    let clamped = pushed.clamp(min_y, body_bottom.max(min_y));
                    // [#5699 J3] 자리차지(TopAndBottom) 표를 body_bottom 클램프가
                    // 흐름 위치(y_start) 위로 끌어올리면 이미 페인트된 직전 줄과
                    // 반드시 겹친다(37787 규제영향분석서 p6: 1017.6→990.8 상향으로
                    // 직전 줄 983..1003 침범). 자리차지는 텍스트가 겹칠 수 없는
                    // 계약이므로 이때만 클램프를 풀어 하단 여백 bleed 로 둔다
                    // (#4514 overlay 계열과 같은 페인트 단계 보정). 흐름을 침범하지
                    // 않는 클램프는 종전대로 유지하며, 해제는 다음 형상으로 한정한다.
                    //
                    // ① Top 정렬 + offset 0 (앵커가 곧 흐름 위치인 순수 흐름 표):
                    //    offset 배치 표(결재·발신명의 하단 고정 틀, off≈2500~3400HU)는
                    //    이 클램프가 "쪽 하단 핀 고정" 의미를 겸한다(#1658/#1858 —
                    //    흐름이 지나갔어도 body 하단 밀착이 정답).
                    // ② 흐름이 아직 본문 영역 안 (y_start ≤ 본문 하단): 흐름이 이미
                    //    본문 밖까지 밀린 과적 쪽에서는 클램프가 쪽 안으로 되끌어오는
                    //    안전망을 겸하고, 해제는 후속 아이템 꼬리를 쪽 밖으로 밀어낸다
                    //    (issue1891 fixture p39 실측: 해제 +33px 가 다음 표 2줄을
                    //    쪽 밖으로 추가 이탈시킴).
                    // ③ 표 전체가 용지 안에 그려지는 소폭 하단-여백 bleed 만 허용.
                    // [#6267] 글이 있는 host 는 기준이 y_start 가 아니다 — 호스트
                    // 텍스트는 표 앵커(y_start) **아래로** 흐르고 표는 offset 만큼 더
                    // 아래에 앉으므로, 겹침 여부는 클램프가 표를 제 자리(pushed)에서
                    // 끌어올렸는지로 본다. 종이 밖으로 나가지 않는 한 하단 여백 bleed 로
                    // 두는 것이 "자리차지는 글과 겹칠 수 없다"는 J3 계약에 맞는다.
                    let visible_host_release = host_has_painted_text
                        && clamped < pushed - 0.5
                        && pushed + table_height <= page_h_approx + 0.5;
                    if matches!(table_text_wrap, crate::model::shape::TextWrap::TopAndBottom)
                        && matches!(
                            table.common.layout_vert_align(),
                            crate::model::shape::VertAlign::Top
                                | crate::model::shape::VertAlign::Inside
                        )
                        && (visible_host_release
                            || (signed_hwpunit(table.common.vertical_offset) == 0
                                && clamped < y_start - 0.5
                                && y_start <= body_bottom + table_height + 0.5
                                && y_start + table_height <= page_h_approx + 0.5))
                    {
                        if std::env::var("RHWP_5699_DBG").is_ok() {
                            eprintln!(
                                "DBG5699_J3 bodybottom-clamp release: clamped={clamped:.1} < y_start={y_start:.1}, keep pushed={:.1}",
                                pushed.max(min_y)
                            );
                        }
                        pushed.max(min_y)
                    } else {
                        clamped
                    }
                }
            } else {
                raw_y
            }
        } else if depth == 0 {
            let v_offset = if table_treat_as_char {
                hwpunit_to_px(table.common.vertical_offset as i32, self.dpi)
            } else {
                0.0
            };
            if let Some(ref caption) = table.caption {
                use crate::model::shape::CaptionDirection;
                if matches!(caption.direction, CaptionDirection::Top) {
                    y_start + caption_height + caption_spacing + v_offset
                } else {
                    y_start + v_offset
                }
            } else {
                y_start + v_offset
            }
        } else {
            // 중첩 표: outer_margin_top 적용
            let om_top = hwpunit_to_px(table.outer_margin_top as i32, self.dpi);
            y_start + om_top
        }
    }

    /// [Task #2089] 가로쓰기 셀 본문 배치 — 셀 문단/TAC/수식/중첩표 방출.
    /// 원본 무변경 통이동 (탈출은 전부 내부 루프 소속).
    #[allow(clippy::too_many_arguments)]
    fn layout_horizontal_cell_paragraphs(
        &self,
        tree: &mut PageLayoutContext,
        table_node: &mut RenderNode,
        cell_node: &mut RenderNode,
        cell: &crate::model::table::Cell,
        composed_paras: &[ComposedParagraph],
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        bin_data_content: &[BinDataContent],
        table_meta: Option<(usize, usize)>,
        enclosing_cell_ctx: &Option<CellContext>,
        content_cell_ctx: &Option<CellContext>,
        row_filter: Option<(usize, usize)>,
        row_y: &[f64],
        effective_valign: VerticalAlign,
        v: HorizontalCellVars,
    ) {
        // 문단 테두리는 현재 셀 안에서만 연결한다. 중첩 셀도 별도 큐를 사용해
        // 부모 셀/본문 문단의 외곽선 병합에 섞이지 않는다.
        let paragraph_background_index = cell_node.children.len();
        let parent_border_ranges = std::mem::take(&mut *self.para_border_ranges.borrow_mut());
        let parent_border_scope = self.collect_cell_para_borders.replace(true);
        let parent_border_override = self.border_box_override.replace(None);
        let HorizontalCellVars {
            cell_idx,
            r,
            cell_y,
            cell_h,
            content_cell_y,
            pad_top,
            inner_x,
            inner_width,
            inner_height,
            cell_box_x,
            cell_box_w,
            text_y_start,
            stored_frame_origin_y,
            use_top_vpos_anchor,
            upper_clip_line_reservation,
            trust_stored_cell_flow,
            has_nested_table,
            section_index,
            outline_numbering_id,
            depth,
            clamp_header_negative_para_offset,
            header_or_master_cell,
            outer_host_stored_vpos_hu,
            inline_table_flow_y_shift,
            single_row_continuation,
            single_row_continuation_offset,
            single_row_fragment,
            single_row_fragment_content_offset,
            force_source_start_cut,
            replay_terminal_boundary_unit,
            split_terminal,
        } = v;
        let stored_empty_picture_frame = (row_filter.is_none() && !single_row_fragment)
            .then(|| self.stored_empty_picture_cell_frame(cell, table))
            .flatten()
            .filter(|frame| hwpunit_to_px(frame.content_height_hu, self.dpi) <= inner_height + 0.5);
        let stored_inline_frame = (row_filter.is_none() && !single_row_fragment)
            .then(|| self.stored_inline_content_frame(cell, table))
            .flatten();
        let single_column_flow = self.stored_single_column_cell_flow(&cell.paragraphs);
        let inner_area = LayoutRect {
            x: inner_x,
            y: text_y_start,
            width: inner_width,
            height: inner_height,
        };
        // 1×1 RowBreak 표는 행을 다시 자를 수 없으므로, 부모가 넘긴 픽셀
        // viewport를 이 셀 자신의 유닛 경계로 되돌린다. 여기서 얻은 범위는
        // `layout_partial_table`의 start_cut/end_cut와 같은 의미다. 단순히 현재
        // 셀 하단에서 줄을 버리면 중첩 표/비인라인 컨트롤은 이후 쪽 소유를 잃고
        // SVG clip에만 가려진다 (#3637 HWP 2020 p25–p30).
        // 마지막 조각은 다음 페이지로 넘길 소유자가 없다. 이때 viewport cut을
        // 적용하면 한컴이 같은 쪽에 보존하는 꼬리 문단/중첩 표를 영구 유실한다.
        // 기존 line-fit 경로도 `split_terminal`에서 같은 예외를 두었다 (#3658).
        // Stage 42 diagnostic: make the same source-unit viewport available to
        // native HWP5 RowBreak fragments as to stored HWPX fragments.  The
        // selected overflow fixtures and issue2007 ownership tests determine
        // the final, narrower eligibility predicate.
        let fragment_cut_units = if single_row_fragment
            && row_filter.is_some()
            && (!split_terminal || force_source_start_cut)
        {
            let offset = single_row_fragment_content_offset
                .unwrap_or_else(|| single_row_continuation_offset.unwrap_or(0.0))
                .max(0.0);
            // 앞 조각의 콘텐츠는 `content_cell_y`가 이미 음수 방향으로 옮겨 놓고
            // 물리 Cell clip이 위쪽을 제거한다. 여기서 start까지 다시 버리면 현
            // 페이지 상단에 이어져야 할 줄이 사라진다. 따라서 현재 페이지 **하단**
            // 까지만 정확히 자르고, 앞부분은 같은 논리 원점에서 배치시킨다.
            let start = if force_source_start_cut {
                let units = self.cell_units_fitting_height(cell, table, styles, offset);
                if replay_terminal_boundary_unit {
                    // Native HWP5 short-parent child fragments can end the preceding
                    // viewport inside the final source unit.  That unit is physically
                    // clipped on the preceding page, so treating it as fully consumed
                    // loses its first visible line on the terminal continuation
                    // (76076 p81 -> p82).  Keep the outer fragment geometry intact and
                    // replay exactly that boundary unit on the next page.
                    units.saturating_sub(1)
                } else {
                    // terminal_rowbreak_source_cursor-only (76076 p33 -> p34) already
                    // owns every unit through `units`; replaying one back here would
                    // repaint its last source line again.
                    units
                }
            } else {
                0
            };
            let end = self
                .cell_units_fitting_height(cell, table, styles, offset + cell_h.max(0.0))
                .max(start);
            Some((start, end))
        } else {
            None
        };
        let fragment_line_ranges = fragment_cut_units
            .map(|(start, end)| self.cell_line_ranges_from_cut(cell, table, styles, start, end));
        // [#5818] 셀 안 어울림(Square 계열) float 그림/도형 존재 신호 — 셀 문단
        // 줄이 저장 LINE_SEG cs/sw(한컴이 인코딩한 wrap 배제)를 존중하게 한다
        // (156599239 머리 표: 로고 옆 `경 찰 대 학` 줄의 저장 cs=4037HU 가
        // 무시돼 글자가 로고 안쪽 32.8px 지점에서 시작). 중첩 복원을 위해
        // 이전 값을 보관했다가 루프 뒤 되돌린다.
        let prev_cell_square_float = self.cell_has_square_float.get();
        let prev_nested_float_frame = self.nested_float_frame.get();
        let cell_square_float = cell.paragraphs.iter().any(|p| {
            p.controls.iter().any(|c| {
                // 어울림 중첩 표도 같은 배제를 만든다(여권 발급 신청서 '배우자의
                // 로마자 성' 칸: 상자 표 옆 안내문의 저장 cs=23596HU).
                let common = match c {
                    Control::Picture(pic) => Some(&pic.common),
                    Control::Shape(shape) => Some(shape.common()),
                    Control::Table(table) => Some(&table.common),
                    _ => None,
                };
                common.is_some_and(|cm| {
                    !cm.treat_as_char
                        && matches!(
                            cm.text_wrap,
                            crate::model::shape::TextWrap::Square
                                | crate::model::shape::TextWrap::Tight
                                | crate::model::shape::TextWrap::Through
                        )
                })
            })
        });
        self.cell_has_square_float.set(cell_square_float);
        let collapse_stored_wrap_spacers = self.profile.get().hwp5_stored_pagination_layout()
            && !table.common.treat_as_char
            && matches!(
                table.layout_page_break(),
                crate::model::table::TablePageBreak::RowBreak
            )
            && cell.paragraphs.iter().enumerate().any(|(pi, p)| {
                p.controls
                    .iter()
                    .enumerate()
                    .any(|(ci, _)| stored_square_picture_has_adjacent_text(cell, pi, ci))
            });
        // 셀 내 문단 + 컨트롤 통합 레이아웃
        let mut para_y = text_y_start;
        let mut has_preceding_text = false;
        // [hwpx-cowork] 어울림 밴드(`layout_picture_band`) 원점(밴드 host 위 y)과 직전 밴드 문단의 마지막 줄 vpos.
        let mut cell_float_band_origin: Option<(f64, i32)> = None;
        // [#8686] 흐름을 전진시키지 않은 칸 안 자리차지 표의 바깥 상자 띠.
        let mut cell_float_bands: Vec<std::ops::Range<f64>> = Vec::new();
        let sequential_nested_layout =
            self.sequential_nested_cell_layout(composed_paras, &cell.paragraphs, styles);
        let stored_block_flow = sequential_nested_layout
            .as_ref()
            .is_some_and(|layout| layout.paragraph_origins.is_some());
        for (cp_idx, (composed, para)) in composed_paras
            .iter()
            .zip(cell.paragraphs.iter())
            .enumerate()
        {
            // 재조판 좌표 뷰의 임시 복사본을 원본 주소 기반 캐시에 넘기지 않는다.
            let source_controls = &para.controls;
            let frame_paragraph = composed.paragraph_with_frame_geometry(para);
            let para = frame_paragraph.as_ref();
            if fragment_cut_units.is_none() {
                if let Some(origins) = sequential_nested_layout
                    .as_ref()
                    .and_then(|layout| layout.paragraph_origins.as_ref())
                {
                    para_y = text_y_start + origins[cp_idx];
                }
            }
            // Keep rendering and fragment-unit accounting on the same cursor:
            // these empty wrap lines already belong to the preceding nested table.
            if collapse_stored_wrap_spacers && stored_nested_table_empty_wrap_spacer(cell, cp_idx) {
                continue;
            }
            // [#5601] 이 문단이 저장-앵커 스냅으로 spacing_before 를 선차감했는지.
            let mut snap_anchored_with_spacing_before = false;
            // [hwpx-cowork] 이 문단 y 를 저장 앵커(첫 줄 vpos)로 받았는지.
            let mut stored_anchor_applied = false;
            let (start_line, end_line) = fragment_line_ranges
                .as_ref()
                .and_then(|ranges| ranges.get(cp_idx).copied())
                .unwrap_or((0, composed.lines.len()));
            let mixed_nested_split = fragment_cut_units.and_then(|(start, end)| {
                self.mixed_nested_split_from_cut(cell, table, styles, start, end, cp_idx)
            });
            let visible_non_inline_controls = fragment_cut_units.is_some_and(|(start, end)| {
                self.cell_cut_contains_non_inline_control_units(
                    cell, table, styles, start, end, cp_idx,
                )
            });
            // 빈 host 문단은 블록 중첩 표만 담을 수 있다. 그러므로 이 조각이
            // 실제 unit cut을 가진 경우에만 빈 범위를 건너뛴다. 일반 표까지
            // 건너뛰면 `근거설명`처럼 text_len=0인 host의 Table control 자체가
            // 방출되지 않는다 (76076 regulatory analysis p34).
            if fragment_cut_units.is_some()
                && start_line >= end_line
                && mixed_nested_split.is_none()
                && !visible_non_inline_controls
            {
                continue;
            }
            let cell_context = if let Some(ref ctx) = content_cell_ctx {
                let mut new_ctx = ctx.clone();
                if let Some(last) = new_ctx.path.last_mut() {
                    last.cell_index = cell_idx;
                    last.cell_para_index = cp_idx;
                    last.text_direction = cell.text_direction;
                }
                Some(new_ctx)
            } else {
                table_meta.map(|(pi, ci)| CellContext {
                    in_textbox: false,
                    parent_para_index: pi,
                    path: vec![CellPathEntry {
                        control_index: ci,
                        cell_index: cell_idx,
                        cell_para_index: cp_idx,
                        text_direction: cell.text_direction,
                    }],
                })
            };

            let has_table_ctrl = source_controls
                .iter()
                .any(|c| matches!(c, Control::Table(_)));
            // [Task #573] inline TAC 표(treat_as_char=true) 와 block 표(treat_as_char=false)
            // 를 분리. 인라인 TAC 표가 있는 셀 paragraph 의 surrounding text (예: "ㄷ. ",
            // "이다.") 가 layout_composed_paragraph 호출 미진입으로 미렌더되던 결함 정정.
            // block 표는 별도 layout_table 호출로 배치되므로 텍스트 흐름 외부 — 기존
            // ELSE 분기 로직 유지. inline TAC 표는 layout_composed_paragraph 의 run_tacs
            // 에서 텍스트와 함께 배치되어야 함.
            let has_block_table_ctrl = source_controls
                .iter()
                .any(|c| matches!(c, Control::Table(t) if !t.common.treat_as_char));

            // HWP/HWPX가 셀 내부 문단의 LINE_SEG.vpos를 제공하는 경우에는
            // 누적 y 대신 그 절대 위치를 우선한다. 조직도형 표처럼 셀 하나에
            // 여러 짧은 문단이 있고 paraPr spacing/lineSpacing이 함께 지정된
            // 문서는 한컴이 각 문단 top을 vpos로 고정해 둔다. 누적 y만 쓰면
            // spacing_before가 중복되거나 음수 line_spacing이 누적되어 줄 위치가
            // 점점 어긋난다.
            //
            // 단, vpos == 0 은 "앵커 없음"의 센티널이기도 하다. 셀 안 문단이 전부
            // vpos == 0 으로 저장된 문서(중첩 표 안쪽 셀에서 흔하다)에서 이를 절대
            // 위치로 받아들이면 모든 문단이 셀 상단이라는 같은 y 로 리셋되어 서로
            // 겹쳐 그려진다. 첫 문단의 vpos == 0 은 "셀 상단"이라는 유효한 값이므로
            // 그대로 두고, 두 번째 이후 문단은 양수 vpos 가 저장돼 있을 때만 앵커로
            // 쓴다. (같은 파일의 text_y_start 계산도 `v > 0.0` 을 앵커 조건으로 쓴다)
            // 셀 안의 문단 또는 문단 내부 줄이 중간에 `vpos=0`으로 다시 시작한 뒤,
            // 그 다음 양수 vpos를 cell top 기준 절대 좌표로 해석하면 앞 문단 위로
            // 되감겨 겹친다. 이 reset은 RowBreak continuation에만 한정되지 않는다.
            // 예컨대 42065 p2의 일반 9×2 표 우측 셀과 p10--p16의 손자 1×1 셀은
            // 모두 같은 저장 형식이다. reset 뒤에는 저장 anchor 대신 누적 flow를
            // 쓴다. 첫 문단 첫 줄의 0은 정상적인 cell-top anchor이므로 제외한다.
            let local_vpos_restart_seen = cell
                .paragraphs
                .iter()
                .take(cp_idx.saturating_add(1))
                .enumerate()
                .any(|(prior_para_idx, prior)| {
                    prior.line_segs.iter().enumerate().any(|(line_idx, seg)| {
                        seg.vertical_pos == 0
                            && (prior_para_idx > 0 || line_idx > 0)
                            && !crate::renderer::height_measurer::stored_seg_is_row_fragment(
                                prior, line_idx,
                            )
                    })
                });
            // [#7416] 앞 문단의 저장 줄 사다리를 버리고 다시 조판해 **줄 수가 달라졌으면**,
            // 뒤 문단들의 저장 vpos 는 버린 사다리의 줄 수를 전제로 적힌 값이다. 그 값을
            // 앵커로 쓰면 다시 조판한 줄 수와 무관하게 옛 자리로 되돌아가 빈 띠나 겹침이
            // 생긴다(issue6639 원본: 칸 31 이 저장 28 줄 → 재조판 25 줄인데 문단 3~10 이
            // 28 줄 자리에 그려져 칸 아래로 밀렸다). 한/글은 이 사다리를 통째로 무시한다.
            // 위 reset 과 같이, 그 뒤로는 누적 흐름을 쓴다.
            let prior_row_count_changed = composed_paras
                .iter()
                .zip(cell.paragraphs.iter())
                .take(cp_idx)
                .any(|(prior_composed, prior)| {
                    !prior.line_segs.is_empty()
                        && prior.line_segs.iter().all(|seg| {
                            seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
                                == 0
                        })
                        && prior_composed.lines.len() != prior.line_segs.len()
                });
            let has_stored_para_anchor = !local_vpos_restart_seen
                && !prior_row_count_changed
                && crate::renderer::first_seg_vpos_is_anchor(para, cp_idx);
            let use_saved_cell_para_vpos = use_top_vpos_anchor
                || trust_stored_cell_flow
                || has_initial_tac_shape_host(&cell.paragraphs);
            if std::env::var("RHWP_DIAG_5601B").is_ok() && trust_stored_cell_flow {
                eprintln!(
                    "DIAG5601B cp={cp_idx} use={use_saved_cell_para_vpos} anchor={has_stored_para_anchor} restart={local_vpos_restart_seen} para_y_in={para_y:.1} first_vpos={:?}",
                    para.line_segs.first().map(|s| s.vertical_pos)
                );
            }
            if let Some(flow) = &single_column_flow {
                if start_line == 0 && !single_row_continuation && !single_row_fragment {
                    let spacing_before = styles
                        .para_styles
                        .get(para.para_shape_id as usize)
                        .map_or(0.0, |style| style.spacing_before);
                    let anchored_y = cell_para_line_anchor_y(
                        text_y_start,
                        content_cell_y,
                        pad_top,
                        flow.line_origins_hu[cp_idx][0],
                        self.dpi,
                        use_top_vpos_anchor,
                        upper_clip_line_reservation,
                    );
                    para_y = anchored_y - spacing_before;
                    snap_anchored_with_spacing_before = spacing_before > 0.0;
                }
            } else if use_saved_cell_para_vpos
                && (!has_nested_table || trust_stored_cell_flow)
                && has_stored_para_anchor
            {
                if let Some(first_seg) = para.line_segs.first() {
                    if first_seg.vertical_pos >= 0 {
                        let spacing_before = styles
                            .para_styles
                            .get(para.para_shape_id as usize)
                            .map(|s| s.spacing_before)
                            .unwrap_or(0.0);
                        let anchored_y = cell_para_line_anchor_y(
                            text_y_start,
                            content_cell_y,
                            pad_top,
                            first_seg.vertical_pos,
                            self.dpi,
                            use_top_vpos_anchor,
                            upper_clip_line_reservation,
                        );
                        // [#6264] 이 문단이 품은 중첩 표가 **앵커 아래에 담기지
                        // 않으면** 저장 앵커를 쓰지 않는다.
                        //
                        // 저장 사다리는 호스트 문단의 **줄 높이만** 적고 그 문단이
                        // 품은 표를 기술하지 않는다 — 1977964 1쪽 셀[3]:
                        // `p[23] vpos=61756HU(823.4px) lh=900(12px)` 인데 그 문단이
                        // 품은 2×3 표의 선언 높이 합은 569px 다. vpos 를 앵커로 쓰면
                        // 셀 안쪽 바닥까지 13.4px 만 남아 표가 14.8px 로 눌리고 1행이
                        // 통째로 빠진다(세로 괘선 전부·본문 71줄 소실).
                        //
                        // 한글은 이 vpos 를 쓰지 않고 앞 문단 뒤로 흘린다(실측 첫
                        // 가로 괘선 405.2px). rhwp 의 자연 흐름 값도 이미 그 자리다
                        // (`para_y` 403.8px) — 앵커만 쓰지 않으면 제자리로 돌아온다.
                        //
                        // `calc_nested_controls_bottom_height` 의 #4533 캡이 이 형상을
                        // `ladder_end` 로 눌러 `stored_flow_shape_is_trusted` 의
                        // `non_flow_object_extent` 게이트를 통과시키므로, 배치 시점에
                        // 문단 단위로 다시 본다. 앵커 아래에 담기는 셀(#5601 00451)은
                        // 이 조건을 그대로 통과하므로 종전 동작이 유지된다.
                        let hosted_nested_h: f64 = source_controls
                            .iter()
                            .map(|ctrl| match ctrl {
                                Control::Table(t) => self.calc_nested_table_height(t, styles),
                                _ => 0.0,
                            })
                            .sum();
                        let anchored_hosted_content_fits = hosted_nested_h <= 0.0
                            || anchored_y + hosted_nested_h
                                <= content_cell_y + pad_top + inner_height + 0.5;
                        if anchored_hosted_content_fits {
                            stored_anchor_applied = true;
                            // layout_composed_paragraph()가 spacing_before를 더하므로
                            // 호출 전에 그 값을 빼서 최종 line top이 vpos와 일치하게 한다.
                            para_y = anchored_y - spacing_before;
                            // [#5601] Center/Bottom 셀의 column-top 문단은 composed 의
                            // suppress 경로가 재가산까지 막아 앞 간격이 유실된다 —
                            // 이 문단의 composed 호출 직전에 전량 재가산 토글을 켠다.
                            snap_anchored_with_spacing_before = spacing_before > 0.0;
                        }
                    }
                }
            }
            // [#8686] 앞 문단의 자리차지 표 띠는 흐름을 전진시키지 않는다. 이 문단의
            // 첫 줄이 띠와 겹칠 때만 띠 끝으로 넘어간다.
            if let Some(line) = para.line_segs.first() {
                let before = styles
                    .para_styles
                    .get(para.para_shape_id as usize)
                    .map_or(0.0, |style| style.spacing_before);
                para_y = crate::renderer::float_placement::clear_topbottom_bands(
                    &cell_float_bands,
                    para_y,
                    before,
                    hwpunit_to_px(line.line_height, self.dpi),
                );
            }

            // [hwpx-cowork] 어울림 밴드 소유자가 낸 칸 줄의 vpos 는 밴드 host 위를 원점으로 한다. 같은 밴드의 뒤
            // 문단은 그 원점 + 첫 줄 vpos 에 놓는다 — 옆 자리 없는 그림 뒤 문단이 그림 아래로 간다. 측정
            // (`height_measurer` 칸 내용 높이의 밴드 흐름)과 같은 원점 규칙이다. 한/글 2022 재저장 줄(조판 회귀
            // regression-20261104 W cell pic SQUARE top 빈 host): host 줄 0, 뒤 문단 20566.
            match (para.layout_float_band, para.line_segs.first(), para.line_segs.last()) {
                (true, Some(first), Some(last)) => {
                    let origin = match cell_float_band_origin {
                        Some((origin, previous)) if first.vertical_pos >= previous => {
                            para_y = para_y.max(origin + hwpunit_to_px(first.vertical_pos, self.dpi));
                            origin
                        }
                        _ => para_y,
                    };
                    cell_float_band_origin = Some((origin, last.vertical_pos));
                }
                _ => cell_float_band_origin = None,
            }

            // [#6630] 세로 가운데/아래 셀의 첫 문단이 저장 앵커를 쓰지 않았으면 저장 vpos 를
            // 상한으로 한 위 여백을 더한다 — 내용 높이(`calc_para_lines_height`)에 같은 값이
            // 들어 있어 정렬이 맞는다. Top 셀은 `text_y_start` 가 저장 vpos 를 이미 품고, 앵커를
            // 쓴 문단은 앵커가 그 값을 품는다 (exam_eng 바탕쪽 머리 표: 위 여백 1136HU, vpos 568).
            // y 를 여기서 직접 옮기면 layout 쪽이 "단 맨 위가 아니다"로 보고 위 여백을 한 번 더
            // 더하므로, 대신 column-top 규칙(`spacing_before.min(저장 vpos)`, #853)을 이 문단에만
            // 허용한다(`suppress_column_top_vpos_fallback=false`).
            // [#8686] 중첩 표가 있는 칸도 같다. 그 칸의 정렬 높이(`calc_nested_controls_bottom_height`)
            // 는 저장 vpos 좌표(첫 줄 앞 여백 포함)로 재므로, 배치에서 이 여백을 빼면 흐름과 저장
            // 좌표가 그만큼 어긋나 표 문단 뒤의 저장 vpos 하한이 뒤 문단을 다시 내린다.
            let first_para_lead_px = if cp_idx == 0
                && !use_top_vpos_anchor
                && !trust_stored_cell_flow
                && !snap_anchored_with_spacing_before
                && (para_y - text_y_start).abs() < 1e-9
            {
                let sb = styles
                    .para_styles
                    .get(para.para_shape_id as usize)
                    .map(|s| s.spacing_before)
                    .unwrap_or(0.0);
                crate::renderer::cell_first_para_stored_lead(para, sb, self.dpi)
            } else {
                0.0
            };
            let allow_first_para_lead = first_para_lead_px > 0.0;
            let para_y_before_compose = para_y;
            // [hwpx-cowork] 저장 첫 줄이 이 문단 첫머리 자리차지 개체에 밀려 내려간 거리(px).
            // 문단 기준 개체의 세로 원점은 그 첫 줄이 아니라 문단 위다(앞 문단 끝, 칸 첫 문단이면
            // 칸 글 위) — `stored_head_float_pushdown_hu`.
            let stored_head_float_pushdown_px =
                crate::renderer::layout::stored_head_float_pushdown_hu(
                    cp_idx.checked_sub(1).and_then(|i| cell.paragraphs.get(i)),
                    para,
                )
                .map(|hu| hwpunit_to_px(hu, self.dpi))
                .unwrap_or(0.0);
            let paragraph_picture_band =
                crate::renderer::float_placement::paragraph_picture_band(para, self.dpi)
                    .filter(|_| stored_empty_picture_frame.is_none());
            let paragraph_children_start = cell_node.children.len();

            // 저장 줄과 현재 프레임 모두 원시 UTF-16 슬롯으로 개체 소속을 정한다.
            // 내용 성장으로 높이가 바뀌어도 같은 줄의 표를 세로로 합산하지 않는다.
            let stored_control_lines = composed.control_line_indices(para);
            // 줄별 TAC 컨트롤 너비 합산: 각 TAC가 속한 줄을 판별하여 줄별 최대 너비 계산
            let tac_line_widths: Vec<f64> = {
                // 줄별 너비 합산 벡터
                let stored_line_count = stored_control_lines
                    .as_ref()
                    .and_then(|lines| lines.iter().max())
                    .map_or(0, |line| line + 1);
                let mut line_widths =
                    vec![0.0f64; composed.lines.len().max(stored_line_count).max(1)];
                for (ctrl_idx, ctrl) in source_controls.iter().enumerate() {
                    let (is_tac, w) = match ctrl {
                        Control::Picture(pic) if pic.common.treat_as_char => {
                            (true, hwpunit_to_px(pic.common.width as i32, self.dpi))
                        }
                        Control::Shape(shape) if shape.common().treat_as_char => {
                            (true, hwpunit_to_px(shape.common().width as i32, self.dpi))
                        }
                        Control::Equation(eq) => (
                            true,
                            hwpunit_to_px(
                                crate::renderer::equation::inline_box::horizontal_metrics(eq)
                                    .occupied_width_hwp(),
                                self.dpi,
                            ),
                        ),
                        Control::Table(t) if t.common.treat_as_char => {
                            // [Issue #3396] 한글은 TAC 표의 문자 폭에 outMargin
                            // 좌/우를 포함한다 (정렬·전진 폭 공히).
                            (
                                true,
                                hwpunit_to_px(
                                    t.common.width as i32
                                        + t.outer_margin_left as i32
                                        + t.outer_margin_right as i32,
                                    self.dpi,
                                ),
                            )
                        }
                        _ => (false, 0.0),
                    };
                    if !is_tac {
                        continue;
                    }
                    if let Some(line) = stored_control_lines.as_ref().map(|lines| lines[ctrl_idx]) {
                        line_widths[line] += w;
                    // 줄이 1개이면 무조건 0번 줄
                    } else if composed.lines.len() <= 1 {
                        line_widths[0] += w;
                    } else {
                        // 아직 줄 분배 전이므로 순서대로 채워넣기:
                        // 현재 줄 너비 + 이 컨트롤 너비 > 셀 너비이면 다음 줄로
                        let mut placed = false;
                        for lw in line_widths.iter_mut() {
                            if *lw == 0.0 || *lw + w <= inner_width + 0.5 {
                                *lw += w;
                                placed = true;
                                break;
                            }
                        }
                        if !placed {
                            if let Some(last) = line_widths.last_mut() {
                                *last += w;
                            }
                        }
                    }
                }
                line_widths
            };
            let total_inline_width: f64 = tac_line_widths.iter().cloned().fold(0.0f64, f64::max);
            let stored_square_picture_wrap_anchor =
                stored_square_picture_wrap_anchor_for_para(cell, cp_idx);
            // [hwpx-cowork] 자리차지 표 띠 아래로 내려 그린 문단 글의 끝 — 표 뒤 흐름이 이 아래로 간다.
            let mut host_text_flow_end: Option<f64> = None;
            // [hwpx-cowork] 2026-11-26 R7B: 저장 줄 없는 글 앵커 문단의 첫 줄이 이 문단 위아래 그림·도형 띠와 겹치면 글을
            // 띠 아래에서 시작한다 — 칸 안 글도 본문과 같은 줄 밀기를 따른다.
            // 측정(`measure_non_inline_controls_height` — 띠 + 글줄)은 이미 이 자리를 셌고, 종전 그리기만 글을 띠 위에
            // 겹쳐 그렸다(r7bcell cell-tb-pic-text 글 0 → 한/글 6000). 저장 줄이 있으면 그 vpos 가 띠를 품는다.
            // 빈 앵커(글 없음)는 줄을 그대로 둔다(cell-tb-pic-empty 줄 0 — 뒤 문단은 max(줄 끝, 띠 끝)).
            let reflow_push = if !stored_anchor_applied
                && start_line == 0
                && end_line > start_line
                && fragment_cut_units.is_none()
                && !has_block_table_ctrl
                && crate::renderer::para_has_no_stored_line_segs(para)
                // [hwpx-cowork] 2026-11-26 R7fix: 공백만 있는 줄도 글줄이다 — 측정(`empty_object_host_band_with_storage`)과
                // 같은 술어(회귀 W 칸·그림·공백 앵커: 한/글은 공백 줄을 띠 아래로 민다).
                && composed
                    .lines
                    .iter()
                    .any(|line| line.runs.iter().any(|run| !run.text.is_empty()))
            {
                // [hwpx-cowork] 2026-11-26 R8C: 첫 줄만이 아니라 줄을 앞 간격부터 차례로 놓아 띠 [가장 위 개체 윗끝, 쌓은 띠
                // 아래끝)에 걸리는 첫 줄 k 를 찾는다 — 측정 `ObjectHostBand`(height_measurer)와 같은 셈. k = 0 이면 글 전체를
                // 띠 아래(앞 간격은 띠에 흡수), k > 0 이면 k 번째 줄부터 띠 아래(r7bcell cell-tb-pic-voff: 0·7000·8980).
                self.cell_topbottom_stacked_band(
                    para,
                    cell.width,
                    i64::from(crate::renderer::px_to_hwpunit(inner_width, self.dpi)),
                )
                .and_then(|(band, top)| {
                    let lead = styles
                        .para_styles
                        .get(para.para_shape_id as usize)
                        .and_then(|style| {
                            crate::renderer::cell_paragraph_spacing::plain_text_before(
                                para,
                                cp_idx,
                                style.spacing_before,
                                self.dpi,
                            )
                        })
                        .map_or(0.0, |before| before.flow_before);
                    let mut y = lead;
                    for (k, line) in composed.lines.iter().enumerate().take(end_line) {
                        let h = hwpunit_to_px(line.line_height.max(0), self.dpi);
                        if y < band && y + h > top {
                            return Some((k, band));
                        }
                        y += h + hwpunit_to_px(line.line_spacing, self.dpi);
                    }
                    None
                })
            } else {
                None
            };
            let reflow_picture_band = reflow_push.map(|(_, band)| band);
            // 같은 문단 위아래 그림끼리의 쌓기 — 그림 상자 [왼, 오른, 아래끝] px.
            let mut reflow_topbottom_stack: Vec<(f64, f64, f64)> = Vec::new();

            if !has_block_table_ctrl {
                let is_last_para = cp_idx + 1 == composed_paras.len();
                let numbered_comp = if start_line == 0 && end_line > start_line {
                    self.apply_paragraph_numbering(
                        Some(composed),
                        para,
                        styles,
                        outline_numbering_id,
                    )
                } else {
                    None
                };
                let composed_for_layout = numbered_comp.as_ref().unwrap_or(composed);
                // [#5601] 스냅 선차감 문단은 composed 가 column-top 트림과 무관하게
                // spacing_before 를 전량 재가산해야 vpos 와 맞는다(읽는 즉시 clear).
                if snap_anchored_with_spacing_before {
                    self.reapply_snap_anchored_spacing_before.set(true);
                }
                let previous_keep_spacing = self.keep_continuation_column_top_spacing_before.get();
                let keep_spacing = (cp_idx == 0
                    && start_line == 0
                    && crate::renderer::para_has_no_stored_line_segs(para))
                    || fragment_cut_units.is_some_and(|(start, _)| {
                        self.cell_cut_owns_reflow_paragraph_start(
                            cell, table, styles, start, cp_idx,
                        )
                    });
                self.keep_continuation_column_top_spacing_before
                    .set(keep_spacing);
                let picture_closing_line = self.stored_partitioned_picture_closing_line(
                    cell,
                    table,
                    styles,
                    fragment_cut_units,
                );
                // [hwpx-cowork] 2026-11-26 R8C: 띠에 걸린 줄 k 부터 띠 아래(`reflow_push`). k = 0 이면 앞 간격 없이 문단 위 + 띠에서,
                // k > 0 이면 앞 줄 [0, k) 를 제자리에 그린 뒤 [k, 끝) 을 문단 위 + 띠에서(측정 `ObjectHostBand` 와 같은 자리).
                let push_plan = picture_closing_line.is_none().then_some(reflow_push).flatten();
                let push_spacing = push_plan.map(|_| super::ParagraphVerticalSpacing {
                    before: 0.0,
                    after: if !is_last_para && end_line >= composed_for_layout.lines.len() {
                        styles
                            .para_styles
                            .get(para.para_shape_id as usize)
                            .map_or(0.0, |style| style.spacing_after.max(0.0))
                    } else {
                        0.0
                    },
                });
                let mut push_start_line = start_line;
                if let Some((k, _)) = push_plan.filter(|(k, _)| *k > start_line) {
                    self.layout_composed_paragraph_in_frame(
                        tree,
                        cell_node,
                        composed_for_layout,
                        styles,
                        &inner_area,
                        para_y,
                        start_line,
                        k,
                        section_index,
                        cp_idx,
                        cell_context.clone(),
                        !use_top_vpos_anchor && !allow_first_para_lead,
                        is_last_para,
                        0.0,
                        None,
                        Some(para),
                        Some(bin_data_content),
                        stored_square_picture_wrap_anchor.as_ref(),
                        false,
                        false,
                        None,
                        stored_inline_frame.map(|_| stored_frame_origin_y),
                    );
                    push_start_line = k;
                }
                para_y = self.layout_composed_paragraph_in_frame(
                    tree,
                    cell_node,
                    composed_for_layout,
                    styles,
                    &inner_area,
                    picture_closing_line.map_or(para_y + reflow_picture_band.unwrap_or(0.0), |(origin, _)| inner_area.y + origin),
                    push_start_line,
                    end_line,
                    section_index,
                    cp_idx,
                    cell_context.clone(),
                    !use_top_vpos_anchor && !allow_first_para_lead,
                    is_last_para,
                    0.0,
                    None,
                    Some(para),
                    Some(bin_data_content),
                    stored_square_picture_wrap_anchor.as_ref(),
                    false,
                    false,
                    picture_closing_line
                        .map(|_| super::ParagraphVerticalSpacing {
                            before: 0.0,
                            after: 0.0,
                        })
                        .or(push_spacing),
                    picture_closing_line
                        .map(|(origin, _)| {
                            inner_area.y + origin
                                - hwpunit_to_px(para.line_segs[0].vertical_pos, self.dpi)
                        })
                        .or_else(|| stored_inline_frame.map(|_| stored_frame_origin_y)),
                );
                self.keep_continuation_column_top_spacing_before
                    .set(previous_keep_spacing);
                if self.profile.get().hwp5_stored_pagination_layout()
                    && !table.common.treat_as_char
                    && matches!(table.layout_page_break(), TablePageBreak::RowBreak)
                    && start_line == 0
                    && end_line > start_line
                {
                    if let Some(step) =
                        stored_square_picture_empty_anchor_advance(cell, cp_idx, styles, self.dpi)
                    {
                        para_y += hwpunit_to_px(step, self.dpi);
                    }
                }

                // [#6923] 겹침 걸음 사다리의 빈 줄은 측정이 접지 않고 저장 전진량을
                // 점유로 쓴다(`cell_units`). 배치도 **같은 결과**를 소비해야 뒤따르는
                // 중첩 표·문단이 측정과 같은 자리에 놓인다 — 그러지 않으면 조각 상자는
                // 늘고 내용은 제자리라 아래 테두리가 마지막 줄을 가로지른다.
                let stored_empty_advance = (self.profile.get().hwp5_stored_pagination_layout()
                    || self.profile.get().hwpx_stored_layout())
                .then(|| {
                    crate::renderer::float_placement::stored_empty_successor_advance(
                        &cell.paragraphs,
                        cp_idx,
                        styles,
                        self.dpi,
                    )
                })
                .flatten();
                if let Some(advance) = stored_empty_advance {
                    para_y = para_y_before_compose + advance;
                } else if self.profile.get().hwp5_stored_pagination_layout()
                    && crate::renderer::cell_uses_overlapping_line_boxes(&cell.paragraphs)
                {
                    if let Some(step) =
                        crate::renderer::stored_overlap_spacer_advance_hu(&cell.paragraphs, cp_idx)
                    {
                        para_y = para_y_before_compose + hwpunit_to_px(step, self.dpi);
                    }
                }

                let has_visible_text = composed
                    .lines
                    .iter()
                    .any(|line| line.runs.iter().any(|run| !run.text.trim().is_empty()));
                if has_visible_text {
                    has_preceding_text = true;
                }
            } else {
                // has_table_ctrl: 표가 포함된 문단
                // LINE_SEG vpos가 문단 위치를 정확히 지정하므로,
                // 추가 spacing 없이 para_y를 그대로 사용.
                // (leading spacing은 LINE_SEG vpos에 이미 반영되어 있음)
                //
                // [#6697] 다만 그 문단이 **자기 글자**를 갖고 있으면 그 줄은 그려야 한다.
                // 블록 표(treat_as_char=false)는 아래 `layout_table` 이 따로 배치하므로
                // 흐름(para_y)은 그대로 두되, 호스트 문단의 글자까지 버리면 캡션 한 줄이
                // 어느 쪽에도 남지 않는다(80550 `<향후 10년간 … 해체 수익 계산>` 21자).
                // Task #573 이 인라인 TAC 표에서 같은 결함을 고쳤고, 블록 표 쪽은 당시
                // "텍스트 흐름 외부"라는 이유로 남아 있었다. 글자가 없는 호스트 문단은
                // 종전대로 아무것도 하지 않는다(대다수가 이 경우라 결함이 늦게 드러났다).
                let host_has_visible_text = composed
                    .lines
                    .iter()
                    .any(|line| line.runs.iter().any(|run| !run.text.trim().is_empty()));
                let host_has_border = styles
                    .para_styles
                    .get(composed.para_style_id as usize)
                    .and_then(|style| style.border_fill_id.checked_sub(1))
                    .and_then(|index| styles.border_styles.get(index as usize))
                    .is_some_and(|border| {
                        border.fill_color.is_some()
                            || border.borders.iter().any(super::para_border_is_visible)
                    });
                if host_has_visible_text || host_has_border {
                    let is_last_para = cp_idx + 1 == composed_paras.len();
                    let numbered_comp = if start_line == 0 && end_line > start_line {
                        self.apply_paragraph_numbering(
                            Some(composed),
                            para,
                            styles,
                            outline_numbering_id,
                        )
                    } else {
                        None
                    };
                    let composed_for_layout = numbered_comp.as_ref().unwrap_or(composed);
                    // [hwpx-cowork] 문단 기준 자리차지 표가 이 문단 첫 줄과 겹치면 한/글은 문단 글을
                    // (표 앞에 쓴 글까지) 표 띠 아래에서 시작한다(칸 안 시험지 실측, upstream #8322).
                    // 저장 앵커로 이미 글 줄 자리를 받은 문단은 그 값이 띠를 품고 있어 더 밀지 않는다.
                    let host_band_bottom = if stored_anchor_applied || start_line > 0 {
                        None
                    } else {
                        self.cell_host_topbottom_band_bottom(para, composed, styles)
                    };
                    let stored_text_origin = (row_filter.is_none()
                        && !single_row_fragment
                        && !single_row_continuation
                        && effective_valign == cell.vertical_align)
                        .then(|| {
                            self.stored_overlay_text_cell_origin(
                                table,
                                cell,
                                composed_paras,
                                cp_idx,
                                cell_h,
                                inner_height,
                                content_cell_y + pad_top,
                            )
                        })
                        .flatten();
                    // 반환값(다음 문단 y)은 버린다 — 흐름 전진은 저장 vpos 계약 그대로.
                    // 이 문단의 블록 표는 아래 `layout_table` 이 저장 좌표로 배치한다.
                    let host_text_end = self.layout_composed_paragraph_in_frame(
                        tree,
                        cell_node,
                        composed_for_layout,
                        styles,
                        &inner_area,
                        para_y + host_band_bottom.unwrap_or(0.0),
                        start_line,
                        end_line,
                        section_index,
                        cp_idx,
                        cell_context.clone(),
                        !use_top_vpos_anchor,
                        is_last_para,
                        0.0,
                        None,
                        Some(para),
                        Some(bin_data_content),
                        stored_square_picture_wrap_anchor.as_ref(),
                        false,
                        false,
                        None,
                        stored_text_origin,
                    );
                    // 띠 아래로 내린 글, 그리고 저장 줄이 없어 흐름을 직접 쌓는 문단의 글은 표 뒤
                    // 흐름이 그 글 아래에서 이어져야 한다(저장 줄이 있으면 뒤 문단이 제 vpos 로 앵커된다).
                    if host_band_bottom.is_some()
                        || crate::renderer::para_has_no_stored_line_segs(para)
                    {
                        host_text_flow_end = Some(host_text_end);
                    }
                    has_preceding_text |= host_has_visible_text;
                }
            }

            let para_alignment = styles
                .para_styles
                .get(para.para_shape_id as usize)
                .map(|s| s.alignment)
                .unwrap_or(Alignment::Left);
            // [Task #548] paragraph margin_left + first-line indent 를 inline shape
            // 위치에 반영. paragraph_layout 텍스트 경로와 동일한 effective_margin_left
            // 산식을 적용해 텍스트와 shape 위치 일관성 보장.
            let para_margin_left_px = styles
                .para_styles
                .get(para.para_shape_id as usize)
                .map(|s| s.margin_left)
                .unwrap_or(0.0);
            let para_margin_right_px = styles
                .para_styles
                .get(para.para_shape_id as usize)
                .map(|s| s.margin_right)
                .unwrap_or(0.0);
            let para_indent_px = styles
                .para_styles
                .get(para.para_shape_id as usize)
                .map(|s| s.indent)
                .unwrap_or(0.0);
            // [hwpx-cowork] 이 문단의 떠 있는 중첩 개체가 쓸 가로 기준(칸 글 영역·칸 상자·문단 여백).
            self.nested_float_frame
                .set(Some(crate::renderer::float_placement::NestedFloatFrame {
                    text_x: inner_area.x,
                    text_w: inner_area.width,
                    box_x: cell_box_x,
                    box_w: cell_box_w,
                    para_margin_left: para_margin_left_px,
                    para_margin_right: styles
                        .para_styles
                        .get(para.para_shape_id as usize)
                        .map(|s| s.margin_right)
                        .unwrap_or(0.0),
                }));

            let mut prev_tac_text_pos: usize = 0;
            // LINE_SEG 기반 줄별 TAC 이미지 배치를 위한 상태
            // 빈 문단(runs 없음)에서 TAC 컨트롤을 LINE_SEG에 순서대로 매핑
            let all_runs_empty = composed.lines.iter().all(|l| l.runs.is_empty());
            let mut tac_seq_index: usize = 0; // TAC 컨트롤 순번 (빈 문단용)
            let mut current_tac_line: usize = 0;
            let mut inline_x = {
                let line_w = tac_line_widths
                    .first()
                    .copied()
                    .unwrap_or(total_inline_width);
                let line_margin =
                    effective_margin_left_line(para_margin_left_px, para_indent_px, 0);
                // [#6353] 머리말·바탕쪽 셀 오른쪽 TAC 만 저장 sw 에 붙인다.
                // exam_kor 바탕쪽 머리 표 홀수형 박스: 셀 내폭 22206HU vs sw 22054HU.
                let right_box_w = header_cell_tac_right_box_w(
                    para,
                    0,
                    inner_area.width,
                    self.dpi,
                    header_or_master_cell,
                );
                match para_alignment {
                    Alignment::Center | Alignment::Distribute => {
                        inner_area.x + (inner_area.width - line_w).max(0.0) / 2.0
                    }
                    Alignment::Right => inner_area.x + (right_box_w - line_w).max(0.0),
                    _ => inner_area.x + line_margin,
                }
            };
            // [#6630] 글자처럼 그림은 문단 배치의 y 가 아니라 여기서 따로 놓이므로 첫 문단
            // 위 여백(저장 vpos 상한)을 같이 준다.
            //
            let mut tac_img_y = para_y_before_compose + first_para_lead_px;
            // [#6114] 쪽 분할 칸에서만 폴백 TAC 그림 페인트 하단으로 흐름을 민다.
            // 일반 칸까지 밀면 칸 상자 밖 글이 아래 본문과 겹친다.
            let split_cell_tac_flow = fragment_cut_units.is_some();
            let mut tac_flow_bottom: Option<f64> = None;
            // [#7872] 붕괴 사다리 칸의 TAC 표 host 저장 줄이 자란 표를 담지 못하면 그 줄은
            // 재조판 줄이다 — 뒤 줄간격을 저장 줄 없는 host 와 같은 값으로 전진한다.
            let mut stored_tac_host_outgrown = false;
            // [#5712] 같은 문단에서 앞서 배치된 비-TAC TopAndBottom 중첩 표가
            // para_y 를 전진시켰는지 — co-anchored TAC 표의 적층 판별에 쓴다.
            let mut prior_float_table_stacked = false;
            let mut rendered_top_and_bottom_non_inline = false;
            // 높이 측정과 동일한 저장 줄 그룹으로 레인을 소유한다.
            // 다른 줄의 표가 앞 줄의 나란한 배치에 섞이지 않는다.
            let nested_groups = crate::renderer::float_placement::nested_table_groups(
                para,
                self.profile.get().hwpx_stored_layout(),
            );
            let mut cell_float_lanes = vec![None; nested_groups.len()];
            // 같은 문단의 '겹침 허용 안 함' 어울림 그림 쌓기. 칸 정렬·높이 측정과 같은 결과.
            let no_overlap_square_stack =
                crate::renderer::float_placement::cell_paragraph_no_overlap_square_stack(
                    &cell.paragraphs,
                    cp_idx,
                    self.dpi,
                );
            let mut no_overlap_placer =
                crate::renderer::float_placement::NoOverlapSquarePlacer::default();

            for (ctrl_idx, ctrl) in source_controls.iter().enumerate() {
                // [hwpx-cowork] X2 flow0: 기록이 있는 개체는 본문 위치에서만 그린다.
                if let Some((context, origin)) = cell_context.as_ref().and_then(|context| {
                    self.fixed_cell_body_origin(Some(context), ctrl_idx)
                        .map(|origin| (context, origin))
                }) {
                    self.layout_fixed_cell_child(
                        tree, table_node, ctrl, origin, section_index, styles,
                        outline_numbering_id, bin_data_content, context, ctrl_idx,
                    );
                    continue;
                }
                match ctrl {
                    Control::Picture(pic) => {
                        if pic.common.treat_as_char
                            && super::table_partial::stored_control_owned_by_line_window(
                                para, ctrl_idx, start_line, end_line,
                            )
                            .is_some_and(|owned| !owned)
                        {
                            continue;
                        }
                        let visible_non_inline_control =
                            fragment_cut_units.map_or(true, |(su, eu)| {
                                self.cell_cut_starts_non_inline_control(
                                    cell, table, styles, su, eu, cp_idx, ctrl_idx,
                                )
                            });
                        let fragment_owned_square_flow =
                            self.profile.get().hwp5_stored_pagination_layout()
                                && fragment_cut_units.is_some()
                                && visible_non_inline_control
                                && pic.common.flow_with_text
                                && matches!(pic.common.text_wrap, TextWrap::Square);
                        let stored_side_by_side_square_flow =
                            stored_square_picture_has_adjacent_text(cell, cp_idx, ctrl_idx);
                        if !pic.common.treat_as_char
                            && fragment_cut_units.is_some()
                            && !visible_non_inline_control
                        {
                            continue;
                        }
                        if pic.common.treat_as_char {
                            let pic_w = hwpunit_to_px(pic.common.width as i32, self.dpi);
                            // [Task #928] paragraph_layout 이 inline picture 를 emit 한
                            // 경우 set_inline_shape_position 을 호출하므로 (paragraph_layout.rs
                            // 라인 2019-2022), 본 가드는 inline_shape_position 등록 여부로
                            // 판정한다. 기존 tac_controls + line_chars 기반 가드는 boundary
                            // 케이스 (abs_pos == line_chars) 를 빠뜨려 exam_kor 5p ㉢
                            // 그림 중복 emit 회귀가 있었다.
                            let will_render_inline = tree
                                .get_inline_shape_position(
                                    section_index,
                                    cp_idx,
                                    ctrl_idx,
                                    cell_context.as_ref(),
                                )
                                .is_some();
                            if !will_render_inline {
                                // PARA_LINE_SEG는 글줄의 위치를 정의한다(사양 표 62).
                                // 조판이 문단 앞 간격까지 반영한 원점을 분할 셀과 공유한다.
                                // 조판 전 para_y로 되돌리면 글줄과 그림의 원점이 갈라진다.
                                let picture_paragraph_origin =
                                    super::table_inline_picture_origin::rendered_picture_paragraph_origin(
                                        cell_node,
                                        para,
                                        section_index,
                                        cp_idx,
                                    )
                                    .unwrap_or(para_y_before_compose + first_para_lead_px);
                                if current_tac_line == 0 {
                                    tac_img_y = picture_paragraph_origin;
                                }
                                // LINE_SEG 기반 줄 판별
                                let mut target_line = if all_runs_empty && para.line_segs.len() > 1
                                {
                                    // 빈 문단이라도 앞선 글앞/글뒤 도형은 TAC 순번에 포함되지
                                    // 않는다. 그림은 빈-control stream의 실제 위치가 가리키는
                                    // 저장 LINE_SEG를 우선 사용한다. 없거나 깨진 stream만 기존
                                    // TAC 순번 폴백을 쓴다 (#7333 p40~47).
                                    let fallback = tac_seq_index.min(para.line_segs.len() - 1);
                                    tac_seq_index += 1;
                                    super::control_line_seg_index(para, ctrl_idx)
                                        .unwrap_or(fallback)
                                } else {
                                    // 텍스트 있는 문단: char position으로 줄 판별
                                    composed
                                        .tac_controls
                                        .iter()
                                        .find(|&&(_, _, ci)| ci == ctrl_idx)
                                        .map(|&(abs_pos, _, _)| {
                                            composed
                                                .lines
                                                .iter()
                                                .enumerate()
                                                .rev()
                                                .find(|(_, line)| abs_pos >= line.char_start)
                                                .map(|(li, _)| li)
                                                .unwrap_or(0)
                                        })
                                        .unwrap_or(0)
                                };

                                if stored_inline_frame.is_some() {
                                    if let Some(owner) = stored_control_lines
                                        .as_ref()
                                        .and_then(|lines| lines.get(ctrl_idx))
                                    {
                                        target_line = *owner;
                                    }
                                }

                                // [#6122] 한 문단의 TAC 그림 여러 장이 같은 composed 줄로
                                // 판정됐는데 폭 합이 칸 내폭을 넘으면 한글은 다음 줄로
                                // 내린다. 저장 lineseg 가 그 증거다 — 2181727 6쪽 [그림 7]
                                // 은 줄 2개(lh 15693·10010)가 각 그림 높이와 정확히 같다.
                                // composed 는 칸 내폭 재래핑에서 TAC 개체 폭을 계상하지
                                // 않아 두 장을 한 줄로 보고, 둘째가 칸·용지 밖으로 나갔다
                                // (#4370·#6101 과 같은 "인라인 개체 폭 초과 미개행" 계열).
                                let width_overflows_line = inline_x > inner_area.x + 0.5
                                    && inline_x + pic_w
                                        > inner_area.x
                                            + inner_area.width
                                            + INLINE_WRAP_WIDTH_EPSILON_PX;
                                let stored_line_available =
                                    current_tac_line + 1 < para.line_segs.len();
                                let wrapped_by_width = stored_inline_frame.is_none()
                                    && target_line <= current_tac_line
                                    && width_overflows_line
                                    && stored_line_available;
                                if wrapped_by_width {
                                    target_line = current_tac_line + 1;
                                }

                                if target_line > current_tac_line {
                                    // 줄이 바뀜: inline_x 리셋, y를 LINE_SEG vpos 기준으로 이동
                                    current_tac_line = target_line;
                                    // 폭 초과로 내린 줄은 composed 에 대응 줄이 없다 —
                                    // 정렬 계산의 줄 너비는 이 그림 자신의 폭으로 본다.
                                    let line_w = tac_line_widths
                                        .get(target_line)
                                        .copied()
                                        .filter(|_| !wrapped_by_width)
                                        .unwrap_or(if wrapped_by_width {
                                            pic_w.min(inner_area.width)
                                        } else {
                                            0.0
                                        });
                                    // [Task #548] target_line 의 effective_margin_left 적용
                                    let line_margin = effective_margin_left_line(
                                        para_margin_left_px,
                                        para_indent_px,
                                        target_line,
                                    );
                                    inline_x = match para_alignment {
                                        Alignment::Center | Alignment::Distribute => {
                                            inner_area.x
                                                + (inner_area.width - line_w).max(0.0) / 2.0
                                        }
                                        Alignment::Right => {
                                            inner_area.x + (inner_area.width - line_w).max(0.0)
                                        }
                                        _ => inner_area.x + line_margin,
                                    };
                                    if let Some(seg) = para.line_segs.get(target_line) {
                                        // [Task #520 / #624 복원] LineSeg.vertical_pos 는 셀 origin 기준 절대값.
                                        // para_y_before_compose 에 이미 ls[0].vpos 가 누적되어 있어
                                        // 상대 오프셋(seg.vpos - ls[0].vpos)만 더해야 이중 합산을 피한다.
                                        let first_vpos = para
                                            .line_segs
                                            .first()
                                            .map(|f| f.vertical_pos)
                                            .unwrap_or(0);
                                        tac_img_y = picture_paragraph_origin
                                            + hwpunit_to_px(
                                                seg.vertical_pos - first_vpos,
                                                self.dpi,
                                            );
                                    }
                                }

                                // Complete cell frames and certified picture-guide rows
                                // both consume the emitted line box. Reconstructing its
                                // origin from vpos loses paragraph leading space and
                                // horizontal margins which composition already applied.
                                let picture_guide_owner = target_line
                                    .checked_sub(1)
                                    .filter(|&guide| {
                                        !self.profile.get().session_edited()
                                            && crate::renderer::stored_picture_guide_line_height_px(
                                                para, composed, guide, self.dpi,
                                            )
                                            .is_some()
                                    })
                                    .map(|_| target_line);
                                if stored_inline_frame.is_some() || picture_guide_owner.is_some() {
                                    let owner = stored_control_lines
                                        .as_ref()
                                        .and_then(|lines| lines.get(ctrl_idx))
                                        .copied()
                                        .or(picture_guide_owner);
                                    if let Some(owner) = owner {
                                        if let Some(row_box) =
                                            cell_node.children.iter().rev().find_map(|node| {
                                                match &node.node_type {
                                                    RenderNodeType::TextLine(line)
                                                        if line.para_index == Some(cp_idx)
                                                            && line.line_index
                                                                == Some(owner as u32) =>
                                                    {
                                                        Some(node.bbox)
                                                    }
                                                    _ => None,
                                                }
                                            })
                                        {
                                            let preceding_width: f64 = source_controls
                                                .iter()
                                                .enumerate()
                                                .take(ctrl_idx)
                                                .filter_map(|(ci, control)| match control {
                                                    Control::Picture(prior)
                                                        if prior.common.treat_as_char
                                                            && stored_control_lines
                                                                .as_ref()
                                                                .is_some_and(|lines| {
                                                                    lines[ci] == owner
                                                                }) =>
                                                    {
                                                        Some(
                                                            hwpunit_to_px(
                                                                signed_hwpunit(prior.common.width),
                                                                self.dpi,
                                                            ) + hwpunit_to_px(
                                                                i32::from(prior.common.margin.left)
                                                                    + i32::from(
                                                                        prior.common.margin.right,
                                                                    ),
                                                                self.dpi,
                                                            ),
                                                        )
                                                    }
                                                    _ => None,
                                                })
                                                .sum();
                                            // The emitted TextLine bbox is the available line
                                            // box, not the aligned ink/object origin. Use the
                                            // same owning-line occupied width as the ordinary
                                            // inline path, after composition has supplied its
                                            // margins and stored column start.
                                            let occupied_width = tac_line_widths
                                                .get(owner)
                                                .copied()
                                                .unwrap_or(total_inline_width);
                                            let free_width =
                                                (row_box.width - occupied_width).max(0.0);
                                            let alignment_offset = match para_alignment {
                                                Alignment::Center | Alignment::Distribute => {
                                                    free_width / 2.0
                                                }
                                                Alignment::Right => free_width,
                                                _ => 0.0,
                                            };
                                            inline_x =
                                                row_box.x + alignment_offset + preceding_width;
                                            tac_img_y = row_box.y;
                                        }
                                    }
                                }

                                let pic_h = hwpunit_to_px(pic.common.height as i32, self.dpi);
                                // [Task #477] 셀 폭 초과 시 비율 유지 클램프
                                let clamped_w = pic_w.min(inner_area.width);
                                let clamped_h = if pic_w > 0.0 {
                                    pic_h * (clamped_w / pic_w)
                                } else {
                                    pic_h
                                };
                                // A fallback TAC picture has its own baseline. Align it
                                // within the stored text box, not at the line's top edge.
                                //
                                // `layout_picture` preserves an inline cell picture's declared
                                // frame and lets TableCell clip the excess. The pre-placement
                                // width clamp above is only for line wrapping; using its scaled
                                // height here moves a full-line frame down by the leftover
                                // leading. Keep the stored-line test in the unscaled coordinate
                                // system (#7333 p31 print-dialog screenshot).
                                let full_stored_line_picture = pic.caption.is_none()
                                    && pic.common.margin.top == 0
                                    && pic.common.margin.bottom == 0
                                    && para.line_segs.get(target_line).is_some_and(|seg| {
                                        (hwpunit_to_px(seg.text_height, self.dpi) - pic_h).abs()
                                            <= 4.0
                                    });
                                let baseline_offset = if full_stored_line_picture {
                                    0.0
                                } else {
                                    para
                                    .line_segs
                                    .get(target_line)
                                    .filter(|seg| {
                                        seg.tag
                                            & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
                                            == 0
                                            && seg.text_height > 0
                                            && seg.baseline_distance > 0
                                            && seg.baseline_distance <= seg.text_height
                                            && pic.caption.is_none()
                                            && pic.common.margin.top == 0
                                            && pic.common.margin.bottom == 0
                                    })
                                    .map(|seg| {
                                        let text_h = hwpunit_to_px(seg.text_height, self.dpi);
                                        hwpunit_to_px(seg.baseline_distance, self.dpi)
                                            * (1.0 - clamped_h / text_h).max(0.0)
                                    })
                                    .unwrap_or(0.0)
                                };
                                let picture_y = tac_img_y + baseline_offset;
                                if std::env::var("RHWP_6313_DBG").is_ok() && tac_img_y > 700.0 {
                                    let segs: Vec<(i32, i32)> = para
                                        .line_segs
                                        .iter()
                                        .map(|s| (s.vertical_pos, s.line_height))
                                        .collect();
                                    eprintln!(
                                        "[6313] tac_img_y={tac_img_y:.1} pybc={para_y_before_compose:.1} target_line={target_line} cur={current_tac_line} pic_h={pic_h:.1} segs={segs:?}",
                                    );
                                }
                                let pic_area = LayoutRect {
                                    x: inline_x,
                                    y: picture_y,
                                    width: clamped_w,
                                    height: clamped_h,
                                };
                                // [Task #1151 v4] 셀 안 inline picture (tac=true):
                                // outer paragraph idx + inner picture ctrl idx +
                                // cell_ctx 전달 → ImageNode cell_index + cursor_rect
                                // hit-test 정합.
                                self.layout_picture(
                                    tree,
                                    cell_node,
                                    pic,
                                    &pic_area,
                                    bin_data_content,
                                    Alignment::Left,
                                    Some(section_index),
                                    cell_context.as_ref().map(|c| c.parent_para_index),
                                    Some(ctrl_idx),
                                    cell_context.as_ref(),
                                    styles,
                                );
                                if split_cell_tac_flow {
                                    tac_flow_bottom = Some(
                                        tac_flow_bottom
                                            .unwrap_or(f64::MIN)
                                            .max(picture_y + clamped_h),
                                    );
                                }
                                inline_x += clamped_w;
                                continue;
                            }
                            inline_x += pic_w;
                        } else {
                            // 비-인라인(자리차지/글뒤로/글앞으로) 이미지:
                            // 본문배치 속성(가로/세로 기준, 정렬, 오프셋) 적용
                            let pic_w = hwpunit_to_px(pic.common.width as i32, self.dpi);
                            let pic_h = hwpunit_to_px(pic.common.height as i32, self.dpi);
                            // vert_rel_to=Para 인 셀 내부 비인라인 이미지의 앵커 기준점.
                            // `para_y` 는 `layout_composed_paragraph` 가 advance 시킨 뒤의
                            // 값이라 한 줄 아래를 가리킨다 — 그대로 쓰면 그림이 줄 높이만큼
                            // 내려가 셀 경계에 잘린다.
                            //
                            // 이 자리는 wrap 종류를 하나씩 열거하며 고쳐 왔다 —
                            // [Task #577] TopAndBottom(exam_science 2번 보기 ⑤ 등 5개가
                            // line_height 약 15.32px 만큼 밀려 잘림), [Task #2207] 글뒤로·
                            // 글앞으로(오버레이는 텍스트 플로우를 밀지 않아 같은 원리).
                            // [#4059] 그 열거에 Square·Tight·Through 가 빠져 있었다 — 관세청
                            // 보도자료 1쪽 "한국판뉴딜" 로고가 줄 높이(17.3px)만큼 밀려 잘렸다.
                            //
                            // 다만 **두 무리는 기준점이 다르다.** wrap 무관하게 #577 공식
                            // (`content_cell_y + pad_top + seg.vpos`)으로 통일해 보았더니
                            // `pic-in-table-with-toggle` 이 한글 대비 +8.6px 에서 −43.8px 로
                            // 더 어긋났다. 그 셀은 valign=Center 라 문단이 셀 상단이 아니라
                            // 가운데에 놓이는데, 저 공식은 셀 콘텐츠 상단을 가리키기 때문이다.
                            // Square 계열은 **실제 문단 top**(`para_y_before_compose`)이 맞다.
                            //
                            // 한글 PDF 오라클 실측 (그림 top, px):
                            //   문서                        한글     종전      정정 후
                            //   관세청 한국판뉴딜           191.9   208.3    191.0
                            //   pic-in-table-with-toggle    249.5   258.1    244.8
                            //   hwpx_sample2 p19            970.2   978.4    965.1
                            // 잔여 약 5px 는 별개 축이다 — toggle 은 x 도 같은 크기로 어긋난다
                            // (한글 170.1 vs 166.4). 앵커 원점(셀 padding 해석) 쪽으로 보인다.
                            //
                            // 이 분기는 이미 `treat_as_char == false` 안이므로 wrap 조건 없이
                            // vert_rel_to 만 본다.
                            let non_inline_para = matches!(
                                pic.common.vert_rel_to,
                                crate::model::shape::VertRelTo::Para
                            );
                            // #2071 셀 valign 강제 + 앵커 분기 판정용. 그쪽은 한글 2024
                            // 오라클로 TopAndBottom 한정 검증된 **별개 계약**이라 위 앵커
                            // 정정과 함께 넓히지 않는다.
                            let top_and_bottom_para = non_inline_para
                                && matches!(
                                    pic.common.text_wrap,
                                    crate::model::shape::TextWrap::TopAndBottom
                                );
                            let overlay_para = non_inline_para
                                && matches!(
                                    pic.common.text_wrap,
                                    crate::model::shape::TextWrap::BehindText
                                        | crate::model::shape::TextWrap::InFrontOfText
                                );
                            // [Task #2226] 텍스트 없는 문단에서 seg.vpos > 0 이면 그
                            // 줄은 flow 그림에 밀려난 위치다 — 그림 오프셋의 원점은
                            // 문단 시작이므로 앵커에 vpos 를 더하면 그림이 셀 아래로
                            // 이탈한다 (주보 p2 로고 표 붓글씨 셀: line vpos 51.3px).
                            //
                            // [Issue #6192] **글 뒤로/글 앞으로(overlay) 그림은 이 분기의
                            // 대상이 아니다.** #2226 이 겨냥한 형상은 "그림이 글줄을 밀어
                            // 그 줄의 vpos 가 그림 자신의 변위인" 경우인데, overlay 그림은
                            // 흐름을 밀지 않으므로 빈 호스트 문단의 vpos 는 진짜 흐름
                            // 위치다. 셀 콘텐츠 상단으로 되돌리면 말풍선이 감싸야 할 문장
                            // 위로 올라가 앞 줄을 덮는다(156602560 참고2·참고4, 6개 전부
                            // −28.4~−30.8px, 참고4 는 최대 −79.1px).
                            //
                            // [#6892] **칸의 첫 문단일 때만** 그 전제가 성립한다. 앞에 다른
                            // 문단이 있으면 빈 호스트 줄의 `vpos` 는 그 문단들이 만든 **진짜
                            // 흐름 위치**이지 그림 자신의 변위가 아니다. 그런데도 앵커를 칸
                            // 콘텐츠 상단으로 되돌리면 그림이 앞 문단들 위로 올라가 글자를
                            // 덮는다(156726122 8쪽: 칸 여섯째 문단 `cp_idx=5` 의 Square 그림이
                            // 자기 줄 382.7 대신 192.3 에 그려져 −189.8px, 정본 382.1).
                            //
                            // ⚠ **TopAndBottom 은 좁히지 않는다.** 그 wrap 이 이 분기를
                            // 벗어나면 `#2071`(칸 valign 강제, 한글 2024 오라클로 검증된
                            // 별개 계약)의 저장-vpos 갈래로 넘어간다. 코퍼스 10,000건에서
                            // 술어가 뒤집히는 자리 39곳 중 **38곳이 TopAndBottom** 이라,
                            // 함께 넓히면 이 이슈와 무관한 개체를 대량으로 옮긴다.
                            let displaced_empty_line_para = !overlay_para
                                && (cp_idx == 0 || top_and_bottom_para)
                                && para.text.trim().is_empty()
                                && para
                                    .line_segs
                                    .first()
                                    .is_some_and(|seg| seg.vertical_pos > 0);
                            // [#6494] **한 문단이 float 그림을 둘 이상 달고 있으면 그것들은
                            // 나란히 놓이는 한 무리**다 — 칸 valign 이나 저장 vpos 가 아니라
                            // 문단 앵커(`para_y_before_compose`)에 함께 걸린다.
                            //
                            // 156489219 5쪽 `p[1]`(빈 문단, 그림 2장)이 그 형상이다. 한글 2022
                            // 오라클은 두 장을 **소수점까지 같은 y=516.04**(표 상단 기준 상대
                            // 118.68pt)에 나란히 놓는다. 우리 `para_y_before_compose` 는 상대
                            // 118.9pt 로 **0.22pt** 안에서 그 값이다.
                            //
                            // 종전에는 둘이 서로 다른 갈래를 타 찢어졌다 — 하나는
                            // `displaced_empty_line_para` 로 칸 상단에 붙은 뒤 음수 오프셋
                            // −185.8pt 를 먹어 칸 위로 246px 나가 보이지 않게 됐고, 다른 하나는
                            // #2071 칸 valign 강제로 칸 아래(용지 밖 51.4pt)로 갔다.
                            //
                            // 음수 오프셋을 버리는 이유: 그 값은 **변위된** 문단 위치를 기준으로
                            // 저장된 보정이라, 앵커를 변위 전으로 되돌린 뒤 다시 빼면 이중
                            // 보정이 된다.
                            let side_by_side_float_group = source_controls
                                .iter()
                                .filter(|c| {
                                    matches!(c, crate::model::control::Control::Picture(p)
                                        if !p.common.treat_as_char
                                            && matches!(p.common.vert_rel_to, VertRelTo::Para))
                                })
                                .count()
                                > 1;
                            let anchor_y = if side_by_side_float_group {
                                para_y_before_compose
                            } else if displaced_empty_line_para {
                                // Square 포함 모든 비인라인 그림 — 원점은 문단 시작.
                                content_cell_y + pad_top
                            } else if non_inline_para && !top_and_bottom_para {
                                // Square·Tight·Through — 흐름을 미는 wrap. 기준점은 셀
                                // 콘텐츠 상단이 아니라 **실제 문단 top** 이다(valign 반영).
                                //
                                // [Issue #6192] overlay(글 뒤로/글 앞으로)도 같다 — 기준점은
                                // 호스트 문단 top 이다. 한글 오라클 실측: 호스트 문단 top
                                // 285.30 + vOffset 6.37 = 291.67 ↔ 한글 291.36(0.31px).
                                // 저장 vpos 를 셀 상단에 더하는 갈래(280.39+6.37=286.76)는
                                // 4.6px 어긋난다 — 그 갈래는 문단 top 이 곧 셀 상단인
                                // 형상의 계약이다.
                                // [hwpx-cowork] 2026-11-27 R8C-12: 저장 앵커가 이 문단 첫머리 개체에 밀린 첫 줄이면 문단 위는 그 줄 −
                                // 밀린 거리다 — 앞 간격은 띠에 흡수돼 더하지 않는다(줄 상자가 개체와 겹치면 줄을 민다·#8427 개체 원점 = 앞 간격 전
                                // 문단 위). 한/글 2022 재저장 regression-20261104 W-186db721c7fd(칸 폭 그림 SQUARE, 앵커 위간격 830):
                                // 앵커 줄 39800 − 20000 = 19800 = 그림 위 — 종전 줄 − 앞 간격(38970)을 원점으로 써 칸 끝 끌어올림에 걸렸다.
                                if stored_anchor_applied && stored_head_float_pushdown_px > 0.0 {
                                    para_y_before_compose
                                        + if snap_anchored_with_spacing_before {
                                            styles
                                                .para_styles
                                                .get(para.para_shape_id as usize)
                                                .map_or(0.0, |style| style.spacing_before)
                                        } else {
                                            0.0
                                        }
                                        - stored_head_float_pushdown_px
                                } else {
                                    para_y_before_compose
                                }
                            } else if non_inline_para {
                                para.line_segs
                                    .first()
                                    .filter(|seg| seg.vertical_pos >= 0)
                                    .map(|seg| {
                                        content_cell_y
                                            + pad_top
                                            + hwpunit_to_px(seg.vertical_pos, self.dpi)
                                            // [hwpx-cowork] 첫 줄이 이 문단 첫머리 개체에 밀렸으면 문단 위로.
                                            - stored_head_float_pushdown_px
                                    })
                                    .unwrap_or(para_y_before_compose)
                            } else {
                                para_y
                            };
                            let anchor_y =
                                super::table_inline_picture_origin::rendered_overlay_picture_origin(
                                    cell_node, para, ctrl_idx, section_index, cp_idx, anchor_y,
                                ).unwrap_or(anchor_y);
                            let unrestricted_take_place_cell_float =
                                crate::renderer::float_placement::unrestricted_cell_float(
                                    &pic.common,
                                );
                            let reset_relocated_stored_picture_offset =
                                stored_layout_relocated_empty_rowbreak_picture_resets_offset(
                                    self.profile.get().hwp5_stored_pagination_layout()
                                        || self.profile.get().hwpx_stored_layout(),
                                    self.profile.get().hwp5_stored_pagination_layout(),
                                    outer_host_stored_vpos_hu,
                                    table,
                                    cell,
                                    para,
                                    pic,
                                );
                            let detached_from_inline_table_flow = inline_table_flow_y_shift > 0.0
                                && unrestricted_take_place_cell_float;
                            let picture_anchor_y = if detached_from_inline_table_flow {
                                anchor_y - inline_table_flow_y_shift - row_y[r].max(0.0)
                            } else if unrestricted_take_place_cell_float {
                                // 한컴의 셀 내부 자리차지 그림은 제한이 꺼지면
                                // offset 지점에 그림 하단이 걸리도록 위로 빠진다.
                                // compute_object_position 이 아래에서 vOffset 을
                                // 다시 더하므로 여기서는 미리 vOffset+높이를 뺀다.
                                anchor_y
                                    - pic_h
                                    - hwpunit_to_px(pic.common.vertical_offset as i32, self.dpi)
                            } else {
                                anchor_y
                            };
                            let cell_area = LayoutRect {
                                y: picture_anchor_y,
                                height: (inner_area.height - (picture_anchor_y - inner_area.y))
                                    .max(0.0),
                                ..inner_area
                            };
                            // The displaced-flow correction cannot apply to overlay
                            // pictures: they do not move their host paragraph. Their
                            // signed offset still selects the declared source origin.
                            let reset_group_flow_offset = side_by_side_float_group && !overlay_para;
                            let flow_offset =
                                crate::renderer::float_placement::cell_wrap_vertical_offset_hu(
                                    &pic.common,
                                );
                            let positioned_common = (flow_offset
                                != signed_hwpunit(pic.common.vertical_offset)
                                || (reset_group_flow_offset
                                    && signed_hwpunit(pic.common.vertical_offset) < 0))
                                .then(|| {
                                    let mut c = pic.common.clone();
                                    c.vertical_offset = if reset_group_flow_offset {
                                        0
                                    } else {
                                        flow_offset as u32
                                    };
                                    c
                                });
                            let picture_box = paragraph_picture_band
                                .as_ref()
                                .and_then(|band| band.boxes.get(ctrl_idx));
                            let paragraph_owned_picture = picture_box.is_some()
                                && start_line == 0
                                && end_line > start_line
                                && signed_hwpunit(pic.common.vertical_offset) >= 0
                                && crate::renderer::float_placement::picture_host_follows_cell_content(
                                    &cell.paragraphs, cp_idx,
                                );
                            let (pic_x, pic_y) = self.compute_object_position(
                                positioned_common.as_ref().unwrap_or(&pic.common),
                                picture_box.map_or(pic_w, |frame| frame.width),
                                picture_box.map_or(pic_h, |frame| frame.height),
                                &cell_area,
                                &inner_area,
                                &inner_area,
                                &inner_area,
                                picture_anchor_y,
                                para_alignment,
                            );
                            // [Issue #2071] 셀 앵커 floating 그림(restrict-ON,
                            // TopAndBottom+Para)은 한컴이 **셀 vertical_align 으로만**
                            // 배치하고 그림 자체 pos vert_align 은 무시한다. 위
                            // compute_object_position 은 그림 pos vert_align 을 따르므로
                            // pic≠Top 이거나 셀 valign≠Top 이면 어긋난다.
                            // 한글 2024 편집기 오라클(ta-pic pos/cell vertAlign 변형 실측):
                            //   셀=Center × pic=Top/Center/Bottom → 모두 362.5(셀 중앙)
                            //   셀=Top × pic=Center → 153.8(셀 상단)  [pic 무시 확인]
                            // 콘텐츠 box·그림 높이 기준으로 셀 valign 위치를 강제:
                            //   TOP    = content_top + vOffset
                            //   CENTER = content_top + (content_h − pic_h + 흐름 앞 공간)/2
                            //   BOTTOM = content_bottom − pic_h − vOffset
                            let pic_y = if fragment_owned_square_flow {
                                // 현재 조각이 소유한 원점에 측정과 같은 흐름 앞 공간을 더한다.
                                // 이전 쪽의 음수 offset은 공통 판정이 제거하지만 원본의
                                // 양수 offset까지 없애면 그림이 자기 앞 글줄을 덮는다.
                                picture_anchor_y + hwpunit_to_px(flow_offset, self.dpi)
                            } else if paragraph_owned_picture {
                                // 현재 문단의 물리 원점을 셀 상단으로 다시 바꾸지 않는다.
                                // [hwpx-cowork] 저장 앵커(첫 줄)로 받은 문단 y 가 이 문단 첫머리 자리차지
                                // 그림에 밀린 줄이면 문단 위로 되돌린다(fork 도형 갈래와 같은 규칙,
                                // `stored_head_float_pushdown_hu`). regression-20261103 B-d44f3acec132:
                                // 앞 문단 끝 19800, 공백 host 줄 39800 = 19800 + 그림 20000 → 그림 위 19800.
                                para_y_before_compose
                                    - if stored_anchor_applied {
                                        stored_head_float_pushdown_px
                                    } else {
                                        0.0
                                    }
                                    + hwpunit_to_px(pic.common.vertical_offset as i32, self.dpi)
                            } else if reset_relocated_stored_picture_offset {
                                // 이 형상은 cell의 Center 값이 현 물리 페이지의 정렬 계약이
                                // 아니라 stale 음수 offset과 짝을 이룬 이전 페이지 ladder다.
                                // page-local content top이 한컴 PDF의 그림 상단이다.
                                content_cell_y + pad_top
                            } else if let Some(frame) = trust_stored_cell_flow.then(|| {
                                crate::renderer::float_placement::stored_cell_flow_picture_frame(
                                    &cell.paragraphs, cp_idx, pic,
                                    !self.profile.get().session_edited()
                                        && (self.profile.get().hwp5_stored_pagination_layout()
                                            || self.profile.get().hwpx_stored_layout()),
                                )
                            }).flatten() {
                                // 정렬에 쓴 실제 저장 그림 상자와 같은 원점을 소비한다.
                                text_y_start + hwpunit_to_px(frame.top_hu, self.dpi)
                            } else if top_and_bottom_para
                                && pic.common.flow_with_text
                                && !unrestricted_take_place_cell_float
                                && !detached_from_inline_table_flow
                                // [#6494] 나란히 무리는 칸 valign 이 아니라 문단 앵커를 따른다.
                                && !side_by_side_float_group
                            {
                                let v_off = hwpunit_to_px(
                                    signed_hwpunit(pic.common.vertical_offset),
                                    self.dpi,
                                );
                                // [#3738 Stage 8] Bottom caption은 그림과 하나의
                                // 시각 블록이다. 이를 빼고 Center/Bottom을 계산하면
                                // 그림 본체만 셀 중앙에 놓이고, caption이 셀 밖으로
                                // 넘쳐 뒤 본문과 겹친다. Top caption은 그림 위쪽
                                // 좌표 계약이 달라 이 보정 대상이 아니다.
                                let bottom_caption_h =
                                    pic.caption.as_ref().map_or(0.0, |caption| {
                                        if matches!(
                                            caption.direction,
                                            crate::model::shape::CaptionDirection::Bottom
                                        ) {
                                            self.calculate_caption_height(&pic.caption, styles)
                                                + hwpunit_to_px(caption.spacing as i32, self.dpi)
                                        } else {
                                            0.0
                                        }
                                    });
                                let aligned_visual_h =
                                    picture_box.map_or(pic_h + bottom_caption_h, |frame| frame.height);
                                let content_top = content_cell_y + pad_top;
                                // [#5731] 셀-valign 강제(#2071)는 그림이 셀의 첫 콘텐츠일 때의
                                // 계약이다(그때 저장 vpos=0 이라 흐름 배치와 일치). 캡션·다른
                                // 그림이 앞서는 다문단 셀에서 한글은 앵커 문단의 저장 lineseg
                                // vpos 로 흐름 배치한다 — 156522760 3쪽: 저장 vpos 14062HU
                                // = 187.5px, 한글 PDF 678.7 ↔ 강제 valign 은 셀 상단 492.0 에
                                // 붙여 앞 그림과 145px 겹쳤다. 저장 좌표가 신뢰되는 프로파일
                                // 에서 vpos>0 일 때만 흐름 배치로 전환한다.
                                // [#6110] 저장 vpos 가 **이 그림 자신이 밀어낸 빈 줄**의
                                // 자리인 경우는 흐름 오프셋이 아니다. 자리차지 그림은
                                // 글줄을 자기 높이만큼 아래로 밀고, 한글은 그 밀린 줄의
                                // vpos 를 저장한다 — 39819 머리 표 로고 칸은 문단이 하나
                                // 뿐인 빈 문단인데 저장 vpos(7382HU)가 그림 높이(7382HU)와
                                // **정확히 같다**. 그 값을 흐름 오프셋으로 쓰면 그림이 제
                                // 높이만큼(+98.4px) 칸 밖으로 내려간다. #5731 이 겨냥한
                                // 형상은 앞선 캡션·그림이 실제로 자리를 차지한 다문단 셀
                                // 이므로, 앞 내용이 없는 이 형상은 제외한다.
                                let vpos_is_this_floats_own_displacement =
                                    para.text.trim().is_empty()
                                        && cell.paragraphs.iter().take(cp_idx).all(|prev| {
                                            prev.text.trim().is_empty() && prev.controls.is_empty()
                                        })
                                        && para.line_segs.first().is_some_and(|seg| {
                                            // [#6313] 자기 변위는 **높이 + 세로 오프셋**이다 —
                                            // 한글이 밀어 둔 줄의 vpos 는 그림 바닥을 가리키므로
                                            // 오프셋이 0 이 아니면 높이만으로는 안 맞는다.
                                            // 156624779 5쪽 실측: 왼쪽 칸 vpos 15250HU =
                                            // 높이 14530 + offset 720, 오른쪽 칸 17188 =
                                            // 16899 + 289 — 둘 다 **단위까지** 일치한다.
                                            // 종전 `|vpos − 높이| ≤ 1` 은 이 둘을 각각 9.6px·
                                            // 3.9px 차로 놓쳐, 그림이 제 높이만큼 더 내려가
                                            // 칸과 용지 밖으로 나갔다(아래끝 898.7pt).
                                            // #6175·#6280 이 세운 "개체 흐름 높이 = 높이 +
                                            // 오프셋" 과 같은 계약이다.
                                            let own_displacement = pic_h
                                            + hwpunit_to_px(
                                                crate::renderer::float_placement::signed_hwpunit(
                                                    pic.common.vertical_offset,
                                                ),
                                                self.dpi,
                                            );
                                            (hwpunit_to_px(seg.vertical_pos, self.dpi)
                                                - own_displacement)
                                                .abs()
                                                <= 1.0
                                        });
                                let trusts_stored_flow = self.profile.get().hwp5_stored_pagination_layout()
                                    || self.profile.get().hwpx_stored_layout();
                                // [hwpx-cowork] #8737: align the stored content block, including
                                // the picture that pushed its own line. COM shows the logo above
                                // that line even when the cell is centered.
                                let stored_pushed_picture_origin = trusts_stored_flow
                                    .then(|| crate::renderer::float_placement::stored_cell_picture_pushed_line_origin_hu(
                                        &cell.paragraphs, cp_idx, &pic.common,
                                    ))
                                    .flatten()
                                    .map(|origin| {
                                        hwpunit_to_px(origin, self.dpi)
                                            + crate::renderer::float_placement::stored_cell_block_align_shift(
                                                effective_valign, inner_height, &cell.paragraphs, self.dpi,
                                            )
                                    });
                                let stored_flow_vpos = (trusts_stored_flow && !vpos_is_this_floats_own_displacement)
                                    .then(|| para.line_segs.first())
                                    .flatten()
                                    .filter(|seg| seg.vertical_pos > 0)
                                    // [hwpx-cowork] 첫 줄이 이 문단 첫머리 개체에 밀린 자리면 그만큼은
                                    // 흐름 오프셋이 아니다 — 문단 위로 되돌린다(#6110 의 일반형).
                                    .map(|seg| {
                                        hwpunit_to_px(seg.vertical_pos, self.dpi)
                                            - stored_head_float_pushdown_px
                                    })
                                    .filter(|vpos_px| *vpos_px > 0.0);
                                // [#5833] 문단마다 float 그림이 하나씩 놓인 **다문단** 셀은
                                // 한글이 그림을 흐름으로 직렬 적층하고 셀 valign 은 블록
                                // 전체에 적용한다. 기저를 (센터링이 반영된) text_y_start 로
                                // 잡고 각 문단의 저장 vpos 사다리 + vert offset 을 얹는다
                                // (156684746 6쪽 표4 r1c0: 한글 p0 151.5 = 블록 센터 시작,
                                // p1 172.9 = 기저+vpos 1597HU. 종전엔 p0 이 그림-단위
                                // valign 강제(#2071)로 211.8 에 놓여 p1 그림 안에 파묻혀
                                // 소멸했다). 단일 float 셀은 #2071/#5731 계약 그대로다.
                                let stacked_float_pic_paras = cell
                                    .paragraphs
                                    .iter()
                                    .filter(|p| {
                                        p.controls.iter().any(|c| matches!(c, Control::Picture(pp)
                                            if !pp.common.treat_as_char
                                                && pp.common.flow_with_text
                                                && matches!(pp.common.text_wrap, TextWrap::TopAndBottom)
                                                && matches!(pp.common.vert_rel_to, VertRelTo::Para)))
                                    })
                                    .count();
                                if stacked_float_pic_paras >= 2 {
                                    // 블록 extent = 각 문단 저장 vpos + 그 문단 float 그림
                                    // 높이의 최댓값. text_y_start 의 센터링은 저장 extent
                                    // 신뢰(trust_stored_cell_flow)가 그림 높이를 담지 않는
                                    // 사다리(빈 줄 lh 만)로 접힐 수 있어 쓰지 않는다 —
                                    // 이 문서 실측: 저장 extent 34.7px vs 그림 블록 135.9px.
                                    let block_extent = cell
                                        .paragraphs
                                        .iter()
                                        .filter_map(|p| {
                                            let pic_h = p
                                                .controls
                                                .iter()
                                                .filter_map(|c| match c {
                                                    Control::Picture(pp)
                                                        if !pp.common.treat_as_char
                                                            && pp.common.flow_with_text
                                                            && matches!(
                                                                pp.common.text_wrap,
                                                                TextWrap::TopAndBottom
                                                            ) =>
                                                    {
                                                        Some(hwpunit_to_px(
                                                            pp.common.height as i32,
                                                            self.dpi,
                                                        ))
                                                    }
                                                    _ => None,
                                                })
                                                .fold(None::<f64>, |acc, h| {
                                                    Some(acc.map_or(h, |a| a.max(h)))
                                                })?;
                                            let vpos = p
                                                .line_segs
                                                .first()
                                                .filter(|seg| seg.vertical_pos >= 0)
                                                .map(|seg| {
                                                    hwpunit_to_px(seg.vertical_pos, self.dpi)
                                                })
                                                .unwrap_or(0.0);
                                            Some(vpos + pic_h)
                                        })
                                        .fold(0.0f64, f64::max);
                                    let base = content_top
                                        + match effective_valign {
                                            VerticalAlign::Top => 0.0,
                                            VerticalAlign::Center => {
                                                ((inner_height - block_extent) / 2.0).max(0.0)
                                            }
                                            VerticalAlign::Bottom => {
                                                (inner_height - block_extent).max(0.0)
                                            }
                                        };
                                    let vpos_px = para
                                        .line_segs
                                        .first()
                                        .filter(|seg| seg.vertical_pos >= 0)
                                        .map(|seg| hwpunit_to_px(seg.vertical_pos, self.dpi))
                                        .unwrap_or(0.0);
                                    base + vpos_px + v_off
                                } else if let Some(vpos_px) = stored_pushed_picture_origin.or(stored_flow_vpos) {
                                    content_top + vpos_px + v_off
                                } else {
                                    match effective_valign {
                                        // [hwpx-cowork] 앞에 내용 있는 문단이 있으면 칸 위끝이 아니라 앵커 문단의
                                        // 흐름 위치에 놓는다(#5731 의 저장 줄 갈래와 같은 규칙을 저장 줄을 믿지 않는
                                        // 재조판 경로에도). 음수 오프셋은 0(한/글 재저장본도 0). 한/글 회귀 시험 B cell TOP_AND_BOTTOM mid/straddle/next:
                                        // 채움 문단 n개 뒤 빈·글 앵커의 그림이 앵커 줄 자리(저장 vpos = 흐름 위치)에 온다.
                                        VerticalAlign::Top => {
                                            let follows_content =
                                                cell.paragraphs.iter().take(cp_idx).any(|prev| {
                                                    !prev.text.trim().is_empty()
                                                        || !prev.controls.is_empty()
                                                });
                                            if follows_content {
                                                para_y_before_compose.max(content_top) + v_off.max(0.0)
                                            } else {
                                                content_top + v_off
                                            }
                                        }
                                        VerticalAlign::Center => {
                                            // 셀 중앙은 측정한 개체 흐름 프레임의 중앙이다.
                                            // 앞 공간을 만들지 않은 음수 저장 오프셋을 다시
                                            // 더하면 작은 그림만 셀 위로 치우치게 된다.
                                            let flow_offset = hwpunit_to_px(
                                                topbottom_flow_vertical_offset_hu(&pic.common),
                                                self.dpi,
                                            );
                                            content_top
                                                + (inner_height - aligned_visual_h + flow_offset)
                                                    / 2.0
                                        }
                                        VerticalAlign::Bottom => {
                                            content_top + inner_height - aligned_visual_h - v_off
                                        }
                                    }
                                }
                            } else {
                                pic_y
                            };
                            // [#6494] **칸 앵커 그림은 자기 칸 밖으로 나가지 않는다.**
                            //
                            // 이것은 물리적 봉쇄이지 근인 정정이 아니다 — 앵커 계약 자체는
                            // 아직 확정되지 않았다(이슈에 후보표를 남겼다). 다만 지금은
                            // 같은 문단의 두 float 이 서로 다른 최종 기준을 써서 한 장은
                            // 칸 **위로** 246px, 다른 한 장은 칸 **아래로** 나가 용지
                            // 밖 51.4pt 까지 이르러 캡션·주석·쪽번호를 덮는다
                            // (156489219 5쪽, 한글 2022 는 두 장을 같은 y=516.04 에 나란히
                            // 놓는다).
                            //
                            // 칸 밖으로 나간 그림은 어느 앵커 모델에서도 옳지 않으므로,
                            // 모델이 정해질 때까지 칸 안으로 묶는다. 칸보다 큰 그림은
                            // 건드리지 않는다 — 그 경우 봉쇄는 위치를 바꿀 뿐 결과를
                            // 개선하지 못하고, 종전 배치를 흔들 위험만 남는다.
                            let pic_y = stored_empty_picture_frame
                                .map(|frame| {
                                    text_y_start - hwpunit_to_px(frame.line_offset_hu, self.dpi)
                                        + hwpunit_to_px(frame.picture_band_origin_hu, self.dpi)
                                        + hwpunit_to_px(pic.common.vertical_offset as i32, self.dpi)
                                })
                                .unwrap_or(pic_y);
                            // [hwpx-cowork] 쪽·종이 기준 칸 안 그림은 칸을 벗어나 쪽 좌표에 놓인다(한/글 실측).
                            // 문단 기준 그림은 칸 그릇 규칙(`vendor/README.md` 72): 가로 = 바깥 여백·종이는 칸
                            // 상자, 세로 = 위 정렬이면 바깥 위 여백을 더하고, 음수 오프셋이 칸 글 영역 위로
                            // 내보내면 글 영역 위끝에 붙인다(재저장본은 오프셋을 0 으로 고쳐 씀).
                            let page_escape_origin =
                                self.nested_cell_page_float_origin(&pic.common, pic_w, pic_h);
                            // [hwpx-cowork] 칸 그릇 규칙(`nested_cell_float_x`·위 정렬 세로)이 이미 바깥
                            // 왼·위 여백을 실은 원점이면 아래 0.9 그림 띠(`picture_box`)의 여백을 다시
                            // 더하지 않는다 — 두 번 실으면 여백만큼(283HU = 3.8px) 오른쪽·아래로 간다
                            // (regression-20261103 B cell pic 바깥 여백 283: 한/글 상자 x 121 = 칸 글 117.2 +
                            // 3.8, fork 120.9, 후보 06 124.7).
                            let mut nested_margin_left_applied = false;
                            let mut nested_margin_top_applied = false;
                            let (pic_x, pic_y) = if let Some(origin) = page_escape_origin {
                                origin
                            } else if let Some(nested_x) = non_inline_para
                                .then(|| self.nested_cell_float_x(&pic.common, pic_w))
                                .flatten()
                            {
                                nested_margin_left_applied = true;
                                let top_aligned = matches!(
                                    pic.common.layout_vert_align(),
                                    VertAlign::Top | VertAlign::Inside
                                ) && (!top_and_bottom_para
                                    || matches!(effective_valign, VerticalAlign::Top));
                                let y = if top_aligned && stored_empty_picture_frame.is_none() {
                                    nested_margin_top_applied = true;
                                    pic_y
                                        + hwpunit_to_px(i32::from(pic.common.margin.top), self.dpi)
                                } else {
                                    pic_y
                                };
                                let y = if top_aligned && signed_hwpunit(pic.common.vertical_offset) < 0
                                {
                                    y.max(inner_area.y)
                                } else {
                                    y
                                };
                                (nested_x, y)
                            } else {
                                (pic_x, pic_y)
                            };
                            let planned_picture_origin = self.stored_partitioned_picture_origin(
                                cell,
                                table,
                                styles,
                                fragment_cut_units,
                                ctrl_idx,
                            );
                            let pic_y = if page_escape_origin.is_some() {
                                pic_y
                            } else if let Some(origin) = planned_picture_origin {
                                inner_area.y + origin
                            } else if overlay_para || paragraph_owned_picture {
                                // Overlay paint may straddle the cell edge (e.g.
                                // a border's half stroke). The cell clip owns its
                                // visibility; moving the bitmap changes its paint.
                                pic_y
                            } else {
                                let cell_top = content_cell_y.min(inner_area.y);
                                let cell_bottom = (content_cell_y + cell_h)
                                    .min(inner_area.y + inner_area.height)
                                    .max(cell_top);
                                if pic_h <= (cell_bottom - cell_top) + 0.5 {
                                    pic_y.clamp(cell_top, (cell_bottom - pic_h).max(cell_top))
                                } else {
                                    pic_y
                                }
                            };
                            if std::env::var("RHWP_6313_DBG").is_ok() && pic_y > 700.0 {
                                eprintln!(
                                    "[6313B] pic_y={pic_y:.1} pic_h={pic_h:.1} pic_x={pic_x:.1}"
                                );
                            }
                            // 겹침 허용 안 함인 어울림 그림은 같은 문단의 앞 그림과 겹치면 그 아래로
                            // 내려 놓는다(한컴: 그림 높이 간격으로 차례로 아래에 쌓임).
                            let pic_y = no_overlap_placer.place(
                                no_overlap_square_stack.as_ref(),
                                ctrl_idx,
                                &pic.common,
                                pic_x,
                                pic_y,
                                self.dpi,
                            );
                            let pic_x = pic_x
                                + picture_box
                                    .filter(|_| !nested_margin_left_applied)
                                    .map_or(0.0, |frame| frame.margin_left);
                            let pic_y = pic_y
                                + picture_box
                                    .filter(|_| !nested_margin_top_applied)
                                    .map_or(0.0, |frame| frame.margin_top);
                            // [hwpx-cowork] 2026-11-26 R7B: 저장 줄 없는 칸 문단의 문단 기준 위아래 그림끼리 가로로 겹치면 뒤 그림을 앞
                            // 그림 아래로 놓는다 — 칸 목록도 본문과 같은 겹침 피하기. r7bcell cell-two-pics: B y 0 → 4000.
                            // 띠 셈(`cell_host_object_band_bottom` = 측정 `stacked_band_height`)과 같은 쌓기.
                            let pic_y = if crate::renderer::para_has_no_stored_line_segs(para)
                                && fragment_cut_units.is_none()
                                && page_escape_origin.is_none()
                                && !pic.common.treat_as_char
                                && pic.common.text_wrap == TextWrap::TopAndBottom
                                && pic.common.flow_with_text
                                && matches!(pic.common.vert_rel_to, VertRelTo::Para)
                            {
                                let below = reflow_topbottom_stack
                                    .iter()
                                    .filter(|(left, right, _)| pic_x < *right && *left < pic_x + pic_w)
                                    .map(|(_, _, bottom)| *bottom)
                                    .fold(pic_y, f64::max);
                                reflow_topbottom_stack.push((
                                    pic_x,
                                    pic_x + pic_w,
                                    below
                                        + pic_h
                                        + hwpunit_to_px(i32::from(pic.common.margin.bottom), self.dpi),
                                ));
                                below
                            } else {
                                pic_y
                            };
                            let pic_area = LayoutRect {
                                x: pic_x,
                                y: pic_y,
                                width: pic_w,
                                height: pic_h,
                            };
                            let mut pic_for_layout = pic.clone();
                            pic_for_layout.common.horizontal_offset = 0;
                            pic_for_layout.common.vertical_offset = 0;
                            pic_for_layout.common.horz_align = crate::model::shape::HorzAlign::Left;
                            pic_for_layout.common.vert_align = crate::model::shape::VertAlign::Top;
                            // [Task #1151 v4] 셀 안 부동 그림에도 바깥 문단 번호,
                            // 내부 그림 개체 번호와 셀 문맥을 전달한다.
                            let picture_parent = if detached_from_inline_table_flow
                                || unrestricted_take_place_cell_float
                                // [hwpx-cowork] 칸을 벗어난 쪽·종이 기준 그림은 칸 clip 밖에 둔다.
                                || page_escape_origin.is_some()
                            {
                                &mut *table_node
                            } else {
                                &mut *cell_node
                            };
                            self.layout_picture(
                                tree,
                                picture_parent,
                                &pic_for_layout,
                                &pic_area,
                                bin_data_content,
                                Alignment::Left,
                                Some(section_index),
                                cell_context.as_ref().map(|c| c.parent_para_index),
                                Some(ctrl_idx),
                                cell_context.as_ref(),
                                styles,
                            );
                            // 그림 공통 경로가 캡션의 좌표와 소유를 처리해 한 번 출력한다.
                            // 셀 호출자가 아래 캡션을 다시 출력하면 같은 글줄이 겹친다.
                            if matches!(pic.common.text_wrap, TextWrap::TopAndBottom) {
                                rendered_top_and_bottom_non_inline = true;
                            } else if stored_side_by_side_square_flow {
                                // 뒤 문단의 좌우 LINE_SEG가 그림 높이를 이미 차지하므로
                                // 별도 Square flow unit을 다시 전진시키지 않는다.
                            } else if fragment_owned_square_flow {
                                para_y += self.cell_non_inline_control_flow_height(&pic.common);
                            } else {
                                para_y += self.non_inline_control_flow_height(&pic.common);
                            }
                        }
                        has_preceding_text = true;
                    }
                    Control::Shape(shape) => {
                        // Shape/TextBox는 control entry 뒤의 physical fragment에서도
                        // 잔여 내부 문단을 계속 렌더한다. entry-only 판정은 원자적으로
                        // 소유하는 Picture에만 적용한다.
                        let owns_overlay_anchor = start_line == 0
                            && end_line > start_line
                            && matches!(
                                shape.common().text_wrap,
                                TextWrap::InFrontOfText | TextWrap::BehindText
                            );
                        // Keep zero-flow overlays with their first source line;
                        // continuation-only text must not repeat the object.
                        if !shape.common().treat_as_char
                            && fragment_cut_units.is_some()
                            && !visible_non_inline_controls
                            && !owns_overlay_anchor
                        {
                            continue;
                        }
                        if shape.common().treat_as_char {
                            let shape_w = hwpunit_to_px(shape.common().width as i32, self.dpi);
                            // [Task #928] paragraph_layout 의 run_tacs 처리 (라인 2026-2034)
                            // 가 inline Shape 위치를 set_inline_shape_position 으로 등록
                            // 하므로, 본 가드는 등록 여부로 판정한다. Picture 분기와 동일
                            // 패턴이며 boundary 케이스에 안전.
                            let will_render_inline = tree
                                .get_inline_shape_position(
                                    section_index,
                                    cp_idx,
                                    ctrl_idx,
                                    cell_context.as_ref(),
                                )
                                .is_some();
                            // [Task #500] Picture 분기와 정합: target_line 산출 + 줄 변경 시
                            // inline_x/tac_img_y 리셋. multi-line paragraph 에서 사각형이
                            // ls[1]+ 에 있을 때 paragraph 첫 줄 좌표가 잘못 사용되던 결함 정정.
                            let target_line = if all_runs_empty && para.line_segs.len() > 1 {
                                let li = tac_seq_index.min(para.line_segs.len() - 1);
                                tac_seq_index += 1;
                                li
                            } else {
                                composed
                                    .tac_controls
                                    .iter()
                                    .find(|&&(_, _, ci)| ci == ctrl_idx)
                                    .map(|&(abs_pos, _, _)| {
                                        composed
                                            .lines
                                            .iter()
                                            .enumerate()
                                            .rev()
                                            .find(|(_, line)| abs_pos >= line.char_start)
                                            .map(|(li, _)| li)
                                            .unwrap_or(0)
                                    })
                                    .unwrap_or(0)
                            };
                            if target_line > current_tac_line {
                                current_tac_line = target_line;
                                let line_w =
                                    tac_line_widths.get(target_line).copied().unwrap_or(0.0);
                                // [Task #548] target_line 의 effective_margin_left 적용
                                let line_margin = effective_margin_left_line(
                                    para_margin_left_px,
                                    para_indent_px,
                                    target_line,
                                );
                                let right_box_w = header_cell_tac_right_box_w(
                                    para,
                                    target_line,
                                    inner_area.width,
                                    self.dpi,
                                    header_or_master_cell,
                                );
                                inline_x = match para_alignment {
                                    Alignment::Center | Alignment::Distribute => {
                                        inner_area.x + (inner_area.width - line_w).max(0.0) / 2.0
                                    }
                                    Alignment::Right => {
                                        inner_area.x + (right_box_w - line_w).max(0.0)
                                    }
                                    _ => inner_area.x + line_margin,
                                };
                                if let Some(seg) = para.line_segs.get(target_line) {
                                    // [Task #520] LineSeg.vertical_pos 는 셀 origin 기준 절대값.
                                    // para_y_before_compose 에 이미 ls[0].vpos 가 누적되어 있어
                                    // 상대 오프셋만 더해야 한다 (Picture 분기와 동일).
                                    let first_vpos =
                                        para.line_segs.first().map(|f| f.vertical_pos).unwrap_or(0);
                                    tac_img_y = para_y_before_compose
                                        + hwpunit_to_px(seg.vertical_pos - first_vpos, self.dpi);
                                }
                            }
                            if !will_render_inline {
                                // Shape 앞의 텍스트 너비 계산: tac_controls에서 이 Shape의 text_pos와
                                // 이전 Shape의 text_pos 차이에 해당하는 텍스트 너비를 inline_x에 반영
                                if let Some(&(tac_pos, _, _)) = composed
                                    .tac_controls
                                    .iter()
                                    .find(|&&(_, _, ci)| ci == ctrl_idx)
                                {
                                    // [Task #495] 가드: 사각형이 paragraph 첫 줄(ls[0]) 범위 안에 있을 때만
                                    // text_before 추출/발행. multi-line paragraph 에서 사각형이 ls[1]+ 에
                                    // 있는 경우 composed.lines.first() 만 보던 기존 코드는 첫 줄 전체
                                    // 텍스트를 잘못 추출해 paragraph_layout 결과와 중복 발행했음.
                                    let in_first_line = composed
                                        .lines
                                        .first()
                                        .map(|line| {
                                            let line_chars: usize = line
                                                .runs
                                                .iter()
                                                .map(|r| r.text.chars().count())
                                                .sum();
                                            tac_pos >= line.char_start
                                                && tac_pos < line.char_start + line_chars
                                        })
                                        .unwrap_or(false);
                                    // 이 Shape 앞에 아직 inline_x에 반영되지 않은 텍스트가 있는지 계산
                                    let text_before: String = if in_first_line {
                                        composed
                                            .lines
                                            .first()
                                            .map(|line| {
                                                let mut chars_so_far = 0usize;
                                                let mut result = String::new();
                                                for run in &line.runs {
                                                    for ch in run.text.chars() {
                                                        if chars_so_far >= prev_tac_text_pos
                                                            && chars_so_far < tac_pos
                                                        {
                                                            result.push(ch);
                                                        }
                                                        chars_so_far += 1;
                                                    }
                                                }
                                                result
                                            })
                                            .unwrap_or_default()
                                    } else {
                                        String::new()
                                    };
                                    if !text_before.is_empty() {
                                        let char_style_id = composed
                                            .lines
                                            .first()
                                            .and_then(|l| l.runs.first())
                                            .map(|r| r.char_style_id)
                                            .unwrap_or(0);
                                        let lang_index = composed
                                            .lines
                                            .first()
                                            .and_then(|l| l.runs.first())
                                            .map(|r| r.lang_index)
                                            .unwrap_or(0);
                                        let ts = resolved_to_text_style(
                                            styles,
                                            char_style_id,
                                            lang_index,
                                        );
                                        // [Task #555] PUA 옛한글 char 은 자모 시퀀스로 변환 후 폭 측정.
                                        let text_before_metrics: String = {
                                            use super::super::pua_oldhangul::map_pua_old_hangul;
                                            text_before
                                                .chars()
                                                .flat_map(|ch| {
                                                    if let Some(jamos) = map_pua_old_hangul(ch) {
                                                        jamos.iter().copied().collect::<Vec<_>>()
                                                    } else {
                                                        vec![ch]
                                                    }
                                                })
                                                .collect()
                                        };
                                        let text_w = estimate_text_width(&text_before_metrics, &ts);
                                        let text_font_size = ts.font_size;
                                        // 텍스트 렌더링: Shape 사이에 배치
                                        // 텍스트 y를 Shape 하단 baseline에 맞춤
                                        // (Shape 높이 - 폰트 줄 높이)만큼 아래로 이동
                                        let text_baseline = text_font_size * 0.85;
                                        let font_line_h = text_font_size * 1.2;
                                        // 인접 Shape의 높이를 사용하여 텍스트 y를 baseline 정렬
                                        let adjacent_shape_h = source_controls
                                            .iter()
                                            .find_map(|c| {
                                                if let Control::Shape(s) = c {
                                                    if s.common().treat_as_char {
                                                        Some(hwpunit_to_px(
                                                            s.common().height as i32,
                                                            self.dpi,
                                                        ))
                                                    } else {
                                                        None
                                                    }
                                                } else {
                                                    None
                                                }
                                            })
                                            .unwrap_or(0.0);
                                        let text_y = para_y_before_compose
                                            + (adjacent_shape_h - font_line_h).max(0.0);
                                        let text_node_id = tree.next_id();
                                        let text_node = RenderNode::new(
                                            text_node_id,
                                            RenderNodeType::TextRun(TextRunNode {
                                                text: text_before,
                                                style: ts,
                                                char_shape_id: Some(char_style_id),
                                                para_shape_id: Some(composed.para_style_id),
                                                section_index: Some(section_index),
                                                para_index: None,
                                                char_start: None,
                                                cell_context: None,
                                                is_para_end: false,
                                                is_line_break_end: false,
                                                rotation: 0.0,
                                                is_vertical: false,
                                                char_overlap: None,
                                                border_fill_id: 0,
                                                baseline: text_baseline,
                                                field_marker: FieldMarkerType::None,
                                                layout_positions: None,
                                                display_text: None,
                                            }),
                                            BoundingBox::new(inline_x, text_y, text_w, font_line_h),
                                        );
                                        cell_node.children.push(text_node);
                                        inline_x += text_w;
                                    }
                                    prev_tac_text_pos = tac_pos;
                                }
                            }
                            // [Task #520 / #624 복원] target_line 기반 tac_img_y 사용 (Picture 분기와 동일).
                            // para_y_before_compose 사용 시 multi-line paragraph 의 ls[1]+ inline TAC Shape 가
                            // 항상 line 0 좌표에 떨어져 본문 텍스트와 겹친다 (exam_science p2 7번 글상자 ㉠).
                            // [Task #928] will_render_inline=true 인 경우 paragraph_layout 이
                            // 등록한 inline_shape_position 좌표를 사용해 도형 위치를
                            // run_tacs split 에서 reserve 한 gap 과 정확히 정합시킨다.
                            let (shape_x, shape_y) = if will_render_inline {
                                tree.get_inline_shape_position(
                                    section_index,
                                    cp_idx,
                                    ctrl_idx,
                                    cell_context.as_ref(),
                                )
                                .unwrap_or((inline_x, tac_img_y))
                            } else {
                                (inline_x, tac_img_y)
                            };
                            let shape_area = LayoutRect {
                                x: shape_x,
                                y: shape_y,
                                width: shape_w,
                                height: inner_area.height,
                            };
                            // [Task #1138] 셀 컨텍스트 (section, outer_para, outer_table_ctrl, cell, cell_para, inner_ctrl)
                            let table_cell_ctx = table_meta.map(|(opi, otci)| {
                                (section_index, opi, otci, cell_idx, cp_idx, ctrl_idx)
                            });
                            self.layout_cell_shape(
                                tree,
                                cell_node,
                                shape,
                                &shape_area,
                                shape_y,
                                Alignment::Left,
                                para.para_shape_id,
                                styles,
                                bin_data_content,
                                clamp_header_negative_para_offset,
                                table_cell_ctx,
                            );
                            inline_x += shape_w;
                        } else {
                            let shape_anchor_y = if matches!(
                                shape.common().vert_rel_to,
                                crate::model::shape::VertRelTo::Para
                            ) {
                                // [hwpx-cowork] 저장 앵커(첫 줄)로 받은 문단 y 가 이 문단 첫머리
                                // 자리차지 개체에 밀린 자리면 문단 위로 되돌린다.
                                para_y_before_compose
                                    - if stored_anchor_applied {
                                        stored_head_float_pushdown_px
                                    } else {
                                        0.0
                                    }
                            } else {
                                para_y
                            };
                            // [Task #1138] 셀 컨텍스트
                            let table_cell_ctx = table_meta.map(|(opi, otci)| {
                                (section_index, opi, otci, cell_idx, cp_idx, ctrl_idx)
                            });
                            // HWP5가 셀 안의 번호 주석 앞에 남긴 음수 y offset은
                            // 다음 inline TopAndBottom 그림의 저장 줄을 거슬러 올라가는
                            // paint offset이 아니다. 한컴은 그 주석을 그림의 첫 줄에
                            // 붙인다. 일반적인 음수 paragraph offset은 보존하고, 같은
                            // 셀 문단의 뒤쪽 그림이 이 정확한 형식일 때만 정규화한다.
                            let follows_inline_picture = source_controls.iter().skip(ctrl_idx + 1).any(
                                |candidate| {
                                    matches!(candidate, Control::Picture(picture)
                                        if picture.common.treat_as_char
                                            && matches!(picture.common.text_wrap, TextWrap::TopAndBottom))
                                },
                            );
                            let mut shape_for_layout = shape.clone();
                            if follows_inline_picture
                                && matches!(shape.common().text_wrap, TextWrap::InFrontOfText)
                                && matches!(shape.common().vert_rel_to, VertRelTo::Para)
                                && matches!(
                                    shape.common().layout_vert_align(),
                                    VertAlign::Top | VertAlign::Inside
                                )
                                && (shape.common().vertical_offset as i32) < 0
                            {
                                shape_for_layout.common_mut().vertical_offset = 0;
                            }
                            // [hwpx-cowork] 칸을 벗어난 쪽·종이 기준 도형은 칸 clip 밖(표 노드)에 둔다.
                            let shape_parent = if crate::renderer::float_placement::nested_float_escapes_to_page(
                                shape.common(),
                            ) {
                                &mut *table_node
                            } else {
                                &mut *cell_node
                            };
                            self.layout_cell_shape(
                                tree,
                                shape_parent,
                                &shape_for_layout,
                                &inner_area,
                                shape_anchor_y,
                                para_alignment,
                                para.para_shape_id,
                                styles,
                                bin_data_content,
                                clamp_header_negative_para_offset,
                                table_cell_ctx,
                            );
                            if matches!(shape.common().text_wrap, TextWrap::TopAndBottom) {
                                rendered_top_and_bottom_non_inline = true;
                            }
                        }
                    }
                    Control::Equation(eq) => {
                        // [hwpx-cowork] 2026-11-10 S1: 문단 기준 자리차지 수식은 그림과 같은 칸 흐름 띠다
                        // (`float_placement::cell_flow_object_common` — 측정·칸 유닛 원장과 같은 개체). 문단 위에
                        // 그리고 문단 뒤 흐름에 띠를 더한다(그림과 같은 소비 — 아래 `rendered_top_and_bottom_non_inline`).
                        // 종전에는 글이 있는 문단의 떠 있는 수식을 «글 경로가 그린다»고 건너뛰어 칸 안에서 그려지지 않았다.
                        // b4: 어울림 수식도 같은 판정으로 그리고, 흐름 전진은 그림처럼 자리차지일 때만.
                        if crate::renderer::float_placement::cell_flow_object_common(ctrl).is_some()
                            && self.cell_non_inline_control_flow_height(&eq.common) > 0.5
                        {
                            let visible_non_inline_control =
                                fragment_cut_units.map_or(true, |(su, eu)| {
                                    self.cell_cut_starts_non_inline_control(
                                        cell, table, styles, su, eu, cp_idx, ctrl_idx,
                                    )
                                });
                            if visible_non_inline_control {
                                self.layout_cell_flow_equation(
                                    tree,
                                    &mut *cell_node,
                                    eq,
                                    &inner_area,
                                    para_y_before_compose,
                                    true,
                                    section_index,
                                    table_meta.map(|(pi, _)| pi),
                                    ctrl_idx,
                                    cell_idx,
                                    cp_idx,
                                );
                                if matches!(eq.common.text_wrap, TextWrap::TopAndBottom) {
                                    rendered_top_and_bottom_non_inline = true;
                                }
                            }
                            continue;
                        }
                        // 수식 컨트롤: 글자처럼 인라인 배치
                        let eq_w = hwpunit_to_px(
                            crate::renderer::equation::inline_box::horizontal_metrics(eq)
                                .occupied_width_hwp(),
                            self.dpi,
                        );

                        // 수식이 텍스트 run 사이에 인라인으로 배치되는 경우
                        // layout_composed_paragraph에서 이미 렌더링됨 → 건너뛰기
                        let has_text_in_para =
                            para.text.chars().any(|c| c > '\u{001F}' && c != '\u{FFFC}');
                        // 빈 runs 셀 + TAC 수식: paragraph_layout(Task #287 경로)이 이미
                        // 렌더 후 set_inline_shape_position 호출. 중복 emit 방지(Issue #301).
                        let already_rendered_inline = tree
                            .get_inline_shape_position(
                                section_index,
                                cp_idx,
                                ctrl_idx,
                                cell_context.as_ref(),
                            )
                            .is_some();
                        if has_text_in_para || already_rendered_inline {
                            // paragraph_layout 경로에서 이미 렌더됨
                            inline_x += eq_w;
                        } else {
                            // 수식만 있는 문단: 여기서 직접 렌더링
                            let eq_h = hwpunit_to_px(
                                crate::renderer::equation::flow_height_hwp(eq) as i32,
                                self.dpi,
                            );
                            // [hwpx-cowork] 2026-11-04 eq_w 는 바깥 여백 좌·우 포함 몫 — 왼쪽 여백 안쪽에 sz.width 로 그린다.
                            let (eq_ml, _, _, _) = crate::renderer::equation::outer_margins_hwp(eq);
                            let eq_ml = hwpunit_to_px(eq_ml, self.dpi);

                            let eq_x = {
                                let x = inline_x + eq_ml;
                                inline_x += eq_w;
                                x
                            };
                            let eq_y = para_y_before_compose;

                            let font_size_px = hwpunit_to_px(eq.font_size as i32, self.dpi);
                            let super::super::equation::PaintParts {
                                layout_box,
                                color_str,
                                svg_content,
                            } = super::super::equation::paint_parts(eq, self.dpi);

                            let eq_node = RenderNode::new(
                                tree.next_id(),
                                RenderNodeType::Equation(EquationNode {
                                    svg_content,
                                    layout_box,
                                    color_str,
                                    color: eq.color,
                                    script: eq.script.clone(),
                                    font_size: font_size_px,
                                    section_index: Some(section_index),
                                    para_index: table_meta.map(|(pi, _)| pi),
                                    control_index: Some(ctrl_idx),
                                    cell_index: Some(cell_idx),
                                    cell_para_index: Some(cp_idx),
                                    note_ref: None,
                                }),
                                BoundingBox::new(
                                    crate::renderer::equation::inline_box::horizontal_metrics(eq)
                                        .content_origin_x(eq_x, self.dpi),
                                    eq_y,
                                    hwpunit_to_px(
                                        crate::renderer::equation::inline_box::horizontal_metrics(
                                            eq,
                                        )
                                        .content_width_hwp,
                                        self.dpi,
                                    ),
                                    eq_h,
                                ),
                            );
                            cell_node.children.push(eq_node);
                        }
                    }
                    Control::Table(nested_table) => {
                        let inline_body_height_hu = composed
                            .inline_table_height_hu(ctrl_idx)
                            .unwrap_or(nested_table.common.height);
                        let is_tac_table = nested_table.common.treat_as_char;
                        let reflow_block_origin = sequential_nested_layout
                            .as_ref()
                            .filter(|_| fragment_cut_units.is_none())
                            .and_then(|layout| layout.reflowed.as_ref())
                            .and_then(|flow| {
                                self.reflow_block_table_origin(
                                    flow,
                                    cp_idx,
                                    ctrl_idx,
                                    nested_table,
                                    inner_x,
                                    text_y_start,
                                )
                            });

                        // 저장 HWPX의 같은 host 문단 안에 있는 `글 뒤로` 표는
                        // 문단 흐름을 차지하지 않는 overlay control이다. 특히 자동날인
                        // 안내처럼 세 control이 같은 `vpos`에 있고 horzOffset만 다른
                        // 경우, 일반 nested-table 경로처럼 table_h만큼 para_y를 전진하면
                        // PDF의 가로 3개 상자가 세로로 쌓인다 (#3820 p144).
                        //
                        // HWP5와 자리차지 표는 기존 정렬을 유지한다. 배경의 단/문단
                        // 가로 앵커는 같은 셀 원점을 사용하며 compute_table_x_position이
                        // 저장 가로 오프셋을 한 번 적용한다.
                        let hwpx_nested_behind_text_overlay =
                            self.nested_table_is_overlay(nested_table);
                        let sequential_control_origin = sequential_nested_layout
                            .as_ref()
                            // A cut fragment owns a local child cursor. Full-cell
                            // origins must not reinsert already consumed content.
                            .filter(|_| !stored_block_flow || fragment_cut_units.is_none())
                            .and_then(|layout| layout.origins[cp_idx][ctrl_idx])
                            .map(|origin| {
                                if stored_block_flow {
                                    text_y_start + origin
                                } else {
                                    inner_area.y + origin
                                }
                            });
                        // A background object does not advance the flow, but
                        // its paragraph still follows preceding line boxes.
                        // Use the same composed origin that measures its extent.
                        let overlay_paragraph_origin =
                            sequential_control_origin.unwrap_or(para_y_before_compose);
                        let overlay_frame =
                            crate::renderer::float_placement::nested_overlay_outer_frame(
                                nested_table,
                                overlay_paragraph_origin,
                                self.calc_nested_table_height(nested_table, styles),
                                self.dpi,
                            );
                        let stored_square_offset = (collapse_stored_wrap_spacers
                            && start_line == 0)
                            .then(|| {
                                super::super::height_measurer::stored_square_table_anchor_offset(
                                    cell, cp_idx,
                                )
                            })
                            .flatten();
                        let stored_float_frame = self
                            .stored_nested_float_placement(
                                table,
                                cell,
                                cp_idx,
                                nested_table,
                                ctrl_idx,
                                para_y_before_compose,
                                styles,
                            )
                            .filter(|frame| {
                                !matches!(
                                    frame.flow,
                                    crate::renderer::float_placement::ParagraphFloatFlow::NextLine
                                ) || (use_saved_cell_para_vpos
                                    && has_stored_para_anchor
                                    && !local_vpos_restart_seen)
                            })
                            .map(|frame| {
                                frame.with_cell_column_anchor(
                                    nested_table,
                                    &inner_area,
                                    hwpunit_to_px(
                                        nested_table.common.width.min(i32::MAX as u32) as i32,
                                        self.dpi,
                                    ),
                                    self.dpi,
                                )
                            });
                        let nested_origin = if let Some(frame) = stored_float_frame {
                            NestedTableOrigin::Table(
                                frame.table_top
                                    - hwpunit_to_px(nested_table.outer_margin_top as i32, self.dpi),
                            )
                        } else if let Some(frame) = &overlay_frame {
                            NestedTableOrigin::Table(frame.start)
                        } else if hwpx_nested_behind_text_overlay {
                            // 배경은 앞 흐름 표가 전진한 커서가 아닌 같은 호스트 문단을 참조한다.
                            NestedTableOrigin::Paragraph(overlay_paragraph_origin)
                        } else if let Some(offset) = stored_square_offset {
                            NestedTableOrigin::Table(
                                para_y_before_compose + hwpunit_to_px(offset, self.dpi),
                            )
                        } else if let Some(origin) = sequential_control_origin {
                            // 빈 줄에도 점유 높이가 있다. 가시 글자 유무로 원점을 다시
                            // 선택하지 않고 정렬용 높이와 같은 계획의 원점을 사용한다.
                            NestedTableOrigin::Paragraph(origin)
                        } else if has_preceding_text {
                            NestedTableOrigin::Paragraph(para_y)
                        } else {
                            // 빈 선행 문단도 줄 상자를 점유한다. 유효한 저장 앵커를
                            // 적용하거나 앞 줄을 배치한 문단 원점을 셀 상단으로
                            // 되돌리면, reset이 없는 정상 저장본에서도 그 공간이
                            // 사라진다. 호스트의 문단 원점을 그대로 소비한다.
                            NestedTableOrigin::Paragraph(para_y_before_compose)
                        };
                        // [#3637] 중첩 표는 부모 셀 안에서 시작해야 한다. 앞 텍스트가 셀
                        // 밖으로 밀린 `para_y` 를 그대로 쓰면 컨테이너가 통째로 셀 아래에
                        // 놓여 쪽 밖으로 나간다(80550 29쪽: 셀 310~889 인데 중첩2가
                        // 889~1193). PR #3666 이 문단에 건 상한과 같은 계열의 한 단계 깊은
                        // 경로다.
                        // 누적 오프셋을 가진 1×1 RowBreak continuation은 현재 clip보다
                        // 뒤에 있는 다음 내부 표까지 하단으로 clamp하면 안 된다. 원래
                        // 다음 페이지에 속할 표들이 모두 같은 셀 하단으로 재배치되어
                        // 겹치기 때문이다(issue2007 42065 p7–p12). 이때만 원래 y를
                        // 유지해 부모 Cell clip이 미래 표를 제외하고, 앞쪽 표는 음수 y로
                        // 이어서 그릴 수 있다.
                        //
                        // 단순 `row_filter + 1×1`은 continuation의 첫 조각(offset=0)도
                        // 포함한다. 그 형상까지 상한을 풀면 #3637처럼 실제 셀 밖으로
                        // 새는 중첩 표가 다시 허용된다. 따라서 페이지 간에 이미 소비된
                        // 행 높이가 있는 실제 continuation으로 문맥을 좁힌다.
                        // native HWP5 RowBreak 1×1 wrapper는 offset=0인 첫 조각도
                        // 바깥 Cell을 continuation viewport로 사용한다. 이 조각의
                        // 하단으로 미래 descendant를 clamp하면 42065 p17 제목이
                        // p16에 미리 들어온다. HWPX는 실제로 셀 밖으로 빠진 중첩 표만
                        // 막기 위해 아래의 좁은 누적-offset guard를 계속 적용한다.
                        let hwp5_rowbreak_fragment =
                            (self.profile.get().hwp5_stored_pagination_layout()
                                || self.profile.get().hwp5_origin_hwpx())
                                && row_filter.is_some()
                                && table.row_count == 1
                                && table.col_count == 1;
                        // [#6697] 문단 기준 자리차지 중첩 표는 문서가 지시한 `vertOffset`
                        // 만큼 호스트 문단 아래로 내려가야 한다. 셀 경로는 그 값을 한 번도
                        // 읽지 않아 표가 호스트 줄과 같은 y 에 놓였다.
                        let nested_y = nested_origin.resolve(nested_table, self.dpi, true);
                        // [#6787] 칸 안 문단-기준 자리차지 중첩 표의 **가로 오프셋**.
                        //
                        // 16774617 1쪽 후보자 카드 2장은 `horz=Para(1547)` / `Para(23743)`
                        // 로 가로 위치가 문서에 실려 있고 한/글은 그대로 나란히 놓는다
                        // (오라클 카드 상자 x 122.7 / 418.5). rhwp 는 오프셋을 버리고
                        // 둘 다 가운데 정렬한 뒤 `para_y` 를 표 높이만큼 전진시켜
                        // **세로로 쌓았다** — 그 칸이 선언 251.97px 대비 854.7px 로
                        // 부풀어 표 전체가 용지를 넘고 361자가 잘렸다.
                        //
                        // ⚠ 자격 술어는 무리 판정과 **같은 함수**를 쓴다. 종전에는
                        // 여기서만 `off > 0` 을 요구해, 첫 표 오프셋이 0 인 무리에서
                        // 측정(최대 높이)과 배치(세로 적층)가 어긋났다.
                        let group_index = nested_groups
                            .iter()
                            .position(|g| g.controls.contains(&ctrl_idx));
                        let cell_float_group_side_by_side =
                            group_index.is_some_and(|i| nested_groups[i].side_by_side);
                        let cell_float_lane = group_index.and_then(|i| cell_float_lanes[i]);
                        let cell_float_lane_x = (cell_float_group_side_by_side
                            && crate::renderer::float_placement::
                                para_float_group_member_is_eligible(nested_table))
                        .then(|| {
                            // 무리의 lane과 최종 표는 같은 문단 앵커를 소비한다.
                            // 바깥여백을 빠뜨린 부모 원점을 자식 표가 따르지 않게 한다.
                            self.compute_table_x_position(
                                nested_table,
                                hwpunit_to_px(
                                    nested_table.common.width.min(i32::MAX as u32) as i32,
                                    self.dpi,
                                ),
                                &inner_area,
                                depth + 1,
                                para_alignment,
                                para_margin_left_px,
                                para_margin_right_px,
                                None,
                                false,
                                None,
                            )
                        });
                        // 앞 표가 쓴 x 끝보다 오른쪽에서 시작하면 같은 줄을 나눠 갖는다.
                        let nested_y = match (cell_float_lane_x, cell_float_lane) {
                            (Some(x), Some((lane_top, lane_x_end))) if x >= lane_x_end - 0.5 => {
                                lane_top
                            }
                            _ => nested_y,
                        };
                        let nested_y = if single_row_continuation || hwp5_rowbreak_fragment {
                            nested_y
                        } else {
                            nested_y.min(inner_area.y + inner_area.height)
                        };
                        let nested_ctx = cell_context.as_ref().map(|ctx| {
                            let mut new_ctx = ctx.clone();
                            new_ctx.path.push(CellPathEntry {
                                control_index: ctrl_idx,
                                cell_index: 0,
                                cell_para_index: 0,
                                text_direction: 0,
                            });
                            new_ctx
                        });
                        // [#4334] 아래 재귀 `layout_table` 호출 두 곳이 `table_meta: None`
                        // 을 넘겨 TableNode.para_index/control_index 가 항상 비었다 —
                        // 방금 확장한 `nested_ctx` 에서 이 중첩 표 자신의 좌표를 읽는다.
                        let derived_table_meta =
                            nested_ctx.as_ref().and_then(CellContext::nested_table_meta);
                        if is_tac_table {
                            // TAC 표: inline_x를 사용하여 수평 배치
                            // [Task #573] layout_composed_paragraph 의 run_tacs 가
                            // 인라인 TAC 표를 이미 렌더하고 set_inline_shape_position
                            // 등록했다면 중복 emit 방지 (Equation 의 L1800 가드와 동일 패턴).
                            let already_rendered_inline = tree
                                .get_inline_shape_position(
                                    section_index,
                                    cp_idx,
                                    ctrl_idx,
                                    cell_context.as_ref(),
                                )
                                .is_some();
                            let tac_w = hwpunit_to_px(nested_table.common.width as i32, self.dpi);
                            // [Issue #3396] 한글 TAC 표 문자 규칙: 괘선은
                            // pen + outMargin.left, 전진 폭은 outMargin 좌/우 포함.
                            let tac_om_l =
                                hwpunit_to_px(nested_table.outer_margin_left as i32, self.dpi);
                            let tac_om_r =
                                hwpunit_to_px(nested_table.outer_margin_right as i32, self.dpi);
                            let own_line =
                                stored_control_lines.as_ref().map(|lines| lines[ctrl_idx]);
                            if !already_rendered_inline {
                                if let Some(target_line) =
                                    own_line.filter(|&line| line > current_tac_line)
                                {
                                    current_tac_line = target_line;
                                    let line_w = tac_line_widths[target_line];
                                    let line_margin = effective_margin_left_line(
                                        para_margin_left_px,
                                        para_indent_px,
                                        target_line,
                                    );
                                    let right_box_w = header_cell_tac_right_box_w(
                                        para,
                                        target_line,
                                        inner_area.width,
                                        self.dpi,
                                        header_or_master_cell,
                                    );
                                    inline_x = match para_alignment {
                                        Alignment::Center | Alignment::Distribute => {
                                            inner_area.x
                                                + (inner_area.width - line_w).max(0.0) / 2.0
                                        }
                                        Alignment::Right => {
                                            inner_area.x + (right_box_w - line_w).max(0.0)
                                        }
                                        _ => inner_area.x + line_margin,
                                    };
                                }
                            }
                            if already_rendered_inline {
                                inline_x += tac_om_l + tac_w + tac_om_r;
                            } else {
                                // [Task #1195] 표 앞에 텍스트(공백 등)가 선행하면, 한컴은
                                // 그 textRun 너비 다음에 표를 놓되 잔여 너비가 부족하면
                                // 다음 줄(line feed)에 조판한다. 즉 표는 문단 첫 줄이 아니라
                                // 표가 속한 line_seg(표 앞 빈 줄 다음)에 위치한다.
                                // 이미지 TAC 분기(L2231)와 동일하게 para_y_before_compose 에
                                // (표 line_seg.vpos − 첫 line_seg.vpos) 상대 오프셋을 더한다.
                                // (para_y_before_compose 에 이미 ls[0].vpos 가 누적되어 있음.)
                                // [#5589] 표가 놓인 줄이 문단의 **마지막** 줄이라는 보장은
                                // 없다. 표 뒤에 글자가 이어지는 문단은 [표 밴드, 글줄] 순서로
                                // 저장된다(00398: 154.8px 밴드 + 16.0px 글줄). 마지막 줄을 표
                                // 줄로 보면 표를 글줄 자리까지 158.8px 끌어내려, 표가 예약된
                                // 빈 밴드만 남고 표는 그 아래 소제목과 겹친다.
                                //
                                // 표 밴드(표 높이 + 위·아래 바깥 여백)와 줄 높이가 **정확히**
                                // 맞는 줄이 문단에 하나뿐일 때만 그 줄을 표 줄로 본다. 여러
                                // 줄이 맞으면 어느 줄에 표가 놓였는지 줄 높이로는 못 가리므로
                                // 종전대로 마지막 줄을 쓴다 — #1195 의 [빈 줄, 표 밴드] 배치가
                                // 그 경우다(빈 줄 높이가 밴드와 같아 둘 다 걸린다).
                                let table_band_hu = if inline_body_height_hu < 0x8000_0000 {
                                    i64::from(inline_body_height_hu)
                                        + i64::from(nested_table.outer_margin_top)
                                        + i64::from(nested_table.outer_margin_bottom)
                                } else {
                                    0
                                };
                                let band_segs = || {
                                    para.line_segs.iter().filter(move |s| {
                                        (i64::from(s.line_height) - table_band_hu).abs() <= 10
                                    })
                                };
                                let table_seg = own_line
                                    .and_then(|line| para.line_segs.get(line))
                                    .or_else(|| {
                                        (table_band_hu > 0 && band_segs().count() == 1)
                                            .then(|| band_segs().next())
                                            .flatten()
                                    })
                                    .or_else(|| para.line_segs.last());
                                let table_anchor_y = if own_line.is_some()
                                    || (has_preceding_text && para.line_segs.len() > 1)
                                {
                                    let first_vpos =
                                        para.line_segs.first().map(|f| f.vertical_pos).unwrap_or(0);
                                    let tbl_vpos =
                                        table_seg.map(|s| s.vertical_pos).unwrap_or(first_vpos);
                                    para_y_before_compose
                                        + hwpunit_to_px(tbl_vpos - first_vpos, self.dpi)
                                } else {
                                    para_y_before_compose
                                };
                                // [hwpx-cowork] 2026-11-27 R8C-6: 저장 앵커(첫 줄 vpos)로 받은 문단은 `para_y_before_compose` 가 앵커 −
                                // 앞 간격(글줄 배치가 앞 간격을 다시 더하는 원점)이다 — 글자처럼 표의 줄 원점은 그 앞 간격 뒤다(글줄과
                                // 같은 자리). 저장 줄 없는 갈래(실제로 놓인 첫 줄)와 같은 값. 한/글 2022 값 regression-20261104
                                // W-00f3941db7b6(칸, 앞 간격 830 문단 첫 줄의 글자처럼 1×1 래퍼 — 뒤 줄에 글): 칸 글 위에서 그 줄 20630
                                // = 래퍼 위끝. 재저장본(저장 줄) 경로는 19800 에 그렸다(−833HU, W 칸 saved TAC textPrev 96검사).
                                let table_anchor_y = if snap_anchored_with_spacing_before && start_line == 0 {
                                    table_anchor_y
                                        + styles
                                            .para_styles
                                            .get(para.para_shape_id as usize)
                                            .map_or(0.0, |style| style.spacing_before.max(0.0))
                                } else {
                                    table_anchor_y
                                };
                                // 빈 TAC 호스트도 실제 줄 상자를 갖는다. 문단 위 간격을
                                // 적용하기 전 커서로 표 원점을 다시 추측하지 않고,
                                // 같은 저장 줄의 실제 배치 결과를 소비한다.
                                // [#7344] 저장 줄이 없는 칸 첫 문단도 같다 — 그 문단의 위
                                // 간격은 측정(`cell_paragraph_spacing_before`)과
                                // `layout_composed_paragraph`(`keep_continuation_column_top_
                                // spacing_before`)가 이미 소비했으므로 문단 시작 커서가 아니라
                                // 배치된 첫 줄을 원점으로 쓴다(36455985 `내용` 칸: 중첩 표만 든
                                // 문단 `prev=1200`, 한/글 2024 PDF 에서 칸 상단 + 안 여백 + 16px).
                                // 개체의 줄 소속을 알아도 저장 원점이 생기지는 않는다.
                                // 재조판한 첫 줄은 위 간격을 이미 소비한 실제 배치를 쓴다.
                                let reflowed_first_unit = cp_idx == 0
                                    && start_line == 0
                                    && crate::renderer::para_has_no_stored_line_segs(para);
                                let table_anchor_y =
                                    if crate::renderer::composer::stored_first_tac_line(para)
                                        .is_some()
                                        || reflowed_first_unit
                                    {
                                        cell_node.children[paragraph_children_start..]
                                            .iter()
                                            .find_map(|node| match &node.node_type {
                                                RenderNodeType::TextLine(line)
                                                    if line.para_index == Some(cp_idx)
                                                        && line.line_index
                                                            == Some(
                                                                own_line.unwrap_or(0) as u32
                                                            ) =>
                                                {
                                                    Some(node.bbox.y)
                                                }
                                                _ => None,
                                            })
                                            .unwrap_or(table_anchor_y)
                                    } else {
                                        table_anchor_y
                                    };
                                // [#3386] 표 전용 줄(저장 lh == h + om_top + om_bottom)
                                // 은 표 상단 = 줄 상단 + om_top 이 한글 실좌표다
                                // (156678235 p5: 저장 vpos+om_top == 한글 PDF 상단
                                // 536.7px, 종전 anchor 는 om_top 소실로 3.8px 상향).
                                let host_seg_lh = if own_line.is_some()
                                    || (has_preceding_text && para.line_segs.len() > 1)
                                {
                                    table_seg.map(|s| s.line_height).unwrap_or(0)
                                } else {
                                    para.line_segs.first().map(|s| s.line_height).unwrap_or(0)
                                };
                                let om_top_hu = i64::from(nested_table.outer_margin_top);
                                let om_bottom_hu = i64::from(nested_table.outer_margin_bottom);
                                // [#7049] `lh = h + om` 인 표 전용 줄만이라는 위 계약대로
                                // 양쪽을 본다 — `paragraph_layout` 의 `stored_lh_covers_om`
                                // 과 같은 술어의 형제다. 한쪽만 고치면 `#2032`/`#2075` 의
                                // "동일 로직" 함정을 그대로 밟는다.
                                // 그리고 그 줄이 **이 표 전용**이어야 한다 —
                                // `paragraph_layout` 의 `line_tac_table_count` 와 같은 조건.
                                // 이 경로에는 composer 결과가 없으므로 저장 사다리로 센다:
                                // 컨트롤의 문자 위치를 `LineSeg.text_start` 구간에 넣어
                                // 소속 줄을 구하고, **같은 줄**의 TAC 표만 센다. 문단 단위로
                                // 세면 다른 줄의 표까지 끌어들여 이 줄의 사실을 왜곡한다.
                                let line_tac_table_count =
                                    stored_control_lines.as_ref().map(|lines| {
                                        source_controls.iter().enumerate().filter(|(ci, c)| {
                                        matches!(c, Control::Table(t) if t.common.treat_as_char)
                                            && Some(lines[*ci]) == own_line
                                    }).count()
                                    });
                                let table_anchor_y = if (inline_body_height_hu < 0x8000_0000
                                    && om_top_hu + om_bottom_hu > 0
                                    && line_tac_table_count.is_some_and(|count| count <= 1)
                                    && super::stored_tac_frame::owned_body_height(
                                        nested_table,
                                        hwpunit_to_px(inline_body_height_hu as i32, self.dpi),
                                        hwpunit_to_px(host_seg_lh, self.dpi),
                                        styles,
                                        self.dpi,
                                        hwpunit_to_px(10, self.dpi),
                                    )
                                    .is_some())
                                    // 저장 글줄이 없는 닫힌 래퍼도 측정과 같은
                                    // 원본 프레임이 TAC의 위 바깥여백을 소유한다.
                                    || crate::renderer::height_measurer::unstored_tac_wrapper_shares_anchor_line(table, cell)
                                {
                                    table_anchor_y
                                        + hwpunit_to_px(
                                            nested_table.outer_margin_top as i32,
                                            self.dpi,
                                        )
                                } else {
                                    table_anchor_y
                                };
                                // [#5712] co-anchored 표 쌍의 순차 적층 — 같은 문단의
                                // 앞선 비-TAC TopAndBottom 표가 커서(para_y)를 전진
                                // 시켰는데 TAC 분기는 para_y_before_compose 기준이라
                                // 두 표가 같은 대역에 포개진다(3184241 p1: A 351.9,
                                // B 369.0 — B 가 A 안에 통째로). 저장 줄들이 서로
                                // **부분 겹침**일 때만(완전 동일 vpos 는 #3820 p144 의
                                // 가로 overlay 계약이라 제외) 전진 커서를 물려받는다.
                                let stored_lines_partially_overlap =
                                    para.line_segs.windows(2).any(|w| {
                                        let prev_end =
                                            w[0].vertical_pos.saturating_add(w[0].line_height);
                                        w[1].vertical_pos > w[0].vertical_pos
                                            && w[1].vertical_pos < prev_end
                                    });
                                let table_anchor_y = if prior_float_table_stacked
                                    && stored_lines_partially_overlap
                                    && para_y > table_anchor_y
                                {
                                    para_y
                                } else {
                                    table_anchor_y
                                };
                                inline_x = self
                                    .stored_inline_control_pen(
                                        para,
                                        &composed,
                                        ctrl_idx,
                                        styles,
                                        &inner_area,
                                    )
                                    .unwrap_or(inline_x);
                                let ctrl_area = LayoutRect {
                                    x: inline_x + tac_om_l,
                                    y: table_anchor_y,
                                    width: tac_w,
                                    height: (inner_area.height - (table_anchor_y - inner_area.y))
                                        .max(0.0),
                                };
                                let table_h = self.layout_table(
                                    tree,
                                    cell_node,
                                    nested_table,
                                    section_index,
                                    styles,
                                    outline_numbering_id,
                                    &ctrl_area,
                                    table_anchor_y,
                                    bin_data_content,
                                    None,
                                    depth + 1,
                                    derived_table_meta,
                                    para_alignment,
                                    nested_ctx,
                                    0.0,
                                    0.0,
                                    Some(inline_x + tac_om_l),
                                    None,
                                    None,
                                    None,
                                    false,
                                    clamp_header_negative_para_offset,
                                    0.0,
                                    None,
                                    Self::standalone_table_char_border_fill(
                                        Some(para),
                                        nested_table,
                                        styles,
                                    ),
                                );
                                inline_x += tac_om_l + tac_w + tac_om_r;
                                // [#7872] 저장 host 줄이 자란 표를 담지 못하면 그 줄 뒤 간격을
                                // 재조판 값으로 전진한다(아래 `stored_tac_host_outgrown` 소비).
                                if !crate::renderer::cell_vpos_ladder_is_intact(&cell.paragraphs)
                                    && crate::renderer::height_measurer::stored_tac_table_host_line_outgrown(
                                        para,
                                        self.calc_nested_table_height(nested_table, styles),
                                        self.dpi,
                                    )
                                {
                                    stored_tac_host_outgrown = true;
                                }
                                // para_y는 TAC 표 높이만큼 갱신 (같은 문단 내 다음 표도 같은 y)
                                let new_bottom = para_y_before_compose + table_h;
                                if new_bottom > para_y {
                                    para_y = new_bottom;
                                }
                            }
                        } else {
                            // 비-TAC 표: 기존 수직 배치
                            // 앞 텍스트 너비만큼 x 오프셋 적용
                            let tac_text_offset = if nested_table.attr & 0x01 != 0 {
                                let mut text_w = 0.0;
                                for line in &composed.lines {
                                    for run in &line.runs {
                                        if !run.text.is_empty() {
                                            let ts = run.text_style(styles);
                                            // [Task #555] PUA 옛한글 변환 후 자모 시퀀스 폭.
                                            text_w += estimate_text_width(
                                                effective_text_for_metrics(run),
                                                &ts,
                                            );
                                        }
                                    }
                                }
                                text_w
                            } else {
                                0.0
                            };
                            // TAC 표 앞 텍스트 렌더링 (문단부호 등 표시용)
                            if tac_text_offset > 0.0 {
                                let line_h = composed
                                    .lines
                                    .first()
                                    .map(|l| hwpunit_to_px(l.line_height, self.dpi))
                                    .unwrap_or(12.0);
                                let baseline = line_h * 0.85;
                                let line_id = tree.next_id();
                                let mut line_node = RenderNode::new(
                                    line_id,
                                    RenderNodeType::TextLine(TextLineNode::new(line_h, baseline)),
                                    BoundingBox::new(
                                        inner_area.x,
                                        nested_y,
                                        tac_text_offset,
                                        line_h,
                                    ),
                                );
                                let mut run_x = inner_area.x;
                                for line in &composed.lines {
                                    for run in &line.runs {
                                        if run.text.is_empty() {
                                            continue;
                                        }
                                        let ts = run.text_style(styles);
                                        // [Task #555] PUA 옛한글 변환 후 자모 시퀀스 폭.
                                        let run_w = estimate_text_width(
                                            effective_text_for_metrics(run),
                                            &ts,
                                        );
                                        let run_id = tree.next_id();
                                        let run_node = RenderNode::new(
                                            run_id,
                                            RenderNodeType::TextRun(TextRunNode {
                                                text: run.text.clone(),
                                                style: ts,
                                                char_shape_id: Some(run.char_style_id),
                                                para_shape_id: Some(para.para_shape_id),
                                                section_index: Some(section_index),
                                                para_index: None,
                                                char_start: None,
                                                cell_context: cell_context.clone(),
                                                is_para_end: false,
                                                is_line_break_end: false,
                                                rotation: 0.0,
                                                is_vertical: false,
                                                char_overlap: None,
                                                border_fill_id: 0,
                                                baseline,
                                                field_marker: FieldMarkerType::None,
                                                layout_positions: None,
                                                display_text: None,
                                            }),
                                            BoundingBox::new(run_x, nested_y, run_w, line_h),
                                        );
                                        line_node.children.push(run_node);
                                        run_x += run_w;
                                    }
                                }
                                cell_node.children.push(line_node);
                            }
                            let float_x = cell_float_lane_x
                                .or_else(|| stored_float_frame.and_then(|frame| frame.table_left));
                            // 글 앞/뒤 표는 셀의 단 원점에 붙는다. 앞 텍스트의 pen을
                            // 더하지 않고, 공통 중첩 앵커 계산에서 바깥여백·정렬·저장
                            // 오프셋을 한 번 적용한다. inline override로 우회하면
                            // 바깥여백이 빠지고 RIGHT/CENTER 앵커도 사라진다.
                            // [hwpx-cowork] 글 앞/뒤 표도 문단 기준 세로 오프셋만큼 내려 그린다(한/글 실측).
                            // 흐름 전진(`nested_y`)은 그대로 둔다 — 측정과 공유하는 값이다.
                            let nested_draw_y = nested_y
                                + if stored_float_frame.is_none()
                                    && overlay_frame.is_none()
                                    && reflow_block_origin.is_none()
                                    && matches!(
                                        nested_table.common.text_wrap,
                                        TextWrap::BehindText | TextWrap::InFrontOfText
                                    ) {
                                    crate::renderer::float_placement::nested_float_vertical_offset(
                                        &nested_table.common,
                                        self.dpi,
                                    )
                                } else {
                                    0.0
                                };
                            let ctrl_area = LayoutRect {
                                x: inner_area.x
                                    + if hwpx_nested_behind_text_overlay {
                                        0.0
                                    } else {
                                        tac_text_offset
                                    },
                                y: nested_draw_y,
                                width: (inner_area.width - tac_text_offset).max(0.0),
                                height: (inner_area.height - (nested_draw_y - inner_area.y))
                                    .max(0.0),
                            };
                            // 이 셀 조각의 unit cut이 만든 중첩 표 slice를 다음 깊이에도
                            // 그대로 넘긴다. 픽셀 높이만으로 다시 행을 추정하면 첫 조각과
                            // continuation이 같은 행을 각각 재렌더해 쪽 소유가 깨진다.
                            // Source-unit viewport ownership is normally encoded in HWPX
                            // wrapper layouts. Native HWP5 RowBreak wrappers normally carry
                            // the equivalent physical cell clip and cumulative vpos;
                            // forwarding a general mixed split there advances the child early
                            // (42065 p16 -> p17).  The narrow short-parent child contract is
                            // different: its child was expanded to CellUnits specifically for
                            // this parent fragment, so omitting the cursor paints the first
                            // source line again on the continuation (76076 p81 -> p82).
                            let native_short_parent_child_split = self
                                .profile
                                .get()
                                .hwp5_stored_pagination_layout()
                                && self.native_short_parent_child_fragment_eligible(
                                    table,
                                    cell,
                                    nested_table,
                                    self.nested_table_mixed_fragment_heights(nested_table, styles)
                                        .iter()
                                        .map(|fragment| fragment.height)
                                        .sum(),
                                );
                            let nested_split = (self.profile.get().hwpx_stored_layout()
                                || native_short_parent_child_split
                                || self.reflowed_single_cell_child_is_fragmentable(
                                    nested_table,
                                    styles,
                                )
                                || self
                                    .native_child_has_stored_frame_boundary(nested_table, styles))
                            .then_some(mixed_nested_split.as_ref())
                            .flatten();
                            // [hwpx-cowork] 쪽·종이 기준 칸 안 표는 칸을 벗어나 쪽 좌표에 놓는다(한/글 실측,
                            // 칸 그림·도형과 같은 규칙). 칸 clip 밖(표 노드)에 두고 흐름을 밀지 않는다.
                            let nested_page_origin = self.nested_cell_page_float_origin(
                                &nested_table.common,
                                hwpunit_to_px(nested_table.common.width.min(i32::MAX as u32) as i32, self.dpi)
                                    * self.render_table_width_scale(nested_table),
                                hwpunit_to_px(nested_table.common.height.min(i32::MAX as u32) as i32, self.dpi),
                            );
                            let nested_header_split = nested_split.cloned().map(|split| {
                                self.with_nested_header_reservation(nested_table, split, styles)
                            });
                            let nested_split = nested_header_split.as_ref();
                            let unrestricted_reflow_block = reflow_block_origin.is_some()
                                && crate::renderer::float_placement::unrestricted_cell_float(
                                    &nested_table.common,
                                );
                            let ctrl_area = reflow_block_origin
                                .filter(|_| unrestricted_reflow_block)
                                .map_or(ctrl_area, |origin| {
                                    self.unrestricted_cell_float_area(&ctrl_area, origin)
                                });
                            let nested_parent = if unrestricted_reflow_block || nested_page_origin.is_some() {
                                &mut *table_node
                            } else {
                                &mut *cell_node
                            };
                            let table_h = self.layout_table(
                                tree,
                                nested_parent,
                                nested_table,
                                section_index,
                                styles,
                                outline_numbering_id,
                                &ctrl_area,
                                nested_draw_y,
                                bin_data_content,
                                None,
                                depth + 1,
                                derived_table_meta,
                                para_alignment,
                                nested_ctx,
                                para_margin_left_px,
                                para_margin_right_px,
                                // 나란한 무리의 확정 원점은 아래에서 전달한다.
                                // 배경 표도 공통 중첩 가로 앵커를 소비한다.
                                None,
                                nested_split,
                                None,
                                None,
                                false,
                                clamp_header_negative_para_offset,
                                0.0,
                                nested_page_origin.map(|(x, y)| (Some(x), y)).or(reflow_block_origin).or_else(|| {
                                    float_x
                                        .map(|x| {
                                            (
                                                Some(x),
                                                stored_float_frame
                                                    .map_or(nested_y, |frame| frame.table_top),
                                            )
                                        })
                                        .or_else(|| {
                                            overlay_frame.as_ref().map(|frame| {
                                                (
                                                    None,
                                                    frame.start
                                                        + hwpunit_to_px(
                                                            nested_table.outer_margin_top as i32,
                                                            self.dpi,
                                                        ),
                                                )
                                            })
                                        })
                                        .or_else(|| {
                                            self.reflow_nested_table_origin(
                                                para,
                                                styles,
                                                nested_table,
                                                &ctrl_area,
                                                hwpunit_to_px(
                                                    nested_table.common.width as i32,
                                                    self.dpi,
                                                ) * self.render_table_width_scale(nested_table),
                                                nested_draw_y,
                                                true,
                                            )
                                            .map(|(x, y)| (Some(x), y))
                                        })
                                }),
                                Self::standalone_table_char_border_fill(
                                    Some(para),
                                    nested_table,
                                    styles,
                                ),
                            );
                            if nested_table.common.treat_as_char
                                && !crate::renderer::cell_vpos_ladder_is_intact(&cell.paragraphs)
                                && crate::renderer::height_measurer::stored_tac_table_host_line_outgrown(
                                    para,
                                    table_h
                                        + hwpunit_to_px(
                                            i32::from(nested_table.outer_margin_top)
                                                + i32::from(nested_table.outer_margin_bottom),
                                            self.dpi,
                                        ),
                                    self.dpi,
                                )
                            {
                                stored_tac_host_outgrown = true;
                            }
                            if let Some(advance) = (!unrestricted_reflow_block && nested_page_origin.is_none())
                                .then(|| {
                                    self.nested_table_flow_advance(
                                        nested_table,
                                        para,
                                        if stored_block_flow {
                                            // This resolved child fragment includes its
                                            // physical padding, just as row reservation
                                            // does. Content-only source cuts are not the
                                            // following paragraph's physical origin.
                                            table_h
                                        } else {
                                            nested_split
                                                .map(|split| split.flow_height)
                                                .unwrap_or(table_h)
                                        },
                                    )
                                })
                                .flatten()
                            {
                                if let Some(x) = float_x {
                                    // [#6787] 나란히 무리는 **가장 높은 표** 만큼만 흐름을
                                    // 전진시키고, 가로만 채워 나간다.
                                    let lane_bottom = cell_float_lane
                                        .map(|(top, _)| (top + advance).max(para_y))
                                        .unwrap_or(nested_y + advance);
                                    cell_float_lanes
                                        [group_index.expect("float lane has a group")] = Some((
                                        nested_y,
                                        x + hwpunit_to_px(
                                            nested_table.common.width.min(i32::MAX as u32) as i32,
                                            self.dpi,
                                        ),
                                    ));
                                    para_y = lane_bottom.max(nested_y + advance);
                                } else if let Some(frame) = stored_float_frame.filter(|frame| {
                                    frame.flow == crate::renderer::float_placement::ParagraphFloatFlow::Exclusion
                                        && matches!(nested_table.common.text_wrap, TextWrap::TopAndBottom)
                                }) {
                                    // [#8686] 인증된 자리차지 표는 본문 흐름에서 빠진 배제 띠다.
                                    // 흐름은 호스트 문단의 글줄로만 전진하고, 띠는 뒤 글줄이
                                    // 겹칠 때만 그 줄을 띠 끝으로 보낸다.
                                    // [hwpx-cowork] upstream 4a9405f981·c9833393d2 를 옮겼다. 한/글 2022(12.0.0.3146
                                    // COM 쪽 그림, HWP·HWPX 같은 결과): 세로 오프셋이 있는 칸 안 동의 표 위 공간에
                                    // 뒤 문단 줄이 앞 줄 바로 아래(22px = 1692HU)로 들어간다 — 앞 줄 779, 뒤 줄 801,
                                    // 표 윗선 834·878px. upstream 의 뒤 정리(9d49c7719e — 저장 프레임이면 모든 흐름
                                    // 종류를 `paragraph_end` 로)는 우리 갈래 구조가 달라 받지 않았다.
                                    cell_float_bands.push(
                                        frame.table_top
                                            - hwpunit_to_px(nested_table.outer_margin_top as i32, self.dpi)
                                            ..frame.occupied_bottom,
                                    );
                                    para_y = frame.paragraph_end(para_y, 0.0);
                                } else {
                                    para_y = stored_float_frame
                                        .filter(|frame| matches!(frame.flow, crate::renderer::float_placement::ParagraphFloatFlow::NextLine))
                                        .map_or(nested_y + advance, |frame| frame.paragraph_end(para_y, 0.0));
                                }
                                // [#5712] TopAndBottom 흐름 표가 커서를 전진시켰다 —
                                // 같은 문단 뒤 TAC 표의 co-anchored 적층 판별 신호.
                                if matches!(nested_table.common.text_wrap, TextWrap::TopAndBottom) {
                                    prior_float_table_stacked = true;
                                }
                            }
                        }
                        has_preceding_text = true;
                    }
                    _ => {}
                }
            }
            if let Some(height) = self.stored_partitioned_picture_fragment_height(
                cell,
                table,
                styles,
                fragment_cut_units,
            ) {
                para_y = inner_area.y + height;
            } else if rendered_top_and_bottom_non_inline && reflow_picture_band.is_some() {
                // [hwpx-cowork] 2026-11-26 R7B: 글을 띠 아래에서 시작했으므로 글 끝이 이미 띠를 넘었다 — 띠를 다시 더하지 않는다.
            } else if rendered_top_and_bottom_non_inline {
                if let Some(advance) = self.cell_picture_host_flow_advance(
                    cell,
                    table,
                    styles,
                    fragment_cut_units,
                    cp_idx,
                ) {
                    para_y = para_y_before_compose + advance;
                } else if let Some((band, _)) = (crate::renderer::para_has_no_stored_line_segs(para)
                    && fragment_cut_units.is_none())
                .then(|| {
                    self.cell_topbottom_stacked_band(
                        para,
                        cell.width,
                        i64::from(crate::renderer::px_to_hwpunit(inner_width, self.dpi)),
                    )
                })
                .flatten()
                {
                    // [hwpx-cowork] 2026-11-26 R8C: 저장 줄 없는 칸 문단의 글줄이 띠에 걸리지 않으면(개체가 글줄 아래에서 시작)
                    // 뒤 문단은 max(글줄 끝, 문단 위 + 띠) — 측정(`empty_object_host_band_with_storage` 의 max 셈)과 같은 자리.
                    // 종전 글줄 끝 + 띠는 앞 간격·글줄만큼 측정보다 아래였다(회귀 W 칸·그림·오프셋 +2000).
                    para_y = para_y.max(para_y_before_compose + band);
                } else {
                    // [hwpx-cowork] 2026-11-10 S1: 칸 밖에서 시작하는 개체는 띠가 없다(측정·원장과 같은 판정).
                    para_y += self.paragraph_top_and_bottom_non_inline_flow_height_within(
                        &source_controls,
                        Some(cell.width),
                    );
                }
            }
            if let Some(end) = host_text_flow_end {
                para_y = para_y.max(end);
            }
            let tac_host_closing_spacing =
                crate::renderer::height_measurer::no_ls_tac_table_host_trailing_spacing_px(
                    para, styles, self.dpi,
                )
                .or_else(|| {
                    stored_tac_host_outgrown.then(|| {
                        crate::renderer::height_measurer::reflowed_tac_table_host_trailing_spacing_px(
                            para, styles, self.dpi,
                        )
                    }).flatten()
                });
            // 실제 TAC 종료 문단에서만 원문 유닛 소유를 조회한다. 일반 글줄마다
            // 셀 전체 유닛을 다시 순회하지 않는다.
            let owns_tac_host_end = tac_host_closing_spacing.is_some()
                && fragment_cut_units.is_none_or(|(start, end)| {
                    self.cell_units(cell, table, styles)
                        .iter()
                        .rposition(|unit| unit.para_idx == cp_idx)
                        .is_some_and(|last| start <= last && last < end)
                });
            // 칸의 마지막 문단에는 뒤에 이을 줄이 없다. 중간 조각에도 종료 간격을
            // 붙이지 않으며 측정·CellUnit과 같은 합성 호스트 결과를 소비한다.
            if let Some(spacing) = tac_host_closing_spacing
                .filter(|_| cp_idx + 1 < cell.paragraphs.len() && owns_tac_host_end)
            {
                para_y = tac_host_end::close(
                    &cell_node.children[paragraph_children_start..],
                    para_y,
                    spacing,
                    source_controls,
                    self.dpi,
                );
            }

            if let Some(bottom) = tac_flow_bottom {
                para_y = para_y.max(bottom);
            }

            // 마지막 인라인 Shape 이후의 남은 텍스트 렌더링 (예: "일")
            if prev_tac_text_pos > 0 {
                let total_text_chars = composed
                    .lines
                    .first()
                    .map(|line| {
                        line.runs
                            .iter()
                            .map(|r| r.text.chars().count())
                            .sum::<usize>()
                    })
                    .unwrap_or(0);
                if prev_tac_text_pos < total_text_chars {
                    let remaining_text: String = composed
                        .lines
                        .first()
                        .map(|line| {
                            let mut chars_so_far = 0usize;
                            let mut result = String::new();
                            for run in &line.runs {
                                for ch in run.text.chars() {
                                    if chars_so_far >= prev_tac_text_pos {
                                        result.push(ch);
                                    }
                                    chars_so_far += 1;
                                }
                            }
                            result
                        })
                        .unwrap_or_default();
                    let remaining_trimmed = remaining_text.trim_end();
                    if !remaining_trimmed.is_empty() {
                        let char_style_id = composed
                            .lines
                            .first()
                            .and_then(|l| l.runs.last())
                            .map(|r| r.char_style_id)
                            .unwrap_or(0);
                        let lang_index = composed
                            .lines
                            .first()
                            .and_then(|l| l.runs.last())
                            .map(|r| r.lang_index)
                            .unwrap_or(0);
                        let ts = resolved_to_text_style(styles, char_style_id, lang_index);
                        // [Task #555] PUA 옛한글 char 은 자모 시퀀스로 변환 후 폭 측정.
                        let remaining_metrics: String = {
                            use super::super::pua_oldhangul::map_pua_old_hangul;
                            remaining_trimmed
                                .chars()
                                .flat_map(|ch| {
                                    if let Some(jamos) = map_pua_old_hangul(ch) {
                                        jamos.iter().copied().collect::<Vec<_>>()
                                    } else {
                                        vec![ch]
                                    }
                                })
                                .collect()
                        };
                        let text_w = estimate_text_width(&remaining_metrics, &ts);
                        let text_baseline = ts.font_size * 0.85;
                        let text_h = ts.font_size * 1.2;
                        // 마지막 Shape 높이 기준으로 텍스트 y 계산
                        let last_shape_h = source_controls
                            .iter()
                            .rev()
                            .find_map(|c| {
                                if let Control::Shape(s) = c {
                                    if s.common().treat_as_char {
                                        Some(hwpunit_to_px(s.common().height as i32, self.dpi))
                                    } else {
                                        None
                                    }
                                } else {
                                    None
                                }
                            })
                            .unwrap_or(0.0);
                        let text_y = para_y_before_compose + (last_shape_h - text_h).max(0.0);
                        let text_node_id = tree.next_id();
                        let text_node = RenderNode::new(
                            text_node_id,
                            RenderNodeType::TextRun(TextRunNode {
                                text: remaining_trimmed.to_string(),
                                style: ts,
                                char_shape_id: Some(char_style_id),
                                para_shape_id: Some(composed.para_style_id),
                                section_index: Some(section_index),
                                para_index: None,
                                char_start: None,
                                cell_context: None,
                                is_para_end: false,
                                is_line_break_end: false,
                                rotation: 0.0,
                                is_vertical: false,
                                char_overlap: None,
                                border_fill_id: 0,
                                baseline: text_baseline,
                                field_marker: FieldMarkerType::None,
                                layout_positions: None,
                                display_text: None,
                            }),
                            BoundingBox::new(inline_x, text_y, text_w, text_h),
                        );
                        cell_node.children.push(text_node);
                    }
                }
            }

            if has_table_ctrl {
                // LINE_SEG vpos 기반으로 para_y 보정.
                // LINE_SEG.line_height에는 중첩 표 높이가 미포함될 수 있으므로
                // layout_table 반환값과 vpos 기반 중 적절한 값을 선택한다.
                let is_last_para = cp_idx + 1 == composed_paras.len();
                // 다음 문단의 vpos가 있으면 그것을 기준으로 para_y 보정
                if !is_last_para {
                    let wrap_successor = collapse_stored_wrap_spacers
                        .then(|| stored_nested_table_wrap_successor(cell, cp_idx))
                        .flatten()
                        .filter(|&idx| {
                            fragment_line_ranges.as_ref().is_none_or(|ranges| {
                                ranges.get(idx).is_some_and(|&(start, end)| start < end)
                            })
                        });
                    if let Some(next_para) =
                        cell.paragraphs.get(wrap_successor.unwrap_or(cp_idx + 1))
                    {
                        if let Some(next_seg) = next_para.line_segs.first() {
                            let next_vpos_y =
                                text_y_start + hwpunit_to_px(next_seg.vertical_pos, self.dpi);
                            // layout_table 기반 para_y와 다음 문단 vpos 중
                            // 더 큰 값 사용 (표가 LINE_SEG보다 클 수 있으므로)
                            // [#6044] 저장 vpos 는 한글 줄 top 이라 spacing_before 가
                            // 이미 들어 있다. 다음 문단이 layout_composed_paragraph 를
                            // 타면 앞 간격이 한 번 더 더해져 중첩 박스 뒤가 +10pt 부풀고
                            // 고정 높이 상자 마지막 줄이 하단 괘선에 잘린다. block 표
                            // 문단은 그 경로를 안 타므로 빼지 않는다.
                            let next_has_block_table = next_para
                                .controls
                                .iter()
                                .any(|c| matches!(c, Control::Table(t) if !t.common.treat_as_char));
                            let next_spacing_before = if next_has_block_table {
                                0.0
                            } else {
                                styles
                                    .para_styles
                                    .get(next_para.para_shape_id as usize)
                                    .map(|s| s.spacing_before)
                                    .unwrap_or(0.0)
                                    .max(0.0)
                            };
                            para_y = para_y.max(next_vpos_y - next_spacing_before);
                        }
                    }
                }
                // [#6776] NO_LS TAC 표 전용 문단은 줄이 없어 표의 아래끝으로
                // 커서를 갱신한다. 이때 앞서 계산한 문단 뒤 간격이 표 높이에
                // 흡수되므로, CellUnit과 같이 표를 모두 그린 뒤 한 번만 더한다.
                // 분할 조각에서는 마지막 원문 유닛을 소유한 조각에만 적용한다.
                if !is_last_para && owns_tac_host_end {
                    para_y += styles
                        .para_styles
                        .get(para.para_shape_id as usize)
                        .map(|style| style.spacing_after)
                        .unwrap_or(0.0);
                }
                // 음수 line_spacing 처리 (중첩 구조에서 para_y 되돌리기)
                if !(is_last_para && enclosing_cell_ctx.is_some()) {
                    if let Some(last_line) = composed.lines.last() {
                        let ls = hwpunit_to_px(last_line.line_spacing, self.dpi);
                        if ls < -0.01 {
                            para_y += ls;
                        }
                    }
                }
            }
            if let Some(height) = self.block_following_host_flow_height(
                cell,
                table,
                styles,
                cp_idx,
                fragment_cut_units,
            ) {
                // 수용한 한 단위는 표 본체와 뒤 공백 글줄을 함께 소유한다.
                // 개체 배치의 반환값으로 이 부모 글줄의 예약을 덮어쓰지 않는다.
                para_y = para_y_before_compose + height;
            }
        }
        self.render_para_border_groups(
            tree,
            composed_paras,
            cell_node,
            styles,
            &inner_area,
            bin_data_content,
            paragraph_background_index,
        );
        *self.para_border_ranges.borrow_mut() = parent_border_ranges;
        self.collect_cell_para_borders.set(parent_border_scope);
        self.border_box_override.set(parent_border_override);
        self.cell_has_square_float.set(prev_cell_square_float);
        self.nested_float_frame.set(prev_nested_float_frame);
    }

    /// 각 셀 레이아웃 (배경, 패딩, 텍스트, 컨트롤, 테두리)
    #[allow(clippy::too_many_arguments)]
    fn layout_table_cells(
        &self,
        tree: &mut PageLayoutContext,
        table_node: &mut RenderNode,
        table: &crate::model::table::Table,
        section_index: usize,
        styles: &ResolvedStyleSet,
        outline_numbering_id: u16,
        col_area: &LayoutRect,
        bin_data_content: &[BinDataContent],
        depth: usize,
        table_meta: Option<(usize, usize)>,
        outer_host_stored_vpos_hu: Option<i32>,
        enclosing_cell_ctx: Option<CellContext>,
        // 셀 내용 주소의 기준 — 펼친 투명 래퍼 단계까지 담는다.
        content_cell_ctx: Option<CellContext>,
        row_col_x: &super::border_rendering::RowColumnGeometry,
        row_y: &[f64],
        independent_col_row_y: Option<&[Vec<f64>]>,
        col_count: usize,
        row_count: usize,
        table_x: f64,
        table_y: f64,
        h_edges: &mut Vec<Vec<Option<super::border_rendering::BorderEdge>>>,
        v_edges: &mut Vec<Vec<Option<super::border_rendering::BorderEdge>>>,
        h_span_covered: &mut [Vec<bool>],
        v_span_covered: &mut [Vec<bool>],
        row_filter: Option<(usize, usize)>,
        repeated_header_rows: &[usize],
        row_y_shift: f64,
        split_y_offset: f64,
        scalar_single_row_continuation: bool,
        single_row_continuation_offset: Option<f64>,
        single_row_fragment: bool,
        single_row_fragment_content_offset: Option<f64>,
        force_source_start_cut: bool,
        replay_terminal_boundary_unit: bool,
        split_terminal: bool,
        clamp_header_negative_para_offset: bool,
        header_or_master_cell: bool,
        inline_table_flow_y_shift: f64,
        nested_non_tac_cell_margin_compat: bool,
        cellzone_diagonal_origin_covered: &[Vec<bool>],
    ) {
        let mut independent_border_nodes: Vec<RenderNode> = Vec::new();
        for (cell_idx, cell) in table.cells.iter().enumerate() {
            let c = cell.col as usize;
            let r = cell.row as usize;
            if c >= col_count || r >= row_count {
                continue;
            }
            // 반복 제목행은 앞쪽에서 소비한 본문이 아니다. 온전한 원본 셀을 새 밴드에 배치한다.
            let row_filter = if repeated_header_rows.contains(&r) {
                None
            } else {
                row_filter
            };

            // 행 범위 필터: 보이는 행에 겹치지 않는 셀은 스킵
            let cell_end_row = (r + cell.row_span as usize).min(row_count);
            if let Some((sr, er)) = row_filter {
                if cell_end_row <= sr || r >= er {
                    continue;
                }
            }
            // 셀 내용과 테두리는 같은 조각의 행 범위를 소유한다. 저장 rowspan의
            // 원래 시작 행을 그대로 쓰면 이어받은 셀의 윗변은 앞 쪽 좌표에 남는다.
            // 반복 제목행은 위에서 필터를 해제했으므로 원래 행 범위를 유지한다.
            let (frame_start_row, frame_end_row) = row_filter
                .map(|(start, end)| (r.max(start), cell_end_row.min(end)))
                .unwrap_or((r, cell_end_row));

            let cell_x = table_x + row_col_x[r][c];
            let cell_col_y = independent_col_row_y.and_then(|col_y| col_y.get(c));
            // row_y는 이미 시프트된 상태이므로 음수일 수 있음 (start_row 이전 행).
            // 독립 셀 높이가 있는 표는 해당 열의 누적 y를 사용한다.
            let raw_cell_y = table_y
                + cell_col_y
                    .and_then(|cy| cy.get(r).copied())
                    .unwrap_or(row_y[r]);
            let cell_y = if let Some((start, _)) = row_filter {
                raw_cell_y.max(table_y + row_y[start])
            } else {
                raw_cell_y
            };
            let end_col = (c + cell.col_span as usize).min(col_count);
            let end_row = (r + cell.row_span as usize).min(row_count);
            let cell_spacing = hwpunit_to_px(i32::from(table.cell_spacing), self.dpi);
            let cell_w = row_col_x.cell_width(r, c, end_col, cell_spacing);
            let frame_cell_w = self
                .paragraph_frame_width_override(cell, table)
                .unwrap_or(cell_w);
            let raw_cell_h = cell_col_y
                .and_then(|cy| {
                    let start = cy.get(r).copied()?;
                    let end = cy.get(end_row).copied()?;
                    Some(end - start)
                })
                .unwrap_or_else(|| row_y[end_row] - row_y[r])
                - cell_spacing;
            let cell_h = if row_filter.is_some() {
                // 클램프된 y에 맞게 높이도 조정
                (raw_cell_h - (cell_y - raw_cell_y)).max(0.0)
            } else {
                raw_cell_h
            };
            let content_cell_y = if row_filter.is_some() {
                cell_y - split_y_offset
            } else {
                cell_y
            };

            // [#4698] 쪽 경계에 걸친 병합(rowspan) 라벨 셀은 한컴이 이미 문단을
            // 쪽별 조각으로 나눠 저장해 두었다(조각 첫 문단의 vpos 가 0 으로 재시작).
            // 종전에는 앞 조각이 셀 문단 전부를 받아 조각 하단을 넘긴 줄이 Cell clip
            // 으로 사라지고, 뒤 조각은 [#1073] 로 통째로 비워져 그 줄이 어느 쪽에도
            // 남지 않았다(kps-ai p65 `시장침해` 4자 소실). 이 조각이 소유하는 문단
            // 범위를 저장 조각 그대로 골라 셀을 잘라 넘긴다.
            let fragment_para_range = row_filter.and_then(|(sr, er)| {
                let straddles = cell.row_span > 1 && (r < sr || cell_end_row > er);
                if !straddles {
                    return None;
                }
                let groups = stored_cell_fragment_groups(cell);
                if groups.len() < 2
                    || groups
                        .iter()
                        .any(|&g| stored_fragment_extent_hu(cell, g) <= 0)
                {
                    return None;
                }
                // 이 조각 위쪽으로 이미 앞 쪽들이 소비한 셀 높이
                let consumed = (cell_y - raw_cell_y).max(0.0);
                let mut used = 0.0f64;
                let mut selected: Option<(usize, usize)> = None;
                for &g in &groups {
                    let h = hwpunit_to_px(stored_fragment_extent_hu(cell, g), self.dpi);
                    match selected {
                        None => {
                            if used + h <= consumed + 0.5 {
                                used += h;
                                continue;
                            }
                            selected = Some(g);
                            used = h;
                        }
                        Some((start, _)) => {
                            if used + h > cell_h + 0.5 {
                                break;
                            }
                            used += h;
                            selected = Some((start, g.1));
                        }
                    }
                }
                selected
            });
            let fragment_cell = fragment_para_range.map(|(start, end)| {
                let mut fragment = cell.clone();
                fragment.paragraphs = cell.paragraphs[start..end].to_vec();
                fragment
            });
            let cell = fragment_cell.as_ref().unwrap_or(cell);

            let reflow_block_flow = (row_filter.is_none() && !single_row_fragment)
                .then(|| self.reflow_block_cell_flow_in_cell(cell, table, styles))
                .flatten();
            let closed_reflow_frame = reflow_block_flow.is_some();
            let cell_id = tree.next_id();
            let mut cell_node = RenderNode::new(
                cell_id,
                RenderNodeType::TableCell(TableCellNode {
                    col: cell.col,
                    row: cell.row,
                    col_span: cell.col_span,
                    row_span: cell.row_span,
                    border_fill_id: cell.border_fill_id,
                    text_direction: cell.text_direction,
                    // 외부 소유 자식은 이미 Cell 밖에 배치된다. 셀 자신의 클립은 유지한다.
                    clip: true,
                    closed_reflow_frame,
                    page_fragment: false,
                    model_cell_index: Some(cell_idx as u32),
                    model_para_range: fragment_para_range,
                    clip_bottom_inset: None,
                }),
                BoundingBox::new(cell_x, cell_y, cell_w, cell_h),
            );

            // 셀 BorderFill 조회
            let border_style = if cell.border_fill_id > 0 {
                let idx = (cell.border_fill_id as usize).saturating_sub(1);
                styles.border_styles.get(idx)
            } else {
                None
            };

            // (a) 셀 배경
            self.render_cell_background(
                tree,
                &mut cell_node,
                border_style,
                cell_x,
                cell_y,
                cell_w,
                cell_h,
                bin_data_content,
            );

            // 셀 패딩 (cell.padding이 0이면 table.padding fallback)
            // [hwpx-cowork] 2026-11-04 '비정상 여백' 가드는 측정과 같이 실제(그린) 칸 높이로 판단한다 — 측정기는
            // 내용이 선언 칸 높이를 넘으면 여백을 줄이지 않고 행을 내용 + 전체 여백으로 키우는데, 그리기는 선언
            // 칸 높이(282)로 판단해 위 여백을 절반(70)으로 줄여 첫 줄을 올려 그렸다(한/글 141 — 수식·표 칸 시험지).
            // 전체 셀도 부분 컷과 같은 원래 물리 행으로 안 여백을 판단한다.
            let (mut pad_left, mut pad_right, pad_top, pad_bottom) =
                self.resolve_stored_nested_cell_padding(cell, table, styles);

            let mut composed_paras: Vec<_> = cell
                .paragraphs
                .iter()
                .map(|p| crate::renderer::composer::compose_paragraph_in_context(p, styles))
                .collect();

            // [Task #1073] 중첩 표 분할 연속 페이지(row_filter sr>0)에서 분할 시작 행보다
            // 먼저 시작한 rowspan 셀(r < sr)은 라벨이 이전 페이지에 이미 렌더됨 → 연속
            // 페이지에선 공란(영역/배경만, 텍스트 미렌더). 외부 표 advance_row_block_cut 의
            // rs>1 라벨 공란 정합. row_filter 는 중첩 표 분할 전용(외부 표는 별도 경로).
            // 저장 조각을 골라 넘긴 셀(#4698)은 이 조각이 소유하는 문단만 담고 있으므로
            // 비우지 않는다 — 비우면 그 문단이 어느 쪽에도 남지 않는다.
            if let Some((sr, _)) = row_filter {
                if sr > 0 && r < sr && fragment_para_range.is_none() {
                    composed_paras.clear();
                }
            }

            // 텍스트 오버플로우 시 좌우 패딩 축소.
            // 1443 셀 안여백 샘플처럼 큰 명시 좌우 여백은 한컴과 같이 보존하되,
            // 기존 문서의 1~4mm급 일반 셀 여백은 종전 오버플로우 방어를 유지한다.
            let preserve_explicit_horizontal_padding = (cell.apply_inner_margin && cell.padding.left.max(cell.padding.right) >= 1700)
                    // 호환 경로가 선택한 작은 saved margin은 일반 overflow
                    // 추정으로 1px까지 다시 줄이지 않는다. #3128의 장문
                    // content-box child는 compat=false이므로 이 보존 대상이 아니다.
                    || (nested_non_tac_cell_margin_compat
                        && cell.padding.left.max(cell.padding.right)
                            > table.padding.left.max(table.padding.right)
                        && cell.padding.left.max(cell.padding.right) < 2500);
            // [hwpx-cowork] Decide the saved-row policy before any overflow
            // fallback can change the width that authenticated that row.
            let authored_inner_width = crate::renderer::composer::cell_inner_text_width(
                frame_cell_w, pad_left, pad_right, self.dpi,
            );
            let composition_wrap = cell.composition_line_wrap(
                crate::renderer::px_to_hwpunit(authored_inner_width, self.dpi),
            );
            let (new_pl, new_pr) = self.shrink_cell_padding_for_overflow(
                pad_left,
                pad_right,
                cell_w,
                (cell_h - pad_top - pad_bottom).max(0.0),
                &composed_paras,
                &cell.paragraphs,
                styles,
                preserve_explicit_horizontal_padding,
                composition_wrap == crate::model::table::CELL_LINE_WRAP_SQUEEZE,
            );
            pad_left = new_pl;
            pad_right = new_pr;

            let inner_x = cell_x + pad_left;
            let inner_width = crate::renderer::composer::cell_inner_text_width(
                frame_cell_w,
                pad_left,
                pad_right,
                self.dpi,
            );
            let inner_height = (cell_h - pad_top - pad_bottom).max(0.0);

            // [Task #671] line_segs 비어 있는 셀 paragraph 의 단일 ComposedLine 압축
            // 결과를 셀 가용 너비 (inner_width) 에 맞춰 다중 ComposedLine 으로 재분할.
            // 한컴이 PARA_LINE_SEG 를 인코딩하지 않은 케이스 (samples/계획서.hwp) 의
            // 줄겹침 시각 결함 정정. 정상 line_segs 인코딩된 paragraph 는 무영향.
            for (cpi, para) in cell.paragraphs.iter().enumerate() {
                if let Some(comp) = composed_paras.get_mut(cpi) {
                    if cell.text_direction == 0 {
                        crate::renderer::composer::recompose_cell_lines_with_nested_tables(
                            comp,
                            para,
                            inner_width,
                            composition_wrap,
                            styles,
                            self.dpi,
                            self.profile.get().stored_geometry_policy(),
                            self.profile.get().native_hwp5_layout(),
                            &self.single_line_overflow_cache,
                            |nested| self.nested_table_body_height(nested, styles),
                        );
                    } else {
                        crate::renderer::composer::recompose_cell_lines_in_frame(
                            comp,
                            para,
                            crate::renderer::composer::ParagraphBox::content_width_px(
                                inner_width,
                                self.dpi,
                            ),
                            styles,
                            self.dpi,
                            self.profile.get().stored_geometry_policy(),
                        );
                    }
                }
            }

            // AutoNumber(Page) 치환: 셀 내 쪽번호 필드를 현재 페이지 번호로 변환
            let current_pn = self.current_page_number.get();
            if current_pn > 0 {
                for (cpi, para) in cell.paragraphs.iter().enumerate() {
                    if para.controls.iter().any(|c| {
                        matches!(c, Control::AutoNumber(an)
                            if an.number_type == crate::model::control::AutoNumberType::Page)
                    }) {
                        if let Some(comp) = composed_paras.get_mut(cpi) {
                            self.substitute_page_auto_numbers_in_composed(para, comp, current_pn);
                        }
                    }
                }
            }

            // AutoNumber(TotalPage) 치환: 셀 내 총쪽수 필드를 문서 전체 쪽수로 변환.
            // exam_eng.hwp 같은 시험지의 꼬리말 쪽번호 상자는 현재쪽/총쪽수 두 atno를
            // 같은 셀 안에 서로 다른 문단으로 둔다 — Page만 치환하면 총쪽수 자리에도
            // 현재 쪽번호가 그려진다 (Task: 꼬리말 총쪽수 필드 미치환 버그).
            let total_pages = self.total_pages.get();
            if total_pages > 0 {
                for (cpi, para) in cell.paragraphs.iter().enumerate() {
                    if para.controls.iter().any(|c| {
                        matches!(c, Control::AutoNumber(an)
                            if an.number_type == crate::model::control::AutoNumberType::TotalPage)
                    }) {
                        if let Some(comp) = composed_paras.get_mut(cpi) {
                            self.substitute_total_page_auto_numbers_in_composed(
                                para,
                                comp,
                                total_pages,
                            );
                        }
                    }
                }
            }

            // 인라인 이미지/도형 최대 높이
            let mut max_inline_height: f64 = 0.0;

            // 수직 정렬용 콘텐츠 높이
            // (A) composed 기반: LINE_SEG line_height 합산 + 비인라인 도형/그림
            // [hwpx-cowork] 완성한 표 앵커의 내용 높이는 조각용 유닛 합으로 다시 재지 않는다.
            let block_content_height = reflow_block_flow
                .as_ref()
                .filter(|_| {
                    cell.text_direction == 0
                        && cell.paragraphs.iter().any(
                            crate::renderer::float_placement::empty_block_host_owns_cell_metrics,
                        )
                })
                .map(|flow| flow.bottom);
            let total_content_height = block_content_height.unwrap_or_else(|| {
                let mut text_height: f64 = self.calc_composed_paras_content_height(
                    &composed_paras,
                    &cell.paragraphs,
                    styles,
                );
                // [hwpx-cowork] upstream v0.9.2 #9412: 그림 띠 아래 빈 앵커 줄은 문단 글자 크기의
                // 줄이다(행 높이 측정 `unstored_multi_flow_picture_cell` 과 같은 판정). 400HU 자리
                // 줄로 세면 가운데 정렬이 그 차이의 절반만큼 그림을 내린다.
                if crate::renderer::float_placement::unstored_multi_flow_picture_cell(table, cell) {
                    if let Some(anchor) = crate::renderer::float_placement::unstored_anchor_line_px(
                        &cell.paragraphs[0],
                        styles,
                    ) {
                        text_height = text_height.max(anchor);
                    }
                }
                for para in &cell.paragraphs {
                    // [hwpx-cowork] 2026-11-10 S1: 칸 밖에서 시작하는 개체는 띠가 없다(`cell_float_starts_beyond_cell`).
                    text_height += self.paragraph_top_and_bottom_non_inline_flow_height_within(
                        &para.controls,
                        Some(cell.width),
                    );
                    for ctrl in &para.controls {
                        match ctrl {
                            Control::Picture(pic) => {
                                let pic_h = hwpunit_to_px(pic.common.height as i32, self.dpi);
                                if pic.common.treat_as_char {
                                    if pic_h > max_inline_height {
                                        max_inline_height = pic_h;
                                    }
                                }
                            }
                            Control::Shape(shape) => {
                                let shape_h = hwpunit_to_px(shape.common().height as i32, self.dpi);
                                if shape.common().treat_as_char {
                                    if shape_h > max_inline_height {
                                        max_inline_height = shape_h;
                                    }
                                }
                            }
                            Control::Equation(eq) => {
                                let eq_h = hwpunit_to_px(
                                    crate::renderer::equation::flow_height_hwp(eq) as i32,
                                    self.dpi,
                                );
                                if eq.common.treat_as_char {
                                    if eq_h > max_inline_height {
                                        max_inline_height = eq_h;
                                    }
                                } else if !crate::renderer::float_placement::cell_flow_object_common(
                                    ctrl,
                                )
                                .is_some_and(|common| {
                                    matches!(common.text_wrap, TextWrap::TopAndBottom)
                                }) {
                                    // [hwpx-cowork] 2026-11-10 S1: 자리차지 수식은 위 문단 띠 합에 이미 들었다.
                                    text_height += eq_h;
                                }
                            }
                            // [Task #1658] 중첩 표 높이를 composed(text_height)에 가산하지 않는다.
                            // 가산하면 stored vpos(last_seg_end, nested 포함) 및 아래 nested_bottom
                            // 과 double-count 되어 total_content_height 가 ~2× 과대 → Center/Bottom
                            // offset≈0 → 상단정렬(valign over-count, kkyu8925 제보). 중첩 표 기여는
                            // final max 의 vpos_height(B)·nested_bottom 이 담당하며, composed 의
                            // line_height 가 중첩을 반영하는 케이스는 composed 가, 미반영(과소)
                            // 케이스는 nested_bottom 이 max 로 보정한다(#44 under-count 가드 보존).
                            Control::Table(_) => {}
                            _ => {}
                        }
                    }
                }
                let composed_height = text_height.max(max_inline_height);

                // (B) vpos 기반: 마지막 문단의 vpos_end + 중첩 표 보정
                // LINE_SEG lh에 중첩 표 높이가 미반영된 경우를 보정
                // [#7344] 문단 앵커가 끊긴 사다리(둘째 이후 문단의 첫 줄 vpos=0 등)는 배치가
                // 순차 적층으로 그린다(`cell_vpos_ladder_is_intact`, 아래 저장 흐름 신뢰와 같은
                // 규약). 그런 사다리의 마지막 vpos 로 정렬 높이를 잡으면 그려지지 않는 줄
                // 높이만큼 가운데 정렬이 위로 쏠린다(36312980 `내용` 칸: p1·p2 vpos=0,
                // p3 vpos=7040 → 정렬 높이 108.5px, 실제 적층 85.1px).
                let vpos_height = if cell.paragraphs.len() > 1
                    && crate::renderer::cell_vpos_ladder_is_intact(&cell.paragraphs)
                {
                    let last_para = cell.paragraphs.last().unwrap();
                    if let Some(seg) = last_para.line_segs.last() {
                        let mut last_end = seg.vertical_pos.saturating_add(seg.line_height);
                        // 마지막 문단에 중첩 표가 있고 lh가 표 높이보다 작으면 보정
                        // [#6697 후속] 마지막 문단의 문단 기준 어울림 표는 리드만큼 더
                        // 내려가 그려진다 — `nested_bottom` 과 같은 조건으로 싣는다.
                        let mut lead_px = 0.0;
                        for ctrl in &last_para.controls {
                            if let Control::Table(t) = ctrl {
                                let table_h = t.common.height as i32;
                                if table_h > seg.line_height {
                                    last_end += table_h - seg.line_height;
                                }
                                lead_px += para_relative_float_table_lead(t, self.dpi);
                            }
                        }
                        hwpunit_to_px(last_end, self.dpi) + lead_px
                    } else {
                        0.0
                    }
                } else {
                    0.0
                };

                let nested_bottom = self.calc_nested_controls_bottom_height(
                    &composed_paras,
                    &cell.paragraphs,
                    styles,
                );
                let wrap_object_bottom =
                    self.calc_cell_wrap_objects_bottom_height(&cell.paragraphs, styles);
                if cell.paragraphs.iter().any(|para| {
                    para.controls
                        .iter()
                        .any(|control| matches!(control, Control::Table(_)))
                }) && cell
                    .paragraphs
                    .iter()
                    .all(crate::renderer::para_has_no_stored_line_segs)
                {
                    // NO_LS text and nested objects share the unit occupancy used
                    // by measurement and cuts (#7418). Synthetic vpos is not
                    // a saved extent; do not rebuild a separate nested sum.
                    self.cell_units_content_height(cell, table, styles)
                        .max(wrap_object_bottom)
                } else {
                    composed_height
                        .max(vpos_height)
                        .max(nested_bottom)
                        .max(wrap_object_bottom)
                }
            });

            // 이 표 자신은 `nested_split`을 받지 않아도, 현재 표가 부모 1×1
            // RowBreak continuation의 남은 viewport 안에서 호출될 수 있다. 이때 큰
            // 하위 셀은 부모 Cell clip에 의해 위나 아래가 잘린다. 원래 Center/Bottom
            // 정렬을 유지하면 잘린 반대쪽의 보이지 않는 공간을 기준으로 본문이 다시
            // 밀린다. 특히 위쪽만 잘린 p11에서는 앞 쪽에 이미 그린 문단군을 다시
            // 현재 페이지로 끌어내려 중복했다(42065). `col_area`는 호출자가 넘긴
            // 물리 viewport이므로, 그와 교차하면서 한쪽이라도 벗어난 중첩 셀만
            // Top으로 수렴시킨다. 다만 p11처럼 호출자가 전한 `col_area`가 직전
            // 조각까지 포함할 수 있으므로, 실제 페이지 viewport에서도 같은 판정을
            // 한다. 일반 완전 셀 및 최상위 표(depth=0)는 영향이 없다.
            // [#4068] 실제 클립은 page bbox 다(위 주석 참조). 호출자가 넘긴
            // `col_area` 가 직전 조각까지 포함해 낡아 있으면, 페이지 안에 **온전히**
            // 들어간 중첩 셀까지 "잘렸다"고 오판해 선언된 Center/Bottom 을 Top 으로
            // 무너뜨린다. 그러면 칸 내용이 정렬 몫만큼 위로 붙는다.
            //
            //   hwpx_sample2 19쪽 중첩 표(1행2열, 선언 valign=Center)
            //     셀 961.80..1063.40 · page bbox 0.00..1122.50  → 안 잘린다
            //     그런데 parentvp=true 로 Top 강제 → 글자가 정렬 몫 1.88px 위로
            //
            // 안 잘린 칸은 잘림 수렴의 대상이 아니다. 아래 `cell_clipped_by_page_viewport`
            // 는 종전대로 남아 **진짜** 페이지 잘림을 계속 Top 으로 수렴시킨다.
            let page_bbox = tree.page_bbox();
            let page_view_top = page_bbox.y;
            let page_view_bottom = page_bbox.y + page_bbox.height;
            let cell_fits_inside_page_viewport =
                cell_y >= page_view_top - 0.5 && cell_y + cell_h <= page_view_bottom + 0.5;
            let parent_view_top = col_area.y;
            let parent_view_bottom = col_area.y + col_area.height;
            let cell_intersects_parent_viewport =
                cell_y < parent_view_bottom - 0.5 && cell_y + cell_h > parent_view_top + 0.5;
            let cell_clipped_by_parent_viewport = depth > 0
                && !table.common.treat_as_char
                && col_area.height > 0.5
                && !cell_fits_inside_page_viewport
                && cell_intersects_parent_viewport
                && (cell_y < parent_view_top - 0.5 || cell_y + cell_h > parent_view_bottom + 0.5);
            // nested continuation은 부모 `col_area`가 이전 페이지의 logical
            // viewport를 포함한 채 호출될 수 있다. 렌더 트리의 page bbox는 실제
            // SVG/Canvas clip이므로, 그 밖으로 나간 셀은 그 logical viewport 안에
            // 있더라도 Center/Bottom 기준으로 배치하면 안 된다.
            let cell_intersects_page_viewport =
                cell_y < page_view_bottom - 0.5 && cell_y + cell_h > page_view_top + 0.5;
            let cell_clipped_by_page_viewport = depth > 0
                && !table.common.treat_as_char
                && cell_intersects_page_viewport
                && (cell_y < page_view_top - 0.5 || cell_y + cell_h > page_view_bottom + 0.5);
            // 위쪽 continuation에서는 source의 첫 가시 줄이 page clip 직전까지
            // 내려와 있다. Top을 셀의 논리 원점에 그대로 맞추면 그 줄의 잉크가
            // clip 바로 위에서 잘리고 다음 줄부터 나타난다(42065 p11: PDF의
            // "행하여야 하며 …"가 사라지고 "제50조의4"부터 시작). 첫 *유효*
            // 저장 줄의 물리 line-height만큼 예약해 그 줄을 clip 안으로 되돌린다.
            // HWP는 표 안의 빈 anchor line을 line_height=0으로 먼저 저장할 수 있어
            // 단순 first()를 쓰면 이 보정이 무효가 된다. 아래쪽 잘림이나 정상 완전
            // 셀에는 적용하지 않는다.
            let upper_page_clip_line_reservation =
                if cell_clipped_by_page_viewport && cell_y < page_view_top - 0.5 {
                    cell.paragraphs
                        .iter()
                        .flat_map(|para| para.line_segs.iter())
                        .find(|seg| seg.line_height > 0)
                        .map(|seg| hwpunit_to_px(seg.line_height, self.dpi))
                        .unwrap_or(0.0)
                } else {
                    0.0
                };
            // Task #347: HWP는 LineSeg.vertical_pos에 첫 줄의 절대 위치(셀 내부 컨텐츠 상단부터)
            // 를 기록한다. 다만 이 값을 모든 vertical_align에 곧바로 적용하면 Center/Bottom
            // 지정 셀도 Top처럼 배치된다. vpos 앵커링은 Top 셀의 세부 줄 위치 보정으로만
            // 사용하고, Center/Bottom은 전체 콘텐츠 높이 기반의 기존 정렬 계산을 유지한다.
            // 단, line_segs가 비어있는 Top 케이스는 기존 폴백 유지.
            // [Task #362] 셀 안에 nested table 이 있는 경우 vpos 적용 제외.
            // nested table 케이스에서 LineSeg.vpos 가 셀 콘텐츠 시작 오프셋 의미가 아니라
            // 셀 안의 누적 위치로 사용되어, vpos 를 추가하면 콘텐츠가 표 높이를 초과하여 클립 발생.
            // (kps-ai p56 case: 외부 셀 vpos=2000HU 가 추가되어 19.5px 클립.)
            let has_nested_table = cell
                .paragraphs
                .iter()
                .any(|p| p.controls.iter().any(|c| matches!(c, Control::Table(_))));
            // HWPX block-TAC 셀의 nested table은 예외다. 이 형상은 모든 문단의
            // 연속된 LineSeg.vpos가 셀 기준 좌표를 보존하며, 이를 무시하면
            // Center 정렬의 순차 flow가 누적되어 실제로 fit하는 하위 표가 다음
            // 쪽으로 clip된다 (#3820 production HWPX p144). 아래의 stored-flow
            // 신뢰 조건(연속 anchor, extent, 비-flow 객체)을 통과한 경우에만 허용해
            // Task #362의 일반 nested-table 누적-vpos 차단은 유지한다.
            let hwpx_noninline_tac_nested_stored_flow = self.profile.get().hwpx_stored_layout()
                && table.common.treat_as_char
                && !table.common.flow_with_text
                && matches!(table.layout_page_break(), TablePageBreak::None)
                && has_nested_table;
            let first_line_vpos = cell
                .paragraphs
                .first()
                .and_then(|p| p.line_segs.first())
                .map(|ls| hwpunit_to_px(ls.vertical_pos, self.dpi));
            // [Task #2211] 저장 LINE_SEG 흐름 extent(각 seg 의 vpos+lh 최댓값)가
            // 자체 스택 합(total_content_height)보다 작으면 — 예: 악보 셀처럼
            // 빈 앵커 줄이 TopAndBottom 그림 높이에 흡수된 문서 — 한컴 저장
            // 지오메트리를 신뢰한다: 정렬 기준 콘텐츠 높이를 저장 extent 로
            // 바꾸고, 문단 배치도 저장 vpos 스냅을 강제한다 (한컴 실측:
            // 가사 top = 셀 top + pad + 센터 오프셋(저장 extent 기준) + vpos).
            let all_paras_have_segs = !cell.paragraphs.is_empty()
                && cell.paragraphs.iter().all(|p| !p.line_segs.is_empty());
            let (raw_stored_flow_extent, raw_stored_flow_line_sum) = if all_paras_have_segs {
                cell.paragraphs
                    .iter()
                    .flat_map(|p| {
                        p.line_segs
                            .iter()
                            .enumerate()
                            .map(move |(idx, s)| (p, idx, s))
                    })
                    .filter(|(_, _, s)| s.vertical_pos >= 0 && s.line_height > 0)
                    .map(|(p, idx, s)| {
                        (
                            hwpunit_to_px(s.vertical_pos.saturating_add(s.line_height), self.dpi),
                            if crate::renderer::height_measurer::stored_seg_is_row_fragment(p, idx)
                            {
                                0.0
                            } else {
                                hwpunit_to_px(s.line_height, self.dpi)
                            },
                        )
                    })
                    .fold((0.0f64, 0.0f64), |(ext, sum), (e, h)| (ext.max(e), sum + h))
            } else {
                (0.0, 0.0)
            };
            // [#5601] 중첩 표를 품은 셀도, **재조판 스택은 셀 안높이를 넘치는데
            // 저장 사다리는 담기는** 잘림 구조에서는 저장 흐름 후보로 연다. 00451
            // (협약서 1×1 tac 상자 안에 안내 표): 재조판이 줄간격을 +23px 부풀려
            // 마지막 줄 "“을” : (인)" 이 셀 clip 밖(845.4 > 843.2)으로 나가 소실
            // — 한글 2024 PDF·저장 사다리 실측은 그 줄을 셀 안(825.3)에 담는다.
            // Task #362 의 반증(kps-ai p56: vpos 를 쓰면 +19.5px 클립)은 잘림
            // 방향이 반대(재조판은 담기고 vpos 가 넘침)라 이 판별자에 안 걸린다.
            let nested_stored_profile = self.profile.get().hwp5_stored_pagination_layout()
                || (self.profile.get().hwpx_stored_layout()
                    && !self.profile.get().session_edited()
                    && cell.paragraphs.iter().all(|para| {
                        !para.stored_text_partition_is_dirty()
                            && !para.cell_format_vpos_dirty
                            && !para.line_segs.is_empty()
                            && para.line_segs.iter().all(|seg| {
                                seg.tag
                                    & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
                                    == 0
                            })
                    }));
            let nested_stored_overflow_rescue = has_nested_table
                && table.common.treat_as_char
                && nested_stored_profile
                && raw_stored_flow_extent > 0.0
                && raw_stored_flow_extent <= inner_height + 0.5;
            let saved_picture_extent =
                crate::renderer::float_placement::stored_cell_flow_picture_extent_hu(
                    &cell.paragraphs,
                    nested_stored_profile && !self.profile.get().session_edited(),
                )
                .map(|hu| hwpunit_to_px(hu, self.dpi))
                .unwrap_or(0.0);
            let raw_stored_flow_extent = raw_stored_flow_extent.max(saved_picture_extent);
            let single_column_flow = self.stored_single_column_cell_flow(&cell.paragraphs);
            let (stored_flow_extent, stored_flow_line_sum) = if let Some(flow) = &single_column_flow
            {
                let extent = hwpunit_to_px(flow.content_end_hu, self.dpi);
                (extent, extent)
            } else if !has_nested_table
                || hwpx_noninline_tac_nested_stored_flow
                || nested_stored_overflow_rescue
            {
                (raw_stored_flow_extent, raw_stored_flow_line_sum)
            } else {
                (0.0, 0.0)
            };
            // Square/중첩 표 등 비-flow 개체의 시각 bottom 은 저장 LINE_SEG 흐름에
            // 포함되지 않으므로(#1486 p19 Square 그림), 그런 개체가 저장 extent 를
            // 넘는 셀은 저장 흐름 신뢰 대상이 아니다.
            //
            // [#6912] TopAndBottom flow 개체도 여기 넣는다. 종전 계약은 "TopAndBottom
            // 은 저장 vpos 에 흡수된다(악보 셀)" 였는데, 흡수는 **결과이지 전제가
            // 아니다** — 흡수했으면 `저장 extent ≥ 개체 띠` 라 아래 비교가 그대로
            // 통과해 악보 셀 계약이 유지되고, 흡수하지 않았으면 띠가 extent 를
            // 크게 넘어 신뢰를 접는다. 곧 이 `max` 는 흡수 여부를 스스로 판정한다.
            // (`calc_non_inline_controls_flow_height` 는 문단별 띠의 **합**이다 — 흡수한
            // 셀은 문단마다 vpos 가 자기 띠를 지나 있어 저장 extent 가 그 합 이상이다.)
            //
            // 156564340 4쪽: 세로 가운데 정렬 칸의 앵커 줄 `vertpos=0`(흡수 안 함)인데
            // 개체 띠는 854.4px 다. 종전에는 저장 extent 13.33px 를 콘텐츠 높이로
            // 믿어 빈 줄이 (854.4 − 13.33)/2 = 420.5px 내려가고, `vertRelTo=PARA` 인
            // 개체가 그 줄을 따라가 칸·쪽 밖으로 나갔다. 한/글 자신의 저장값은 그 띠를
            // 행 높이에 넣는다 — `tbl sz height 64362` = 63356(개체) + 724(vertOffset)
            // + 282(`tc cellSz height` = cellMargin top+bottom, 곧 글 내용 높이 0).
            let non_flow_object_extent = self
                .calc_nested_controls_bottom_height(&composed_paras, &cell.paragraphs, styles)
                .max(self.calc_cell_wrap_objects_bottom_height(&cell.paragraphs, styles))
                .max(self.calc_non_inline_controls_flow_height(&cell.paragraphs));
            // [#2148 #2279] 저장 vpos 흐름이 물리적으로 줄들을 담지 못하는 퇴화
            // 형상(다문단 전부 vpos=0 등, 36399374 pi=79 병합 셀: extent 35px vs
            // 줄높이 합 260px)은 신뢰 대상이 아니다 — 전 문단이 셀 상단 한 y 에
            // 겹쳐 그려진다(한글은 fresh 재적층). 음수 line_spacing 누적 보정용
            // 정상 vpos 스냅(조직도형·악보 셀)은 extent ≈ 줄높이 합이므로 0.5
            // 비율 가드에 걸리지 않는다.
            // 위 비율 가드는 문단이 2개인 셀에서 경계에 정확히 걸려 통과한다
            // (전 문단 vpos=0, lh 동일 → extent = 줄높이합/2). 그래서 문단 단위
            // 앵커 유무를 직접 본다: 둘째 이후 문단의 first seg vpos == 0 은
            // "앵커 없음" 센티널이므로, 그런 문단이 있으면 저장 흐름은 문단 위치를
            // 구분해 담고 있지 않다. 이때 extent 를 콘텐츠 높이로 받아들이면 세로
            // 정렬 오프셋과 담을 줄 수가 1줄분으로 굳어 뒤 문단이 셀 밖으로 밀려
            // 잘리거나 아예 렌더되지 않는다. 배치 쪽 first_seg_vpos_is_anchor 와
            // 같은 규약을 측정에도 적용한다.
            let stored_flow_has_para_anchors = single_column_flow.is_some()
                || crate::renderer::cell_vpos_ladder_is_intact(&cell.paragraphs);
            // 재정렬 요청의 저장 줄은 재구성한 셀 높이를 다시 축소할 근거가 아니다.
            // 같은 인증된 그림 프레임을 높이뿐 아니라 온전한 셀의 정렬도 소비한다.
            // 본문 직속 비-TAC라는 이유로 이 원본 점유를 재조판 스택으로 덮지 않는다.
            let stored_flow_shape_is_trusted = !self.profile.get().hwp3_external_realign()
                && (depth > 0 || table.common.treat_as_char || saved_picture_extent > 0.0)
                && stored_flow_extent > 0.0
                && non_flow_object_extent <= stored_flow_extent + 0.5
                // [#6896] TopAndBottom도 빈 anchor 한 줄만 저장된 경우에는
                // 개체 높이를 품지 않는다. 실제 flow band가 저장 extent보다
                // 크면 composed 높이를 유지해 가운데 정렬의 아래쪽 이탈을 막는다.
                && self.calc_non_inline_controls_flow_height(&cell.paragraphs)
                    <= stored_flow_extent + 0.5
                && stored_flow_extent + 0.5 >= 0.5 * stored_flow_line_sum
                && stored_flow_has_para_anchors;
            // 일반 셀은 저장 extent가 자체 측정값보다 실제로 압축된 경우에만
            // anchor를 신뢰한다. 다만 위의 좁은 HWPX block-TAC nested-table 형상은
            // extent와 자체 측정값이 같아도 문단별 vpos가 하위 표의 실제 위치를
            // 담고 있다. 이 경우에는 total height는 변하지 않지만 순차 배치만
            // 저장 anchor로 복원해야 한다 (#3820 p144).
            // [#5601] HWP/HWPX TAC 표의 중첩-표 셀에서, 저장 앵커 흐름이 셀
            // 안높이에 담기고 비-flow 개체도 그 안이면(모든 문단 앵커 유효),
            // extent==total 이어도 저장 앵커 배치를 신뢰한다 — 재조판 배치는
            // 줄간격을 부풀려(00451: +23px) 마지막 줄이 셀 clip 밖으로 나가는데
            // 측정 total 은 정합(753.7)이라 압축 조건으로는 못 잡는다. Task #362
            // 의 반증(kps-ai p56: 누적 vpos 가 셀을 넘쳐 클립)은 extent 가
            // inner 를 넘어 이 판별자(ext ≤ inner)에 안 걸린다.
            let tac_nested_stored_anchor_fits = has_nested_table
                && table.common.treat_as_char
                && nested_stored_profile
                && stored_flow_extent > 0.0
                && stored_flow_extent <= inner_height + 0.5;
            let stored_inline_frame = (row_filter.is_none() && !single_row_fragment)
                .then(|| self.stored_inline_content_frame(cell, table))
                .flatten();
            let trust_stored_cell_flow = stored_inline_frame.is_some()
                || (stored_flow_shape_is_trusted
                    && (stored_flow_extent + 0.5 < total_content_height
                        || (hwpx_noninline_tac_nested_stored_flow
                            && (stored_flow_extent - total_content_height).abs() <= 0.5)
                        || tac_nested_stored_anchor_fits));
            let total_content_height = if let Some(frame) = stored_inline_frame {
                hwpunit_to_px(frame.content_height_hu, self.dpi)
            } else if trust_stored_cell_flow {
                stored_flow_extent
            } else {
                total_content_height
            };
            let stored_empty_picture_frame = (row_filter.is_none() && !single_row_fragment)
                .then(|| self.stored_empty_picture_cell_frame(cell, table))
                .flatten()
                .filter(|frame| {
                    hwpunit_to_px(frame.content_height_hu, self.dpi) <= inner_height + 0.5
                });
            let total_content_height = stored_empty_picture_frame
                .map(|frame| hwpunit_to_px(frame.content_height_hu, self.dpi))
                .unwrap_or(total_content_height);
            // 행 범위의 아래쪽이 잘려도 전체 내용이 현재 셀 상자에 들어가면
            // 그 상자를 기준으로 선언된 가운데/아래 정렬을 유지한다. 짧은 병합
            // 라벨도 뒤쪽 행을 소유할 수 있으므로 행 컷만으로 내용 잘림을 추정하지 않는다.
            // 위쪽 이어받기는 이미 소비한 내용을 되돌리지 않도록 Top을 유지한다.
            // 내용이 현재 안 높이를 넘는 아래쪽 조각과 실제 viewport 잘림도 그대로다.
            let selected_source_frame_owns_alignment = fragment_para_range.is_some()
                && self.profile.get().hwp5_stored_pagination_layout()
                && !self.profile.get().session_edited()
                && !self
                    .render_normalization
                    .borrow()
                    .cell_frame_reflowed(table, cell)
                && !cell.dirty_flag
                && cell.paragraphs.iter().all(|paragraph| {
                    !paragraph.stored_text_partition_is_dirty()
                        && !paragraph.cell_format_vpos_dirty
                        && paragraph.controls.is_empty()
                        && !paragraph.line_segs.is_empty()
                        && paragraph.line_segs.iter().all(|line| {
                            line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
                                == 0
                                && line.vertical_pos >= 0
                                && line.line_height > 0
                        })
                })
                && cell
                    .paragraphs
                    .iter()
                    .flat_map(|paragraph| &paragraph.line_segs)
                    .any(|line| line.vertical_pos > 0);
            let cell_clipped_by_row_filter = row_filter.is_some_and(|(sr, er)| {
                let cell_end_row = (r + cell.row_span as usize).min(row_count);
                // 이미 선택한 원본 문단 조각은 앞쪽 내용을 다시 그리지 않는다.
                // 남은 조각이 이 상자에 온전히 들어가면 원래 정렬도 그 조각이 소유한다.
                (r < sr && !selected_source_frame_owns_alignment)
                    || (cell_end_row > er && total_content_height > inner_height)
            });
            let effective_valign = if cell_clipped_by_row_filter
                || scalar_single_row_continuation
                || cell_clipped_by_parent_viewport
                || cell_clipped_by_page_viewport
            {
                VerticalAlign::Top
            } else {
                cell.vertical_align
            };
            let use_top_vpos_anchor = matches!(effective_valign, VerticalAlign::Top);
            // [#6630] 세로 가운데/아래 셀: 첫 문단의 위 여백(저장 vpos 상한)이 내용 높이에 없어
            // 정렬이 그만큼 위로 쏠린다 — 정렬 계산에만 넣는다. Top 셀은 text_y_start 가 저장
            // vpos 를 품고, 저장 흐름을 믿는 셀은 stored_flow_extent 가 그 값을 품는다.
            let first_para_lead =
                if use_top_vpos_anchor || trust_stored_cell_flow || has_nested_table {
                    0.0
                } else {
                    cell.paragraphs
                        .first()
                        .map(|p| {
                            let sb = styles
                                .para_styles
                                .get(p.para_shape_id as usize)
                                .map(|s| s.spacing_before)
                                .unwrap_or(0.0);
                            crate::renderer::cell_first_para_stored_lead(p, sb, self.dpi)
                        })
                        .unwrap_or(0.0)
                };
            // [#6569] `first_para_lead`(#6630)를 정렬 공간에서 빼는 것은 **재조판 스택이
            // 그 여백을 아직 안 품었을 때만** 옳다. 정렬은 결국 *그려지는* 범위를 가운데에
            // 두는 일이고, 그려지는 범위는 `total_content_height` 가 lead 를 이미 담았는지에
            // 따라 달라진다. 그 답은 저장 사다리가 준다 — extent 는 셀 내용 상단부터 마지막
            // 줄 바닥까지라 **첫 줄의 vpos 를 이미 포함**한다.
            //
            //   156678235 1쪽 제목 칸  ext 78.13 == content 78.13        → 스택이 품었다
            //   #6630 exam_eng 머리 칸 ext 45.37 vs content 37.80 (차 = lead) → 스택이 뺐다
            //
            // 앞의 칸에서 lead 를 빼면 글이 `lead/2`(3.33px) 만큼 위로 쏠린다. 한/글 2024
            // 실측: 제목 글자 상단 = 셀 상단 + 23.57px = pad 1.88 + (inner−content)/2 14.56
            // + vpos 6.67 + 0.48. 뒤의 칸은 종전대로 빼야 맞는다(#6630 계약).
            let stack_already_holds_lead = first_para_lead > 0.0
                && stored_flow_extent > 0.0
                && (stored_flow_extent - total_content_height).abs() <= 0.5;
            let align_lead = if stack_already_holds_lead {
                0.0
            } else {
                first_para_lead
            };
            let text_y_holds_first_vpos = use_top_vpos_anchor
                && !has_nested_table
                // 어울림 줄의 첫 여백은 글줄이 소비한다. 셀 원점에 더하면
                // 그 셀에 붙은 개체도 같은 여백만큼 다시 내려간다.
                && !cell
                    .paragraphs
                    .first()
                    .is_some_and(|para| para.layout_float_band)
                && first_line_vpos.filter(|&v| v > 0.0).is_some();
            let text_y_start = if text_y_holds_first_vpos {
                // vpos는 셀 컨텐츠 상단(=cell_y+pad_top)으로부터의 첫 줄 top y 오프셋
                content_cell_y + pad_top + first_line_vpos.unwrap()
            } else {
                match effective_valign {
                    VerticalAlign::Top => content_cell_y + pad_top,
                    VerticalAlign::Center => {
                        let mechanical_offset =
                            (inner_height - total_content_height - align_lead).max(0.0) / 2.0;
                        content_cell_y + pad_top + mechanical_offset
                    }
                    VerticalAlign::Bottom => {
                        content_cell_y
                            + pad_top
                            + (inner_height - total_content_height - align_lead).max(0.0)
                    }
                }
            };
            let text_y_start = stored_empty_picture_frame
                .map(|frame| {
                    content_cell_y
                        + pad_top
                        + frame.paragraph_origin_offset_px(inner_height, effective_valign, self.dpi)
                })
                .unwrap_or(text_y_start)
                + upper_page_clip_line_reservation;
            // [hwpx-cowork] 저장 칸 프레임(`stored_inline_content_frame`)의 줄은 `원점 + 저장 vpos` 로
            // 놓인다 — 원점은 칸 글 위(content_cell_y + pad_top)다. 위 Top 갈래의 text_y_start 는 첫 저장
            // 줄 vpos 를 이미 품으므로 그대로 원점으로 넘기면 첫 줄 vpos(= 첫 문단 앞 간격)가 두 번 든다.
            // 한/글 2022 재저장: regression-20261104 W-f9a9ebb309db(칸 안 TAC 그림, 앞 간격 830) 첫 줄
            // vpos 830, 한/글 그림 위 205px = 칸 185.1 + 안 여백 3.8 + 830HU 11.1 + 바깥 여백 3.8(fork 203.7,
            // 0.9 214.7). 0.9.0 원본도 같은 이중 합산이다.
            let stored_frame_origin_y = if text_y_holds_first_vpos && stored_empty_picture_frame.is_none() {
                text_y_start - first_line_vpos.unwrap_or(0.0)
            } else {
                text_y_start
            };
            // 세로쓰기 셀
            if cell.text_direction != 0 {
                let vert_inner_area = LayoutRect {
                    x: inner_x,
                    y: content_cell_y + pad_top,
                    width: inner_width,
                    height: inner_height,
                };
                self.layout_vertical_cell_text(
                    tree,
                    &mut cell_node,
                    &composed_paras,
                    &cell.paragraphs,
                    styles,
                    &vert_inner_area,
                    cell.vertical_align,
                    cell.text_direction,
                    section_index,
                    table_meta,
                    cell_idx,
                    table.cells.len(),
                    content_cell_ctx.clone(),
                );
            } else {
                self.layout_horizontal_cell_paragraphs(
                    tree,
                    table_node,
                    &mut cell_node,
                    cell,
                    &composed_paras,
                    table,
                    styles,
                    bin_data_content,
                    table_meta,
                    &enclosing_cell_ctx,
                    &content_cell_ctx,
                    row_filter,
                    row_y,
                    effective_valign,
                    HorizontalCellVars {
                        cell_idx,
                        r,
                        cell_y,
                        cell_h,
                        content_cell_y,
                        pad_top,
                        inner_x,
                        inner_width,
                        inner_height,
                        cell_box_x: cell_x,
                        cell_box_w: cell_w,
                        text_y_start,
                        stored_frame_origin_y,
                        use_top_vpos_anchor,
                        upper_clip_line_reservation: upper_page_clip_line_reservation,
                        trust_stored_cell_flow,
                        has_nested_table,
                        section_index,
                        outline_numbering_id,
                        depth,
                        clamp_header_negative_para_offset,
                        header_or_master_cell,
                        outer_host_stored_vpos_hu,
                        inline_table_flow_y_shift,
                        single_row_continuation: scalar_single_row_continuation,
                        single_row_continuation_offset,
                        single_row_fragment,
                        single_row_fragment_content_offset,
                        force_source_start_cut,
                        replay_terminal_boundary_unit,
                        split_terminal,
                    },
                );
            } // else (가로쓰기)

            // 셀 내 각주 참조 번호 윗첨자
            for para in &cell.paragraphs {
                self.add_footnote_superscripts(tree, &mut cell_node, para, styles);
            }

            // (b) 셀 테두리를 수집한다. 열별 높이가 다른 표는 row_y 격자로
            // 테두리를 그릴 수 없으므로 셀 bbox 기준 라인을 별도로 생성한다.
            if let Some(bs) = border_style {
                if independent_col_row_y.is_some() && table.cell_spacing == 0 {
                    independent_border_nodes.extend(render_cell_box_borders(
                        tree, bs, cell_x, cell_y, cell_w, cell_h,
                    ));
                } else {
                    let mut frame_borders = bs.borders;
                    if let Some(table_bs) = usize::from(table.border_fill_id)
                        .checked_sub(1)
                        .and_then(|index| styles.border_styles.get(index))
                    {
                        // 새 쪽에서 잘린 변은 원래 셀의 내부 경계가 아니라 표 조각의
                        // 바깥 변이다. 원래 시작 행의 이중선을 새 윗변에 복제하지 않는다.
                        if frame_start_row != r {
                            frame_borders[2] = table_bs.borders[2];
                        }
                        if frame_end_row != cell_end_row {
                            frame_borders[3] = table_bs.borders[3];
                        }
                    }
                    collect_cell_borders(
                        h_edges,
                        v_edges,
                        c,
                        frame_start_row,
                        cell.col_span as usize,
                        frame_end_row - frame_start_row,
                        &frame_borders,
                    );
                }
            }
            if independent_col_row_y.is_none() {
                mark_cell_span_interior_covered(
                    h_span_covered,
                    v_span_covered,
                    c,
                    frame_start_row,
                    cell.col_span as usize,
                    frame_end_row - frame_start_row,
                );
            }

            table_node.children.push(cell_node);

            // (c) 셀 대각선 렌더링 (셀 콘텐츠 위에 그림)
            let suppress_cell_diagonal = cell_span_has_cellzone_diagonal(
                cellzone_diagonal_origin_covered,
                r,
                c,
                cell.row_span as usize,
                cell.col_span as usize,
                row_count,
                col_count,
            );
            if let Some(bs) = border_style {
                if !suppress_cell_diagonal || border_style_has_center_line_only(bs) {
                    table_node.children.extend(render_cell_diagonal(
                        tree, bs, cell_x, cell_y, cell_w, cell_h,
                    ));
                }
            }
        }
        if !independent_border_nodes.is_empty() {
            table_node.children.extend(independent_border_nodes);
        }
    }

    /// 셀 내 문단 줄 높이로부터 content_offset/content_limit 기준 줄 범위를 계산한다.
    pub(crate) fn compute_cell_line_ranges(
        &self,
        cell: &crate::model::table::Cell,
        composed_paras: &[ComposedParagraph],
        content_offset: f64,
        content_limit: f64,
        styles: &ResolvedStyleSet,
    ) -> Vec<(usize, usize)> {
        // 셀 콘텐츠의 cumulative position(누적 px) 기반 가시성 결정.
        // - LINE_SEG.vpos 는 컬럼 리셋이 발생하므로 셀 시작부터의 누적 위치로 사용 불가 → line_height + line_spacing 누적 사용.
        // - content_offset > 0: [0, content_offset) 영역의 콘텐츠는 이전 페이지 → 스킵.
        // - content_limit > 0: [0, content_limit] 영역의 콘텐츠만 표시.
        // - 중첩 표(atomic) 문단은 분할 불가 — 경계를 걸치면 한쪽 페이지에만 렌더링.
        let has_offset = content_offset > 0.0;
        let has_limit = content_limit > 0.0;

        // [Task #991] 분할 시작/중간 페이지(has_offset)의 줄 컷을 독립 재계산하지
        // 않고, 끝 페이지 패스(prefix 패스)에서 유도한다.
        //
        // 끝 페이지(`!has_offset`)와 시작 페이지가 분할 경계를 각자 계산하면,
        // `limit_reached` 전파(Task #485)·vpos 리셋 컷(Task #697)·vpos 동기화
        // (Task #700)가 두 경로에서 다르게 작동해 줄이 중복되거나 누락된다.
        // 모든 컷을 동일한 prefix 패스(`cell_line_prefix_counts`)로 통일하면,
        // - 시작 줄 = budget `content_offset` 안에 들어가는 prefix 줄 수
        // - 끝 줄   = budget `content_offset + content_limit` 안의 prefix 줄 수
        //   (limit 없으면 문단 전체)
        // 가 되어, 끝 페이지 포함분과 정확히 상보가 된다(중복·누락 불가).
        if has_offset {
            let skip = self.cell_line_prefix_counts(cell, composed_paras, content_offset, styles);
            let keep: Vec<usize> = if has_limit {
                self.cell_line_prefix_counts(
                    cell,
                    composed_paras,
                    content_offset + content_limit,
                    styles,
                )
            } else {
                composed_paras.iter().map(|c| c.lines.len()).collect()
            };
            return skip
                .iter()
                .zip(keep.iter())
                .map(|(&s, &e)| (s, e.max(s)))
                .collect();
        }

        let mut result = Vec::with_capacity(composed_paras.len());
        let mut cum: f64 = 0.0;
        // [Task #431] content_limit 은 현재 페이지에서 표시할 상대 길이(px) 의미이므로
        // 절대 좌표(cum 기반)와 비교하려면 content_offset 을 더해 절대 끝 좌표로 변환한다.
        // (Task #362 의 도입 시점에 단위 mismatch 가 있었음 — content_offset >= content_limit
        // 케이스에서 셀 내 문단이 즉시 break 되어 빈 페이지로 출력되던 결함 정정.)
        // [Task #656] abs_limit 그대로 사용 (epsilon 제거).
        // - Task #485 의 SPLIT_LIMIT_EPSILON = 2.0px 휴리스틱 마진은 typeset/layout 의
        //   trail_ls 비교 모델 어긋남을 흡수하던 임시방편이었음.
        // - 본질 정정: break 비교 시 마지막 visible 줄의 trail_ls 제외 (line_break_pos = cum + h).
        //   typeset 의 split_end_limit = avail_content 추정과 layout 의 셀 마지막 줄 trail_ls
        //   미렌더 모델 (is_cell_last_line) 과 일관 → epsilon 마진 없이 폰트 무관하게 정합.
        let abs_limit = if has_limit {
            content_offset + content_limit
        } else {
            0.0
        };

        // [Task #485 Bug-1] abs_limit 도달 후 렌더 차단 플래그.
        // 이전엔 inner break 만 빠져나와 다음 단락에서 같은 cum 으로 재평가 → 셀 마지막 단락(line_spacing 제외로 line_h 작아짐)이
        // abs_limit 안에 fit 하여 통과하는 out-of-order 결함 발생. 한 번 도달하면 이후 단락 모두 미렌더로 처리.
        let mut limit_reached = false;

        let total_paras = composed_paras.len();
        // [Task #700] 셀별 가드용 — 셀 첫 paragraph 의 LINE_SEG[0].vpos 가 0 이어야 한컴 정상 인코딩.
        let cell_first_vpos = cell
            .paragraphs
            .first()
            .and_then(|p| p.line_segs.first().map(|s| s.vertical_pos))
            .unwrap_or(-1);

        for (pi, (comp, para)) in composed_paras
            .iter()
            .zip(cell.paragraphs.iter())
            .enumerate()
        {
            // [Task #700] paragraph 진입 시 cum 을 LINE_SEG.vpos 절대값으로 동기화.
            // 한컴은 셀 콘텐츠 위치를 LINE_SEG.vpos 단위로 인코딩 (paragraph 사이 spacing 도 vpos
            // 차분에 흡수). rhwp 의 line_height + line_spacing + spacing_before/after 누적은
            // 한컴 vpos 단위와 ~수십 px 어긋나, split_end content_limit (한컴 vpos 단위) 와 비교 시
            // cut 위치가 어긋나는 회귀 (예: inner-table-01 cell[11] p[17] 까지 cut 해야 하는데
            // p[19] 까지 visible 처리). cum 을 vpos 절대값으로 동기화하여 한컴 정합화.
            //
            // [Task #697] 또한 한컴은 셀 내부 페이지 분할 위치에서 LINE_SEG.vpos 를 0 으로 리셋한
            // 인코딩을 사용 (예: cell[11] p[20] vpos=0). vpos 리셋 검출 시 cum 을 abs_limit 까지
            // 강제 진행시켜 후속 paragraph 들이 limit 초과로 cut.
            //
            // 가드:
            // - cell_first_vpos == 0 — 한컴 정상 인코딩 케이스만 (다른 케이스 회피, 회귀 방지)
            // - target_cum > cum — cum 만 전진 허용 (감소 금지, line metric 가 vpos 보다 큰 paragraph
            //   영향 차단)
            // - 차분 누적 (delta) 대신 절대 동기화 — paragraph 사이 spacing mismatch 누적으로 인한
            //   회귀 (form-002 등) 회피.
            if pi > 0 && cell_first_vpos == 0 {
                let prev_para = &cell.paragraphs[pi - 1];
                let prev_end_vpos = prev_para
                    .line_segs
                    .last()
                    .map(|s| s.vertical_pos.saturating_add(s.line_height))
                    .unwrap_or(-1);
                let cur_first_vpos = para.line_segs.first().map(|s| s.vertical_pos).unwrap_or(-1);
                if cur_first_vpos >= 0 && prev_end_vpos > 0 {
                    if cur_first_vpos < prev_end_vpos {
                        // vpos 리셋 — page-break 신호
                        if has_limit && cum < abs_limit {
                            cum = abs_limit;
                        }
                    } else {
                        // 정상 누적 — cum 을 vpos 절대값으로 동기화 (전진만)
                        let target_cum = hwpunit_to_px(cur_first_vpos, self.dpi);
                        if target_cum > cum {
                            cum = target_cum;
                        }
                    }
                }
            }

            let para_style = styles.para_styles.get(para.para_shape_id as usize);
            let is_last_para = pi + 1 == total_paras;
            // MeasuredCell 규칙: 첫 문단은 spacing_before 없음, 마지막 문단은 spacing_after 없음
            let raw_spacing_before = para_style.map(|s| s.spacing_before).unwrap_or(0.0);
            let spacing_before = if pi > 0 {
                raw_spacing_before
            } else if raw_spacing_before > 0.0 {
                let first_vpos = para
                    .line_segs
                    .first()
                    .map(|ls| hwpunit_to_px(ls.vertical_pos, self.dpi))
                    .unwrap_or(0.0)
                    .max(0.0);
                raw_spacing_before.min(first_vpos)
            } else {
                0.0
            };
            let spacing_after = if !is_last_para || styles.flow_options.keep_cell_tail(para) {
                para_style.map(|s| s.spacing_after).unwrap_or(0.0)
            } else {
                0.0
            };
            let line_count = comp.lines.len();

            // [Task #485 Bug-1] 한도 초과 후 후속 단락은 강제 미렌더 (시각 순서 보존).
            if limit_reached {
                let visible_count = if line_count == 0 { 0 } else { line_count };
                result.push((visible_count, visible_count));
                continue;
            }

            // 중첩 표 포함 문단(atomic) — line_count==0 또는 has_table_in_para
            let has_table_in_para = para.controls.iter().any(|c| matches!(c, Control::Table(_)));
            if line_count == 0 || has_table_in_para {
                // [#6776] **줄이 0개일 때만** TAC 그림을 함께 센다 — canonical 원장과 같은
                // 누락이 이 투영 경로들에도 있었다. 한쪽만 고치면 회계와 컷이 어긋나
                // 글자를 잃는다(실측 −324자). 줄이 있으면 TAC 그림은 이미 그 줄
                // 높이에 들어 있어 이중 계상이 된다.
                let nested_h: f64 = para
                    .controls
                    .iter()
                    .map(|ctrl| match ctrl {
                        Control::Table(t) => self.calc_nested_table_height(t, styles),
                        Control::Picture(pic) if pic.common.treat_as_char && line_count == 0 => {
                            hwpunit_to_px(pic.common.height.min(i32::MAX as u32) as i32, self.dpi)
                                + hwpunit_to_px(pic.common.margin.top as i32, self.dpi)
                                + hwpunit_to_px(pic.common.margin.bottom as i32, self.dpi)
                        }
                        _ => 0.0,
                    })
                    .sum();
                let para_h = if line_count == 0 {
                    let h = if nested_h > 0.0 {
                        nested_h
                    } else {
                        hwpunit_to_px(400, self.dpi)
                    };
                    spacing_before + h + spacing_after
                } else {
                    let line_based_h: f64 = comp
                        .lines
                        .iter()
                        .enumerate()
                        .map(|(li, line)| {
                            let h = hwpunit_to_px(line.line_height, self.dpi);
                            let ls = hwpunit_to_px(line.line_spacing, self.dpi);
                            let is_cell_last_line = is_last_para && li + 1 == line_count;
                            let mut lh = if !is_cell_last_line || styles.flow_options.keep_cell_tail(para) { h + ls } else { h };
                            if li == 0 {
                                lh += spacing_before;
                            }
                            if li == line_count - 1 {
                                lh += spacing_after;
                            }
                            lh
                        })
                        .sum();
                    nested_h.max(line_based_h)
                };

                let para_start_pos = cum;
                let para_end_pos = cum + para_h;
                cum = para_end_pos;

                // 가시성 결정: atomic — 한쪽 페이지에만 렌더링.
                // - content_offset 영역 안에 끝나면(이전 페이지 전체 포함됨) → 스킵
                // - content_limit 영역을 끝점이 초과하면 → 다음 페이지로 미룸
                // - offset 경계를 걸치면 현재 페이지(continuation)에서 렌더링
                //
                // [Task #362] 한 페이지보다 큰 nested table 예외:
                // para_h 가 content_limit 자체를 초과하는 경우 (한 페이지에 어떻게 해도 못 들어감)
                // atomic 미루기 대신 visible 로 표시 (다음 페이지 PartialTable continuation 으로 분할).
                // v0.7.3 의 처리 시멘틱과 동일.
                let was_on_prev = has_offset && para_end_pos <= content_offset;
                let bigger_than_page = has_limit && para_h > content_limit;
                // [Task #431] abs_limit (= content_offset + content_limit) 와 비교 (단위 정합)
                // [Task #656] epsilon 제거 — atomic 단락은 단일 단위로 visible/skip 결정
                let exceeds_limit = has_limit && para_end_pos > abs_limit && !bigger_than_page;
                let visible_count = if line_count == 0 { 0 } else { line_count };
                if was_on_prev || exceeds_limit {
                    // (n,n): 렌더 스킵 마커. line_count==0 이면 (0,0) 동일.
                    result.push((visible_count, visible_count));
                    // [Task #485 Bug-1] limit 초과 단락 발생 시 후속 단락 차단.
                    if exceeds_limit {
                        limit_reached = true;
                    }
                } else {
                    result.push((0, visible_count));
                }
                let _ = para_start_pos; // 추적 변수 (미사용 경고 회피)
                continue;
            }

            // 일반 문단: line 단위 누적 + 위치 기반 가시성
            let mut para_start = 0;
            let mut para_end = 0;
            let mut started = false;

            for (li, line) in comp.lines.iter().enumerate() {
                let h = hwpunit_to_px(line.line_height, self.dpi);
                let ls = hwpunit_to_px(line.line_spacing, self.dpi);
                let is_cell_last_line = is_last_para && li + 1 == line_count;
                let mut line_h = if !is_cell_last_line { h + ls } else { h };
                if li == 0 {
                    line_h += spacing_before;
                }
                if li == line_count - 1 {
                    line_h += spacing_after;
                }

                let line_end_pos = cum + line_h;

                if has_offset && line_end_pos <= content_offset {
                    // 이전 페이지에서 완전히 렌더링됨 → 스킵
                    cum = line_end_pos;
                    para_start = li + 1;
                    para_end = li + 1;
                    continue;
                }

                // [Task #656] break 비교 시 마지막 visible 줄의 trail_ls 제외.
                // - cum 누적은 line_h (h+ls) 그대로 (이전 줄들의 ls 는 다음 줄 직전 spacing 이므로 렌더)
                // - break 비교는 line_break_pos = cum + h (이 줄의 ls 제외) 로 비교
                //   → 이 줄이 visible 시 마지막 줄이면 trail_ls 미렌더 영역, abs_limit 안에 들어감
                // typeset 의 split_end_limit = avail_content 추정과 정합. 셀
                // is_cell_last_line 분기의 trail_ls 미렌더 모델과 동일 본질.
                // (Task #485 의 epsilon 휴리스틱 본질 정정 — 휴리스틱 마진 없이 일관된 모델, 폰트 무관.)
                let line_break_pos = cum + h;
                if has_limit && line_break_pos > abs_limit {
                    // [Task #485 Bug-1] outer 루프도 차단 — 후속 단락의 작은 line_h slip 방지.
                    limit_reached = true;
                    break;
                }

                cum = line_end_pos;
                if !started {
                    started = true;
                    // para_start 는 첫 가시 줄의 인덱스에 고정됨 (위 루프에서 갱신됨)
                }
                para_end = li + 1;
            }

            if !started {
                // 한 줄도 렌더링 안 됨: 모두 offset 영역에 있거나 limit 초과
                // → 누적은 이미 라인별로 처리됨
            }

            result.push((para_start, para_end));
        }

        result
    }

    /// [Task #991] 셀 콘텐츠를 누적하며 예산 `budget_px` 안에 들어가는 문단별 prefix
    /// 줄 수를 반환한다.
    ///
    /// 끝 페이지 패스(`compute_cell_line_ranges` 를 `offset=0, limit=budget` 로 호출)의
    /// 결과에서 추출한다. `offset=0` 이므로 재귀 호출은 `has_offset=false` 경로(끝 페이지
    /// 로직)를 타며 더 이상 재귀하지 않는다.
    ///
    /// 끝 페이지 결과 `(s, e)`:
    /// - `s == 0`: `e` 가 budget 안에 들어간 prefix 가시 줄 수.
    /// - `s != 0`: 한도 초과 스킵 마커 → prefix 0줄.
    fn cell_line_prefix_counts(
        &self,
        cell: &crate::model::table::Cell,
        composed_paras: &[ComposedParagraph],
        budget_px: f64,
        styles: &ResolvedStyleSet,
    ) -> Vec<usize> {
        let ranges = self.compute_cell_line_ranges(cell, composed_paras, 0.0, budget_px, styles);
        ranges
            .iter()
            .map(|&(s, e)| if s == 0 { e } else { 0 })
            .collect()
    }

    /// [Task #993] 한 셀의 콘텐츠를 "유닛" 시퀀스로 평탄화한다.
    ///
    /// 유닛 1개 = 합성 줄 1개 또는 중첩 표 atom 1개(중첩 표 문단 = 유닛 1개,
    /// 분할 불가). 유닛 높이는 `compute_cell_line_ranges`/`calc_visible_content_*`
    /// 의 줄 높이 계산과 동일 규칙(줄 h+ls, 셀 마지막 줄 ls 제외, 문단 첫·마지막
    /// 줄에 spacing_before/after). `hard_break_before` = 이 유닛 앞에 HWP vpos
    /// 리셋(셀 내부 페이지 분할, `[Task #697]`)이 있는가.
    fn saved_nested_row_frames(
        &self,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> Option<SavedNestedRowFrames> {
        let profile = self.profile.get();
        let [cell] = table.cells.as_slice() else {
            return None;
        };
        if !(profile.hwp5_stored_pagination_layout() || profile.hwp5_origin_hwpx())
            || profile.session_edited()
            || self
                .render_normalization
                .borrow()
                .table_text_reflowed(table)
            || !self
                .nested_table_ptrs
                .borrow()
                .contains(&(table as *const crate::model::table::Table as usize))
            || table.row_count != 1
            || table.col_count != 1
            || cell.row != 0
            || cell.col != 0
            || cell.row_span != 1
            || cell.col_span != 1
            || cell.dirty_flag
            || table.common.treat_as_char
            || table.layout_page_break() != TablePageBreak::RowBreak
            || table.common.text_wrap != TextWrap::TopAndBottom
            || table.cell_spacing != 0
            || table.common.height == 0
            || table.common.height > i32::MAX as u32
            || cell.height <= table.common.height
            || cell.height > i32::MAX as u32
            || cell.paragraphs.iter().any(|paragraph| {
                paragraph.stored_text_partition_is_dirty()
                    || paragraph.cell_format_vpos_dirty
                    || !paragraph.controls.is_empty()
                    || paragraph.line_segs.is_empty()
                    || paragraph.line_segs.iter().any(|line| {
                        line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
                            != 0
                            || line.vertical_pos < 0
                            || line.line_height <= 0
                    })
            })
        {
            return None;
        }
        let units = self.cell_units(cell, table, styles);
        if units
            .iter()
            .any(|unit| unit.vis_end != unit.vis_start + 1 || unit.empty_spacer)
        {
            return None;
        }
        let mut resets = units
            .iter()
            .enumerate()
            .filter(|(_, unit)| unit.stored_frame_break_before);
        let (reset_cut, _) = resets.next()?;
        if reset_cut == 0 || resets.next().is_some() {
            return None;
        }
        let before = &units[reset_cut - 1];
        let after = &units[reset_cut];
        let last = cell
            .paragraphs
            .get(before.para_idx)?
            .line_segs
            .get(before.vis_end - 1)?;
        let first = cell
            .paragraphs
            .get(after.para_idx)?
            .line_segs
            .get(after.vis_start)?;
        if first.vertical_pos >= last.vertical_pos {
            return None;
        }
        let opening_height = hwpunit_to_px(table.common.height as i32, self.dpi);
        // 가운데/아래 정렬의 빈 밴드도 선언된 물리 상자가 소유한다.
        // glyph의 끝과 상자 끝이 같다는 가정으로 그 공간을 버리지 않는다.
        let opening_content = self.row_cut_content_height(table, 0, &[], &[reset_cut], styles);
        let closing_content = self.row_cut_content_height(table, 0, &[reset_cut], &[], styles);
        // The saved cell height is the sum of its physical fragments. The
        // remaining box keeps its blank alignment band as well as its ink.
        let closing_height = hwpunit_to_px((cell.height - table.common.height) as i32, self.dpi)
            .max(closing_content);
        let opening_flow: f64 = units[..reset_cut].iter().map(|unit| unit.height).sum();
        let closing_flow: f64 = units[reset_cut..].iter().map(|unit| unit.height).sum();
        let body_height = self.current_body_area.get().3;
        if opening_content > opening_height
            || opening_flow > opening_height
            || closing_flow > closing_height
            || !body_height.is_finite()
            || body_height <= 0.0
            || opening_height > body_height
            || closing_height > body_height
        {
            return None;
        }
        Some(SavedNestedRowFrames {
            reset_cut,
            opening_height,
            closing_height,
        })
    }

    pub(super) fn saved_nested_single_cell_frame_height(
        &self,
        table: &crate::model::table::Table,
        start_cut: &[usize],
        end_cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> Option<f64> {
        if start_cut.len() > 1 || end_cut.len() > 1 {
            return None;
        }
        if let Some(height) =
            self.declared_nested_opening_cut_height(table, start_cut, end_cut, styles)
        {
            return Some(height);
        }
        let frames = self.saved_nested_row_frames(table, styles)?;
        let height = match (
            start_cut.first().copied().unwrap_or(0),
            end_cut.first().copied(),
        ) {
            (0, Some(end)) if end == frames.reset_cut => Some(frames.opening_height),
            (start, None) if start == frames.reset_cut => Some(frames.closing_height),
            _ => None,
        };
        if let Some(height) = height {
            if std::env::var_os("RHWP_DIAG_SCAN").is_some() {
                eprintln!(
                    "DIAG_SCAN NESTED_SOURCE_FRAME start={start_cut:?} end={end_cut:?} height={height:.3} margins={:.3}/{:.3}",
                    hwpunit_to_px(table.outer_margin_top as i32, self.dpi),
                    hwpunit_to_px(table.outer_margin_bottom as i32, self.dpi),
                );
            }
        }
        height
    }

    /// A declared first frame is authoritative when its last stored ink edge,
    /// including cell padding, closes exactly at the declared table height.
    /// The following backward origin belongs to a continuation of that child.
    fn declared_nested_opening_frame_reset(
        &self,
        table: &crate::model::table::Table,
    ) -> Option<usize> {
        let [cell] = table.cells.as_slice() else {
            return None;
        };
        if !(self.profile.get().hwp5_stored_pagination_layout()
            || self.profile.get().hwpx_stored_layout())
            || self.profile.get().session_edited()
            || self
                .render_normalization
                .borrow()
                .table_text_reflowed(table)
            || table.common.treat_as_char
            || table.common.height == 0
            || table.common.height > i32::MAX as u32
            || table.row_count != 1
            || table.col_count != 1
            || cell.dirty_flag
            || table.layout_page_break() == TablePageBreak::None
        {
            return None;
        }
        let padding = cell.effective_padding(&table.padding);
        let mut previous: Option<&crate::model::paragraph::LineSeg> = None;
        for (index, paragraph) in cell.paragraphs.iter().enumerate() {
            if paragraph.stored_text_partition_is_dirty()
                || paragraph.cell_format_vpos_dirty
                || paragraph.line_segs.is_empty()
            {
                return None;
            }
            for (line_index, line) in paragraph.line_segs.iter().enumerate() {
                if line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
                    || line.vertical_pos < 0
                    || line.line_height <= 0
                    || line.line_spacing < 0
                {
                    return None;
                }
                if let Some(last) = previous {
                    if line.vertical_pos < last.vertical_pos {
                        let end = i64::from(last.vertical_pos)
                            + i64::from(last.line_height)
                            + i64::from(padding.top)
                            + i64::from(padding.bottom);
                        return (index > 0
                            && line_index == 0
                            && end == i64::from(table.common.height))
                        .then_some(index);
                    }
                }
                if !paragraph.controls.is_empty() {
                    return None;
                }
                previous = Some(line);
            }
        }
        None
    }

    pub(super) fn declared_nested_opening_cut_height(
        &self,
        table: &crate::model::table::Table,
        start_cut: &[usize],
        end_cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> Option<f64> {
        if start_cut.iter().any(|cut| *cut != 0) || end_cut.len() != 1 {
            return None;
        }
        let reset = self.declared_nested_opening_frame_reset(table)?;
        let cell = &table.cells[0];
        let units = self.cell_units(cell, table, styles);
        let end = end_cut[0];
        (end > 0
            && units.get(end).is_some_and(|unit| unit.para_idx == reset)
            && units.get(end - 1).is_some_and(|unit| unit.para_idx < reset))
        .then(|| hwpunit_to_px(table.common.height as i32, self.dpi))
    }

    fn stored_plain_nested_frame(&self, table: &crate::model::table::Table) -> bool {
        let [cell] = table.cells.as_slice() else {
            return false;
        };
        let profile = self.profile.get();
        if !(profile.hwp5_stored_pagination_layout() || profile.hwpx_stored_layout())
            || profile.session_edited()
            || self
                .render_normalization
                .borrow()
                .table_text_reflowed(table)
            || table.row_count != 1
            || table.col_count != 1
            || table.cell_spacing != 0
            || table.common.treat_as_char
            || table.layout_page_break() != TablePageBreak::RowBreak
            || cell.dirty_flag
            || cell.paragraphs.is_empty()
        {
            return false;
        }
        let mut previous = None;
        for para in &cell.paragraphs {
            if !para.controls.is_empty()
                || para.stored_text_partition_is_dirty()
                || para.cell_format_vpos_dirty
                || para.line_segs.is_empty()
            {
                return false;
            }
            for line in &para.line_segs {
                if line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
                    || line.line_height <= 0
                    || line.line_spacing < 0
                    || previous.map_or(line.vertical_pos != 0, |end| line.vertical_pos != end)
                {
                    return false;
                }
                previous = line
                    .vertical_pos
                    .checked_add(line.line_height)
                    .and_then(|end| end.checked_add(line.line_spacing));
                if previous.is_none() {
                    return false;
                }
            }
        }
        let last = cell
            .paragraphs
            .last()
            .and_then(|p| p.line_segs.last())
            .expect("validated lines");
        let padding = cell.effective_padding(&table.padding);
        i64::from(last.vertical_pos)
            + i64::from(last.line_height)
            + i64::from(padding.top)
            + i64::from(padding.bottom)
            == i64::from(table.common.height)
    }

    fn mixed_plain_child_boundary_spacing(
        &self,
        cell: &crate::model::table::Cell,
        units: &[CellUnit],
        lo: usize,
        hi: usize,
        para_idx: usize,
    ) -> f64 {
        if hi <= lo {
            return 0.0;
        }
        let (Some(last), Some(next)) = (units.get(hi - 1), units.get(hi)) else {
            return 0.0;
        };
        if last.para_idx != para_idx
            || !last.mixed_nested_fragment
            || !last.mixed_nested_recursive
            || last.mixed_nested_trailing
            || next.para_idx <= para_idx
        {
            return 0.0;
        }
        cell.paragraphs[para_idx]
            .controls
            .iter()
            .find_map(|control| match control {
                Control::Table(child) if self.stored_plain_nested_frame(child) => child.cells[0]
                    .paragraphs
                    .last()?
                    .line_segs
                    .last()
                    .map(|line| hwpunit_to_px(line.line_spacing, self.dpi)),
                _ => None,
            })
            .unwrap_or(0.0)
    }

    fn plain_nested_continuation_frame_height(
        &self,
        child: &crate::model::table::Table,
        cut: &NestedTableCut,
        styles: &ResolvedStyleSet,
    ) -> Option<f64> {
        self.stored_plain_nested_frame(child).then(|| {
            self.row_cut_content_height(child, 0, &cut.start_cut, &cut.end_cut, styles)
                + hwpunit_to_px(
                    i32::from(child.outer_margin_top) + i32::from(child.outer_margin_bottom),
                    self.dpi,
                )
        })
    }

    /// [#8715] 조각이 `start` 유닛에서 시작하고 그 유닛이 글 문단 중첩 표의 첫 행 조각인데
    /// 같은 문단의 호스트 글줄이 앞 조각에 남았으면, 넘어온 표는 조각 위끝에 붙으므로
    /// 그 유닛이 소유한 오프셋 공간을 돌려준다.
    fn carried_float_lead_at(units: &[CellUnit], start: usize) -> f64 {
        match (
            start.checked_sub(1).and_then(|prev| units.get(prev)),
            units.get(start),
        ) {
            (Some(prev), Some(unit))
                if unit.carried_float_lead > 0.0 && prev.para_idx == unit.para_idx =>
            {
                unit.carried_float_lead
            }
            _ => 0.0,
        }
    }

    /// [#8715] 글 문단이 품은 `CELL` 분할 중첩 표를 행·칸별 컷 조각으로 나눈다.
    ///
    /// 빈 호스트 문단의 행 유닛(`cell_units_uncached` 의 per-중첩행 갈래)과 같은
    /// 계약이다. 행마다 내용이 가장 긴 칸의 유닛 경계를 높이 축으로 삼고, 각 경계에서
    /// 칸마다 그 높이에 드는 유닛 수를 `RowCut` 으로 기록한다. 한/글은 행 안에서 쪽을
    /// 나눌 때 칸마다 자기 글줄 경계에서 끊으므로(같은 행의 두 칸이 서로 다른 줄
    /// 구조를 가져도) 행 전체를 한 높이로 자르는 scalar 조각으로는 표현할 수 없다.
    ///
    /// 반환: `(행, 칸별 시작·끝 컷, 이 조각이 바깥 흐름에 예약할 높이)`.
    fn text_host_nested_row_fragments(
        &self,
        nt: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> Option<Vec<NestedRowFragment>> {
        if nt.common.treat_as_char
            || nt.row_count < 2
            || !matches!(nt.layout_page_break(), TablePageBreak::RowBreak)
            || nt.cells.iter().any(|cell| cell.row_span != 1)
            || self.profile.get().session_edited()
            || !(self.profile.get().hwp5_stored_pagination_layout()
                || self.profile.get().hwpx_stored_layout())
            // [hwpx-cowork] #8715 consumes a stored restart inside the nested
            // table. Hancom keeps an unsplit child together on the next cell
            // fragment, with that fragment's anchor and closing text line.
            || !crate::renderer::typeset::rowbreak_table_has_internal_saved_vpos_reset(nt)
        {
            return None;
        }
        let ncol = nt.col_count as usize;
        let nrow = nt.row_count as usize;
        let rhs = self.resolve_row_heights(nt, ncol, nrow, None, styles, true);
        let ncs = hwpunit_to_px(nt.cell_spacing as i32, self.dpi);
        // 반복되는 제목 행은 이어받는 쪽마다 통째로 다시 그리는 행이라 그 안에서 나누지 않는다.
        let header_rows = if nt.repeat_header {
            nt.leading_header_rows()
        } else {
            Vec::new()
        };
        let mut out = Vec::new();
        for (ri, rh) in rhs.iter().enumerate() {
            let mut row_cells: Vec<&crate::model::table::Cell> = nt
                .cells
                .iter()
                .filter(|cell| cell.row as usize == ri)
                .collect();
            if row_cells.is_empty() {
                return None;
            }
            row_cells.sort_by_key(|cell| cell.col);
            let row_units: Vec<std::sync::Arc<Vec<CellUnit>>> = row_cells
                .iter()
                .map(|cell| self.cell_units(cell, nt, styles))
                .collect();
            let full_cut: RowCut = row_units.iter().map(|units| units.len()).collect();
            // 칸 유닛의 저장 쪽 나눔(되감김) 표식을 그 유닛에서 시작하는 행 조각으로 옮긴다.
            // 빈 호스트 행 유닛과 같이, 조각에서 내용을 시작하는 칸의 첫 유닛을 본다.
            let breaks_at = |start: &RowCut, end: &RowCut| -> (bool, bool) {
                let mut hard = false;
                let mut frame = false;
                for ((cell_units, s), e) in row_units.iter().zip(start).zip(end) {
                    if e > s {
                        if let Some(unit) = cell_units.get(*s) {
                            hard |= unit.hard_break_before;
                            frame |= unit.stored_frame_break_before;
                        }
                    }
                }
                (hard, frame)
            };
            let row_gap = if ri + 1 < nrow { ncs } else { 0.0 };
            let driver = row_units
                .iter()
                .enumerate()
                .max_by(|(_, a), (_, b)| {
                    let ah: f64 = a.iter().map(|unit| unit.height).sum();
                    let bh: f64 = b.iter().map(|unit| unit.height).sum();
                    ah.total_cmp(&bh)
                })
                .map(|(index, _)| index)?;
            let driver_units = &row_units[driver];
            if driver_units.len() <= 1 || header_rows.contains(&ri) {
                let start_cut = vec![0; row_units.len()];
                let (hard_break_before, stored_frame_break_before) =
                    breaks_at(&start_cut, &full_cut);
                out.push(NestedRowFragment {
                    row: ri,
                    cut: NestedTableUnitCut {
                        start_cut,
                        end_cut: full_cut,
                        terminal: true,
                    },
                    height: *rh + row_gap,
                    hard_break_before,
                    stored_frame_break_before,
                });
                continue;
            }
            let driver_total: f64 = driver_units.iter().map(|unit| unit.height).sum();
            let row_extra = (*rh - driver_total).max(0.0);
            let cuts_at = |height: f64| -> RowCut {
                row_units
                    .iter()
                    .map(|cell_units| {
                        let mut consumed = 0.0;
                        let mut count = 0usize;
                        while count < cell_units.len()
                            && consumed + cell_units[count].height <= height + 0.1
                        {
                            consumed += cell_units[count].height;
                            count += 1;
                        }
                        count
                    })
                    .collect()
            };
            let mut driver_before = 0.0;
            for (fragment_index, driver_unit) in driver_units.iter().enumerate() {
                let driver_after = driver_before + driver_unit.height;
                let last = fragment_index + 1 == driver_units.len();
                let end_cut = if last {
                    full_cut.clone()
                } else {
                    cuts_at(driver_after)
                };
                let terminal = row_units
                    .iter()
                    .zip(end_cut.iter())
                    .all(|(cell_units, end)| *end >= cell_units.len());
                let mut height = driver_unit.height;
                if fragment_index == 0 {
                    height += row_extra * 0.5;
                }
                if last {
                    height += row_extra - row_extra * 0.5 + row_gap;
                }
                let start_cut = cuts_at(driver_before);
                let (hard, frame) = breaks_at(&start_cut, &end_cut);
                out.push(NestedRowFragment {
                    row: ri,
                    cut: NestedTableUnitCut {
                        start_cut,
                        end_cut,
                        terminal,
                    },
                    height,
                    hard_break_before: hard || driver_unit.hard_break_before,
                    stored_frame_break_before: frame || driver_unit.stored_frame_break_before,
                });
                driver_before = driver_after;
            }
        }
        Some(out)
    }

    /// [hwpx-cowork] 2026-12-22: 저장된 표 높이가 전체 내용보다 한 줄 넘게 작고 칸 안 저장 줄이 한 번 되감기는 한 칸 자식 표는, 한/글이 저장할 때 두
    /// 쪽에 나뉘어 있던 것이다(저장 높이 = 나뉜 조각의 높이) — 한 쪽보다 작아도 줄 사이에서 나눈다. 한/글 2022: issue10235 문단 334 행 11(표 5766, 내용
    /// 11366 — 다음 쪽 남은 몫 5768), issue5966 구역 1 문단 461 행 4(표 6488, 칸 16231). 종전 통째 유닛이라 다음 쪽으로 밀렸다.
    pub(super) fn stored_child_height_is_split_fragment(
        &self,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> bool {
        let profile = self.profile.get();
        let [cell] = table.cells.as_slice() else {
            return false;
        };
        !profile.session_edited()
            && profile.hwpx_stored_layout()
            && !profile.hwp5_origin_hwpx()
            && !table.common.treat_as_char
            && matches!(table.layout_page_break(), crate::model::table::TablePageBreak::RowBreak)
            && table.common.height > 0
            && table.common.height <= i32::MAX as u32
            && self
                .cell_units(cell, table, styles)
                .iter()
                .filter(|unit| unit.hard_break_before)
                .count()
                == 1
            && self.calc_nested_table_height(table, styles)
                > hwpunit_to_px(
                    table.common.height as i32
                        + i32::from(table.outer_margin_top)
                        + i32::from(table.outer_margin_bottom),
                    self.dpi,
                ) + 8.0
    }

    fn nested_table_mixed_fragment_heights(
        &self,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> Vec<NestedFlowFragment> {
        if table.row_count != 1 {
            return Vec::new();
        }
        let key = (
            table as *const crate::model::table::Table as usize,
            styles as *const ResolvedStyleSet as usize,
            self.current_body_area.get().3.to_bits(),
            self.declared_trust_allowed.get(),
        );
        if let Some(cached) = self.nested_mixed_fragment_cache.borrow().get(&key) {
            return cached.as_ref().clone();
        }
        let fragments = self.nested_table_mixed_fragment_heights_uncached(table, styles);
        self.nested_mixed_fragment_cache
            .borrow_mut()
            .insert(key, std::sync::Arc::new(fragments.clone()));
        fragments
    }

    fn nested_table_mixed_fragment_heights_uncached(
        &self,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> Vec<NestedFlowFragment> {

        // [#4069] 단일 셀 중첩 표는 별도 높이 추정식을 다시 만들지 않고 그 셀의
        // canonical CellUnit 원장을 재사용한다. 저장 페이지 프레임 경계를 가진
        // 장문 흐름에 한정해 깊이와 무관하게 재귀하며, placeholder line_height와
        // nested_h를 동시에 더하던 기존 이중 회계를 제거한다. 단일 경계 문서는
        // #2279의 검증된 legacy 측정 원장을 유지한다.
        let mut row_cells = table
            .cells
            .iter()
            .filter(|cell| cell.row == 0 && cell.row_span == 1);
        if let (Some(cell), None) = (row_cells.next(), row_cells.next()) {
            let units = self.cell_units(cell, table, styles);
            let stored_page_frame_boundaries =
                units.iter().filter(|unit| unit.hard_break_before).count();
            let has_authoritative_frame_boundary =
                units.iter().any(|unit| unit.stored_frame_break_before);
            // [#3820 Stage 50] 페이지 하단에서 시작한 1×1 자식 표는 첫 저장
            // fragment가 짧아 문단 사이 vpos reset 직전 좌표가 body 절반에 못
            // 미칠 수 있다(59043 p35: 7540HU→0). 하지만 표 자체의 물리 높이가
            // 한 페이지를 넘고 저장 reset이 정확히 하나라면 이 경계는 로컬
            // 재시작이 아니라 다음 쪽 source cursor다. legacy mixed fallback은
            // 모든 hard break를 지우므로 이 경우에만 canonical CellUnit을 투영한다.
            // 한 페이지 이하 단일 reset과 다중 reset의 기존 판정은 유지한다.
            let body_height = self.current_body_area.get().3;
            let page_height = if body_height > 0.0 {
                body_height
            } else {
                900.0
            };
            let nested_table_height = self.calc_nested_table_height(table, styles);
            // [#7972] 단일 저장 reset 은 표 크기와 무관하게 다음 쪽 source cursor 다
            // (`native_child_has_stored_frame_boundary` 의 계약 — 한 쪽보다 작은 자식
            // 셀도 이미 두 쪽에 나뉘어 저장될 수 있다). 종전 "물리 높이 > 본문" 문턱은
            // 59043 p35 child 를 child 칸의 **비활성** 저장 여백(aim=false 23812/10930HU)
            // 으로 부풀린 1336px 로만 넘었다. 실효 여백으로 재면 877px 라 legacy 원장으로
            // 떨어져 reset 을 지우고, p36 이 child 첫 문단부터 다시 그렸다. 한/글은 그
            // reset(p3 vpos 0)에서 쪽을 나눈다.
            let preserve_single_multi_page_boundary = stored_page_frame_boundaries == 1
                // HWP5-origin HWPX는 변환 과정에서 단일 로컬 reset을 남길 수
                // 있으므로 #3637의 31쪽 계약처럼 기존 HWPX 원장을 유지한다.
                // 이 예외는 원본 HWP5 바이너리의 저장 좌표 계약에만 적용한다.
                && self.profile.get().hwp5_stored_pagination_layout();
            // direct HWPX도 물리 한 쪽을 넘는 1×1 표에 저장 reset이 하나 있으면
            // canonical CellUnit의 높이/세분성이 필요하다(#3637: 1740.6px,
            // body 971.3px). 다만 reset은 HWP5 source cursor로 승격하지 않고 아래
            // scalar projection에서 제거한다. reset이 전혀 없는 issue1891의 깊은
            // wrapper까지 이 조건에 포함하면 마지막 쪽 overflow가 34→56으로 는다.
            let direct_hwpx_single_multi_page_projection = stored_page_frame_boundaries == 1
                && self.profile.get().hwpx_stored_layout()
                && !self.profile.get().hwp5_origin_hwpx()
                && (nested_table_height > page_height + 0.5
                    || self.stored_child_height_is_split_fragment(table, styles));
            // [#4915] reset 이 전혀 없어도 물리 높이가 **두 쪽을 넘는** 1×1 표는
            // legacy 원자(2095.6px)로 두면 조각 페인트가 용지 1.9배까지 그린다
            // (18098267 p2). issue1891 의 깊은 wrapper(반증 사례)는 한 쪽 언저리라
            // 2쪽 임계에 걸리지 않는다.
            let direct_hwpx_reset_free_multi_page_projection = stored_page_frame_boundaries == 0
                && self.profile.get().hwpx_stored_layout()
                && !self.profile.get().hwp5_origin_hwpx()
                && nested_table_height > page_height * 2.0 + 0.5;
            // canonical CellUnit의 hard-break 원장은 HWP5 저장 좌표 계약이다.
            // direct HWPX의 셀 lineSeg reset은 중첩 셀 로컬 viewport 재시작일 수
            // 있으므로, reset 수가 둘 이상이어도 이 경로로 승격하지 않는다.
            // 그렇지 않으면 #3637 pi=197의 마지막 RowBreak 조각이 한 조각 늘어
            // 후속 표 전체가 불필요한 32쪽으로 밀린다. HWP5-origin HWPX는 원본
            // HWP5의 pagination marker를 보존하므로 canonical 경로를 유지한다.
            let declared_opening_reset = self.declared_nested_opening_frame_reset(table);
            let canonical_stored_frame_profile = self.profile.get().hwp5_stored_pagination_layout()
                || self.profile.get().hwp5_origin_hwpx()
                || declared_opening_reset.is_some();
            if let Ok(pattern) = std::env::var("RHWP_DIAG_MIXFRAG") {
                if cell
                    .paragraphs
                    .iter()
                    .any(|paragraph| paragraph.text.contains(&pattern))
                {
                    let nested_controls = cell
                        .paragraphs
                        .iter()
                        .flat_map(|paragraph| paragraph.controls.iter())
                        .filter(|control| matches!(control, Control::Table(_)))
                        .count();
                    eprintln!(
                        "DIAG_MIXFRAG_PROFILE paras={} units={} resets={} authoritative={} nested_ctrls={} table_h={:.1} body_h={:.1}",
                        cell.paragraphs.len(),
                        units.len(),
                        stored_page_frame_boundaries,
                        has_authoritative_frame_boundary,
                        nested_controls,
                        nested_table_height,
                        page_height,
                    );
                    for (unit_idx, unit) in units.iter().enumerate() {
                        eprintln!(
                            "  unit[{unit_idx}] h={:.2} para={} lines={}..{} mixed={} trailing={} content_h={:.2} hard={} stored={} spacer={}",
                            unit.height,
                            unit.para_idx,
                            unit.vis_start,
                            unit.vis_end,
                            unit.mixed_nested_fragment,
                            unit.mixed_nested_trailing,
                            unit.mixed_nested_content_height,
                            unit.hard_break_before,
                            unit.stored_frame_break_before,
                            unit.empty_spacer,
                        );
                    }
                }
            }
            // [#4069 Stage 2/Task #3820 Stage 48] 저장 프레임 경계는 문단 내부인지
            // 문단 사이인지와 무관하게 하나라도 부모 원장에 보존한다. 작은 로컬 reset은
            // `is_stored_frame_rewind`의 저장 frame 판정에서 이미 제외된다.
            // 42065 p10은 같은 문단 58620→0, p14는 item7→item8의 문단간
            // 32932→0 경계이며 둘 다 한컴 정본의 실제 쪽 경계다.
            // [#4915] reset 이 전혀 없어도 물리 높이가 **두 쪽을 넘는** 1×1 표는
            // legacy 원자(2095.6px)로 두면 조각 페인트가 용지 1.9배까지 그린다
            // (18098267 p2: 괘선 최하 1603.2pt / 용지 841.9). canonical 원장은 이
            // 셀을 63 유닛으로 분해하므로 그대로 투영한다. 한 쪽 언저리 표(form-002
            // ·76076 계열 반증 사례)는 2쪽 임계에 걸리지 않는다.
            // [#6776] 판정은 **선언 높이가 아니라 실제 내용 높이**로 한다.
            //
            // `calc_nested_table_height` 는 저장된 표 높이를 준다. 78494 의 자식 1×1
            // 표는 선언 801.7px 인데 내용은 **2,188.6px**(= 2.25쪽)다. 선언으로 재면
            // 2쪽 임계에 못 미쳐 legacy 폴백으로 가고, 그 폴백은 자식 유닛과 서수가
            // 1:1 이 아니라 조각 경계를 픽셀 오프셋으로 왕복 변환한다 — 그 왕복에서
            // 어긋나 같은 내용이 인접 조각에 다시 그려진다(실측 p19∩p20 12-gram 267개).
            // canonical 원장은 유닛을 그대로 투영하므로 서수가 보존된다.
            let nested_content_height: f64 = self
                .cell_units(cell, table, styles)
                .iter()
                .map(|unit| unit.height)
                .sum();
            let reset_free_multi_page_projection = stored_page_frame_boundaries == 0
                && nested_table_height.max(nested_content_height) > page_height * 2.0 + 0.5;
            // 저장 TAC 줄이 자식 표의 실제 점유 높이를 포함하면 canonical 원장이
            // 이미 글줄과 표를 한 번만 센다. legacy 투영은 둘을 다시 더하므로,
            // 페이지 reset이 없는 이 경로도 원래 유닛 소유를 그대로 전달한다.
            // control의 실제 저장 줄을 조회해 다른 줄의 큰 상자를 증거로 쓰지 않는다.
            let padding = cell.effective_padding(&table.padding);
            let stored_end = cell
                .paragraphs
                .iter()
                .flat_map(|paragraph| &paragraph.line_segs)
                .map(|seg| i64::from(seg.vertical_pos) + i64::from(seg.line_height))
                .max()
                .unwrap_or(0);
            let stored_frame_end = stored_end + i64::from(padding.top) + i64::from(padding.bottom);
            let declared_frame =
                hwpunit_to_px(table.common.height.min(i32::MAX as u32) as i32, self.dpi)
                    + hwpunit_to_px(
                        i32::from(table.outer_margin_top) + i32::from(table.outer_margin_bottom),
                        self.dpi,
                    );
            let stored_inline_child_frame = self.profile.get().hwp5_stored_pagination_layout()
                && !self.profile.get().session_edited()
                && !has_authoritative_frame_boundary
                && stored_page_frame_boundaries <= 1
                && table.common.height > 0
                && table.common.height <= i32::MAX as u32
                && (stored_frame_end - i64::from(table.common.height)).abs() <= 2
                && nested_content_height <= declared_frame + 0.5
                && Self::cell_has_stored_line_segs(cell)
                && cell.paragraphs.iter().any(|paragraph| {
                    paragraph
                        .controls
                        .iter()
                        .any(|control| matches!(control, Control::Table(_)))
                })
                && cell.paragraphs.iter().all(|paragraph| {
                    paragraph
                        .controls
                        .iter()
                        .enumerate()
                        .all(|(control_index, control)| {
                            let Control::Table(child) = control else {
                                return true;
                            };
                            child.common.treat_as_char
                                && super::control_line_seg_index(paragraph, control_index)
                                    .and_then(|owner| paragraph.line_segs.get(owner))
                                    .is_some_and(|seg| {
                                        hwpunit_to_px(seg.line_height, self.dpi) + 0.5
                                            >= self.calc_nested_table_height(child, styles)
                                    })
                        })
                });
            if self.stored_plain_nested_frame(table)
                || self.reflowed_single_cell_child_is_fragmentable(table, styles)
                || canonical_stored_frame_profile
                    && (stored_inline_child_frame
                        || stored_page_frame_boundaries >= 2
                        || has_authoritative_frame_boundary
                        || preserve_single_multi_page_boundary
                        || reset_free_multi_page_projection)
            {
                let closed_source_frames = self.profile.get().hwp5_stored_pagination_layout()
                    && !self.profile.get().session_edited()
                    && cell.saved_reset_closes_initial_table_frame(table)
                    && units.iter().all(|unit| {
                        unit.vis_end == unit.vis_start + 1
                            && cell
                                .paragraphs
                                .get(unit.para_idx)
                                .and_then(|para| para.line_segs.get(unit.vis_start))
                                .is_some()
                    });
                let saved_frames = self.saved_nested_row_frames(table, styles);
                return units
                    .iter()
                    .enumerate()
                    .map(|(index, unit)| {
                        let visible = Self::cell_unit_has_visible_content(cell, unit);
                        // The source frame owns its padding on every viewport.
                        // The cursor still selects exactly one original line;
                        // scalar flow must not transfer a terminal frame's
                        // padding into the first source unit.
                        let mut height = if closed_source_frames {
                            let seg = &cell.paragraphs[unit.para_idx].line_segs[unit.vis_start];
                            let next = units.get(index + 1);
                            let starts = index == 0 || unit.stored_frame_break_before;
                            let ends = next.is_none_or(|next| next.stored_frame_break_before);
                            let body_hu = if ends {
                                seg.line_height
                            } else {
                                let next = next.expect("same source frame successor");
                                cell.paragraphs[next.para_idx].line_segs[next.vis_start]
                                    .vertical_pos
                                    - seg.vertical_pos
                            };
                            hwpunit_to_px(body_hu, self.dpi)
                                + if starts {
                                    hwpunit_to_px(
                                        i32::from(padding.top) + seg.vertical_pos,
                                        self.dpi,
                                    )
                                } else {
                                    0.0
                                }
                                + if ends {
                                    hwpunit_to_px(padding.bottom as i32, self.dpi)
                                } else {
                                    0.0
                                }
                        } else {
                            unit.height
                        };
                        if declared_opening_reset.is_some_and(|reset| {
                            unit.para_idx < reset
                                && units
                                    .get(index + 1)
                                    .is_some_and(|next| next.para_idx == reset)
                        }) {
                            let prefix: f64 = units[..=index].iter().map(|unit| unit.height).sum();
                            height += hwpunit_to_px(table.common.height as i32, self.dpi) - prefix;
                        }
                        if let Some(frames) = &saved_frames {
                            if index == 0 {
                                let content: f64 = units[..frames.reset_cut]
                                    .iter()
                                    .map(|unit| unit.height)
                                    .sum();
                                height += frames.opening_height - content;
                            } else if index == frames.reset_cut {
                                let content: f64 = units[frames.reset_cut..]
                                    .iter()
                                    .map(|unit| unit.height)
                                    .sum();
                                height += frames.closing_height - content;
                            }
                        }
                        NestedFlowFragment {
                            height,
                            hard_break_before: unit.hard_break_before && !stored_inline_child_frame,
                            // 물리적으로 여러 쪽을 차지하는 1×1 자식 표의 유일한
                            // 저장 reset은 부모 viewport에서 실제 쪽 경계다. 자식의
                            // 일반 CellUnit 의미는 바꾸지 않고, 부모로 투영되는
                            // fragment에만 authoritative 표식을 부여해 RowBreak의
                            // 중간-reset 완화가 첫 source 줄을 앞쪽에 흡수하지 않게 한다.
                            stored_frame_break_before: unit.stored_frame_break_before
                                || (preserve_single_multi_page_boundary && unit.hard_break_before),
                            trailing: unit.mixed_nested_trailing || !visible,
                            content_height: if unit.mixed_nested_content_height > 0.0 {
                                unit.mixed_nested_content_height
                            } else if visible {
                                unit.height
                            } else {
                                0.0
                            },
                            recursive: true,
                            starts_after_table: unit.mixed_nested_starts_after_table,
                            source_para_idx: Some(unit.para_idx),
                            recursive_block_prelude_role: unit.recursive_block_prelude_role,
                        }
                    })
                    .collect();
            }
            if self.profile.get().hwpx_stored_layout()
                && !self.profile.get().hwp5_origin_hwpx()
                && (stored_page_frame_boundaries >= 2
                    || has_authoritative_frame_boundary
                    || direct_hwpx_single_multi_page_projection
                    || direct_hwpx_reset_free_multi_page_projection)
            {
                // PR #4122 이전 direct-HWPX fallback은 빈 host의 자식 표를
                // 재귀적으로 평탄화하고, 같은 문단의 placeholder line과 표 높이를
                // 한 번만 회계했다. 단순 legacy 재측정은 그 세 동작을 잃어
                // #3637이 30쪽으로 과소 조판되거나 p26 source owner를 잃는다.
                // 현재 CellUnit 원장의 높이와 선택 컷을 함께 자식 배치에 전달한다.
                // HWPX의 로컬 reset은 HWP5 쪽 경계로 승격하지 않지만, 자식 유닛의
                // 소유권까지 버리고 물리 오프셋으로 다시 선택하지는 않는다. 일반
                // 중첩 표까지 이 경로로 바꾸면 issue1891의 깊은 표가 마지막 쪽에서
                // 22줄 더 밀리므로, canonical 승격 대상이었던 반복/authoritative
                // reset 표에만 이 변환을 적용한다. reset 0개이거나 물리 한 쪽에
                // 못 미치는 단일 reset 표는 legacy fallback을 유지한다.
                return units
                    .iter()
                    .enumerate()
                    .map(|(index, unit)| {
                        let visible = Self::cell_unit_has_visible_content(cell, unit);
                        // 자식의 원본 줄까지 확인한 시작 컷만 실제 재시작으로 전달한다.
                        let source_restart =
                            self.stored_nested_source_unit_frame_break(cell, table, index, styles);
                        NestedFlowFragment {
                            height: unit.height,
                            hard_break_before: source_restart,
                            stored_frame_break_before: source_restart,
                            trailing: unit.mixed_nested_trailing || !visible,
                            content_height: if unit.mixed_nested_content_height > 0.0 {
                                unit.mixed_nested_content_height
                            } else if visible {
                                unit.height
                            } else {
                                0.0
                            },
                            recursive: true,
                            starts_after_table: unit.mixed_nested_starts_after_table,
                            source_para_idx: Some(unit.para_idx),
                            recursive_block_prelude_role: RecursiveBlockPreludeRole::None,
                        }
                    })
                    .collect();
            }
        }

        let mut row_units: Vec<(f64, bool, f64, bool, Option<usize>)> = Vec::new();
        for cell in table.cells.iter().filter(|cell| cell.row == 0) {
            let (pad_left, pad_right, pad_top, pad_bottom) =
                self.resolve_cell_padding_for_context(cell, table);
            let cell_w = if cell.width < 0x8000_0000 {
                hwpunit_to_px(cell.width as i32, self.dpi) * self.render_table_width_scale(table)
            } else {
                0.0
            };
            let inner_width = crate::renderer::composer::cell_inner_text_width(
                cell_w, pad_left, pad_right, self.dpi,
            );
            let mut cell_units = Vec::new();
            let mut after_completed_multiline_table = false;
            for (pi, para) in cell.paragraphs.iter().enumerate() {
                let para_is_empty_spacer = para.text.trim().is_empty() && para.controls.is_empty();
                let starts_after_completed_multiline_table =
                    after_completed_multiline_table && !para_is_empty_spacer;
                let mut comp =
                    crate::renderer::composer::compose_paragraph_in_context(para, styles);
                if cell.text_direction == 0 {
                    crate::renderer::composer::recompose_cell_lines_with_nested_tables(
                        &mut comp,
                        para,
                        inner_width,
                        cell.composition_line_wrap(crate::renderer::px_to_hwpunit(inner_width, self.dpi)),
                        styles,
                        self.dpi,
                        self.profile.get().stored_geometry_policy(),
                        self.profile.get().native_hwp5_layout(),
                        &self.single_line_overflow_cache,
                        |nested| self.nested_table_body_height(nested, styles),
                    );
                } else {
                    crate::renderer::composer::recompose_cell_lines_in_frame(
                        &mut comp,
                        para,
                        crate::renderer::composer::ParagraphBox::content_width_px(
                            inner_width,
                            self.dpi,
                        ),
                        styles,
                        self.dpi,
                        self.profile.get().stored_geometry_policy(),
                    );
                }
                // [#2279 axis A] 종전에는 comp.lines 빈 문단을 통째 skip 해 (a) 2단계
                // 중첩 표(빈 문단 소속)와 (b) 빈 문단 줄박스가 유닛에서 누락됐다 —
                // 86712 pi=172 r27 근거설명(25문단 + 3×12 + 5×4 내부표) 프래그먼트 합
                // 933px vs mt·한글 ~1402px 의 -448 주성분. 중첩 표는
                // calc_nested_table_height(행합+cs+outer margin, 측정 단일 출처),
                // 빈 문단은 #2169 em 줄박스 규칙으로 유닛화한다.
                // [#6776] **줄이 0개일 때만** TAC 그림을 함께 센다 — canonical 원장과 같은
                // 누락이 이 투영 경로들에도 있었다. 한쪽만 고치면 회계와 컷이 어긋나
                // 글자를 잃는다(실측 −324자). 줄이 있으면 TAC 그림은 이미 그 줄
                // 높이에 들어 있어 이중 계상이 된다.
                let nested_h: f64 = para
                    .controls
                    .iter()
                    .enumerate()
                    .map(|(index, ctrl)| match ctrl {
                        Control::Table(_) if comp.frame_owns_inline_table(index) => 0.0,
                        // [hwpx-cowork] 2026-12-22: 글자처럼 표를 제 저장 줄이 이미 품었으면(줄 높이 ≥ 표 전체 높이) 그 줄이 표의 몫이다 — 줄과 표를
                        // 둘 다 세면 칸이 표 높이만큼 길어진다. 한/글 2022 task2097 문단 3 행 1: 안쪽 줄 15410·6242 = 표 15128 + 282·5960 + 282,
                        // 행 44596(종전 두 표를 더 세어 다음 쪽으로 나뉘었다).
                        Control::Table(t)
                            if t.common.treat_as_char
                                && !crate::renderer::para_has_no_stored_line_segs(para)
                                && super::control_line_seg_index(para, index)
                                    .and_then(|owner| para.line_segs.get(owner))
                                    .is_some_and(|line| {
                                        hwpunit_to_px(line.line_height, self.dpi) + 0.5
                                            >= self.calc_nested_table_height(t, styles)
                                    }) =>
                        {
                            0.0
                        }
                        Control::Table(t) => self.calc_nested_table_height(t, styles),
                        Control::Picture(pic)
                            if pic.common.treat_as_char && comp.lines.is_empty() =>
                        {
                            hwpunit_to_px(pic.common.height.min(i32::MAX as u32) as i32, self.dpi)
                                + hwpunit_to_px(pic.common.margin.top as i32, self.dpi)
                                + hwpunit_to_px(pic.common.margin.bottom as i32, self.dpi)
                        }
                        _ => 0.0,
                    })
                    .sum();
                let empty_line_box = if comp.lines.is_empty()
                    && nested_h <= 0.0
                    && para.line_segs.is_empty()
                    && para.controls.is_empty()
                    && para.text.trim().is_empty()
                {
                    let fs = para
                        .char_shapes
                        .first()
                        .and_then(|cs| styles.char_styles.get(cs.char_shape_id as usize))
                        .map(|cs| cs.font_size)
                        .unwrap_or(0.0);
                    if fs > 0.0 {
                        fs
                    } else {
                        hwpunit_to_px(400, self.dpi)
                    }
                } else {
                    0.0
                };
                if comp.lines.is_empty() && nested_h <= 0.5 && empty_line_box <= 0.5 {
                    continue;
                }

                let para_style = styles.para_styles.get(para.para_shape_id as usize);
                if pi == 0 && pad_top > 0.5 {
                    cell_units.push((pad_top, false, 0.0, false, None));
                }
                if pi > 0 {
                    let spacing_before = para_style.map(|s| s.spacing_before).unwrap_or(0.0);
                    if spacing_before > 0.5 {
                        cell_units.push((spacing_before, false, 0.0, false, None));
                    }
                }
                for (li, line) in comp.lines.iter().enumerate() {
                    let raw_lh = hwpunit_to_px(line.line_height, self.dpi);
                    let corrected_h = match para_style {
                        Some(ps) => {
                            let max_fs = line
                                .runs
                                .iter()
                                .map(|r| {
                                    let ts = r.text_style(styles);
                                    if ts.font_size > 0.0 {
                                        ts.font_size
                                    } else {
                                        12.0
                                    }
                                })
                                .fold(0.0f64, f64::max);
                            crate::renderer::corrected_line_height_for_variant_synthetic(
                                raw_lh,
                                max_fs,
                                ps.line_spacing_type,
                                ps.line_spacing,
                                self.profile.get().hwp3_layout()
                                    && para.line_segs.is_empty()
                                    && !para.text.is_empty(),
                            )
                        }
                        None => raw_lh,
                    };
                    // [#2279 axis A] 문단 말미 줄간격은 셀의 마지막 문단에서만 탈락 —
                    // mt(calc_para_lines_height / #2211 include_trailing_ls)와 정합.
                    // 종전 per-문단 탈락은 25문단 셀에서 -83px 과소(86712 r27).
                    let is_cell_last_para = pi + 1 == cell.paragraphs.len();
                    let line_spacing = if li + 1 == comp.lines.len() && is_cell_last_para {
                        0.0
                    } else {
                        hwpunit_to_px(line.line_spacing, self.dpi)
                    };
                    cell_units.push((
                        corrected_h + line_spacing,
                        false,
                        corrected_h,
                        starts_after_completed_multiline_table && li == 0,
                        Some(pi),
                    ));
                }
                if nested_h > 0.5 {
                    cell_units.push((
                        nested_h,
                        false,
                        nested_h,
                        starts_after_completed_multiline_table,
                        Some(pi),
                    ));
                }
                if empty_line_box > 0.5 {
                    cell_units.push((
                        empty_line_box,
                        false,
                        empty_line_box,
                        starts_after_completed_multiline_table,
                        Some(pi),
                    ));
                }
                if pi + 1 < cell.paragraphs.len() {
                    let spacing_after = para_style.map(|s| s.spacing_after).unwrap_or(0.0);
                    if spacing_after > 0.5 {
                        cell_units.push((spacing_after, true, 0.0, false, None));
                    }
                }
                let completed_multiline_table = para
                    .controls
                    .iter()
                    .any(|control| matches!(control, Control::Table(table) if table.row_count > 1));
                if completed_multiline_table {
                    after_completed_multiline_table = true;
                } else if !para_is_empty_spacer {
                    after_completed_multiline_table = false;
                }
            }
            if pad_bottom > 0.5 {
                cell_units.push((pad_bottom, true, 0.0, false, None));
            }
            // [#2279 진단] 1×1 중첩 셀 프래그먼트 분해 — 동작 불변.
            if let Ok(pat) = std::env::var("RHWP_DIAG_MIXFRAG") {
                if cell.paragraphs.iter().any(|p| p.text.contains(&pat)) {
                    let total: f64 = cell_units.iter().map(|(h, _, _, _, _)| *h).sum();
                    eprintln!(
                        "DIAG_MIXFRAG cell paras={} units={} total={:.1} inner_w={:.2}",
                        cell.paragraphs.len(),
                        cell_units.len(),
                        total,
                        inner_width,
                    );
                    for (pi, para) in cell.paragraphs.iter().enumerate() {
                        let mut comp =
                            crate::renderer::composer::compose_paragraph_in_context(para, styles);
                        if cell.text_direction == 0 {
                            crate::renderer::composer::recompose_cell_lines_with_nested_tables(
                                &mut comp,
                                para,
                                inner_width,
                                cell.composition_line_wrap(crate::renderer::px_to_hwpunit(inner_width, self.dpi)),
                                styles,
                                self.dpi,
                                self.profile.get().stored_geometry_policy(),
                                self.profile.get().native_hwp5_layout(),
                                &self.single_line_overflow_cache,
                                |nested| self.nested_table_body_height(nested, styles),
                            );
                        } else {
                            crate::renderer::composer::recompose_cell_lines_in_frame(
                                &mut comp,
                                para,
                                crate::renderer::composer::ParagraphBox::content_width_px(
                                    inner_width,
                                    self.dpi,
                                ),
                                styles,
                                self.dpi,
                                self.profile.get().stored_geometry_policy(),
                            );
                        }
                        let nctl = para.controls.len();
                        eprintln!(
                            "  p[{pi}] lines={} text_len={} ctrls={} ls_stored={}",
                            comp.lines.len(),
                            para.text.chars().count(),
                            nctl,
                            para.line_segs.len(),
                        );
                    }
                }
            }
            if cell_units.len() > row_units.len() {
                row_units.resize(cell_units.len(), (0.0, true, 0.0, false, None));
            }
            for (idx, (h, trailing, content_h, starts_after_table, source_para_idx)) in
                cell_units.into_iter().enumerate()
            {
                if h > row_units[idx].0 {
                    row_units[idx] = (h, trailing, content_h, starts_after_table, source_para_idx);
                } else if (h - row_units[idx].0).abs() <= 0.5 {
                    row_units[idx].1 = row_units[idx].1 && trailing;
                    row_units[idx].2 = row_units[idx].2.max(content_h);
                    row_units[idx].3 = row_units[idx].3 || starts_after_table;
                    if row_units[idx].4 != source_para_idx {
                        row_units[idx].4 = None;
                    }
                }
            }
        }
        row_units
            .into_iter()
            .map(
                |(height, trailing, content_height, starts_after_table, source_para_idx)| {
                    NestedFlowFragment {
                        height,
                        hard_break_before: false,
                        stored_frame_break_before: false,
                        trailing,
                        content_height,
                        recursive: false,
                        starts_after_table,
                        source_para_idx,
                        recursive_block_prelude_role: RecursiveBlockPreludeRole::None,
                    }
                },
            )
            .collect()
    }

    /// [Issue #2214] 표 단위 nested-text flag에 대한 문단 로컬 기여 여부.
    /// 편집 경로와 table-wide 계산이 같은 predicate를 사용하도록 단일화한다.
    pub(crate) fn paragraph_contributes_to_table_nested_text_flag(paragraph: &Paragraph) -> bool {
        !paragraph.text.trim().is_empty()
            && paragraph
                .controls
                .iter()
                .any(|control| matches!(control, Control::Table(_)))
    }

    /// 문단이 정확히 하나의 1×1 자식 표를 host하는가.
    ///
    /// 저장 프레임 끝에서 이 형태의 표를 fragment로 푼 뒤 다음 문단 reset을
    /// 엄격히 보존할 때만 사용한다. 일반 문단 사이 reset의 orphan 완화와 분리한다.
    fn paragraph_hosts_single_cell_nested_table(paragraph: &Paragraph) -> bool {
        let mut tables = paragraph
            .controls
            .iter()
            .filter_map(|control| match control {
                Control::Table(table) => Some(table.as_ref()),
                _ => None,
            });
        matches!(
            (tables.next(), tables.next()),
            (Some(table), None) if table.row_count == 1 && table.col_count == 1
        )
    }

    /// 저장 행의 물리 상자와 이미 소비한 rowspan의 측정 제약을 구분한다.
    /// 온전한 자기 셀의 저장 상자가 있으면 그 상자가 남은 행의 높이를 소유한다.
    pub(crate) fn row_block_cut_physical_height(
        &self,
        table: &crate::model::table::Table,
        block: (usize, usize),
        row_metric: (usize, f64),
        start: &[usize],
        end: &[usize],
        styles: &ResolvedStyleSet,
    ) -> Option<f64> {
        let (row, measured_height) = row_metric;
        if let Some(minimum) =
            self.stored_complete_block_row_minimum(table, block, row, start, end, styles)
        {
            let content = self
                .row_block_cut_row_content_height(table, block.0, block.1, row, start, end, styles);
            return Some(minimum.max(content));
        }
        if !self.row_block_cut_uses_measured_height(table, block, row, start, end, styles) {
            return None;
        }
        let (bs, be) = block;
        let mut cells = Self::row_block_cells(table, bs, be);
        cells.sort_by_key(|cell| (cell.row, cell.col));
        let has_spent_covering_span = cells.iter().enumerate().any(|(index, cell)| {
            let len = self.cell_units(cell, table, styles).len();
            cell.row_span > 1
                && cell.row as usize <= row
                && row < cell.row as usize + cell.row_span as usize
                && len > 0
                && start.get(index).copied().unwrap_or(0) >= len
        });
        if !has_spent_covering_span
            || self.profile.get().session_edited()
            || self
                .render_normalization
                .borrow()
                .table_text_reflowed(table)
        {
            return Some(measured_height);
        }
        let shrink = i64::from(
            self.indexed_rowspan_declared_overflow_shrink(table)
                .get(row)
                .copied()
                .unwrap_or(0),
        );
        let own_cells = self.indexed_row_cut_cell_order(table, row);
        let mut source_height = 0i64;
        let mut closed_source_height: Option<i64> = None;
        for index in &own_cells {
            let cell = &table.cells[*index];
            let frame = i64::from(cell.height) - shrink;
            if cell.dirty_flag
                || cell.height >= 0x8000_0000
                || frame <= 0
                || !Self::cell_has_stored_line_segs(cell)
                || !crate::renderer::cell_vpos_ladder_is_intact(&cell.paragraphs)
                || cell.paragraphs.iter().any(|paragraph| {
                    paragraph.stored_text_partition_is_dirty()
                        || paragraph.cell_format_vpos_dirty
                        || !paragraph.controls.is_empty()
                        || paragraph.line_segs.iter().any(|line| {
                            line.vertical_pos < 0
                                || line.line_height <= 0
                                || line.tag
                                    & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
                                    != 0
                        })
                })
            {
                return Some(measured_height);
            }
            let source_bottom = cell
                .paragraphs
                .iter()
                .flat_map(|paragraph| &paragraph.line_segs)
                .map(|line| i64::from(line.vertical_pos) + i64::from(line.line_height))
                .max()
                .unwrap_or(0);
            let padding = cell.effective_padding(&table.padding);
            if source_bottom + i64::from(padding.top) + i64::from(padding.bottom) > frame {
                return Some(measured_height);
            }
            if source_bottom + i64::from(padding.top) + i64::from(padding.bottom) == frame {
                closed_source_height = Some(closed_source_height.unwrap_or(0).max(frame));
            }
            source_height = source_height.max(frame);
        }
        // The full table's measured row can contain a constraint from a span
        // whose content was consumed on an earlier page. Preserve the complete
        // remaining row's independently stored box, rather than either dropping
        // its blank band or carrying that spent constraint into this fragment.
        // A merely fitting line does not close an intentional blank band.
        // Require an independent stored line end plus effective padding to
        // close the tallest owning-cell frame; otherwise keep the measured band.
        Some(if closed_source_height != Some(source_height) {
            measured_height
        } else {
            hwpunit_to_px(source_height as i32, self.dpi)
        })
    }

    /// 일반 행의 텍스트 컷으로 표현되지 않는 병합 셀의 개체 유닛 소유.
    /// 제어 레코드의 존재 대신 현재 공통 조판 유닛을 확인한다.
    pub(crate) fn row_block_has_spanning_object_units(
        &self,
        table: &crate::model::table::Table,
        start_row: usize,
        end_row: usize,
        styles: &ResolvedStyleSet,
    ) -> bool {
        Self::row_block_cells(table, start_row, end_row)
            .into_iter()
            .filter(|cell| cell.row_span > 1)
            .any(|cell| {
                self.cell_units(cell, table, styles).iter().any(|unit| {
                    unit.non_inline_control_range.is_some()
                        || unit.nested_row.is_some()
                        || unit.nested_table_fragment.is_some()
                        || unit.mixed_nested_fragment
                })
            })
    }

    /// 내용이 잘리지 않은 저장 행은 원래 측정한 물리 높이를 보존한다.
    /// 걸침 셀의 일부 유닛이 이 조각에서 잘리면 콘텐츠 컷 높이를 계속 쓴다.
    pub(crate) fn row_block_cut_has_partial_stored_pictures(
        &self,
        table: &crate::model::table::Table,
        block: (usize, usize),
        start: &[usize],
        end: &[usize],
        styles: &ResolvedStyleSet,
    ) -> bool {
        let mut cells = Self::row_block_cells(table, block.0, block.1);
        cells.sort_by_key(|cell| (cell.row, cell.col));
        cells.iter().enumerate().any(|(index, cell)| {
            let len = self.cell_units(cell, table, styles).len();
            let su = start.get(index).copied().unwrap_or(0).min(len);
            let eu = end.get(index).copied().unwrap_or(len).clamp(su, len);
            cell.row_span > 1
                && eu > su
                && eu < len
                && crate::renderer::float_placement::stored_picture_cell_content_end_hu(cell)
                    .is_some()
        })
    }

    pub(crate) fn row_block_cut_uses_measured_height(
        &self,
        table: &crate::model::table::Table,
        block: (usize, usize),
        row: usize,
        start: &[usize],
        end: &[usize],
        styles: &ResolvedStyleSet,
    ) -> bool {
        // 온전한 저장 HWPX 행도 조판과 페인트에서 같은 물리 높이를 쓴다.
        // 부분 소비·편집·개체를 포함한 행은 기존 내용 컷 경로를 유지한다.
        let stored_hwpx_row = self.profile.get().hwpx_stored_layout()
            && !self.profile.get().session_edited()
            && !self
                .render_normalization
                .borrow()
                .table_text_reflowed(table)
            && table
                .cells
                .iter()
                .any(|cell| cell.row as usize == row && cell.row_span == 1)
            && table
                .cells
                .iter()
                .filter(|cell| cell.row as usize == row)
                .all(|cell| {
                    cell.paragraphs.iter().all(|paragraph| {
                        !paragraph.stored_text_partition_is_dirty()
                            && paragraph.controls.is_empty()
                            && !paragraph.line_segs.is_empty()
                            && paragraph.line_segs.iter().all(|seg| {
                                seg.tag
                                    & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
                                    == 0
                            })
                    })
                });
        if !(self.profile.get().hwp5_stored_pagination_layout() || stored_hwpx_row)
            || !self.whole_fragment_row_uses_measured_height(table, row)
        {
            return false;
        }
        let (bs, be) = block;
        // A confirmed opening frame splits the first row's physical band.
        // A spanning label can resume there while the later rows remain
        // complete source rows; its nonzero cursor must not erase their
        // independently stored blank bands.
        let starts_in_source_frame = !start.is_empty()
            && self.saved_block_reset_opening_frame_height(table, bs, start, styles).is_some();
        let mut cells = Self::row_block_cells(table, bs, be);
        cells.sort_by_key(|cell| (cell.row, cell.col));
        // 그림 앵커의 일부가 남아도 온전히 소비한 형제 행의 빈 공간은 사라지지 않는다.
        // 같은 저장 사다리의 선택 유닛이 그 행들의 물리 띠 안에 들어갈 때만 보존한다.
        let picture_band_height = (bs..be).try_fold(0.0, |sum, band_row| {
            let mut height = 0.0_f64;
            let mut complete = false;
            for (index, cell) in cells
                .iter()
                .enumerate()
                .filter(|(_, cell)| cell.row as usize == band_row && cell.row_span == 1)
            {
                let len = self.cell_units(cell, table, styles).len();
                let su = start.get(index).copied().unwrap_or(0).min(len);
                let eu = end.get(index).copied().unwrap_or(len).clamp(su, len);
                if eu > su {
                    if su != 0 || eu != len || cell.height == 0 || cell.height > i32::MAX as u32 {
                        return None;
                    }
                    complete = true;
                    height = height.max(hwpunit_to_px(cell.height as i32, self.dpi));
                }
            }
            Some(sum + if complete { height } else { 0.0 })
        });
        cells
            .into_iter()
            .enumerate()
            .filter(|(_, cell)| {
                cell.row as usize <= row && row < cell.row as usize + cell.row_span as usize
            })
            .all(|(index, cell)| {
                let units = self.cell_units(cell, table, styles);
                let len = units.len();
                let su = start.get(index).copied().unwrap_or(0).min(len);
                let eu = end.get(index).copied().unwrap_or(len).clamp(su, len);
                // Consuming a spanning cell's units does not consume every
                // physical row that it covers. This path uses the measured
                // height of this row, not the spanning cell's whole frame.
                // Preserve that row band while excluding its spent content;
                // a partly consumed cell still requires the cut-height path.
                (eu == len && (su == 0 || (cell.row_span > 1 && (su == len || (starts_in_source_frame && usize::from(cell.row) < row)))))
                    || (cell.row_span > 1
                        && eu > su
                        && crate::renderer::float_placement::stored_picture_cell_content_end_hu(
                            cell,
                        )
                        .is_some()
                        && picture_band_height.is_some_and(|band| {
                            let (_, _, top, bottom) = self.resolve_cell_padding(cell, table);
                            units[su..eu].iter().map(|unit| unit.height).sum::<f64>() + top + bottom
                                <= band
                        }))
            })
    }

    pub(crate) fn row_complete_cut_content_height(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        styles: &ResolvedStyleSet,
    ) -> f64 {
        self.cells_starting_on_row(table, row).filter(|cell| cell.row_span == 1)
            .map(|cell| {
                let end = self.cell_units(cell, table, styles).len();
                self.cell_cut_visible_height(cell, table, styles, 0, end)
            })
            .fold(0.0, f64::max)
    }

    /// 블록 컷의 내용 경계가 완전한 행 사이에 있는지 원본 유닛으로 확인한다.
    /// 걸침 셀의 내용이 남거나 다음 행 안에 저장 쪽 경계가 있으면 정규화하지 않는다.
    pub(crate) fn row_block_cut_is_complete_row_boundary(
        &self,
        table: &crate::model::table::Table,
        block: (usize, usize),
        row_end: usize,
        end: &[usize],
        styles: &ResolvedStyleSet,
    ) -> bool {
        self.profile.get().hwp5_stored_pagination_layout()
            && self.row_block_cut_closes_source_row(table, block, row_end, end, styles)
    }

    /// [hwpx-cowork] Unit ownership is independent of the container format.
    /// A caller with an authenticated HWPX opening frame can use this query
    /// without enabling the native-only physical-band normalization above.
    pub(crate) fn row_block_cut_closes_source_row(
        &self,
        table: &crate::model::table::Table,
        block: (usize, usize),
        row_end: usize,
        end: &[usize],
        styles: &ResolvedStyleSet,
    ) -> bool {
        let (bs, be) = block;
        if !(self.profile.get().hwp5_stored_pagination_layout()
            || self.profile.get().hwpx_stored_layout())
            || self.profile.get().session_edited()
            || self
                .render_normalization
                .borrow()
                .table_text_reflowed(table)
            || row_end <= bs
            || row_end >= be
            || !(bs..=row_end).all(|row| self.whole_fragment_row_uses_measured_height(table, row))
        {
            return false;
        }
        let mut cells = Self::row_block_cells(table, bs, be);
        cells.sort_by_key(|cell| (cell.row, cell.col));
        cells.into_iter().enumerate().all(|(index, cell)| {
            let units = self.cell_units(cell, table, styles);
            let selected = end.get(index).copied().unwrap_or(0);
            if (cell.row as usize) < row_end {
                selected == units.len()
            } else {
                selected == 0
                    && (cell.row as usize != row_end
                        || units.iter().skip(1).all(|unit| !unit.hard_break_before))
            }
        })
    }

    /// [Issue #2063] 표에 "가시 텍스트 + 중첩 표"를 가진 셀이 하나라도 있는지 직접 계산한다.
    /// predicate table scan과 test counter는 이 helper에만 둔다.
    fn compute_table_nested_text_flag(&self, table: &crate::model::table::Table) -> bool {
        #[cfg(test)]
        self.table_nested_text_flag_scan_count
            .set(self.table_nested_text_flag_scan_count.get() + 1);
        table.cells.iter().any(|cell| {
            cell.paragraphs
                .iter()
                .any(Self::paragraph_contributes_to_table_nested_text_flag)
        })
    }

    /// [Issue #2063] 표에 "가시 텍스트 + 중첩 표"를 가진 셀이 하나라도 있는지(표 단위 불변량).
    /// `cell_units_uncached` 안에서 셀마다 계산되면 O(셀²)(52,694² ≈ 28억)로 폭증하므로
    /// 표 포인터를 키로 1회만 계산해 캐시한다(`cell_units_cache` 와 동일 조판 경계에서 clear).
    fn table_has_visible_text_with_nested_table(&self, table: &crate::model::table::Table) -> bool {
        let key = table as *const crate::model::table::Table as usize;
        if let Some(&cached) = self.table_nested_text_flag_cache.borrow().get(&key) {
            return cached;
        }
        let flag = self.compute_table_nested_text_flag(table);
        self.table_nested_text_flag_cache
            .borrow_mut()
            .insert(key, flag);
        flag
    }

    /// [#4167] 문단의 cell-units 기여 지문 — 편집이 units 를 실제로 바꿨는지 판별용.
    ///
    /// units 산출이 읽는 문단 입력만 포함한다: line_segs 의 (vertical_pos, line_height,
    /// tag) 수열(개수 포함), controls 수, 공백/빈 문단 클래스. `text_start` 와
    /// `segment_width` 는 제자리 타이핑에도 매 키 변하지만 units 산출이 읽지 않으므로
    /// 제외한다(위 `cell_units_uncached` 전 구간 grep 근거). 인접 문단 결합(직전 끝
    /// seg·직후 첫 seg 참조)도 이 지문에 담긴 경계 seg 로 판별된다 — 지문 불변이면
    /// 이웃 기여도 불변이다.
    pub(crate) fn cell_paragraph_units_fingerprint(
        para: &crate::model::paragraph::Paragraph,
    ) -> u64 {
        use std::hash::{Hash, Hasher};
        let mut h = std::collections::hash_map::DefaultHasher::new();
        para.line_segs.len().hash(&mut h);
        for seg in &para.line_segs {
            seg.vertical_pos.hash(&mut h);
            seg.line_height.hash(&mut h);
            // units 산출이 tag 에서 읽는 비트는 synthetic 판별(bit 31)뿐이다. 원본
            // 로드 tag 의 여타 비트(예: 0x100000)는 reflow 가 재방출하지 않아 첫
            // 편집에서 무의미하게 지문을 바꾸므로 마스킹한다.
            (seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY).hash(&mut h);
        }
        para.controls.len().hash(&mut h);
        para.text.is_empty().hash(&mut h);
        para.text.trim().is_empty().hash(&mut h);
        h.finish()
    }

    /// [Issue #2214/#2424] 텍스트 편집 뒤 edited cell의 memoized units를 국소 무효화한다.
    ///
    /// cached owner flag가 false인데 edited paragraph가 false→true가 된 경우에만
    /// owner의 직접 cell units를 모두 제거하고, local witness로 flag를 true로 갱신한다.
    /// 삭제로 true→false가 되면 다른 cell의 contribution 여부를 알 수 없으므로 owner의
    /// 직접 cell units와 flag를 제거해 다음 접근에서 한 번만 다시 계산한다.
    /// 이 direct-key 제거는 predicate 재스캔이 아니며 nested/unrelated table cache는 보존한다.
    pub(crate) fn invalidate_cell_units_after_text_edit(
        &self,
        edited_cell: &crate::model::table::Cell,
        owner_table: &crate::model::table::Table,
        local_before: bool,
        local_after: bool,
        unit_fingerprint_unchanged: bool,
    ) {
        // 편집한 셀을 품은 중첩 표의 높이가 바뀔 수 있다. 어느 표인지 좁히지 않고 모두 버린다.
        self.nested_table_body_height_cache.borrow_mut().clear();
        self.nested_mixed_fragment_cache.borrow_mut().clear();
        self.nested_cut_height_cache.borrow_mut().clear();
        self.reflow_block_table_cache.borrow_mut().clear();
        let edited_cell_key = edited_cell as *const crate::model::table::Cell as usize;
        let owner_table_key = owner_table as *const crate::model::table::Table as usize;
        // [hwpx-cowork] 칸 글을 고치면 그 문단의 저장 줄 상태(재조판 호스트 판정의 입력)가 바뀔 수 있다 —
        // 이 표의 재조판 호스트 판정은 버리고 다음에 한 번 다시 센다(표 전체 스캔 1회).
        self.table_reflow_block_host_flag_cache
            .borrow_mut()
            .remove(&owner_table_key);
        let cached_owner_flag = self
            .table_nested_text_flag_cache
            .borrow()
            .get(&owner_table_key)
            .copied();
        let local_became_true = !local_before && local_after;
        let local_became_false = local_before && !local_after;

        if local_became_false {
            let mut cell_cache = self.cell_units_cache.borrow_mut();
            for cell in &owner_table.cells {
                let key = cell as *const crate::model::table::Cell as usize;
                cell_cache.remove(&key);
            }
            drop(cell_cache);
            self.table_nested_text_flag_cache
                .borrow_mut()
                .remove(&owner_table_key);
            return;
        }

        if local_became_true && cached_owner_flag == Some(false) {
            let mut cell_cache = self.cell_units_cache.borrow_mut();
            for cell in &owner_table.cells {
                let key = cell as *const crate::model::table::Cell as usize;
                cell_cache.remove(&key);
            }
            drop(cell_cache);
            self.table_nested_text_flag_cache
                .borrow_mut()
                .insert(owner_table_key, true);
            return;
        }

        // [#4167] 편집 문단의 units 기여 지문이 불변이면(제자리 타이핑 — 줄 수·높이
        // 불변) 캐시된 units 벡터 전체가 그대로 유효하다 — 거대 셀(수천 문단)의
        // 전량 recompose(11ms/키)를 생략한다. 지문이 다르면 종전대로 셀 단위 제거.
        if unit_fingerprint_unchanged {
            return;
        }
        self.cell_units_cache.borrow_mut().remove(&edited_cell_key);
        if local_became_true && cached_owner_flag.is_none() {
            // cell_units entry가 있으면 owner flag도 먼저 warm된다는 현재 cache invariant에
            // 따라 owner-wide eviction은 불필요하다. local witness로 future scan도 피한다.
            self.table_nested_text_flag_cache
                .borrow_mut()
                .insert(owner_table_key, true);
        }
    }

    /// 선택한 저장 그림과 빈 앵커 줄만 현재 조각의 정렬 높이를 소유한다.
    pub(super) fn stored_picture_cut_frame(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        cut: Option<(usize, usize)>,
    ) -> Option<StoredPictureCutFrame> {
        if !self.profile.get().hwp5_stored_pagination_layout()
            || self.profile.get().session_edited()
            || self
                .render_normalization
                .borrow()
                .cell_frame_reflowed(table, cell)
        {
            return None;
        }
        let source = crate::renderer::float_placement::stored_picture_cell_flow(cell)?;
        let units = self.cell_units(cell, table, styles);
        let (start, end) = cut.unwrap_or((0, units.len()));
        let (start, end) = (start.min(units.len()), end.min(units.len()));
        if start >= end {
            return None;
        }
        let consumed_hu =
            units[..start].iter().map(|unit| unit.height).sum::<f64>() * 7200.0 / self.dpi;
        // 가운데·아래 정렬은 첫 그림 위의 음수 앵커를 프레임 밖으로 다시 적용하지 않는다.
        // 위 정렬의 실제 음수 오프셋은 보존한다.
        let normalized_hu =
            if matches!(cell.vertical_align, crate::model::table::VerticalAlign::Top) {
                0.0
            } else {
                -f64::from(source.initial_offset_hu)
            };
        let shift_hu = normalized_hu - consumed_hu;
        let mut bottom_hu = 0.0_f64;
        let mut has_picture = false;
        for unit in &units[start..end] {
            let paragraph = &cell.paragraphs[unit.para_idx];
            for line in paragraph.line_segs.get(unit.vis_start..unit.vis_end)? {
                bottom_hu = bottom_hu.max(
                    f64::from(source.line_start_hu(unit.para_idx, line.vertical_pos))
                        + shift_hu
                        + f64::from(line.line_height),
                );
            }
            if let Some((first, last)) = unit.non_inline_control_range {
                for control in first..=last {
                    let Control::Picture(picture) = paragraph.controls.get(control)? else {
                        return None;
                    };
                    has_picture = true;
                    bottom_hu = bottom_hu.max(
                        f64::from(source.picture_start_hu(unit.para_idx, control))
                            + shift_hu
                            + f64::from(picture.common.height),
                    );
                }
            }
        }
        has_picture.then_some(StoredPictureCutFrame {
            source,
            shift_hu,
            content_height: bottom_hu * self.dpi / 7200.0,
        })
    }

    /// [#5585] 행을 선언 높이(`row_total`)로 그릴 때 보이는 내용이 있는 칸의 내용이 행 위에서
    /// 어디까지 내려오는가. `need` 는 행의 내용+안 여백 높이(칸 중 최댓값)다. 가운데·아래
    /// 정렬 칸은 남는 높이만큼 내용이 내려가므로 위 정렬보다 아래에서 끝난다. 칸별 내용이
    /// `need` 이하라 이 값은 보수적인 상한이다.
    pub(crate) fn row_aligned_content_bottom(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        need: f64,
        row_total: f64,
        styles: &ResolvedStyleSet,
    ) -> f64 {
        use crate::model::table::VerticalAlign;
        let slack = (row_total - need).max(0.0);
        table
            .cells
            .iter()
            .filter(|c| c.row as usize == row && c.row_span == 1)
            .filter(|cell| {
                self.cell_units(cell, table, styles)
                    .iter()
                    .any(|unit| Self::cell_unit_has_visible_content(cell, unit))
            })
            .map(|cell| match cell.vertical_align {
                VerticalAlign::Top => need,
                VerticalAlign::Center => need + slack / 2.0,
                VerticalAlign::Bottom => need + slack,
            })
            .fold(need, f64::max)
    }

    /// 실제 선택한 중첩 표 구간의 추가 점유 공간을 구한다. 종결 컷은 비종결 컷과
    /// 다른 뷰포트 꼬리를 소유할 수 있으므로 끝 컷을 `units.len()-1`로 추정하지 않는다.
    pub(in crate::renderer) fn row_cut_mixed_nested_reserve(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        start_cut: &[usize],
        end_cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> f64 {
        let mut cells: Vec<_> = self.cells_starting_on_row(table, row).filter(|cell| cell.row_span == 1)
            .collect();
        cells.sort_by_key(|cell| cell.col);
        cells
            .iter()
            .enumerate()
            .map(|(i, cell)| {
                let units = self.cell_units(cell, table, styles);
                let start = start_cut.get(i).copied().unwrap_or(0).min(units.len());
                let end = end_cut
                    .get(i)
                    .copied()
                    .unwrap_or(units.len())
                    .clamp(start, units.len());
                self.mixed_nested_flow_extra_from_cut(cell, table, styles, start, end)
            })
            .fold(0.0, f64::max)
    }

    /// 원본 내용의 컷을 선택한 뒤 해당 중첩 뷰포트의 물리 공간을 예약한다.
    /// 재시도마다 내용 예산을 줄이고, 선택 컷이 더 이상 바뀌지 않으면 종료한다.
    /// 분할할 수 없는 첫 유닛을 소비해 진행하는 기존 규칙은 유지하며, 호출자는
    /// 이와 동일한 컷으로 실제 배치 높이를 측정한다.
    pub(crate) fn advance_row_cut_with_mixed_nested_reserve(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        start_cut: &[usize],
        content_budget: f64,
        styles: &ResolvedStyleSet,
    ) -> (RowCutResult, f64) {
        let mut budget = content_budget;
        let mut cut = self.advance_row_cut(table, row, start_cut, budget, styles);
        loop {
            let reserve =
                self.row_cut_mixed_nested_reserve(table, row, start_cut, &cut.end_cut, styles);
            let available = (content_budget - reserve).max(0.0);
            // [hwpx-cowork] 2026-11-27 표 조각 원칙 6(HU 통일): 혼합 중첩 예비 재시도의 자기 값 되비교 — 남은 자리(차례 2 본체가 옛 scan 과 함께 지움).
            if crate::renderer::typeset::table_piece::engine_hu_le(cut.consumed_height, available, self.dpi)
                || available >= budget
            {
                return (cut, budget);
            }
            budget = available;
            let next = self.advance_row_cut(table, row, start_cut, budget, styles);
            if next.end_cut == cut.end_cut {
                return (next, budget);
            }
            cut = next;
        }
    }

    /// 줄 범위(line_ranges)에 해당하는 셀 콘텐츠의 실제 렌더링 높이를 계산한다.
    /// compute_cell_line_ranges()의 결과를 받아서, 렌더링될 줄들의 높이를 합산한다.
    /// MeasuredCell 규칙: 첫 문단 spacing_before 없음, 마지막 문단 spacing_after 없음,
    /// 셀 마지막 줄 line_spacing 제외.
    pub(crate) fn calc_visible_content_height_from_ranges(
        &self,
        composed_paras: &[ComposedParagraph],
        paragraphs: &[crate::model::paragraph::Paragraph],
        line_ranges: &[(usize, usize)],
        styles: &ResolvedStyleSet,
    ) -> f64 {
        self.calc_visible_content_height_from_ranges_with_offset(
            composed_paras,
            paragraphs,
            line_ranges,
            styles,
            0.0,
        )
    }

    /// calc_visible_content_height_from_ranges 의 확장판 — split_start 의 content_offset 을 받아서
    /// 한 페이지보다 큰 nested table 의 잔여 높이를 정확히 계산한다.
    /// [Task #362] split_start 시 nested table 잔여 높이 누락으로 row 높이가 잘못 계산되는 결함 정정.
    pub(crate) fn calc_visible_content_height_from_ranges_with_offset(
        &self,
        composed_paras: &[ComposedParagraph],
        paragraphs: &[crate::model::paragraph::Paragraph],
        line_ranges: &[(usize, usize)],
        styles: &ResolvedStyleSet,
        content_offset: f64,
    ) -> f64 {
        let para_count = paragraphs.len();
        let mut total = 0.0;
        let mut cum_pos = 0.0f64; // 누적 콘텐츠 위치 (compute_cell_line_ranges 와 동일)
        let first_visible_pi = line_ranges.iter().position(|&(s, e)| s < e);
        let _last_visible_pi = line_ranges.iter().rposition(|&(s, e)| s < e);
        for (pi, ((comp, para), &(start, end))) in composed_paras
            .iter()
            .zip(paragraphs.iter())
            .zip(line_ranges.iter())
            .enumerate()
        {
            let para_style = styles.para_styles.get(para.para_shape_id as usize);
            let is_last_para = pi + 1 == para_count;
            let line_count = comp.lines.len();
            let spacing_before = crate::renderer::cell_paragraph_spacing::paragraph_before(
                para,
                pi,
                para_style.map(|s| s.spacing_before).unwrap_or(0.0),
                self.dpi,
            )
            .occupied_before();
            let spacing_after = if !is_last_para || styles.flow_options.keep_cell_tail(para) {
                para_style.map(|s| s.spacing_after).unwrap_or(0.0)
            } else {
                0.0
            };
            let has_table_in_para = para.controls.iter().any(|c| matches!(c, Control::Table(_)));

            // [Task #362] nested table paragraph 의 실제 콘텐츠 높이
            // (compute_cell_line_ranges 와 동일한 시멘틱)
            let para_h = if line_count == 0 || has_table_in_para {
                // [#6776] **줄이 0개일 때만** TAC 그림을 함께 센다 — canonical 원장과 같은
                // 누락이 이 투영 경로들에도 있었다. 한쪽만 고치면 회계와 컷이 어긋나
                // 글자를 잃는다(실측 −324자). 줄이 있으면 TAC 그림은 이미 그 줄
                // 높이에 들어 있어 이중 계상이 된다.
                let nested_h: f64 = para
                    .controls
                    .iter()
                    .map(|ctrl| match ctrl {
                        Control::Table(t) => self.calc_nested_table_height(t, styles),
                        Control::Picture(pic) if pic.common.treat_as_char && line_count == 0 => {
                            hwpunit_to_px(pic.common.height.min(i32::MAX as u32) as i32, self.dpi)
                                + hwpunit_to_px(pic.common.margin.top as i32, self.dpi)
                                + hwpunit_to_px(pic.common.margin.bottom as i32, self.dpi)
                        }
                        _ => 0.0,
                    })
                    .sum();
                if line_count == 0 {
                    let h = if nested_h > 0.0 {
                        nested_h
                    } else {
                        hwpunit_to_px(400, self.dpi)
                    };
                    spacing_before + h + spacing_after
                } else {
                    let line_based_h: f64 = comp
                        .lines
                        .iter()
                        .enumerate()
                        .map(|(li, line)| {
                            let h = hwpunit_to_px(line.line_height, self.dpi);
                            let ls = hwpunit_to_px(line.line_spacing, self.dpi);
                            let is_cell_last_line = is_last_para && li + 1 == line_count;
                            let mut lh = if !is_cell_last_line || styles.flow_options.keep_cell_tail(para) { h + ls } else { h };
                            if li == 0 {
                                lh += spacing_before;
                            }
                            if li == line_count - 1 {
                                lh += spacing_after;
                            }
                            lh
                        })
                        .sum();
                    nested_h.max(line_based_h)
                }
            } else {
                0.0 // 일반 line 단위 처리는 아래 분기에서
            };

            // nested table paragraph 처리
            if (line_count == 0 || has_table_in_para) && start < end {
                // [Task #362] 한 페이지보다 큰 nested table 분할: 시작 위치가 offset 이전이면
                // 잔여 = para_end_pos - max(content_offset, para_start_pos)
                let para_start_pos = cum_pos;
                let para_end_pos = cum_pos + para_h;
                if content_offset > 0.0
                    && para_start_pos < content_offset
                    && para_end_pos > content_offset
                {
                    // 분할 케이스: offset 이후의 잔여만 누적
                    total += para_end_pos - content_offset;
                } else if content_offset > 0.0 && para_end_pos <= content_offset {
                    // 이전 페이지에서 다 표시됨
                } else {
                    // 전체 표시
                    total += para_h;
                }
                cum_pos = para_end_pos;
                continue;
            }

            if start >= end {
                // 보이지 않는 일반 paragraph: cum_pos 만 진행
                if has_table_in_para || line_count == 0 {
                    cum_pos += para_h;
                } else {
                    let line_based_h: f64 = comp
                        .lines
                        .iter()
                        .enumerate()
                        .map(|(li, line)| {
                            let h = hwpunit_to_px(line.line_height, self.dpi);
                            let ls = hwpunit_to_px(line.line_spacing, self.dpi);
                            let is_cell_last_line = is_last_para && li + 1 == line_count;
                            let mut lh = if !is_cell_last_line || styles.flow_options.keep_cell_tail(para) { h + ls } else { h };
                            if li == 0 {
                                lh += spacing_before;
                            }
                            if li == line_count - 1 {
                                lh += spacing_after;
                            }
                            lh
                        })
                        .sum();
                    cum_pos += line_based_h;
                }
                continue;
            }

            let is_visible_first = Some(pi) == first_visible_pi;
            // spacing_before: 렌더링되는 첫 문단에서는 적용하지 않음
            if start == 0 && !is_visible_first {
                total += spacing_before;
            }
            for li in start..end {
                if li < line_count {
                    let line = &comp.lines[li];
                    let h = hwpunit_to_px(line.line_height, self.dpi);
                    let is_cell_last_line = is_last_para && li + 1 == line_count;
                    if !is_cell_last_line || styles.flow_options.keep_cell_tail(para) {
                        total += h + hwpunit_to_px(line.line_spacing, self.dpi);
                    } else {
                        total += h;
                    }
                }
            }
            // spacing_after: 마지막 문단에서는 적용하지 않음
            if end == comp.lines.len() && end > start {
                total += spacing_after;
            }
            // cum_pos 갱신 (전체 paragraph 가 차지하는 위치)
            let line_based_h: f64 = comp
                .lines
                .iter()
                .enumerate()
                .map(|(li, line)| {
                    let h = hwpunit_to_px(line.line_height, self.dpi);
                    let ls = hwpunit_to_px(line.line_spacing, self.dpi);
                    let is_cell_last_line = is_last_para && li + 1 == line_count;
                    let mut lh = if !is_cell_last_line || styles.flow_options.keep_cell_tail(para) { h + ls } else { h };
                    if li == 0 {
                        lh += spacing_before;
                    }
                    if li == line_count - 1 {
                        lh += spacing_after;
                    }
                    lh
                })
                .sum();
            cum_pos += line_based_h;
        }
        total
    }
}

#[cfg(test)]
#[path = "../../../tests/cases/stored_negative_spacing.rs"]
mod stored_negative_spacing_tests;

#[cfg(test)]
#[path = "../typeset/table/piece/cut_tests.rs"]
mod row_cut_tests;
