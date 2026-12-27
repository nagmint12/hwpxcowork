//! [hwpx-cowork] 2026-12-23 문서 모델 → 목록·표 고리의 입력. 모델을 읽는 자리는 여기뿐이다.
//!
//! 새 셈을 만들지 않는다 — 열 경계(`hancom_column_boundaries_hu`)·칸 안 여백·차지 상자(`object_alignment`)·줄 칸(`line_cell`)·
//! 개체 크기는 엔진의 다른 자리가 쓰는 함수를 부른다.
use super::engine::layout_paragraphs;
use super::*;
use crate::model::control::{Control, CTRL_CHAR_CODE_UNITS};
use crate::model::paragraph::{CharShapeRef, FileLines, Paragraph};
use crate::model::shape::{
    CaptionDirection, CommonObjAttr, HorzAlign, HorzRelTo, ShapeObject, TextFlow as ModelFlow, TextWrap,
    VertAlign, VertRelTo,
};
use crate::model::table::{Cell, Table, TablePageBreak};
use crate::model::Padding;
use crate::renderer::composer::build_line;
use crate::renderer::layout_frame::{COLUMN_WIDTH_QUANTUM_HWP, PARAGRAPH_MIN_BOX_WIDTH_HWP};
use crate::renderer::line_pieces::TextFlow;
use crate::renderer::object_alignment::{object_box_any_hu, vertical_offset_hu};
use crate::renderer::page_placement_list::control_common;
use crate::renderer::style_resolver::{ResolvedParaStyle, ResolvedStyleSet};
use crate::renderer::typeset::paragraph::grid::{
    ceil_to_grid, mul_div, LineGridRule,
};
use crate::renderer::HWPUNIT_PER_INCH;
use crate::storage::Unbounded;
use std::ops::Range;

/// 풀린 문단 모양의 px → HU. 원본 단위가 HU 의 절반이라 끝이 .5 인 값은 버린다(한/글의 정수 나눗셈).
pub(super) fn hu(px: f64, dpi: f64) -> Hu {
    let value = px * HWPUNIT_PER_INCH / dpi;
    let near = value.round();
    if (value - near).abs() < 1e-3 {
        near as Hu
    } else {
        value as Hu
    }
}

pub(super) fn style_of<'a>(
    p: &Paragraph,
    styles: &'a ResolvedStyleSet,
) -> Option<&'a ResolvedParaStyle> {
    styles.para_styles.get(usize::from(p.para_shape_id))
}

// ── 표 ──────────────────────────────────────────────────────────
/// 엔진 이름이 거꾸로다: `CellBreak` = HWPX TABLE(행 묶음째), `RowBreak` = HWPX CELL(글줄째).
fn split_of(table: &Table) -> Split {
    match table.page_break {
        TablePageBreak::None => Split::None,
        TablePageBreak::CellBreak => Split::Table,
        TablePageBreak::RowBreak => Split::Cell,
    }
}

/// 칸 안 여백. 제 여백을 켠 칸은 적힌 값 그대로다 — 음수도 그대로 쓴다(한/글 공개 문서 16개 4만 칸: 위아래 −1 인 칸의 높이가 글보다 2 작다).
/// 지금 길의 `effective_padding` 은 음수를 결측으로 보고 표 여백으로 바꾸고, HWPX 파서는 0 으로 읽는다(`hangul_padding`).
pub(crate) fn cell_padding(cell: &Cell, table: &Table) -> Padding {
    if cell.apply_inner_margin {
        cell.hangul_padding()
    } else {
        table.padding
    }
}

/// 표 하나의 바뀌지 않는 입력. 칸은 파일에 적힌 차례 그대로다(열 차례로 정렬하지 않는다 — 한/글은 이 차례로 놓는다).
pub(crate) fn table_spec(table: &Table, styles: &ResolvedStyleSet) -> Result<TableSpec, Halt> {
    // [hwpx-cowork] 2026-12-24 어느 입구로 온 표든 행 × 열만큼 자리를 잡기 전에 여기를 지난다.
    if let Some(name) = slots_fault(table) {
        return Err(Halt(name));
    }
    let measure = |cell: &Cell| {
        let pad = cell_padding(cell, table);
        (cell.hangul_width(), i64::from(pad.left) + i64::from(pad.right))
    };
    let bounds = match table.hancom_column_boundaries_of(measure, &Unbounded) {
        Ok(bounds) => bounds.ok_or(Halt("grid"))?,
        Err(never) => match never {},
    };
    let no_adjust = (table.attr | table.raw_table_record_attr) & 0x08 != 0;
    let slack = if no_adjust { 1 } else { 100 };
    let cells = table
        .cells
        .iter()
        .map(|cell| {
            let pad = cell_padding(cell, table);
            let pad_v = Hu::from(pad.top) + Hu::from(pad.bottom);
            CellSpec {
                row: cell.row,
                col: cell.col,
                row_span: cell.row_span,
                col_span: cell.col_span,
                decl_h: cell.hangul_height() as Hu,
                min_h: pad_v.max(slack),
                pad_v,
                header: cell.is_header,
            }
        })
        .collect();
    let border = usize::from(table.border_fill_id)
        .checked_sub(1)
        .and_then(|id| styles.border_styles.get(id));
    let mut spec = TableSpec {
        rows: table.row_count,
        cols: table.col_count,
        split: split_of(table),
        repeat_header: table.repeat_header,
        no_adjust,
        protect: table.common.size_protect,
        separate_line: border.is_some_and(|b| b.break_cell_separate_line),
        spacing: Hu::from(table.cell_spacing),
        cells,
        col_edges: bounds
            .iter()
            .map(|edge| (*edge).clamp(0, i64::from(Hu::MAX)) as Hu)
            .collect(),
        row_edges: Vec::new(),
        header_rows: 0,
        group_first: Vec::new(),
        row_at: Vec::new(),
        order: Vec::new(),
    };
    if spec.protect {
        spec.row_edges = spec.row_grid();
    }
    Ok(spec.index_rows())
}

/// 쪽·칸 조각 경계에서 나눌 수 있는 표인가. 아니면 A 를 받지 않고(한도 없음) 통째로 놓인다.
pub(crate) fn can_split(table: &Table) -> bool {
    !table.common.treat_as_char
        && !table.common.size_protect
        && table.page_break != TablePageBreak::None
        && table.common.vert_align == VertAlign::Top
        && !table.caption.as_ref().is_some_and(|c| {
            matches!(
                c.direction,
                CaptionDirection::Left | CaptionDirection::Right
            )
        })
        && table.cells.iter().all(|cell| cell.text_direction == 0)
}

// ── 글자 축 ───────────────────────────────────────────────────────
// 원시 자리의 축은 셋이다. **목록 축** = 기록(`LineRec`·`ParaRec`·`ObjFacts`)과 `list_axis` 사본, **모델 축** = `Paragraph` 의 글자 자리(캐럿·
// 선택·렌더 트리), **파일 축** = 저장기가 쓰는 글의 자리(모델 + 파일에 적혀 있던 안내 글). 캐럿은 `to_model`, 저장할 줄은 `to_file` 로 옮긴다.
/// 목록 축에만 있는 것 하나 — 끼운 글, 또는 모델이 싣지 않은 개체의 부호 자리(`chars` = 0).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct AxisInsert {
    /// 모델 축의 자리(끼운 글이면 필드 시작 부호 바로 뒤).
    pub raw: u32,
    pub units: u32,
    pub chars: u32,
    /// 끼운 글이면 그 필드의 **모델** 부호 차례, 싣지 않은 개체면 `list_axis` 사본의 부호 차례.
    pub control: u16,
    /// 누름틀의 안내 글인가(아니면 상호 참조의 번호, 또는 개체).
    pub guide: bool,
    /// 저장기가 이 글을 파일에 다시 적는가(`Field::guide_residue`). 열면서 넣은 안내 글·상호 참조 번호·싣지 않은 개체는 안 적는다.
    pub in_file: bool,
}

/// 목록 축에 끼운 것들, 앞에서부터. 비었으면 세 축이 같다 — `list_axis` 가 사본을 내는지와는 다른 물음이다(저장 줄만 바꾼 사본도 있다).
pub(crate) fn axis_inserts(p: &Paragraph) -> Vec<AxisInsert> {
    let objects = object_inserts(p);
    if objects.is_empty() {
        return field_inserts(p).into_iter().map(|field| field.at).collect();
    }
    let own = with_unread_objects(p);
    let mut out: Vec<(u32, AxisInsert)> = (0..)
        .zip(&objects)
        .map(|(before, object)| (object.raw + before * CTRL_CHAR_CODE_UNITS, *object))
        .collect();
    // 개체를 끼운 사본에서 찾은 필드를 개체가 없는 모델의 자리와 차례로 되돌린다.
    for field in field_inserts(&own) {
        let units = out[..objects.len()].partition_point(|(at, _)| *at < field.at.raw) as u32;
        let at = AxisInsert {
            raw: field.at.raw - units * CTRL_CHAR_CODE_UNITS,
            control: model_control(&objects, field.at.control).unwrap_or(field.at.control),
            ..field.at
        };
        out.push((field.at.raw, at));
    }
    out.sort_by_key(|(at, _)| *at);
    out.into_iter().map(|(_, insert)| insert).collect()
}

/// 목록 축 → 모델 축. 끼운 것의 한가운데면 그 `raw` 와 (몇째, 안쪽 유닛 수)를 낸다. 끼운 것의 처음은 가운데가 아니다.
pub(crate) fn to_model(inserts: &[AxisInsert], axis: u32) -> (u32, Option<(usize, u32)>) {
    let mut before = 0;
    for (index, insert) in inserts.iter().enumerate() {
        let start = insert.raw + before;
        if axis <= start {
            break;
        }
        if axis < start + insert.units {
            return (insert.raw, Some((index, axis - start)));
        }
        before += insert.units;
    }
    (axis - before, None)
}

/// 목록 축 → 파일 축(저장할 줄의 시작 글자). 파일에 적는 글은 세고 나머지는 뺀다. 안 적는 글의 한가운데는 그 글의 자리로 모인다.
pub(crate) fn to_file(inserts: &[AxisInsert], axis: u32) -> u32 {
    let (mut before, mut dropped) = (0, 0);
    for insert in inserts {
        let inside = axis.saturating_sub(insert.raw + before).min(insert.units);
        if !insert.in_file {
            dropped += inside;
        }
        if inside < insert.units {
            break;
        }
        before += insert.units;
    }
    axis - dropped
}

/// 사본의 부호 차례(`ObjKey::control`) → 모델의 부호 차례. 모델이 싣지 않은 개체면 `None`.
pub(crate) fn model_control(inserts: &[AxisInsert], control: u16) -> Option<u16> {
    let objects = inserts.iter().filter(|insert| insert.chars == 0).map(|insert| insert.control);
    let mut before = 0;
    for object in objects {
        match object.cmp(&control) {
            std::cmp::Ordering::Less => before += 1,
            std::cmp::Ordering::Equal => return None,
            std::cmp::Ordering::Greater => break,
        }
    }
    Some(control - before)
}

/// 필드에 끼울 글. `at` 의 자리와 부호 차례는 `p` 의 것이다.
struct FieldInsert<'a> {
    at: AxisInsert,
    owner: usize,
    text: &'a str,
    shape: Option<u32>,
}
fn field_inserts(p: &Paragraph) -> Vec<FieldInsert<'_>> {
    if p.field_ranges.is_empty() || p.char_offsets.len() != p.text.chars().count() {
        return Vec::new();
    }
    let marks = build_line::control_marks(p);
    let mut inserts: Vec<FieldInsert<'_>> = p
        .field_ranges
        .iter()
        .enumerate()
        .filter(|(_, range)| {
            range.start_char_idx == range.end_char_idx && range.inner_slot_count == 0
        })
        .filter_map(|(owner, range)| {
            let Some(Control::Field(field)) = p.controls.get(range.control_idx) else {
                return None;
            };
            let residue = field
                .guide_residue
                .as_ref()
                .filter(|residue| !residue.text.is_empty());
            let number = field.layout_crossref_display.as_deref();
            let (text, shape) = match residue {
                Some(residue) => (residue.text.as_str(), Some(residue.char_shape_id)),
                None => (number.or_else(|| field.opened_guide())?, None),
            };
            let at = AxisInsert {
                raw: marks[range.control_idx] + CTRL_CHAR_CODE_UNITS,
                units: text.chars().map(Paragraph::char_stream_len).sum(),
                chars: text.chars().count() as u32,
                control: u16::try_from(range.control_idx).unwrap_or(u16::MAX),
                guide: residue.is_some() || number.is_none(),
                in_file: residue.is_some(),
            };
            (!text.is_empty()).then_some(FieldInsert { at, owner, text, shape })
        })
        .collect();
    inserts.sort_by_key(|insert| insert.at.raw);
    inserts
}
/// 모델이 싣지 않은 개체의 자리.
fn object_inserts(p: &Paragraph) -> Vec<AxisInsert> {
    if p.unread_objects.is_empty() {
        return Vec::new();
    }
    let (end, marks) = (paragraph_end(p), build_line::control_marks(p));
    p.unread_objects
        .iter()
        .enumerate()
        .map(|(before, object)| {
            let raw = object.at.min(end);
            let control = marks.partition_point(|mark| *mark < raw) + before;
            AxisInsert {
                raw,
                units: CTRL_CHAR_CODE_UNITS,
                chars: 0,
                control: u16::try_from(control).unwrap_or(u16::MAX),
                guide: false,
                in_file: false,
            }
        })
        .collect()
}

// ── 문단 ─────────────────────────────────────────────────────────
/// 목록 조판이 읽는 글자 축의 문단. 한/글은 아직 안 고친 누름틀의 안내 글과 결과 글이 빈 상호 참조의 번호를 **문단 글자로** 조판하는데,
/// 우리 모델은 안내 글을 열 때 떼어 두고(`Field::guide_residue`) 번호는 따로 셈해 둔다(`layout_crossref_display`). 둘을 제자리에 끼운
/// 사본을 낸다 — 저장 줄의 글자 자리와 한/글 줄 기록이 이 축이고, 기록의 `utf16` 도 이 축이다. 끼울 것이 없으면 `None`(모델 그대로).
/// 파일에 글이 없던 누름틀에도 한/글은 열면서 안내 글을 넣는다([`Field::opened_guide`](crate::model::control::Field::opened_guide)).
/// 끼운 자리와 길이는 [`axis_inserts`] 가 낸다.
pub(crate) fn list_axis(p: &Paragraph) -> Option<Paragraph> {
    if !p.unread_objects.is_empty() {
        let own = with_unread_objects(p);
        return Some(list_axis(&own).unwrap_or(own));
    }
    // 여는 단계가 새로 지은 줄 대신 파일의 줄을 읽는다(한/글은 틀린 높이의 저장 줄도 받는다 — 실측 `verify/q04_keep_stale_metric`).
    if let Some(file) = p.file_lines.as_ref().filter(|_| !p.stored_text_partition_is_dirty()) {
        let mut own = p.clone();
        own.replace_line_segs(file.line_segs.clone());
        own.hwpx_axis_shift = file.axis_shift;
        // 파일의 줄이 통째로 있으면 `file_rows`(새로 지은 줄의 것)는 보지 않는다.
        own.file_rows = None;
        let mut own = list_axis(&own).unwrap_or(own);
        // 줄은 옮겼고 번호가 바뀐 자리만 남긴다(`stored::stored_rows`).
        own.file_lines = file.stale_at.map(|stale_at| {
            Box::new(FileLines { line_segs: Vec::new(), axis_shift: 0, stale_at: Some(stale_at) })
        });
        return Some(own);
    }
    let inserts = field_inserts(p);
    if inserts.is_empty() {
        return None;
    }
    let marks = build_line::control_marks(p);
    let mut out = p.clone();
    // 뒤에서부터 끼우면 앞 자리가 밀리지 않는다.
    for FieldInsert { at: AxisInsert { raw, units, chars, .. }, owner, text, shape } in inserts.into_iter().rev() {
        let at = out.field_ranges[owner].start_char_idx;
        let count = chars as usize;
        let byte = out
            .text
            .char_indices()
            .nth(at)
            .map_or(out.text.len(), |(byte, _)| byte);
        out.text.insert_str(byte, text);
        for offset in &mut out.char_offsets[at..] {
            *offset += units;
        }
        let mut next = raw;
        let offsets: Vec<u32> = text
            .chars()
            .map(|ch| {
                let offset = next;
                next += Paragraph::char_stream_len(ch);
                offset
            })
            .collect();
        out.char_offsets.splice(at..at, offsets);
        out.char_count += units;
        insert_shape(&mut out.char_shapes, raw, units, shape);
        for (index, range) in out.field_ranges.iter_mut().enumerate() {
            let after = marks[range.control_idx] >= raw;
            let empty = range.start_char_idx == range.end_char_idx;
            if index == owner || after || (range.end_char_idx >= at && !empty) {
                range.end_char_idx += count;
            }
            if after {
                range.start_char_idx += count;
            }
        }
        for (position, _) in out
            .layout_field_values
            .iter_mut()
            .filter(|(position, _)| *position >= at)
        {
            *position += count;
        }
        for position in out
            .literal_figure_spaces
            .iter_mut()
            .filter(|position| **position >= at)
        {
            *position += count;
        }
    }
    Some(out)
}

/// [hwpx-cowork] 2026-12-27 본문 문단의 글자 축 — 안내 글과 상호 참조의 번호를 끼운 사본과 끼운 것들. 끼울 것이 없으면 `None`. 본문의 줄 계획(`InlineFlowPlan::text_rows`)은 이 축의 자리를 갖는다. 줄은 문단의 것 그대로 두고(본문의 줄
/// 받기가 파일의 줄인지 스스로 가린다), 부호 차례를 바꾸는 싣지 않은 개체는 끼우지 않는다.
pub(crate) fn body_axis(p: &Paragraph) -> Option<(Paragraph, Vec<AxisInsert>)> {
    if !p.unread_objects.is_empty() || p.field_ranges.is_empty() {
        return None;
    }
    let inserts: Vec<AxisInsert> = field_inserts(p).into_iter().map(|field| field.at).collect();
    if inserts.is_empty() {
        return None;
    }
    let mut own = p.clone();
    own.file_lines = None;
    Some((list_axis(&own)?, inserts))
}

/// 모델이 싣지 않은 개체를 제 부호 자리(8유닛)에 끼운 사본. 기록의 부호 번호(`ObjKey::control`)도 이 사본의 차례다.
fn with_unread_objects(p: &Paragraph) -> Paragraph {
    let mut out = p.clone();
    let objects = std::mem::take(&mut out.unread_objects).into_iter().zip(object_inserts(p));
    for (before, (object, AxisInsert { raw: at, control, .. })) in objects.enumerate().rev() {
        let index = usize::from(control) - before;
        out.controls.insert(index, object.control);
        for offset in out.char_offsets.iter_mut().filter(|offset| **offset >= at) {
            *offset += CTRL_CHAR_CODE_UNITS;
        }
        // 같은 자리에서 여는 글자 모양 구간은 개체의 것까지만 앞에 남는다(문단 첫 구간은 늘 남는다).
        let from = out.char_shapes.partition_point(|shape| shape.start_pos < at);
        let to = out.char_shapes.partition_point(|shape| shape.start_pos <= at);
        let own = out.char_shapes[from..to].iter().position(|shape| shape.char_shape_id == object.char_shape_id);
        let kept = own.map_or(from, |own| from + own + 1).max(1);
        for shape in out.char_shapes.iter_mut().skip(kept) {
            shape.start_pos += CTRL_CHAR_CODE_UNITS;
        }
        for range in &mut out.field_ranges {
            if range.control_idx >= index {
                range.control_idx += 1;
            } else if index <= range.control_idx + range.inner_slot_count {
                range.inner_slot_count += 1;
            }
        }
        out.char_count += CTRL_CHAR_CODE_UNITS;
        out.has_para_text = true;
    }
    out
}

/// 구역의 줄 격자(HU). 칸 안 가로 글에는 구역이 세로쓰기이거나 원고지여도 걸린다(한/글 `n6s2v`·`n6s2wg`) — 본문의 셈
/// (`grid::section_line_grid`)은 그 구역을 뺀다.
pub(crate) fn cell_line_grid(paragraphs: &[Paragraph]) -> Hu {
    let section = paragraphs.first().and_then(|p| {
        p.controls.iter().find_map(|control| match control {
            Control::SectionDef(section) => Some(section),
            _ => None,
        })
    });
    section.map_or(0, |section| Hu::from(section.line_grid).max(0))
}

/// 원시 자리 `raw` 에 `units` 만큼 글을 끼웠을 때의 글자 모양 구간. `shape` 가 없으면 그 자리의 모양을 잇는다.
fn insert_shape(shapes: &mut Vec<CharShapeRef>, raw: u32, units: u32, shape: Option<u32>) {
    let before = shapes.partition_point(|s| s.start_pos < raw);
    let after = shapes.partition_point(|s| s.start_pos <= raw);
    let following = after.checked_sub(1).map(|at| shapes[at].char_shape_id);
    for s in &mut shapes[after..] {
        s.start_pos += units;
    }
    let (Some(shape), Some(following)) = (shape, following) else {
        return;
    };
    let run = |start_pos, char_shape_id| CharShapeRef {
        start_pos,
        char_shape_id,
    };
    shapes.splice(
        before..after,
        [run(raw, shape), run(raw + units, following)],
    );
}

/// 목록의 단 폭 — 4HU 격자로 내린 값(줄과 개체 자리가 같은 값을 쓴다: 한/글은 안쪽 폭 49,891 에서 49,520 개체를 가운데 184 에 놓는다).
pub(crate) fn column_width(host: &ListHost) -> Hu {
    host.width - host.width.rem_euclid(COLUMN_WIDTH_QUANTUM_HWP)
}

/// 문단 줄 상자(칸 안쪽 왼쪽 끝 기준). 폭은 4HU 격자로 내린 뒤 문단 여백을 빼고, 최소 폭보다 좁으면 여백을 버린다.
/// 번호·글머리표 문단도 제 왼 여백에서 시작한다.
pub(super) fn paragraph_box(cx: &ListCx<'_>, p: &Paragraph, host: &ListHost) -> Range<Hu> {
    let width = column_width(host);
    let (left, right) = style_of(p, cx.styles).map_or((0, 0), |s| {
        (hu(s.margin_left, cx.dpi), hu(s.margin_right, cx.dpi))
    });
    let least = minimum_width(cx);
    if width - right - left < least {
        0..least
    } else {
        left..width - right
    }
}
/// 줄 조각의 최소 폭. 호환 `applyMinColumnWidthTo1mm` 이면 283.
pub(super) fn minimum_width(cx: &ListCx<'_>) -> Hu {
    if cx.styles.flow_options.min_column_1mm {
        283
    } else {
        PARAGRAPH_MIN_BOX_WIDTH_HWP
    }
}

/// 줄 칸의 문단 몫. 격자도 호환 비트도 없으면 `None`.
pub(super) fn grid_rule(cx: &ListCx<'_>, p: &Paragraph) -> LineGridRule {
    LineGridRule::for_paragraph(cx.line_grid, cx.styles.flow_options, style_of(p, cx.styles))
}
/// 줄 위끝과 앞·뒤 간격을 올리는 격자. 구역 호환 비트 0(baseLineSpacingOnLineGrid)이면 올리지 않는다.
fn top_grid(rule: LineGridRule) -> Hu {
    if rule.base_on_grid {
        0
    } else {
        rule.grid.max(0)
    }
}

/// 문단 끝 표지 앞의 원시 자리.
pub(super) fn paragraph_end(p: &Paragraph) -> u32 {
    let text = match p.char_offsets.last().zip(p.text.chars().last()) {
        Some((offset, ch)) => offset + Paragraph::char_stream_len(ch),
        None => p.text.chars().map(Paragraph::char_stream_len).sum(),
    };
    text.max(p.char_count.saturating_sub(1))
}

/// 글자처럼 개체의 차지 크기와 표 기록(조판 부호 차례 → 값). 줄을 짓기 전에 한 번 잰다.
#[derive(Debug, Clone, Default)]
pub(crate) struct InlineSizes(pub Vec<(u16, (Hu, Hu), Option<NestedTable>)>);
impl InlineSizes {
    fn size(&self, control: usize) -> (Hu, Hu) {
        self.0
            .iter()
            .find(|(at, ..)| usize::from(*at) == control)
            .map_or((0, 0), |(_, size, _)| *size)
    }
}

/// 칸이 놓지 않고 본문이 놓는 개체(쪽·종이 기준, 본문 제한을 끔).
pub(super) fn body_places(common: &CommonObjAttr) -> bool {
    !common.treat_as_char && (common.vert_rel_to != VertRelTo::Para || !common.flow_with_text)
}

pub(super) fn text_flow(common: &CommonObjAttr) -> TextFlow {
    match common.text_flow {
        ModelFlow::BothSides => TextFlow::BothSides,
        ModelFlow::LeftOnly => TextFlow::LeftOnly,
        ModelFlow::RightOnly => TextFlow::RightOnly,
        ModelFlow::LargestOnly => TextFlow::LargestOnly,
    }
}

/// 두께 없는 선 도형의 차지 크기: 폭이 0 이면 폭 1, 아니고 높이가 0 이면 높이 1(공개 문서의 놓인 선 222개 — 다른 도형의 0 은 그대로다).
pub(super) fn thin_line(control: &Control, (w, h): (Hu, Hu)) -> (Hu, Hu) {
    match control {
        Control::Shape(shape) if matches!(**shape, ShapeObject::Line(_)) => {
            match (shape.flow_width_hu(), shape.flow_height_hu()) {
                (0, _) => (w + 1, h),
                (_, 0) => (w, h + 1),
                _ => (w, h),
            }
        }
        _ => (w, h),
    }
}

/// 글상자가 글에 맞춰 늘어난 높이(지금 모델 높이와의 차). 한/글은 글상자의 글도 같은 목록 조판으로 짜고, 크기 고정이 아니면 높이를
/// `안 여백 + 목록의 사용 높이` 까지 늘린다 — 첫 문단의 위 간격과 떠 있는 개체 아래끝이 저절로 든다(공개 문서 `rowbreak-problem-pages`:
/// 위 간격 500 까지 20,245). 여는 단계의 셈(`textbox_autogrow`)은 지금 길이 쓰는 값이라 그대로 둔다. 상대 크기·세로쓰기·줄 격자 구역·빈
/// 글상자는 재지 않았으므로 여는 단계의 값을 쓴다.
fn textbox_growth(cx: &ListCx<'_>, control: &Control) -> Hu {
    use crate::model::shape::SizeCriterion;
    let Control::Shape(shape) = control else { return 0 };
    let ShapeObject::Rectangle(rect) = &**shape else { return 0 };
    let (common, Some(text)) = (&rect.common, rect.drawing.text_box.as_ref()) else { return 0 };
    let [left, right, top, bottom] = text_box_margins(text);
    let width = common.width as Hu - left - right;
    let unread = text.paragraphs.iter().flat_map(|p| &p.controls).any(|control| matches!(control, Control::ColumnDef(def) if def.column_count > 1));
    if common.size_protect
        || common.height == 0
        || width <= 0
        || common.width_criterion != SizeCriterion::Absolute
        || common.height_criterion != SizeCriterion::Absolute
        || text.list_attr & 0x07 != 0
        || text.vertical_all
        || cx.line_grid != 0
        || cx.depth >= MAX_DEPTH
        || unread
        || text.paragraphs.iter().all(|p| p.text.is_empty() && p.controls.is_empty())
    {
        return 0;
    }
    let host = text_box_host(text, common.width as Hu);
    let inner = ListCx { depth: cx.depth + 1, ..*cx };
    match layout_paragraphs(&inner, &text.paragraphs, host, false, None) {
        Ok(ListOut::Done(list)) => {
            let declared = common.auto_grow_base_height.unwrap_or(common.height) as Hu;
            let needed = list.used + top + bottom;
            declared.max(needed) - common.height as Hu
        }
        _ => 0,
    }
}

/// 글자처럼 놓인 표 아닌 개체의 차지 크기. 줄 층의 셈은 한 축이라도 0 인 선을 크기 없음으로 본다.
pub(super) fn inline_size(cx: &ListCx<'_>, control: &Control) -> (Hu, Hu) {
    let (w, h) = build_line::inline_object_size(control)
        .or_else(|| {
            let line = matches!(control, Control::Shape(shape) if matches!(**shape, ShapeObject::Line(_)));
            let bounds = object_box_any_hu(control, None, None, cx.styles.flow_options.extend_vert_limit);
            bounds.filter(|_| line).map(|b| thin_line(control, (b.width, b.height)))
        })
        .unwrap_or((0, 0));
    (w, h + textbox_growth(cx, control))
}

/// 줄 놓기에 필요한 문단 성질. `stored` = 이 목록이 저장 줄을 받는가.
pub(crate) fn para_facts(
    cx: &ListCx<'_>,
    para: u32,
    p: &Paragraph,
    host: &ListHost,
    inline: &InlineSizes,
    stored: bool,
) -> Result<ParaFacts, Halt> {
    let style = style_of(p, cx.styles);
    let y_grid = top_grid(grid_rule(cx, p));
    let gap = |px: f64| ceil_to_grid(hu(px, cx.dpi), y_grid);
    let marks = build_line::control_marks(p);
    let mut objects = Vec::new();
    for (index, (control, utf16)) in p.controls.iter().zip(&marks).enumerate() {
        // [hwpx-cowork] 2026-12-27 캡션의 개체는 기준과 본문 제한에 상관없이 캡션이 놓는다(한/글 2022 조판 회귀 A 묶음 caption 55배치 × 8개체: `A-0184851992c9` 뒤 문단 17,770 ↔ 14,770).
        let Some(common) = control_common(control).filter(|c| host.kind == ListKind::Caption || !body_places(c)) else {
            continue;
        };
        objects.push(object_facts(
            cx,
            (para, index),
            *utf16,
            control,
            common,
            style,
            host,
            inline,
        )?);
    }
    // 단 정의가 든 문단은 1단이어도 새 단 묶음을 연다(한/글 q23). 문단 안 어디에 있든 같다 — 글이나 글자처럼 그림 뒤여도 그 문단부터다(`rv9_band`).
    // 간격은 구역의 값이다. 구역 정의가 함께 있으면 열지 않는다(구역을 먼저 본다) — 공개 문서의 칸에서 첫 문단이 아닌 단 정의 22곳
    // 가운데 단 정의만 든 19곳은 모두 열고, 구역 정의와 함께인 3곳은 모두 보통 문단으로 흐른다.
    let has_section = p.controls.iter().any(|control| matches!(control, Control::SectionDef(_)));
    let new_band = p.controls.iter().any(|control| matches!(control, Control::ColumnDef(_)));
    Ok(ParaFacts {
        before: gap(style.map_or(0.0, |s| s.spacing_before)),
        after: gap(style.map_or(0.0, |s| s.spacing_after)),
        keep_lines: style.is_some_and(|s| s.keep_lines),
        keep_next: style.is_some_and(|s| s.keep_with_next),
        widow: style.is_some_and(|s| s.widow_orphan),
        y_grid,
        new_band: (para > 0 && new_band && !has_section).then_some(cx.space_columns),
        stored: if stored {
            let inline = objects.iter().filter(|o| o.inline).map(|o| o.utf16);
            stored::stored_rows(cx, para, p, inline)
        } else {
            Vec::new()
        },
        objects,
    })
}

#[allow(clippy::too_many_arguments)]
fn object_facts(
    cx: &ListCx<'_>,
    (para, index): (u32, usize),
    utf16: u32,
    control: &Control,
    common: &CommonObjAttr,
    style: Option<&ResolvedParaStyle>,
    host: &ListHost,
    inline: &InlineSizes,
) -> Result<ObjFacts, Halt> {
    let flow = cx.styles.flow_options;
    let table = if let Control::Table(table) = control {
        Some(&**table)
    } else {
        None
    };
    // 종이 = 칸 상자, 쪽·단 = 칸 안쪽, 문단 = 문단 여백 안(한/글 q06).
    let (h_from, h_to) = match common.horz_rel_to {
        HorzRelTo::Paper => (-host.pad_left, host.width + host.pad_right),
        HorzRelTo::Page | HorzRelTo::Column => (0, column_width(host)),
        HorzRelTo::Para => {
            let margin = |px: Option<f64>| px.map_or(0, |px| hu(px, cx.dpi));
            (
                margin(style.map(|s| s.margin_left)),
                column_width(host) - margin(style.map(|s| s.margin_right)),
            )
        }
    };
    let size = if common.treat_as_char {
        inline.size(index)
    } else if table.is_some() {
        // 표의 크기는 `ListEnv::table` 이 낸다.
        (0, 0)
    } else {
        match object_box_any_hu(control, None, None, flow.extend_vert_limit) {
            Some(b) => thin_line(control, (b.width, b.height + textbox_growth(cx, control))),
            None => build_line::form_size(control).unwrap_or((0, 0)),
        }
    };
    Ok(ObjFacts {
        key: ObjKey {
            para,
            control: u16::try_from(index).map_err(|_| Halt("line_unfit"))?,
        },
        utf16,
        inline: common.treat_as_char,
        wrap: match common.text_wrap {
            TextWrap::Square | TextWrap::Tight | TextWrap::Through => Wrap::Square,
            TextWrap::TopAndBottom => Wrap::TopBottom,
            TextWrap::BehindText => Wrap::Behind,
            TextWrap::InFrontOfText => Wrap::Front,
        },
        hold_anchor: common.prevent_page_break != 0,
        allow_overlap: common.allow_overlap,
        is_table: table.is_some(),
        can_split: table.is_some_and(can_split),
        // 음수 오프셋은 여기서 0 이 된다(고리는 자르지 않는다 — 한/글 공개 문서 143건).
        v_off: vertical_offset_hu(common, flow.extend_vert_limit),
        v_frame: (common.vert_rel_to != VertRelTo::Para && !common.treat_as_char).then(|| {
            use crate::model::shape::VertAlign;
            match crate::renderer::float_placement::effective_vert_align(common.vert_rel_to, common.layout_vert_align()) {
                VertAlign::Top | VertAlign::Inside => HAlign::Left,
                VertAlign::Center => HAlign::Center,
                VertAlign::Bottom | VertAlign::Outside => HAlign::Right,
            }
        }),
        h_from,
        h_to,
        h_off: common.horizontal_offset as Hu,
        h_align: match common.horz_align {
            HorzAlign::Left | HorzAlign::Inside => HAlign::Left,
            HorzAlign::Center => HAlign::Center,
            HorzAlign::Right | HorzAlign::Outside => HAlign::Right,
        },
        size,
        ascent: inline_ascent(
            control,
            size.1,
            style.map_or(0, |s| s.vertical_alignment),
            flow.bottom_object_baseline,
        ),
    })
}

/// 글자처럼 개체가 줄 기준선 위로 차지하는 몫. 문단 세로 정렬이 글꼴 기준이 아니면 줄 기준선도 같은 정렬점이다.
fn inline_ascent(control: &Control, height: Hu, valign: u8, bottom: bool) -> Hu {
    match valign {
        1 => 0,
        2 => height / 2,
        3 => height,
        _ => build_line::object_baseline(control, height).unwrap_or_else(|| {
            if bottom {
                height
            } else {
                mul_div(height, 85, 100)
            }
        }),
    }
}

/// 줄의 기준선 칸. 세로 정렬이 글꼴 기준이 아닌 문단은 그 자리에 정렬점을 적는다(위 0 · 가운데 절반 · 아래 전체).
pub(super) fn aligned_baseline(valign: u8, height: Hu, baseline: Hu) -> Hu {
    match valign {
        1 => 0,
        2 => height / 2,
        3 => height,
        _ => baseline,
    }
}


#[cfg(test)]
/// 모델 축 → 목록 축. 그 자리에 끼운 것은 세지 않는다 — 빈 필드 안의 캐럿은 안내 글 앞이다.
pub(crate) fn to_axis(inserts: &[AxisInsert], raw: u32) -> u32 {
    let before = inserts.iter().take_while(|insert| insert.raw < raw);
    raw + before.map(|insert| insert.units).sum::<u32>()
}
