//! 텍스트와 TAC 표의 공통 물리 줄 배치. 원본 LineSeg/문자 offset은 변경하지 않는다.
//!
//! 페이지 배치 소유자가 원점과 선행 제외 영역을 전달하고, 확정 결과의 높이와 좌표를
//! 함께 소비한다. 이 모듈은 RenderNode를 만들거나 문서 캐시를 수정하지 않는다.


pub(crate) mod object_rows;
pub(crate) mod record_rows;
pub(crate) mod rows_memo;

use crate::model::{
    control::Control, paragraph::Paragraph,
};

use super::{
    float_placement::ObjectPlacementFrame,
    height_measurer::MeasuredTable,
    hwpunit_to_px,
    layout_frame::FrameExclusion,
    px_to_hwpunit,
    style_resolver::{ResolvedParaStyle, ResolvedStyleSet},
};

/// 문단 하나의 줄. 좌표와 높이는 같은 계산의 결과이고, 확정 후 단 상대 좌표로 보관한다.
#[derive(Debug, Clone, PartialEq)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub struct InlineFlowPlan {
    /// NO_LS 본문의 확정 frame 행. 원본 IR은 바꾸지 않고 fit와 paint에 함께 전달한다.
    pub(crate) text_rows: Option<Vec<crate::model::paragraph::LineSeg>>,
    pub(crate) text_spacing_before: Option<f64>,
    /// [hwpx-cowork] 2026-11-28 줄 조각 K9d-p1(R1): `text_rows` 줄마다의 줄 위 덧붙임 grid_top_pad(HU) — 글 계획이 줄 격자로
    /// 지었을 때만(비면 그리기가 종전대로 정함). 그리기(`layout_inline_flow_plan`)가 그 줄 안 글자·개체를 이만큼 내린다.
    pub(crate) text_line_top_extra: Vec<i32>,
    /// [hwpx-cowork] 2026-11-29 K9d: `text_rows` 줄마다의 줄 본체(HU, 줄 간격·격자 셈 `LineCell.body` = G(H)) — 글 계획이 줄 격자로 지었을 때만
    /// (비면 줄 높이). 쪽 끝 수용(`page_fit_end` — 줄 본체 아래끝)이 읽는다.
    pub(crate) text_line_body: Vec<i32>,
    /// [hwpx-cowork] 2026-11-29 K9d: 글 계획을 지은 틀의 줄 격자(줄 간격·격자 셈 규칙) — 승인된 저장 줄로 바꿀 때(`adopt_stored_rows`) 줄 전진·본체를
    /// 같은 규칙으로 다시 센다. 격자 없거나 글 계획이 아니면 없음.
    pub(crate) text_line_grid: Option<super::layout_frame::FrameLineGrid>,
    /// [hwpx-cowork] 2026-12-01 줄 범위: 이 단에 든 계획 줄(`text_rows`) 범위 [시작, 끝) — 줄 고리가 줄마다 수용해 한 문단의
    /// 줄을 두 단에 나눈 계획(쪽 항목 `PartialParagraph`)이다. 없으면 모든 줄. 이어지는 단의 계획은 같은 `text_rows` 를 가지고 앞 단 줄은
    /// 그리지 않는다(그리기 `layout_inline_flow_plan` 이 이 범위만 그림).
    pub(crate) line_range: Option<(usize, usize)>,
    /// [hwpx-cowork] 2026-12-26 글자처럼 개체도 줄 고리가 앉힌 계획(`inline_flow/object_rows.rs`) — 그리기는 개체마다 든 줄을 이 줄들에서 읽고, 글자처럼 표를 그 자리에 그린다.
    #[serde(default)]
    pub(crate) seats_objects: bool,
    /// [hwpx-cowork] 2026-12-25 밀림 상태 2(다음 조각이 남은 개체 아래)에서 줄 짓기가 멈춘 자리 — 남은 글의 첫 원시 글자 자리(UTF-16). `text_rows` 는 그 앞까지만 있고 나머지는
    /// 다음 단에서 짓는다(`record_rows::rebuild_from`). 줄 고리만 이런 계획을 받는다(`RowsUse::Record`).
    #[serde(default)]
    pub(crate) stopped_at: Option<usize>,
    pub start: f64,
    pub end: f64,
    /// 원래 가용 폭/높이에 실제로 간섭한 제외 영역이 있었는가.
    pub(crate) carved: bool,
}
crate::storage::clone_fields!(InlineFlowPlan, {text_rows, text_spacing_before, text_line_top_extra, text_line_body, text_line_grid, line_range, seats_objects, stopped_at, start, end, carved});

impl InlineFlowPlan {
    /// [hwpx-cowork] 2026-11-28: 계획 길의 줄 수용 = 한 규칙(`typeset::fit_boundary::body_fits_below` —
    /// 본체 아래끝 < 한계, HU 정수 엄격 — 같으면 넘침). 1100HU 글줄은 남은 1099·1100·1101 → 다음·다음·현재 쪽,
    /// 고정 간격 그림 3000·표 4000 은 남은 3001·4001 부터 들어간다(개체 수용도 같은 꼴). 종전에는 '고정 간격 + 간격보다
    /// 높은 줄'만 이 경계였고 나머지는 px `bottom > available + 허용치(0.01·0.0)` 라, 본체가 한계와 같은 줄을 받았다
    /// (`paraflow fit-1100`·`paraflow17 protected-2-0` —). 줄 종류·줄 간격 종류·허용치로 나누지 않는다.
    pub(crate) fn exceeds_row_budget(&self, bottom: f64, available: f64, dpi: f64) -> bool {
        !super::typeset::fit_boundary::body_fits_below(bottom, available, dpi)
    }

    pub(crate) fn relative_to(&mut self, y: f64) {
        self.start -= y;
        self.end -= y;
    }
}


/// 줄에서 폭이 없는 부호 — 쪽 감추기·쪽 번호 위치·새 번호·책갈피·찾아보기와 구역·단 정의, 머리말·꼬리말. 구역의 첫 문단은 늘 구역 정의를 품으므로, 그것을 글 문단으로 보지
/// 않으면 생성기가 채운 가짜 줄이 첫 문단에만 남는다(공개 문서 `outline_headings`·`short_table_*`: 한/글 2022 는 18pt 제목 줄을 1800 + 1080 으로 새로 짓는다).
pub(crate) fn takes_no_width(control: &Control) -> bool {
    matches!(control, Control::SectionDef(_) | Control::ColumnDef(_) | Control::Header(_) | Control::Footer(_))
        || super::composer::control_is_zero_width_line_item(control)
}

/// [hwpx-cowork] 2026-11-27 N2: 저장 줄이 한/글 자신의 조판 증언인가(합성 줄·편집으로 낡은 줄·빈 줄 상자 없음) — 개체 결정(N2)과
/// 별개인 저장 줄 유효성 입력(N3). N2 진입(`object_place`)은 개체 종류만으로 문단을 받고, 이 판정이 거짓이면 N3 경계로 넘긴다.
pub(crate) fn stored_float_host_lines_valid(para: &Paragraph) -> bool {
    !para.line_segs.is_empty()
        && !para.lines_are_built()
        && !para.stored_text_partition_is_dirty()
        && !para.cell_format_vpos_dirty
        && para.line_segs.iter().all(|line| {
            !line.is_built()
                && line.line_height > 0
        })
}

/// [hwpx-cowork] 2026-11-27: 줄 조각 검사가 건너뛰는 떠 있는 그림·도형 — 글 뒤·
/// 글 앞. 글자처럼도 한/글은 건너뛰지만 그 개체는 줄 안 상자라 줄 고리 계획이 따로 받는다(여기서는 셈 밖).
pub(crate) fn skipped_by_line_pieces(control: &Control) -> bool {
    use crate::model::shape::TextWrap;
    let common = match control {
        Control::Picture(picture) => &picture.common,
        Control::Shape(shape) => shape.common(),
        Control::Equation(equation) => &equation.common,
        _ => return false,
    };
    !common.treat_as_char && matches!(common.text_wrap, TextWrap::BehindText | TextWrap::InFrontOfText)
}

/// [hwpx-cowork] 2026-11-26 R4P2: 자리차지 기록의 줄 조각 배제 — 줄 [위, 아래) 와 차지 상자가 가로로 겹치면 그
/// 줄은 비고 다음 시도는 개체 아래끝이다. 줄의 가로 범위는 문단 상자(`container`)라, 문단 상자와 가로로
/// 겹치는 자리차지는 단 전폭 띠로 둔다(`LayoutFrame::try_carve` 가 쓸 조각이 없으면 띠 아래끝으로 옮김). 안 겹치면 줄을
/// 막지 않는다. 쪽 절대 HU.
pub(crate) fn topbottom_line_band(
    occupied: &FrameExclusion,
    column: &super::page_layout::LayoutRect,
    container: &super::page_layout::LayoutRect,
    dpi: f64,
) -> Option<FrameExclusion> {
    let left = px_to_hwpunit(container.x, dpi);
    let right = px_to_hwpunit(container.x + container.width, dpi);
    if occupied.horizontal.end <= left || right <= occupied.horizontal.start {
        return None;
    }
    Some(FrameExclusion {
        more: false,
        horizontal: px_to_hwpunit(column.x.min(container.x), dpi)
            ..px_to_hwpunit((column.x + column.width).max(container.x + container.width), dpi),
        vertical: occupied.vertical.clone(),
        policy: super::layout_frame::FrameExclusionPolicy::BothSides,
    })
}

/// [hwpx-cowork] 2026-11-26: 줄 고리 밖(종전 표 문단 길)에서도 같은 표 차지 상자를 쓴다(쪼개는 표의 자연 자리).
pub(crate) fn table_occupied(
    frame: &ObjectPlacementFrame<'_>,
    table: &crate::model::table::Table,
    measured: Option<&MeasuredTable>,
    flow_width_hu: Option<i32>,
) -> Option<FrameExclusion> {
    own_table_occupied(frame, table, measured, flow_width_hu)
}

/// [hwpx-cowork] 2026-11-26 R5B: 문단 기준 자리차지 표의 차지 상자(측정한 표 높이 + 바깥 여백, 쪽 절대 HU).
/// 자리식은 그림·도형과 같은 `ObjectPlacementFrame::position`(세로 오프셋 포함)이고, 높이는 행 측정 결과(`MeasuredTable`)다.
fn own_table_occupied(
    frame: &ObjectPlacementFrame<'_>,
    table: &crate::model::table::Table,
    measured: Option<&MeasuredTable>,
    flow_width_hu: Option<i32>,
) -> Option<FrameExclusion> {
    let measured = measured.filter(|m| m.unwrapped_table_depth == 0)?;
    let dpi = frame.dpi;
    let common = &table.common;
    // 폭은 표가 실제로 차지하는 폭(칸 격자 폭 — `Table::flow_width_hu`, 같은 앵커 쌓기 `sibling_objects` 와 같은 값)이다.
    // 한/글 2022 sibling-objects-20261124 table-cell-width: 선언 폭 15000·칸 폭 6000 인 표 옆(가로 7500)의 표는 밀리지 않는다.
    // [hwpx-cowork] 2026-11-26 R6B: 캡션 몫(occupied_box — `OccupiedBox::table` 의 `caption_sides`). 위·아래 캡션의 높이 + 간격은 측정한 표
    // 높이(`MeasuredTable.total_height`)에 이미 들어 있고, 옆 캡션은 폭 + 간격을 더한다. 그리기(`layout_table`)는 차지 상자 원점에서 위
    // 캡션·왼 캡션 몫을 스스로 건너 표 본체를 놓는다.
    let side_caption = table
        .caption
        .as_ref()
        .filter(|caption| {
            matches!(
                caption.direction,
                crate::model::shape::CaptionDirection::Left | crate::model::shape::CaptionDirection::Right
            )
        })
        .map_or(0.0, |caption| hwpunit_to_px(caption.width as i32 + caption.spacing as i32, dpi));
    let width = hwpunit_to_px(flow_width_hu.unwrap_or_else(|| table.flow_width_hu() as i32), dpi)
        + hwpunit_to_px(i32::from(table.outer_margin_left) + i32::from(table.outer_margin_right), dpi)
        + side_caption;
    let height = measured.total_height
        + hwpunit_to_px(i32::from(table.outer_margin_top) + i32::from(table.outer_margin_bottom), dpi);
    if width <= 0.0 || height <= 0.0 {
        return None;
    }
    let (x, y) = frame.position(common, width, height);
    if ![x, y].iter().all(|v| v.is_finite()) {
        return None;
    }
    let column_hu = px_to_hwpunit(frame.column.x, dpi);
    let round_hu = |px: f64| (px * super::HWPUNIT_PER_INCH / dpi).round() as i32;
    let left = column_hu.saturating_add(round_hu(x - frame.column.x));
    let top = px_to_hwpunit(y, dpi);
    Some(FrameExclusion {
        more: false,
        horizontal: left..left.saturating_add(round_hu(width)),
        vertical: top..top.saturating_add(round_hu(height)),
        policy: super::layout_frame::FrameExclusionPolicy::BothSides,
    })
}

/// [hwpx-cowork] R8T 대기열 2026-11-27 R8T16: 인라인 흐름 계획이 받는 문단 머리 — 없음·개요, 또는 글 있는 번호 문단.
/// 글머리표와 빈 번호 문단(캐럿이 원점 접기에 기대는 문단)은 받지 않는다. 다음 쪽 대기열의 뒤 문단 가드도 같은 판정을 쓴다.
pub(crate) fn inline_plan_accepts_head(para: &Paragraph, style: &ResolvedParaStyle) -> bool {
    use crate::model::style::HeadType;
    matches!(style.head_type, HeadType::None | HeadType::Outline) || inline_plan_publishes_numbered_origin(para, style)
}

fn inline_plan_publishes_numbered_origin(para: &Paragraph, style: &ResolvedParaStyle) -> bool {
    style.head_type == crate::model::style::HeadType::Number
        && para.text.chars().any(|c| c > '\u{001F}' && c != '\u{FFFC}' && !c.is_whitespace())
}

/// [hwpx-cowork] 2026-12-25 글줄 계획을 어떻게 쓰는가.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RowsUse<'a> {
    /// 문단의 줄이 모두 있어야 한다. 밀림 상태 2 에서 멈추면 계획이 없다.
    Whole,
    /// 새 길의 줄 고리(`typeset/table/record_place/free.rs`): 문단의 꼴을 가리지 않고, 저장 줄을 줄마다 받으며(`stored`), 멈춘 자리까지의 줄도 받는다
    /// (`InlineFlowPlan::stopped_at`).
    Record { stored: bool, tables: &'a [object_rows::TableBox] },
}

/// [hwpx-cowork] 2026-12-28 문단 위끝을 0 으로 두고 지은 줄. 쪽의 어디에 서는지는 들어 있지 않아, 막는 개체가 없는 문단은 자리가 바뀌어도 그대로 쓴다(`rows_memo`).
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct BuiltRows {
    rows: Vec<crate::model::paragraph::LineSeg>,
    /// 마지막 줄 다음의 위끝(HU).
    top: i32,
    line_top_extra: Vec<i32>,
    line_body: Vec<i32>,
    carved: bool,
    stopped_at: Option<usize>,
}

/// 앞 개체와 자기 개체의 배제 영역을 받은 현재 물리 frame 에서 본문 줄을 한 번 짠다.
fn plan_text_rows_with_storage<S: crate::storage::Storage>(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    placement: &ObjectPlacementFrame<'_>,
    preceding: &[FrameExclusion],
    float_host: bool,
    empty_anchor_exclusion: Option<usize>,
    line_grid: i32,
    any_head: bool,
    rows_use: RowsUse<'_>,
    memo: Option<&rows_memo::BodyRowsMemo>,
    storage: &S,
) -> Result<Option<InlineFlowPlan>, S::Error> {
    use super::composer::{build_line, ParagraphBox}; // [hwpx-cowork] 2026-11-28 줄 조각 K8: 줄 짓기 들머리(`build_line`)로 — 결과 그대로
    // [hwpx-cowork] 2026-11-26 R4P2: 자리차지 개체 host 는 같은 채움을 그 문단을 받는 목적으로 부른다.
    let layout = |para: &Paragraph, frame: &mut super::layout_frame::LayoutFrame| {
        if let RowsUse::Record { stored, tables } = rows_use {
            record_rows::fill(para, frame, styles, placement.dpi, 0, (stored, tables), storage)
        } else if float_host {
            super::composer::build_line::fill_float_host(para, frame, styles, placement.dpi, storage) // [hwpx-cowork] 2026-11-28: 줄 짓기 들머리(build_line)로 — 결과 그대로
        } else {
            build_line::fill_frame(para, frame, styles, placement.dpi, storage) // [hwpx-cowork] 2026-11-28 줄 조각 K8: 줄 짓기 들머리(`build_line`)로 — 결과 그대로
        }
    };
    let style = styles.para_style(para);
    // [hwpx-cowork] R8T 대기열 2026-11-27 R8T16: 번호(글 있는 문단)·개요 문단도 받는다 — 줄 상자는 보통 문단과 같은
    // [왼쪽 여백, 단 폭 − 오른쪽 여백] 에서 배제 상자를 깎는다(번호·들여쓰기는 줄 안). 한/글 2022 줄 기록(r16 시험지
    // numprobe — 번호 폭 I./1.·왼쪽 여백 0·200·2000·들여쓰기 0·+1500·내어쓰기 −2000 × 표 없음/왼쪽·오른쪽 어울림 표):
    // horzpos = max(왼쪽 여백, 배제 오른쪽 18566), 끝 = min(단 폭, 배제 왼쪽 23954) — 머리 없는 문단과 같다. 번호 문단의
    // 원점 접기(`ParagraphBox::with_derivable_origin(false)` — 빈 목록 문단 캐럿 차단)는 그대로 두고, 이 계획만 원점을
    // 공개한 상자를 쓴다(접힌 상자는 배제 상자와 여백만큼 어긋나 줄이 단 왼쪽 0 에서 시작했다). 글머리표는 재지 않아 종전대로.
    // [hwpx-cowork] 2026-12-24 새 길로 놓은 표의 문단(`any_head`)은 글머리표와 빈 번호 문단도 받는다. 머리는 줄 자리를 바꾸지 않는다 — 한/글 2022 시험지
    // `r7_bullet` 15사례: 글머리표 문단의 줄(빈 문단·한 줄·두 줄, 세로 오프셋 0·500·1100·3000, 앞 간격 0·400)이 머리 없는 문단과 같은 자리다.
    // [hwpx-cowork] 2026-12-27 파일 줄의 문단도 머리의 종류를 가리지 않는다(공개 문서 `issue6782` 문단 133: 글머리표 문단이 종이 기준 그림을 피해 다음 쪽 600).
    let any_head = any_head || para.keeps_file_lines();
    let numbered_rows_box = any_head || inline_plan_publishes_numbered_origin(para, style);
    if !any_head && !inline_plan_accepts_head(para, style) {
        return Ok(None);
    }
    let exclusions = storage.collect(preceding.iter().cloned())?;
    // [hwpx-cowork] 2026-11-28 줄 조각 K9d-p1(R1): 줄 격자 — 그림 줄 계획(`plan_in_list_with_storage`)과 같은 규칙·같은 첫 줄 위끝 식:
    // 기본 갈래는 G(앞 흐름 끝) + G(문단 위 간격), 둘째 갈래(baseLineSpacingOnLineGrid)는 그대로. 줄마다의 칸·grid_top_pad 은 틀이 줄을
    // 닫을 때(`LayoutFrame::line_grid`).
    let grid = super::typeset::paragraph::grid::LineGridRule::for_paragraph(line_grid, styles.flow_options, Some(style));
    let frame_grid = (!grid.is_inert()).then(|| super::layout_frame::FrameLineGrid {
        rule: grid,
        line: super::typeset::paragraph::grid::LineGridLine::of_style(0, 0, 0, style, placement.dpi),
    });
    // [hwpx-cowork] 2026-11-28 줄 조각 K9d sk18 고침: 첫 줄 위끝의 격자 올림은 글줄 조판(`grid::at_height`)과 같은 셈 — 앞 흐름 끝을 **쪽 본문 위**
    // 기준으로(`grid::column_alignment` — 두 단·중간에 시작한 단 묶음도 본문 격자, X1) 반올림해 올리고 위 간격은 격자 배수로.
    // 종전(단 위 기준·버림)은 두 단 첫 줄(x1colgrid2 2235 ↔ 2400)과 1HU 흐름 끝(버림으로 올림이 빠짐)에서 갈렸다.
    let hu_round = |v: f64| (v * crate::renderer::HWPUNIT_PER_INCH / placement.dpi).round() as i32;
    let text_top = if grid.grid > 0 && !grid.base_on_grid {
        let before = super::typeset::paragraph::grid::ceil_to_grid(hu_round(style.spacing_before), grid.grid);
        placement.paragraph_y
            + super::typeset::paragraph::grid::column_alignment(
                placement.paragraph_y - placement.body.y,
                grid.grid,
                placement.dpi,
            )
            + hwpunit_to_px(before, placement.dpi)
    } else {
        placement.paragraph_y + style.spacing_before
    };
    let dx = px_to_hwpunit(placement.column.x, placement.dpi);
    let paragraph_box = if numbered_rows_box {
        ParagraphBox::body(placement.column.width, style.margin_left, style.margin_right, placement.dpi)
    } else {
        ParagraphBox::body_for_style(placement.column.width, Some(style), placement.dpi)
    };
    if !paragraph_box.is_usable() {
        return Ok(None);
    }
    // 배제를 `top`(쪽 절대 px) 기준 틀 좌표로 옮겨 줄을 짓는다.
    // `first_line_clear` 면 틀 위 그 높이(HU)까지 배제의 윗부분을 걷는다 — 첫 줄은 이미 피하기를 마친 자리라 다시 피하지 않고, 둘째 줄부터는
    // 같은 배제를 그대로 피한다.
    let build_rows = |top: f64, first_line_clear: Option<i32>| -> Result<Option<(Vec<crate::model::paragraph::LineSeg>, super::layout_frame::LayoutFrame)>, S::Error> {
        // [hwpx-cowork] 2026-12-25 새 길의 표 옆 줄은 줄 고리와 같은 셈으로 줄 위끝을 바꾼다.
        let hair = if matches!(rows_use, RowsUse::Record { .. }) { record_rows::HAIR_PX } else { 0.0 };
        let dy = px_to_hwpunit(top + hair, placement.dpi);
        let mut shifted = storage.collect(exclusions.iter().cloned())?;
        for e in &mut shifted {
            e.horizontal = e.horizontal.start.saturating_sub(dx)..e.horizontal.end.saturating_sub(dx);
            e.vertical = e.vertical.start.saturating_sub(dy)..e.vertical.end.saturating_sub(dy);
            if let Some(clear) = first_line_clear {
                if e.vertical.start < clear {
                    e.vertical.start = clear.min(e.vertical.end);
                }
            }
        }
        let mut frame = paragraph_box.frame_with(0, shifted);
        frame.empty_anchor_exclusion = empty_anchor_exclusion;
        frame.counts_float_codes = any_head;
        frame.line_grid = frame_grid;
        // [hwpx-cowork] 2026-12-27 개체에 밀린 줄의 위끝도 격자로 올린다(칸 목록과 같다. 한/글 2022 시험지 `b2_grid` 격자2400_FTx: 표 아래의 줄 414px ↔ 405px). 원점(첫 줄 위끝)은 이미 격자 위다.
        frame.next_y_grid = if grid.base_on_grid { 0 } else { grid.grid.max(0) };
        // [hwpx-cowork] 본문 그림 어울림에서 Hunmin·MS_WORD는 여유 282/283HU 경계로 줄 조각을 만든다.
        if styles.flow_options.min_column_1mm {
            frame.minimum_width = 283;
        }
        Ok(layout(para, &mut frame)?.map(|rows| (rows, frame)))
    };
    //
    // 첫 줄의 위 간격을 떠 있는 개체 피하기 **뒤에** 더한다 — 첫 줄을 위 간격 없이 문단 위에 놓아 개체에 걸리면 개체 아래끝으로 내리고, 그
    // 자리에 위 간격을 더한다(`renderer/mod.rs` 빈 앵커 뒤 글 원점과 같은 차례). 꺼지면(기본 — HWP201X·HWP200X·Hunmin) 위 간격을 먼저 더한
    //
    // 아래끝 + 700, 같은 사례의 Hunmin 판 compatanhh·compatedgeh 는 흡수). 격자 문단(줄 간격·격자 셈 첫 줄 올림)은 이 갈래를 재지 않아 종전대로.
    // 위 간격 없는 자리에서 걸리지 않은 첫 줄은 위 간격을 더한 자리에서 개체에 걸려도 다시 피하지 않는다(— 피하기 판정은 위 간격 전 자리
    // 하나: compatanwh anchor-0-700-6166 뒤 글 = 7926 + 700 = 8626, 그림 10129 부터). 그 첫 줄 높이만큼 배제 윗부분을 걷고 짓는다.
    let build = || -> Result<Option<(std::sync::Arc<BuiltRows>, Option<f64>)>, S::Error> {
    let mut first_line_clear = None;
    let beneath_top = if styles.flow_options.prev_spacing_beneath
        && style.spacing_before > 0.0
        && !(grid.grid > 0 && !grid.base_on_grid)
        && !exclusions.is_empty()
    {
        match build_rows(placement.paragraph_y, None)? {
            Some((probe, _)) => match probe.first() {
                Some(row) if row.vertical_pos > 0 => {
                    Some(placement.paragraph_y + hwpunit_to_px(row.vertical_pos, placement.dpi) + style.spacing_before)
                }
                Some(row) => {
                    first_line_clear = Some(row.line_height.max(0));
                    None
                }
                None => None,
            },
            None => None,
        }
    } else {
        None
    };
    let text_top = beneath_top.unwrap_or(text_top);
    let Some((rows, frame)) = build_rows(text_top, first_line_clear)? else {
        return Ok(None);
    };
    if frame.stopped_at.is_some() && rows_use == RowsUse::Whole {
        return Ok(None);
    }
    let stopped_at = frame.stopped_at;
    // 배제 없는 frame과 행이 같으면 기존 owner를 유지한다.
    let mut clear_frame = paragraph_box.frame(0);
    clear_frame.line_grid = frame_grid;
    clear_frame.next_y_grid = if grid.base_on_grid { 0 } else { grid.grid.max(0) };
    clear_frame.counts_float_codes = any_head; // [hwpx-cowork] 2026-12-25 위 틀과 같은 줄 높이로 견준다.
    let Some(clear_rows) = layout(para, &mut clear_frame)? else {
        return Ok(None);
    };
    let same_rows = rows.len() == clear_rows.len()
        && rows.iter().zip(&clear_rows).all(|(a, b)| {
            a.text_start == b.text_start
                && a.vertical_pos == b.vertical_pos
                && a.column_start == b.column_start
                && a.segment_width == b.segment_width
        });
    // [hwpx-cowork] 2026-11-28 줄 조각 K9d-p1(R1): 격자 틀이 줄마다 남긴 grid_top_pad(조각 차례) — 격자 없거나 줄 수가 투영과 다르면 비움(그리기 종전대로).
    let text_line_top_extra = match frame_grid {
        Some(_) => {
            let extras = frame.project_top_extras();
            if extras.len() == rows.len() { extras } else { Vec::new() }
        }
        None => Vec::new(),
    };
    // [hwpx-cowork] 2026-11-29 K9d: 격자 틀의 줄 본체 G(H) — 쪽 끝 수용용(paraflow14 occupy-2-64800: 남은 962HU 에 900 줄 → G = 1200 이라 넘침, 한/글 다음 쪽).
    let text_line_body = match frame_grid {
        Some(_) => {
            let bodies = frame.project_bodies();
            if bodies.len() == rows.len() { bodies } else { Vec::new() }
        }
        None => Vec::new(),
    };
    Ok(Some((std::sync::Arc::new(BuiltRows { rows, top: frame.top, line_top_extra: text_line_top_extra, line_body: text_line_body, carved: !same_rows, stopped_at }), beneath_top)))
    };
    // [hwpx-cowork] 2026-12-28 막는 개체가 없는 글 문단은 기억한 줄을 쓴다 — 편집마다 안 바뀐 문단의 줄을 모두 다시 나누던 것이 뒤쪽 배치의 85% 였다.
    let ask = rows_memo::Ask { para, styles, column_width: placement.column.width, line_grid, dpi: placement.dpi, top: text_top.min(placement.paragraph_y), exclusions: &exclusions, anchor: empty_anchor_exclusion, rows_use };
    let Some((built, beneath_top)) = rows_memo::built_rows(memo, &ask, build)? else {
        return Ok(None);
    };
    let text_top = beneath_top.unwrap_or(text_top);
    // [hwpx-cowork] 2026-11-28 줄 조각 K9d sk18 고침: 문단 아래 간격도 줄 간격·격자 계산을 따른다 — 기본 격자 갈래는 격자 배수로 올린다(`grid::at_height` 의
    // `snap_spacing` 과 같은 셈). paraflow15 after-1-next-0: 아래 간격 1HU → 뒤 문단 첫 줄 3600(엔진 2400).
    let spacing_after = if grid.grid > 0 && !grid.base_on_grid {
        hwpunit_to_px(super::typeset::paragraph::grid::ceil_to_grid(hu_round(style.spacing_after), grid.grid), placement.dpi)
    } else {
        style.spacing_after
    };
    let end = text_top + hwpunit_to_px(built.top, placement.dpi) + spacing_after;
    let BuiltRows { rows, top: _, line_top_extra, line_body, carved, stopped_at } = std::sync::Arc::try_unwrap(built).unwrap_or_else(|shared| (*shared).clone());
    Ok(Some(InlineFlowPlan {
        start: placement.paragraph_y,
        end,
        carved,
        text_rows: Some(rows),
        // [hwpx-cowork] 2026-11-28 줄 조각 K9d-p1(sk17 고침): 격자로 올린 첫 줄 위끝(G(앞 흐름 끝) + G(위 간격))을 그리기에 넘긴다 — 그리기는
        // 계획 시작 + 이 값에서 줄을 놓는다(없으면 문단 위 간격 그대로라 올림이 빠졌다: paraflow12 FIXED-0-0 첫 줄 1980 ↔ 2400).
        text_spacing_before: ((grid.grid > 0 && !grid.base_on_grid) || beneath_top.is_some())
            .then(|| text_top - placement.paragraph_y),
        text_line_top_extra: line_top_extra,
        text_line_body: line_body,
        text_line_grid: frame_grid,
        line_range: None,
        seats_objects: matches!(rows_use, RowsUse::Record { .. }) && object_rows::holds_objects(para),
        stopped_at,
    }))
}

#[cfg(test)]
mod float_host_table_tests {
    //! [hwpx-cowork] 2026-11-26: 표가 든 글 문단도 줄 짓기 계획(줄 고리)이 받는다.
    //! 기대: 한/글 2022 값 order ord-pic-table-text(그림 → 표 + 글: 표는 그림 아래로 밀림)·paint-b2/b3(겹침 허용 사각형 + 표).
    use super::own_table_occupied;
    use crate::model::control::Control;
    use crate::model::paragraph::Paragraph;
    use crate::model::shape::{CommonObjAttr, TextWrap, VertRelTo};
    use crate::model::table::Table;
    use crate::renderer::float_placement::ObjectPlacementFrame;
    use crate::renderer::page_layout::LayoutRect;

    fn topbottom_table(height: u32) -> Table {
        Table {
            common: CommonObjAttr {
                text_wrap: TextWrap::TopAndBottom,
                vert_rel_to: VertRelTo::Para,
                flow_with_text: true,
                width: 42000,
                height,
                ..Default::default()
            },
            ..Default::default()
        }
    }

    #[test]
    fn table_occupied_box_uses_measured_height_and_outer_margins() {
        let mut table = topbottom_table(8000);
        table.outer_margin_top = 100;
        table.outer_margin_bottom = 200;
        let dpi = 96.0;
        let column = LayoutRect { x: 113.4, y: 132.27, width: 566.9, height: 876.8 };
        let paper = LayoutRect { x: 0.0, y: 0.0, width: 793.7, height: 1122.5 };
        let frame = ObjectPlacementFrame {
            container: &column,
            column: &column,
            body: &column,
            paper: &paper,
            paragraph_y: column.y + 26.4,
            alignment: crate::model::style::Alignment::Left,
            dpi,
            // [hwpx-cowork] 2026-11-26 주석 통합: R5A 가 더한 호환 extendVertLimit 비트(세로 오프셋 계산) — 이 시험의 세로 오프셋은 0 이라 무관.
            extend_vert_limit: false,
        };
        let measured = crate::renderer::height_measurer::MeasuredTable {
            para_index: 0,
            control_index: 0,
            unwrapped_table_depth: 0,
            total_height: crate::renderer::hwpunit_to_px(8000, dpi),
            row_heights: vec![crate::renderer::hwpunit_to_px(8000, dpi)],
            row_frame_heights: None,
            baseline_row_heights: None,
            fragment_block_frames: Vec::new(),
            caption_height: 0.0,
            cell_spacing: 0.0,
            cumulative_heights: vec![0.0, crate::renderer::hwpunit_to_px(8000, dpi)],
            repeat_header: false,
            has_header_cells: false,
            cells: Vec::new(),
            page_break: crate::model::table::TablePageBreak::None,
            row_block_start: Vec::new(),
            row_block_end: Vec::new(),
            whole: None,
            spec: None,
            seating: Default::default(),
        };
        let occupied = own_table_occupied(&frame, &table, Some(&measured), None).unwrap();
        assert_eq!(occupied.vertical.end - occupied.vertical.start, 8300);
        assert_eq!(occupied.horizontal.end - occupied.horizontal.start, 42000);
        // 측정 결과가 없으면(또는 래퍼 안 표) 계획이 맡지 않는다.
        assert!(own_table_occupied(&frame, &table, None, None).is_none());
    }
}
