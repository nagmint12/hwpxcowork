//! 부동 개체의 흐름 예약과 실제 배치가 함께 쓰는 프레임.

mod column_frame;
mod column_ole;
mod first_line;
pub use column_frame::StoredColumnFrame;
pub use first_line::FloatPushedFirstLine;
mod stored_column_spacing;
pub(crate) use column_ole::column_ole_placement;
mod overlay_outer_frame;
pub(crate) use overlay_outer_frame::overlay_table_outer_margin_left_hu;
pub use stored_column_spacing::StoredColumnTopSpacing;

mod picture_box;
pub(crate) use picture_box::{ picture_outer_box,
};
mod picture_anchor;
pub(crate) use picture_anchor::stored_picture_anchor_delta;

use std::ops::Range;

use crate::model::control::Control;
use crate::model::image::Picture;
use crate::model::paragraph::Paragraph;
use crate::model::shape::{
    CommonObjAttr, HorzAlign, HorzRelTo, TextFlow, TextWrap, VertAlign, VertRelTo,
};
use crate::model::style::Alignment;
use crate::model::table::{Table, TablePageBreak};
use crate::model::HwpUnit;

use super::hwpunit_to_px;
use super::layout::picture_flow_frame_size_hu;
use super::layout_frame::{FrameExclusion, FrameExclusionPolicy};
use super::page_layout::LayoutRect;



/// Complete original line boxes, including intentional empty lines, in one
/// natural cell frame. Its last advance does not enlarge the closing ink box.
pub(crate) fn stored_plain_cell_ink_height(cell: &crate::model::table::Cell) -> Option<i32> {
    use crate::model::paragraph::LineSeg;
    if cell.dirty_flag || cell.text_direction != 0 || cell.height >= 0x8000_0000 {
        return None;
    }
    let mut ink_end = 0_i32;
    let mut first = true;
    for para in &cell.paragraphs {
        if !para.controls.is_empty()
            || para.column_type != crate::model::paragraph::ColumnBreakType::None
            || para.stored_text_partition_is_dirty()
            || para.cell_format_vpos_dirty
            || para.line_segs.is_empty()
        {
            return None;
        }
        for line in &para.line_segs {
            if line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
                || line.line_height <= 0
                || line.line_spacing < 0
                || line.vertical_pos < ink_end
                || (first && line.vertical_pos != 0)
            {
                return None;
            }
            ink_end = line.vertical_pos.checked_add(line.line_height)?;
            first = false;
        }
    }
    (!first).then_some(ink_end)
}

/// Every saved row closes at the same declared horizontal table boundary.
/// A nested table may extend beyond its parent's content area; shrinking a
/// complete source grid invalidates its line metrics and cell boundaries.
/// 호출자는 실제 표의 재조판 여부를 확인한다. 다른 문단의 편집 여부는
/// 이 표의 완전한 열 구획을 무효화하는 근거가 아니다.
pub(crate) fn stored_complete_column_frame(table: &Table) -> bool {
    // [hwpx-cowork] 2026-11-27 열기 시간: 두 조건 모두 부작용 없는 판정이라 값싼 '저장 줄 있음'을 먼저 본다.
    // 저장 줄 없는 칸이 하나라도 있으면 첫 칸에서 끝난다 — 열 격자 검사(칸 전체 + 행마다 할당)는 쪽 나눔에서
    // 조각마다 불려 1,000쪽 단일 표(칸 17,996개, 저장 줄 없음) 열기 17초 가운데 5.9초를 썼다. 결과는 같다.
    table.cells.iter().all(|cell| {
        cell.paragraphs
            .iter()
            .all(|paragraph| !super::para_has_no_stored_line_segs(paragraph))
    }) && complete_declared_column_grid(table)
}

/// 원본 셀의 열 소속과 선언 폭이 모든 행에서 같은 그리드를 닫는가.
/// 글줄 캐시는 문자 배치의 근거이며, 그 결측은 원본 열 너비를 축소할 명령이 아니다.
/// 저장 글줄까지 필요한 세로 프레임 소비자는 위의 별도 인증을 유지한다.
pub(crate) fn complete_declared_column_grid(table: &Table) -> bool {
    let rows = usize::from(table.row_count);
    let cols = usize::from(table.col_count);
    if rows == 0 || cols == 0 || table.common.width == 0 {
        return false;
    }
    let mut widths = vec![0_i64; rows];
    let mut ownership = vec![vec![false; cols]; rows];
    for cell in &table.cells {
        let r = usize::from(cell.row);
        let c = usize::from(cell.col);
        let rs = usize::from(cell.row_span);
        let cs = usize::from(cell.col_span);
        if rs == 0
            || cs == 0
            || r + rs > rows
            || c + cs > cols
            || cell.dirty_flag
            || cell.paragraphs.is_empty()
            || cell
                .paragraphs
                .iter()
                .any(|p| p.stored_text_partition_is_dirty() || p.cell_format_vpos_dirty)
        {
            return false;
        }
        for row in r..r + rs {
            if ownership[row][c..c + cs].iter().any(|owned| *owned) {
                return false;
            }
            ownership[row][c..c + cs].fill(true);
            widths[row] +=
                i64::from(cell.width) - i64::from(table.cell_spacing) * cs.saturating_sub(1) as i64;
        }
    }
    widths.iter().zip(&ownership).all(|(width, owned)| {
        owned.iter().all(|owned| *owned)
            && *width + table.inner_cell_spacing_hu(cols) + i64::from(table.outer_cell_spacing_hu())
                == i64::from(table.common.width)
    })
}


/// Physical TopAndBottom picture band shared by saved-fragment reservation
/// and a reflowed host's published successor origin. The host-relative offset
/// is applied by the caller: a deferred band has already consumed that offset.
fn topbottom_picture_band_height(picture: &Picture, dpi: f64) -> Option<f64> {
    use crate::model::shape::CaptionDirection;
    let common = &picture.common;
    if common.treat_as_char
        || !common.flow_with_text
        || common.text_wrap != TextWrap::TopAndBottom
        || common.vert_rel_to != VertRelTo::Para
        || common.layout_vert_align() != VertAlign::Top
        || picture
            .caption
            .as_ref()
            .is_some_and(|caption| caption.direction != CaptionDirection::Bottom)
    {
        return None;
    }
    // [hwpx-cowork] 2026-11-30 K11b(P30 ②): 띠 높이 = 차지 상자 기록의 흐름 높이(몸 + 바깥 여백(음수 → 0, E-02) + 아래 캡션 + 간격).
    // 종전에는 여기서 몸·여백(음수 그대로)·캡션을 따로 더했다.
    let record = super::object_alignment::picture_box_hu(picture, None, false);
    if record.body_height <= 0 {
        return None;
    }
    Some(record.occupied_px(dpi).outer_height())
}


/// An empty reflowed anchor keeps the complete block's physical advance even
/// though its text line is short. Parallel pictures share a band, not a sum.
/// Absolute/upward anchors and visible host text retain their separate paths.
pub(crate) fn reflow_picture_host_advance(para: &Paragraph, dpi: f64) -> Option<f64> {
    if !para.text.trim().is_empty() || para.line_segs.len() != 1 || para.controls.is_empty() {
        return None;
    }
    let mut advance = 0.0f64;
    for control in &para.controls {
        let Control::Picture(picture) = control else {
            return None;
        };
        let offset = signed_hwpunit(picture.common.vertical_offset);
        if offset < 0 {
            return None;
        }
        advance =
            advance.max(hwpunit_to_px(offset, dpi) + topbottom_picture_band_height(picture, dpi)?);
    }
    Some(advance)
}

/// A reflowed empty block-table host shares its line origin with its tables.
/// Column definitions configure that flow; they do not create an extra line.
/// A following empty paragraph remains a separate line, as do text, fields,
/// TAC objects and stored line boxes.
///
/// [hwpx-cowork] 2026-12-01 (mwu2xx 구역 3 표 114·136): 다음 문단 위끝 = max(줄 + 문단 아래 간격, 세로 오프셋 + 표)(한/글 실측 —
/// 본문 틀 길 host 뒤 흐름과 같은 규칙). 양수 세로 오프셋도 받는다(띠 = 오프셋 + 표). 반환은 아래 간격을 뺀 몫 — 부르는 쪽이 아래 간격을 따로
/// 더한다. 한/글 2022 칸 줄 기록: 표 114 칸 문단 0(안쪽 표 오프셋 1088·높이 13078, 아래 간격 1000) 다음 문단 = 14166.
/// 음수 오프셋은 실측이 없어 종전대로 받지 않는다.
pub(crate) fn reflow_block_table_host_occupied_height(
    para: &Paragraph,
    line_height: f64,
    table_height: f64,
    spacing_after: f64,
    dpi: f64,
) -> Option<f64> {
    if !crate::renderer::para_has_no_stored_line_segs(para) || !para.text.is_empty() {
        return None;
    }
    let mut offset_hu: Option<i32> = None;
    for control in &para.controls {
        match control {
            Control::Table(table)
                if !table.common.treat_as_char
                    && table.common.flow_with_text
                    && table.common.text_wrap == TextWrap::TopAndBottom
                    && table.common.vert_rel_to == VertRelTo::Para
                    && table.common.layout_vert_align() == VertAlign::Top
                    && signed_hwpunit(table.common.vertical_offset) >= 0 =>
            {
                let offset = signed_hwpunit(table.common.vertical_offset);
                offset_hu = Some(offset_hu.map_or(offset, |known: i32| known.min(offset)));
            }
            Control::ColumnDef(_) => {}
            _ => return None,
        }
    }
    let offset = crate::renderer::hwpunit_to_px(offset_hu?, dpi);
    Some(block_table_host_band_share(line_height, offset + table_height, spacing_after))
}

/// [hwpx-cowork] 2026-12-01: 자리차지 표 host 문단의 몫 = max(줄 + 문단 아래 간격, 띠 끝) − 아래 간격(부르는 쪽이 아래
/// 간격을 따로 더한다). `band_end` = 문단 위에서 잰 표 띠 끝(세로 오프셋 + 표 차지 높이). 측정(`height_measurer`)·칸 유닛(`cut.rs`)·칸 문단 원점
/// (`reflow_block_cell.rs` → 그리기 `sequential_nested_cell_layout`)이 이 셈 하나를 읽는다 — 한/글 2022 칸 줄 기록(m5 cells
/// `k9eb/oracle-cells-b5u`) mwu2xx 구역 3 표 114: 문단 1 = 14166 = 1088 + 13078(줄 800 + 간격 500 보다 띠가 큼), 표 136: 문단 2 = 22481.
pub(crate) fn block_table_host_band_share(line_height: f64, band_end: f64, spacing_after: f64) -> f64 {
    (line_height + spacing_after).max(band_end) - spacing_after
}

/// 제한 없는 문단 기준 자리차지 개체는 셀 내용 clip 밖에서도 그린다.
/// 실제 개체 주소는 CellContext로 보존하며 부모 글줄의 clip은 유지한다.
pub(crate) fn unrestricted_cell_float(common: &CommonObjAttr) -> bool {
    !common.treat_as_char
        && !common.flow_with_text
        && common.text_wrap == TextWrap::TopAndBottom
        && common.vert_rel_to == VertRelTo::Para
}

/// 조정 가능한 재조판 표는 셀의 선언 최소 높이와 현재 내용으로 행을 구성한다.
/// 단일 행도 개체의 이전 바깥 높이를 최소값으로 다시 받으면 줄 수가 줄어든 뒤
/// 빈 공간과 Center 이동이 남는다. 보호·noAdjust·저장 줄 표는 원래 프레임을 쓴다.
pub(crate) fn reflow_table_uses_row_height_constraints(table: &Table) -> bool {
    !table.common.treat_as_char
        && !table.common.size_protect
        && table.raw_table_record_attr & 0x08 == 0
        && table.row_count > 0
        && !table.cells.is_empty()
        && table.cells.iter().all(|cell| {
            !cell.paragraphs.is_empty()
                && cell
                    .paragraphs
                    .iter()
                    .all(crate::renderer::para_has_no_stored_line_segs)
        })
}


/// 자리차지 개체가 흐름에 추가하는 문단 기준 앞 공간.
/// 음수 오프셋은 앞 공간을 만들지 않는다. 셀의 가운데 정렬도 이 점유 프레임을
/// 소비하므로 음수 저장값을 별도의 정렬 이동으로 다시 적용하지 않는다.
pub(crate) fn topbottom_flow_vertical_offset_hu(common: &CommonObjAttr) -> i32 {
    signed_hwpunit(common.vertical_offset).max(0)
}

/// [hwpx-cowork] 2026-11-26 R8C-2: 칸·글상자 목록의 문단 기준 개체가 걸리는 줄을 위아래 개체처럼 **아래로 미는가**.
/// 위아래(`TopAndBottom`)는 늘, 어울림(Square·Tight·Through)은 글이 흐를 쪽(`text_flow`)에 남은 폭이 최소 줄 조각
/// 1440HU 보다 작을 때. `reference_width_hu` = 목록(칸·글상자) 안쪽 폭, 가로 자리는
/// `HeightMeasurer::object_horizontal_band`(단·문단 기준이 아니면 자리를 모름 — 막는다고 본다).
/// 한/글 2022 값 r8csq: 옆 자리 없는 어울림 그림(폭 = 안쪽 폭) 오프셋 3000 은 칸·글상자 모두 줄 0·7000·8980(위아래와 같음),
/// 옆 자리 있는 어울림(남은 폭 22000)은 걸린 줄이 옆(x 20000)으로.
pub(crate) fn list_object_blocks_lines(common: &CommonObjAttr, reference_width_hu: i64) -> bool {
    if common.treat_as_char || !common.flow_with_text || common.vert_rel_to != VertRelTo::Para {
        return false;
    }
    match common.text_wrap {
        TextWrap::TopAndBottom => true,
        TextWrap::Square | TextWrap::Tight | TextWrap::Through => {
            const MIN_SIDE_HU: i64 = 1440;
            let (left, right, _) =
                crate::renderer::height_measurer::HeightMeasurer::object_horizontal_band(common, reference_width_hu, 0.0);
            let room_left = left.max(0);
            let room_right = (reference_width_hu - right).max(0);
            let room = match common.text_flow {
                crate::model::shape::TextFlow::LeftOnly => room_left,
                crate::model::shape::TextFlow::RightOnly => room_right,
                crate::model::shape::TextFlow::BothSides | crate::model::shape::TextFlow::LargestOnly => {
                    room_left.max(room_right)
                }
            };
            room < MIN_SIDE_HU
        }
        _ => false,
    }
}

/// A non-overlapping, paragraph-flow table's top caption belongs to the
/// occupied outer box. A negative offset cannot move that caption before
/// the accepted flow origin while only the table body is checked for overlap.
pub(crate) fn captioned_table_flow_vertical_offset_hu(table: &Table) -> i32 {
    let common = &table.common;
    if !common.treat_as_char
        && common.flow_with_text
        && !common.allow_overlap
        && common.text_wrap == TextWrap::TopAndBottom
        && common.vert_rel_to == VertRelTo::Para
        && common.layout_vert_align() == VertAlign::Top
        && table
            .caption
            .as_ref()
            .is_some_and(|caption| caption.direction == crate::model::shape::CaptionDirection::Top)
    {
        topbottom_flow_vertical_offset_hu(common)
    } else {
        signed_hwpunit(common.vertical_offset)
    }
}

/// 위쪽 정렬 자리차지 도형의 잉크는 바깥 상자의 위 여백 안쪽에서 시작한다.
/// 조판의 점유 높이와 실제 도형·후속 본문 배치가 같은 값을 소비한다.
pub(crate) fn topbottom_shape_top_margin_hu(common: &CommonObjAttr) -> i32 {
    if !common.treat_as_char
        && common.text_wrap == TextWrap::TopAndBottom
        && matches!(common.layout_vert_align(), VertAlign::Top | VertAlign::Inside)
    {
        i32::from(common.margin.top)
    } else {
        0
    }
}

/// [#8399] 본문 줄 옆에 흐르는(어울림·Tight·Through) 비-TAC 도형.
///
/// 한/글은 이 도형의 위치 오프셋을 **바깥 여백 상자의 원점**으로 읽는다. 잉크는 여백만큼
/// 안쪽에서 시작하고(가로 #5808), 본문 줄은 바깥 상자 전체로 깎인다. 한/글 2024 실측
/// (60×20mm 글상자, 바깥 여백 283):
///
/// ```text
///   오프셋(용지)     잉크 왼쪽·위        깎인 줄
///   8504 · 13000    8787 · 13283       cs=17574 (= 0 + 283+17008+283)
///   36000 · 9922    36283 · 10205      sw=27496 (= 36000 − 본문 왼쪽 8504)
/// ```
///
/// Tight·Through 글상자도 한/글은 Square 로 저장하고 같은 자리에 그린다. 그림은 오프셋이
/// 잉크 원점이다(#3821) — 이 규칙은 도형에만 적용한다.
pub(crate) fn shape_wraps_beside_text(common: &CommonObjAttr) -> bool {
    !common.treat_as_char
        && matches!(
            common.text_wrap,
            TextWrap::Square | TextWrap::Tight | TextWrap::Through
        )
}

/// [#8399] 위쪽 정렬 어울림 도형의 잉크는 바깥 상자의 위 여백 안쪽에서 시작한다.
pub(crate) fn beside_shape_top_margin_hu(common: &CommonObjAttr) -> i32 {
    if shape_wraps_beside_text(common)
        && matches!(common.layout_vert_align(), VertAlign::Top | VertAlign::Inside)
    {
        i32::from(common.margin.top)
    } else {
        0
    }
}

/// 글 앞/뒤 도형도 위치 오프셋은 바깥 상자를 지정한다. 흐름을 깎지 않는
/// 것과 잉크 원점의 안쪽 여백은 독립적이다 (한컴 Print container-charts).
pub(crate) fn overlay_shape_margin_origin_hu(common: &CommonObjAttr) -> (i32, i32) {
    if common.treat_as_char
        || !matches!(
            common.text_wrap,
            TextWrap::InFrontOfText | TextWrap::BehindText
        )
    {
        return (0, 0);
    }
    (
        if matches!(common.horz_align, HorzAlign::Left | HorzAlign::Inside) {
            i32::from(common.margin.left)
        } else {
            0
        },
        if matches!(common.layout_vert_align(), VertAlign::Top | VertAlign::Inside) {
            i32::from(common.margin.top)
        } else {
            0
        },
    )
}

/// 빈 개체 앵커의 줄·흐름에 아무것도 더하지 않는 제어인가.
///
/// 구역·단 설정과, 쪽·종이 기준으로 떠 있는 그림·도형은 앵커 줄을 차지하지도
/// 그 줄 위치에 기대지도 않는다. 표 셀에 그림을 넣으면 그림이 표 문단의 형제
/// 제어로 붙는데(#1151), 이것 때문에 문단이 표 하나만 든 앵커가 아니게 되면
/// 표 바깥 여백 상자가 흐름에서 빠져 표와 뒤 문단이 여백만큼 올라간다.
pub(crate) fn control_leaves_table_anchor_empty(control: &Control) -> bool {
    match control {
        Control::SectionDef(_) | Control::ColumnDef(_) => true,
        Control::Picture(picture) => detached_from_anchor_line(&picture.common),
        Control::Shape(shape) => detached_from_anchor_line(shape.common()),
        _ => false,
    }
}

fn detached_from_anchor_line(common: &crate::model::shape::CommonObjAttr) -> bool {
    !common.treat_as_char && matches!(common.vert_rel_to, VertRelTo::Paper | VertRelTo::Page)
}

/// 저장 TAC 줄과 그 줄 아래의 부동 표는 각각 별도의 바깥 프레임을 소유한다.
/// 빈 문자열만으로 줄이 비었다고 판단하지 않고 TAC의 외곽 band를 확인한다.
pub(crate) fn stored_inline_host_has_separate_float_frame(para: &Paragraph, table: &Table) -> bool {
    let [line] = para.line_segs.as_slice() else {
        return false;
    };
    if !para.text.is_empty()
        || para.stored_text_partition_is_dirty()
        || para.cell_format_vpos_dirty
        || line.vertical_pos < 0
        || line.line_height <= 0
        || line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        || table.common.treat_as_char
        || !is_para_topbottom_float(&table.common)
        || signed_hwpunit(table.common.vertical_offset) < line.line_height
    {
        return false;
    }
    let mut float_count = 0;
    let mut inline_band = None;
    for (index, control) in para.controls.iter().enumerate() {
        match control {
            Control::Table(inline) if inline.common.treat_as_char => {
                if crate::renderer::layout::control_line_seg_index(para, index) != Some(0) {
                    return false;
                }
                let band = i64::from(inline.seat_height())
                    + i64::from(inline.outer_margin_top)
                    + i64::from(inline.outer_margin_bottom);
                inline_band = Some(inline_band.map_or(band, |previous: i64| previous.max(band)));
            }
            Control::Table(_) => float_count += 1,
            Control::SectionDef(_) | Control::ColumnDef(_) | Control::PageNumberPos(_) => {}
            _ => return false,
        }
    }
    float_count == 1 && inline_band == Some(i64::from(line.line_height))
}

/// 문단 상대 떠 있는 개체의 확정된 배치. 모든 값은 단 상대 px다.
/// 예약과 출력이 같은 결과를 사용하므로 renderer에서 원점을 다시 더하지 않는다.
#[derive(Debug, Clone, Copy, PartialEq)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub struct ParagraphFloatPlacement {
    /// 기하만으로 문단 흐름을 소비하지 않는다. 떠 있는 배제 영역 위에
    /// 후속 텍스트가 들어갈 공간이 남을 수 있다.
    pub flow: ParagraphFloatFlow,
    pub anchor_y: f64,
    /// 텍스트 생성과 공유하는 유효 저장 줄 또는 현재 재조판 호스트 원점.
    /// None이면 이어받기를 포함한 기존 흐름 호스트 계약을 유지한다.
    pub stored_host_origin: Option<f64>,
    /// 전체 저장 프레임이 닫는 후속 첫 글줄 원점. 후속 문단의 앞 간격도 이 경계에 포함된다.
    pub stored_successor_line_origin: Option<f64>,
    /// 바깥여백을 이미 소비한 표 왼쪽 원점. None이면 기존 가로 배치 계약이다.
    pub table_left: Option<f64>,
    /// 표와 캡션을 함께 담는 배치 상자의 상단. 위 캡션은 이 상자 안에서 배치한다.
    pub table_top: f64,
    pub occupied_bottom: f64,
}
crate::storage::clone_copy!(ParagraphFloatPlacement);

#[derive(Debug, Clone, Copy, PartialEq)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub enum ParagraphFloatFlow {
    Exclusion,
    /// 같은 문단의 앞 글줄과 뒤 글줄 사이에 놓인 자리차지 표다.
    SplitHost {
        prefix_lines: usize,
    },
    /// A valid saved successor strip participates in the object's side flow.
    /// The host advances independently; leaving the strip closes the accepted
    /// outer box. An exclusion without that strip retains its prior flow owner.
    StoredSquareWrap,
    /// A control-only anchor consumes the formatted object box, including its
    /// after-space. It has no separate host text line to emit on a budget miss.
    EmptyHost,
    /// 계산한 빈 글줄은 표와 독립적으로 흐름을 전진한다. 표의 실제 상자는
    /// 배제 영역으로 남겨 다음 줄이 그 위의 빈 공간을 사용할 수 있게 한다.
    ComputedEmptyHost {
        line_advance: f64,
        /// 괘선 앞의 바깥 위 여백도 점유한다. 세로 오프셋의 실제 빈 공간과 구별한다.
        outer_box_top: f64,
        /// [hwpx-cowork] 2026-12-01 B2 — 뒤 문단 줄이 피하는 띠의 아래끝. host 줄이 앵커 자리에 남으면 표 바깥 상자 아래끝(차지 상자 —
        /// 문단 아래 간격은 앵커 줄 끝 뒤 흐름에만), host 줄이 표 아래로 내려가 표 뒤 몫(`HostSpacing::after`)에 들었으면 `occupied_bottom`(그 줄 + 아래 간격).
        band_bottom: f64,
        /// [hwpx-cowork] 2026-11-27 R8T compatlimit 원인 1: 빈 앵커 줄이 표 바깥 상자에 걸려 그 아래로 내려간 거리(px, 0 = 제자리).
        /// 개체 비트 2 doNotAdjustEmptyAnchorLine(`keep_empty_anchor_line`)이면 한/글은 빈 앵커 흡수 특례를 하지 않고
        /// 앵커 줄을 보통 줄처럼 개체 아래로 민다(표 칸 안 목록만 예외). 조판 흐름 끝·그리기 앵커 줄 자리가 같이 쓴다.
        host_line_drop: f64,
    },
    /// The trailing object cannot fit in the host line's remaining inline space.
    NextLine,
    /// 같은 계산 줄의 형제 표 본체가 호스트 글줄보다 먼저 흐름을 차지한다.
    /// 글 뒤 개체의 폭 부족으로 생긴 NextLine과 글줄 소유를 혼동하지 않는다.
    CoanchoredTable,
    /// [hwpx-cowork] 한/글 2022의 같은 빈 본문 줄에 붙은 자리차지 표·그림.
    /// 각 개체의 배치 상자와 그 사이에 들어갈 수 있는 다음 글줄 원점은 다르다.
    SiblingObjects { next_flow_y: f64 },
    /// The saved successor line starts at the picture's occupied bottom. Its
    /// spacing-before is already inside that reservation, not an extra gap.
    StoredPicture {
        next_flow_y: f64,
    },
    /// [hwpx-cowork] A source table band ends before its own trailing host.
    /// Completing that host consumes its formatted line advance exactly once.
    StoredBeforeHost {
        next_flow_y: f64,
    },
    /// 같은 호스트의 복수 그림은 합집합 상자와 호스트 줄을 한 번 소유한다.
    StoredPictureGroup {
        next_flow_y: f64,
    },
    /// TAC 줄과 함께 수용한 그림이다. 호스트 줄은 다른 쪽에 남을 수도
    /// 있으며, 문단 끝은 표의 흐름과 그림의 점유를 합쳐 닫는다.
    /// [hwpx-cowork] 2026-12-26 글자처럼 표와 한 문단에 든 떠 있는 표도 같다(`controls/table_host_line.rs`).
    InlineHostPicture {
        next_flow_y: f64,
    },
    /// 용지 기준 프레임은 쪽 시작 본문을 예약하되 뒤 호스트 글줄을 되감지 않는다.
    AbsolutePageFrame,
    /// [hwpx-cowork] 2026-11-25 R4A P1: 쪽 배치 목록의 겹침 피하기가 문서 순서로 앞인 개체 아래로
    /// 내린 문단 기준·본문 제한 개체 — 자리식이 낸 자리에서 `dy`(px)만큼 아래. 흐름은 바꾸지 않는다(어울림).
    PageListPushed { dy: f64 },
    /// [hwpx-cowork] 2026-12-26 새 길로 짠 표와 한 문단인 글 앞·글 뒤 개체. `anchor_y` 가 기대는 줄의 위끝이고 자리식은 그리기가 한 번 더한다. 줄도 흐름도 바꾸지 않는다.
    OnRow,
}

/// 앞 쪽의 호스트는 남고 그림만 다음 쪽 상단을 소유하는 저장 경계.
/// 현재 프레임의 물리 초과와 다음 본문 원점의 전체 그림 높이가 함께 이를 입증한다.
/// [hwpx-cowork] 저장 줄이 없는(합성 줄) 문단의 자리차지 그림이 쪽 끝에 걸리면 — 한/글은 **그림만** 다음 쪽 맨 위로 보내고
/// 앵커 줄과 뒤 글은 현재 쪽에 그대로 흘린다. 다음 쪽 글은 그림 띠(높이+위·아래 여백) 아래에서 다시 시작한다
/// (tests/fixtures/layout/probe_objects `topbottom-near-end-*`: 앵커 줄 55440·뒤 글 57420… 은 그 쪽, 그림은 다음 쪽
/// 132.17px, 다음 쪽 첫 글 vertpos 12283 = 12000+283). 저장 증거로 같은 일을 하는 [`stored_picture_next_page_placement`]
/// 의 합성 짝 — 저장 사다리를 확인하는 대신 남은 높이만 본다. 캡션 있는 그림·쪽 첫 항목은 대상이 아니다.
/// [hwpx-cowork] 한/글 재저장본(회귀 B straddle, 2026-11-03 한/글 2022 실측)도 같다 — 어울림(Square) 그림, 음수 세로 오프셋,
/// 다단(다음 **단** 맨 위)도 그림만 넘기고 오프셋은 버린다(그림 위 = 단 위 + 바깥 위 여백). 저장 줄이 있으면 그 저장 줄도
/// 넘침을 증언할 때(`stored_host_y`)만 — 엔진 흐름 드리프트로 한/글이 담은 그림을 넘기지 않게. 어울림 그림의 다음 쪽 글은
/// 한/글이 그림 옆(horzpos = 그림 폭)에 흘리지만 여기서는 띠 아래로 둔다(남은 차이).
pub(crate) fn computed_picture_next_page_placement(
    para: &Paragraph,
    actual_host_flow_y: f64,
    available_height: f64,
    has_prior_items: bool,
    dpi: f64,
) -> Option<ParagraphFloatPlacement> {
    let [Control::Picture(picture)] = para.controls.as_slice() else {
        return None;
    };
    let common = &picture.common;
    if para.line_segs.is_empty()
        || !has_prior_items
        || common.treat_as_char
        || !matches!(common.text_wrap, TextWrap::TopAndBottom | TextWrap::Square)
        || common.allow_overlap
        || common.vert_rel_to != VertRelTo::Para
        || common.layout_vert_align() != VertAlign::Top
        // [hwpx-cowork] 2026-12-22 ups093: 위·아래 캡션이 있는 자리차지 그림도 같다 — 그림과 캡션이 함께 다음 쪽 맨 위로 가고 다음 쪽 첫 글은
        // 그림 + 캡션 간격 + 캡션 아래끝에서 시작한다. 한/글 2022 줄 기록: issue8732 문단 262(아래 14335 + 850 + 1100 = 16285),
        // issue5941 구역 8 문단 142(17192), issue9698 구역 1 문단 16(위 캡션 — 그림 위 1950, 첫 글 27330). 옆 캡션은 재지 않아 뺀다.
        || picture.caption.as_ref().is_some_and(|caption| {
            common.text_wrap != TextWrap::TopAndBottom
                || !matches!(
                    caption.direction,
                    crate::model::shape::CaptionDirection::Top
                        | crate::model::shape::CaptionDirection::Bottom
                )
        })
        || !dpi.is_finite()
        || dpi <= 0.0
        || !available_height.is_finite()
        || !actual_host_flow_y.is_finite()
    {
        return None;
    }
    let offset = hwpunit_to_px(signed_hwpunit(common.vertical_offset), dpi);
    let (_, height) = picture_flow_frame_size_hu(picture);
    let frame_height = height
        .checked_add(i32::from(common.margin.top))?
        .checked_add(i32::from(common.margin.bottom))?;
    let bottom = hwpunit_to_px(frame_height, dpi)
        + if picture.caption.is_some() {
            crate::renderer::composer::captioned_picture_height_px(picture, dpi)
                - hwpunit_to_px(height, dpi)
        } else {
            0.0
        };
    let host_y = actual_host_flow_y;
    if frame_height <= 0
        || bottom > available_height
        || host_y + offset + bottom <= available_height
    {
        return None;
    }
    Some(ParagraphFloatPlacement {
        flow: ParagraphFloatFlow::StoredPicture { next_flow_y: bottom },
        // [hwpx-cowork] `position` 이 음수 세로 오프셋을 0 으로 두므로 상쇄도 0 이상만(B SQUARE straddle
        // `offset-negative`: 한/글 다음 쪽 맨 위 133px).
        anchor_y: -offset.max(0.0),
        stored_host_origin: None,
        stored_successor_line_origin: None,
        table_left: None,
        table_top: 0.0,
        occupied_bottom: bottom,
    })
}

/// [hwpx-cowork] 2026-12-27 문단 기준 개체가 이 단에 드는지 볼 자리(`TypesetState::object_room`).
#[derive(Debug, Clone, Copy)]
pub(crate) struct ObjectRoom {
    /// 쓸 수 있는 높이와, 본문 제한 개체에 더 주는 몫.
    pub height: f64,
    pub extension: f64,
    pub next_page_is_taller: bool,
}

/// 쪽 영역 안으로 제한한 본문 문단 기준 개체가 본문 아래 끝을 넘으면 다음 쪽 본문 맨 위에 놓는다.
///
/// 웹한글기안기 인쇄 실측(#8660): 문단 기준(`vert=Para`, 위 정렬)·`쪽 영역 안으로 제한`
/// (`flow_with_text`)인 그림·사각형의 아래 끝이 본문 아래 끝을 1px 이라도 넘으면, 배치 속성
/// (글앞·글뒤·어울림·자리차지)과 겹침 허용에 상관없이 개체만 다음 쪽 본문 위 끝에 그린다.
/// 기준 문단과 뒤 글줄은 원래 쪽에 남고, 다음 쪽이 없으면 쪽을 새로 만든다. 다음 쪽에서
/// 자리차지 개체는 뒤 글을 개체 아래로 밀고, 글앞 개체는 밀지 않는다.
/// 제한을 끈 개체(`flow_with_text = false`)는 같은 쪽에서 삐져나가므로 대상이 아니다.
/// 표 칸 안 개체(#2032)는 본문 조판 경로를 지나지 않으므로 영향이 없다.
pub(crate) fn overflow_para_object_next_page_placement(
    control: &Control,
    host_flow_y: f64,
    room: ObjectRoom,
    dpi: f64,
) -> Option<ParagraphFloatPlacement> {
    let (_, overflows) = restricted_para_object_overflows(control, host_flow_y, room, dpi)?;
    if !overflows {
        return None;
    }
    next_page_top_placement(control, false, dpi)
}

/// [hwpx-cowork] 2026-11-30: 다음 쪽 본문 맨 위에 놓는 그림·도형의 자리(대기열 몫). #8660 넘김과
/// 줄 짓기 계획의 들어감 검사 실패가 같은 자리를 쓴다 — 자리차지는 뒤 글을 개체 아래로 밀고(흐름 = 차지 높이), 그 밖은 밀지 않는다.
/// `hold_offset` 이면 카드 B-02(한/글 2022 floats fl-push-overflow-offset·-hold — 겹침 피하기·들어감 검사가 넘긴 개체)의 오프셋 규칙: 세로 오프셋은
/// 버리고 앵커와 개체 붙들기(`prevent_page_break`) + 자리차지면 쓴다. #8660 넘김(밀리지 않고 넘친 개체)은 종전대로 버린다(`false`).
pub(crate) fn next_page_top_placement(control: &Control, hold_offset: bool, dpi: f64) -> Option<ParagraphFloatPlacement> {
    let common = match control {
        Control::Picture(picture) => &picture.common,
        Control::Shape(shape) => shape.common(),
        Control::Equation(equation) => &equation.common,
        _ => return None,
    };
    let offset = hwpunit_to_px(signed_hwpunit(common.vertical_offset), dpi);
    let height = restricted_para_object_frame_height_px(control, dpi)?;
    let topbottom = common.text_wrap == TextWrap::TopAndBottom;
    let keeps_offset = hold_offset && topbottom && common.prevent_page_break != 0;
    let next_flow_y = if topbottom {
        (if keeps_offset { offset } else { 0.0 }) + height
    } else {
        0.0
    };
    Some(ParagraphFloatPlacement {
        flow: ParagraphFloatFlow::StoredPicture { next_flow_y },
        anchor_y: if keeps_offset { 0.0 } else { -offset },
        stored_host_origin: None,
        stored_successor_line_origin: None,
        table_left: None,
        table_top: 0.0,
        occupied_bottom: next_flow_y,
    })
}

/// [hwpx-cowork] 2026-11-30(P30 ②): 들어감 검사·다음 쪽 흐름 높이 = 차지 상자 기록의 흐름 높이(몸 + 바깥 여백(음수 → 0)
/// + 위·아래 캡션 + 간격 + 도형 평행 그림자). 종전에는 몸 + 바깥 여백 위·아래만 다시 셌다(캡션·그림자 빠짐).
fn restricted_para_object_frame_height_px(control: &Control, dpi: f64) -> Option<f64> {
    if !matches!(control, Control::Picture(_) | Control::Shape(_) | Control::Equation(_)) {
        return None;
    }
    let record = super::object_alignment::object_box_any_hu(control, None, None, false)?;
    Some(hwpunit_to_px(record.height, dpi))
}

/// [hwpx-cowork] 2026-11-27: '문단 기준 + 본문 제한(flowWithText)' 개체의 세로 들어감 검사(
/// `아래끝 < 한계`)를 판정만 한다. 한계 = 본문 가용 높이 + `limit_extension` — 개체 비트 5 extendVertLimitToPageMargins
/// 이면 부른 쪽이 아래 여백을 넘긴다(이 검사는 개체 배치 전용이라 글줄의 쪽 끝 검사에는 쓰지 않는다). 대상이 아니면 None,
/// 아니면 (개체 공통 속성, 넘치는가).
/// [hwpx-cowork] 2026-12-27 `captions` = 캡션 든 개체도 본다(차지 상자에 캡션 몫이 들어 있다). 공개 문서 `정책연구` 문단 1692: 그림 22,713 + 캡션 3,450 이 다음 쪽 0 에
/// 서고 문단 1699 의 표가 그 아래끝 27,183 에 선다. 저장 자리를 따르는 문서는 종전 그대로다.
pub(crate) fn restricted_para_object_overflows(
    control: &Control,
    host_flow_y: f64,
    room: ObjectRoom,
    dpi: f64,
) -> Option<(&CommonObjAttr, bool)> {
    let common = match control {
        Control::Picture(picture) => &picture.common,
        Control::Shape(shape) => shape.common(),
        Control::Equation(equation) => &equation.common,
        _ => return None,
    };
    if common.treat_as_char
        || !common.flow_with_text
        || common.vert_rel_to != VertRelTo::Para
        || common.layout_vert_align() != VertAlign::Top
        || !dpi.is_finite()
        || dpi <= 0.0
        || !room.height.is_finite()
        || !host_flow_y.is_finite()
    {
        return None;
    }
    let offset = hwpunit_to_px(signed_hwpunit(common.vertical_offset), dpi);
    // [hwpx-cowork] 2026-11-30(P30 ②): 넘침 판정 높이 = 차지 상자 기록의 흐름 높이(몸 + 바깥 여백(음수 → 0) + 도형 평행
    // 그림자 — 캡션 든 개체는 위에서 거름). 종전에는 몸 + 바깥 여백(음수 그대로)만 다시 셌다.
    let record = super::object_alignment::object_box_any_hu(control, None, None, false)?;
    let frame_height = if record.body_height > 0 { record.height } else { 0 };
    let height = hwpunit_to_px(frame_height, dpi);
    // 위로 당긴 개체는 실측하지 않았다.
    // [hwpx-cowork] 2026-11-26: 한 쪽보다 큰 개체도 앞에 글이 놓인 자리에서는 같은 길 — 들어감 검사는 개체
    // 크기와 무관하게 '다음 쪽'을 내고, 다음 쪽 처음에 맨 위로 강제로 놓는다(한/글 2022 기록 regression-20261103
    // A-0093c08d7785·A-51af0f50049f: 글이 넘쳐 97132HU 로 늘어난 글상자가 앵커 3960 에서 0x200 → 둘째 쪽 y 0, 뒤 글은 첫 쪽 5940).
    // 쪽 맨 위의 앵커는 넘겨도 갈 데가 없다. 쪽 가운데서 시작한 띠의 맨 위면 다음 쪽으로 간다(한/글 2022 시험지 `b9_band2` 띠첫_떠그림).
    if offset < 0.0 || frame_height <= 0 || (height > room.height && host_flow_y <= 0.5 && !room.next_page_is_taller) {
        return None;
    }
    let limit = room.height + room.extension.max(0.0);
    Some((common, host_flow_y + offset + height > limit + 0.5))
}

/// [hwpx-cowork] 2026-11-26 R5A: 그림·도형의 차지 상자. 쪽 나눔(흐름 띠·줄 조각 배제·겹침 피하기)과 그리기
/// (`picture_outer_box`·도형 배치)가 이 한 함수를 쓴다.
/// [hwpx-cowork] 2026-11-30: 상자는 차지 상자 기록(`object_alignment::object_box_any_hu` —
/// 생산자 하나)의 px 투영이다. 종전에는 여기서 몸·여백·캡션(`caption_height_px`)·그림자를 다시 골라 셌다.
pub(crate) fn occupied_box(control: &Control, dpi: f64) -> Option<super::object_alignment::OccupiedBox> {
    match control {
        Control::Picture(picture) => picture_occupied_box(picture, dpi),
        Control::Shape(shape) => Some(shape_occupied_box(shape, dpi)),
        Control::Equation(equation) => Some(super::object_alignment::equation_box_hu(equation, false).occupied_px(dpi)),
        _ => None,
    }
}

/// 그림의 차지 상자 — 기록(표시 틀 + 바깥 여백 + 캡션)의 px 투영. 틀이 비면 `None`.
pub(crate) fn picture_occupied_box(picture: &Picture, dpi: f64) -> Option<super::object_alignment::OccupiedBox> {
    let record = super::object_alignment::picture_box_hu(picture, None, false);
    if record.body_width <= 0 || record.body_height <= 0 {
        return None;
    }
    Some(record.occupied_px(dpi))
}

/// 도형의 차지 상자 — 기록(sz + 바깥 여백 + 평행 그림자 + 캡션)의 px 투영.
pub(crate) fn shape_occupied_box(
    shape: &crate::model::shape::ShapeObject,
    dpi: f64,
) -> super::object_alignment::OccupiedBox {
    super::object_alignment::shape_box_hu(shape, None, false).occupied_px(dpi)
}

/// 개체 배치에 쓰이는 실제 좌표계. Paper와 Page(본문 영역)를 구분하며,
/// 셀/문단의 container를 종이나 단으로 대체하지 않는다.
///
/// #6812: 점유 영역도 paint와 같은 원점·정렬 해석을 사용할 수 있도록
/// 렌더 노드 생성과 무관한 계산으로 분리한다. 크기는 호출자가 캡션과
/// 바깥 여백까지 포함해 해석한 개체 상자의 크기다.
pub(crate) struct ObjectPlacementFrame<'a> {
    pub(crate) container: &'a LayoutRect,
    pub(crate) column: &'a LayoutRect,
    pub(crate) body: &'a LayoutRect,
    pub(crate) paper: &'a LayoutRect,
    pub(crate) paragraph_y: f64,
    pub(crate) alignment: Alignment,
    pub(crate) dpi: f64,
    /// [hwpx-cowork] 2026-11-26: 목록 문맥의 호환 비트 `extendVertLimitToPageMargins`.
    /// 문단 기준 개체만 쓴다 — 쪽·종이 기준 개체만 다루는 틀은 `false` 로 둔다.
    pub(crate) extend_vert_limit: bool,
}

impl ObjectPlacementFrame<'_> {
    /// 기준 영역 → 정렬 → signed offset. 저장 LineSeg나 paint 목록은 읽지 않는다.
    ///
    /// [hwpx-cowork] 2026-11-26: 자리 식 하나 — 세로 오프셋은 `object_alignment::vertical_offset_hu`, 정렬은
    /// (`object_alignment::aligned_origin`)을 쓴다. `width`·`height` 는 부른 쪽이 낸 차지 상자다.
    pub(crate) fn position(&self, common: &CommonObjAttr, width: f64, height: f64) -> (f64, f64) {
        use super::object_alignment::{aligned_origin, vertical_offset_hu, Edge};
        let h_offset = hwpunit_to_px(signed_hwpunit(common.horizontal_offset), self.dpi);
        // [hwpx-cowork] 2026-11-26: 음수 세로 오프셋은 한/글처럼 '문단 기준 + 본문 제한'일 때만 0(배치 방식과 무관).
        // 종전: 문단 기준 자리차지·어울림 계열이면 본문 제한과 무관하게 0 — 조판 회귀 A `v-offset--1000`(빼기 기호 글자 →
        // 파서가 0)·B `offset-negative` 는 본문 제한 켠 개체라 같은 값. 본문 제한 끈 개체는 한/글이 음수 그대로(카드 E-03
        // import-voff-neg-para-free: −3000 → 그림 y −1020).
        let v_offset = hwpunit_to_px(vertical_offset_hu(common, self.extend_vert_limit), self.dpi);
        // [hwpx-cowork] 2026-11-04 음수 가로 오프셋은 자르지 않는다 — 한/글은 부호 없는 표기의 음수
        // (4294962296 = −5000)를 그대로 써서 개체를 단 왼끝 밖(왼쪽 여백)으로 보낸다(개체 변수 검정 그림·표·차트
        // horzOffset). 예전에 0 으로 자르던 근거(조판 회귀 A `h-offset--1500`)는 빼기 기호 글자였고, 한/글은 그
        // 글자를 0 으로 읽는다 — 이제 파서(`parse_pos_offset`)가 0 으로 읽는다.
        let x = if common.treat_as_char {
            match self.alignment {
                Alignment::Center | Alignment::Distribute => {
                    self.container.x + (self.container.width - width).max(0.0) / 2.0
                }
                Alignment::Right => self.container.x + (self.container.width - width).max(0.0),
                _ => self.container.x,
            }
        } else {
            let reference = match common.horz_rel_to {
                HorzRelTo::Paper => self.paper,
                HorzRelTo::Page => self.body,
                HorzRelTo::Column => self.column,
                HorzRelTo::Para => self.container,
            };
            aligned_origin(
                reference.x,
                reference.width,
                width,
                Edge::horizontal(effective_horz_align(common.horz_align)),
                h_offset,
            )
        };
        let y = if common.treat_as_char {
            self.paragraph_y
        } else {
            let (reference_y, reference_height) = match common.vert_rel_to {
                VertRelTo::Paper => (self.paper.y, self.paper.height),
                VertRelTo::Page => (self.body.y, self.body.height),
                VertRelTo::Para => (self.paragraph_y, self.container.height),
            };
            aligned_origin(
                reference_y,
                reference_height,
                height,
                Edge::vertical(effective_vert_align(common.vert_rel_to, common.layout_vert_align())),
                v_offset,
            )
        };
        (x, y)
    }

    /// [#7696] 쪽·종이 기준 자리차지(TopAndBottom) 그림·도형의 바깥 여백 포함 세로 밴드
    /// `(top, bottom)` (절대 y px). 자리차지 개체는 그 세로 구간에서 본문을 받지 않는다.
    /// 조판(흐름 배제 구간)과 배치(문단 시작 점프)가 이 한 계산을 공유한다.
    /// 단과 가로로 겹치지 않거나 문단 기준·글자처럼 취급 개체면 `None`.
    pub(crate) fn page_anchored_topbottom_band(&self, control: &Control) -> Option<(f64, f64)> {
        let common = match control {
            Control::Picture(picture) => &picture.common,
            Control::Shape(shape) => shape.common(),
            Control::Equation(equation) => &equation.common,
            _ => return None,
        };
        if common.treat_as_char
            || common.text_wrap != TextWrap::TopAndBottom
            || !matches!(common.vert_rel_to, VertRelTo::Page | VertRelTo::Paper)
            || common.width == 0
            || common.height == 0
        {
            return None;
        }
        // [hwpx-cowork] 2026-11-25 카드 B-10: 도형의 평행 그림자 몫도 띠(차지 상자, D-03 식).
        // [hwpx-cowork] 2026-11-26: 차지 상자는 공통 `occupied_box` — 그리기(`picture_outer_box`·도형 배치)와 같은 상자.
        let occupied = occupied_box(control, self.dpi)?;
        let (width, height) = (occupied.outer_width(), occupied.outer_height());
        let (x, y) = self.position(common, width, height);
        if ![x, y].iter().all(|v| v.is_finite())
            || x + width <= self.column.x + 0.5
            || x >= self.column.x + self.column.width - 0.5
        {
            return None;
        }
        Some((y, y + height))
    }

    /// 실제 출력과 같은 여백·캡션 포함 상자. 흐름에 영향을 주는 Square 그림만 등록한다.
    /// `allow_overlap`은 floating 개체 간 허용이며 TAC 줄의 어울림을 취소하지 않는다.
    pub(crate) fn picture_exclusion(
        &self,
        picture: &Picture,
        paragraph: &Paragraph,
        control_index: usize,
        styles: &super::style_resolver::ResolvedStyleSet,
    ) -> Option<FrameExclusion> {
        // [hwpx-cowork] 2026-12-02 개체 속성 감사: 빈틈·통과도 어울림 배제다 — 한/글이 TIGHT·THROUGH 를 어울림으로 읽는다
        // (`PlacedWrap::from_text_wrap`, 한/글 2022 objprops wrap-kinds WR2 빈틈 그림 옆 글 x 286.7px = 어울림 WR1).
        if !wraps_as_square(picture.common.text_wrap) {
            return None;
        }
        self.picture_occupied(picture, paragraph, control_index, styles)
    }

    /// [hwpx-cowork] 2026-11-25: 배치 방식과 무관한 그림 차지 상자(크기 + 캡션 + 바깥 여백, 쪽 절대
    /// HU). 어울림이면 줄 조각 배제와 같은 값이고, 자리차지는 쪽 배치 목록의 겹침 피하기가 이 상자로 잰다.
    pub(crate) fn picture_occupied(
        &self,
        picture: &Picture,
        paragraph: &Paragraph,
        control_index: usize,
        styles: &super::style_resolver::ResolvedStyleSet,
    ) -> Option<FrameExclusion> {
        self.picture_occupied_at(picture, paragraph, control_index, styles, true)
    }

    /// [hwpx-cowork] 2026-11-30: 들어감 검사는 개체의 **원래 자리**(문단 위 + 줄 오프셋 + 세로 오프셋)로
    /// 한다. 본문 제한 그림을 단 아래끝 안으로 끌어올리는 것(#8660 그리기 자리)은 검사를 통과한 뒤의 일이다 — 끌어올린 자리로 재면
    /// 넘치는 그림이 검사를 통과해 이 쪽에 남는다(한/글 2022 값 probe_objects_n2s2_reflow n2r-rewind-*: 문단 394 셋째 줄 그림
    /// 63380..68380 > 한계 → 0x200, 다음 쪽 맨 위 0..5000·뒤 문단 5000).
    pub(crate) fn picture_occupied_natural(
        &self,
        picture: &Picture,
        paragraph: &Paragraph,
        control_index: usize,
        styles: &super::style_resolver::ResolvedStyleSet,
    ) -> Option<FrameExclusion> {
        self.picture_occupied_at(picture, paragraph, control_index, styles, false)
    }

    fn picture_occupied_at(
        &self,
        picture: &Picture,
        paragraph: &Paragraph,
        control_index: usize,
        styles: &super::style_resolver::ResolvedStyleSet,
        pull_inside: bool,
    ) -> Option<FrameExclusion> {
        let common = &picture.common;
        if common.treat_as_char {
            return None;
        }
        // [hwpx-cowork] 2026-11-26: 공통 차지 상자(`occupied_box`).
        let occupied = picture_occupied_box(picture, self.dpi)?;
        let (width, height) = (occupied.outer_width(), occupied.outer_height());
        let (x, mut y) = self.position(common, width, height);
        // paint와 같은 control 소유 줄을 문단 상대 앵커로 소비한다.
        y += stored_picture_anchor_delta(
            paragraph,
            control_index,
            self.column.width,
            styles,
            self.dpi,
        )
        .unwrap_or(0.0);
        if pull_inside && common.flow_with_text && common.vert_rel_to == VertRelTo::Para {
            y = y.min((self.column.y + self.column.height - height).max(self.column.y));
        }
        if width <= 0.0
            || height <= 0.0
            || ![x, y, width, height].iter().all(|value| value.is_finite())
        {
            return None;
        }
        let hu = |px| super::px_to_hwpunit(px, self.dpi);
        Some(FrameExclusion {
            more: false,
            horizontal: self.exclusion_horizontal_hu(x, width),
            vertical: hu(y)..hu(y + height),
            policy: frame_exclusion_policy(common.text_flow),
        })
    }

    /// [hwpx-cowork] 2026-11-25 카드 B-08: 줄 조각의 개체 가로 범위를 HU 정수로 — 단 왼쪽(HU)에서 개체 왼끝까지의
    /// 거리와 차지 폭을 각각 반올림한 정수로 더한다. px 끝점을 따로 내림하면 왼끝·오른끝이 1HU 어긋나 '큰 쪽만'의
    /// 같은 폭이 갈린다(한/글 2022 floats fl-largest-tie: 왼쪽 12000 = 오른쪽 12000 → 왼쪽, 엔진은 오른쪽이었다).
    fn exclusion_horizontal_hu(&self, x: f64, width: f64) -> std::ops::Range<i32> {
        let round_hu = |px: f64| (px * 7200.0 / self.dpi).round() as i32;
        let start = super::px_to_hwpunit(self.column.x, self.dpi)
            .saturating_add(round_hu(x - self.column.x));
        start..start.saturating_add(round_hu(width))
    }

    /// [hwpx-cowork] 2026-12-27 줄 고리가 앵커 줄에 닿아 놓는 그림·도형·수식의 차지 상자(쪽 절대 HU, 밀리기 전). `paragraph_y` 가 이미 그 줄에 기대는 자리라 저장 줄에서 읽는 차이(`picture_occupied`)를 더하지 않는다.
    pub(crate) fn occupied_on_row(&self, control: &Control) -> Option<FrameExclusion> {
        let common = super::page_placement_list::control_common(control)?;
        let occupied = occupied_box(control, self.dpi)?;
        let (width, height) = (occupied.outer_width(), occupied.outer_height());
        let (x, y) = self.position(common, width, height);
        if width <= 0.0 || height <= 0.0 || ![x, y, width, height].iter().all(|value| value.is_finite()) {
            return None;
        }
        // 흐름은 px 로 쌓인다 — 줄 짓기가 줄 위끝을 HU 로 바꾸는 식과 같게(`record_rows::HAIR_PX`).
        let top = super::px_to_hwpunit(y + super::inline_flow::record_rows::HAIR_PX, self.dpi);
        let tall = (height * super::HWPUNIT_PER_INCH / self.dpi).round() as i32;
        Some(FrameExclusion { more: false, horizontal: self.exclusion_horizontal_hu(x, width), vertical: top..top.saturating_add(tall), policy: FrameExclusionPolicy::TopBottom })
    }

    /// [#8282] 어울림 도형의 바깥 여백 포함 상자. 그림과 같은 흐름 배제 계약이다.
    /// 캡션 도형은 캡션 상자를 따로 가지므로 기존 경로에 남긴다.
    pub(crate) fn shape_exclusion(
        &self,
        shape: &crate::model::shape::ShapeObject,
    ) -> Option<FrameExclusion> {
        // [hwpx-cowork] 2026-12-02 개체 속성 감사: 빈틈·통과 = 어울림(`picture_exclusion` 과 같은 판정).
        if !wraps_as_square(shape.common().text_wrap) {
            return None;
        }
        self.shape_occupied(shape)
    }

    /// [hwpx-cowork] 2026-11-25 R4A P1: 배치 방식과 무관한 도형 차지 상자(바깥 여백·평행 그림자 포함, 쪽 절대 HU) —
    /// `picture_occupied` 와 같은 계약. 캡션 도형은 캡션 상자를 따로 가지므로 기존 경로에 남긴다.
    pub(crate) fn shape_occupied(
        &self,
        shape: &crate::model::shape::ShapeObject,
    ) -> Option<FrameExclusion> {
        let common = shape.common();
        if common.treat_as_char {
            return None;
        }
        // [hwpx-cowork] 2026-11-25 카드 B-10: 평행 그림자 몫도 차지 상자(D-03 식) — 줄 조각이 그 상자를 피한다.
        // [hwpx-cowork] 2026-11-26: 공통 차지 상자(`occupied_box`).
        let occupied = shape_occupied_box(shape, self.dpi);
        let (width, height) = (occupied.outer_width(), occupied.outer_height());
        let (x, y) = self.position(common, width, height);
        if width <= 0.0
            || height <= 0.0
            || ![x, y, width, height].iter().all(|value| value.is_finite())
        {
            return None;
        }
        let hu = |px| super::px_to_hwpunit(px, self.dpi);
        Some(FrameExclusion {
            more: false,
            horizontal: self.exclusion_horizontal_hu(x, width),
            vertical: hu(y)..hu(y + height),
            policy: frame_exclusion_policy(common.text_flow),
        })
    }

    /// [hwpx-cowork] 2026-12-22 떠 있는 수식의 차지 상자(쪽 절대 HU) — `shape_occupied` 와 같은 계약.
    pub(crate) fn equation_occupied(&self, equation: &crate::model::control::Equation) -> Option<FrameExclusion> {
        let common = &equation.common;
        if common.treat_as_char || common.width == 0 || common.height == 0 {
            return None;
        }
        let occupied = super::object_alignment::equation_box_hu(equation, false).occupied_px(self.dpi);
        let (width, height) = (occupied.outer_width(), occupied.outer_height());
        let (x, y) = self.position(common, width, height);
        if width <= 0.0 || height <= 0.0 || ![x, y, width, height].iter().all(|value| value.is_finite()) {
            return None;
        }
        let hu = |px| super::px_to_hwpunit(px, self.dpi);
        Some(FrameExclusion {
            more: false,
            horizontal: self.exclusion_horizontal_hu(x, width),
            vertical: hu(y)..hu(y + height),
            policy: frame_exclusion_policy(common.text_flow),
        })
    }

    /// 어울림 수식의 줄 배제 상자 — `shape_exclusion` 과 같은 계약.
    pub(crate) fn equation_exclusion(&self, equation: &crate::model::control::Equation) -> Option<FrameExclusion> {
        if !wraps_as_square(equation.common.text_wrap) {
            return None;
        }
        self.equation_occupied(equation)
    }

    /// [#7548] 쪽·종이 기준 어울림(Square) 표의 바깥 여백 포함 상자.
    ///
    /// 문단 기준 표는 host 문단 frame(`plan_square_table_host`)이 같은 상자를 만든다.
    /// 쪽·종이 기준 표는 host 흐름 밖의 절대 위치라 host 와 무관하게 뒤 재조판 문단이
    /// 이 상자를 피한다 — 옆 공간이 있으면 그 줄만 좁히고, 쓸 수 있는 폭이 없으면
    /// `LayoutFrame` 이 상자 바닥으로 줄을 넘긴다. `allow_overlap` 은 개체끼리의 겹침
    /// 허용이라 글 배제를 취소하지 않는다(그림과 같은 계약). 옆 캡션은 둘째 가로 상자를
    /// 가지므로 기존 경로에 남긴다.
    pub(crate) fn page_anchored_square_table_exclusion(
        &self,
        table: &Table,
    ) -> Option<FrameExclusion> {
        let common = &table.common;
        if common.treat_as_char
            || common.text_wrap != TextWrap::Square
            || !matches!(common.vert_rel_to, VertRelTo::Page | VertRelTo::Paper)
            || table.caption.is_some()
        {
            return None;
        }
        // [hwpx-cowork] 2026-11-26: 공통 차지 상자(캡션 없는 표).
        // [hwpx-cowork] 2026-11-30 K11b: 차지 상자 기록(`table_box_hu` — 몸 폭 = 흐름 폭 101ee130, 높이 = 선언 높이)의 px 투영.
        let occupied =
            super::object_alignment::table_box_hu(table, Some(common.height as i32), None, false).occupied_px(self.dpi);
        let (width, height) = (occupied.outer_width(), occupied.outer_height());
        if width <= 0.0 || height <= 0.0 {
            return None;
        }
        let (x, y) = self.position(common, width, height);
        if ![x, y].iter().all(|value| value.is_finite()) {
            return None;
        }
        let hu = |px| super::px_to_hwpunit(px, self.dpi);
        Some(FrameExclusion {
            more: false,
            horizontal: hu(x)..hu(x + width),
            vertical: hu(y)..hu(y + height),
            policy: frame_exclusion_policy(common.text_flow),
        })
    }
}

/// [hwpx-cowork] 2026-12-02 개체 속성 감사: 줄 조각이 옆으로 피하는 배치 방식 — 어울림·빈틈·통과(한/글이 TIGHT·THROUGH 를
/// 어울림 0 으로 둔다 — `page_placement_list::PlacedWrap::from_text_wrap` 과 같은 판정 하나).
pub(crate) fn wraps_as_square(wrap: TextWrap) -> bool {
    super::page_placement_list::PlacedWrap::from_text_wrap(wrap) == super::page_placement_list::PlacedWrap::Square
}

fn frame_exclusion_policy(flow: TextFlow) -> FrameExclusionPolicy {
    match flow {
        TextFlow::BothSides => FrameExclusionPolicy::BothSides,
        TextFlow::LargestOnly => FrameExclusionPolicy::LargestSide,
        TextFlow::LeftOnly => FrameExclusionPolicy::LeftSide,
        TextFlow::RightOnly => FrameExclusionPolicy::RightSide,
    }
}

/// 분할기가 확정한 TAC 줄의 배치. x/y는 해당 단 원점 기준(px), 여백 포함 pen 좌표다.
/// 렌더는 이 결과를 소비하며 별도의 그림 회피 판정을 반복하지 않는다.
#[derive(Debug, Clone, Copy, PartialEq)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub struct InlineBoxPlacement {
    pub x: f64,
    pub y: f64,
    pub clearance: f64,
    /// 회피 프레임이 x도 확정했는가. 저장 줄의 수직 끝점과 독립된 소유권이다.
    pub resolved_x: bool,
    /// 저장 TAC 줄이 확정한 다음 흐름 위치(단 상대). 이 경우 x는 기존 표 정렬이 담당한다.
    pub advance_end: Option<f64>,
    /// 원본 개체 줄이 확정한 가로 펜. 없으면 기존 표 정렬을 소비한다.
    /// advance_end가 없으면 가로 소유만 인증하며 y·세로 전진을 덮어쓰지 않는다.
    pub stored_horizontal_pen: Option<f64>,
    /// 수용한 저장 TAC 줄의 기준값과 단 앵커. 뒤 글줄도 같은 쌍을 소비한다.
    pub stored_column_frame: Option<StoredColumnFrame>,
}
crate::storage::clone_copy!(InlineBoxPlacement);

/// A paper/page-anchored side-wrap float that can explain a stored body row's
/// missing right-side width.
///
/// Width alone is deliberately insufficient: a same-width object on another
/// vertical band must not make an unrelated paragraph keep stale narrow rows.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct FloatCarveEvidence {
    pub(crate) width: i32,
    pub(crate) vertical: Range<i32>,
}

impl FloatCarveEvidence {
    /// A stored row may use this evidence only when its missing width matches
    /// and at least one of the paragraph's stored vertical bands intersects the
    /// float. A same-width object elsewhere is not an exclusion provenance.
    pub(crate) fn matches_stored_rows(
        &self,
        missing_width: i32,
        rows: &[crate::model::paragraph::LineSeg],
        tolerance: i32,
    ) -> bool {
        (missing_width - self.width).abs() <= tolerance
            && rows.iter().any(|segment| {
                let top = segment.vertical_pos;
                let bottom = top.saturating_add(segment.line_height.max(1));
                top < self.vertical.end && self.vertical.start < bottom
            })
    }
}

thread_local! {
    static LAYOUT_PAGE_INDEX: std::cell::Cell<Option<u32>> = const { std::cell::Cell::new(None) };
}

/// 그리기 쪽 색인을 정한다. 돌려준 값이 사라지면 앞 값으로 되돌린다.
pub(crate) struct LayoutPageIndexScope(Option<u32>);

impl Drop for LayoutPageIndexScope {
    fn drop(&mut self) {
        let prev = self.0;
        LAYOUT_PAGE_INDEX.with(|c| c.set(prev));
    }
}

pub(crate) fn layout_page_index_scope(page_index: u32) -> LayoutPageIndexScope {
    LayoutPageIndexScope(LAYOUT_PAGE_INDEX.with(|c| c.replace(Some(page_index))))
}

// 표 칸 안 개체는 뒤집지 않는다 — 조판 회귀 A `splitCell` × INSIDE/OUTSIDE(칸이 2쪽으로 이어진 표의 2쪽 칸 안
// 개체: 한/글 INSIDE=왼쪽·OUTSIDE=오른쪽 그대로). 표 그리기 깊이를 세어 칸 안(깊이 ≥ 1)이면 홀수 쪽 규칙을 쓴다.
thread_local! {
    static TABLE_LAYOUT_DEPTH: std::cell::Cell<u32> = const { std::cell::Cell::new(0) };
}


fn resolve_inside_outside(align: HorzAlign, max_depth: u32) -> HorzAlign {
    let nested = TABLE_LAYOUT_DEPTH.with(|c| c.get()) > max_depth;
    let even_page =
        !nested && LAYOUT_PAGE_INDEX.with(|c| c.get()).map_or(false, |i| i % 2 == 1);
    match align {
        HorzAlign::Inside if even_page => HorzAlign::Right,
        HorzAlign::Outside if even_page => HorzAlign::Left,
        other => other,
    }
}

/// 표 자신의 가로 정렬(그 표를 그리는 중이라 깊이가 하나 올라가 있다).
pub(crate) fn effective_table_horz_align(align: HorzAlign) -> HorzAlign {
    resolve_inside_outside(align, 1)
}

/// INSIDE/OUTSIDE 를 지금 쪽의 왼쪽/오른쪽으로 푼다(쪽 색인 0 = 1쪽 = 홀수 쪽).
pub(crate) fn effective_horz_align(align: HorzAlign) -> HorzAlign {
    resolve_inside_outside(align, 0)
}

/// [hwpx-cowork] 2026-11-04 문단 기준(vertRelTo=PARA) 개체의 세로 정렬은 한/글이 늘 위(TOP)로 본다 —
/// CENTER/BOTTOM 을 주어도 개체가 문단 위에서 오프셋만큼 내려온 자리에 놓인다(개체 변수 검정 그림·표
/// `vertAlign (vertRelTo PARA)`: 한/글 상자·다음 글 = TOP 과 같음, 엔진은 쪽 가운데·바닥으로 옮겼다).
pub(crate) fn effective_vert_align(rel: VertRelTo, align: VertAlign) -> VertAlign {
    if rel == VertRelTo::Para {
        VertAlign::Top
    } else {
        align
    }
}

/// [hwpx-cowork] 2026-12-22 ups093: '쪽 영역 안으로 제한'이 꺼진 문단 기준 위 정렬 자리차지 개체가 음수 세로
/// 오프셋으로 문단 위끝보다 위로 올라간 몫(px). 한/글은 그 몫을 앞 흐름 위에 겹쳐 놓고 본문은
/// `오프셋 + 높이 + 아래 여백` 만큼만 민다. 한/글 2022 줄 기록(upstream 2,361문서)의 해당 개체 5건 모두:
/// 그림 −5668·6074 → 같은 문단 줄 406, 그림 −7085·6877 → 뒤 문단 300(띠 끝 음수 = 0), 표 −2968·5244·아래 1417
/// → 뒤 문단 3693. 제한이 켜진 개체는 위로 올라가지 않으므로 0(rhwp 0.9.3 2781755881 과 같은 규칙).
pub(crate) fn topbottom_overhang_above_para_px(common: &CommonObjAttr, dpi: f64) -> f64 {
    if common.treat_as_char
        || common.flow_with_text
        || common.vert_rel_to != VertRelTo::Para
        || common.text_wrap != TextWrap::TopAndBottom
        || common.layout_vert_align() != VertAlign::Top
    {
        return 0.0;
    }
    hwpunit_to_px((-signed_hwpunit(common.vertical_offset)).max(0), dpi)
}

/// Interpret an HWPUNIT value that may have been stored through a signed field.
pub(crate) fn signed_hwpunit(value: HwpUnit) -> i32 {
    value as i32
}

/// [hwpx-cowork] 머리말·꼬리말·바탕쪽·캡션처럼 본문 흐름 밖의 "영역 틀" 안에 떠 있는 개체의 배치 틀.
///
/// 한/글 2022 실측(조판 회귀 2026-11-03 A 묶음, 머리말·꼬리말·바탕쪽·캡션 × 55배치 × 8개체):
/// - 머리말·꼬리말: 가로 문단·단·쪽·종이, 세로 쪽·종이가 모두 머리말(꼬리말) 틀(본문 폭 ×
///   선언 높이)이다. 세로 문단은 그 문단 위.
/// - 바탕쪽: 가로 문단·단·쪽과 세로 쪽은 본문 영역, 종이는 종이, 세로 문단은 바탕쪽 문단 위
///   (첫 문단 = 본문 위).
/// - 캡션: 가로는 모두 캡션 틀(캡션 폭), 세로 쪽·종이는 캡션 위(높이 0 — 아래 정렬이면 개체
///   바닥이 캡션 위에 붙는다), 세로 문단은 그 캡션 문단 위.
/// - 문단·단 기준의 음수 오프셋은 0 으로 본다(가로 -1500·세로 -1000 이 모두 오프셋 0 자리).
/// - 바깥 여백은 상자의 일부 — 상자를 놓고 잉크는 (왼쪽, 위) 여백만큼 안쪽(본문 #6596 과 같다).
/// - 틀을 넘어도 당기지 않는다(세로 90000·가로 70000 은 쪽 밖으로 나가 보이지 않는다).
///   본문의 쪽 영역 제한(flowWithText) 끌어올림은 이 영역에 없다.
#[derive(Debug, Clone, Copy)]
pub(crate) struct RegionFloatFrame {
    /// 가로 문단·단 기준
    pub horz: LayoutRect,
    /// 쪽 기준(가로·세로)
    pub page: LayoutRect,
    /// 종이 기준(가로·세로)
    pub paper: LayoutRect,
    /// 세로 문단 기준의 위
    pub para_y: f64,
    pub dpi: f64,
}

impl RegionFloatFrame {
    /// 개체 잉크 원점(바깥 여백 안쪽, px). `width`·`height` 는 여백을 뺀 개체 크기.
    /// 글자처럼 취급 개체는 문단 위·가로 틀 왼쪽(문단 정렬은 호출자 몫)에 둔다.
    pub(crate) fn ink_origin(&self, common: &CommonObjAttr, width: f64, height: f64) -> (f64, f64) {
        if common.treat_as_char {
            return (self.horz.x, self.para_y);
        }
        let px = |hu: i32| hwpunit_to_px(hu, self.dpi);
        let (ml, mr) = (px(i32::from(common.margin.left)), px(i32::from(common.margin.right)));
        let (mt, mb) = (px(i32::from(common.margin.top)), px(i32::from(common.margin.bottom)));
        let box_w = width + ml + mr;
        let box_h = height + mt + mb;
        // 음수 → 0 은 문단·단 기준에서만 쟀다. 쪽·종이 기준 음수(틀 밖으로 내민 배경 등)는
        // 재지 않았으므로 그대로 둔다.
        let h_raw = signed_hwpunit(common.horizontal_offset);
        let v_raw = signed_hwpunit(common.vertical_offset);
        let h_offset = px(if matches!(common.horz_rel_to, HorzRelTo::Para | HorzRelTo::Column) {
            h_raw.max(0)
        } else {
            h_raw
        });
        let v_offset = px(if matches!(common.vert_rel_to, VertRelTo::Para) {
            v_raw.max(0)
        } else {
            v_raw
        });
        let reference = match common.horz_rel_to {
            HorzRelTo::Paper => &self.paper,
            HorzRelTo::Page => &self.page,
            HorzRelTo::Column | HorzRelTo::Para => &self.horz,
        };
        let box_x = match effective_horz_align(common.horz_align) {
            HorzAlign::Left | HorzAlign::Inside => reference.x + h_offset,
            HorzAlign::Center => reference.x + (reference.width - box_w) / 2.0 + h_offset,
            HorzAlign::Right | HorzAlign::Outside => {
                reference.x + reference.width - box_w - h_offset
            }
        };
        let box_y = match common.vert_rel_to {
            VertRelTo::Para => self.para_y + v_offset,
            VertRelTo::Page | VertRelTo::Paper => {
                let r = if matches!(common.vert_rel_to, VertRelTo::Page) {
                    &self.page
                } else {
                    &self.paper
                };
                match effective_vert_align(common.vert_rel_to, common.layout_vert_align()) {
                    VertAlign::Top | VertAlign::Inside => r.y + v_offset,
                    VertAlign::Center => r.y + (r.height - box_h) / 2.0 + v_offset,
                    VertAlign::Bottom | VertAlign::Outside => r.y + r.height - box_h - v_offset,
                }
            }
        };
        (box_x + ml, box_y + mt)
    }
}

/// [hwpx-cowork] 영역 틀 개체를 이미 정한 잉크 원점에 그리게 배치 속성을 바꾼 사본.
/// 종이 기준·왼쪽·위·오프셋 = 원점, 바깥 여백 0, 쪽 영역 제한 끔 — 각 개체 경로의 여백·끌어올림
/// 규칙이 다시 끼어들지 않는다.
pub(crate) fn region_positioned_common(common: &CommonObjAttr, x: f64, y: f64, dpi: f64) -> CommonObjAttr {
    let mut c = common.clone();
    let hu = |px: f64| super::px_to_hwpunit(px, dpi) as i32 as HwpUnit;
    c.treat_as_char = false;
    c.horz_rel_to = HorzRelTo::Paper;
    c.vert_rel_to = VertRelTo::Paper;
    c.horz_align = HorzAlign::Left;
    c.vert_align = VertAlign::Top;
    c.horizontal_offset = hu(x);
    c.vertical_offset = hu(y);
    c.margin.left = 0;
    c.margin.right = 0;
    c.margin.top = 0;
    c.margin.bottom = 0;
    c.flow_with_text = false;
    c
}

/// [hwpx-cowork] 그릇(표 칸·글상자) 안에 떠 있는 개체의 가로 기준 영역.
/// `text` 는 그릇의 글 영역(안 여백 안쪽), `box_*` 는 안 여백까지 포함한 그릇 상자.
#[derive(Debug, Clone, Copy)]
pub(crate) struct NestedFloatFrame {
    pub text_x: f64,
    pub text_w: f64,
    pub box_x: f64,
    pub box_w: f64,
    pub para_margin_left: f64,
    pub para_margin_right: f64,
}

/// [hwpx-cowork] 그릇 안 떠 있는 개체(글자처럼 취급 아님)의 가로 원점(개체 왼끝, px).
///
/// 한/글 2022 실측(바깥 1×1 표 칸·글상자 × 자리차지/어울림/글 앞/글 뒤 × 문단/단/쪽/종이 ×
/// 왼쪽/가운데/오른쪽 × 오프셋, 글 좌표로 잰 456사례):
/// - 기준 영역 — 문단: 글 영역에서 문단 왼·오른 여백을 뺀 곳, 단·쪽: 그릇 글 영역,
///   종이: 그릇 상자(칸 안 여백·글상자 안 여백 포함). 배치 방식과 무관하다.
/// - 왼쪽 = 기준 왼끝 + 바깥 왼여백 + 오프셋, 가운데 = 기준 가운데 + 오프셋,
///   오른쪽 = 기준 오른끝 − 폭 − 바깥 오른여백 − 오프셋.
/// - 그릇을 넘어도 당기지 않는다(넘친 부분은 그릇에서 잘린다).
///
/// 세로 기준이 쪽·종이이면 한/글은 그릇을 벗어나 쪽 좌표(단·쪽·종이)로 놓는다 — 이 함수는
/// 그 경우를 다루지 않는다(`None`, 호출자는 `nested_page_float_origin` 을 쓴다).
pub(crate) fn nested_float_origin_x(
    common: &CommonObjAttr,
    width: f64,
    outer_margin_left: f64,
    outer_margin_right: f64,
    frame: &NestedFloatFrame,
    dpi: f64,
) -> Option<f64> {
    if common.treat_as_char || !matches!(common.vert_rel_to, VertRelTo::Para) {
        return None;
    }
    let (ref_x, ref_w) = match common.horz_rel_to {
        HorzRelTo::Paper => (frame.box_x, frame.box_w),
        HorzRelTo::Para => (
            frame.text_x + frame.para_margin_left,
            (frame.text_w - frame.para_margin_left - frame.para_margin_right).max(0.0),
        ),
        _ => (frame.text_x, frame.text_w),
    };
    let offset = hwpunit_to_px(signed_hwpunit(common.horizontal_offset), dpi);
    // [hwpx-cowork] 2026-11-26: 자리 식 하나(`aligned_horizontal_origin`) — 바깥 여백을 넣은 차지 상자를 정렬하고 개체는
    // 왼 여백만큼 안쪽. 왼·오른 정렬은 종전 식과 같고, 가운데는 좌우 여백이 다를 때 상자 기준(본문 표·그림과 같은 규칙).
    let x = super::object_alignment::aligned_horizontal_origin(
        ref_x,
        ref_w,
        outer_margin_left + width + outer_margin_right,
        effective_horz_align(common.horz_align),
        offset,
    ) + outer_margin_left;
    // [hwpx-cowork] 왼쪽으로는 그릇을 넘지 않는다 — 음수 오프셋(왼쪽 −1500)은 기준 왼끝 +
    // 바깥 왼여백에서 멈춘다(조판 회귀 2026-11-03: 칸·글상자의 표·그림·도형이 모두 오프셋 0
    // 자리, 개체는 잘리지 않고 통째로). 오른쪽으로 넘치는 큰 오프셋은 종전처럼 그대로 둔다.
    let pulls_left = offset < 0.0
        && matches!(
            common.horz_align,
            HorzAlign::Left | HorzAlign::Inside | HorzAlign::Center
        );
    Some(if pulls_left {
        x.max((ref_x + outer_margin_left).min(x - offset))
    } else {
        x
    })
}

/// [hwpx-cowork] 그릇(표 칸) 안 개체가 그릇을 벗어나 쪽 좌표로 놓이는가.
///
/// 한/글 2022 실측(회귀 시험 cell·splitCell × v-PAGE/v-PAPER × 그림·도형·글상자·묶음·표):
/// 세로 기준이 쪽·종이인 칸 안 개체는 칸이 아니라 본문 영역(쪽)·용지(종이)를 기준으로 놓이고
/// (가로 단·쪽 = 본문, 종이 = 용지), 칸 글 흐름을 밀지 않는다(앵커 문단 글은 칸 위에 그대로).
pub(crate) fn nested_float_escapes_to_page(common: &CommonObjAttr) -> bool {
    !common.treat_as_char && matches!(common.vert_rel_to, VertRelTo::Page | VertRelTo::Paper)
}

/// [hwpx-cowork] 2026-11-10 S1: 칸 글 흐름에서 띠를 차지할 수 있는 개체의 공통 속성 — 그림·도형과
/// **자리차지(TopAndBottom) 수식**. 한/글 2022 회귀 시험(regression-20261103 cell·splitCell equation):
/// 문단 기준 자리차지 수식은 그림과 같은 띠를 만든다. 온전한 칸은 앵커 글이 수식 아래(재저장 줄 앵커 6000,
/// 뒤 7980 — 같은 자리 그림과 같다), 나뉜 칸은 들지 않는 수식 띠만 다음 조각 맨 위로 가고 앵커·뒤 두 줄은
/// 앞 조각에 남는다(뒤 2 vpos 6000, 다음 문단 31426 = 같은 자리 그림 31426).
/// 2026-11-10 S1 b4: 어울림(Square·Tight·Through) 수식도 그림과 같은 칸 어울림 띠다 — S3 의 나뉜 칸 어울림 띠 미룸
/// (`split_cell_wrap_band_start`)과 같은 경로. 한/글 2022 splitCell equation 어울림 × 4 흐름: BOTH·LARGEST·RIGHT 는
/// 다음 문단 28299(= 같은 자리 그림, 개체 옆에 글), LEFT_ONLY(개체가 왼끝)는 31426(= 그림, 개체 아래부터).
/// 글 앞·글 뒤 수식은 넣지 않는다(흐름을 밀지 않고, 나뉜 칸 넘침 미룸 경로는 그림·도형만 실측).
pub(crate) fn cell_flow_object_common(control: &Control) -> Option<&CommonObjAttr> {
    match control {
        Control::Picture(picture) => Some(&picture.common),
        Control::Shape(shape) => Some(shape.common()),
        Control::Equation(equation)
            if !equation.common.treat_as_char
                && matches!(
                    equation.common.text_wrap,
                    TextWrap::TopAndBottom | TextWrap::Square | TextWrap::Tight | TextWrap::Through
                ) =>
        {
            Some(&equation.common)
        }
        _ => None,
    }
}

/// [hwpx-cowork] 2026-11-10 S1: 칸(폭 `cell_width_hu`) 오른쪽 끝 밖에서 시작하는 문단 기준 개체 — 한/글은
/// 칸 글 흐름에 자리를 주지 않는다. 한/글 2022 회귀 시험(regression-20261103, 단·칸 기준 왼쪽 정렬 가로 오프셋
/// 70000 > 칸 42000): cell·textbox 그림·수식은 앵커 줄 0·뒤 1980(오프셋 4000 이면 6000·7980), splitCell 은
/// 다음 문단 28299 = 개체 없는 칸(오프셋 4000 이면 31426). 본문의 같은 규칙은 `generated_para_float_push_bands`
/// (단과 가로로 겹칠 때만 민다), 나뉜 칸 쪽 상자의 같은 판정은 typeset `emit.rs` 의 «칸 밖에서 시작».
/// 왼쪽·안쪽 정렬만 본다(가운데·오른쪽 정렬은 오프셋이 칸 안쪽으로 당겨 이 판정에 들지 않는다).
pub(crate) fn cell_float_starts_beyond_cell(common: &CommonObjAttr, cell_width_hu: u32) -> bool {
    !common.treat_as_char
        && matches!(common.vert_rel_to, VertRelTo::Para)
        && matches!(common.horz_rel_to, HorzRelTo::Para | HorzRelTo::Column)
        && matches!(
            effective_horz_align(common.horz_align),
            HorzAlign::Left | HorzAlign::Inside
        )
        && i64::from(signed_hwpunit(common.horizontal_offset)) >= i64::from(cell_width_hu)
}

/// [hwpx-cowork] 2026-11-10 S1: 폭 `cell_width_hu` 칸 안에서 글 흐름 띠를 차지하는 개체(`cell_flow_object_common`
/// 중 칸 밖에서 시작하지 않는 것, `cell_float_starts_beyond_cell`). 칸을 모르면(`None`) 종전대로 모두.
pub(crate) fn cell_flow_object_common_within(
    control: &Control,
    cell_width_hu: Option<u32>,
) -> Option<&CommonObjAttr> {
    cell_flow_object_common(control).filter(|common| {
        cell_width_hu.is_none_or(|width| !cell_float_starts_beyond_cell(common, width))
    })
}

/// [hwpx-cowork] 그릇을 벗어난 쪽·종이 기준 개체의 원점(잉크 상자 왼쪽 위, px).
/// `body` = 본문 영역, `paper` = 용지. 바깥 여백은 가장자리 정렬에서 안쪽으로 든다.
pub(crate) fn nested_page_float_origin(
    common: &CommonObjAttr,
    width: f64,
    height: f64,
    body: &LayoutRect,
    paper: &LayoutRect,
    dpi: f64,
) -> (f64, f64) {
    let m = &common.margin;
    let (ml, mr, mt, mb) = (
        hwpunit_to_px(i32::from(m.left), dpi),
        hwpunit_to_px(i32::from(m.right), dpi),
        hwpunit_to_px(i32::from(m.top), dpi),
        hwpunit_to_px(i32::from(m.bottom), dpi),
    );
    let h_off = hwpunit_to_px(signed_hwpunit(common.horizontal_offset), dpi);
    let v_off = hwpunit_to_px(signed_hwpunit(common.vertical_offset), dpi);
    let hr = if matches!(common.horz_rel_to, HorzRelTo::Paper) { paper } else { body };
    let x = match effective_horz_align(common.horz_align) {
        HorzAlign::Left | HorzAlign::Inside => hr.x + ml + h_off,
        HorzAlign::Center => hr.x + (hr.width - width) / 2.0 + h_off,
        HorzAlign::Right | HorzAlign::Outside => hr.x + hr.width - width - mr - h_off,
    };
    let vr = if matches!(common.vert_rel_to, VertRelTo::Paper) { paper } else { body };
    let y = match effective_vert_align(common.vert_rel_to, common.layout_vert_align()) {
        VertAlign::Top | VertAlign::Inside => vr.y + mt + v_off,
        VertAlign::Center => vr.y + (vr.height - height) / 2.0 + v_off,
        VertAlign::Bottom | VertAlign::Outside => vr.y + vr.height - height - mb - v_off,
    };
    (x, y)
}

/// [hwpx-cowork] 2026-11-26 R6A: 개체가 단과 가로로 겹치는가 — 그리기 `check_horizontal_overlap` 과 쪽 나눔(그릇 밖 쪽 기준
/// 띠)이 같은 식을 쓴다(가로 기준 영역 → 정렬 → 오프셋, 개체 폭).
pub(crate) fn object_overlaps_column_horizontally(
    common: &CommonObjAttr,
    col_area: &LayoutRect,
    body_area: &LayoutRect,
    dpi: f64,
) -> bool {
    let h_offset = hwpunit_to_px(common.horizontal_offset as i32, dpi);
    let shape_w = hwpunit_to_px(common.width as i32, dpi);
    let (ref_x, ref_w) = match common.horz_rel_to {
        HorzRelTo::Paper => (0.0_f64, body_area.x + body_area.width + body_area.x),
        HorzRelTo::Page => (body_area.x, body_area.width),
        _ => (col_area.x, col_area.width),
    };
    let shape_x = super::object_alignment::aligned_origin(
        ref_x,
        ref_w,
        shape_w,
        super::object_alignment::Edge::horizontal(effective_horz_align(common.horz_align)),
        h_offset,
    );
    shape_x + shape_w >= col_area.x && shape_x <= col_area.x + col_area.width
}

/// [hwpx-cowork] 2026-11-26 R6A: 그릇(글상자 글·표 칸, 네 겹까지) 안에서 쪽·종이 기준으로 그릇을 벗어난 자리차지 개체 — 문서
/// 차례(그릇 안 문단 → 조판 부호). 자리(가로 겹침·세로 띠)는 `nested_escaped_page_band` 가 낸다(번호는 이 목록 차례라 쪽 나눔의
/// 기록 열쇠로 쓴다).
///
/// 한/글: 글상자·칸 목록 조판은 본문과 같은 고리로 다시 들어간다. 그 안의 쪽·종이 기준 개체는 기준 영역이
/// 그릇이 아니라 쪽(본문)·종이이고, 본문 개체처럼 쪽 배치 목록에 끼어 흐름 관계 판정을 받는다 — 한/글 2022
/// 기록(regression-20261103 A-02f97226f28b 글상자 안 쪽 위 자리차지 그림: 쪽 목록 둘째 기록 = 그 그림, 다시 조판 한 번, 본문
/// 첫 줄 vpos 6000 · 글상자 9960 / A-680bb8940414 글상자 칸 안 글상자 7606 · A-c114688b1e62 글상자 안 글상자 7606).
pub(crate) fn nested_escaped_page_objects(control: &Control) -> Vec<&CommonObjAttr> {
    let mut out = Vec::new();
    collect_nested_escaped(control, 0, false, &mut out);
    out
}

/// [hwpx-cowork] 2026-11-26 R6A: 본문 표(조판 부호 `Control::Table`)의 `nested_escaped_page_objects` 와 같은 목록·차례 — 나뉜 칸
/// 그리기가 표 값만 쥐고 있을 때 쓴다(번호 = 쪽 나눔 기록 열쇠 `PageBandRecord.nested` − 1).
pub(crate) fn nested_escaped_page_objects_in_table(table: &Table) -> Vec<&CommonObjAttr> {
    let mut out = Vec::new();
    for cell in &table.cells {
        for p in &cell.paragraphs {
            for c in &p.controls {
                collect_nested_escaped(c, 1, true, &mut out);
            }
        }
    }
    out
}

fn collect_nested_escaped<'a>(ctrl: &'a Control, depth: usize, nested: bool, out: &mut Vec<&'a CommonObjAttr>) {
    if depth > 4 {
        return;
    }
    if nested {
        let common = match ctrl {
            Control::Picture(p) => Some(&p.common),
            Control::Shape(s) => Some(s.common()),
            Control::Table(t) => Some(&t.common),
            Control::Equation(e) => Some(&e.common),
            _ => None,
        };
        if let Some(c) = common {
            if !c.treat_as_char && c.text_wrap == TextWrap::TopAndBottom && nested_float_escapes_to_page(c) {
                out.push(c);
            }
        }
    }
    match ctrl {
        Control::Shape(s) => {
            if let Some(tb) = s.drawing().and_then(|d| d.text_box.as_ref()) {
                for p in &tb.paragraphs {
                    for c in &p.controls {
                        collect_nested_escaped(c, depth + 1, true, out);
                    }
                }
            }
        }
        Control::Table(t) => {
            for cell in &t.cells {
                for p in &cell.paragraphs {
                    for c in &p.controls {
                        collect_nested_escaped(c, depth + 1, true, out);
                    }
                }
            }
        }
        _ => {}
    }
}

/// [hwpx-cowork] 2026-11-26 R6A: 그릇 밖 쪽·종이 기준 자리차지 개체(`nested_escaped_page_objects`)의 세로 띠(절대 y px, 위·아래
/// 바깥 여백 포함). 단과 가로로 겹치지 않으면 `None`. 자리는 칸·글상자 탈출과 같은 셈(`nested_page_float_origin`, 용지 = 실제 쪽
/// 크기). 그리기(본문 줄을 띠 아래로)와 쪽 나눔(흐름 관계 판정의 띠)이 이 한 셈을 쓴다.
pub(crate) fn nested_escaped_page_band(
    common: &CommonObjAttr,
    column: &LayoutRect,
    body: &LayoutRect,
    paper: &LayoutRect,
    dpi: f64,
) -> Option<(f64, f64)> {
    if paper.width <= 0.0
        || paper.height <= 0.0
        || !object_overlaps_column_horizontally(common, column, body, dpi)
    {
        return None;
    }
    let h = hwpunit_to_px(common.height as i32, dpi);
    let w = hwpunit_to_px(common.width as i32, dpi);
    let (_, y) = nested_page_float_origin(common, w, h, body, paper, dpi);
    let top = y - hwpunit_to_px(i32::from(common.margin.top), dpi);
    let bottom = y + h + hwpunit_to_px(i32::from(common.margin.bottom), dpi);
    [top, bottom].iter().all(|v| v.is_finite()).then_some((top, bottom))
}

/// [hwpx-cowork] 고정 칸 개체의 본문 단 차지 상자.
/// 실측 범위는 위·왼쪽 정렬, 음이 아닌 오프셋, 바깥 여백 없음이다. 세로는 단 상대.
pub(crate) fn fixed_cell_body_band(
    common: &CommonObjAttr,
    column: &LayoutRect,
    anchor: f64,
    dpi: f64,
) -> Option<LayoutRect> {
    if !unrestricted_cell_float(common)
        || common.horz_rel_to != HorzRelTo::Column
        || common.horz_align != HorzAlign::Left
        || common.vert_align != VertAlign::Top
        || common.margin.left != 0
        || common.margin.right != 0
        || common.margin.top != 0
        || common.margin.bottom != 0
    {
        return None;
    }
    let x = hwpunit_to_px(signed_hwpunit(common.horizontal_offset), dpi);
    let y = hwpunit_to_px(signed_hwpunit(common.vertical_offset), dpi);
    let width = hwpunit_to_px(common.width as i32, dpi);
    let height = hwpunit_to_px(common.height as i32, dpi);
    if x < 0.0 || y < 0.0 || width <= 0.0 || height <= 0.0 || x + width > column.width {
        return None;
    }
    Some(LayoutRect { x: column.x + x, y: anchor + y, width, height })
}

/// [hwpx-cowork] X2 flow0: 배치 근거가 있는 칸 소유 개체의 차지 상자 입력.
fn fixed_cell_body_common(control: &Control) -> Option<&CommonObjAttr> {
    use crate::model::shape::ShapeObject;

    match control {
        Control::Table(table)
            if table.caption.is_none()
                && table.outer_margin_top == 0
                && table.outer_margin_bottom == 0 =>
        {
            Some(&table.common)
        }
        Control::Picture(picture) if picture.caption.is_none() => Some(&picture.common),
        Control::Shape(shape)
            if matches!(shape.as_ref(), ShapeObject::Rectangle(_) | ShapeObject::Group(_))
                && shape.caption().is_none()
                && shape.shadow_extent_hu() == (0, 0, 0, 0) =>
        {
            Some(shape.common())
        }
        Control::Equation(equation) => Some(&equation.common),
        _ => None,
    }
}

/// [hwpx-cowork] X2 flow0: 본문으로 나오는 칸 개체의 원본 주소.
/// 여러 자식의 겹침과 캡션을 포함한 경우는 별도 조판 조건이다.
pub(crate) fn fixed_cell_tac_object(table: &Table) -> Option<(usize, usize, usize, &CommonObjAttr)> {
    if !table.common.treat_as_char || table.caption.is_some() {
        return None;
    }
    let mut children = table.cells.iter().enumerate().flat_map(|(ci, cell)| {
        cell.paragraphs.iter().enumerate().flat_map(move |(pi, para)| {
            para.controls.iter().enumerate().filter_map(move |(oi, ctrl)| {
                let common = fixed_cell_body_common(ctrl)?;
                (unrestricted_cell_float(common) && common.horz_rel_to == HorzRelTo::Column)
                    .then_some((ci, pi, oi, common))
            })
        })
    });
    let child = children.next()?;
    children.next().is_none().then_some(child)
}

/// [hwpx-cowork] X2 flow0: CELL로 나뉘는 바깥 한 칸 표의 고정 자식.
/// 본문 높이보다 큰 바깥 표와 한 칸의 직접 자식 한 개를 실측했다.
pub(crate) fn fixed_cell_rowbreak_child<'a>(
    table: &'a Table,
    body: &LayoutRect,
    dpi: f64,
) -> Option<(usize, &'a Control, &'a CommonObjAttr)> {
    let [cell] = table.cells.as_slice() else { return None; };
    if !is_para_topbottom_float(&table.common)
        || !table.common.flow_with_text
        || table.layout_page_break() != TablePageBreak::RowBreak
        || table.caption.is_some()
        || table.common.vertical_offset != 0
        || table.outer_margin_top != 0
        || body.height <= 0.0
        // 재저장 표 개체의 높이는 첫 조각만 가리킬 수 있다. 칸의 선언 높이는 전체다.
        || hwpunit_to_px(table.common.height.max(cell.height) as i32, dpi) <= body.height
    {
        return None;
    }
    let mut children = cell.paragraphs.iter().enumerate().filter_map(|(pi, para)| {
        let [child] = para.controls.as_slice() else { return None; };
        let common = fixed_cell_body_common(child)?;
        let band = fixed_cell_body_band(common, body, 0.0, dpi)?;
        (band.y + band.height < body.height).then_some((pi, child, common))
    });
    let child = children.next()?;
    children.next().is_none().then_some(child)
}

/// [hwpx-cowork] 그릇 안 문단 기준 떠 있는 개체의 세로 오프셋(px). 한/글은 배치 방식과
/// 세로 정렬에 관계없이 문단 위 + 오프셋 + 바깥 위여백에 놓는다(위 실측). 음수 오프셋은
/// 재지 않았으므로 종전 `para_relative_float_table_lead` 처럼 0 으로 둔다.
pub(crate) fn nested_float_vertical_offset(common: &CommonObjAttr, dpi: f64) -> f64 {
    if common.treat_as_char || !matches!(common.vert_rel_to, VertRelTo::Para) {
        return 0.0;
    }
    hwpunit_to_px(signed_hwpunit(common.vertical_offset).max(0), dpi)
}

/// 저장 줄과 컨트롤은 모두 PARA_TEXT UTF-16 축에서 비교한다.
/// visible character 위치로 투영하면 한 갭 안의 서로 다른 컨트롤 시작이 소실된다.
pub(crate) fn stored_control_line_indices(para: &Paragraph) -> Option<Vec<usize>> {
    match stored_control_line_indices_with_storage(para, &crate::storage::Unbounded) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(crate) fn stored_control_line_indices_with_storage<S: crate::storage::Storage>(
    para: &Paragraph,
    storage: &S,
) -> Result<Option<Vec<usize>>, S::Error> {
    if para.lines_are_built() {
        return Ok(None);
    }
    Ok(Some(
        storage.collect(
            para.control_utf16_positions_with_storage(storage)?
                .into_iter()
                .map(|pos| {
                    (0..para.line_segs.len())
                        .rfind(|&li| para.line_seg_text_start(li) <= pos)
                        .unwrap_or(0)
                }),
        )?,
    ))
}

/// 문단 기준 글 앞/뒤 표는 같은 앵커에 겹치는 개체이며 별도의 흐름 띠가 아니다.
/// HWP5의 직인 표와 HWPX의 배경 표 모두 이 계약을 소비한다. TAC는 글줄에 참여한다.
pub(crate) fn nested_table_is_overlay(table: &Table) -> bool {
    !table.common.treat_as_char
        && matches!(
            table.common.text_wrap,
            TextWrap::BehindText | TextWrap::InFrontOfText
        )
        && table.common.vert_rel_to == VertRelTo::Para
        && matches!(
            table.common.horz_rel_to,
            HorzRelTo::Column | HorzRelTo::Para
        )
}

/// Resolve the deliberately small Picture/Square side-wrap subset used by a
/// caller-owned `LayoutFrame`.
///
/// The caller owns both the paragraph-relative anchor and the exclusion's
/// lifetime. This function intentionally has no fallback policy: only an
/// uncaptained, non-TAC Picture with `Square` and the two recovered side-wrap
/// flows has a physical-row representation. Every other object shape remains
/// with its existing owner.
/// [#6175] 용지/쪽 기준 어울림 개체의 흐름 폭과 세로 band(HWPUNIT, 바깥 여백 포함).
///
/// `stored_rows_require_external_geometry` 가 저장 행의 결손 폭과 같은 **세로 band**의
/// 이 값을 함께 대조해, 균일하게 좁은 저장 행의 좁음이 문단 자신의 테두리 inset에서
/// 온 것인지 외부 개체에서 온 것인지 가른다. 셀에서는 #5818 이 같은 혼동을 같은 셀의
/// Square float 실재로 갈랐고, 이것은 그 계약의 본문 판이다.
///
/// 문단 기준 개체는 `resolve_picture_exclusion`의 caller-owned frame이 직접 소유한다.
/// 여기서는 그 frame이 지원하지 않는 용지/쪽 기준 개체만 수집한다.
pub(crate) fn paper_or_page_float_carve_evidence(
    paragraphs: &[crate::model::paragraph::Paragraph],
) -> Vec<FloatCarveEvidence> {
    match paper_or_page_float_carve_evidence_with_storage(paragraphs, &crate::storage::Unbounded) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(crate) fn paper_or_page_float_carve_evidence_with_storage<S: crate::storage::Storage>(
    paragraphs: &[crate::model::paragraph::Paragraph],
    storage: &S,
) -> Result<Vec<FloatCarveEvidence>, S::Error> {
    use crate::model::control::Control;
    let mut evidence = Vec::new();
    for para in paragraphs {
        for control in &para.controls {
            let common = match control {
                Control::Picture(picture) => &picture.common,
                Control::Shape(shape) => shape.common(),
                Control::Table(table) => &table.common,
                _ => continue,
            };
            if common.treat_as_char
                || !matches!(
                    common.text_wrap,
                    TextWrap::Square | TextWrap::Tight | TextWrap::Through
                )
            {
                continue;
            }
            if !matches!(common.vert_rel_to, VertRelTo::Paper | VertRelTo::Page)
                || !matches!(common.layout_vert_align(), VertAlign::Top | VertAlign::Inside)
            {
                continue;
            }
            let width = (common.width as i32)
                .saturating_add(i32::from(common.margin.left))
                .saturating_add(i32::from(common.margin.right));
            let height = (common.height as i32)
                .saturating_add(i32::from(common.margin.top))
                .saturating_add(i32::from(common.margin.bottom));
            let top = signed_hwpunit(common.vertical_offset);
            let vertical = top..top.saturating_add(height);
            let candidate = FloatCarveEvidence { width, vertical };
            if width > 0 && height > 0 && !evidence.contains(&candidate) {
                storage.push(&mut evidence, candidate)?;
            }
        }
    }
    Ok(evidence)
}

/// [#6202] 용지 기준(`Paper`/`Page`) 어울림 개체를 재는 데 필요한 쪽 원점.
///
/// `Column`/`Para` 기준은 문단 밴드 안에서 끝나지만, 용지 기준은 본문 상자가 용지 안
/// 어디에 있는지를 알아야 한다. 그 값 **두 개**면 공식은 같다 — 기준점만 바뀐다.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct PaperOrigin {
    /// 본문 상자의 용지 기준 왼쪽 (HWPUNIT).
    pub(crate) body_left: i32,
    /// 본문 상자의 용지 기준 위쪽 (HWPUNIT).
    pub(crate) body_top: i32,
    /// 이 밴드가 시작하는 문단의 **본문 절대** 세로 위치 (HWPUNIT).
    ///
    /// `Para` 기준은 `paragraph_top`(밴드-로컬)에 오프셋을 더하면 되지만, 용지 기준은
    /// 절대 좌표로 나오므로 밴드-로컬로 옮겨야 한다. 두 좌표계를 섞으면 밴드 끝이
    /// 어긋나 배제 루프가 밴드 밖 문단까지 훑는다(#6202 실측: pi=8 까지 가서 bail).
    pub(crate) band_abs_top: i32,
}

pub(crate) fn resolve_picture_exclusion(
    picture: &Picture,
    column_horizontal: Range<i32>,
    paragraph_horizontal: Range<i32>,
    paragraph_top: i32,
    paper: PaperOrigin,
) -> Option<FrameExclusion> {
    // [hwpx-cowork] 어울림 그림의 위치 오프셋도 도형처럼 바깥 여백 상자의 원점이다 — 잉크는 위·(왼쪽 정렬이면)
    // 왼쪽 여백만큼 안쪽, 띠는 오프셋부터 위 여백+높이+아래 여백. 한/글 2022 쪽 그림·재저장 줄(조판 회귀
    // regression-20261104 W pic SQUARE top margin 283): 본문 그림 상자 (117,190) = 앵커 (113.4,185.1)+3.8,
    // 빈 host 뒤 문단 = 앵커 + 283+20000+283(24526), 칸도 뒤 문단 vpos 20566. 종전 밴드는 오프셋을 잉크
    // 원점으로 보아 위 여백만큼 위로 올라간 띠(−283..20283)를 냈다. 어울림이 아닌 그림은 종전대로 밴드 없음.
    if picture.common.text_wrap != TextWrap::Square {
        return None;
    }
    resolve_float_exclusion(
        &picture.common,
        picture_flow_frame_size_hu(picture),
        true,
        column_horizontal,
        paragraph_horizontal,
        paragraph_top,
        paper,
    )
}

/// [#8399] 어울림 비-TAC 도형의 배제 밴드. 오프셋이 바깥 여백 상자의 원점이다
/// ([`shape_wraps_beside_text`]) — 밴드는 그 상자 전체, 잉크는 여백만큼 안쪽이다.
pub(crate) fn resolve_shape_exclusion(
    common: &CommonObjAttr,
    column_horizontal: Range<i32>,
    paragraph_horizontal: Range<i32>,
    paragraph_top: i32,
    paper: PaperOrigin,
) -> Option<FrameExclusion> {
    if !shape_wraps_beside_text(common) {
        return None;
    }
    resolve_float_exclusion(
        common,
        (
            i32::try_from(common.width).ok()?,
            i32::try_from(common.height).ok()?,
        ),
        true,
        column_horizontal,
        paragraph_horizontal,
        paragraph_top,
        paper,
    )
}

/// `size` 는 개체 잉크 크기(HWPUNIT). `offset_is_outer_origin` 이면 위치 오프셋이 바깥 여백
/// 상자를 가리키므로 잉크를 왼쪽·위 여백만큼 안쪽으로 옮긴 뒤 같은 공식으로 밴드를 잰다.
fn resolve_float_exclusion(
    common: &CommonObjAttr,
    (width, height): (i32, i32),
    offset_is_outer_origin: bool,
    column_horizontal: Range<i32>,
    paragraph_horizontal: Range<i32>,
    paragraph_top: i32,
    paper: PaperOrigin,
) -> Option<FrameExclusion> {
    // [#6202] 용지 기준 개체도 잰다. 코퍼스 1,997건 표본에서 Square float 개체를
    // 막는 관문은 사실상 `horz_rel`/`vert_rel` 의 `Paper|Page` 뿐이었다(각 57건).
    //
    // 156483689 실측 — 계산이 저장 사다리를 **1 HU 오차로 재현**한다:
    //
    // ```text
    //   그림  w=12482 h=9366  vert=Paper(36844) horz=Paper(42333)
    //   본문  왼쪽 5670 HU · 폭 48188 HU
    //   가로  깎인 줄 오른끝 5670+36664 = 42334   vs  그림 왼쪽 42333   (1 HU)
    //   세로  밴드 36844−5670 .. +9366 = 31174..40540
    //         pi=5 29631..32031 깎임 · pi=6 34431 깎임 · pi=7 에서 40540 지나 전폭 복귀
    // ```
    let paper_relative_horz = matches!(common.horz_rel_to, HorzRelTo::Paper | HorzRelTo::Page);
    let paper_relative_vert = matches!(common.vert_rel_to, VertRelTo::Paper | VertRelTo::Page);
    if common.treat_as_char
        // [#6202] 캡션이 붙은 개체도 잰다 — 156483689 실측에서 밴드 높이는 캡션을 뺀
        // 그림 높이(9366 HU) 그대로이고, 저장 사다리의 깎임 끝(40540 HU)과 일치한다.
        || (common.text_wrap != TextWrap::Square && !offset_is_outer_origin)
        || !matches!(
            common.horz_rel_to,
            HorzRelTo::Column | HorzRelTo::Para | HorzRelTo::Paper | HorzRelTo::Page
        )
        || !matches!(
            common.vert_rel_to,
            VertRelTo::Para | VertRelTo::Paper | VertRelTo::Page
        )
        || !matches!(common.layout_vert_align(), VertAlign::Top | VertAlign::Inside)
    {
        return None;
    }
    let policy = match common.text_flow {
        TextFlow::BothSides => FrameExclusionPolicy::BothSides,
        TextFlow::LargestOnly => FrameExclusionPolicy::LargestSide,
        TextFlow::LeftOnly | TextFlow::RightOnly => return None,
    };

    if column_horizontal.is_empty() || paragraph_horizontal.is_empty() || width <= 0 || height <= 0
    {
        return None;
    }

    let horizontal_offset = signed_hwpunit(common.horizontal_offset);
    let column_end = column_horizontal.end;
    let reference = match common.horz_rel_to {
        HorzRelTo::Column => column_horizontal,
        HorzRelTo::Para => paragraph_horizontal,
        // 용지 기준은 본문 왼쪽을 빼 컬럼 좌표로 옮긴다 — 이후 공식은 동일하다.
        HorzRelTo::Paper | HorzRelTo::Page => {
            (-paper.body_left)..(column_end.saturating_sub(paper.body_left))
        }
    };
    let reference_width = reference.end.saturating_sub(reference.start);
    let visible_left = match effective_horz_align(common.horz_align) {
        HorzAlign::Left | HorzAlign::Inside => reference.start.saturating_add(horizontal_offset),
        HorzAlign::Center => reference
            .start
            .saturating_add(
                reference_width
                    .saturating_sub(width)
                    .max(0)
                    .saturating_div(2),
            )
            .saturating_add(horizontal_offset),
        HorzAlign::Right | HorzAlign::Outside => reference
            .end
            .saturating_sub(width)
            .saturating_sub(horizontal_offset),
    };
    let visible_top = if paper_relative_vert {
        // 용지 기준 세로 = (용지 오프셋 − 본문 위쪽) − 밴드 시작 문단의 절대 위치.
        signed_hwpunit(common.vertical_offset)
            .saturating_sub(paper.body_top)
            .saturating_sub(paper.band_abs_top)
    } else {
        paragraph_top.saturating_add(signed_hwpunit(common.vertical_offset))
    };
    let _ = paper_relative_horz;
    let (visible_left, visible_top) = if offset_is_outer_origin {
        (
            // 도형 렌더(#5808)와 같이 왼쪽 정렬만 여백만큼 안쪽으로 옮긴다.
            if matches!(common.horz_align, HorzAlign::Left | HorzAlign::Inside) {
                visible_left.saturating_add(i32::from(common.margin.left))
            } else {
                visible_left
            },
            visible_top.saturating_add(beside_shape_top_margin_hu(common)),
        )
    } else {
        (visible_left, visible_top)
    };
    let horizontal = visible_left.saturating_sub(i32::from(common.margin.left))
        ..visible_left
            .saturating_add(width)
            .saturating_add(i32::from(common.margin.right));
    let vertical = visible_top.saturating_sub(i32::from(common.margin.top))
        ..visible_top
            .saturating_add(height)
            .saturating_add(i32::from(common.margin.bottom));

    (!horizontal.is_empty() && !vertical.is_empty()).then_some(FrameExclusion {
        more: false,
        horizontal,
        vertical,
        policy,
    })
}

/// A non-TAC `TopAndBottom` object positioned from its host paragraph.
/// [#7687] 글자 없는(빈·공백뿐인) host 문단에 문단 기준 자리차지(TopAndBottom) 표가 둘 이상
/// 매달리고 그중 양수 세로 오프셋 표가 있는 **다중 자리차지 host** 인가.
///
/// 한/글 2020 규칙(정본 실측 — `samples/한글문서파일형식_5.0_revision1.3.hwp` 구역 3 pi=130 의
/// 저장 사다리 10810/12910/28197 과 합성 H1~H6 Print PDF): 오프셋 0 표는 흐름을 자기 띠 끝까지
/// 전진시키고 host 줄 상자는 그 띠 **아래**에 놓인다. 양수 오프셋 표는 흐름을 전진시키지 않는
/// 배제 띠일 뿐이다. 뒤 문단은 평범한 줄로 표 사이 틈을 채우다가 줄 상자가 띠에 걸리면 그 줄만
/// 띠 아래로 간다(앞 간격은 띠 안에서 흡수). 곧 글이 있는 host 의 공동 앵커 모델과 같은 규칙이라
/// 조판·배치 모두 그 경로로 보낸다.
///
/// 범위는 정본이 있는 형상 — 자리차지 표가 **정확히 둘**이고 첫 표(컨트롤 순서)가 오프셋 0,
/// 둘째 표가 양수 오프셋 — 으로 한정한다. 첫 표부터 양수 오프셋이거나(정책연구 pi=515 95HU,
/// `issue1639_empty_host_positive_only_float` 200/50/800HU) 표가 셋 이상인 빈 host 는 한/글이
/// 표끼리 어떻게 쌓는지 독립 근거가 없어 종전 lane 적층 경로를 유지한다(samples A/B 에서
/// 넓은 술어가 그 문서들의 표를 겹쳤다).
pub(crate) fn is_textless_coanchored_float_host(para: &Paragraph) -> bool {
    if para_has_non_whitespace_text(para) {
        return false;
    }
    let mut offsets = para.controls.iter().filter_map(|control| match control {
        Control::Table(table) if is_para_topbottom_float(&table.common) => {
            Some(signed_hwpunit(table.common.vertical_offset))
        }
        _ => None,
    });
    let first = offsets.next();
    let second = offsets.next();
    let third = offsets.next();
    matches!((first, second, third), (Some(0), Some(offset), None) if offset > 0)
}

pub(crate) fn is_para_topbottom_float(common: &CommonObjAttr) -> bool {
    !common.treat_as_char
        && matches!(common.text_wrap, TextWrap::TopAndBottom)
        && matches!(common.vert_rel_to, VertRelTo::Para)
}


/// 글앞·글뒤의 비-TAC 그림·도형은 보이지만 흐름을 전진시키지 않는 장식이다.
pub(crate) fn is_non_flow_decoration(control: &Control) -> bool {
    let common = match control {
        Control::Shape(shape) => shape.common(),
        Control::Picture(picture) => &picture.common,
        _ => return false,
    };
    !common.treat_as_char
        && matches!(
            common.text_wrap,
            TextWrap::BehindText | TextWrap::InFrontOfText
        )
}

/// 계산 줄은 현재 글자·문단 모양에서 구성한다. 캐시에 남은 옛 줄 높이는
/// 독립 저장 사다리가 아니며, 줄 부재와 같은 재조판 계약으로 처리한다.
pub(crate) fn computed_empty_table_host(para: &Paragraph, table: &Table) -> bool {
    // 구역·단 설정은 표 앵커와 함께 저장되지만 가시 글줄이나 개체가 아니다.
    // 글앞·글뒤 장식도 흐름을 점유하지 않는다.
    // 실제 표 하나만 이 빈 호스트의 포맷 상자를 소유한다.
    let mut objects = para.controls.iter().filter(|control| {
        !control_leaves_table_anchor_empty(control) && !is_non_flow_decoration(control)
    });
    let only_table = matches!(objects.next(), Some(Control::Table(_))) && objects.next().is_none();
    para.text.is_empty()
        // An implementation-tagged LineSeg still describes a computed line.
        // Lack of a trustworthy saved anchor does not erase that line box.
        // 개체 흐름이 확정한 투영 줄은 별도 원점 소유자가 있다. 저장 줄의
        // 좌표 이동에 붙인 구현 태그를 새 빈 줄로 해석하지 않는다.
        && !para.layout_object_projection
        && para.line_segs.iter().all(|line| {
            line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        })
        && only_table
        && is_para_topbottom_float(&table.common)
        && matches!(table.common.layout_vert_align(), VertAlign::Top)
        && signed_hwpunit(table.common.vertical_offset) >= 0
}

/// 쪽·종이 기준 표의 외곽 여백을 포함한 가시 원점과 흐름 하단.
/// 예약과 paint가 같은 가장자리 정렬 결과를 소비한다.
pub(crate) fn absolute_table_vertical_geometry(
    table: &Table,
    ref_y: f64,
    ref_h: f64,
    height: f64,
    dpi: f64,
) -> (f64, f64) {
    let offset = hwpunit_to_px(signed_hwpunit(table.common.vertical_offset), dpi);
    let top_margin = hwpunit_to_px(i32::from(table.outer_margin_top), dpi);
    let bottom_margin = hwpunit_to_px(i32::from(table.outer_margin_bottom), dpi);
    // [hwpx-cowork] 2026-11-26: 자리 식 하나(`aligned_origin`) — 바깥 여백을 넣은 차지 상자를 정렬하고 표는 위 여백만큼
    // 안쪽. 위·아래 정렬은 종전 식과 같고, 가운데는 위·아래 여백이 다를 때 상자 기준(`compute_table_y_position` 의 쪽·종이 가운데
    // 정렬 — 한/글 2022 probe_objects_capvalign 실측 — 과 같은 규칙).
    let top = super::object_alignment::aligned_origin(
        ref_y,
        ref_h,
        top_margin + height + bottom_margin,
        super::object_alignment::Edge::vertical(effective_vert_align(
            table.common.vert_rel_to,
            table.common.layout_vert_align(),
        )),
        offset,
    ) + top_margin;
    (top, top + height + bottom_margin)
}

pub(crate) fn para_has_real_text(para: &Paragraph) -> bool {
    para_has_non_whitespace_text(para)
}

/// 문단에 공백·개체 마커가 아닌 실제 글자가 있는가.
fn para_has_non_whitespace_text(para: &Paragraph) -> bool {
    para.text
        .chars()
        .any(|ch| ch > '\u{001F}' && ch != '\u{FFFC}' && !ch.is_whitespace())
}


/// [#6887] 문단 기준 왼쪽 정렬 어울림 표가 원점에 싣는 바깥 왼쪽 여백 (HU).
///
/// 한글은 `horzRelTo="PARA"` + `horzAlign="LEFT"` 인 float 의 저장 `horzOffset` 을
/// **바깥 여백 상자의 왼끝** 기준으로 읽는다 — 표 자신의 왼끝은 거기서
/// `outMargin.left` 만큼 더 안쪽이다. 같은 좌표를 다루는 개체 경로
/// (`shape_layout::form_object_origin`)는 이미 `ref_x + m_left + h_offset` 로
/// 이 여백을 싣고 있고, 표 경로만 빠져 있었다 (156492236: 선언 outMargin.left
/// 1417HU=18.89px 만큼 그림이 17쪽 전부에서 왼쪽으로 치우침).
///
/// `#6378` 이 연 `HorzRelTo::Column` 형상과 겹치지 않게 `Para` 기준으로만 열고,
/// 오른쪽·가운데 정렬은 `ref_w` 산식이 달라 건드리지 않는다. 여백이 0 이면
/// 더해질 값이 없어 no-op 다.
pub(crate) fn para_relative_left_aligned_outer_margin_left_hu(table: &Table) -> Option<i32> {
    if table.common.treat_as_char
        || !matches!(table.common.horz_rel_to, HorzRelTo::Para)
        || !matches!(table.common.horz_align, HorzAlign::Left | HorzAlign::Inside)
        || table.outer_margin_left <= 0
    {
        return None;
    }
    Some(i32::from(table.outer_margin_left))
}

pub(crate) fn topbottom_float_outer_margin_left_hu(table: &Table) -> Option<i32> {
    if !matches!(table.common.text_wrap, TextWrap::TopAndBottom)
        || table.common.treat_as_char
        || !matches!(
            table.common.horz_rel_to,
            HorzRelTo::Para | HorzRelTo::Column
        )
        || !matches!(table.common.horz_align, HorzAlign::Left | HorzAlign::Inside)
        || table.outer_margin_left <= 0
    {
        return None;
    }
    Some(i32::from(table.outer_margin_left))
}

/// [hwpx-cowork] 단 기준 왼쪽 정렬 **어울림(Square·Tight·Through)** 표의 왼쪽 바깥 여백 (HU).
///
/// 자리차지 표(`topbottom_float_outer_margin_left_hu`)와 같이 한/글은 단 왼끝 + 바깥 왼쪽 여백 +
/// 오프셋에 표를 둔다 — 배치 방식과 무관한 같은 식이다(vendor/README 72 의 칸·글상자 실측과 같은 규칙).
/// 한/글 2022 쪽 그림: 조판 회귀 B 본문 어울림 표 바깥 여백 283 사례(빈·공백 앵커 문단) 표 왼끝 117px
/// = 113.4 + 3.8, 실문서A `<표 10>`(단·왼쪽, 바깥 여백 283) 155px = 151.2 + 3.8.
/// 문단 기준은 `para_relative_left_aligned_outer_margin_left_hu` 가 맡는다.
pub(crate) fn square_column_left_outer_margin_left_hu(table: &Table) -> Option<i32> {
    if !matches!(
        table.common.text_wrap,
        TextWrap::Square | TextWrap::Tight | TextWrap::Through
    ) || table.common.treat_as_char
        || !matches!(table.common.horz_rel_to, HorzRelTo::Column)
        || !matches!(table.common.horz_align, HorzAlign::Left | HorzAlign::Inside)
        || table.outer_margin_left <= 0
    {
        return None;
    }
    Some(i32::from(table.outer_margin_left))
}

/// [#6378] 원본 HWPX 단 기준 RowBreak 자리차지 표의 사방 균등 outMargin (HU).
///
/// `hwp5_stored_pagination_layout` 이 꺼진 원본 HWPX 는 native HWP5 빈-host
/// RowBreak helper(`native_empty_host_physical_outer_box_paint_inset`)가 표
/// 원점에 싣는 바깥 여백을 주지 않는다. 같은 문서 HWP 경로(`tac-img-02`)는
/// 1mm(283HU) 안쪽에 둔다. HWPX XML `pageBreak="CELL"` 도 이 픽스처에서는
/// IR `RowBreak` 로 들어온다. 모든 원본 HWPX 표·연속 block 표(#1133)에
/// 더하면 간격이 3.8px 줄고 글자 겹침 기준선이 커지므로, native helper 와
/// 같은 형상만 연다: 비-TAC TopAndBottom(vert=문단), 단·왼쪽, RowBreak,
/// 하나 이상의 행·1열, 사방 균등 양의 outMargin, 오프셋 0. 단일 셀도
/// 같은 바깥 상자를 쓰므로 행 수는 상단 여백을 없앨 근거가 아니다.
/// [hwpx-cowork] 2026-12-01: `vertical_offset_hu` = 조판이 쓰는 세로 오프셋(`object_alignment::vertical_offset_hu`).
/// 문단 기준·본문 제한 표의 음수 저장값은 0 으로 읽힌 값이라 오프셋 0 표와 같은 갈래다(한/글 2022 개체 기록 mwoip342183149 구역 3
/// 표 804: vertOffset −99 → 상자 위끝 = 문단 위 + 바깥 위 여백 283, 오프셋 0 인 표 729 와 같음).
pub(crate) fn original_hwpx_column_rowbreak_equal_outer_margin_hu(
    original_hwpx: bool,
    table: &Table,
    vertical_offset_hu: i32,
) -> Option<i32> {
    let declared_height = signed_hwpunit(table.common.height);
    if !original_hwpx
        || table.common.treat_as_char
        || !is_para_topbottom_float(&table.common)
        || !matches!(table.common.layout_vert_align(), VertAlign::Top | VertAlign::Inside)
        || !matches!(table.common.horz_rel_to, HorzRelTo::Column)
        || !matches!(table.common.horz_align, HorzAlign::Left | HorzAlign::Inside)
        || signed_hwpunit(table.common.horizontal_offset) != 0
        || vertical_offset_hu != 0
        || !matches!(table.layout_page_break(), TablePageBreak::RowBreak)
        || table.row_count == 0
        || table.col_count != 1
        || table.cells.len() != usize::from(table.row_count)
        || !table.cells.iter().enumerate().all(|(row, cell)| {
            cell.row == row as u16 && cell.col == 0 && cell.row_span == 1 && cell.col_span == 1
        })
        || signed_hwpunit(table.common.width) <= 0
        || declared_height <= 0
        || table.outer_margin_left <= 0
        || table.outer_margin_right <= 0
        || table.outer_margin_top <= 0
        || table.outer_margin_bottom <= 0
        || table.outer_margin_left != table.outer_margin_right
        || table.outer_margin_left != table.outer_margin_top
        || table.outer_margin_left != table.outer_margin_bottom
        || table.caption.is_some()
    {
        return None;
    }
    Some(i32::from(table.outer_margin_left))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::paragraph::LineSeg;
    use crate::model::shape::{HorzAlign, HorzRelTo, VertAlign};
    use crate::model::table::Cell;
    use crate::renderer::layout_frame::FrameExclusionPolicy;

    fn base_common() -> CommonObjAttr {
        CommonObjAttr {
            text_wrap: TextWrap::TopAndBottom,
            vert_rel_to: VertRelTo::Para,
            horz_rel_to: HorzRelTo::Column,
            horz_align: HorzAlign::Left,
            ..Default::default()
        }
    }

    fn supported_picture(flow: TextFlow) -> Picture {
        Picture {
            common: CommonObjAttr {
                width: 300,
                height: 200,
                text_wrap: TextWrap::Square,
                text_flow: flow,
                vert_rel_to: VertRelTo::Para,
                vert_align: VertAlign::Top,
                horz_rel_to: HorzRelTo::Column,
                horz_align: HorzAlign::Left,
                ..Default::default()
            },
            ..Default::default()
        }
    }

    /// [hwpx-cowork] 2026-11-26 R6A: 그릇(표 칸) 안 쪽·종이 기준 자리차지 개체만 고르고(문단 기준·글자처럼·어울림은 빠짐, 네 겹까지),
    /// 띠는 본문 위 + 높이 + 바깥 위·아래 여백 — 한/글 2022 기록 regression-20261103 A-149b4b3521b2(칸 안 쪽 위 그림 12000×6000 → 본문
    /// 첫 줄 6000).
    #[test]
    fn nested_escaped_page_objects_pick_only_page_topbottom_and_band_from_body_top() {
        use crate::model::paragraph::Paragraph;
        use crate::model::table::Table;
        let picture = |vert: VertRelTo, wrap: TextWrap, tac: bool| {
            Control::Picture(Box::new(Picture {
                common: CommonObjAttr {
                    width: 12000,
                    height: 6000,
                    text_wrap: wrap,
                    vert_rel_to: vert,
                    vert_align: VertAlign::Top,
                    horz_rel_to: HorzRelTo::Column,
                    horz_align: HorzAlign::Left,
                    treat_as_char: tac,
                    ..Default::default()
                },
                ..Default::default()
            }))
        };
        let table_with = |controls: Vec<Control>| {
            Control::Table(Box::new(Table {
                cells: vec![Cell {
                    paragraphs: vec![Paragraph { controls, ..Default::default() }],
                    ..Default::default()
                }],
                ..Default::default()
            }))
        };
        let table = table_with(vec![
            picture(VertRelTo::Page, TextWrap::TopAndBottom, false),
            picture(VertRelTo::Para, TextWrap::TopAndBottom, false),
            picture(VertRelTo::Page, TextWrap::TopAndBottom, true),
            picture(VertRelTo::Paper, TextWrap::Square, false),
            picture(VertRelTo::Paper, TextWrap::TopAndBottom, false),
        ]);
        let found = nested_escaped_page_objects(&table);
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].vert_rel_to, VertRelTo::Page);
        assert_eq!(found[1].vert_rel_to, VertRelTo::Paper);
        // 그릇 자신(최상위)은 고르지 않는다.
        assert!(nested_escaped_page_objects(&picture(VertRelTo::Page, TextWrap::TopAndBottom, false)).is_empty());
        // 다섯 겹째부터는 보지 않는다(네 겹까지).
        let mut deep = picture(VertRelTo::Page, TextWrap::TopAndBottom, false);
        for _ in 0..5 {
            deep = table_with(vec![deep]);
        }
        assert!(nested_escaped_page_objects(&deep).is_empty());

        let dpi = 96.0;
        let px = |hu: i32| hwpunit_to_px(hu, dpi);
        let body = LayoutRect { x: px(8504), y: px(9920), width: px(42520), height: px(65762) };
        let paper = LayoutRect { x: 0.0, y: 0.0, width: px(59528), height: px(84186) };
        let (top, bottom) = nested_escaped_page_band(found[0], &body, &body, &paper, dpi).expect("단과 가로로 겹침");
        assert!((top - body.y).abs() < 1e-6 && (bottom - (body.y + px(6000))).abs() < 1e-6);
        // 단과 가로로 겹치지 않으면 띠가 없다(가로 오프셋 70000 → 본문 오른쪽 밖).
        let mut far = found[0].clone();
        far.horizontal_offset = 70000;
        assert!(nested_escaped_page_band(&far, &body, &body, &paper, dpi).is_none());
    }

    #[test]
    fn picture_exclusion_maps_only_recovered_side_wrap_flows() {
        let both_sides = resolve_picture_exclusion(
            &supported_picture(TextFlow::BothSides),
            0..1_000,
            0..1_000,
            50,
            PaperOrigin::default(),
        )
        .expect("BothSides is represented by the physical row frame");
        assert_eq!(both_sides.policy, FrameExclusionPolicy::BothSides);

        let largest_only = resolve_picture_exclusion(
            &supported_picture(TextFlow::LargestOnly),
            0..1_000,
            0..1_000,
            50,
            PaperOrigin::default(),
        )
        .expect("LargestOnly has a recovered frame policy");
        assert_eq!(largest_only.policy, FrameExclusionPolicy::LargestSide);

        assert!(resolve_picture_exclusion(
            &supported_picture(TextFlow::LeftOnly),
            0..1_000,
            0..1_000,
            50,
            PaperOrigin::default(),
        )
        .is_none());
        assert!(resolve_picture_exclusion(
            &supported_picture(TextFlow::RightOnly),
            0..1_000,
            0..1_000,
            50,
            PaperOrigin::default(),
        )
        .is_none());
    }

    #[test]
    fn picture_exclusion_uses_flow_frame_for_oversized_current_square_float() {
        let mut picture = supported_picture(TextFlow::BothSides);
        picture.shape_attr.current_width = 900;
        picture.shape_attr.current_height = 800;

        let exclusion =
            resolve_picture_exclusion(&picture, 0..1_000, 0..1_000, 50, PaperOrigin::default())
                .expect("Square side-wrap float has a physical row frame");

        assert_eq!(exclusion.horizontal, 0..300);
        assert_eq!(exclusion.vertical, 50..250);
    }

    #[test]
    fn picture_exclusion_rejects_non_square_or_inline_hosts() {
        let mut picture = supported_picture(TextFlow::BothSides);
        picture.common.treat_as_char = true;
        assert!(
            resolve_picture_exclusion(&picture, 0..1_000, 0..1_000, 0, PaperOrigin::default())
                .is_none()
        );

        picture.common.treat_as_char = false;
        picture.common.text_wrap = TextWrap::TopAndBottom;
        assert!(
            resolve_picture_exclusion(&picture, 0..1_000, 0..1_000, 0, PaperOrigin::default())
                .is_none()
        );
    }

    #[test]
    fn signed_hwpunit_preserves_negative_offsets() {
        assert_eq!(signed_hwpunit((-43892i32) as u32), -43892);
        assert_eq!(signed_hwpunit(51100), 51100);
    }

    #[test]
    fn para_topbottom_float_predicate_requires_non_tac_para_topbottom() {
        let mut common = base_common();
        assert!(is_para_topbottom_float(&common));

        common.treat_as_char = true;
        assert!(!is_para_topbottom_float(&common));

        common.treat_as_char = false;
        common.text_wrap = TextWrap::Square;
        assert!(!is_para_topbottom_float(&common));

        common.text_wrap = TextWrap::TopAndBottom;
        common.vert_rel_to = VertRelTo::Page;
        assert!(!is_para_topbottom_float(&common));
    }

    fn stored_reset_fragment_candidate() -> (Paragraph, Table) {
        let mut cell = Cell::new_empty(0, 0, 41_954, 2_282, 1);
        cell.paragraphs = vec![
            Paragraph {
                line_segs: vec![
                    LineSeg {
                        vertical_pos: 0,
                        line_height: 2_000,
                        text_height: 1_000,
                        line_spacing: 1_000,
                        ..Default::default()
                    },
                    LineSeg {
                        vertical_pos: 1_000,
                        line_height: 2_000,
                        text_height: 1_000,
                        line_spacing: 1_000,
                        ..Default::default()
                    },
                ],
                ..Default::default()
            },
            Paragraph {
                line_segs: vec![LineSeg {
                    vertical_pos: 0,
                    line_height: 2_000,
                    text_height: 1_000,
                    line_spacing: 1_000,
                    ..Default::default()
                }],
                ..Default::default()
            },
        ];
        let table = Table {
            row_count: 1,
            col_count: 1,
            page_break: TablePageBreak::RowBreak,
            padding: crate::model::Padding {
                top: 141,
                bottom: 141,
                ..Default::default()
            },
            common: CommonObjAttr {
                width: 41_954,
                height: 2_282,
                treat_as_char: false,
                text_wrap: TextWrap::TopAndBottom,
                vert_rel_to: VertRelTo::Para,
                vert_align: VertAlign::Top,
                horz_rel_to: HorzRelTo::Column,
                horz_align: HorzAlign::Left,
                ..Default::default()
            },
            outer_margin_left: 283,
            outer_margin_right: 283,
            outer_margin_top: 283,
            outer_margin_bottom: 283,
            cells: vec![cell],
            ..Default::default()
        };
        let host = Paragraph {
            controls: vec![Control::Table(Box::new(table.clone()))],
            ..Default::default()
        };
        (host, table)
    }

    fn physical_outer_box_candidate() -> (Paragraph, Table, Paragraph) {
        let table = Table {
            row_count: 6,
            col_count: 1,
            page_break: TablePageBreak::RowBreak,
            common: CommonObjAttr {
                width: 41_954,
                height: 23_790,
                treat_as_char: false,
                text_wrap: TextWrap::TopAndBottom,
                vert_rel_to: VertRelTo::Para,
                vert_align: VertAlign::Top,
                horz_rel_to: HorzRelTo::Column,
                horz_align: HorzAlign::Left,
                ..Default::default()
            },
            outer_margin_left: 283,
            outer_margin_right: 283,
            outer_margin_top: 283,
            outer_margin_bottom: 283,
            cells: (0..6)
                .map(|row| Cell::new_empty(0, row, 41_954, 3_965, 1))
                .collect(),
            ..Default::default()
        };
        let host = Paragraph {
            line_segs: vec![LineSeg {
                vertical_pos: 0,
                line_height: 1,
                ..Default::default()
            }],
            controls: vec![Control::Table(Box::new(table.clone()))],
            ..Default::default()
        };
        let next = Paragraph {
            line_segs: vec![LineSeg {
                vertical_pos: 24_356,
                line_height: 1_000,
                ..Default::default()
            }],
            ..Default::default()
        };
        (host, table, next)
    }

}


