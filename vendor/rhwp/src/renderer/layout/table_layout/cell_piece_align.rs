//! [hwpx-cowork] 2026-11-28 칸 K5f: 칸 세로 정렬 자리 — `renderer/float_placement.rs` 의
//! 저장 빈 그림 칸 프레임·저장 내용 묶음 옮김·밀린 줄 그림 원점과 `float_placement/stored_cell_flow_picture.rs` 의 그림 점유 끝을
//! 글자 그대로 옮긴 것(결과 그대로). 이 파일은 `float_placement` 의 하위 모듈(`#[path]`)이라 `use super::*;` 로 같은 이름을 보고,
//! 옛 이름은 `float_placement` 가 다시 내보낸다. 3단계에서 칸 조각 세로 정렬 한 규칙으로 접는다( 2b–3 행).
use super::*;

/// Original cell frame shared by an empty anchor line and its picture band.
/// All pictures retain their signed offsets from one paragraph origin.
#[derive(Debug, Clone, Copy)]
pub(crate) struct StoredEmptyPictureCellFrame {
    pub line_offset_hu: i32,
    pub picture_band_origin_hu: i32,
    pub content_height_hu: i32,
}

impl StoredEmptyPictureCellFrame {
    pub(crate) fn paragraph_origin_offset_px(
        self,
        inner_height: f64,
        align: crate::model::table::VerticalAlign,
        dpi: f64,
    ) -> f64 {
        use crate::model::table::VerticalAlign;
        let free = (inner_height - hwpunit_to_px(self.content_height_hu, dpi)).max(0.0);
        let alignment = match align {
            VerticalAlign::Top => 0.0,
            VerticalAlign::Center => free / 2.0,
            VerticalAlign::Bottom => free,
        };
        alignment + hwpunit_to_px(self.line_offset_hu, dpi)
    }
}

pub(crate) fn stored_empty_picture_cell_frame(
    cell: &crate::model::table::Cell,
    table: &Table,
) -> Option<StoredEmptyPictureCellFrame> {
    use crate::model::paragraph::LineSeg;
    use crate::model::table::VerticalAlign;
    if let Some(frame) = stored_empty_square_picture_cell_frame(cell) {
        return Some(frame);
    }
    if cell.row_span != 1
        || cell.text_direction != 0
        || cell.vertical_align != VerticalAlign::Bottom
    {
        return None;
    }
    let [para] = cell.paragraphs.as_slice() else {
        return None;
    };
    let [line] = para.line_segs.as_slice() else {
        return None;
    };
    if !para.text.trim().is_empty()
        || para.column_type != crate::model::paragraph::ColumnBreakType::None
        || para.stored_text_partition_is_dirty()
        || para.cell_format_vpos_dirty
        || para.controls.is_empty()
        || line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        || line.vertical_pos <= 0
        || line.line_height <= 0
    {
        return None;
    }
    let padding = cell.effective_padding(&table.padding);
    let tail_height = line
        .line_height
        .checked_add(i32::from(padding.top))?
        .checked_add(i32::from(padding.bottom))?;
    let row_height = table
        .cells
        .iter()
        .filter(|other| other.row == cell.row && other.row_span == 1)
        .map(|other| signed_hwpunit(other.height))
        .max()?;
    // 빈 셀의 선언 높이는 마지막 줄과 안 여백이며, 저장 줄 위치까지 더하면 행을 닫는다.
    if padding.top < 0
        || padding.bottom < 0
        || signed_hwpunit(cell.height) != tail_height
        || line.vertical_pos.checked_add(tail_height)? != row_height
    {
        return None;
    }
    let mut picture_band_end = 0;
    let mut has_flow_picture = false;
    for control in &para.controls {
        let Control::Picture(picture) = control else {
            return None;
        };
        let common = &picture.common;
        let offset = signed_hwpunit(common.vertical_offset);
        if common.treat_as_char
            || !common.flow_with_text
            || picture.caption.is_some()
            || common.vert_rel_to != VertRelTo::Para
            || common.layout_vert_align() != VertAlign::Top
            || !matches!(
                common.text_wrap,
                TextWrap::TopAndBottom | TextWrap::InFrontOfText
            )
            || offset < 0
            || signed_hwpunit(common.height) <= 0
            || common.margin.top != 0
            || common.margin.bottom != 0
        {
            return None;
        }
        has_flow_picture |= common.text_wrap == TextWrap::TopAndBottom;
        picture_band_end = picture_band_end.max(offset.checked_add(signed_hwpunit(common.height))?);
    }
    if !has_flow_picture || picture_band_end > line.vertical_pos {
        return None;
    }
    Some(StoredEmptyPictureCellFrame {
        line_offset_hu: line.vertical_pos,
        picture_band_origin_hu: line.vertical_pos - picture_band_end,
        content_height_hu: line.vertical_pos.checked_add(line.line_height)?,
    })
}

/// [#8737] 셀 세로 정렬이 저장 내용 묶음을 옮기는 양(px).
pub(crate) fn stored_cell_block_align_shift(
    align: crate::model::table::VerticalAlign,
    inner_height: f64,
    paragraphs: &[Paragraph],
    dpi: f64,
) -> f64 {
    use crate::model::table::VerticalAlign;
    let Some(extent) = stored_cell_content_extent_hu(paragraphs) else {
        return 0.0;
    };
    let free = (inner_height - hwpunit_to_px(extent, dpi)).max(0.0);
    match align {
        VerticalAlign::Top => 0.0,
        VerticalAlign::Center => free / 2.0,
        VerticalAlign::Bottom => free,
    }
}

/// [#8737] 셀 문단의 자리차지 그림(세로 기준 문단)이 **자기 앵커 줄을 아래로 민** 저장 형상이면
/// 그림 원점(문단 시작, HWPUNIT, 셀 내용 기준)을 돌려준다.
///
/// 한/글은 이 그림을 문단 맨 위에 두고 첫 줄을 그림 틀 아래로 밀어 저장한다. 그래서 첫 줄
/// vpos 가 「문단 시작 + 그림 틀(높이 + 위아래 바깥 여백 + 양수 세로 오프셋)」과 정확히 같다
/// (1311000-201100031 33쪽: 0 + 12615 = 12615). 이 등식이 없으면(줄이 그림에 밀리지 않은
/// #5734 의 쌓인 그림 등) `None` 이고, 호출자는 종전대로 저장 줄 vpos 를 원점으로 쓴다.
pub(crate) fn stored_cell_picture_pushed_line_origin_hu(
    paragraphs: &[Paragraph],
    para_index: usize,
    common: &CommonObjAttr,
) -> Option<i32> {
    use crate::model::paragraph::LineSeg;
    let para = paragraphs.get(para_index)?;
    let first = para.line_segs.first()?;
    let offset = signed_hwpunit(common.vertical_offset);
    if common.treat_as_char
        || common.text_wrap != TextWrap::TopAndBottom
        || common.vert_rel_to != VertRelTo::Para
        || common.layout_vert_align() != VertAlign::Top
        || !common.flow_with_text
        || offset < 0
        || para.stored_text_partition_is_dirty()
        || first.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
    {
        return None;
    }
    let para_start = if para_index == 0 {
        0
    } else {
        let previous = paragraphs[para_index - 1].line_segs.last()?;
        if previous.line_spacing < 0 || previous.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0 {
            return None;
        }
        previous
            .vertical_pos
            .checked_add(previous.line_height)?
            .checked_add(previous.line_spacing)?
    };
    let frame = i32::try_from(common.height)
        .ok()?
        .checked_add(i32::from(common.margin.top))?
        .checked_add(i32::from(common.margin.bottom))?
        .checked_add(offset)?;
    (frame > 0 && first.vertical_pos == para_start.checked_add(frame)?).then_some(para_start)
}

pub(crate) fn stored_cell_flow_picture_extent_hu(
    paragraphs: &[Paragraph],
    stored_layout: bool,
) -> Option<i32> {
    paragraphs
        .iter()
        .enumerate()
        .flat_map(|(index, para)| {
            para.controls.iter().filter_map(move |control| {
                let Control::Picture(picture) = control else {
                    return None;
                };
                stored_cell_flow_picture_frame(paragraphs, index, picture, stored_layout)
                    .map(|frame| frame.bottom_hu)
            })
        })
        .max()
}
