//! 텍스트와 TAC 표의 공통 물리 줄 배치. 원본 LineSeg/문자 offset은 변경하지 않는다.
//!
//! 페이지 배치 소유자가 원점과 선행 제외 영역을 전달하고, 확정 결과의 높이와 좌표를
//! 함께 소비한다. 이 모듈은 RenderNode를 만들거나 문서 캐시를 수정하지 않는다.

use std::ops::Range;

mod alignment;
use alignment::RowEnding;
pub(crate) mod floating_shapes;
mod picture_rows;
pub(crate) use picture_rows::supports_picture_rows;
mod separator_spaces;
mod source_addresses;
pub(crate) use source_addresses::text_logical_starts;
mod table_rows;
pub(crate) use table_rows::{
    standalone_table_fragment_owner, standalone_table_fragment_owner_with_storage,
    supports_page_square_table_rows, supports_table_text_rows,
    supports_table_text_rows_with_storage,
};

mod stored_host;
mod stored_square_rows;
pub(crate) use stored_host::{plan_stored_body_wide_host, plan_stored_empty_square_host};

use crate::model::{
    control::Control, paragraph::Paragraph, shape::CaptionDirection, style::Alignment, Padding,
};

use super::{
    float_placement::ObjectPlacementFrame,
    height_measurer::MeasuredTable,
    hwpunit_to_px,
    layout::{estimate_text_width_unrounded, resolved_to_text_style},
    layout_frame::{FrameExclusion, LayoutFrame},
    px_to_hwpunit,
    style_resolver::{detect_lang_category, ResolvedParaStyle, ResolvedStyleSet},
};

/// 문자 또는 표. 식별자는 paragraph.text의 scalar index / control index다.
#[derive(Debug, Clone, PartialEq)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub enum InlineFlowContent {
    Text {
        range: Range<usize>,
        style: u32,
        lang: usize,
        /// 줄 안 정렬점과 실제 글꼴 기준선을 구분한다.
        alignment_baseline: Option<f64>,
        /// [hwpx-cowork] 2026-11-25 R4B2: 이 글자가 줄의 가시 끝이면 정렬 폭에서 뺄 끝 자간(`glyph_terminal_tracking`).
        terminal_tracking: f64,
    },
    Table {
        control: usize,
        margin_left: f64,
        margin_top: f64,
        affect_line_spacing: bool,
    },
    /// Width-neutral object anchored to the physical text row.
    FloatingTable {
        control: usize,
        /// 쪽 기준 개체는 줄 회피와 동일한 프레임에서 확정한 본체 원점을 소비한다.
        resolved_position: Option<(f64, f64)>,
    },
    FloatingShape {
        control: usize,
    },
    /// 글자처럼 그림의 줄 상자와 실제 잉크 사이 바깥 여백.
    Picture {
        control: usize,
        margin_left: f64,
        margin_top: f64,
        affect_line_spacing: bool,
    },
}

#[derive(Debug, Clone, PartialEq)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub struct InlineFlowBox {
    pub content: InlineFlowContent,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub baseline: f64,
}
crate::storage::clone_fields!(InlineFlowBox, {content, x, y, width, height, baseline});

impl crate::storage::CloneWithStorage for InlineFlowContent {
    fn clone_with_storage<S: crate::storage::Storage>(
        &self,
        _storage: &S,
    ) -> Result<Self, S::Error> {
        Ok(self.clone())
    }
}
impl InlineFlowBox {
    fn alignment_baseline(&self) -> f64 {
        match self.content {
            InlineFlowContent::Text {
                alignment_baseline: Some(value),
                ..
            } => value,
            _ => self.baseline,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub(crate) struct InlineFlowRow {
    pub boxes: Range<usize>,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    /// [hwpx-cowork] The accepted lane is distinct from the ink advance.
    /// TextLine hit-testing and layout traces consume this physical frame.
    pub frame_x: f64,
    pub frame_width: f64,
    pub height: f64,
    pub baseline: f64,
    /// [hwpx-cowork] X2: 줄 간격·격자 셈의 값을 배경·캐럿에도 전달한다.
    pub content_top_offset: f64,
}
crate::storage::clone_fields!(InlineFlowRow, {boxes, x, y, width, frame_x, frame_width, height, baseline, content_top_offset});

/// 좌표와 높이는 같은 계산의 결과다. 확정 후 단 상대 좌표로 보관한다.
// [hwpx-cowork] 자연 쪽 나눔에서 앞 개체가 정한 단과 배제 영역을 그대로 보존한다.
// 같은 문단의 글자나 개체가 바뀌면 기존 조판기로 그 줄의 새 문자 범위를 계산한다.
#[derive(Debug, Clone, PartialEq)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub(crate) struct InlineFlowFrame {
    pub(crate) column: super::page_layout::LayoutRect,
    pub(crate) body: super::page_layout::LayoutRect,
    pub(crate) page_width: f64,
    pub(crate) page_height: f64,
    pub(crate) start: f64,
    pub(crate) reflow_stored_text: bool,
    /// [hwpx-cowork] 2026-11-26 R6B: 저장 줄 있는 표 문단의 자기 떠 있는 개체 host 계획.
    pub(crate) stored_float_host: bool,
    pub(crate) exclusions: Vec<FrameExclusion>,
    /// [hwpx-cowork] R4A: 계획을 짤 때의 쪽 배치 목록 — 자기 개체의 겹침 피하기를 등록 경로와 같은 목록으로 잰다.
    pub(crate) placed: super::page_placement_list::PagePlacementList,
    /// [hwpx-cowork] 2026-11-26 R6C: 구역 줄 격자(HU, 0 = 없음 — `typeset::paragraph::grid::section_line_grid`). 줄을 닫을 때 줄 간격·격자 셈
    /// (`grid::line_cell`)이 칸·줄 위 덧붙임을 정한다 — 다시 짜기(`replay_inline_owner`)도 같은 값.
    pub(crate) line_grid: i32,
    /// [hwpx-cowork] 2026-11-27 개체: 문단을 다음 단으로 되감을 때 회수하지 않고 앞 단에 남긴 자기 개체(본문 제한을 끈
    /// 개체 — 회수 대상은 비TAC 문단 기준 본문 제한 개체뿐). 새 단의 계획은 이 개체를 다시 놓지 않는다(`object_place::recover`).
    pub(crate) left_behind: Vec<usize>,
    /// [hwpx-cowork] 2026-11-27 개체 조각 2b-1: 표 문단 진입(`object_place`)이 빈 앵커 + 개체 하나 문단도 이 계획에 맡긴다(빈 앵커
    /// 특례는 계획 안에서 줄 조각 판정 `line_pieces::empty_anchor_line_stays` 로). 글 문단 길은 끈 채(줄 조각 2-b 와 함께 열 자리).
    pub(crate) empty_anchor_host: bool,
    /// [hwpx-cowork] 2026-11-30 K9e (B): 개체는 이미 놓였고 글줄만 짓는다(`plan_host_text_rows_with_storage`).
    pub(crate) host_text_only: bool,
    ///
    /// 아래 여백 몫, 아니면 0). 옛 길(`restricted_object_limit_extension` → #8660 판정)과 같은 값을 계획이 받는다.
    pub(crate) object_limit_extension_hu: i32,
}
crate::storage::clone_fields!(InlineFlowFrame, {column, body, page_width, page_height, start, reflow_stored_text, stored_float_host, exclusions, placed, line_grid, left_behind, empty_anchor_host, host_text_only, object_limit_extension_hu});

#[derive(Debug, Clone, PartialEq)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub struct InlineFlowPlan {
    pub(crate) source_frame: Option<std::sync::Arc<InlineFlowFrame>>,
    /// 정상 저장 증언으로 확정한 빈 부동 개체 호스트의 실제 줄 예약.
    pub(crate) stored_empty_host: bool,
    /// 절대 전폭 개체의 예약 뒤에서 시작하는 첫 저장 부분 문단.
    pub(crate) stored_float_host: bool,
    /// NO_LS 본문의 확정 frame 행. 원본 IR은 바꾸지 않고 fit와 paint에 함께 전달한다.
    pub(crate) text_rows: Option<Vec<crate::model::paragraph::LineSeg>>,
    /// Square table owns the object; this plan owns only its host text rows.
    pub(crate) square_host_control: Option<usize>,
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
    pub(crate) square_host_placement: Option<super::float_placement::ParagraphFloatPlacement>,
    /// Host-relative object geometry; survives after the host text has ended.
    pub(crate) square_host_exclusion: Option<FrameExclusion>,
    pub(crate) floating_shapes: Vec<floating_shapes::FloatingShapePlacement>,
    /// [hwpx-cowork] 2026-11-26 R4P2: 자기 떠 있는 개체 host 계획이 놓은 자기 개체 — 등록
    /// (`register_side_wrap_picture`)과 배치가 다시 재지 않고 이 자리를 쓴다(측정·배치 공통 결과).
    pub(crate) own_floats: Vec<OwnFloatPlacement>,
    /// [hwpx-cowork] 2026-12-01 K9e 줄 범위: 이 단에 든 계획 줄(`text_rows`) 범위 [시작, 끝) — 줄 고리가 줄마다 수용해 한 문단의
    /// 줄을 두 단에 나눈 계획(쪽 항목 `PartialParagraph`)이다. 없으면 모든 줄. 이어지는 단의 계획은 같은 `text_rows` 를 가지고 앞 단 줄은
    /// 그리지 않는다(그리기 `layout_inline_flow_plan` 이 이 범위만 그림).
    pub(crate) line_range: Option<(usize, usize)>,
    pub start: f64,
    pub end: f64,
    pub boxes: Vec<InlineFlowBox>,
    pub(crate) rows: Vec<InlineFlowRow>,
    /// 원래 가용 폭/높이에 실제로 간섭한 제외 영역이 있었는가.
    pub(crate) carved: bool,
    next_row_top: f64,
    fallback_font_size: f64,
}
crate::storage::clone_fields!(InlineFlowPlan, {source_frame, stored_empty_host, stored_float_host, text_rows, square_host_control, text_spacing_before, text_line_top_extra, text_line_body, text_line_grid, square_host_placement, square_host_exclusion, floating_shapes, own_floats, line_range, start, end, boxes, rows, carved, next_row_top, fallback_font_size});

/// [hwpx-cowork] 2026-11-26 R4P2: 줄 짓기 계획이 놓은 자기 떠 있는 개체 하나 — 겹침 피하기 뒤 차지 상자(쪽 절대 HU)와,
/// 문단 위에 놓았을 때의 자리에서 옮긴 양(HU — 앵커 줄 오프셋 + 겹침 피하기). 배치는 자리식 값에 이 양을 더한다(`PageListPushed`).
#[derive(Debug, Clone, PartialEq)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub(crate) struct OwnFloatPlacement {
    pub(crate) control: usize,
    pub(crate) occupied: FrameExclusion,
    pub(crate) dy_hu: i32,
    ///
    /// 가는 표 — 이 쪽 목록에 끼우지 않고(줄을 막지 않음) 다음 쪽 맨 위에 통째로 놓는다. `occupied` 는 밀린 자리(쓰지 않음).
    pub(crate) deferred: bool,
}
crate::storage::clone_fields!(OwnFloatPlacement, {control, occupied, dy_hu, deferred});

impl InlineFlowPlan {
    /// [hwpx-cowork] 2026-12-24 이 계획의 글자 범위와 개체 번호가 이 문단 안에 있는가. 쪽 나눔을 미룬 동안 본문 문단을 넣거나 빼면 지난 쪽의 계획이 다른
    /// 문단을 가리킬 수 있다(공개 문서 `issue8141`: 용지를 바꾼 직후 글자처럼 표를 붙여넣으면 개체 없는 문단에서 개체를 찾다 엔진이 멈췄다 — 끈 길도 같다).
    pub(crate) fn fits(&self, para: &crate::model::paragraph::Paragraph) -> bool {
        let chars = para.text.chars().count();
        self.boxes.iter().all(|item| match &item.content {
            InlineFlowContent::Text { range, .. } => range.start <= range.end && range.end <= chars,
            InlineFlowContent::Table { control, .. }
            | InlineFlowContent::FloatingTable { control, .. }
            | InlineFlowContent::FloatingShape { control }
            | InlineFlowContent::Picture { control, .. } => *control < para.controls.len(),
        })
    }

    /// [hwpx-cowork] 2026-11-28: 계획 길의 줄 수용 = 한 규칙(`typeset::fit_boundary::body_fits_below` —
    /// 본체 아래끝 < 한계, HU 정수 엄격 — 같으면 넘침). 1100HU 글줄은 남은 1099·1100·1101 → 다음·다음·현재 쪽,
    /// 고정 간격 그림 3000·표 4000 은 남은 3001·4001 부터 들어간다(개체 수용도 같은 꼴). 종전에는 '고정 간격 + 간격보다
    /// 높은 줄'만 이 경계였고 나머지는 px `bottom > available + 허용치(0.01·0.0)` 라, 본체가 한계와 같은 줄을 받았다
    /// (`paraflow fit-1100`·`paraflow17 protected-2-0` —). 줄 종류·줄 간격 종류·허용치로 나누지 않는다.
    pub(crate) fn exceeds_row_budget(&self, bottom: f64, available: f64, dpi: f64) -> bool {
        !super::typeset::fit_boundary::body_fits_below(bottom, available, dpi)
    }

    /// [hwpx-cowork] 2026-11-27 개체: 첫 줄의 물리 하단(단 상대 px) — 넘친 줄로 되감기에 넘기는 것이 첫 줄인지
    /// 가르는 값. `page_fit_end` 와 같은 원천(저장 줄 꼴 `text_rows` 만 가진 계획은 그 첫 줄, 아니면 확정 행의 첫 행).
    pub(crate) fn first_row_end(&self, spacing_before: f64, dpi: f64) -> Option<f64> {
        if let Some(row) = self.rows.first() {
            return Some(row.y + row.height);
        }
        let first = self.text_rows.as_deref()?.first()?;
        Some(
            self.start
                + spacing_before
                + super::hwpunit_to_px(first.vertical_pos.saturating_add(first.line_height), dpi),
        )
    }

    /// 확정한 행의 물리 하단. 다음 줄 전진과 문단 뒤 여백을 구분한다.
    pub(crate) fn occupied_end(&self) -> f64 {
        // 별도 text_rows 소유자는 기존 측정 끝을 유지한다. 공통 inline
        // 행은 실제 배제 영역을 반영한 행 상자의 하단을 그대로 소비한다.
        if self.rows.is_empty() {
            return self.end;
        }
        self.rows
            .iter()
            .map(|row| row.y + row.height)
            .fold(self.start, f64::max)
    }

    /// [hwpx-cowork] 2026-11-24 쪽 끝 수용 높이. 저장 줄 없는 평문 행(`text_rows`)만 가진 plan 은 마지막 줄의
    /// 줄 상자 하단까지만 이 쪽에 들어가면 된다 — 마지막 줄 뒤 줄간격과 문단 아래 간격은 다음 흐름의 전진량이라
    /// 이 문단을 다음 쪽으로 밀지 않는다(일반 문단의 `height_for_fit` 과 같은 규칙, `typeset/paragraph/format.rs`).
    /// 종전에는 `end`(문단 아래 간격 포함)로 견줘, 위아래 표 밑으로 깎인 한 줄 문단이 쪽 끝에서 한/글과 달리 넘어갔다
    /// — 한/글 2022(12.0.0.3146) 재저장 줄: 본문 높이 53005HU 쪽의 vpos 51335·높이 1000 줄(문단 아래 간격 1200)을
    /// 그 쪽에 둔다(사용자 문서 사본 `artifacts/lineinfo-copy-20261124/B-hangul-saved.hwpx` 구역 3 문단 133).
    /// 개체·상자·어울림 표가 함께 있는 plan 은 종전 그대로다.
    pub(crate) fn page_fit_end(&self, spacing_before: f64, dpi: f64) -> f64 {
        match self.text_rows.as_deref() {
            Some(rows)
                if !rows.is_empty()
                    && self.rows.is_empty()
                    && self.boxes.is_empty()
                    && self.square_host_control.is_none()
                    && self.floating_shapes.is_empty() =>
            {
                // [hwpx-cowork] 2026-11-29 K9d: 본체 = 줄 간격·격자 셈 `LineCell.body`(격자 틀이면 G(H) — `text_line_body`, 아니면 줄 높이).
                let bottom = rows
                    .iter()
                    .enumerate()
                    .map(|(i, row)| {
                        row.vertical_pos
                            .saturating_add(self.text_line_body.get(i).copied().unwrap_or(row.line_height))
                    })
                    .max()
                    .unwrap_or(0);
                // [hwpx-cowork] 2026-11-28 단 K9d-p2a: 본체 아래끝만 견준다(). 종전 `.min(self.occupied_end())` 는 글 계획이면
                // `end`(줄 전진 합 + 문단 아래 간격)라, 마지막 줄 간격이 음수면 본체보다 위의 값을 골라 넘치는 줄을 받았다
                // (`paraflow21 text-fit--1`: 줄 간격 −300, 본체 아래끝 65763 > 한계 65762 —).
                // [hwpx-cowork] 2026-11-29 K9d(n41 위): 글 위끝은 계획이 정한 위 간격(`text_spacing_before` — 격자 문단은 G(앞 흐름 끝) +
                // G(위 간격), 줄 간격·격자 셈 첫 줄 올림)으로 — 그리기·수용한 흐름 전진(`FlowMetrics.spacing_before`)과 같은 값. 문단 모양의 위 간격만
                // 더하면 격자로 내려간 첫 줄의 본체 아래끝을 덜 세어 쪽 끝 줄을 받았다(paraflow12 grid-room-1101 문단 101: 남은 1101 —
                // 첫 줄 위끝 64800 + 1100 = 65900 > 65762, 한/글 다음 쪽).
                self.start + self.text_spacing_before.unwrap_or(spacing_before) + super::hwpunit_to_px(bottom, dpi)
            }
            _ => self.occupied_end(),
        }
    }

    /// 배제 영역이 실제로 줄을 바꿨고, 주어진 영역 중 하나가 이 문단의 세로 범위와 겹치는가.
    /// 영역은 용지 좌표(HU), 이 plan 은 단 상대 좌표(px)다.
    pub(crate) fn carved_by_any<'a>(
        &self,
        exclusions: impl IntoIterator<Item = &'a FrameExclusion>,
        column_y: f64,
        dpi: f64,
    ) -> bool {
        self.carved
            && exclusions.into_iter().any(|exclusion| {
                let top = hwpunit_to_px(exclusion.vertical.start, dpi) - column_y;
                let bottom = hwpunit_to_px(exclusion.vertical.end, dpi) - column_y;
                top < self.end && self.start < bottom
            })
    }

    pub(crate) fn relative_to(&mut self, x: f64, y: f64) {
        floating_shapes::relative_to(&mut self.floating_shapes, y);
        self.start -= y;
        self.end -= y;
        self.next_row_top -= y;
        if let Some(p) = &mut self.square_host_placement {
            p.anchor_y -= y;
            p.table_top -= y;
            p.occupied_bottom -= y;
            p.table_left = p.table_left.map(|left| left - x);
        }
        for item in &mut self.boxes {
            if let InlineFlowContent::FloatingTable {
                resolved_position: Some((left, top)),
                ..
            } = &mut item.content
            {
                *left -= x;
                *top -= y;
            }
            item.x -= x;
            item.y -= y;
        }
        for row in &mut self.rows {
            row.x -= x;
            row.frame_x -= x;
            row.y -= y;
        }
    }
}

/// [hwpx-cowork] 2026-11-26 R5C: 줄을 닫을 때(`finish_row_with_storage`) 쓰는 문단 단위 값 — 줄 높이·기준선·간격을 틀 경로와
/// 같은 함수(`item_metrics`)로 잰다.
struct RowContext<'a> {
    para: &'a Paragraph,
    styles: &'a ResolvedStyleSet,
    bottom_picture_text: Option<super::composer::PictureTextMetrics>,
    /// 글꼴 메트릭 문단의 문단 끝 표지 항목(높이, 기준선 HU) — 글자 항목 없는 줄의 높이·간격 기준.
    fallback_text: Option<(i32, i32)>,
    /// 개체 호환 adjustBaselineOfObjectToBottom — 글자처럼 표·그림의 기준점 = 차지 높이.
    bottom_objects: bool,
    /// [hwpx-cowork] 2026-11-26 R6C: 줄 격자 입력(구역 줄 격자) — 줄마다 칸·줄 위 덧붙임(`grid::line_cell`).
    grid: super::typeset::paragraph::grid::LineGridRule,
    /// [hwpx-cowork] 2026-12-18 줄 항목 부호(`composer::control_is_line_marker_item`)의 글자 상자와 붙는 줄 — 상자를 두지 않는
    /// 폭 0 부호도 그 줄의 높이·간격 기준이다(줄 집계). 줄 구성과 같은 판정(`line_items_box`).
    marks: &'a [LineItemMark],
    /// [hwpx-cowork] 2026-12-18 글자처럼 표·그림이 든 run 의 글자 상자(개체 번호별) — 개체 항목도 그 자리 글자 모양 높이를 줄에 낸다
    /// (줄 구성 `line_build/reflow.rs` 의 `item_font_size_px` 와 같은 셈). 한/글 2022 `probe_objects_lineitems` li-pic15·li-tbl15:
    /// [그림·표 run 15pt][문단 끝 1pt] → 간격 1200(그리기 계획 종전 80).
    object_runs: &'a [Option<(f64, f64)>],
}

/// [hwpx-cowork] 2026-12-18 줄 항목 부호가 붙는 원자 — 글이 있는 문단은 그 부호 자리의 글자(줄 구성 글줄 길: 그 자리를 품은 줄),
/// 글 없는 문단은 바로 앞 개체(줄 구성 개체 줄 길: 줄은 개체에서 시작하고 부호는 앞 줄에 남는다), 앞 원자가 없으면 첫 줄.
#[derive(Clone, Copy)]
enum LineItemAnchor {
    First,
    Char(usize),
    Control(usize),
}

#[derive(Clone, Copy)]
struct LineItemMark {
    anchor: LineItemAnchor,
    /// 글자 상자 높이(px)
    height: f64,
    /// 정렬 기준선(px) — 글자 상자와 같은 셈(세로 정렬 문단은 높이 × 정렬 비율)
    baseline: f64,
}

/// [hwpx-cowork] 2026-12-18 원시 자리 `utf16_pos` 항목의 글자 상자(높이·정렬 기준선 px) — 글자 원자와 같은 셈(글자 모양의 선언
/// 크기 → `line_metrics::aggregate`, 글꼴 메트릭 문단이면 `text_item_metrics`).
fn line_item_box(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    style: &ResolvedParaStyle,
    utf16_pos: u32,
    dpi: f64,
) -> Option<(f64, f64)> {
    let cs = super::composer::find_active_char_shape(&para.char_shapes, utf16_pos);
    let font = styles.char_styles.get(cs as usize)?.font_size;
    if !(font > 0.0) {
        return None;
    }
    let mut metrics = super::composer::line_metrics::aggregate( // [hwpx-cowork] 2026-11-28 줄 조각 K8: 줄 메트릭 들머리로 — 결과 그대로
        font,
        12.0,
        style.line_spacing_type,
        style.line_spacing,
        dpi,
    );
    if let Some((height, baseline)) = super::composer::text_item_metrics(para, styles, cs, None, dpi) {
        metrics.line_height = height;
        metrics.baseline_distance = baseline;
    }
    let height = hwpunit_to_px(metrics.line_height, dpi);
    let baseline = if style.vertical_alignment != 0 {
        height * super::composer::inline_picture_ascent_ratio(style.vertical_alignment)
    } else {
        hwpunit_to_px(metrics.baseline_distance, dpi)
    };
    Some((height, baseline))
}

/// 바로 앞 원자(줄에 들어가는 상자·개행)의 이름 — 떠 있는 개체의 회피 상자(`Atom::Float`)는 줄 원자가 아니라 건너뛴다.
fn last_atom_anchor(atoms: &[Atom]) -> LineItemAnchor {
    atoms
        .iter()
        .rev()
        .find_map(|atom| match atom {
            Atom::Box(item) | Atom::Break(item) => Some(match &item.content {
                InlineFlowContent::Text { range, .. } => LineItemAnchor::Char(range.start),
                InlineFlowContent::Table { control, .. }
                | InlineFlowContent::Picture { control, .. }
                | InlineFlowContent::FloatingTable { control, .. }
                | InlineFlowContent::FloatingShape { control } => LineItemAnchor::Control(*control),
            }),
            Atom::Float(_) => None,
        })
        .unwrap_or(LineItemAnchor::First)
}

enum Atom {
    Box(InlineFlowBox),
    Float(FrameExclusion),
    Break(InlineFlowBox),
}

#[derive(Clone, Copy, Default)]
struct RowMetrics {
    width: f64,
    baseline: f64,
    descent: f64,
}

impl RowMetrics {
    fn combined(self, other: Self) -> Self {
        Self {
            width: self.width + other.width,
            baseline: self.baseline.max(other.baseline),
            descent: self.descent.max(other.descent),
        }
    }

    fn with(self, item: &InlineFlowBox) -> Self {
        let baseline = item.alignment_baseline();
        Self {
            width: self.width + item.width,
            baseline: self.baseline.max(baseline),
            descent: self.descent.max(item.height - baseline),
        }
    }
}

/// 현재 연결된 계약은 본문의 텍스트 / TAC 표 / 그림 / 구조 marker다.
/// 다른 소유자의 수식·각주·필드를 누락시키지 않고 연결 전까지 기존 경로로 반환한다.
pub(crate) fn supports(para: &Paragraph, width_hu: i32) -> bool {
    if supports_picture_rows(para) {
        return true;
    }
    para.controls.iter().any(|c| {
        matches!(c, Control::Table(t)
        if super::height_measurer::is_tac_table_inline_in_para(t, width_hu, para))
    }) && para.controls.iter().all(|c| match c {
        Control::Table(t) => t.common.treat_as_char,
        Control::Picture(p) => !p.common.treat_as_char,
        Control::Header(_)
        | Control::Footer(_)
        | Control::SectionDef(_)
        | Control::ColumnDef(_)
        | Control::PageNumberPos(_)
        | Control::PageNumCtrl(_) => true,
        _ => false,
    })
}


/// 호출자가 측정한 표 높이와 기존 text measurer의 advance를 사용한다.
pub(crate) fn plan(
    para: &Paragraph,
    para_index: usize,
    styles: &ResolvedStyleSet,
    tables: &[MeasuredTable],
    frame: &ObjectPlacementFrame<'_>,
    preceding: &[FrameExclusion],
) -> Option<InlineFlowPlan> {
    match plan_in_list_with_storage(
        para,
        para_index,
        styles,
        tables,
        frame,
        preceding,
        0,
        false,
        &crate::storage::Unbounded,
    ) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(crate) fn plan_with_storage<S: crate::storage::Storage>(
    para: &Paragraph,
    para_index: usize,
    styles: &ResolvedStyleSet,
    tables: &[MeasuredTable],
    frame: &ObjectPlacementFrame<'_>,
    preceding: &[FrameExclusion],
    line_grid: i32,
    storage: &S,
) -> Result<Option<InlineFlowPlan>, S::Error> {
    plan_in_list_with_storage(para, para_index, styles, tables, frame, preceding, line_grid, true, storage)
}

fn plan_in_list_with_storage<S: crate::storage::Storage>(
    para: &Paragraph,
    para_index: usize,
    styles: &ResolvedStyleSet,
    tables: &[MeasuredTable],
    frame: &ObjectPlacementFrame<'_>,
    preceding: &[FrameExclusion],
    line_grid: i32,
    body: bool,
    storage: &S,
) -> Result<Option<InlineFlowPlan>, S::Error> {
    let Some(style) = styles.para_styles.get(para.para_shape_id as usize) else {
        return Ok(None);
    };
    let picture_rows = supports_picture_rows(para);
    let word_inline_table_spacing = body
        && styles.word_compat_target
        && line_grid <= 0
        && style.vertical_alignment == 0
        && style.line_spacing_type == crate::model::style::LineSpacingType::Percent
        && para.controls.iter().filter(|control| matches!(control, Control::Table(_))).count() == 1;
    let grid = super::typeset::paragraph::grid::LineGridRule::for_paragraph(line_grid, styles.flow_options, Some(style));
    let bottom_picture_text = super::composer::bottom_picture_text_metrics(para, styles, frame.dpi);
    // [hwpx-cowork] 2026-11-26 R5C: 줄 높이·간격을 틀 경로와 같은 항목 함수(`item_metrics`)로 — 글자 상자·빈 줄·간격 기준.
    let end_mark_style = super::composer::find_active_char_shape(
        &para.char_shapes,
        para.char_count.saturating_sub(1),
    );
    let row_ctx = RowContext {
        para,
        styles,
        bottom_picture_text,
        fallback_text: super::composer::text_item_metrics(para, styles, end_mark_style, None, frame.dpi),
        bottom_objects: bottom_picture_text.is_none()
            && super::composer::bottom_object_baseline(para, styles),
        grid,
        marks: &[],
        object_runs: &[],
    };
    // [hwpx-cowork] 2026-12-18 줄 항목의 글자 상자(`RowContext::marks`·`object_runs`) — 개체·부호의 원시 자리.
    let control_utf16 = para.control_utf16_positions_with_storage(storage)?;
    // 개체 run 은 줄 구성(`line_build/reflow.rs` 개체 줄 길·글줄 길)과 같은 범위. [hwpx-cowork] 2026-12-19 글이 있는 문단도 —
    // 글 줄에서는 간격 기준에만 든다(아래 `finish_row_with_storage`, `composer::tac_object_run_font_sizes_with_storage` 의 실측).
    let object_runs = storage.collect(para.controls.iter().enumerate().map(|(ci, control)| {
        let tac_object = match control {
            Control::Table(table) => table.common.treat_as_char,
            Control::Picture(picture) => picture.common.treat_as_char,
            _ => false,
        };
        tac_object
            .then(|| control_utf16.get(ci).copied())
            .flatten()
            .and_then(|pos| line_item_box(para, styles, style, pos, frame.dpi))
    }))?;
    let mut marks: Vec<LineItemMark> = Vec::new();
    // [hwpx-cowork] 2026-11-26 R6C: 격자 문단의 첫 줄 위끝 = G(앞 흐름 끝) + G(문단 위 간격)( — 글줄 조판 `grid::at_height` 와
    // 같은 셈). 둘째 갈래(baseLineSpacingOnLineGrid — MS_WORD)는 앞 흐름 끝·위 간격 그대로(한/글 기준값 r6cvposg). 단 위끝 기준 HU.
    let top = if grid.grid > 0 && !grid.base_on_grid {
        let to_hu = |v: f64| super::px_to_hwpunit(v, frame.dpi);
        let origin = to_hu(frame.paragraph_y - frame.column.y);
        let before = super::typeset::paragraph::grid::ceil_to_grid(to_hu(style.spacing_before), grid.grid);
        frame.column.y
            + hwpunit_to_px(super::typeset::paragraph::grid::ceil_to_grid(origin, grid.grid).saturating_add(before), frame.dpi)
    } else {
        frame.paragraph_y + style.spacing_before
    };
    // 가시 글자가 없는 문단의 개체 순번은 문자 위치가 아니다. 각 개체의
    // 순서를 유지해 토큰으로 넣고, 공통 줄 구성 결과가 같은 줄 수용 여부와 줄 소유를 결정한다.
    let positions = if para.text.is_empty() {
        storage.filled(para.controls.len(), 0)?
    } else {
        para.try_control_text_positions(storage)?
    };
    let chars: Vec<_> = storage.collect(para.text.chars())?;
    let mut controls: Vec<_> = storage.collect(positions.iter().copied().enumerate())?;
    storage.stable_sort_by(&mut controls, |a, b| (a.1, a.0).cmp(&(b.1, b.0)))?;
    let mut controls = controls.into_iter().peekable();
    let mut atoms = Vec::new();
    for position in 0..=chars.len() {
        while controls.peek().is_some_and(|&(_, p)| p <= position) {
            let Some((ci, _)) = controls.next() else {
                return Ok(None);
            };
            match &para.controls[ci] {
                Control::Table(table) if !table.common.treat_as_char => {
                    storage.push(
                        &mut atoms,
                        Atom::Box(InlineFlowBox {
                            content: InlineFlowContent::FloatingTable {
                                control: ci,
                                resolved_position: None,
                            },
                            x: 0.0,
                            y: 0.0,
                            width: 0.0,
                            height: 0.0,
                            baseline: 0.0,
                        }),
                    )?;
                }
                Control::Shape(_) => atoms.push(Atom::Box(floating_shapes::anchor(ci))),
                Control::Table(table) => {
                    let measured = tables
                        .iter()
                        .find(|m| m.para_index == para_index && m.control_index == ci);
                    let Some(measured) = measured else {
                        return Ok(None);
                    };
                    let left = hwpunit_to_px(i32::from(table.outer_margin_left), frame.dpi);
                    let right = hwpunit_to_px(i32::from(table.outer_margin_right), frame.dpi);
                    let top = hwpunit_to_px(i32::from(table.outer_margin_top), frame.dpi);
                    let bottom = hwpunit_to_px(i32::from(table.outer_margin_bottom), frame.dpi);
                    // [hwpx-cowork] 2026-11-25 왼/오른 캡션의 폭 + 간격도 이 표가 줄에서 차지하는 폭이다(한/글 2022 실측
                    // probe_objects_capside — `table_rows::tac_table_caption_in_row`). 위/아래 캡션의 간격 + 캡션 줄은
                    // 측정 높이(`MeasuredTable::total_height`)에 이미 들어 있고, 옆 캡션은 줄 높이를 늘리지 않는다.
                    // 그리기(`layout_inline_flow_plan` → `layout_table`)는 이 상자 왼쪽 위를 받아 왼 캡션만큼 표를
                    // 오른쪽에, 위 캡션만큼 아래에 놓고 캡션을 그 옆·위·아래에 그린다.
                    let side_caption = hwpunit_to_px(
                        super::composer::tac_caption_extra_width_hu(table.caption.as_ref()),
                        frame.dpi,
                    );
                    let height = measured.total_height + top + bottom;
                    let metrics = super::composer::line_metrics::aggregate( // [hwpx-cowork] 2026-11-28 줄 조각 K8: 줄 메트릭 들머리로 — 결과 그대로
                        height,
                        height,
                        style.line_spacing_type,
                        style.line_spacing,
                        frame.dpi,
                    );
                    // [hwpx-cowork] 2026-11-25 R4B2: 문단 세로 정렬(위·가운데·아래)이면 글자처럼 표의 기준점도 그림·글자와 같이
                    // 차지 높이 × 정렬 비율 — 한/글은 개체 종류와 상관없이 같은 기준점 셈을 쓴다(
                    // treatAsChar 그림·표 같은 길). 아래 정렬 문단의 표(10000×1500, 20pt 줄 2000)가 한/글은 줄 위 + 500(줄 아래끝에 붙음),
                    // 엔진은 85% 기준선 맞춤이라 +423 이었다(probe_objects_tacobj tacobj-table ㄹ).
                    let valign_baseline = (style.vertical_alignment != 0).then(|| {
                        height * super::composer::inline_picture_ascent_ratio(style.vertical_alignment)
                    });
                    storage.push(
                        &mut atoms,
                        Atom::Box(InlineFlowBox {
                            content: InlineFlowContent::Table {
                                control: ci,
                                margin_left: left,
                                margin_top: top,
                                // [hwpx-cowork] X1: 항목 높이 셈은 affect 속성이 켜진 표의
                                // 실제 차지 상자(occupied_box)를 비율 간격 후보로 전달한다.
                                // [hwpx-cowork] 2026-12-22 ups093: 칸 수·문단 종류와 무관하다 — 한/글 2022 줄 기록에서
                                // affect 표 하나를 품은 비율 간격 줄 48/48건(여러 칸 39)의 간격 = 줄 높이 × (비율 − 100%).
                                affect_line_spacing: table.common.affect_line_spacing
                                    && (word_inline_table_spacing || table.caption.is_none()),
                            },
                            x: 0.0,
                            y: 0.0,
                            width: hwpunit_to_px(table.common.width as i32, frame.dpi)
                                + left
                                + right
                                + side_caption,
                            height,
                            baseline: valign_baseline.unwrap_or_else(|| {
                                hwpunit_to_px(metrics.baseline_distance, frame.dpi)
                            }),
                        }),
                    )?;
                }
                Control::Picture(picture) => {
                    if picture.common.treat_as_char {
                        storage.push(
                            &mut atoms,
                            Atom::Box(picture_rows::picture_box(picture, ci, style, frame.dpi)),
                        )?;
                    } else if let Some(exclusion) =
                        frame.picture_exclusion(picture, para, ci, styles)
                    {
                        storage.push(&mut atoms, Atom::Float(exclusion))?;
                    }
                }
                // [hwpx-cowork] 2026-12-18 줄 항목 부호는 상자를 두지 않지만 붙는 줄의 높이·간격 기준이다(`RowContext::marks`).
                // 실험 08 문단 1([쪽 번호 위치 15pt][그림 1pt], 138%): 한/글 2022 간격 572, 종전 그리기 계획 40(1pt 기준) — 뒤 문단 모두 −533.
                control if super::composer::control_is_line_marker_item(control) => {
                    if let Some((height, baseline)) = control_utf16
                        .get(ci)
                        .and_then(|&pos| line_item_box(para, styles, style, pos, frame.dpi))
                    {
                        let anchor = if !chars.is_empty() && position < chars.len() {
                            LineItemAnchor::Char(position)
                        } else {
                            last_atom_anchor(&atoms)
                        };
                        storage.push(&mut marks, LineItemMark { anchor, height, baseline })?;
                    }
                }
                _ => {}
            }
        }
        let Some(&ch) = chars.get(position) else {
            break;
        };
        // CharShapeRef and char_offsets share the original UTF-16 stream,
        // including the control slots removed from the visible text.
        let stream_position = para
            .char_offsets
            .get(position)
            .copied()
            .unwrap_or(position as u32);
        let cs = super::composer::find_active_char_shape(&para.char_shapes, stream_position);
        let lang = detect_lang_category(ch);
        let text_style = super::layout::try_resolved_to_text_style(styles, cs, lang, storage)?;
        // 같은 글리프 전진량을 줄 수용과 실제 box 원점에 보존한다.
        // 문자마다 정수 px로 반올림하면 긴 prefix의 줄 경계가 달라진다.
        let text = storage.chars(std::iter::once(ch))?;
        let width = estimate_text_width_unrounded(&text, &text_style);
        // 표시 relSz는 글리프 크기다. 새 그림 글줄도 일반 문단과 같이
        // 선언 글자 크기를 줄 상자·간격에 사용하고 표시 크기는 style에 보존한다.
        let line_font_size = if picture_rows {
            styles
                .char_styles
                .get(cs as usize)
                .map_or(text_style.font_size, |s| s.font_size)
        } else {
            text_style.font_size
        };
        let mut metrics = super::composer::line_metrics::aggregate( // [hwpx-cowork] 2026-11-28 줄 조각 K8: 줄 메트릭 들머리로 — 결과 그대로
            line_font_size,
            12.0,
            style.line_spacing_type,
            style.line_spacing,
            frame.dpi,
        );
        // [hwpx-cowork] 2026-11-26 R5C: 글꼴 메트릭 문단(WORD 호환·fontLineHeight)의 글자 상자는 틀 경로 `for_row` 와 같은
        // 항목 값 — `item_metrics`(글꼴 위·아래 1024분율 + CJK 15%, 항목마다 HU 반올림). 종전 인라인 흐름은 글자 크기만 썼다.
        let glyph = (!ch.is_control()).then_some(ch);
        if let Some((height, baseline)) =
            super::composer::text_item_metrics(para, styles, cs, glyph, frame.dpi)
        {
            metrics.line_height = height;
            metrics.baseline_distance = baseline;
        }
        let height = hwpunit_to_px(metrics.line_height, frame.dpi);
        // [hwpx-cowork] 2026-11-25 R4B2: 세로 정렬 문단은 표 줄의 글자도 그림 줄과 같은 정렬 기준점(위 표 상자 주석).
        let alignment_baseline = (style.vertical_alignment != 0).then(|| {
            height * super::composer::inline_picture_ascent_ratio(style.vertical_alignment)
        });
        let terminal_tracking =
            super::layout::terminal_tracking::glyph_terminal_tracking(&text, &text_style);
        let mut item = InlineFlowBox {
            content: InlineFlowContent::Text {
                range: position..position + 1,
                style: cs,
                lang,
                alignment_baseline,
                terminal_tracking,
            },
            x: 0.0,
            y: 0.0,
            width,
            height,
            baseline: hwpunit_to_px(metrics.baseline_distance, frame.dpi),
        };
        if ch == '\n' || ch == '\r' {
            item.content = InlineFlowContent::Text {
                range: position..position,
                style: cs,
                lang,
                alignment_baseline,
                terminal_tracking: 0.0,
            };
            item.width = 0.0;
            storage.push(&mut atoms, Atom::Break(item))?;
        } else {
            storage.push(&mut atoms, Atom::Box(item))?;
        }
    }
    if controls.peek().is_some() {
        // 범위 밖 anchor를 누락시킨 부분 결과를 확정하지 않는다.
        return Ok(None);
    }
    if picture_rows {
        let word_end = row_ctx.fallback_text
            .map(|(height, baseline)| (end_mark_style, height, baseline));
        if let Some(anchor) = picture_rows::empty_host_text_box(para, styles, style, frame.dpi, word_end) {
            atoms.push(Atom::Box(anchor));
        }
    }
    // 글자처럼 그림으로 끝나는 문단은 문단 끝 표시의 글자 모양이 마지막 줄 높이와
    // 끝 캐럿을 정한다. 저장 줄 경로와 같도록 폭 0인 끝 상자를 둔다. 표로 끝나는 문단은
    // 한컴 인쇄처럼 표 줄 높이만 쓴다(issue_6776).
    // [hwpx-cowork] 2026-11-25 글자처럼 표 문단이 강제 줄바꿈으로 끝나면 그 뒤에 문단 끝 글자 모양의 빈 줄이 하나 더 있다 —
    // 한/글 2022 재저장 줄(probe_objects_capside ㄹ 꼴: 표 + 캡션 + '주1: …' + 줄바꿈 → 줄 3개, 셋째 줄 textpos 56·높이 1100,
    // 실제 문서 사본은 900 = 문단 끝 9pt). 저장 줄 경로는 같은 빈 줄을 남은 끝 줄 나눔으로 전진한다(`layout_inline_table_paragraph`).
    // 이 계획은 개행 상자로 줄을 닫기만 해 빈 줄이 빠져 뒤 문단이 한 줄 위로 올라왔다.
    let ends_with_line_break = !picture_rows && matches!(atoms.last(), Some(Atom::Break(_)));
    if ends_with_line_break
        || matches!(
            atoms.last(),
            Some(Atom::Box(InlineFlowBox {
                content: InlineFlowContent::Picture { .. },
                ..
            }))
        )
    {
        let end = chars.len();
        let cs = super::composer::find_active_char_shape(
            &para.char_shapes,
            para.char_count.saturating_sub(1),
        );
        let font_size = styles
            .char_styles
            .get(cs as usize)
            .map_or(12.0, |s| s.font_size);
        let mut metrics = super::composer::line_metrics::aggregate( // [hwpx-cowork] 2026-11-28 줄 조각 K8: 줄 메트릭 들머리로 — 결과 그대로
            font_size,
            12.0,
            style.line_spacing_type,
            style.line_spacing,
            frame.dpi,
        );
        // [hwpx-cowork] 2026-11-26 R5C: 문단 끝 표지 상자도 글자 항목과 같은 함수(`item_metrics`).
        if let Some((height, baseline)) = row_ctx.fallback_text {
            metrics.line_height = height;
            metrics.baseline_distance = baseline;
        }
        let height = hwpunit_to_px(metrics.line_height, frame.dpi);
        let alignment_baseline = (style.vertical_alignment != 0).then(|| {
            height * super::composer::inline_picture_ascent_ratio(style.vertical_alignment)
        });
        storage.push(
            &mut atoms,
            Atom::Box(InlineFlowBox {
                content: InlineFlowContent::Text {
                    range: end..end,
                    style: cs,
                    lang: 0,
                    alignment_baseline,
                    terminal_tracking: 0.0,
                },
                x: 0.0,
                y: 0.0,
                width: 0.0,
                height,
                baseline: hwpunit_to_px(metrics.baseline_distance, frame.dpi),
            }),
        )?;
    }
    // Reuse the composer's language/style word boundaries. A word that fits
    // a whole line moves together; an overlong word retains character fallback.
    let word_ranges = super::composer::text_word_ranges_with_storage(para, styles, storage)?;
    let mut words = word_ranges.iter().peekable();
    let mut word_metrics = std::collections::BTreeMap::new();
    let mut attached_word_metrics = std::collections::BTreeMap::new();
    let spaces = separator_spaces::classify_with_storage(&atoms, &chars, storage)?;
    let mut index = 0;
    while index < atoms.len() {
        let Atom::Box(first) = &atoms[index] else {
            index += 1;
            continue;
        };
        let InlineFlowContent::Text {
            range: first_range, ..
        } = &first.content
        else {
            index += 1;
            continue;
        };
        while words
            .peek()
            .is_some_and(|word| word.end <= first_range.start)
        {
            words.next();
        }
        let Some(word) = words
            .peek()
            .filter(|word| word.contains(&first_range.start))
        else {
            index += 1;
            continue;
        };
        let start = first_range.start;
        let mut metrics = RowMetrics::default();
        while let Some(Atom::Box(item)) = atoms.get(index) {
            let InlineFlowContent::Text { range, .. } = &item.content else {
                break;
            };
            if !word.contains(&range.start) {
                break;
            }
            metrics = metrics.with(item);
            index += 1;
        }
        storage.insert_tree_map(&mut word_metrics, start, metrics)?;
        if let Some(Atom::Box(next)) = atoms.get(index) {
            if matches!(next.content, InlineFlowContent::Table { .. }) {
                // 구분 공백 없이 붙은 TAC는 앞 어절의 수용 후보에 속한다.
                // 후보가 한 줄보다 크면 새 줄에서 개체 앞 경계를 분리한다.
                storage.insert_tree_map(&mut attached_word_metrics, start, metrics.with(next))?;
            }
        }
    }
    let mut exclusions = storage.collect(preceding.iter().cloned())?;
    let horizontal = frame.container.x..frame.container.x + frame.container.width;
    let mut result = InlineFlowPlan {
        source_frame: None,
        stored_empty_host: false,
        stored_float_host: false,
        text_rows: None,
        square_host_control: None,
        text_spacing_before: None,
        text_line_top_extra: Vec::new(),
        text_line_body: Vec::new(),
        text_line_grid: None,
        square_host_placement: None,
        square_host_exclusion: None,
        floating_shapes: Vec::new(),
        own_floats: Vec::new(),
        line_range: None,
        start: frame.paragraph_y,
        end: top,
        boxes: Vec::new(),
        rows: Vec::new(),
        carved: false,
        next_row_top: top,
        fallback_font_size: para
            .char_shapes
            .first()
            .and_then(|r| styles.char_styles.get(r.char_shape_id as usize))
            .map_or(12.0, |s| s.font_size),
    };
    // [hwpx-cowork] 2026-12-18 문단 끝 표지도 마지막 줄의 줄 항목이다(줄 집계 — 줄에 놓인 항목마다 그 글자 모양 높이). 줄 구성의
    // 개체 줄 길(`line_build/reflow.rs` `line_items_font_px` — 마지막 줄은 `char_count − 1` 자리를 더한다)과 같은 범위(글 없는 문단에
    // 글자처럼 표·그림이 있을 때 — 위 `object_runs`)·같은 상자(`line_item_box`)로, 마지막 원자(개체)가 든 줄에 붙인다. 한/글 2022: 기관
    // 서식 실험 19 결과 문서 구역 0 문단 220([글자처럼 표 run 10pt][문단 끝 빈 run 14pt], 160%) 줄 간격 840 = 14pt 기준 — 줄 구성도
    // 840 인데 그리기 계획은 표 run 10pt 만 세어 600 이라, 뒤 문단 다섯이 240 HU 위에 그려졌다(다음 표 문단에서 쪽 흐름 자리로 되돌아옴 —
    // 잰 값과 그린 값이 갈림). 시험지 `probe_objects_lineend`(표·그림 run × 문단 끝 run 글자 크기).
    // [hwpx-cowork] 2026-12-19 글이 있는 문단도 마지막 원자가 개체면(글 뒤 개체가 제 줄로 넘어간 꼴 포함) 문단 끝 표지는 그 개체 줄의 항목 —
    // 한/글 2022 실측 e2objrun([글 10pt][넓은 표 run 15pt][문단 끝 17pt]): 표 줄 간격 1360. 마지막 원자가 글이면 글 원자가 이미 센다.
    let end_on_object = matches!(last_atom_anchor(&atoms), LineItemAnchor::Control(_));
    if (para.text.is_empty() || end_on_object) && object_runs.iter().any(Option::is_some) {
        if let Some((height, baseline)) = para
            .char_count
            .checked_sub(1)
            .and_then(|pos| line_item_box(para, styles, style, pos, frame.dpi))
        {
            storage.push(&mut marks, LineItemMark { anchor: last_atom_anchor(&atoms), height, baseline })?;
        }
    }
    let row_ctx = RowContext { marks: &marks, object_runs: &object_runs, ..row_ctx };
    let mut row = Vec::new();
    let mut row_metrics = RowMetrics::default();
    for atom in atoms {
        match atom {
            Atom::Float(exclusion) => {
                // 후행 anchor가 선행 텍스트/표를 소급 이동시키지 않는다.
                let Some(()) = finish_row_with_storage(
                    &mut result,
                    &mut row,
                    &horizontal,
                    &exclusions,
                    style,
                    &row_ctx,
                    frame.dpi,
                    RowEnding::Forced(&chars),
                    storage,
                )?
                else {
                    return Ok(None);
                };
                storage.push(&mut exclusions, exclusion)?;
                row_metrics = RowMetrics::default();
            }
            Atom::Break(empty_line) => {
                // 작성 개행의 글자 크기도 현재 줄의 기준선·높이를 소유한다.
                // 폭 0 상자로 빈 줄과 연속 개행의 공간도 같은 결과에 보존한다.
                storage.push(&mut row, empty_line)?;
                let Some(()) = finish_row_with_storage(
                    &mut result,
                    &mut row,
                    &horizontal,
                    &exclusions,
                    style,
                    &row_ctx,
                    frame.dpi,
                    RowEnding::Forced(&chars),
                    storage,
                )?
                else {
                    return Ok(None);
                };
                row_metrics = RowMetrics::default();
            }
            Atom::Box(mut item) => {
                if ![item.width, item.height, item.baseline]
                    .iter()
                    .all(|v| v.is_finite())
                    || item.width < 0.0
                    || (item.height <= 0.0
                        && !matches!(
                            item.content,
                            InlineFlowContent::FloatingTable { .. }
                                | InlineFlowContent::FloatingShape { .. }
                        ))
                {
                    return Ok(None);
                }
                let row_horizontal =
                    paragraph_row_horizontal(&horizontal, style, result.boxes.is_empty());
                let row_width = row_horizontal.end - row_horizontal.start;
                // 개체 앞 작성 공백 그룹의 첫 공백만 우단 밖으로 전진한다.
                // 그룹의 후속 공백이 처음 넘쳤다는 이유로 hanging하지 않는다.
                let object_separator = matches!(&item.content, InlineFlowContent::Text { range, .. }
                    if spaces.object.contains(&range.start));
                let first_overhang_space = matches!(&item.content, InlineFlowContent::Text { range, .. }
                    if spaces.first_object.contains(&range.start))
                    && separator_spaces::has_flow_content(&row, &chars)
                    && row_metrics.width <= row_width + 0.01
                    && row_metrics.width + item.width > row_width + 0.01;
                // 줄보다 넓은 첫 개체와 같은 위치의 공백은 개체와 함께
                // 소유한다. 다음 공백의 cut은 기존 재조판과 같은 계약으로 정한다.
                let oversized_cut = match (&item.content, row.first()) {
                    (InlineFlowContent::Text { range, .. }, Some(first))
                        if spaces.wrap.contains(&range.start) && first.width > row_width =>
                    {
                        let control = match &first.content {
                            InlineFlowContent::Table { control, .. }
                            | InlineFlowContent::Picture { control, .. } => Some(*control),
                            _ => None,
                        };
                        control.and_then(|control| {
                            positions.get(control).map(|&start| {
                                let object_end = (range.start == start)
                                    .then(|| (px_to_hwpunit(first.width, frame.dpi), 0));
                                super::composer::overflowing_space_cut(
                                    start,
                                    range.start,
                                    px_to_hwpunit(row_metrics.width + item.width, frame.dpi),
                                    0,
                                    px_to_hwpunit(row_width, frame.dpi),
                                    object_end,
                                )
                            })
                        })
                    }
                    _ => None,
                };
                let keep_oversized_space = matches!(oversized_cut, Some(None));
                let absorb_oversized_space = matches!(oversized_cut,
                    Some(Some(cut)) if matches!(&item.content,
                        InlineFlowContent::Text { range, .. } if cut == range.end));
                // A separator consumed by a soft wrap remains in the source
                // row. It must not create a whitespace-only row before the
                // next word/table. Space-only paragraphs and authored breaks
                // retain their real line boxes.
                if matches!(&item.content, InlineFlowContent::Text { range, .. }
                    if spaces.wrap.contains(&range.start))
                    && row_metrics.width + item.width > row_width + 0.01
                    && !first_overhang_space
                    && !keep_oversized_space
                    && separator_spaces::has_flow_content(&row, &chars)
                {
                    item.width = 0.0;
                    // 개체 앞의 넘친 공백은 앞 줄에서 소비하고 그 줄을 끝낸다.
                    // 이후 작성된 공백은 다음 물리 줄에 남아 개체의 전진량과
                    // 함께 fit한다. 모두 폭 0으로 흡수하면 표 소유 줄을 잃는다.
                    if object_separator || absorb_oversized_space {
                        storage.push(&mut row, item)?;
                        let Some(()) = finish_row_with_storage(
                            &mut result,
                            &mut row,
                            &horizontal,
                            &exclusions,
                            style,
                            &row_ctx,
                            frame.dpi,
                            RowEnding::Soft(&chars),
                            storage,
                        )?
                        else {
                            return Ok(None);
                        };
                        row_metrics = RowMetrics::default();
                        continue;
                    }
                }
                let lookahead = match &item.content {
                    InlineFlowContent::Text { range, .. } => attached_word_metrics
                        .get(&range.start)
                        .copied()
                        .or_else(|| {
                            word_metrics
                                .get(&range.start)
                                .filter(|metrics| metrics.width <= row_width + 0.01)
                                .copied()
                        })
                        .unwrap_or_else(|| RowMetrics::default().with(&item)),
                    _ => RowMetrics::default().with(&item),
                };
                let moves_existing_row = if row.is_empty() {
                    false
                } else {
                    let Some(old) = row_geometry_with_storage(
                        row_metrics,
                        &row_horizontal,
                        result.next_row_top,
                        &exclusions,
                        style,
                        frame.dpi,
                        storage,
                    )?
                    else {
                        return Ok(None);
                    };
                    let Some(next) = row_geometry_with_storage(
                        row_metrics.combined(lookahead),
                        &row_horizontal,
                        result.next_row_top,
                        &exclusions,
                        style,
                        frame.dpi,
                        storage,
                    )?
                    else {
                        return Ok(None);
                    };
                    next.1 > old.1 + 0.01
                };
                // [hwpx-cowork] 문단 끝 표지(글자 없는 폭 0 상자 — 빈 host 의 끝 상자, 그림 뒤 끝 상자)는
                // 줄 폭을 늘리지 않으므로 폭 초과로 새 줄을 열지 않는다. 줄보다 넓은 첫 개체(그림+바깥
                // 여백 > 단 폭)가 이미 넘친 줄이라도 끝 표지는 그 줄에 남는다. 한/글 2022 재저장 줄:
                // regression-20261104 W 본문·다단 TAC 그림 빈 문단(width=wide·full+margin, 40검사) — 그림
                // 문단 한 줄, 다음 문단 vpos = 그림 줄 + 간격(W-134bce800f2b 44640); fork(0.8.7 조판)도 한 줄.
                // 0.9.0 은 끝 표지를 둘째 줄로 내려 한 줄(1980HU)을 더 썼다.
                let paragraph_end_mark = item.width == 0.0
                    && matches!(&item.content, InlineFlowContent::Text { range, .. } if range.is_empty());
                // [hwpx-cowork] 2026-12-01 줄·틀 담당(K9e 파일 — 지휘 알림): 뒤에 흐름이 없는 공백(문단 끝·강제 줄 바꿈 앞 — 구분 공백
                // `spaces.wrap`·개체 앞 공백 `spaces.object` 가 아님)은 넘쳐도 새 줄을 열지 않고 그 줄 끝에 건다(폭 0). 거는 수의 한도는 옛 줄
                // 채우기와 같은 판정 `composer::overflow_space_hang_limit`(낱말·개체 뒤 둘, 공백 사이 하나 — #7418·#8639). 한/글 2022 줄 기록:
                // mwu2xx1g9127bb 구역 3 문단 150([글자처럼 표 바깥 폭 = 단 + 245][공백]) 한 줄(종전 계획은 공백을 둘째 줄 +1980 에),
                // 합성 tacsq2(`[넓은 표][공백 3]` 은 공백 둘 뒤에서 끊음).
                let trailing_hang_space = !row.is_empty()
                    && matches!(&item.content, InlineFlowContent::Text { range, .. }
                        if !range.is_empty()
                            && chars[range.clone()].iter().all(|ch| *ch == ' ')
                            && !spaces.wrap.contains(&range.start)
                            && !spaces.object.contains(&range.start))
                    && separator_spaces::has_flow_content(&row, &chars)
                    && row_metrics.width + item.width > row_width + 0.01
                    && {
                        let is_space = |b: &InlineFlowBox| matches!(&b.content, InlineFlowContent::Text { range, .. }
                            if !range.is_empty() && chars[range.clone()].iter().all(|ch| *ch == ' '));
                        let hung = row.iter().rev().take_while(|b| is_space(b)).count();
                        let follows_content = row.iter().rev().nth(hung).is_some_and(|b| !is_space(b));
                        hung < super::composer::overflow_space_hang_limit(follows_content)
                    };
                if trailing_hang_space {
                    item.width = 0.0;
                }
                if !row.is_empty()
                    && ((row_metrics.width + lookahead.width > row_width + 0.01
                        && !first_overhang_space
                        && !keep_oversized_space
                        && !paragraph_end_mark
                        && !trailing_hang_space)
                        || (moves_existing_row && !keep_oversized_space && !trailing_hang_space))
                {
                    let Some(()) = finish_row_with_storage(
                        &mut result,
                        &mut row,
                        &horizontal,
                        &exclusions,
                        style,
                        &row_ctx,
                        frame.dpi,
                        RowEnding::Soft(&chars),
                        storage,
                    )?
                    else {
                        return Ok(None);
                    };
                    row_metrics = RowMetrics::default();
                }
                row_metrics = row_metrics.with(&item);
                storage.push(&mut row, item)?;
            }
        }
    }
    let Some(()) = finish_row_with_storage(
        &mut result,
        &mut row,
        &horizontal,
        &exclusions,
        style,
        &row_ctx,
        frame.dpi,
        RowEnding::ParagraphEnd(&chars),
        storage,
    )?
    else {
        return Ok(None);
    };
    // Percent 간격의 다음 원점은 물리 점유 하단과 다르다. 음수 간격도
    // 줄 구성 결과대로 전진시키며 쪽 수용은 occupied_end로 따로 판단한다.
    // [hwpx-cowork]. 한/글 고정 2000HU에서 그림 3000·표 4000 모두 다음 원점은 +2000.
    result.end = if matches!(style.line_spacing_type,
        crate::model::style::LineSpacingType::Percent | crate::model::style::LineSpacingType::Fixed) {
        result.next_row_top
    } else {
        result.end.max(result.next_row_top)
    } + style.spacing_after;

    Ok((result.start.is_finite() && result.end.is_finite()).then_some(result))
}

fn finish_row_with_storage<S: crate::storage::Storage>(
    plan: &mut InlineFlowPlan,
    row: &mut Vec<InlineFlowBox>,
    horizontal: &Range<f64>,
    exclusions: &[FrameExclusion],
    style: &ResolvedParaStyle,
    ctx: &RowContext<'_>,
    dpi: f64,
    ending: RowEnding<'_>,
    storage: &S,
) -> Result<Option<()>, S::Error> {
    if row.is_empty() {
        return Ok(Some(()));
    }
    let bottom_picture_text = ctx.bottom_picture_text;
    // [hwpx-cowork] 2026-11-26 R5C: 이 줄에 글자 항목이 있는가 — 개체만 든 줄은 글자 디센트가 없다(`object_row_metrics`).
    let all_chars = ending.all_chars();
    let row_has_text = row.iter().any(|item| {
        matches!(&item.content, InlineFlowContent::Text { range, .. }
            if all_chars.get(range.clone()).is_some_and(|chars| chars.iter()
                .any(|ch| !ch.is_whitespace() && !ch.is_control() && *ch != '\u{fffc}')))
    });
    // [hwpx-cowork] 2026-11-26 R5C: 개체 호환 adjustBaselineOfObjectToBottom 이면 글자처럼 표·그림의 기준점 = 차지 높이(
    //) — 틀 경로(`object_row_metrics`)와 같다. 글자 항목이 있으면 그 디센트를 더한다(RowMetrics 의 기준점·디센트 최댓값).
    if ctx.bottom_objects {
        for item in row.iter_mut() {
            if matches!(item.content, InlineFlowContent::Table { .. } | InlineFlowContent::Picture { .. }) {
                item.baseline = item.height;
            }
        }
    }
    let mut row_metrics = row
        .iter()
        .fold(RowMetrics::default(), |metrics, item| metrics.with(item));
    // [hwpx-cowork] 2026-12-18 줄 항목의 글자 상자(줄 집계 — 줄에 놓인 항목마다 그 글자 모양 높이): 이 줄에 붙은 줄 항목 부호와
    // 이 줄의 글자처럼 표·그림이 든 run. 줄 구성(`line_build/reflow.rs`·`marker_item_char_font_sizes_with_storage`)과 같은 판정이라
    // 측정(줄 구성)과 그리기·흐름(이 계획)이 같은 줄 높이·간격을 쓴다. 폭은 없다.
    let first_row = plan.rows.is_empty();
    let mark_in_row = |mark: &&LineItemMark| match mark.anchor {
        LineItemAnchor::First => first_row,
        LineItemAnchor::Char(position) => row.iter().any(|item| {
            matches!(&item.content, InlineFlowContent::Text { range, .. } if range.start == position)
        }),
        LineItemAnchor::Control(control) => row.iter().any(|item| match &item.content {
            InlineFlowContent::Table { control: c, .. }
            | InlineFlowContent::Picture { control: c, .. }
            | InlineFlowContent::FloatingTable { control: c, .. }
            | InlineFlowContent::FloatingShape { control: c } => *c == control,
            InlineFlowContent::Text { .. } => false,
        }),
    };
    let object_run = |item: &InlineFlowBox| match &item.content {
        InlineFlowContent::Table { control, .. } | InlineFlowContent::Picture { control, .. } => {
            ctx.object_runs.get(*control).copied().flatten()
        }
        _ => None,
    };
    let mut item_font_size: Option<f64> = None;
    let mut item_box: Option<(f64, f64)> = None;
    // [hwpx-cowork] 2026-12-19 글 줄의 개체 run 글자 상자는 간격 기준에만 — 줄 높이·기준선은 글자 항목과 개체 차지 상자가 정한다.
    // 한/글 2022 실측 e2objrun: [글 10pt][그림 1000 run 17pt][글] → 줄 1000·간격 1360, [표 1500 run 15pt][글 10pt] → 1500·1200.
    // 글 없는 줄(개체·빈칸만)은 종전대로 상자째(li-pic15·li-tbl15, 30-1 p26 [표 run 15pt][' '] → 간격 900).
    let object_items: Vec<(f64, f64)> = row.iter().filter_map(object_run).collect();
    for (height, baseline) in ctx
        .marks
        .iter()
        .filter(mark_in_row)
        .map(|mark| (mark.height, mark.baseline))
        .chain(object_items.iter().copied().filter(|_| !row_has_text))
    {
        item_box = Some(item_box.map_or((height, baseline), |(h, b): (f64, f64)| (h.max(height), b.max(baseline))));
        item_font_size = Some(item_font_size.map_or(height, |size: f64| size.max(height)));
    }
    if row_has_text {
        for (height, _) in object_items.iter().copied() {
            item_font_size = Some(item_font_size.map_or(height, |size: f64| size.max(height)));
        }
    }
    if let Some((box_height, box_baseline)) = item_box {
        if row_has_text {
            // 글자 항목이 있는 줄: 부호의 글자 상자도 글자 항목처럼 기준선에 놓인다(li-pn-text [쪽 번호 위치 17pt][글 10pt] → 1700).
            row_metrics.baseline = row_metrics.baseline.max(box_baseline);
            row_metrics.descent = row_metrics.descent.max(box_height - box_baseline);
        } else {
            // [hwpx-cowork] 2026-12-18 글자 항목이 없는 줄(개체·부호만): 글자 상자는 그 줄의 글자 항목 값이고, 개체와는 줄 구성
            // 길(`line_build/reflow.rs` — 개체만 든 문단의 합성 줄)과 같은 한 식 `object_row_metrics`(글자 항목 없음 = 디센트 없음,
            // 줄 집계)로 합친다 — 개체가 글자 상자보다 크면 줄은 개체 그대로, 작으면 글자 상자. 글자 상자의 기준선·디센트를 개체
            // 위에 따로 쌓으면 개체 아래 기준점(MS_WORD adjustBaselineOfObjectToBottom) 줄에 디센트가 생긴다 — 한/글 2022 값
            // probe_objects_metric_s2tw 문단 4(글자처럼 표, 글꼴 메트릭 글자 상자 2203): 줄 = 표 높이(쌓으면 +795), compatlimitw
            // cell-0-false 줄 4245·기준선 4245. 보통 문단 li-pic15·li-tbl15(개체 2000, 글자 상자 15pt): 줄 2000·간격 1200.
            let to_hu = |px: f64| (px * super::HWPUNIT_PER_INCH / dpi).round() as i32;
            let object_hu = row
                .iter()
                .filter(|item| {
                    matches!(item.content, InlineFlowContent::Table { .. } | InlineFlowContent::Picture { .. })
                })
                .map(|item| to_hu(item.height))
                .max()
                .unwrap_or(0);
            let (height, baseline) = super::composer::object_row_metrics(
                to_hu(box_height),
                to_hu(box_baseline),
                false,
                object_hu,
                ctx.bottom_objects,
            );
            if height > object_hu {
                row_metrics.baseline = hwpunit_to_px(baseline, dpi);
                row_metrics.descent = hwpunit_to_px(height - baseline, dpi);
            }
        }
    }
    if row_metrics.baseline + row_metrics.descent == 0.0 {
        // A row containing only a floating anchor still has a paragraph line.
        let mut metrics = super::composer::line_metrics::aggregate( // [hwpx-cowork] 2026-11-28 줄 조각 K8: 줄 메트릭 들머리로 — 결과 그대로
            plan.fallback_font_size,
            plan.fallback_font_size,
            style.line_spacing_type,
            style.line_spacing,
            dpi,
        );
        // [hwpx-cowork] 2026-11-26 R5C: 글꼴 메트릭 문단의 빈 줄은 문단 끝 표지 항목 값(`item_metrics` — 틀 경로 `for_row` 의 includes_end 와 같다).
        if let Some((height, baseline)) = ctx.fallback_text {
            metrics.line_height = height;
            metrics.baseline_distance = baseline;
        }
        row_metrics.baseline = hwpunit_to_px(metrics.baseline_distance, dpi);
        row_metrics.descent = hwpunit_to_px(metrics.line_height - metrics.baseline_distance, dpi);
    }
    // [hwpx-cowork]. 측정·그리기 모두 같은 그림 하단 기준점을 사용한다.
    if let Some(text) = bottom_picture_text {
        let mut picture_height = None;
        for item in row.iter_mut() {
            if matches!(item.content, InlineFlowContent::Picture { .. }) {
                item.baseline = item.height;
                picture_height = Some((item.height * super::HWPUNIT_PER_INCH / dpi).round() as i32);
            } else if matches!(item.content, InlineFlowContent::Text { .. }) {
                item.baseline = hwpunit_to_px(text.baseline, dpi);
            }
        }
        let (height, baseline) = text.with_picture(picture_height.unwrap_or(0), row_has_text);
        row_metrics.baseline = hwpunit_to_px(baseline, dpi);
        row_metrics.descent = hwpunit_to_px(height - baseline, dpi);
    }
    let baseline = row_metrics.baseline;
    let height = row_metrics.baseline + row_metrics.descent;
    if let Some(chars) = ending.trimmed_chars() {
        // 개행 메트릭 상자는 폭 0이며 후행 공백 조회를 막지 않는다.
        // 줄 경계에서 소비한 공백은 가운데·오른쪽 잉크 정렬을 밀지 않는다.
        row_metrics.width -= row
            .iter()
            .rev()
            .take_while(|item| {
                matches!(&item.content, InlineFlowContent::Text { range, .. }
                    if chars[range.clone()].iter().all(|ch| *ch == ' '))
            })
            .map(|item| item.width)
            .sum::<f64>();
    }
    let row_horizontal = paragraph_row_horizontal(horizontal, style, plan.boxes.is_empty());
    // [hwpx-cowork] 2026-11-25 R4B2: 가운데·오른쪽 정렬 폭은 줄 가시 끝 글자 뒤의 자간을 뺀다 — 일반 글줄
    // (`terminal_tracking_for_alignment`)과 같은 규칙. 끝이 개체(글자처럼 표·그림)면 0. 공백·폭 0 상자(개행·끝 표지·
    // 떠 있는 개체 닻)는 건너뛴다. 한/글 2022 값 probe_objects_capside: 가운데 정렬 표 줄의 표 x 가 엔진 +14~19HU
    // (자간 −3% × 11pt = −33HU 의 반).
    let alignment_metrics = if matches!(style.alignment, Alignment::Center | Alignment::Right) {
        let terminal = row
            .iter()
            .rev()
            .find(|item| match &item.content {
                InlineFlowContent::Text { range, .. } => {
                    item.width != 0.0
                        && !ending.all_chars()[range.clone()].iter().all(|ch| ch.is_whitespace())
                }
                InlineFlowContent::FloatingTable { .. } | InlineFlowContent::FloatingShape { .. } => false,
                _ => true,
            })
            .map_or(0.0, |item| match item.content {
                InlineFlowContent::Text { terminal_tracking, .. } => terminal_tracking,
                _ => 0.0,
            });
        RowMetrics { width: row_metrics.width - terminal, ..row_metrics }
    } else {
        row_metrics
    };
    let Some((mut x, y, carved, available_width, frame_x)) = row_geometry_with_storage(
        alignment_metrics,
        &row_horizontal,
        plan.next_row_top,
        exclusions,
        style,
        dpi,
        storage,
    )?
    else {
        return Ok(None);
    };
    plan.carved |= carved;
    // 같은 확정 줄의 분배 전진을 측정 결과와 실제 글자 원점에 함께 보존한다.
    let gaps = alignment::gaps_with_storage(
        row,
        ending,
        style.alignment,
        available_width - row_metrics.width,
        storage,
    )?;
    row_metrics.width += gaps.iter().sum::<f64>();
    let row_has_object = row.iter().any(|b| {
        matches!(
            b.content,
            InlineFlowContent::Table { .. } | InlineFlowContent::Picture { .. }
        ) && b.height > 0.0
    });
    let row_font_size = row
        .iter()
        .filter(|item| {
            matches!(
                item.content,
                InlineFlowContent::Text { .. }
                    | InlineFlowContent::Table {
                        affect_line_spacing: true,
                        ..
                    }
                    | InlineFlowContent::Picture {
                        affect_line_spacing: true,
                        ..
                    }
            )
        })
        .map(|item| item.height)
        // [hwpx-cowork] 2026-12-18 줄 항목 부호·개체 run 의 글자 상자도 간격 기준(위 `item_font_size`).
        .chain(item_font_size)
        .reduce(f64::max)
        // [hwpx-cowork] 2026-11-26 R5C: 글자 항목이 없는 줄(글자처럼 표만)의 간격 기준은 그 자리 글자 항목 값 — 글꼴 메트릭 문단이면
        // 문단 끝 표지의 메트릭(한/글 기준값 compatlimitw cell-*: MS_WORD 표 줄 간격 1760 = 180% × 2203, 종전 880 = 1100 기준).
        .unwrap_or_else(|| {
            ctx.fallback_text
                .map_or(plan.fallback_font_size, |(height, _)| hwpunit_to_px(height, dpi))
        });
    let first_box = plan.boxes.len();
    let row_x = x;
    for (index, mut item) in row.drain(..).enumerate() {
        item.x = x;
        item.y = if matches!(
            item.content,
            InlineFlowContent::FloatingTable { .. } | InlineFlowContent::FloatingShape { .. }
        ) {
            y
        } else {
            y + baseline - item.alignment_baseline()
        };
        let advance = item.width + gaps[index];
        if matches!(item.content, InlineFlowContent::Text { .. }) {
            item.width = advance;
        }
        x += advance;
        storage.push(&mut plan.boxes, item)?;
    }
    let metrics = super::composer::line_metrics::aggregate( // [hwpx-cowork] 2026-11-28 줄 조각 K8: 줄 메트릭 들머리로 — 결과 그대로
        bottom_picture_text.map_or(row_font_size, |text| hwpunit_to_px(text.height, dpi)),
        plan.fallback_font_size,
        style.line_spacing_type,
        style.line_spacing,
        dpi,
    );
    // [hwpx-cowork] 2026-11-26 R5C: 간격은 틀 경로와 같은 한 식(`compute_line_spacing_hwp`). frame_metrics_for_line 이
    // 이미 같은 식으로 셌으므로 여기서 다시 고르지 않는다.
    // [hwpx-cowork] 2026-11-25: 글자처럼 그림·표가 든 줄의 고정·최소 간격은 개체를 넣은 줄 높이에서 뺀다
    // (`composer::object_row_line_spacing_hwp` — 줄 구성과 같은 값). 한/글 2022 실측(tacobj-spacing-types, 그림 3000 + 11pt):
    // 최소 5000 → 간격 2000, 최소 2000 → 0(종전 글자 높이 1100 기준 3900·900).
    let has_object = row_has_object;
    let object_gap = has_object
        .then(|| {
            super::composer::object_row_line_spacing_hwp(
                style.line_spacing_type,
                style.line_spacing,
                super::px_to_hwpunit(height, dpi),
                dpi,
            )
        })
        .flatten();
    // [hwpx-cowork]. 한/글 2022 혼합 그림 줄의 다음 원점도 저장된 1760HU를 소비한다.
    let gap_hwp = object_gap.unwrap_or_else(|| bottom_picture_text.map_or(metrics.line_spacing, |text| {
        text.line_spacing(style.line_spacing_type, style.line_spacing, dpi)
    }));
    let gap = hwpunit_to_px(gap_hwp, dpi);
    // 표도 Percent의 부호 있는 간격을 소비한다. 표의 실제 점유 높이는
    // rows에 보존하므로 다음 줄 원점을 물리 하단으로 clamp하지 않는다.
    // [hwpx-cowork]. 표 4000·고정 2000은 줄 간격 −2000HU.
    // [hwpx-cowork] 2026-11-27 줄 메트릭): 표가 든 줄도 간격 종류와 관계없이 같은 S — 줄 집계의 여백만은
    // F 부호 그대로, 최소는 max(0, F − H). 표 줄의 여백만·최소만 0 아래를 자르던 가드를 지웠다.
    plan.next_row_top = y + height + gap;
    // [hwpx-cowork] 2026-11-26 R6C: 줄 하나의 칸·줄 위 덧붙임 — 글줄 조판(`grid::at_height`)과 같은 함수. 격자면
    // 다음 줄 위끝 = 줄 위끝 + 칸, 줄 안 글자·글자처럼 개체는 덧붙임만큼 아래. 한/글 2022 값 r6cgrid(그림 1000·3000·고정
    // 800 줄 550·200·200, 그림 y 635·200·710), r6cvpos(MS_WORD adjustVertPosOfLine 24사례).
    let content_top_offset = if ctx.grid.is_inert() {
        0.0
    } else {
        let cell = super::composer::line_spacing::advance( // [hwpx-cowork] 2026-11-28 줄 조각 K8: 줄 메트릭 들머리로 — 결과 그대로
            ctx.grid,
            super::typeset::paragraph::grid::LineGridLine::of_style(
                super::px_to_hwpunit(height, dpi),
                gap_hwp,
                super::px_to_hwpunit(baseline, dpi),
                style,
                dpi,
            ),
        );
        let extra = hwpunit_to_px(cell.top_extra, dpi);
        if extra != 0.0 {
            for item in &mut plan.boxes[first_box..] {
                if !matches!(item.content, InlineFlowContent::FloatingTable { .. } | InlineFlowContent::FloatingShape { .. }) {
                    item.y += extra;
                }
            }
        }
        if ctx.grid.grid > 0 {
            plan.next_row_top = y + hwpunit_to_px(cell.pitch, dpi);
        }
        extra
    };
    storage.push(
        &mut plan.rows,
        InlineFlowRow {
            boxes: first_box..plan.boxes.len(),
            x: row_x,
            y,
            width: row_metrics.width,
            frame_x,
            frame_width: available_width,
            height,
            baseline,
            content_top_offset,
        },
    )?;
    plan.end = plan.end.max(y + height);
    Ok(Some(()))
}

fn paragraph_row_horizontal(
    horizontal: &Range<f64>,
    style: &ResolvedParaStyle,
    first: bool,
) -> Range<f64> {
    let indent = super::equation_tac_flow::paragraph_effective_margin_left(
        0.0,
        style.indent,
        usize::from(!first),
    );
    horizontal.start + indent..horizontal.end
}

fn row_geometry_with_storage<S: crate::storage::Storage>(
    metrics: RowMetrics,
    horizontal: &Range<f64>,
    top: f64,
    exclusions: &[FrameExclusion],
    style: &ResolvedParaStyle,
    dpi: f64,
    storage: &S,
) -> Result<Option<(f64, f64, bool, f64, f64)>, S::Error> {
    let width = metrics.width;
    let height = metrics.baseline + metrics.descent;
    let base = px_to_hwpunit(horizontal.start, dpi)..px_to_hwpunit(horizontal.end, dpi);
    let Some(base_width) = base.end.checked_sub(base.start).filter(|w| *w > 0) else {
        return Ok(None);
    };
    let mut frame = LayoutFrame::new(
        base.clone(),
        px_to_hwpunit(top, dpi),
        storage.collect(exclusions.iter().cloned())?,
    );
    frame.minimum_width = px_to_hwpunit(width, dpi).max(1).min(base_width);
    let intervals = frame.try_carve(px_to_hwpunit(height, dpi).max(1), storage)?;
    let lane = if style.alignment == Alignment::Right {
        intervals.last()
    } else {
        intervals.first()
    };
    let Some(lane) = lane.cloned() else {
        return Ok(None);
    };
    let left = hwpunit_to_px(lane.start, dpi);
    let spare = (hwpunit_to_px(lane.end - lane.start, dpi) - width).max(0.0);
    let x = left
        + match style.alignment {
            Alignment::Right => spare,
            Alignment::Center => spare / 2.0,
            _ => 0.0,
        };
    let y = hwpunit_to_px(frame.top, dpi).max(top);
    let carved = y > top + 0.01 || lane.start > base.start || lane.end < base.end;
    Ok(Some((
        x,
        y,
        carved,
        hwpunit_to_px(lane.end - lane.start, dpi),
        left,
    )))
}

/// 저장 행과 자체 inline 소유자가 없는 본문만 현재 물리 frame에서 재조판한다.
///
/// [#7548] 저장 LineSeg 가 없는 HWPX 문단은 로드 시 합성 줄(구현 태그)을 받는다.
/// 합성 줄은 앞 개체의 배제 영역을 모르는 전폭 재조판 결과라 저장 증거가 아니다 —
/// 저장 줄이 하나도 없으면 빈 줄 목록과 같이 이 frame 에서 다시 조판한다.
pub(crate) fn supports_plain_text(para: &Paragraph) -> bool {
    // [hwpx-cowork] 2026-11-30 K9e(시험): 글 없는 문단(빈 문단·공백뿐)도 — 한/글은 빈 문단에도 줄 하나를 짓는다(빈 줄 높이).
    super::para_has_no_stored_line_segs(para) && para.controls.is_empty() && !body_line_repaired_at_load(para)
}

/// [hwpx-cowork] 2026-12-13: 열 때 한/글 자신의 저장 줄을 남긴 채 합성 표지만 단 문단(`commands/document.rs` — 줄 높이를 textheight 로
/// 고친 줄 `source_line_ladder::repair_body_text_line_height`, 또는 앞 문단 때문에 vpos 만 다시 이은 줄; 원래 줄은 `layout_original_body_line`)은
/// 저장 줄이 없는 문단이 아니다. 그 줄의 높이·간격이 한/글의 전진이고, 글 계획(갈래 1 `build_line::fill_frame`)은 글꼴로 줄을 다시 지어
/// 그 값을 버린다. 한/글 2022 값: short-lines 문단 1 textheight 90000 — 쪽 2 맨 위, 쪽 2 사용 높이 90000, 문단 2 는 쪽 3(계획 길은
/// 한 쪽 — n44 K9d 갈래 1 부터) · table-edge 문단 3 줄 간격 4400 / textheight 3200 — 문단 4 는 쪽 2 맨 위(계획 길은 쪽 1 12548 — n55 부터).
/// 그 문단은 고친 줄을 읽는 옛 흐름에 둔다(n43·n54 와 같은 길).
pub(crate) fn body_line_repaired_at_load(para: &Paragraph) -> bool {
    para.layout_original_body_line.is_some()
}

/// [hwpx-cowork] 2026-12-08 rel-square r6: 저장 줄 없는 글 문단 가운데 조판 부호가 구역·단 정의(줄 안 폭 0 부호 — 줄 자리·가로 조각 깎기)뿐인 것.
/// 부른 쪽이 줄 조각 배제가 있을 때만 글 계획으로 짓는다(배제가 없으면 종전 길 그대로). 한/글 2022 실측 fl_rel d-2col-page-fit-right:
/// 단 정의를 품은 쪽 첫 문단('…시작(2단).')도 같은 쪽 다시 조판(재조판 신호)이 남긴 쪽 기준 어울림 표 옆(w10094)으로 두 줄 — 종전에는 옛 문단
/// 흐름이 쪽 배치 목록을 읽지 않아 전폭 한 줄.
/// [hwpx-cowork] 2026-12-13: 열 때 원래 줄을 남긴 문단(`body_line_repaired_at_load`)은 저장 줄이 있는 문단이다 — `supports_plain_text` 와 같이 뺀다.
pub(crate) fn supports_plain_text_with_markers(para: &Paragraph) -> bool {
    super::para_has_no_stored_line_segs(para)
        && !body_line_repaired_at_load(para)
        && !para.controls.is_empty()
        && para
            .controls
            .iter()
            .all(|control| matches!(control, Control::SectionDef(_) | Control::ColumnDef(_)))
}

pub(crate) fn plan_plain_text(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    placement: &ObjectPlacementFrame<'_>,
    preceding: &[FrameExclusion],
) -> Option<InlineFlowPlan> {
    match plan_plain_text_with_storage(
        para,
        styles,
        placement,
        preceding,
        0, // [hwpx-cowork] 2026-11-28 줄 조각 K9d-p1: 이 감싸기를 부르는 곳은 없다 — 격자 없음
        &crate::storage::Unbounded,
    ) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(crate) fn plan_plain_text_with_storage<S: crate::storage::Storage>(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    placement: &ObjectPlacementFrame<'_>,
    preceding: &[FrameExclusion],
    line_grid: i32,
    storage: &S,
) -> Result<Option<InlineFlowPlan>, S::Error> {
    // [hwpx-cowork] 2026-11-30 K9e 갈래 1: 글 뒤·앞 개체만 가진 저장 줄 글 문단도(`supports_stored_layered_text`) — 채움은 개체 수와 무관한
    // 떠 있는 개체 host 채움(본문 채움은 상자를 가진 조판 부호를 사양한다). 개체는 줄 조각에 들지 않는다.
    let layered = supports_stored_layered_text(para);
    if !supports_plain_text(para)
        && !supports_stored_plain_text(para)
        && !layered
        && !(supports_plain_text_with_markers(para) && !preceding.is_empty())
    {
        return Ok(None);
    }
    plan_text_rows_with_storage(para, styles, placement, preceding, layered, None, line_grid, storage)
}

/// [#8282] 저장 줄이 있는 개체 없는 본문. 저장 줄 없는 host 의 어울림 개체는 한/글이 배치한
/// 적이 없어 이 저장 줄이 그 개체를 피했다는 증언이 될 수 없다. 호출자가 그런 개체와 실제로
/// 겹칠 때만 현재 frame 에서 다시 짠다.
pub(crate) fn supports_stored_plain_text(para: &Paragraph) -> bool {
    // [hwpx-cowork] 2026-11-30 K9e: 저장 줄 있는 글 없는 문단(빈 문단·공백뿐)도 — 저장 줄 없는 빈 문단(`supports_plain_text`, 0117f9d3f8)과
    // 같은 뜻. 한/글은 빈 문단에도 줄 하나를 짓고(빈 줄 높이) 맞는 저장 줄은 그대로 쓴다. 종전 host_unsupported → 옛 문단
    // 흐름은 앞 계획 문단이 남긴 꼬리 트림(`vpos_pending_flow_trim_px`)을 되돌리지 않아 증언 문을 지우면 뒤 문단이 그 몫만큼 위로 갔다
    // (다단 쪽 — 들머리 스냅 없음: 사용자 문서 mwypiy87c06962 문단 5 뒤 −692).
    !super::para_has_no_stored_line_segs(para) && para.controls.is_empty()
}

/// [hwpx-cowork] 2026-11-30 K9e 갈래 1: 저장 줄 있는 글 문단의 개체가 모두 글 뒤·글 앞 그림·도형(줄 조각 검사가 건너뛰는 개체 —
/// `skipped_by_line_pieces`)이면 줄 짓기에서는 개체 없는 글 문단과 같다 — 그 개체는 흐름을 밀지 않고
/// 줄을 막지 않는다. 개체 없는 저장 줄 글 문단(`supports_stored_plain_text`)과 같은 글 계획·저장 줄 승인으로 짓는다. 종전에는
/// `line.inline.host_unsupported` → 옛 문단 흐름(사용자 문서 mwypiy87c06962 문단 4: 글 앞 사각형 + 글 — 흐름 끝 2300 ↔ 한/글 저장 줄 2992).
pub(crate) fn supports_stored_layered_text(para: &Paragraph) -> bool {
    !super::para_has_no_stored_line_segs(para)
        && !para.text.trim().is_empty()
        && para.controls.iter().any(skipped_by_line_pieces)
        && para.controls.iter().all(|control| {
            // [hwpx-cowork] 2026-12-08 줄 안 역할 하나(`line_content_control` — 머리말·꼬리말·자동 번호·덧말 등도 글 내용, 저장 줄 무관).
            line_content_control(control)
                || (skipped_by_line_pieces(control)
                && match control {
                    Control::Picture(picture) => picture.caption.is_none(),
                    Control::Shape(shape) => super::composer::shape_caption_for_layout(shape).is_none(),
                    _ => false,
                })
        })
}

/// [#8282] 저장 줄 없는 문단의 자기 어울림 그림·도형도 그 문단 줄의 배제 영역이다.
/// 한/글은 개체 앵커가 문단 끝에 있어도 앞 줄부터 개체 옆으로 흘린다(같은 입력의
/// 2020 Print PDF). 개체 상자는 기존 개체 소유자가 배치하고, 이 frame 은 글자와 글자처럼
/// 그림의 줄만 짠다. 어울림 개체가 없거나 frame 이 받지 않는 문단은 사양한다.
pub(crate) fn supports_square_float_host(para: &Paragraph) -> bool {
    super::para_has_no_stored_line_segs(para)
        && !para.text.trim().is_empty()
        && para
            .controls
            .iter()
            .any(is_square_float)
        && para.controls.iter().all(|control| match control {
            Control::Equation(equation) if !equation.common.treat_as_char => is_square_float(control),
            // [hwpx-cowork] 2026-12-02 개체 속성 감사: 캡션 있는 어울림 그림도 이 frame 이 받는다 — 줄 조각 배제는 차지 상자
            // (`FrameExclusion` ← `picture_occupied` = occupied_box: 크기 + 바깥 여백 + 캡션 몫)라 캡션이 따로 길을 가질 까닭이 없다. 한/글 2022
            // 실측(objprops wrap-kinds WR1: 어울림 그림 12000×6000 + 아래 캡션, 같은 문단 글 5줄 모두 x 286.7px = 단 왼쪽 + 여백 500 + 그림 +
            // 여백 500, 다섯째 줄(위 105.6px)도 캡션 몫 때문에 그림 옆). 종전에는 캡션 그림을 빼 옛 길이 전폭 줄로 그림과 겹쳤다.
            // 글자처럼 캡션 그림(줄 안 상자)은 이 frame 의 실측이 없어 종전대로 받지 않는다.
            Control::Picture(picture) => picture.caption.is_none() || !picture.common.treat_as_char,
            Control::Shape(shape) => {
                super::composer::control_is_square_float_object(control)
                    && super::composer::shape_caption_for_layout(shape).is_none()
            }
            // [hwpx-cowork] 2026-12-08 줄 안 역할 하나(`line_content_control` — 종전 구역·단·머리말·꼬리말·쪽 번호만).
            other => line_content_control(other),
        })
        && (super::composer::supports_picture_band_frame_controls(para) || lone_square_equation(para))
}

/// [hwpx-cowork] 2026-12-22 본문 줄 고리의 어울림 개체 — 그림·도형(`composer::control_is_square_float_object`)에 떠 있는 수식을 더한다(한/글은
/// 개체 종류를 가르지 않음). 칸·그림 띠 틀(`composer`)은 수식을 자기 길로 놓으므로 그 판정은 그대로 둔다.
pub(crate) fn is_square_float(control: &Control) -> bool {
    super::composer::control_is_square_float_object(control)
        || matches!(control, Control::Equation(equation) if !equation.common.treat_as_char
            && super::page_placement_list::PlacedWrap::from_text_wrap(equation.common.text_wrap)
                == super::page_placement_list::PlacedWrap::Square)
}

/// 떠 있는 개체가 어울림 수식 하나뿐인 문단(`supports_picture_band_frame_controls` 의 '부동 개체 하나' 짝).
fn lone_square_equation(para: &Paragraph) -> bool {
    let mut floats = para.controls.iter().filter(|control| !line_content_control(control));
    floats.next().is_some_and(|control| matches!(control, Control::Equation(_)) && is_square_float(control)) && floats.next().is_none()
}

/// [hwpx-cowork] 2026-11-26 R4P2: 자기 떠 있는 개체 host 가 줄 고리에서 놓는 개체의 배치 방식 — 어울림(줄을 개체 옆
/// 가로 조각으로 깎음)과 앵커 줄을 덮는 자리차지(줄을 비우고 개체 아래끝으로). 한/글 2022 실측:
/// 어울림(SQUARE)은 가로 조각, 자리차지(TOP_AND_BOTTOM)는 줄을 개체 아래로 내린다.
#[derive(Clone, Copy, PartialEq, Eq)]
enum OwnFloat {
    Square,
    TopAndBottom,
}

/// 줄 고리가 놓는 자기 떠 있는 그림·도형·표. 자리차지는 문단 기준 + 본문 제한(세로 오프셋 무관 — R6B), 쪽·종이 기준
/// 자리차지는 기존 흐름 경로(R4P3 쪽 띠). 캡션은 자리차지 그림·표만(R6B — 차지 상자에 캡션 몫).
fn own_float_kind(control: &Control) -> Option<OwnFloat> {
    // [hwpx-cowork] 2026-11-26 R6B: 캡션은 차지 상자(occupied_box — `OccupiedBox` 의 캡션 몫)에 들어가는 개체 몫이라 줄 고리 차례와 무관하다 —
    // 자리차지 그림·표의 캡션을 받는다(한/글 2022 값 r6b-cappic-table: 아래 캡션 그림 1980 → 표 9830 = 그림 6000 + 간격 850 +
    // 캡션 1000, r6b-captable-pic: 위 캡션 표 본체 3830 → 그림 11830). 어울림 그림의 캡션·도형 캡션은 재지 않아 종전 경로.
    // [hwpx-cowork] 2026-12-02 개체 속성 감사: 어울림 그림의 캡션도 차지 상자 몫이다(occupied_box — 자리차지와 같은 규칙). 한/글 2022 실측
    // objprops wrap-kinds WR1·WR2(어울림·빈틈 그림 + 아래 캡션): 글 줄이 그림 옆 x 286.7px, 캡션 몫까지 옆으로. 도형 캡션은 차지 상자
    // (`shape_occupied`)가 아직 받지 않아 종전 경로.
    let (common, captioned) = match control {
        Control::Picture(picture) => (&picture.common, false),
        Control::Shape(shape) => (
            shape.common(),
            super::composer::shape_caption_for_layout(shape).is_some(),
        ),
        // [hwpx-cowork] 2026-12-22: 떠 있는 수식도 같은 줄 고리의 개체다. 빠져 있어 쪽 나눔이 수식 높이를 세지 않고 뒤 문단이 수식 위에
        // 겹쳤다 — 한/글 2022 regression-20261103 `A-0b4f878d7ea0`(자리차지 수식 6000): 앵커 줄 9960·다음 문단 11940, 종전 다음 문단 5942.
        Control::Equation(equation) => (&equation.common, false),
        // [hwpx-cowork] 2026-11-26 R5B: 표도 같은 줄 고리의 개체다(표·그림 종류 우선 없이 문단 안
        // 조판 부호의 문서 위치 차례). 표가 이 단에 통째로 안 들어가면(쪼개거나 넘겨야 하면) 계획이 사양해 기존
        // 표 경로가 맡는다.
        // [hwpx-cowork] 2026-11-26 R6B: 칸 안 각주가 든 표도 같은 고리(각주는 표를 놓은 뒤 쪽 각주로 — 부른 쪽이 등록, 한/글 2022 값
        // r6b-cellnote-pic-table: 표 7980·앵커 줄 15980). 칸 안 표는 재지 않아 종전 경로(중첩 측정).
        Control::Table(table) => {
            if table.cells.iter().any(|cell| {
                cell.paragraphs
                    .iter()
                    .any(|p| p.controls.iter().any(|c| matches!(c, Control::Table(_))))
            }) {
                return None;
            }
            (&table.common, false)
        }
        _ => return None,
    };
    if common.treat_as_char || captioned || common.width == 0 || common.height == 0 {
        return None;
    }
    use crate::model::shape::{TextWrap, VertRelTo};
    match common.text_wrap {
        // 어울림 표는 자기 host 계획(`plan_square_table_host`)이 맡는다.
        // [hwpx-cowork] 2026-12-02 개체 속성 감사: 빈틈·통과 그림·도형도 어울림(한/글 가져오기 — `PlacedWrap::from_text_wrap`, 한/글 2022
        // objprops WR2 빈틈 그림 = 어울림 WR1 과 같은 줄).
        TextWrap::Square | TextWrap::Tight | TextWrap::Through if !matches!(control, Control::Table(_)) => {
            Some(OwnFloat::Square)
        }
        // [hwpx-cowork] 2026-11-26 R6B: 세로 오프셋 > 0 자리차지도 같은 고리 — 자리는 문단 위 + 줄 오프셋 + 세로 오프셋,
        // 겹침 피하기는 목록, 줄은 걸치는 줄부터 개체 아래. 앵커 줄을 덮지 않으면 그 줄은 제자리(한/글 2022 값
        // r6b-voff-table-pic: 표 자연 자리 4980 → 그림 아래 7980·앵커 줄 15980, r6b-voff-side: 표 4980·앵커 줄 그림 → 표 아래 12980,
        // r6b-voff-text-table: 표 4980..12980·줄 1980·12980·14960, colfill cf-tb-offset: 그림 4980·줄 1980·8980).
        // [hwpx-cowork] 2026-11-27 개체: 본문 제한을 끈 문단 기준 자리차지도 같은 줄 고리의 개체다. 제한 끔은
        // 겹침 피하기와 들어감 검사를 건너뛰고 자연 자리 그대로 놓인다(한/글 2022 object-s2
        // `object-none-0`: 표 47520..71520 이 그 쪽에 남음, `object-over-0`: 앞 그림과 같은 47520). 앵커 줄은 덮이면 개체 아래.
        TextWrap::TopAndBottom if common.vert_rel_to == VertRelTo::Para => Some(OwnFloat::TopAndBottom),
        _ => None,
    }
}

/// [hwpx-cowork] 2026-11-26 R4P2: 앵커 줄을 덮는 자기 자리차지 개체가 있는 글 문단(저장 줄 없음). 줄 고리
///
/// 계획이 자기 개체를 쪽 배치 목록에 놓은 뒤(겹침 피하기 포함) 그 목록 전체로 줄을 다시 짠다 — 자리차지가 덮은 줄은
/// 개체 아래끝으로, 어울림은 옆으로. 종전에는 줄을 개체와 무관하게 짓고 흐름을
/// 개체 높이만큼 미는 근사(`topbottom_cols`)였다 — 앞 문단 어울림 개체 옆으로 줄이 안 잘렸다(floats fl-cross-square
/// 문단 25, floats2 fl2-cross-square-right 31·fl2-same-square-text 41). 다른 개체(표·글자처럼 개체·각주 등)가 있거나
/// 자리차지 개체가 없으면 사양한다.
///
/// 글 없는 문단은 개체가 둘 이상일 때만 — 빈 앵커 줄 특례(문단 첫 줄·문단 머리 없음·그 문단에 개체 하나뿐이면 줄을
/// 내리지 않고 폭 0 조각으로 제자리)는 개체가 하나일 때만이라 둘 이상이면 앵커 줄도 개체를 피해 아래로 간다( —
/// '그림 둘이면 줄이 개체 아래로', 한/글 floats fl-same-* 앵커 줄 = 쌓인 개체 아래끝, floats2 fl2-shadow-push 9180). 개체가
/// 하나인 빈 문단은 특례를 따르는 기존 경로(X2 `generated_empty_anchor_band_extra_hu`)가 맡는다.
pub(crate) fn supports_unstored_topbottom_float_host(para: &Paragraph) -> bool {
    super::para_has_no_stored_line_segs(para) && topbottom_float_host_controls(para)
}

/// 줄 고리 계획이 자기 개체를 놓고 줄을 지을 수 있는 문단 — 저장 줄 없는 문단 또는 저장 줄 있는 표 문단(R6B). 확정 계획
/// (`inline_flow_plans`)과 함께 '계획이 줄을 가진 문단'(`owns_lines` — 조판·그리기가 자기 자리차지로 흐름을 밀지 않음)을 판별한다.
/// 저장 줄 있는 문단의 계획은 표 문단 길(`paragraph_flow`)만 만든다 — 글 문단 길은 `supports_unstored_topbottom_float_host`.
pub(crate) fn supports_topbottom_float_host(para: &Paragraph) -> bool {
    supports_unstored_topbottom_float_host(para) || supports_stored_topbottom_float_host(para)
}

/// [hwpx-cowork] 2026-11-30 K9e (A): 줄 고리 계획이 자기 자리차지 개체를 놓고 줄을 지은 문단(확정 계획과 함께 `owns_lines` — 조판·그리기가
/// 개체 높이로 흐름을 밀지 않음)의 꼴. 글 문단·표 문단(`supports_topbottom_float_host`)에 더해, 글 길(`typeset_inline_flow`)이 받는
/// 저장 줄 없는 빈 앵커 그림·도형 문단(`empty_anchor_single_float` — 본문 줄 배치의 빈 앵커 특례). 표 문단 진입의 빈 앵커 표는 그 길의 판별 그대로.
pub(crate) fn plan_owns_topbottom_lines(para: &Paragraph) -> bool {
    supports_topbottom_float_host(para)
        || (super::para_has_no_stored_line_segs(para)
            && empty_anchor_single_float(para)
            && para.controls.iter().all(|control| !matches!(control, Control::Table(_))))
}

///
/// 한/글은 저장 줄과 별개로 개체 자리·겹침 피하기를 다시 정한다(`vendor/rhwp/AGENTS.md` '저장 조판 정보의 유효성',
/// 브리프 R6B '저장 줄의 계약'). 받는 개체는 저장 줄 없는 문단과 같다. 저장 줄은 한/글 자신의 조판 증언이어야 한다(합성 줄·편집으로
/// 낡은 줄·빈 줄 상자 없음). 부른 쪽(`paragraph_flow`)은 계획의 물리 줄마다 조각 수·시작·폭이 저장 줄과 같을 때 저장 줄의 글 나눔·메트릭을
/// 쓰고 y 는 계획의 진행 y 로 둔다(`line_pieces::approve_stored_rows`).
pub(crate) fn supports_stored_topbottom_float_host(para: &Paragraph) -> bool {
    stored_float_host_lines_valid(para) && topbottom_float_host_controls(para)
}

/// [hwpx-cowork] 2026-11-30 K9e 갈래 1: 저장 줄 있는 글 문단의 자기 떠 있는 개체 host(자리차지 — `supports_stored_topbottom_float_host`,
/// 또는 어울림만 — 저장 줄 없는 `supports_square_float_host` 와 같은 개체 꼴)도 글 길(`typeset_inline_flow`)의 줄 고리 계획으로 짓는다. 한/글은
/// 저장 줄과 별개로 개체 자리·겹침 피하기를 다시 정하고 줄을 다시 나눠 저장 줄은 승인될 때만 그대로 쓴다 — 표 문단
/// 진입(`controls/object_place.rs`, R6B)과 같은 규칙. 저장 줄은 한/글 자신의 증언이어야 하고(`stored_float_host_lines_valid`) 문단 안에서
/// 쪽·단을 넘지 않아야 한다(사다리가 되돌아가면 계획 길에 부분 행 주인이 없음 — K9d 갈래 2 와 같은 경계).
pub(crate) fn supports_stored_float_host(para: &Paragraph) -> bool {
    if !stored_float_host_lines_valid(para)
        || para.line_segs.windows(2).any(|pair| pair[1].vertical_pos < pair[0].vertical_pos)
    {
        return false;
    }
    topbottom_float_host_controls(para) || square_float_host_controls(para)
}

/// [hwpx-cowork] 2026-11-30 K9e 갈래 1: 어울림만 가진 글 문단의 개체 조건 — 줄 고리가 놓는 자기 개체(`own_float_kind` 어울림, 캡션 없음)가
/// 하나 이상이고 나머지는 줄 조각 검사가 건너뛰는 글 뒤·앞 개체·구역 부호뿐. 개체 수는 세지 않는다 — 한/글은 문단
/// 안 개체를 문서 차례로 모두 놓고(겹침 피하기) 줄을 다시 나눈다. 종전 판정(`supports_picture_band_frame_controls` —
/// 옛 그림 띠 틀의 '부동 개체 하나')은 그 띠 틀의 한계라 계획 길에는 맞지 않는다(line-s2_saved_flags past-left-both_sides: 그림 둘 — 둘째
/// 그림이 첫째 아래로 밀려 7980, 줄 9900·11880 이 그 그림 양옆으로 [0..11999]·[15999..] — 한/글 2022 저장 줄).
fn square_float_host_controls(para: &Paragraph) -> bool {
    let mut square = 0usize;
    for control in &para.controls {
        match control {
            // [hwpx-cowork] 2026-12-08 줄 안 역할 하나(`line_content_control`): 구역·단 정의, 머리말·꼬리말, 쪽 번호, 폭 0 줄 항목
            // (`composer::control_is_zero_width_line_item` — mwoi74u34520c4 문단 0), 각주·미주·필드, 자동 번호·덧말·글자 겹침·숨은 설명, 글자처럼
            // 그림·도형은 첫 글자 수용·조각 채움의 글 내용이라 이 host 를 막지 않는다. 종전에는 머리말·꼬리말을 저장 줄 없는 문단에만 받았다(12-07 — 저장 줄 있는
            // housing-lease-standard-form 문단 35 가 틀 길에서 앞 문단 오차를 물려받은 일) — 한/글은 저장 줄 유무로 갈리지 않는다(fl_ctrl·fl_sec 재저장 실측).
            other if line_content_control(other) => {}
            other if skipped_by_line_pieces(other) => {}
            other => match own_float_kind(other) {
                Some(OwnFloat::Square) => square += 1,
                _ => return false,
            },
        }
    }
    square > 0 && para.text.chars().any(|c| c > '\u{001F}' && c != '\u{FFFC}')
}

/// [hwpx-cowork] 2026-11-27 개체: 저장 줄이 한/글 자신의 조판 증언인가(합성 줄·편집으로 낡은 줄·빈 줄 상자 없음) — 개체 결정(개체)과
/// 별개인 저장 줄 유효성 입력(줄 조각). 개체 진입(`object_place`)은 개체 종류만으로 문단을 받고, 이 판정이 거짓이면 줄 조각 경계로 넘긴다.
pub(crate) fn stored_float_host_lines_valid(para: &Paragraph) -> bool {
    !para.line_segs.is_empty()
        && !super::para_has_no_stored_line_segs(para)
        && !para.stored_text_partition_is_dirty()
        && !para.cell_format_vpos_dirty
        && para.line_segs.iter().all(|line| {
            line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
                && line.line_height > 0
        })
}

impl InlineFlowPlan {
    /// [hwpx-cowork] 2026-11-26 R6B: 계획의 줄을 승인된 저장 줄(`line_pieces::approve_stored_rows`)로 바꾸고 흐름 끝을 그 줄로 다시 잰다
    /// (`plan_text_rows_with_storage` 의 끝 식과 같다 — 글 상단 + 마지막 줄 끝 + 문단 아래 간격).
    pub(crate) fn adopt_stored_rows(
        &mut self,
        rows: Vec<crate::model::paragraph::LineSeg>,
        spacing_before: f64,
        spacing_after: f64,
        dpi: f64,
    ) {
        // [hwpx-cowork] 2026-11-29 K9d: 격자 틀이면 승인된 줄의 전진도 줄 간격·격자 셈 칸(G(H + S))·본체 G(H) — 저장 줄의 줄 간격 원시값(S)만 더하면
        // 마지막 줄 전진이 칸보다 짧다(x1colgrid2-resaved 2열 문단 3: 마지막 줄 4966 + 1100 + 200 → 다음 문단 6100 ↔ 한/글 7200 = 칸 2400).
        let cell = |row: &crate::model::paragraph::LineSeg| {
            self.text_line_grid.map(|grid| {
                crate::renderer::composer::line_spacing::advance(
                    grid.rule,
                    crate::renderer::typeset::paragraph::grid::LineGridLine {
                        height: row.line_height,
                        spacing: row.line_spacing,
                        baseline: row.baseline_distance,
                        ..grid.line
                    },
                )
            })
        };
        let bottom = rows
            .iter()
            .map(|row| {
                row.vertical_pos.saturating_add(
                    cell(row).map_or(row.line_height.saturating_add(row.line_spacing), |cell| cell.pitch),
                )
            })
            .max()
            .unwrap_or(0);
        let bodies: Vec<i32> = rows.iter().filter_map(|row| cell(row).map(|cell| cell.body)).collect();
        // [hwpx-cowork] 2026-11-29 K9d: 격자 틀이면 승인된 줄도 줄 위 덧붙임 grid_top_pad 을 줄 기록에 쓴다(승인 길에서도 같은 격자 셈).
        // 종전처럼 비우면 그리기가 grid_top_pad 없이 그려 기준선이 칸 가운데보다 위였다(x1colgrid2-resaved 2열 SVG 기준선 3333 ↔ 3885 = grid_top_pad 552).
        let extras: Vec<i32> = rows.iter().filter_map(|row| cell(row).map(|cell| cell.top_extra)).collect();
        self.end = self.start + spacing_before + hwpunit_to_px(bottom, dpi) + spacing_after;
        self.next_row_top = self.end;
        let rows_len = rows.len();
        self.text_rows = Some(rows);
        // [hwpx-cowork] 2026-11-28 줄 조각 K9d-p1: 승인된 저장 줄의 덧붙임은 그리기가 저장 줄에서 정한다(종전대로) — 2026-11-29 K9d: 격자 틀이면 줄 간격·격자 셈 grid_top_pad.
        self.text_line_top_extra = if extras.len() == rows_len { extras } else { Vec::new() };
        // [hwpx-cowork] 2026-11-29 K9d: 승인된 저장 줄의 본체 — 격자 틀이면 G(H), 아니면 줄 높이(비움).
        self.text_line_body = if bodies.len() == rows_len { bodies } else { Vec::new() };
    }
}

/// 자기 떠 있는 개체 host 의 개체 조건(저장 줄 유무와 무관한 몫). [hwpx-cowork] 2026-11-27 개체: 개체 결정 진입(`typeset::controls::object_place`)이
/// 문단을 받는 종류 판정으로도 쓴다.
pub(crate) fn topbottom_float_host_controls(para: &Paragraph) -> bool {
    // [hwpx-cowork] 2026-11-27 개체·줄 조각 빈 앵커 특례: 공백뿐 문단도 글 있는 문단이다 — 특례(앵커 줄 제자리)는
    // 글자가 하나도 없는 문단만. 한/글 2022 값 e4topbottom `e4-anchor-space-next`·`e4-anchor-space-front`: 공백 문단 앵커 줄 6298(표
    // 아래), 뒤 문단 8278 / `e4-anchor-empty-next`: 글 없는 앵커 줄 1980(폭 0), 뒤 문단 6298.
    let has_text = para.text.chars().any(|c| c > '\u{001F}' && c != '\u{FFFC}');
    let (mut objects, mut topbottom, mut flow_overlap) = (0usize, 0usize, false);
    for control in &para.controls {
        match control {
            // [hwpx-cowork] 2026-12-08 줄 안 역할 하나(`line_content_control`): 구역·단 정의, 머리말·꼬리말, 쪽 번호, 폭 0 줄 항목
            // (`composer::control_is_zero_width_line_item` — mwoi74u34520c4 문단 0), 각주·미주·필드, 자동 번호·덧말·글자 겹침·숨은 설명, 글자처럼
            // 그림·도형은 첫 글자 수용·조각 채움의 글 내용이라 이 host 를 막지 않는다. 종전에는 머리말·꼬리말을 저장 줄 없는 문단에만 받았다(12-07 — 저장 줄 있는
            // housing-lease-standard-form 문단 35 가 틀 길에서 앞 문단 오차를 물려받은 일) — 한/글은 저장 줄 유무로 갈리지 않는다(fl_ctrl·fl_sec 재저장 실측).
            other if line_content_control(other) => {}
            // [hwpx-cowork] 2026-11-27 개체·줄 조각 — 차수별 개체 놓기·줄 자리·가로 조각 깎기: 글 뒤·글 앞 그림·도형은 줄 조각
            // 검사에서 빠지고(줄 자리·가로 조각 깎기 — 줄을 밀지 않음) 줄 고리 뒤 차수 2 로 놓인다 — 문단을 거절할 까닭이 아니다. 그 개체는 부른
            // 쪽이 차수 2 자리에 놓는다(`object_place` — 기존 도형 소유자). 세지 않으므로 빈 앵커 줄 특례(개체 수) 판정도 그대로다.
            // 글 뒤/앞 표(장식 표)는 그 표 소유자(순차 고리 장식 표 길)가 아직 줄과 함께 놓으므로 받지 않는다(조각 2 남은 자리).
            other if skipped_by_line_pieces(other) => {}
            // [hwpx-cowork] 2026-12-01 K9e paint 쪽 띠: 쪽·종이 기준 자리차지 그림·도형은 앵커 문단 흐름과 떼어 먼저 쪽 띠로 놓는다
            // (`judge_page_bands` → `preplace_page_band`). 이 계획은 그 띠를 앞 기록으로 받아 자기 문단 기준 개체를
            // 겹침 피하기로 내리고 줄을 피하게 지을 뿐 그 개체를 놓지 않는다(`supports_page_band_host` 와 같은 꼴) —
            // 문단을 거절할 까닭이 아니다. 한/글 2022 값 paint(_resaved) c1·e1·e2: 쪽·종이 기준 사각형 0..6000, 문단 기준 그림 6000..12000,
            // host 줄 12000, 다음 문단 13980(종전 옛 길 — 흐름 끝 1980 에서 뒤 문단이 띠를 피해 6000·7980).
            other if page_band_float(other) => {}
            other => match own_float_kind(other) {
                Some(OwnFloat::TopAndBottom) => {
                    objects += 1;
                    topbottom += 1;
                    // 문단 기준 + 본문 제한 + 겹침 허용까지 켜지면 특례 밖(본문 제한 끔은 특례 조건 그대로).
                    flow_overlap |= super::page_placement_list::control_common(other)
                        .is_some_and(|common| common.flow_with_text && common.allow_overlap);
                }
                Some(OwnFloat::Square) => objects += 1,
                None => return false,
            },
        }
    }
    // 빈 앵커 줄 특례는 막는 개체가 '본문 제한 + 겹침 허용' 둘 다 켜진 것이 아닐 때만이다 — 개체 하나여도 둘 다 켜졌으면
    // 앵커 줄이 개체 아래로 간다( 실측 '겹침 허용을 켜면 줄 16980', R4P2 colfill cf-empty-allow: 앵커 줄 11980·뒤 13960).
    topbottom > 0 && (has_text || objects >= 2 || (objects == 1 && flow_overlap))
}

/// [hwpx-cowork] 2026-12-01 K9e: 쪽·종이 기준 자리차지 그림·도형(캡션 없음, 크기 있음) — 쪽 띠로 먼저 놓이는 개체
/// (`supports_page_band_host` 의 `page_band_common` 과 같은 꼴).
fn page_band_float(control: &Control) -> bool {
    use crate::model::shape::{TextWrap, VertRelTo};
    let common = match control {
        Control::Picture(picture) if picture.caption.is_none() => &picture.common,
        Control::Shape(shape) if super::composer::shape_caption_for_layout(shape).is_none() => shape.common(),
        Control::Equation(equation) => &equation.common,
        _ => return false,
    };
    !common.treat_as_char
        && common.text_wrap == TextWrap::TopAndBottom
        && matches!(common.vert_rel_to, VertRelTo::Page | VertRelTo::Paper)
        && common.width > 0
        && common.height > 0
}

/// [hwpx-cowork] 2026-11-27 개체 조각 2b-1 : 글자가 하나도 없고(개체 자리표뿐 — 공백도 글자)
/// 줄 고리가 놓는 자기 개체가 자리차지 하나뿐인 문단 — 빈 앵커 줄 특례의 후보. 특례 여부(머리 없음·호환 비트·겹침 허용)는 줄 조각 판정이 정한다.
pub(crate) fn empty_anchor_single_float(para: &Paragraph) -> bool {
    if !para.text.chars().all(|c| c == '\u{FFFC}') {
        return false;
    }
    let mut topbottom = 0usize;
    for control in &para.controls {
        if super::page_placement_list::control_common(control).is_none() {
            continue;
        }
        match own_float_kind(control) {
            Some(OwnFloat::TopAndBottom) => topbottom += 1,
            _ => return false,
        }
    }
    topbottom == 1
}

/// [hwpx-cowork] 2026-11-30 K9e 갈래 1: 단의 항목 끝에서 바로 앞 통 문단(`FullParagraph`) — 그 문단의 글 뒤·앞 그림·도형 항목(`skipped_by_line_pieces`
/// — 흐름을 밀지 않는 개체)은 건너뛴다. 진행 y 는 앞 문단 수용 뒤 흐름 하나라 그 개체 항목이 앞 문단의 꼬리 트림
/// (`vpos_pending_flow_trim_px`)을 끊지 않는다. 종전에는 마지막 항목만 보아 글 앞 사각형 문단 뒤에서 트림을 잃었다(mwypiy87c06962 문단 4 → 5: −692).
pub(crate) fn previous_full_paragraph(
    items: &[crate::renderer::pagination::PageItem],
    paragraphs: &[Paragraph],
) -> Option<usize> {
    use crate::renderer::pagination::PageItem;
    let mut layered_owner: Option<usize> = None;
    for item in items.iter().rev() {
        match item {
            PageItem::Shape { para_index, control_index }
                if paragraphs
                    .get(*para_index)
                    .and_then(|para| para.controls.get(*control_index))
                    .is_some_and(skipped_by_line_pieces)
                    && layered_owner.is_none_or(|owner| owner == *para_index) =>
            {
                layered_owner = Some(*para_index);
            }
            PageItem::FullParagraph { para_index } if layered_owner.is_none_or(|owner| owner == *para_index) => {
                return Some(*para_index);
            }
            _ => return None,
        }
    }
    None
}

/// [hwpx-cowork] 2026-12-08 첫 줄 한/글 차례 정리 — 조판 부호의 줄 안 역할을 정하는 하나의 판정(종전에는 허용 목록 A~K 가 저마다 다른 부호를
/// 받았다 — `artifacts/firstline-ref-20261208/.
/// 줄 자리·가로 조각 깎기는 쪽 배치 목록의 기록(차수별 개체 놓기가 놓은 글자처럼 아닌 표·그림·도형)만 기록과 줄 상자 겹침으로 줄 상자와 대조하고(글자처럼·글 뒤·글 앞은
/// 빼고), 그 밖의 부호(구역·단 정의, 머리말·꼬리말, 쪽 번호 위치·제어, 각주·미주 표지, 필드·누름틀·하이퍼링크, 자동 번호·새 번호, 책갈피·
/// 찾아보기 표식, 감추기, 숨은 설명, 덧말·글자 겹침, 글자처럼 그림·도형·수식·양식)는 첫 글자 수용·조각 채움이 줄에 싣는 글 내용이다 — 개체 host 의 첫 줄
/// 판정을 막을 까닭이 없다(종전 K9e `line_inline_code` — 각주·미주·필드만 — 를 넓힌 것: cell_s2_modes 문단 50·56·62). 각주·미주 등록은 줄
/// 짓기가 하지 않고 문단 뒤 조판 부호 차례(`register_body_footnote`)나 표 위에 확정한 앞 줄의 등록(`object_place`)이 한다.
/// **저장 줄 유무로 이 역할이 바뀌지 않는다**: 한/글 2022 줄 기록 fl_ctrl(21 부호 × 글만·든 표·나뉘는 표 63사례)·
/// fl_sec(구역 첫 문단 7사례)·splithost_band·splithost_overflow 와 그 문서를 한/글이 다시 저장한 사본(저장 줄 있음)의 줄·개체·쪽이 같다
/// (`artifacts/firstline-ref-20261208/probe/한/글` ↔ `ref-stored`, 다른 것은 숨은 설명 문단 글 위치 8 — 자리는 같음).
/// 글자처럼 표는 줄 안 상자를 따로 짓는 길(TAC 표 문단)이 맡아 빼고, 모르는 부호도 뺀다.
pub(crate) fn line_content_control(control: &Control) -> bool {
    match control {
        Control::Table(_) | Control::Unknown(_) => false,
        Control::Picture(picture) => picture.common.treat_as_char,
        Control::Shape(shape) => shape.common().treat_as_char,
        Control::Equation(equation) => equation.common.treat_as_char,
        Control::Form(form) => form.common.treat_as_char,
        _ => true,
    }
}

/// [hwpx-cowork] 2026-11-27 줄 조각: 줄 조각 검사가 건너뛰는 떠 있는 그림·도형 — 글 뒤
///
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

/// 자기 떠 있는 개체 host — 어울림만 있는 문단 또는 앵커 줄을 덮는 자리차지가 있는 문단(R4P2), 쪽·종이 기준
/// 자리차지 개체만 가진 글 문단(R4P3).
pub(crate) fn supports_float_host(para: &Paragraph) -> bool {
    supports_square_float_host(para)
        || supports_unstored_topbottom_float_host(para)
        || supports_page_band_host(para)
}

/// [hwpx-cowork] 2026-11-26 R4P3: 쪽·종이 기준 자리차지 개체(앵커 문단 흐름과 떼어 먼저 놓임)만 가진 글
/// 문단(저장 줄 없음). 개체는 쪽 띠(`page_anchored_bands`)로 먼저 놓이고, 이 문단의 줄은 그 띠를 줄마다 피한다(
/// 띠에 걸린 줄은 개체 아래끝으로). 한/글 2022 값 r4p3reflow rf-anchor-lines: 앵커 문단 줄 1980·3960 제자리, 셋째 줄부터
/// 띠(6000..12000) 아래 12000. 개체는 줄 짓기 계획이 놓지 않는다(띠·개체 항목은 판정·개체를 놓는 자리가 맡음).
pub(crate) fn supports_page_band_host(para: &Paragraph) -> bool {
    use crate::model::shape::{TextWrap, VertRelTo};
    if !super::para_has_no_stored_line_segs(para) || para.text.trim().is_empty() {
        return false;
    }
    let mut bands = 0usize;
    for control in &para.controls {
        match control {
            // [hwpx-cowork] 2026-12-08 줄 안 역할 하나(`line_content_control` — 종전 구역·단·머리말·꼬리말·쪽 번호·폭 0 줄 항목·각주·필드 목록을 넓힘).
            other if line_content_control(other) => {}
            Control::Picture(picture)
                if picture.caption.is_none() && page_band_common(&picture.common) =>
            {
                bands += 1
            }
            Control::Shape(shape)
                if super::composer::shape_caption_for_layout(shape).is_none()
                    && page_band_common(shape.common()) =>
            {
                bands += 1
            }
            Control::Equation(equation) if page_band_common(&equation.common) => bands += 1,
            _ => return false,
        }
    }
    fn page_band_common(common: &crate::model::shape::CommonObjAttr) -> bool {
        !common.treat_as_char
            && common.text_wrap == TextWrap::TopAndBottom
            && matches!(common.vert_rel_to, VertRelTo::Page | VertRelTo::Paper)
            && common.width > 0
            && common.height > 0
    }
    bands > 0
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
        horizontal: px_to_hwpunit(column.x.min(container.x), dpi)
            ..px_to_hwpunit((column.x + column.width).max(container.x + container.width), dpi),
        vertical: occupied.vertical.clone(),
        policy: super::layout_frame::FrameExclusionPolicy::BothSides,
    })
}

/// [hwpx-cowork] 2026-11-27 개체: 자기 떠 있는 개체 host 계획이 개체 때문에 계획을 내지 못한 까닭 — 본문 제한 개체가
///
/// 계획은 `Option` 만 돌려주므로 한 번 짓는 동안의 까닭을 여기 둔다(짓기 전에 `take_float_host_miss` 로 비운다).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct FloatHostMiss {
    pub(crate) control: usize,
}

thread_local! {
    static FLOAT_HOST_MISS: std::cell::Cell<Option<FloatHostMiss>> = const { std::cell::Cell::new(None) };
}

/// 마지막 계획 짓기의 개체 까닭을 꺼낸다(꺼내면 비운다).
pub(crate) fn take_float_host_miss() -> Option<FloatHostMiss> {
    FLOAT_HOST_MISS.with(|cell| cell.take())
}

/// 자기 떠 있는 개체 host 의 줄 짓기 계획. 개체는 문서 차례로 쪽 배치 목록(사본)에 놓고(문서 위치 차례,
/// 겹침 피하기), 놓은 자리로 줄을 다시 나눈다. 등록(`register_side_wrap_picture`)이 같은 목록·같은 차례로
/// 같은 자리를 다시 내어 배치에 넘긴다.
pub(crate) fn plan_float_host_with_storage<S: crate::storage::Storage>(
    para: &Paragraph,
    para_index: usize,
    styles: &ResolvedStyleSet,
    tables: &[MeasuredTable],
    placement: &ObjectPlacementFrame<'_>,
    preceding: &[FrameExclusion],
    placed: &super::page_placement_list::PagePlacementList,
    stored_host: bool,
    left_behind: &[usize],
    empty_anchor_host: bool,
    limit_extension_hu: i32,
    line_grid: i32,
    storage: &S,
) -> Result<Option<InlineFlowPlan>, S::Error> {
    // [hwpx-cowork] 2026-11-26 R6B: 저장 줄 있는 표 문단(`stored_host`)도 같은 줄 고리 — 줄은 부른 쪽이 저장 줄과 견준다.
    // [hwpx-cowork] 2026-11-27 개체 조각 2b-1: 표 문단 진입은 빈 앵커 + 개체 하나도(`empty_anchor_single_float`).
    let empty_anchor = empty_anchor_host && empty_anchor_single_float(para);
    let topbottom_host = supports_unstored_topbottom_float_host(para)
        || (stored_host && supports_stored_topbottom_float_host(para))
        || empty_anchor;
    // [hwpx-cowork] 2026-11-26 R4P3: 쪽·종이 기준 자리차지만 가진 글 문단 — 개체는 놓지 않고(쪽 띠가 이미 배제에 있음) 줄만 짓는다.
    let page_band_host = supports_page_band_host(para);
    // [hwpx-cowork] 2026-11-30 K9e 갈래 1: 저장 줄 있는 어울림 개체 host(`supports_stored_float_host`)도 같은 줄 고리 — 개체를 놓고
    // 줄을 다시 나눈다(저장 줄 승인은 부른 쪽). 종전에는 저장 줄 없는 어울림 host 만 받아(`supports_square_float_host`)
    // 이 문단의 계획이 없음(`line.inline.no_plan`)으로 옛 길에 갔다(floats2_resaved 문단 30 — 저장 줄 3개 + 오른쪽 어울림 그림).
    let stored_square_host = stored_host && !topbottom_host && supports_stored_float_host(para);
    if !topbottom_host && !page_band_host && !supports_square_float_host(para) && !stored_square_host {
        return Ok(None);
    }
    let mut exclusions = storage.collect(preceding.iter().cloned())?;
    // [hwpx-cowork] 2026-11-25 R4A: 자기 어울림 개체도 쪽 배치 목록의 겹침 피하기(문서 순서로 앞인 같은 쪽
    // 개체, 앞 문단 것 포함)로 내린 자리로 줄을 자른다. 등록(`register_side_wrap_picture`)이 같은 목록·같은 차례로
    // 같은 자리를 다시 내어 배치에 넘긴다(한/글 2022 floats2 fl2-cross-square-pic: B 13980, 문단2 글 7920 x 15000).
    let mut list = crate::storage::try_clone(placed, storage)?;
    // 들어감 검사 한계: 단 아래끝(쪽 절대 HU).
    let limit = px_to_hwpunit(placement.column.y + placement.column.height, placement.dpi);
    let mut own = Vec::new();
    // [hwpx-cowork] 2026-11-26 R5B: 계획이 놓은 표의 배치 기록(개체 크기·자리 x·y) — 그리기는 이 자리를 읽기만 한다(`FloatingTable`).
    let mut table_boxes = Vec::new();
    // [hwpx-cowork] 2026-11-26 R4P2: 이 계획은 줄을 먼저 짓고(지금
    // 목록으로), 그 줄에 앵커가 든 문단 기준 개체를 놓은 뒤(y = 문단 위 + 줄 오프셋 + 세로 오프셋)
    // 줄을 다시 나눈다. 앵커가 셋째 줄에 든 개체는 셋째 줄 위에 놓이고 앞 두 줄은 그대로다(한/글 2022 값 colfill
    // cf-tb-mid·cf-sq-mid: 그림 5940, 줄 1980·3960 전폭). 첫 줄 앵커는 문단 위(종전과 같음).
    let mut rows: Option<Vec<crate::model::paragraph::LineSeg>> = None;
    // [hwpx-cowork] 2026-11-27 줄 조각–(2-b): 자기 자리차지 개체가 낸 배제의 순번(`exclusions` 안) — 빈 앵커 특례 개체를 줄 채움에 알린다.
    let mut own_band_exclusions: Vec<(usize, usize)> = Vec::new();
    let mut first_line_push: Option<i32> = None;
    for (index, control) in para.controls.iter().enumerate() {
        let Some(kind) = own_float_kind(control) else {
            continue;
        };
        // [hwpx-cowork] 2026-11-27 개체: 되감기가 회수하지 않고 앞 단에 남긴 개체는 이 단 계획이 놓지 않는다.
        if left_behind.contains(&index) {
            continue;
        }
        if rows.is_none() {
            rows = Some(
                float_host_rows_with_storage(
                    para, styles, placement, &exclusions,
                    topbottom_host || stored_square_host || lone_square_equation(para), storage,
                )?
                    .unwrap_or_default(),
            );
            // [hwpx-cowork] 2026-11-28 줄 조각(2-b 고침): 첫 줄이 앞 기록(앞 문단 개체 띠)에 밀린 몫은 **이 문단 개체를 놓기 전에**
            // 지은 첫 줄에서 한 번만 잰다 — 줄을 먼저 짓고 그 줄 자리에 이 줄의 개체들을 놓은 뒤
            // 다시 나눈다. 다시 나눈 줄(자기 앞 개체 띠에 밀린 줄)을 같은 줄의 뒤 개체 자리에 쓰면 개체끼리 쌓인다
            // (object-i-a colfill fl-same-one-overlap: 둘째 그림 19898 ↔ 한/글 11900).
            // 미실측: 줄 자리는 틀 위끝(문단 글 위 = 문단 위 + 앞 간격) 기준이라 이 몫은 '밀린 줄 y − 앞 간격'만큼 문단 위에 더해진다 —
            // 개체 자리의 줄 오프셋 기준이 글 위인지 문단 위인지는 앞 간격이 있는 문단에서 재지 않았다(r8fix·mwtaqv 는 앞 간격 0).
            if first_line_push.is_none() {
                first_line_push = Some(rows.as_deref().and_then(|r| r.first()).map_or(0, |row| row.vertical_pos.max(0)));
            }
        }
        let anchor_offset = anchor_line_offset_hu(para, index, rows.as_deref().unwrap_or_default(), storage)?;
        // [hwpx-cowork] 2026-12-22 ups093b: 첫 줄이 아닌 줄에 앵커한 개체의 원점은 그 줄 자리다 — 줄은 문단 앞 간격 아래에서 시작하므로 그
        // 간격도 든다(첫 줄 앵커는 앞 간격 전 문단 위 그대로). 한/글 2022 issue10183 문단 2(앞 간격 1000): 다섯째 줄 32857, 표 34342 =
        // 32857 + 1345 + 140, 그 줄은 표 위에 남는다. 종전 33338 은 그 줄을 표 아래로 밀어 뒤 표가 다음 쪽으로 갔다.
        let anchor_lead = if anchor_offset > 0 {
            styles
                .para_styles
                .get(para.para_shape_id as usize)
                .map_or(0, |style| px_to_hwpunit(style.spacing_before.max(0.0), placement.dpi))
        } else {
            0
        };
        let line_offset = first_line_push.unwrap_or(0) + anchor_offset + anchor_lead;
        let anchored = ObjectPlacementFrame {
            paragraph_y: placement.paragraph_y + hwpunit_to_px(line_offset, placement.dpi),
            ..*placement
        };
        let occupied = |frame: &ObjectPlacementFrame<'_>| match control {
            Control::Picture(picture) => frame.picture_occupied(picture, para, index, styles),
            Control::Shape(shape) => frame.shape_occupied(shape),
            Control::Equation(equation) => frame.equation_occupied(equation),
            Control::Table(table) => {
                own_table_occupied(frame, table, tables.iter().find(|m| {
                    m.para_index == para_index && m.control_index == index
                }))
            }
            _ => None,
        };
        let Some(natural) = occupied(&anchored) else {
            continue;
        };
        // 배치가 다시 재는 자리(문단 위 + 오프셋) — 계획 자리와의 차이를 넘긴다.
        let para_top = if line_offset == 0 {
            natural.vertical.start
        } else {
            occupied(placement).map_or(natural.vertical.start, |box_| box_.vertical.start)
        };
        let Some(common) = super::page_placement_list::control_common(control) else {
            continue;
        };
        // [hwpx-cowork] 2026-12-22 ups093: 문단 기준 어울림 그림·도형도 본문 제한이면 들어감 검사(들어감 검사)를 받는다 — 안 들어가면 글줄은
        // 이 쪽에 전폭으로 두고 개체만 다음 쪽 맨 위로 간다. 한/글 2022 개체 기록(upstream 시험 문서 2,361개): 앵커 줄보다 뒤 쪽에 놓인
        // 문단 기준 어울림 그림 28개가 모두 다음 쪽 위끝에 있고 글줄은 앞 쪽에 남았다. 종전에는 문단째 다음 쪽으로 옮겨 간장 기증자
        // 보고서 문단 1355(글 두 줄 56427·58427, 그림 25554 — 다음 쪽 510) 뒤가 끝까지 한 쪽씩 밀렸다.
        // [hwpx-cowork] 2026-12-22: 저장 줄 유무로 가르지 않는다 — 저장 줄 없는 어울림 host 도 같은 들어감 검사 이다. 빠져 있어 문단째 다음 쪽으로 갔다
        // (한/글 2022 regression-20261104 W pic SQUARE straddle 원본: 앵커 줄 54290·뒤 문단 56270 은 이 쪽, 그림만 다음 쪽 맨 위).
        let queued_square_object = matches!(kind, OwnFloat::Square)
            && common.vert_rel_to == crate::model::shape::VertRelTo::Para
            && matches!(control, Control::Picture(_) | Control::Shape(_) | Control::Equation(_));
        // [hwpx-cowork] 2026-11-30 K9eA rewind (b): 들어감 검사를 통과한 본문 제한 그림은 원래 자리(본문 안으로 끌어올리지
        // 않음)에 놓는다 — 늘린 한계 안이면 아래 여백까지 그 자리(한/글 2022 값 compatlimith picture-edge-0-2000: 그림
        // 61400..69400, 앵커 줄 59400 그대로). 끌어올린 자리에 놓으면 앵커 줄이 그 그림 아래로 밀려 문단이 다음 쪽으로 갔다(k9ea-3).
        let natural = match control {
            Control::Picture(picture) if (topbottom_host || queued_square_object) && common.flow_with_text => anchored
                .picture_occupied_natural(picture, para, index, styles)
                .unwrap_or(natural),
            _ => natural,
        };
        // [hwpx-cowork] 2026-11-27 개체: 들어감 검사는 본문 제한 개체만 — 제한 끔은 넘쳐도 그 자리.
        if (topbottom_host || queued_square_object) && common.flow_with_text {
            //
            // 않는다 — 다음 쪽 대기열·다시 조판은 기존 경로(·#8660,).
            // [hwpx-cowork] 2026-11-30 rewind (b) — 들어감 검사: 그림은 원래 자리(끌어올리기 전)로 잰다(`picture_occupied_natural`).
            // [hwpx-cowork] 2026-11-30 K9e (A)·개체: 본문 제한 개체의 한계는 단 아래끝 + 늘림 몫(호환 extendVertLimitToPageMargins — 아래
            // 여백, 옛 길 #8660 판정과 같은 값 `object_limit_extension_hu`). 종전(k11b-3)은 늘림이 계획 입력에 없어 그 문서만 끌어올린 자리로 쟀다.
            let object_limit = limit.saturating_add(limit_extension_hu.max(0));
            let check = natural.clone();
            let candidate = super::page_placement_list::PlacementCandidate::from_common(
                para_index,
                index,
                common,
                check.horizontal.clone(),
                check.vertical.clone(),
            );
            let top = list.push_below_earlier(&candidate, styles.flow_options.require_both_overlap);
            let height = check.vertical.end - check.vertical.start;
            if top.saturating_add(height) > object_limit {
                // [hwpx-cowork] 2026-11-26 R5B: 앞 개체에 밀린 표의 들어감 검사는 온전한 차지 높이로 한다 — 안 들어가면
                //
                // floats2 fl2-push-table-none·-cell·order ord-rect-table-push·ord-pic-table-cell-big: 표 다음 쪽 0, 앵커 줄은 앞 그림
                // 아래 59500( 표 갈래 — 종전 `deferred_float::pushed_by_order_one_sibling` + `order.rs pushes_later_table`).
                //
                let column_hu = px_to_hwpunit(placement.column.height, placement.dpi);
                //
                // 넣지 않고 다음 쪽 맨 위 대기열로(표의 밀린 갈래와 같은 꼴 — 글줄은 이 쪽에 그대로). 종전에는 계획을 버리고 옛 길
                // (`object.inline.float_over_budget` → #8660 경로)이 끌어올린 자리로 이 쪽에 그렸다(본문 밖). 한 단보다 큰 개체는 옛 길 그대로.
                let object_queue = matches!(control, Control::Picture(_) | Control::Shape(_) | Control::Equation(_));
                if ((matches!(control, Control::Table(_)) && top > check.vertical.start) || object_queue)
                    && height <= column_hu
                {
                    storage.push(
                        &mut own,
                        OwnFloatPlacement {
                            control: index,
                            occupied: natural,
                            dy_hu: 0,
                            deferred: true,
                        },
                    )?;
                    continue;
                }
                FLOAT_HOST_MISS.with(|cell| cell.set(Some(FloatHostMiss { control: index })));
                return Ok(None);
            }
        }
        // [hwpx-cowork] 2026-11-30 K9e: 들어감 검사를 통과한 본문 제한 개체는 밀린 자리 그대로 쪽 목록에 든다 — 검사와
        // 같은 한계(늘림 포함)로 놓는다. 종전에는 늘리지 않은 단 아래끝을 넘겨, 늘린 한계 안에 밀려 든 개체를 자연 자리(앞 개체와 겹침)로
        // 되돌렸다(compatlimith forward-picture-0 문단 295: 그림 B 61480..69480 ≤ 70014 ↔ 엔진 51480 — 한/글은 둘 다 밀린 자리 그대로 받고, 앵커 줄
        // 69480 이 넘쳐 문단째 다음 쪽으로).
        let fit_limit = if (topbottom_host || queued_square_object) && common.flow_with_text {
            limit.saturating_add(limit_extension_hu.max(0))
        } else {
            limit
        };
        let (line, _) = list.place_fitting_with_storage(
            para_index,
            index,
            common,
            natural,
            true,
            styles.flow_options.require_both_overlap,
            fit_limit,
            storage,
        )?;
        storage.push(
            &mut own,
            OwnFloatPlacement {
                control: index,
                occupied: line.clone(),
                dy_hu: line.vertical.start - para_top,
                deferred: false,
            },
        )?;
        if let Control::Table(table) = control {
            // 표 본체 원점 = 차지 상자(바깥 여백 포함) 왼쪽 위 + 바깥 여백(쪽 절대 px — `relative_to` 가 단 상대로 옮김).
            let dpi = placement.dpi;
            let left = hwpunit_to_px(line.horizontal.start, dpi)
                + hwpunit_to_px(i32::from(table.outer_margin_left), dpi);
            let top = hwpunit_to_px(line.vertical.start, dpi)
                + hwpunit_to_px(i32::from(table.outer_margin_top), dpi);
            storage.push(
                &mut table_boxes,
                InlineFlowBox {
                    content: InlineFlowContent::FloatingTable {
                        control: index,
                        resolved_position: Some((left, top)),
                    },
                    x: left,
                    y: top,
                    width: hwpunit_to_px(line.horizontal.end - line.horizontal.start, dpi),
                    height: hwpunit_to_px(line.vertical.end - line.vertical.start, dpi),
                    baseline: 0.0,
                },
            )?;
        }
        let line = match kind {
            OwnFloat::Square => Some(line),
            OwnFloat::TopAndBottom => {
                topbottom_line_band(&line, placement.column, placement.container, placement.dpi)
            }
        };
        // [hwpx-cowork] 2026-11-27 개체 조각 2b-1 + 줄 조각 2-b C 갈래 병합: 빈 앵커 줄 특례의 판정은 하나 —
        // 자기 자리차지 띠는 이 문단 줄 배제에도 넣고(쪽 배치 목록과 같은 기록), 특례 개체의 배제 순번을 틀에 넘겨 줄 채움이 그 기록에서
        // 앵커 줄을 줄 상자 위끝 폭 0 으로 확정한다(`LayoutFrame::try_carve` → `line_pieces::carve_line`). 띠를 빼는 방식(개체 첫 판)은 앵커
        // 줄을 제자리에 두되 폭을 전폭으로 내어 한/글 저장 줄(폭 0)과 갈린다(저장 줄 승인 `approve_stored_rows` 가 조각 폭으로 견줌 — 빌드 전 판단) — 같은 뜻
        // (표 문단 진입이 받은 빈 앵커 개체 하나 문단을 계획이 짓고, 특례면 앵커 줄을 밀지 않는다)을 의 폭 0 으로 낸다.
        if let Some(line) = line {
            if matches!(kind, OwnFloat::TopAndBottom) {
                own_band_exclusions.push((index, exclusions.len()));
            }
            storage.push(&mut exclusions, line)?;
            // 다음 개체의 앵커 줄은 다시 나눈 줄에서 찾는다.
            rows = None;
        }
    }
    // [hwpx-cowork] 2026-11-27 줄 조각–(2-b): 빈 앵커 특례 개체(본문 목록) — 그 개체의 배제가 첫 줄을 막아 최소 폭 미달이면 줄 채움
    // (`LayoutFrame::try_carve` → `line_pieces::carve_line`)이 줄 상자 위끝에 폭 0 조각으로 확정한다(개체 아래로 밀지 않음). 다른 부호 11
    // 개체가 있으면 함수가 거짓이므로 많아야 하나다. 개체 `empty_anchor_single_float`(줄 고리 진입)과 같은 문단이 여기로 온다.
    let empty_anchor_exclusion = own_band_exclusions
        .iter()
        .find(|(control, _)| {
            crate::renderer::line_pieces::empty_anchor_line_stays(
                para,
                Some(*control),
                styles,
                crate::renderer::line_pieces::AnchorList::Other,
            )
        })
        .map(|(_, exclusion)| *exclusion);
    let plan = plan_text_rows_with_storage(
        para,
        styles,
        placement,
        &exclusions,
        // [hwpx-cowork] 2026-11-30 K9e 갈래 1: 저장 줄 있는 어울림 host 는 개체가 여럿일 수 있어 떠 있는 개체 host 채움(개체 수 무관).
        // [hwpx-cowork] 2026-12-22: 어울림 수식 host 도(그림 띠 틀 `supports_picture_band_frame_controls` 는 수식을 받지 않는다).
        topbottom_host || page_band_host || stored_square_host || lone_square_equation(para),
        empty_anchor_exclusion,
        line_grid,
        storage,
    )?;
    Ok(plan.map(|mut plan| {
        plan.own_floats = own;
        plan.boxes = table_boxes;
        plan
    }))
}

/// [hwpx-cowork] 2026-11-26 R6B: 줄 고리 밖(종전 표 문단 길)에서도 같은 표 차지 상자를 쓴다(쪼개는 표의 자연 자리 — 겹침 피하기 판정).
pub(crate) fn table_occupied(
    frame: &ObjectPlacementFrame<'_>,
    table: &crate::model::table::Table,
    measured: Option<&MeasuredTable>,
) -> Option<FrameExclusion> {
    own_table_occupied(frame, table, measured)
}

/// [hwpx-cowork] 2026-11-26 R5B: 문단 기준 자리차지 표의 차지 상자(측정한 표 높이 + 바깥 여백, 쪽 절대 HU).
/// 자리식은 그림·도형과 같은 `ObjectPlacementFrame::position`(세로 오프셋 포함)이고, 높이는 행 측정 결과(`MeasuredTable`)다.
fn own_table_occupied(
    frame: &ObjectPlacementFrame<'_>,
    table: &crate::model::table::Table,
    measured: Option<&MeasuredTable>,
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
    let width = hwpunit_to_px(table.flow_width_hu() as i32, dpi)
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
        horizontal: left..left.saturating_add(round_hu(width)),
        vertical: top..top.saturating_add(round_hu(height)),
        policy: super::layout_frame::FrameExclusionPolicy::BothSides,
    })
}

/// [hwpx-cowork] 2026-11-26 R4P2: 자기 떠 있는 개체 host 의 줄(쪽 배치 목록의 배제로 지은 그 문단 줄 — 앵커 줄 찾기용).
fn float_host_rows_with_storage<S: crate::storage::Storage>(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    placement: &ObjectPlacementFrame<'_>,
    preceding: &[FrameExclusion],
    float_host: bool,
    storage: &S,
) -> Result<Option<Vec<crate::model::paragraph::LineSeg>>, S::Error> {
    use super::composer::ParagraphBox;
    let Some(style) = styles.para_styles.get(para.para_shape_id as usize) else {
        return Ok(None);
    };
    let mut exclusions = storage.collect(preceding.iter().cloned())?;
    let dx = px_to_hwpunit(placement.column.x, placement.dpi);
    let dy = px_to_hwpunit(placement.paragraph_y + style.spacing_before, placement.dpi);
    for e in &mut exclusions {
        e.horizontal = e.horizontal.start.saturating_sub(dx)..e.horizontal.end.saturating_sub(dx);
        e.vertical = e.vertical.start.saturating_sub(dy)..e.vertical.end.saturating_sub(dy);
    }
    let paragraph_box =
        ParagraphBox::body_for_style(placement.column.width, Some(style), placement.dpi);
    if !paragraph_box.is_usable() {
        return Ok(None);
    }
    let mut frame = paragraph_box.frame_with(0, exclusions);
    if styles.flow_options.min_column_1mm {
        frame.minimum_width = 283;
    }
    if float_host {
        super::composer::build_line::fill_float_host(para, &mut frame, styles, placement.dpi, storage) // [hwpx-cowork] 2026-11-28 줄 조각 K8: 줄 짓기 들머리(`build_line`)로 — 결과 그대로
    } else {
        super::composer::build_line::fill_frame(para, &mut frame, styles, placement.dpi, storage) // [hwpx-cowork] 2026-11-28 줄 조각 K8: 줄 짓기 들머리(`build_line`)로 — 결과 그대로
    }
}

/// [hwpx-cowork] 2026-11-26 R4P2: 개체 앵커가 든 줄의 첫 줄 기준 세로 자리(HU) — 문단 기준 개체 자리에 더하는
/// '줄 오프셋'의 줄 차이 몫. 첫 줄(또는 찾지 못함)이면 0. 첫 줄이 앞 기록에 밀린 몫은 부르는 쪽이 이 문단 개체를 놓기 전의 첫 줄로
/// 한 번 더한다(`first_line_push` — 2026-11-28 줄 조각 2-b 고침: 0d1fc8db55 는 여기서 다시 나눈 줄의 절대 자리를 써 같은 줄 개체가 쌓였다).
/// 미실측: 앞 간격이 있는 문단에서 밀린 첫 줄의 앞 간격 몫(줄 자리는 글 위 기준) —
pub(crate) fn anchor_line_offset_hu<S: crate::storage::Storage>(
    para: &Paragraph,
    control_index: usize,
    rows: &[crate::model::paragraph::LineSeg],
    storage: &S,
) -> Result<i32, S::Error> {
    if rows.len() < 2 {
        return Ok(0);
    }
    let line = super::composer::control_slot_line_index_with_starts_with_storage(
        para,
        control_index,
        rows.iter().map(|row| row.text_start),
        storage,
    )?;
    Ok(match line {
        Some(k) if k > 0 => (rows[k].vertical_pos - rows[0].vertical_pos).max(0),
        _ => 0,
    })
}

/// [hwpx-cowork] 2026-11-30 K9e (B): 개체를 다른 자리(표 조각 표 조각·순차 고리의 형제 개체)가 이미 쪽 배치 목록에 놓은 문단의 글줄만 짓는다 —
/// 줄 고리의 줄 짓기·줄 조각(쪽 배치 목록의 표 조각·그림 기록을 모두 피함)·줄 전진. 문단의 개체는
/// 놓지 않는다(조판 부호 자리는 줄 짓기의 개체 자리표로만). 흐름 끝 = 마지막 줄 기록 끝 + 문단 아래 간격 한 번(`plan.end`).
/// 표 host 문단의 host 줄 y 가 '그 쪽의 자기 개체를 모두 놓은 아래'가 되는 것은 쪽 배치 목록의 기록이 줄을 미는 결과다(B-diagnosis ①②).
pub(crate) fn plan_host_text_rows_with_storage<S: crate::storage::Storage>(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    placement: &ObjectPlacementFrame<'_>,
    preceding: &[FrameExclusion],
    line_grid: i32,
    storage: &S,
) -> Result<Option<InlineFlowPlan>, S::Error> {
    plan_text_rows_with_storage(para, styles, placement, preceding, true, None, line_grid, storage)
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

/// 앞 개체와 자기 개체의 배제 영역을 받은 현재 물리 frame 에서 본문 줄을 한 번 짠다.
fn plan_text_rows_with_storage<S: crate::storage::Storage>(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    placement: &ObjectPlacementFrame<'_>,
    preceding: &[FrameExclusion],
    float_host: bool,
    empty_anchor_exclusion: Option<usize>,
    line_grid: i32,
    storage: &S,
) -> Result<Option<InlineFlowPlan>, S::Error> {
    use super::composer::{build_line, ParagraphBox}; // [hwpx-cowork] 2026-11-28 줄 조각 K8: 줄 짓기 들머리(`build_line`)로 — 결과 그대로
    // [hwpx-cowork] 2026-11-26 R4P2: 자리차지 개체 host 는 같은 채움을 그 문단을 받는 목적으로 부른다.
    let layout = |para: &Paragraph, frame: &mut super::layout_frame::LayoutFrame| {
        if float_host {
            super::composer::build_line::fill_float_host(para, frame, styles, placement.dpi, storage) // [hwpx-cowork] 2026-11-28 줄 조각 K8: 줄 짓기 들머리(`build_line`)로 — 결과 그대로
        } else {
            build_line::fill_frame(para, frame, styles, placement.dpi, storage) // [hwpx-cowork] 2026-11-28 줄 조각 K8: 줄 짓기 들머리(`build_line`)로 — 결과 그대로
        }
    };
    let Some(style) = styles.para_styles.get(para.para_shape_id as usize) else {
        return Ok(None);
    };
    // [hwpx-cowork] R8T 대기열 2026-11-27 R8T16: 번호(글 있는 문단)·개요 문단도 받는다 — 줄 상자는 보통 문단과 같은
    // [왼쪽 여백, 단 폭 − 오른쪽 여백] 에서 배제 상자를 깎는다(번호·들여쓰기는 줄 안). 한/글 2022 줄 기록(r16 시험지
    // numprobe — 번호 폭 I./1.·왼쪽 여백 0·200·2000·들여쓰기 0·+1500·내어쓰기 −2000 × 표 없음/왼쪽·오른쪽 어울림 표):
    // horzpos = max(왼쪽 여백, 배제 오른쪽 18566), 끝 = min(단 폭, 배제 왼쪽 23954) — 머리 없는 문단과 같다. 번호 문단의
    // 원점 접기(`ParagraphBox::with_derivable_origin(false)` — 빈 목록 문단 캐럿 차단)는 그대로 두고, 이 계획만 원점을
    // 공개한 상자를 쓴다(접힌 상자는 배제 상자와 여백만큼 어긋나 줄이 단 왼쪽 0 에서 시작했다). 글머리표는 재지 않아 종전대로.
    let numbered_rows_box = inline_plan_publishes_numbered_origin(para, style);
    if !inline_plan_accepts_head(para, style) {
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
        let dy = px_to_hwpunit(top, placement.dpi);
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
        frame.line_grid = frame_grid;
        // [hwpx-cowork]. 본문 그림 어울림에서 Hunmin·MS_WORD는 여유 282/283HU 경계로 줄 조각을 만든다.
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
    // 배제 없는 frame과 행이 같으면 기존 owner를 유지한다.
    let mut clear_frame = paragraph_box.frame(0);
    clear_frame.line_grid = frame_grid;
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
    // [hwpx-cowork] 2026-11-28 줄 조각 K9d sk18 고침: 문단 아래 간격도 줄 간격·격자 계산을 따른다 — 기본 격자 갈래는 격자 배수로 올린다(`grid::at_height` 의
    // `snap_spacing` 과 같은 셈). paraflow15 after-1-next-0: 아래 간격 1HU → 뒤 문단 첫 줄 3600(엔진 2400).
    let spacing_after = if grid.grid > 0 && !grid.base_on_grid {
        hwpunit_to_px(super::typeset::paragraph::grid::ceil_to_grid(hu_round(style.spacing_after), grid.grid), placement.dpi)
    } else {
        style.spacing_after
    };
    let end = text_top + hwpunit_to_px(frame.top, placement.dpi) + spacing_after;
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
    Ok(Some(InlineFlowPlan {
        source_frame: None,
        stored_empty_host: false,
        stored_float_host: false,
        start: placement.paragraph_y,
        end,
        boxes: Vec::new(),
        rows: Vec::new(),
        carved: !same_rows,
        next_row_top: end,
        fallback_font_size: 12.0,
        text_rows: Some(rows),
        square_host_control: None,
        // [hwpx-cowork] 2026-11-28 줄 조각 K9d-p1(sk17 고침): 격자로 올린 첫 줄 위끝(G(앞 흐름 끝) + G(위 간격))을 그리기에 넘긴다 — 그리기는
        // 계획 시작 + 이 값에서 줄을 놓는다(없으면 문단 위 간격 그대로라 올림이 빠졌다: paraflow12 FIXED-0-0 첫 줄 1980 ↔ 2400).
        text_spacing_before: ((grid.grid > 0 && !grid.base_on_grid) || beneath_top.is_some())
            .then(|| text_top - placement.paragraph_y),
        text_line_top_extra,
        text_line_body,
        text_line_grid: frame_grid,
        square_host_placement: None,
        square_host_exclusion: None,
        floating_shapes: Vec::new(),
        own_floats: Vec::new(),
        line_range: None,
    }))
}

/// 실제 단일 어울림 표의 배제 영역으로 호스트 줄을 fit·paint 전에 한 번 확정한다.
/// Inline controls and other object owners keep their existing transaction.
pub(crate) fn plan_square_table_host(
    para: &Paragraph,
    para_index: usize,
    styles: &ResolvedStyleSet,
    tables: &[MeasuredTable],
    column_width: f64,
    dpi: f64,
) -> Option<InlineFlowPlan> {
    use super::float_placement::{signed_hwpunit, ParagraphFloatFlow, ParagraphFloatPlacement};
    use super::layout_frame::FrameExclusionPolicy;
    use crate::model::shape::{HorzAlign, HorzRelTo, TextFlow, TextWrap, VertAlign, VertRelTo};
    // [hwpx-cowork] Hancom 2022 keeps the empty anchor's one line beside a
    // Square table if a usable side lane exists. The table has its own frame.
    let invisible_unstored = super::para_has_no_stored_line_segs(para)
        && !para.text.chars().any(|ch| ch > '\u{001F}' && ch != '\u{FFFC}' && !ch.is_whitespace());
    let uncached = super::is_no_lineseg_visible_text_host(para) || invisible_unstored;
    if !uncached
        && (!para
            .text
            .chars()
            .any(|ch| ch > '\u{001F}' && ch != '\u{FFFC}' && !ch.is_whitespace())
            || styles.hwp3_variant
            || super::composer::stored_rows_cross_physical_frame(para))
    {
        // 하나의 배제 프레임은 다른 쪽/단에 속한 저장 줄을 재구성하지 않는다.
        return None;
    }
    let control = para.controls.iter().position(|c| {
        matches!(c, Control::Table(t)
        if !t.common.treat_as_char && t.layout_text_wrap() == crate::model::shape::TextWrap::Square) // [hwpx-cowork] 2026-11-04 표 TIGHT/THROUGH = SQUARE
    })?;
    let independent_companion = |control: &Control| {
        let common = match control {
            Control::Picture(picture) => &picture.common,
            Control::Shape(shape) => shape.common(),
            _ => return false,
        };
        uncached && !common.treat_as_char
            && (matches!(common.text_wrap, TextWrap::InFrontOfText | TextWrap::BehindText)
                || (common.text_wrap == TextWrap::Square
                    && matches!(common.vert_rel_to, VertRelTo::Page | VertRelTo::Paper)))
    };
    if para.controls.iter().enumerate().any(|(i, c)| {
        i != control
            && !super::composer::control_is_width_neutral_marker(c)
            && !matches!(c, Control::Picture(p) if !p.common.treat_as_char
                    && matches!(p.common.text_wrap,
                        crate::model::shape::TextWrap::InFrontOfText
                            | crate::model::shape::TextWrap::BehindText))
            && !independent_companion(c)
    }) {
        return None;
    }
    let style = styles.para_styles.get(para.para_shape_id as usize)?;
    // The floating table has its own paint owner and contributes no inline token.
    // Keep text/shape offsets intact; only the text frame is projected here.
    let mut text = para.clone();
    // Overlay pictures keep their separate Shape paint owners. They neither
    // consume inline width nor carve the text frame; preserve source offsets.
    text.controls
        .retain(super::composer::control_is_width_neutral_marker);
    text.line_segs.clear();
    let Control::Table(table) = &para.controls[control] else {
        return None;
    };
    if invisible_unstored && super::unstored_empty_square_table_host_geometry_px(
        para, table, column_width, styles, Some(style), dpi,
    ).is_some() {
        return None;
    }
    let measured = tables
        .iter()
        .find(|m| m.para_index == para_index && m.control_index == control)?;
    let c = &table.common;
    if c.vert_rel_to != VertRelTo::Para
        || !matches!(c.layout_vert_align(), VertAlign::Top | VertAlign::Inside)
    {
        return None;
    }
    // Side captions own a second horizontal box; retain their existing owner.
    if table.caption.as_ref().is_some_and(|cap| {
        matches!(
            cap.direction,
            crate::model::shape::CaptionDirection::Left
                | crate::model::shape::CaptionDirection::Right
        )
    }) {
        return None;
    }
    let (ref_left, ref_width) = match c.horz_rel_to {
        HorzRelTo::Column => (0.0, column_width),
        HorzRelTo::Para => (
            style.margin_left,
            column_width - style.margin_left - style.margin_right,
        ),
        _ => return None,
    };
    let ml = hwpunit_to_px(i32::from(table.outer_margin_left), dpi);
    let mr = hwpunit_to_px(i32::from(table.outer_margin_right), dpi);
    let object_width = hwpunit_to_px(c.width as i32, dpi) + ml + mr;
    let offset = hwpunit_to_px(signed_hwpunit(c.horizontal_offset), dpi);
    let outer_left = match crate::renderer::float_placement::effective_horz_align(c.horz_align) {
        HorzAlign::Left | HorzAlign::Inside => ref_left + offset,
        HorzAlign::Center => ref_left + (ref_width - object_width) / 2.0 + offset,
        HorzAlign::Right | HorzAlign::Outside => ref_left + ref_width - object_width - offset,
    };
    if invisible_unstored {
        let minimum_side = hwpunit_to_px(1440, dpi);
        if outer_left < minimum_side && column_width - (outer_left + object_width) < minimum_side {
            return None;
        }
    }
    let box_ = super::composer::ParagraphBox::body_for_style(column_width, Some(style), dpi);
    let stored_rows = stored_square_rows::source(para, control, table, measured, &box_, dpi);
    let spacing_before =
        if para.line_segs.is_empty() && std::env::var("RHWP_EXP_BODY_FRESH").is_err() {
            0.0
        } else {
            style.spacing_before
        };
    let geometry = |anchor_offset_hwp| {
        let outer_top = hwpunit_to_px(
            signed_hwpunit(c.vertical_offset).saturating_add(anchor_offset_hwp),
            dpi,
        );
        let table_top = outer_top + hwpunit_to_px(i32::from(table.outer_margin_top), dpi);
        let occupied_bottom = table_top
            + measured.total_height
            + hwpunit_to_px(i32::from(table.outer_margin_bottom), dpi);
        let placement = ParagraphFloatPlacement {
            flow: ParagraphFloatFlow::Exclusion,
            anchor_y: 0.0,
            stored_host_origin: None,
            stored_successor_line_origin: None,
            table_left: Some(outer_left + ml),
            table_top,
            occupied_bottom,
        };
        let exclusion = FrameExclusion {
            horizontal: px_to_hwpunit(outer_left, dpi)
                ..px_to_hwpunit(outer_left + object_width, dpi),
            vertical: px_to_hwpunit(outer_top, dpi)..px_to_hwpunit(occupied_bottom, dpi),
            policy: match c.text_flow {
                TextFlow::BothSides => FrameExclusionPolicy::BothSides,
                TextFlow::LargestOnly => FrameExclusionPolicy::LargestSide,
                TextFlow::LeftOnly => FrameExclusionPolicy::LeftSide,
                TextFlow::RightOnly => FrameExclusionPolicy::RightSide,
            },
        };
        let mut text_exclusion = exclusion.clone();
        let spacing_hu = px_to_hwpunit(spacing_before, dpi);
        text_exclusion.vertical.start -= spacing_hu;
        text_exclusion.vertical.end -= spacing_hu;
        (
            placement,
            exclusion,
            box_.frame_with(0, vec![text_exclusion]),
        )
    };
    let (mut placement, mut exclusion, mut frame) = geometry(
        stored_rows
            .as_ref()
            .map_or(0, |source| source.anchor_offset_hwp),
    );
    let projected = stored_rows
        .as_ref()
        .and_then(|source| stored_square_rows::project(para, source, &mut frame));
    let rows = if let Some(rows) = projected {
        rows
    } else {
        (placement, exclusion, frame) = geometry(0);
        super::composer::layout_paragraph_in_frame(&text, &mut frame, styles, dpi)?
    };
    // [hwpx-cowork] 2026-12-08 첫 줄 한/글 순서 정리: 계획 줄이 저장 줄과 같은 물리 구간이어도 이 계획이 맡는다(옛 '기존 소유자에게
    // 남김'을 뺐다). 줄 자리는 저장 줄과 같고, 흐름 전진·표 자리(개체 크기·자리 — 앵커 + 오프셋 + 바깥 위 여백)는 저장 줄과 무관한 같은
    // 결정이다(측정 규칙: 결과는 저장 줄과 무관). 옛 소유자(순차 표 길의 저장 줄 갈래)는 첫 줄을 표 옆 띠로 한 번 세고 host 줄
    // 전체를 다시 더해 뒤 문단을 한 줄 밀었고 표 위 바깥 여백을 뺐다 — 한/글 2022 재저장본 한/글 실측 fl_geom g7-square-tbl-left-v0
    // (뒤 문단 7920 ↔ 엔진 9015, 표 위끝 283 ↔ 0).
    // Following paragraphs can use the free side of the same object. The
    // object remains an exclusion and fit budget; it is not a text advance.
    let mut rows = rows;
    let mut flow_end = frame.top;
    if invisible_unstored && rows.len() == 1 {
        if let Some((height, spacing, _)) =
            super::unstored_overlay_table_host_line_metrics(para, styles, Some(style))
        {
            let row = &mut rows[0];
            let height = px_to_hwpunit(height, dpi);
            if height > row.line_height {
                row.baseline_distance += height - row.line_height;
                row.text_height = row.text_height.max(height);
                row.line_height = height;
                row.line_spacing = px_to_hwpunit(spacing, dpi);
                flow_end = flow_end.max(row.vertical_pos + row.line_height + row.line_spacing);
            }
        }
    }
    let end = spacing_before + hwpunit_to_px(flow_end, dpi) + style.spacing_after;
    Some(InlineFlowPlan {
        source_frame: None,
        stored_empty_host: false,
        stored_float_host: false,
        text_rows: Some(rows),
        square_host_control: Some(control),
        text_spacing_before: Some(spacing_before),
        text_line_top_extra: Vec::new(),
        text_line_body: Vec::new(),
        text_line_grid: None,
        square_host_placement: Some(placement),
        square_host_exclusion: Some(exclusion),
        floating_shapes: Vec::new(),
        own_floats: Vec::new(),
        line_range: None,
        start: 0.0,
        end,
        boxes: Vec::new(),
        rows: Vec::new(),
        carved: true,
        next_row_top: end,
        fallback_font_size: 12.0,
    })
}

#[cfg(test)]
mod float_host_table_tests {
    //! [hwpx-cowork] 2026-11-26 R5B: 표가 든 글 문단도 줄 짓기 계획(줄을 짓고 개체를 놓은 뒤 줄을 다시 나눔)이 받는다.
    //! 기대: 한/글 2022 값 order ord-pic-table-text(그림 → 표 + 글: 표는 그림 아래로 밀림)·paint-b2/b3(겹침 허용 사각형 + 표).
    use super::{own_table_occupied, supports_topbottom_float_host};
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
    fn text_host_with_topbottom_table_is_a_float_host() {
        let para = Paragraph {
            text: "그림 표 앵커 글.".to_string(),
            controls: vec![Control::Table(Box::new(topbottom_table(8000)))],
            ..Default::default()
        };
        assert!(supports_topbottom_float_host(&para));
    }

    #[test]
    fn captioned_or_inline_tables_keep_their_owner() {
        let mut tac = topbottom_table(8000);
        tac.common.treat_as_char = true;
        let mut square = topbottom_table(8000);
        square.common.text_wrap = TextWrap::Square;
        for table in [tac, square] {
            let para = Paragraph {
                text: "글".to_string(),
                controls: vec![Control::Table(Box::new(table))],
                ..Default::default()
            };
            assert!(!supports_topbottom_float_host(&para));
        }
    }

    /// [hwpx-cowork] 2026-11-26 R6B: 세로 오프셋 > 0 자리차지 표·위 캡션 표도 줄 고리 계획이 받는다(한/글 2022 값 r6b-voff-text-table:
    /// 표 4980..12980·줄 1980·12980·14960, r6b-captable-pic: 위 캡션 표 본체 3830). 칸 안 표가 든 표는 종전 경로(재지 않음).
    #[test]
    fn offset_and_captioned_topbottom_tables_join_the_line_loop() {
        let mut lower = topbottom_table(8000);
        lower.common.vertical_offset = 3000;
        let mut captioned = topbottom_table(8000);
        captioned.caption = Some(Default::default());
        for table in [lower, captioned] {
            let para = Paragraph {
                text: "글".to_string(),
                controls: vec![Control::Table(Box::new(table))],
                ..Default::default()
            };
            assert!(supports_topbottom_float_host(&para));
        }
        let mut nested = topbottom_table(8000);
        nested.cells = vec![crate::model::table::Cell {
            paragraphs: vec![Paragraph {
                controls: vec![Control::Table(Box::new(topbottom_table(1000)))],
                ..Default::default()
            }],
            ..Default::default()
        }];
        let para = Paragraph {
            text: "글".to_string(),
            controls: vec![Control::Table(Box::new(nested))],
            ..Default::default()
        };
        assert!(!supports_topbottom_float_host(&para));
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
            route: Default::default(),
            whole: None,
            spec: None,
        };
        let occupied = own_table_occupied(&frame, &table, Some(&measured)).unwrap();
        assert_eq!(occupied.vertical.end - occupied.vertical.start, 8300);
        assert_eq!(occupied.horizontal.end - occupied.horizontal.start, 42000);
        // 측정 결과가 없으면(또는 래퍼 안 표) 계획이 맡지 않는다.
        assert!(own_table_occupied(&frame, &table, None).is_none());
    }
}
