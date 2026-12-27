//! 레이아웃 엔진 (Layout Engine)
//!
//! 페이지 분할 결과를 받아 각 요소의 정확한 위치와 크기를 계산하고
//! 렌더 트리(PageRenderTree)를 생성한다.

mod auto_number_positions;
mod table_paint_order;

use super::composer::{ ComposedParagraph,
};
use super::float_placement::is_para_topbottom_float;
use super::font_metrics_data;
use super::height_measurer::MeasuredTable;
use super::page_layout::{LayoutRect, PageLayoutInfo};
use super::pagination::{
    ColumnContent, EndnoteParaSource, FootnoteRef, FootnoteSource, PageContent, PageItem, PlacedPiece,
};
use super::render_tree::*;
use super::style_resolver::ResolvedStyleSet;
use super::{
    hwpunit_to_px, AutoNumberCounter, PathCommand, ShapeStyle, TextStyle, DEFAULT_DPI,
};
use crate::model::bin_data::BinDataContent;
use crate::model::control::Control;
use crate::model::footnote::FootnoteShape;
use crate::model::header_footer::MasterPage;
use crate::model::page::{PageBorderBasis, PageBorderFill};
use crate::model::paragraph::Paragraph;
use crate::model::shape::{
    Caption, CaptionDirection, CommonObjAttr, HorzAlign, HorzRelTo, ShapeObject, TextWrap,
    VertAlign, VertRelTo,
};
use crate::model::style::{
    Alignment, BorderLine, BorderLineType, HeadType, Numbering, UnderlineType,
};

/// layout_column_item의 읽기 전용 컨텍스트 (파라미터 묶음)
struct ColumnItemCtx<'a> {
    page_content: &'a PageContent,
    paragraphs: &'a [Paragraph],
    composed: &'a [ComposedParagraph],
    styles: &'a ResolvedStyleSet,
    bin_data_content: &'a [BinDataContent],
    measured_tables: &'a [MeasuredTable],
    layout: &'a PageLayoutInfo,
    col_area: &'a LayoutRect,
    outline_numbering_id: u16,
    multi_col_width: Option<i32>,
    /// [Task #604 R3] anchor ↔ wrap text 매칭 메타데이터 (typeset 출력 → layout 소비)
    wrap_anchors: &'a std::collections::HashMap<usize, super::pagination::WrapAnchorRef>,
    inline_flow_plans: &'a std::collections::HashMap<usize, super::inline_flow::InlineFlowPlan>,
    computed_paragraphs: &'a std::collections::HashMap<usize, ComposedParagraph>,
    paragraph_float_placements: &'a std::collections::HashMap<
        (usize, usize),
        super::float_placement::ParagraphFloatPlacement,
    >,
    float_pushed_line_spacings:
        &'a std::collections::HashMap<usize, super::float_placement::FloatPushedFirstLine>,
}

/// OWPML `NoteShapeType.noteLine.length`의 수평 길이 계약을 px로 해석한다.
///
/// 알 수 없는 음수만 손상 문서 호환을 위해 기존 1/3 폭 fallback으로 남긴다.
/// `0`의 수직 예약까지 없애는 일은 paint 길이와 별개의 pagination 계약이다.
fn note_separator_length_px(raw: i32, available_width: f64, dpi: f64) -> f64 {
    let available_width = available_width.max(0.0);
    let resolved = match raw {
        0 => 0.0,
        -1 => dpi * 5.0 / 2.54,
        -2 => dpi * 2.0 / 2.54,
        -3 => available_width / 3.0,
        -4 => available_width,
        value if value > 0 => hwpunit_to_px(value, dpi),
        _ => available_width / 3.0,
    };
    resolved.clamp(0.0, available_width)
}

/// 각주 프레임이 소유 단 또는 통합 본문의 실제 폭을 전달한다.
fn footnote_separator_length_px(raw: i32, area_width: f64, dpi: f64) -> f64 {
    note_separator_length_px(raw, area_width, dpi)
}

#[derive(Clone)]
struct PagePreviewImage {
    mime: &'static str,
    data: Vec<u8>,
}

fn para_border_is_visible(border: &BorderLine) -> bool {
    !matches!(border.line_type, BorderLineType::None)
}

fn para_border_same_stroke(a: &BorderLine, b: &BorderLine) -> bool {
    a.line_type == b.line_type && a.width == b.width && a.color == b.color
}

fn para_border_can_use_rect_stroke(
    borders: &[BorderLine; 4],
    skip_top: bool,
    skip_bottom: bool,
) -> bool {
    borders.iter().all(para_border_is_visible)
        // Rectangle stroke 는 dash 정보를 표현하지 못하므로 점선/파선 문단 테두리는
        // 면별 LineNode 경로로 보내야 한컴의 선 모양과 일치한다.
        && borders
            .iter()
            .all(|border| matches!(border.line_type, BorderLineType::Solid))
        && borders[1..]
            .iter()
            .all(|border| para_border_same_stroke(&borders[0], border))
        && !skip_top
        && !skip_bottom
}

/// 표 경로의 단일 레벨 (표 → 셀 → 문단)
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
pub struct CellPathEntry {
    /// 문단 내 컨트롤 인덱스 (표)
    pub control_index: usize,
    /// 표의 셀 번호. 도형이면 독립 글상자는 0, 묶음은 원본 깊이 우선 글상자 번호다.
    pub cell_index: usize,
    /// 셀 내 문단 인덱스
    pub cell_para_index: usize,
    /// 텍스트 방향 (0=가로, 1=세로/영문눕힘, 2=세로/영문세움)
    pub text_direction: u8,
}

/// [hwpx-cowork] X2 flow0: 본문에 놓인 칸 개체의 실제 위치와 원래 칸 주소.
#[derive(Clone, Copy)]
struct FixedCellBodyPlacement {
    parent_para: usize,
    outer_control: usize,
    cell: usize,
    cell_para: usize,
    control: usize,
    x: f64,
    y: f64,
}

/// 표 셀 내부 문단 편집용 컨텍스트 (중첩 표 경로 지원)
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct CellContext {
    /// 최외곽 표를 소유한 구역 문단 인덱스
    pub parent_para_index: usize,
    /// 표 경로 (depth 1=단일 표, depth 2+=중첩 표)
    pub path: Vec<CellPathEntry>,
    /// [#5820] 글상자(drawText) 내부 문단 여부 — 표 셀과 달리 한글은 글상자
    /// 안에서도 셀 밖 규칙(오른쪽 정렬 말미 공백 제외)을 적용한다.
    pub in_textbox: bool,
}

impl CellContext {
    /// [hwpx-cowork] 한/글 2022에서 칸·글상자 그림 캡션은 그림 안의 별도 문단 목록이다.
    pub(crate) fn picture_caption(
        host: Option<&Self>,
        para_index: Option<usize>,
        control_index: usize,
    ) -> Option<Self> {
        let mut context = match host {
            Some(host) => host.clone(),
            None => Self {
                parent_para_index: para_index?,
                path: Vec::new(),
                in_textbox: false,
            },
        };
        context.path.push(CellPathEntry {
            control_index,
            cell_index: 0,
            cell_para_index: 0,
            text_direction: 0,
        });
        Some(context)
    }
}

impl CellContext {
    /// 최외곽 표의 컨트롤 인덱스 — 빈 경로면 None (HWP 변조/편집 API로 빈 경로 생성 가능).
    pub fn outermost_control(&self) -> Option<usize> {
        self.path.first().map(|e| e.control_index)
    }
    /// 최외곽 표의 셀 인덱스 — 빈 경로면 None.
    pub fn outermost_cell(&self) -> Option<usize> {
        self.path.first().map(|e| e.cell_index)
    }
    /// 최외곽 표의 셀 문단 인덱스 — 빈 경로면 None.
    pub fn outermost_cell_para(&self) -> Option<usize> {
        self.path.first().map(|e| e.cell_para_index)
    }
    /// 최내곽 레벨의 엔트리 — 빈 경로면 None.
    pub fn innermost(&self) -> Option<&CellPathEntry> {
        self.path.last()
    }
    /// 텍스트 방향 (최내곽 기준) — 빈 경로면 None.
    pub fn text_direction(&self) -> Option<u8> {
        self.innermost().map(|e| e.text_direction)
    }

    /// [#4334] 이 경로가 가리키는 **중첩 표 자신의** `(para_index, control_index)` —
    /// `layout_table`/`layout_partial_table_item` 의 `table_meta` 인자 형태 그대로다.
    /// 경로 마지막 항목이 그 중첩 표 컨트롤이고, 한 단계 바깥 항목의 `cell_para_index`
    /// 가 그 표를 담은 셀 문단이다. depth 1(최외곽 표)은 바깥 레벨이 없어 `None`.
    ///
    /// 재귀 중첩 표를 배치하는 세 곳(`table_layout.rs` 2곳, `table_partial.rs` 1곳)이
    /// `table_meta: None` 을 넘겨 `TableNode.para_index`/`control_index` 가 항상 비어
    /// 있었다 — #4334 stage3 가 실측한 "문서 위치 없는 노드" 의 주된 원인이다.
    pub fn nested_table_meta(&self) -> Option<(usize, usize)> {
        let table_entry = self.path.last()?;
        let parent_entry = self.path.get(self.path.len().checked_sub(2)?)?;
        Some((parent_entry.cell_para_index, table_entry.control_index))
    }

    /// (cell_index, cell_para_index, outer_table_control_index) — 최내곽 entry 의 3 필드.
    /// ImageNode / RectangleNode 등의 cell context 3 필드 매핑 boilerplate 통합용.
    /// path 가 비어있으면 (None, None, None).
    pub fn last_image_indices(&self) -> (Option<usize>, Option<usize>, Option<usize>) {
        match self.path.last() {
            Some(e) => (
                Some(e.cell_index),
                Some(e.cell_para_index),
                Some(e.control_index),
            ),
            None => (None, None, None),
        }
    }
}

fn para_has_visible_text(para: &Paragraph) -> bool {
    para.text.chars().any(|c| c > '\u{001F}' && c != '\u{FFFC}')
}

// [hwpx-cowork] 2026-11-24 `viewtext_first_rowbreak_table_left_inset`(#7365 메인터너 보정 — 저장 줄 없는 공백뿐 문단의
// 첫 RowBreak 글자처럼 표를 '안쪽 여백 + 바깥 왼 여백'만큼 오른쪽에 그리던 규칙)를 걷어냈다.
// 한/글 2022(12.0.0.3146) 실측: 저장 줄 없는 HWPX(한컴 12.90 리눅스판 저장)에서 글자처럼 표 뒤에 공백만 있는 문단의 표는
// 늘 '본문 왼쪽 + 바깥 왼 여백'에 놓였다 — 공백 1·2칸, 안쪽 여백 141/510/1000 모두 42px(엔진은 47.2/52.1/58.7 로 밀었다).
// 규칙의 근거 문서(samples/task1768/distribution_doc.hwpx)에서는 지금 이 조건에 드는 문단이 하나도 없다(공백뿐 문단 p28 은
// 표가 없다). 한/글 2022 실측.

impl LayoutEngine {
    /// [hwpx-cowork] 미주 문단 개체의 쪽·종이 기준 틀 — 이 단의 첫 미주 문단 위부터 본문 바닥까지,
    /// 가로는 본문 폭. 한/글 2022 실측(조판 회귀 A 미주): 쪽·종이 위/안쪽 = 첫 미주 줄, 가운데 = 이 틀
    /// 가운데, 아래/바깥쪽 = 본문 바닥, 종이 왼쪽/오른쪽 = 본문 왼쪽/오른쪽. 미주 문단이 아니면 None.
    pub(crate) fn endnote_object_frame(
        &self,
        para_index: usize,
        para_start_y: &std::collections::HashMap<usize, f64>,
        body: &LayoutRect,
    ) -> Option<LayoutRect> {
        let base = self.endnote_para_base.get();
        if para_index < base {
            return None;
        }
        let top = para_start_y
            .iter()
            .filter(|(index, _)| **index >= base)
            .map(|(_, y)| *y)
            .fold(None, |acc: Option<f64>, y| Some(acc.map_or(y, |a| a.min(y))))?;
        Some(LayoutRect {
            x: body.x,
            y: top,
            width: body.width,
            height: (body.y + body.height - top).max(0.0),
        })
    }
}


fn preceding_topbottom_band_height_px(para: &Paragraph, control_index: usize, dpi: f64) -> f64 {
    use crate::model::shape::TextWrap;
    let current_is_overlay = para
        .controls
        .get(control_index)
        .and_then(|ctrl| match ctrl {
            Control::Table(table) => Some(&table.common),
            Control::Picture(picture) => Some(&picture.common),
            Control::Shape(shape) => Some(shape.common()),
            _ => None,
        })
        .is_some_and(|common| {
            !common.treat_as_char
                && matches!(
                    common.text_wrap,
                    TextWrap::InFrontOfText | TextWrap::BehindText
                )
                && matches!(common.vert_rel_to, crate::model::shape::VertRelTo::Para)
        });
    if !current_is_overlay {
        return 0.0;
    }
    para.controls
        .iter()
        .take(control_index)
        .filter_map(|ctrl| match ctrl {
            Control::Table(table) => Some(&table.common),
            Control::Picture(picture) => Some(&picture.common),
            Control::Shape(shape) => Some(shape.common()),
            _ => None,
        })
        .filter(|common| is_para_topbottom_float(common))
        .map(|common| {
            hwpunit_to_px(common.height as i32, dpi)
                + hwpunit_to_px(i32::from(common.margin.bottom), dpi)
        })
        .sum()
}

fn para_is_empty_topbottom_table_anchor(para: &Paragraph) -> bool {
    !para_has_visible_text(para)
        && para
            .controls
            .iter()
            .any(|ctrl| matches!(ctrl, Control::Table(t) if is_para_topbottom_float(&t.common)))
}

// [hwpx-cowork] 2026-11-27 N5 차례 2-c: 그리기 쪽 같은 이름의 지문 사본(`is_single_noninline_picture_table`·
// `is_two_row_picture_caption_rowbreak_table`·`is_stored_anchor_picture_table`·`is_single_rowbreak_table_with_trustworthy_declared_height`)
// 과 그 앵커 `native_empty_single_topbottom_table_saved_top` 지움 — 조판 쪽 `legacy_stored_top` 과 짝.
// [#7203] `stored_topbottom_object_span` · `stored_ladder_leaves_object_room` 은
// `renderer::stored_float_anchor` 가 정본이다 — 조판(typeset)과 렌더가 같은 값을 쓴다.

/// [hwpx-cowork] 2026-11-04 도형(글상자·차트·OLE 등) 위·아래 캡션이 흐름에 더하는 높이(캡션 줄 + 간격, px).
/// 왼쪽·오른쪽 캡션은 세로 흐름에 더하지 않는다.
pub(crate) fn shape_topbottom_caption_extent_px(
    shape: &crate::model::shape::ShapeObject,
    dpi: f64,
) -> f64 {
    use crate::model::shape::CaptionDirection;
    let caption = super::composer::shape_caption_for_layout(shape); // [hwpx-cowork] 0.9.0: composer 로 옮겨짐
    match caption.as_ref() {
        Some(cap) if matches!(cap.direction, CaptionDirection::Top | CaptionDirection::Bottom) => {
            let h = super::composer::caption_height_px(&caption, dpi);
            if h > 0.0 {
                h + hwpunit_to_px(cap.spacing as i32, dpi)
            } else {
                0.0
            }
        }
        _ => 0.0,
    }
}




/// 문단 번호 상태 (수준별 카운터)
#[derive(Debug, Clone, Default)]
pub(crate) struct NumberingState {
    /// 현재 활성 numbering_id
    current_id: Option<u16>,
    /// 수준별 카운터 (0~9 → 1~10수준)
    counters: [u32; crate::model::style::NUMBERING_LEVELS],
    /// numbering_id별 카운터 히스토리 ("이전 번호 목록에 이어" 지원)
    history: std::collections::HashMap<u16, [u32; crate::model::style::NUMBERING_LEVELS]>,
}

impl NumberingState {
    /// 카운터를 초기 상태로 리셋
    fn reset(&mut self) {
        self.current_id = None;
        self.counters = [0; crate::model::style::NUMBERING_LEVELS];
        self.history.clear();
    }

    /// 번호 문단 처리: 카운터를 갱신하고 현재 수준의 번호를 반환
    pub(crate) fn advance(
        &mut self,
        numbering_id: u16,
        level: u8,
        restart: Option<crate::model::paragraph::NumberingRestart>,
    ) -> [u32; crate::model::style::NUMBERING_LEVELS] {
        use crate::model::paragraph::NumberingRestart;
        let level = (level as usize).min(crate::model::style::NUMBERING_LEVELS - 1);

        // numbering_id가 변경되면 현재 카운터를 히스토리에 저장하고
        // 새 numbering_id의 히스토리에서 복원 (없으면 리셋)
        // HWP 동작:
        //   - 같은 id 연속 = "앞 번호 이어" (카운터 유지)
        //   - 다른 id (히스토리 있음) = "이전 번호 이어" (히스토리 복원)
        //   - 다른 id (히스토리 없음) = "새 번호 시작" (리셋)
        if self.current_id != Some(numbering_id) {
            if let Some(prev_id) = self.current_id {
                self.history.insert(prev_id, self.counters);
            }
            if let Some(saved) = self.history.get(&numbering_id).copied() {
                // 이전에 사용한 id → 히스토리에서 복원
                self.counters = saved;
            } else {
                // 처음 등장하는 id → 상위 레벨 카운터 상속, 현재 레벨 이하 리셋
                let prev = self.counters;
                self.counters = [0; crate::model::style::NUMBERING_LEVELS];
                self.counters[..level].copy_from_slice(&prev[..level]);
            }
            self.current_id = Some(numbering_id);
        }

        // restart 모드 처리
        match restart {
            Some(NumberingRestart::ContinuePrevious) => {
                // 히스토리에서 복원 (이미 위에서 처리됨) — 카운터 증가만
            }
            Some(NumberingRestart::NewStart(start)) => {
                // 해당 수준의 카운터를 지정 값 - 1로 설정 (advance에서 +1 하므로)
                self.counters[level] = start.saturating_sub(1);
                // 하위 수준 리셋
                self.counters[level + 1..].fill(0);
            }
            None => {
                // 기본: 앞 번호 목록에 이어
            }
        }

        // [hwpx-cowork] 건너뛴 상위 수준은 첫 번호(1)로 친다 — 한/글 실측(2026-10-29, 개요 1·2·2·1·3·2 → 1. 가. 나. 2. 1) 나.):
        // '2.' 아래에 개요 2 없이 개요 3 이 오면 빠진 개요 2 가 '가.' 를 차지해 다음 개요 2 는 '나.'(종전 rhwp 는 '가.' — 차례 글도 달랐다)
        for i in 0..level {
            if self.counters[i] == 0 {
                self.counters[i] = 1;
            }
        }

        // 현재 수준 증가
        self.counters[level] += 1;

        // 하위 수준 리셋
        self.counters[level + 1..].fill(0);

        self.counters
    }
}

/// 레이아웃 엔진
/// 레이아웃 검증 경고: 요소가 페이지 경계를 초과한 경우
#[derive(Debug, Clone)]
pub struct LayoutOverflow {
    /// 페이지 번호 (0-based)
    pub page_index: u32,
    /// 단 번호 (0-based)
    pub column_index: usize,
    /// 구역 인덱스 (0-based). [Task #1046] reflow hint 키 = (section_index, para_index).
    pub section_index: usize,
    /// 문단 인덱스 (구역-로컬)
    pub para_index: usize,
    /// 요소 종류
    pub item_type: &'static str,
    /// [Task #1046] 이 항목이 단의 첫 항목인가. true 면 다음 페이지로 이월해도 또 넘침
    /// (본문보다 큰 단일 항목 = page-larger) → reflow 대상 아님.
    pub is_first_in_column: bool,
    /// 요소의 실제 Y 좌표 (배치 후)
    pub element_y: f64,
    /// 단 영역 하단 Y 좌표
    pub column_bottom: f64,
    /// 초과량 (px)
    pub overflow_px: f64,
}

impl std::fmt::Display for LayoutOverflow {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "LAYOUT_OVERFLOW: page={}, sec={}, col={}, para={}, type={}, first={}, y={:.1}, bottom={:.1}, overflow={:.1}px",
            self.page_index, self.section_index, self.column_index, self.para_index,
            self.item_type, self.is_first_in_column, self.element_y, self.column_bottom, self.overflow_px)
    }
}

/// [#4515] 같은 페이지의 최상위 표끼리 y 구간이 겹치는 레이아웃 결함 경고.
///
/// `LAYOUT_OVERFLOW` 는 본문 하단(col_bottom) **초과**만 잡는다 — 표 하단이 본문
/// 하단으로 clamp 되는 겹침(#4514)은 초과량이 0 이라 침묵한다. 겹침은 하단 초과가
/// 아니라 형제 요소의 y 구간 **중첩**이므로 별도 축으로 검출한다. 셀 안에 중첩된
/// 표는 부모 표 영역 안에 있는 것이 정상이라 비교 대상이 아니다 — 최상위(Page
/// 직계 overlay 표 + Body→Column 직계 흐름 표)만 모아 비교한다.
#[derive(Debug, Clone)]
pub struct LayoutTableOverlap {
    /// 페이지 번호 (0-based, `LayoutOverflow.page_index` 와 같은 축)
    pub page_index: u32,
    /// 구역 인덱스 (0-based)
    pub section_index: usize,
    /// 위쪽 표(y 시작이 빠른 쪽)를 소유한 문단 인덱스
    pub para_a: usize,
    /// 아래쪽 표를 소유한 문단 인덱스
    pub para_b: usize,
    /// 위쪽 표의 y 구간 (px)
    pub a_y0: f64,
    pub a_y1: f64,
    /// 아래쪽 표의 y 구간 (px)
    pub b_y0: f64,
    pub b_y1: f64,
    /// 겹침량 (px) = a_y1 - b_y0
    pub overlap_px: f64,
}

impl std::fmt::Display for LayoutTableOverlap {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "LAYOUT_TABLE_OVERLAP: page={}, sec={}, para_a={}, para_b={}, a={:.1}~{:.1}, b={:.1}~{:.1}, overlap={:.1}px",
            self.page_index, self.section_index, self.para_a, self.para_b,
            self.a_y0, self.a_y1, self.b_y0, self.b_y1, self.overlap_px)
    }
}

/// [#4515] 테두리 접합 오차 허용 임계 (px). 이슈 실측: 46문서/491표에서 2pt 이하는
/// 전부 인접 표의 정상 접합이었다 (예: sample1 20쪽 1.7px).
const TABLE_OVERLAP_THRESHOLD_PX: f64 = 2.0;

/// [#4515] 페이지 루트에서 최상위 표의 (para_index, y0, y1) 을 모은다.
///
/// - Page 직계 `Table` = paper/overlay z-layer 로 배치된 표 (글앞/글뒤, 용지 기준)
/// - Body → Column 직계 `Table` = 본문 흐름 표
///
/// 둘은 render tree 상 부모가 다르지만 시각적으로 같은 본문 평면을 공유하므로 한
/// 집합으로 비교한다. Cell 하위로는 내려가지 않아 중첩 표는 자연히 제외된다.
fn collect_top_level_table_spans(page_root: &RenderNode) -> Vec<(usize, f64, f64)> {
    fn push_if_table(node: &RenderNode, out: &mut Vec<(usize, f64, f64)>) {
        if !node.visible {
            return;
        }
        if let RenderNodeType::Table(tn) = &node.node_type {
            out.push((
                tn.para_index.unwrap_or(usize::MAX),
                node.bbox.y,
                node.bbox.y + node.bbox.height,
            ));
        }
    }
    let mut out = Vec::new();
    for child in &page_root.children {
        push_if_table(child, &mut out);
        if matches!(child.node_type, RenderNodeType::Body { .. }) {
            for col in &child.children {
                if !matches!(col.node_type, RenderNodeType::Column(_)) {
                    continue;
                }
                for item in &col.children {
                    push_if_table(item, &mut out);
                }
            }
        }
    }
    out
}

/// [#4515] 최상위 표 y 구간 중첩 검출. y 시작 순으로 정렬해 인접 쌍의
/// `위쪽 표 하단 - 아래쪽 표 상단 > threshold` 를 겹침으로 판정한다.
fn detect_table_overlaps(
    mut spans: Vec<(usize, f64, f64)>,
    threshold_px: f64,
) -> Vec<(usize, usize, f64, f64, f64, f64, f64)> {
    spans.sort_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal));
    let mut out = Vec::new();
    for w in spans.windows(2) {
        let (pa, a0, a1) = w[0];
        let (pb, b0, b1) = w[1];
        let overlap = a1 - b0;
        if overlap > threshold_px {
            out.push((pa, pb, a0, a1, b0, b1, overlap));
        }
    }
    out
}

/// 빈 TopAndBottom 표 host 문단의 조판부호를 표 시작 위치에 직접 그린다.
#[allow(clippy::too_many_arguments)]
fn push_empty_para_end_mark(
    engine: &LayoutEngine,
    tree: &mut PageLayoutContext,
    col_node: &mut RenderNode,
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    section_index: usize,
    para_index: usize,
    x: f64,
    y: f64,
    dpi: f64,
) {
    let char_shape_id = para
        .char_shape_id_at(0)
        .or_else(|| para.char_shapes.first().map(|cs| cs.char_shape_id));
    let mut style = char_shape_id
        .map(|id| resolved_to_text_style(styles, id, 0))
        .unwrap_or_default();
    let line_height = para
        .line_segs
        .first()
        .map(|seg| hwpunit_to_px(seg.line_height, dpi))
        .unwrap_or_else(|| style.font_size.max(13.3));

    if style.font_size <= 0.0 {
        style.font_size = line_height.max(13.3);
    }
    if style.font_family.is_empty() {
        style.font_family = "바탕".to_string();
    }

    let font_size = style.font_size.max(1.0);
    let line_height = line_height.max(font_size);
    let baseline = ensure_min_baseline(font_size * 0.8, font_size);
    let line_id = tree.next_id();
    // [hwpx-cowork] 2026-11-30 K9e: 줄 마디도 그 TextRun 과 같은 구역·문단 번호를 싣는다 — 없으면 그리기 나무 pi=0 으로
    // 나가 편집기가 pi 로 문단을 찾는 길(커서·선택)이 엉뚱한 문단(0)을 본다(사용자 문서 mwoi74·mwoip).
    let mut line_node = RenderNode::new(
        line_id,
        RenderNodeType::TextLine(TextLineNode::with_para(
            line_height,
            font_size,
            section_index,
            para_index,
        )),
        BoundingBox::new(x, y, font_size, line_height),
    );

    let run_id = tree.next_id();
    let run_node = RenderNode::new(
        run_id,
        RenderNodeType::TextRun(TextRunNode {
            text: String::new(),
            style,
            char_shape_id,
            para_shape_id: Some(para.para_shape_id),
            section_index: Some(section_index),
            para_index: Some(para_index),
            char_start: Some(0),
            cell_context: None,
            is_para_end: true,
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
        BoundingBox::new(x, y, 0.0, line_height),
    );
    line_node.children.push(run_node);
    // [hwpx-cowork] 2026-12-02 조판 부호 보기: 자리차지 표만 든 문단의 앵커 줄에 그 문단의 부호 표지(`[표]`, 같은 문단의 메모 …).
    // 한/글 2022 실측(codes-audit-20261202 codeonly 문단 25 — 줄 horzsize 0, 빈 줄 맨 앞 `[표]` 4칸). 글 줄이 따로 있는 문단은 그 줄이 갖는다.
    if code_labels::para_has_no_text_chars(para) {
        engine.insert_empty_line_code_labels(tree, col_node, &mut line_node, para, styles, section_index, para_index, &None);
    }
    col_node.children.push(line_node);
}

/// [Task #1027 Stage B] 문단이 vpos 보정을 무효화하는 overlay 개체를 포함하는지.
/// 글앞으로/글뒤로(InFrontOfText/BehindText) 또는 위아래(TopAndBottom)+vert=Para 인
/// 비-TAC Shape/Picture 는 vpos 에 개체 높이가 포함되어 과대하므로, 다음 항목의 vpos
/// 보정 base 산출에서 이 문단을 제외(bypass)한다. tac=true 는 LINE_SEG 에 통합되므로
/// 제외 대상 아님(#539). 렌더러·페이지네이터 공유.
/// 컨트롤이 실제로 놓인 줄 seg 인덱스 해석기 (#4531).
///
/// `control_index` 는 controls 배열 인덱스지 줄 인덱스가 아니다 — 비가시 컨트롤이
/// 끼면 어긋난다. `control_text_positions()`(텍스트-문자 좌표)와 `seg.text_start`
/// (UTF-16 유닛 좌표)를 `char_offsets` 로 같은 좌표계에 놓고 사영한다.
///
/// 텍스트와 `char_offsets`가 모두 없는 빈 TAC 캐리어는 예외다. 이 경우 컨트롤 위치는
/// 논리 1칸씩 증가하지만 HWP `LINE_SEG.text_start`는 컨트롤당 8-unit 원시 스트림을
/// 보존하므로, 그 단위로 환산해 소유 줄을 고른다.
pub(crate) fn control_line_seg_index(para: &Paragraph, control_index: usize) -> Option<usize> {
    match control_line_seg_index_with_storage(para, control_index, &crate::storage::Unbounded) {
        Ok(v) => v,
        Err(never) => match never {},
    }
}

pub(crate) fn control_line_seg_index_with_storage<S: crate::storage::Storage>(
    para: &Paragraph,
    control_index: usize,
    storage: &S,
) -> Result<Option<usize>, S::Error> {
    crate::storage::with_optional(|failure| {
        match para.line_segs.len() {
            0 => return None,
            1 => return Some(0),
            _ => {}
        }
        let positions =
            crate::storage::optional(para.try_control_text_positions(storage), failure)?;
        let p = *positions.get(control_index)?;
        if para.text.is_empty() && para.char_offsets.is_empty() {
            // [#8507] 완전 대응을 증명하지 못한 스트림(필드 범위 등)은 줄 재조판이 줄 시작을
            // 매기는 것과 같은 축 — 앞 컨트롤의 제어 슬롯 수 — 으로 센다. 글자 없는 문단의
            // 논리 위치 `p` 는 모든 컨트롤에서 0 이라, 필드 뒤 다음 줄로 넘긴 표도 첫 줄에 붙었다.
            let stream_pos = para
                .empty_control_stream_position(control_index)
                .map(|pos| pos as usize)
                .unwrap_or_else(|| {
                    para.controls[..control_index.min(para.controls.len())]
                        .iter()
                        .filter(|control| control.occupies_ctrl_char_slot())
                        .count()
                        .saturating_mul(crate::model::control::CTRL_CHAR_CODE_UNITS as usize)
                        .max(p.saturating_mul(8))
                });
            // [#5961] `stream_pos` 는 컨트롤당 8유닛인 HWP5 축이므로 `text_start` 도 올린다.
            return para
                .line_segs
                .iter()
                .enumerate()
                .rev()
                .find(|(idx, _)| para.line_seg_text_start(*idx) as usize <= stream_pos)
                .map(|(idx, _)| idx)
                .or(Some(0));
        }
        // 같은 논리 문자 뒤의 서로 다른 제어 슬롯도 각자의 원시 줄을 소유한다.
        // 보이는 문자 위치로 줄 시작을 압축하면 공백 뒤 여러 표가 마지막 줄에 몰린다.
        crate::storage::optional(
            crate::renderer::composer::control_slot_line_index_with_storage(
                para,
                control_index,
                storage,
            ),
            failure,
        )?
    })
}

pub(crate) fn para_is_floating_overlay_anchor(para: &Paragraph) -> bool {
    use crate::model::shape::TextWrap;
    if !para.text.trim().is_empty() || para.controls.is_empty() {
        return false;
    }
    let shape_floating = |tac: bool, wrap: TextWrap| -> bool {
        !tac && matches!(
            wrap,
            TextWrap::InFrontOfText | TextWrap::BehindText | TextWrap::Through
        )
    };
    para.controls.iter().all(|c| match c {
        Control::Shape(s) => shape_floating(s.common().treat_as_char, s.common().text_wrap),
        Control::Picture(pic) => shape_floating(pic.common.treat_as_char, pic.common.text_wrap),
        Control::Table(t) => {
            !t.common.treat_as_char
                && matches!(
                    t.layout_text_wrap(), // [hwpx-cowork] 2026-11-04 표 TIGHT/THROUGH = SQUARE
                    TextWrap::InFrontOfText
                        | TextWrap::BehindText
                        | TextWrap::Through
                        | TextWrap::Square
                )
        }
        _ => false,
    })
}

/// 문단 앞뒤에서 소비할 확정된 흐름 간격이다.
/// 각주처럼 별도 영역에서 선택한 문단은 측정과 배치에 같은 결과를 전달한다.
#[derive(Debug, Clone, Copy)]
pub(crate) struct ParagraphVerticalSpacing {
    pub before: f64,
    pub after: f64,
}

// [hwpx-cowork] 나뉜 칸에서 다음 조각으로 미룬 자리차지 개체 띠: (문서, 칸 포인터, 컷 유닛) → 띠 유닛.
// 행 컷(`advance_row_cut`)이 정하고 조각 높이·그리기가 같은 값을 읽는다. 조판(typeset)은 자기
// `LayoutEngine` 을 따로 만들므로 엔진 필드가 아니라 스레드 지역 표에 둔다. 한 WASM 인스턴스에 문서가
// 여럿 살 수 있어 키에 문서 id(`DocumentCore::split_cell_doc_id`)를 넣는다 — 조판·그리기 진입점이
// `split_cell_doc_scope` 로 지금 문서를 정하고, 조판 시작은 그 문서 몫만 비운다. 문서 id 는 한 번만 쓰이므로
// 해제된 문서의 칸 주소가 새 문서와 겹쳐도 맞물리지 않는다.
thread_local! {
    static SPLIT_CELL_DEFERRED_BANDS: std::cell::RefCell<std::collections::HashMap<(u64, usize, usize), usize>> =
        std::cell::RefCell::new(std::collections::HashMap::new());
    static SPLIT_CELL_CURRENT_DOC: std::cell::Cell<u64> = std::cell::Cell::new(0);
}

static SPLIT_CELL_NEXT_DOC_ID: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

/// 새 문서 id(1부터, 다시 쓰지 않음).
pub(crate) fn split_cell_new_doc_id() -> u64 {
    SPLIT_CELL_NEXT_DOC_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
}

/// 지금 조판·그리는 문서를 정한다. 돌려준 값이 사라지면 앞 문서로 되돌린다.
pub(crate) struct SplitCellDocScope(u64);

impl Drop for SplitCellDocScope {
    fn drop(&mut self) {
        let prev = self.0;
        SPLIT_CELL_CURRENT_DOC.with(|doc| doc.set(prev));
    }
}

pub(crate) fn split_cell_doc_scope(doc_id: u64) -> SplitCellDocScope {
    SplitCellDocScope(SPLIT_CELL_CURRENT_DOC.with(|doc| doc.replace(doc_id)))
}

/// 그 문서 몫만 비운다(조판 시작).
pub(crate) fn split_cell_deferred_bands_clear_doc(doc_id: u64) {
    SPLIT_CELL_DEFERRED_BANDS.with(|map| map.borrow_mut().retain(|(doc, _, _), _| *doc != doc_id));
}

/// [hwpx-cowork] 2026-12-22 그 문서에 남은 기록이 있는가 — 대부분의 문서는 없다.
pub(crate) fn split_cell_deferred_bands_any(doc_id: u64) -> bool {
    SPLIT_CELL_DEFERRED_BANDS.with(|map| map.borrow().keys().any(|(doc, _, _)| *doc == doc_id))
}

/// [hwpx-cowork] 2026-12-22 그 문서 몫 가운데 `live` 의 칸 것만 남긴다(이번에 다시 짜지 않는 칸).
pub(crate) fn split_cell_deferred_bands_retain(doc_id: u64, live: &std::collections::HashSet<usize>) {
    SPLIT_CELL_DEFERRED_BANDS.with(|map| {
        map.borrow_mut().retain(|(doc, cell, _), _| *doc != doc_id || live.contains(cell));
    });
}

pub(crate) fn split_cell_deferred_bands_insert(cell_key: usize, cut: usize, band: usize) {
    let doc = SPLIT_CELL_CURRENT_DOC.with(|doc| doc.get());
    SPLIT_CELL_DEFERRED_BANDS.with(|map| {
        map.borrow_mut().insert((doc, cell_key, cut), band);
    });
}

/// [hwpx-cowork] 2026-12-22 이 문서에서 칸 `cell_key` 에 적힌 (컷, 띠) — 조판 묶음이 칸 경로로 옮긴다.
pub(crate) fn split_cell_deferred_cuts_of_cell(cell_key: usize) -> Vec<(usize, usize)> {
    let doc = SPLIT_CELL_CURRENT_DOC.with(|doc| doc.get());
    SPLIT_CELL_DEFERRED_BANDS.with(|map| {
        map.borrow().iter().filter(|((d, key, _), _)| *d == doc && *key == cell_key).map(|((_, _, cut), band)| (*cut, *band)).collect()
    })
}

pub struct LayoutEngine {
    section_column_spacing_hu: std::cell::Cell<Option<i32>>,
    /// [hwpx-cowork] 2026-11-26 R6C: 그리는 쪽 구역의 줄 격자(HU, 0 = 없음 — `typeset::paragraph::grid::section_line_grid`).
    /// 저장 줄의 줄 위 덧붙임을 그리기가 셀 때 쓴다(`line_top_extra_px`).
    section_line_grid_hu: std::cell::Cell<i32>,
    /// [hwpx-cowork] 2026-12-26 본문 밖 목록(표가 든 글상자)을 새 고리로 짜는 문맥 — 구역 값과 칸 목록의 기억. 그 종류를 켠 문서의 쪽을 그리는 동안만 있다.
    list_setup: std::cell::RefCell<Option<(super::list_layout::ListSetup, std::sync::Arc<super::list_layout::ListMemo>)>>,
    /// [hwpx-cowork] 2026-12-26 지금 그리는 본문 도형 가운데 연결된 글상자의 몫(`share_linked_boxes`).
    linked_paints: std::cell::RefCell<record_paint::text_box::LinkedPaints>,
    /// DPI
    dpi: f64,
    /// Font selection이 확정한 slot→exact source를 layout session 수명에 공급한다.
    /// face parser는 보존하지 않고 immutable bytes만 소유해 self-reference를 피한다.
    exact_font_sources: crate::renderer::kerning::ExactFontSourceRegistry,
    /// Q3-D explicit opt-in slot request의 canonical snapshot. 공개 adapter와
    /// composer가 아직 소비하지 않으므로 product publication은 dormant다.
    horizontal_shaping_instance_requests:
        crate::renderer::shaping_context::HorizontalShapingInstanceRequestRegistry,
    /// 자동 번호 카운터
    auto_counter: std::cell::RefCell<AutoNumberCounter>,
    /// 문단 번호 상태
    numbering_state: std::cell::RefCell<NumberingState>,
    /// 투명선 표시 여부
    show_transparent_borders: std::cell::Cell<bool>,
    /// 잘림 보기: false이면 Body/셀 클립 해제
    clip_enabled: std::cell::Cell<bool>,
    /// 머리말/꼬리말 감추기 세트: (global_page_index, is_header)
    hidden_header_footer: std::cell::RefCell<std::collections::HashSet<(u32, bool)>>,
    /// [#5818] 현재 레이아웃 중인 셀에 어울림(Square 계열) float 그림/도형이 있는지.
    /// 셀 문단 줄이 저장 LINE_SEG cs/sw(wrap 배제 인코딩)를 존중할지 판정하는
    /// 셀-범위 신호 — layout_horizontal_cell_paragraphs 가 설정/복원한다.
    cell_has_square_float: std::cell::Cell<bool>,
    /// [hwpx-cowork] 지금 놓는 칸 문단의 떠 있는 개체 가로 기준 — layout_horizontal_cell_paragraphs 가
    /// 문단마다 설정하고 끝에서 되돌린다. `compute_table_x_position` 의 중첩 분기가 소비한다.
    pub(crate) nested_float_frame:
        std::cell::Cell<Option<super::float_placement::NestedFloatFrame>>,
    fixed_cell_body_placement: std::cell::Cell<Option<FixedCellBodyPlacement>>,
    fixed_cell_rowbreak_table: std::cell::Cell<Option<usize>>,
    /// [hwpx-cowork] 지금 놓는 본문·머리말 도형의 쪽 기준 영역(단, 본문, 용지) — `layout_shape` 가
    /// 설정하고 끝에서 되돌린다. 마지막 값은 그 도형의 앵커 문단 위 y. 글상자(·그 안 표 칸) 안에서
    /// 세로 기준이 쪽·종이이거나 '쪽 영역 안으로 제한'이 꺼진 개체는 한/글처럼 그릇을 벗어나 이 영역에 놓는다.
    pub(crate) hc_page_frame: std::cell::Cell<
        Option<(
            super::page_layout::LayoutRect,
            super::page_layout::LayoutRect,
            super::page_layout::LayoutRect,
            f64,
        )>,
    >,
    /// [#6175] 현재 구역의 용지/쪽 기준 어울림 개체 흐름 증거 — 본문 저장 행 admission의
    /// 외부 증거. 조판(TypesetEngine)과 같은 값을 써야 측정·페인트가 갈리지 않는다.
    body_float_carve_evidence: std::cell::RefCell<Vec<super::float_placement::FloatCarveEvidence>>,
    /// 총 쪽수 (머리말/꼬리말 필드 치환용)
    total_pages: std::cell::Cell<u32>,
    /// 현재 페이지 번호 (바탕쪽 글상자 쪽번호 치환용)
    current_page_number: std::cell::Cell<u32>,
    /// [Task #2102] 현재 렌더 중인 페이지가 소속 구역의 첫 쪽인지 여부.
    /// 쪽 배경의 **이미지 채우기**는 구역 첫 쪽에만 적용한다(한컴 실측 정합).
    /// 색/그라데이션 채우기·쪽 테두리선은 이 값과 무관하게 현행 유지.
    /// 기본값 true(=억제 없음)로 두어 렌더 경로 밖(테스트 등)의 기존 동작을 보존한다.
    current_page_is_section_first: std::cell::Cell<bool>,
    /// [#5717] 구역정의 "첫 쪽에만 테두리/배경 표시" (HWP5 flags bit 8/9,
    /// HWPX visibility SHOW_FIRST). (border, fill) 순. 기본 (false, false) =
    /// 제한 없음 — 전 쪽 적용(한글 실측: 156494214 테두리 3/3쪽).
    page_border_fill_first_page_only: std::cell::Cell<(bool, bool)>,
    /// 파일 이름 (머리말/꼬리말 필드 치환용)
    file_name: std::cell::RefCell<String>,
    /// 문단 테두리/배경 범위 수집
    /// (border_fill_id, x, y_start, width, y_end, top_inset, bottom_inset,
    ///  is_partial_start, is_partial_end, para_index)
    /// is_partial_start: 다른 컬럼/페이지에서 이어진 부분 (top edge 미렌더링)
    /// is_partial_end: 다음 컬럼/페이지로 이어지는 부분 (bottom edge 미렌더링)
    /// para_index: 본 range 가 속한 paragraph 인덱스 (Task #468: cross-column 박스 연속 검출용)
    para_border_ranges: std::cell::RefCell<
        Vec<(
            u16,
            f64,
            f64,
            f64,
            f64,
            f64,
            f64,
            bool,
            bool,
            usize,
            Vec<fill_background::ParagraphFillBand>,
        )>,
    >,
    /// 현재 단의 본문 글줄이 소비한 앞 간격·뒤 간격·마지막 줄간격. 항목 배정과 구분한다.
    paragraph_spacing_consumed:
        std::cell::RefCell<std::collections::HashMap<(usize, usize), (bool, bool, bool)>>,
    /// 셀 문단 큐가 본문/부모 셀과 분리된 범위 안인지 여부.
    collect_cell_para_borders: std::cell::Cell<bool>,
    /// 문단 외곽선 box geometry override (Task #463): wrap=Square 호스트 문단의
    /// 텍스트는 좁은 wrap_area 에서 layout 되지만, 외곽선은 원래 col_area 의
    /// 전체 너비로 그려야 PDF 와 일치한다 (인라인 floating 표를 박스가 둘러쌈).
    /// `layout_wrap_around_paras` 가 호출 직전에 Some(원래 col_area.x, col_area.width)
    /// 로 설정하고, 호출 직후 None 으로 복원한다.
    border_box_override: std::cell::Cell<Option<(f64, f64)>>,
    /// 레이아웃 검증 결과: 경계 초과 목록
    layout_overflows: std::cell::RefCell<Vec<LayoutOverflow>>,
    /// [#4515] 레이아웃 검증 결과: 최상위 표 y 겹침 목록
    layout_table_overlaps: std::cell::RefCell<Vec<LayoutTableOverlap>>,
    /// [Task #1046 Stage 3 Class B/C/D] 직전 렌더한 항목(표/문단)의 실제 콘텐츠 하단(y).
    /// 표 뒤/문단 끝에 더해지는 trailing 간격(줄간격/spacing_after/outer_margin)이
    /// 포함된 y_offset 과 달리, 콘텐츠(표 행/마지막 텍스트 줄)가 실제로 점유한 마지막
    /// y 다. overflow 검출이 페이지 바닥의 후행 간격을 콘텐츠 초과로 오판하지 않도록
    /// 이 값으로 비교한다(페이지네이터의 trailing_ls 정책 #359/#404 와 정합). 항목
    /// 디스패치마다 NaN 으로 리셋되고 표/문단 렌더에서만 설정된다.
    last_item_content_bottom: std::cell::Cell<f64>,
    /// 실제 마지막 흐름 줄 상자의 끝. 빈 줄의 점유와 가시 콘텐츠를 구분한다.
    last_item_flow_line_bottom: std::cell::Cell<f64>,
    /// [#7418] 지금 배치하는 표의 push-down 바닥(`host_text_content_bottom` 에서 온 값).
    pub(crate) table_push_floor: std::cell::Cell<Option<f64>>,
    /// 빈 줄 감추기로 높이 0 처리된 문단 인덱스 집합
    hidden_empty_paras: std::cell::RefCell<std::collections::HashSet<usize>>,
    /// [Task #1755] 지연 이월 표의 host 텍스트 줄이 typeset 에서 이월 전 쪽에
    /// PartialParagraph 로 pre-emit 된 문단 집합 — 마지막 fragment 뒤 host 렌더 억제.
    pre_emitted_host_paras: std::cell::RefCell<std::collections::HashSet<usize>>,
    /// [#2015] pre-emit 한 host 텍스트 높이(px) — vert_offset 이중계상 보정용.
    pre_emitted_host_heights: std::cell::RefCell<std::collections::HashMap<usize, f64>>,
    /// [hwpx-cowork] 2026-11-25 R4A P1: 지금 단에서 쪽 배치 목록의 겹침 피하기가 내린 개체 → 내린 양(px).
    /// 저장 줄 없는 문단의 글줄 띠(`generated_para_float_push_bands`)가 측정과 같은 자리를 쓴다.
    page_list_pushed: std::cell::RefCell<std::collections::HashMap<(usize, usize), f64>>,
    /// [hwpx-cowork] 2026-11-26: 지금 단의 배치 기록(쪽 나눔이 쓴 `ColumnContent::placement_records`).
    /// 본문 그림·도형 그리기가 다시 계산한 자리를 이 기록과 견주고 다르면 기록을 읽는다(`page_placement_list::record_check`).
    placement_records: std::cell::RefCell<
        std::collections::HashMap<(usize, usize), super::pagination::PlacementRecord>,
    >,
    /// [hwpx-cowork] 2026-12-23 본문 단을 그리는 동안의 본문 최상위 표마다의 길과 통째 기록(`record_paint::BodyTables`). 새 길이 꺼져 있거나
    /// 머리말·각주·글상자·칸처럼 본문이 아닌 목록을 그리는 동안은 없다.
    body_tables: std::cell::RefCell<Option<std::sync::Arc<record_paint::BodyTables>>>,
    /// [hwpx-cowork] 2026-12-23 새 표 길의 칸 문단을 그리는 동안, 줄 그리기가 기록에서 읽는 것(`record_paint::RecordLines`).
    record_cell: std::cell::RefCell<Option<record_paint::RecordLines>>,
    /// [hwpx-cowork] 2026-12-26 줄 고리가 앉힌 본문 문단을 그리는 동안, 글자처럼 개체마다 든 줄(`record_paint/body_objects.rs`).
    body_seats: std::cell::RefCell<Vec<record_paint::Seat>>,
    /// [hwpx-cowork] 2026-11-26 R6A: 지금 단의 그릇 안 쪽 기준 개체 기록(`ColumnContent::nested_page_owners`) — 나뉜 칸 그리기가 기록의 쪽 조각에서 그린다.
    pub(crate) nested_page_owners: std::cell::RefCell<Vec<(usize, usize, usize, bool)>>,
    /// [#7418] 같은 host 글의 내용 높이(마지막 줄간격 제외) — typeset 과 같은 값.
    pub(crate) pre_emitted_host_content_heights:
        std::cell::RefCell<std::collections::HashMap<usize, f64>>,
    /// 렌더용 가상 미주 문단 시작 인덱스
    endnote_para_base: std::cell::Cell<usize>,
    /// 가상 미주 문단별 원본 위치
    endnote_para_sources: std::cell::RefCell<Vec<EndnoteParaSource>>,
    /// [#7665] 미주의 첫 문단(번호 장식을 받는 문단, 조판 `ep_idx == 0`)인 렌더 문단 번호.
    /// 새 문항 제목 판정의 소유 경계 — `set_endnote_para_sources` 에서 한 번 만든다.
    endnote_note_first_paras: std::cell::RefCell<std::sync::Arc<std::collections::HashSet<usize>>>,
    /// [Task #1246] 현재 섹션 미주의 between-notes 마진(HWPUNIT, 0=미적용). HeightCursor 가 미주
    /// 사이 min-gap 보정(gap 부족 시 끌어올림)에 사용한다. 섹션 렌더 셋업마다 갱신.
    endnote_between_notes_hu: std::cell::Cell<i32>,
    /// 현재 섹션 미주의 정규화된 "구분선 위" 마진(HWPUNIT).
    endnote_separator_above_hu: std::cell::Cell<i32>,
    /// 현재 섹션 미주의 정규화된 "구분선 아래" 마진(HWPUNIT).
    endnote_separator_below_hu: std::cell::Cell<i32>,
    /// 현재 활성 필드 위치 — 안내문 렌더링 스킵용
    /// (section_idx, 본문 부모 para_idx, control_idx, cell_path)
    /// cell_path: 셀 내 필드일 경우 Some(Vec<(ctrl, cell, para)>)
    active_field:
        std::cell::RefCell<Option<(usize, usize, usize, Option<Vec<(usize, usize, usize)>>)>>,
    /// 조판부호 표시 여부
    show_control_codes: std::cell::Cell<bool>,
    /// 현재 페이지 용지 너비 (표 HorzRelTo::Paper 위치 계산용)
    current_paper_width: std::cell::Cell<f64>,
    /// 현재 페이지 본문 영역 (표 HorzRelTo::Page / VertRelTo::Page 위치 계산용)
    /// (x, y, width, height). 미설정 시 (0, 0, 0, 0) — 호출부에서 col_area로 폴백.
    current_body_area: std::cell::Cell<(f64, f64, f64, f64)>,
    /// [hwpx-cowork] 2026-11-26: 호환 `extendVertLimitToPageMargins` — `build_render_tree` 가
    /// 문서 스타일의 `flow_options` 로 정한다. 자리 식(`compute_object_position`)이 문단 기준 음수 세로 오프셋에 쓴다.
    extend_vert_limit: std::cell::Cell<bool>,
    /// 현재 페이지의 물리 높이 (px).
    ///
    /// [#3637] 셀 안 넘침 진단의 기준선이다. 본문 하단이 아니라 **쪽 하단**이어야 한다 —
    /// 본문 하단과 쪽 하단 사이(아래 여백·꼬리말 영역)에 그려진 글자는 실제로 보이므로
    /// 결함이 아니다. 본문 하단으로 재면 그 구간이 통째로 오탐이 된다.
    current_page_height: std::cell::Cell<f64>,
    /// [#3668] `LAYOUT_OVERFLOW_CELL` 발생 줄 수 누적. 셀 안 줄의 윗변이 쪽 하단 밖
    /// = 그 줄 확정 소실. stderr 진단과 같은 조건에서만 증가하며,
    /// `take_overflow_cell_lines` 로 읽으면서 리셋한다.
    overflow_cell_lines: std::cell::Cell<u32>,
    /// HWP3-origin HWP5 변환본 여부.
    /// [#2403] 소스분기 질의 표면 — set_layout_profile 로 배선 (종전 hwp3_variant/
    /// hwpx_source Cell 2개 통합).
    profile: std::cell::Cell<crate::model::provenance::LayoutCompatibilityProfile>,
    /// HWP3 원본 및 HWP3-origin HWP5 변환본의 본문 흐름 spacing_before 보정 여부.
    use_hwp3_origin_flow_spacing_before: std::cell::Cell<bool>,
    /// [#2308] Source IR로부터 재생성되는 render-only width/TAC projection.
    /// 논리 path가 권위 key이고 이 엔진은 hot-path pointer index만 조회한다.
    render_normalization: std::cell::RefCell<
        std::sync::Arc<crate::renderer::render_normalization::RenderNormalizationOverlay>,
    >,
    /// [Task #1728 v2] RowBreak 셀-내 continuation 조각의 첫 가시 문단에서만 set.
    /// 이 문단은 셀-상단(is_column_top)이고 셀-상대 인덱스>0 이지만, 한컴은 앞 간격
    /// (spacing_before)을 유지하므로 column-top 트림을 우회해 전량 적용한다.
    keep_continuation_column_top_spacing_before: std::cell::Cell<bool>,
    /// [#5601] 셀 저장-앵커 스냅이 `para_y = anchored − spacing_before` 로 준비한
    /// 문단에서만 set. 스냅 계약은 composed 가 spacing_before 를 재가산하는 것인데,
    /// Center/Bottom 셀의 column-top 문단은 suppress 플래그가 그 재가산까지 막아
    /// 앞 간격이 통째로 유실된다(00451 제목 −26px). 이 토글이 켜진 문단은
    /// column-top 트림을 우회해 전량 재가산하고, 읽는 즉시 clear 된다.
    reapply_snap_anchored_spacing_before: std::cell::Cell<bool>,
    /// 측정/원본 사다리가 확인한 현재 문단의 앞 간격을 한 번 소비한다.
    /// 현재 항목만 소유하며 다른 문단의 트림 계약은 유지한다.
    confirmed_paragraph_spacing: std::cell::Cell<Option<(usize, f64)>>,
    /// HWPX `Preview/PrvImage.png` 원본. HMapsi OLE처럼 일반 preview stream이 없는
    /// legacy 객체의 제한적 첫 페이지 fallback에 사용한다.
    hwpx_page_preview: std::cell::RefCell<Option<PagePreviewImage>>,
    /// 중첩 표 본체 높이 — (표 주소, 스타일 주소) 키. `cell_units_cache` 와 같은 경계에서
    /// 비우고, 셀 편집 무효화 때는 통째로 비운다.
    nested_table_body_height_cache:
        std::cell::RefCell<std::collections::HashMap<(usize, usize), f64>>,
    /// [#4149] Derived verdict keyed by source paragraph identity and actual
    /// cell width. This lives for the layout session and is cleared at the same
    /// source/style invalidation boundary as the other pointer-keyed caches.
    single_line_overflow_cache: super::composer::SingleLineOverflowCache,
    // [hwpx-cowork] 문서가 쥔 칸 문단 줄 구성 기억(`composer::cell_compose_memo`). 없으면(진단·보조 엔진) 늘 새로 계산한다.
    // [hwpx-cowork] 문서가 쥔 문단 프레임 재구성 기억(`composer::frame_memo`). 없으면 늘 새로 계산한다.
    frame_memo: std::cell::RefCell<Option<std::sync::Arc<super::composer::frame_memo::FrameMemo>>>,
    section_tab_key: std::cell::Cell<u64>,
}

mod anchored_cell_paint;
mod body_column; // [hwpx-cowork] 2026-12-27 본문 단은 쪽 나눔이 정한 자리에 그리기만 한다
mod body_objects;
mod border_geometry;
mod border_rendering;
mod code_labels; // [hwpx-cowork] 조판 부호 보기 표지
mod column_separators;
mod fill_background;
mod fixed_textbox_flow;
mod footnote_objects; // [hwpx-cowork] 각주 안 개체 배치
mod floating_equation;
mod footnote_frames;
mod header_footer_layout;
mod hidden_paragraph_marker;
mod host_rows; // [hwpx-cowork] 2026-12-26 글과 한 문단인 새 길 글자처럼 표
mod note_reference;
pub(crate) use note_reference::{note_marker_advance_px, note_marker_list_advance_px}; // [hwpx-cowork] 2026-12-01 줄 채우기도 읽음
mod note_separator;
mod paragraph_border;
mod paragraph_layout;
mod picture_border;
mod picture_effects; // [hwpx-cowork] 그림 효과(그림자·네온) 공통 결정 — 한/글 2022 실측
mod textart; // [hwpx-cowork] 글맵시 기본 그리기(글을 상자에 맞춰 늘림) — 한/글 2022 실측
mod picture_footnote;
pub(crate) mod record_paint; // [hwpx-cowork] 2026-12-23 새 표 길의 그리기(표 조각 기록만 읽음)
mod shape_layout;
mod stored_tac_frame;
mod table_cell_content;
mod table_host_notes; // [hwpx-cowork] 2026-12-26 글 없이 안쪽 표와 번호만 든 칸 문단의 각주·미주 번호
pub(crate) mod table_layout;
mod kopub_symbol_metrics;
mod leader_tab;
mod table_partial;
mod table_rows;
pub(crate) mod terminal_tracking;
mod text_measurement;
mod utils;

pub(crate) use super::composer::shape_caption_for_layout;
pub(crate) use paragraph_layout::ensure_min_baseline;
pub(crate) use paragraph_layout::leading_endnote_prefix_geometry;
pub(crate) use paragraph_layout::{assign_numbering_markers, bullet_marker_text, list_marker_geometry};
pub(crate) use shape_layout::{
    normalized_single_line_inline_textbox_host,
    normalized_single_line_inline_textbox_host_with_storage,
};
pub(crate) use table_layout::border_style_has_diagonal;
pub(crate) use utils::extract_picture_transform;
// [#4149] 셀 커서 fast path 프로브 (document_core::queries::cursor_rect 전용)
pub(crate) use terminal_tracking::glyph_letter_spacing_advance;
pub(crate) use text_measurement::{
    char_width_decision, compute_char_positions, compute_glyph_fit_positions, estimate_text_width,
    estimate_text_width_exact, estimate_text_width_unrounded,
    estimate_text_width_unrounded_with_storage, extract_tab_leaders_with_extended,
    explicit_non_right_stop_beyond_edge, find_next_tab_stop, hancom_regenerated_space_width,
    has_hft_bold_tracking, is_cjk_char,
    is_halfwidth_cjk_quote, kopub_declared_space_em, kopub_space_advance_em,
    resolved_letter_spacing, resolved_to_text_style, split_into_clusters,
    trace_char_width_decisions, try_resolved_to_text_style, verified_source_projection_face,
    verified_source_projection_text, CharWidthDecision,
    local_grid_letter_spacing_px,
};
// [#6060] forces_halfwidth_cjk_quote 는 통합 테스트
// (tests/cases/issue_6060_cjk_quote_paint_measure_parity.rs) 에서 측정-페인트 정합을
// 직접 검증한다 — pub 노출.
pub use text_measurement::forces_halfwidth_cjk_quote;
pub use text_measurement::forces_halfwidth_punct_paint;
pub use text_measurement::{EmbeddedTextMeasurer, TextMeasurer};
// [Task #826] map_pua_bullet_char 는 통합 테스트 (tests/issue_826.rs) 에서 직접 검증
// (PUA substitution 매핑 정합) — pub 노출.
pub(crate) use border_geometry::page_border_rect;
pub(crate) use border_rendering::{border_width_to_px, create_border_line_nodes};
pub use paragraph_layout::map_pua_bullet_char;
// para_relative_float_table_lead 는 통합 테스트(tests/issue_6697_square_float_lead.rs)
// 에서 어울림 wrap 리드 계약을 직접 검증한다.
pub use table_layout::para_relative_float_table_lead;
pub(crate) use utils::{
    default_outline_numbering, drawing_to_line_style, drawing_to_shape_style,
    expand_numbering_format, find_bin_data, find_bin_data_bytes, find_bin_data_index,
    format_page_number, layout_rect_to_bbox, picture_display_size_hu, picture_flow_frame_size_hu,
    resolve_numbering_id,
};

#[cfg(test)]
mod integration_tests;
#[cfg(test)]
mod tests;


impl LayoutEngine {
    pub fn new(dpi: f64) -> Self {
        Self {
            dpi,
            exact_font_sources: crate::renderer::kerning::ExactFontSourceRegistry::default(),
            horizontal_shaping_instance_requests:
                crate::renderer::shaping_context::HorizontalShapingInstanceRequestRegistry::default(
                ),
            auto_counter: std::cell::RefCell::new(AutoNumberCounter::new()),
            numbering_state: std::cell::RefCell::new(NumberingState::default()),
            show_transparent_borders: std::cell::Cell::new(false),
            clip_enabled: std::cell::Cell::new(true),
            hidden_header_footer: std::cell::RefCell::new(std::collections::HashSet::new()),
            cell_has_square_float: std::cell::Cell::new(false),
            nested_float_frame: std::cell::Cell::new(None),
            fixed_cell_body_placement: std::cell::Cell::new(None),
            fixed_cell_rowbreak_table: std::cell::Cell::new(None),
            hc_page_frame: std::cell::Cell::new(None),
            body_float_carve_evidence: std::cell::RefCell::new(Vec::new()),
            section_column_spacing_hu: std::cell::Cell::new(None),
            section_line_grid_hu: std::cell::Cell::new(0),
            list_setup: Default::default(),
            linked_paints: Default::default(),
            total_pages: std::cell::Cell::new(0),
            current_page_number: std::cell::Cell::new(0),
            current_page_is_section_first: std::cell::Cell::new(true),
            page_border_fill_first_page_only: std::cell::Cell::new((false, false)),
            file_name: std::cell::RefCell::new(String::new()),
            para_border_ranges: std::cell::RefCell::new(Vec::new()),
            paragraph_spacing_consumed: std::cell::RefCell::new(std::collections::HashMap::new()),
            collect_cell_para_borders: std::cell::Cell::new(false),
            border_box_override: std::cell::Cell::new(None),
            layout_overflows: std::cell::RefCell::new(Vec::new()),
            layout_table_overlaps: std::cell::RefCell::new(Vec::new()),
            last_item_content_bottom: std::cell::Cell::new(f64::NAN),
            last_item_flow_line_bottom: std::cell::Cell::new(f64::NAN),
            table_push_floor: std::cell::Cell::new(None),
            hidden_empty_paras: std::cell::RefCell::new(std::collections::HashSet::new()),
            pre_emitted_host_paras: std::cell::RefCell::new(std::collections::HashSet::new()),
            pre_emitted_host_heights: std::cell::RefCell::new(std::collections::HashMap::new()),
            page_list_pushed: std::cell::RefCell::new(std::collections::HashMap::new()),
            placement_records: std::cell::RefCell::new(std::collections::HashMap::new()),
            body_tables: std::cell::RefCell::new(None),
            record_cell: std::cell::RefCell::new(None),
            body_seats: std::cell::RefCell::new(Vec::new()),
            nested_page_owners: std::cell::RefCell::new(Vec::new()),
            pre_emitted_host_content_heights: std::cell::RefCell::new(
                std::collections::HashMap::new(),
            ),
            endnote_para_base: std::cell::Cell::new(usize::MAX),
            endnote_para_sources: std::cell::RefCell::new(Vec::new()),
            endnote_note_first_paras: Default::default(),
            endnote_between_notes_hu: std::cell::Cell::new(0),
            endnote_separator_above_hu: std::cell::Cell::new(0),
            endnote_separator_below_hu: std::cell::Cell::new(0),
            active_field: std::cell::RefCell::new(None),
            show_control_codes: std::cell::Cell::new(false),
            current_paper_width: std::cell::Cell::new(0.0),
            current_body_area: std::cell::Cell::new((0.0, 0.0, 0.0, 0.0)),
            extend_vert_limit: std::cell::Cell::new(false),
            current_page_height: std::cell::Cell::new(0.0),
            overflow_cell_lines: std::cell::Cell::new(0),
            profile: std::cell::Cell::new(Default::default()),
            use_hwp3_origin_flow_spacing_before: std::cell::Cell::new(false),
            render_normalization: std::cell::RefCell::new(std::sync::Arc::new(
                crate::renderer::render_normalization::RenderNormalizationOverlay::default(),
            )),
            keep_continuation_column_top_spacing_before: std::cell::Cell::new(false),
            reapply_snap_anchored_spacing_before: std::cell::Cell::new(false),
            confirmed_paragraph_spacing: std::cell::Cell::new(None),
            hwpx_page_preview: std::cell::RefCell::new(None),
            nested_table_body_height_cache: std::cell::RefCell::new(
                std::collections::HashMap::new(),
            ),
            single_line_overflow_cache: Default::default(),
            frame_memo: std::cell::RefCell::new(None),
            section_tab_key: Default::default(),
        }
    }

    // [hwpx-cowork] 문서의 문단 프레임 재구성 기억을 이 엔진에 건다(수명·무효화는 문서가 맡는다).
    pub(crate) fn set_frame_memo(
        &self,
        memo: Option<std::sync::Arc<super::composer::frame_memo::FrameMemo>>,
    ) {
        *self.frame_memo.borrow_mut() = memo;
    }

    /// [hwpx-cowork] 지금 걸린 문단 프레임 재구성 기억(쪽 나무의 본문 문단 배치가 쓴다).
    pub(crate) fn frame_memo(
        &self,
    ) -> Option<std::sync::Arc<super::composer::frame_memo::FrameMemo>> {
        self.frame_memo.borrow().clone()
    }

    // [hwpx-cowork] 편집을 거친 문서도 PDF 요청의 HWP 저장 예산으로 다시 들어올 수 있다.
    // 저장 중에만 캐시를 떼고 오류로 돌아오는 경우에도 원래 편집 환경을 복구한다(칸 문단·프레임 재구성 기억 둘 다).
    #[cfg(feature = "pdf-import")]
    pub(crate) fn suspend_layout_memos(&self) -> impl Drop + '_ {
        use super::composer::frame_memo::FrameMemo;
        use std::sync::Arc;
        struct Restore<'a>(
            &'a LayoutEngine,
            Option<Arc<FrameMemo>>,
        );
        impl Drop for Restore<'_> {
            fn drop(&mut self) {
                self.0.set_frame_memo(self.1.take());
            }
        }
        Restore(self, self.frame_memo.take())
    }

    /// [Task #1949] 셀 단위 레이아웃 캐시를 비운다. 문서 재조판 등 IR 이 바뀌는
    /// 경계에서 호출해 포인터 키 재사용으로 인한 오재사용을 방지한다.
    pub fn clear_layout_caches(&self) {
        self.nested_table_body_height_cache.borrow_mut().clear();
        self.single_line_overflow_cache.clear();
    }

    pub(crate) fn register_exact_font_source(
        &mut self,
        slot: crate::renderer::kerning::ExactFontSlot,
        bytes: &[u8],
        face_index: u32,
    ) -> Result<
        crate::renderer::kerning::ExactFontRegistryRegistration,
        crate::renderer::kerning::ExactFontRegistryError,
    > {
        self.exact_font_sources.register(
            slot,
            crate::renderer::kerning::ExactFontSource { bytes, face_index },
        )
    }

    pub(crate) fn clear_exact_font_sources(&mut self) -> bool {
        let sources_cleared = self.exact_font_sources.clear();
        let requests_cleared = self.horizontal_shaping_instance_requests.clear();
        sources_cleared || requests_cleared
    }

    /// Q3-D internal command owner. The public native/WASM surface remains
    /// unopened until the activation matrix is approved. Validation and
    /// canonicalization complete before this mutates the request snapshot.
    #[allow(dead_code)]
    pub(crate) fn set_horizontal_shaping_instance_request_dormant(
        &mut self,
        slot: crate::renderer::kerning::ExactFontSlot,
        variations: &[crate::renderer::shaping::ShapingVariation],
    ) -> Result<
        crate::renderer::shaping_context::HorizontalShapingInstanceRequestRegistration,
        crate::renderer::shaping_context::HorizontalShapingInstanceRequestError,
    > {
        self.horizontal_shaping_instance_requests.set_verified(
            &self.exact_font_sources,
            slot,
            variations,
        )
    }

    pub(crate) fn clear_horizontal_shaping_instance_request(
        &mut self,
        slot: crate::renderer::kerning::ExactFontSlot,
    ) -> bool {
        self.horizontal_shaping_instance_requests.remove(slot)
    }

    pub(crate) fn horizontal_shaping_instance_request(
        &self,
        slot: crate::renderer::kerning::ExactFontSlot,
    ) -> Option<&[crate::renderer::shaping::ShapingVariation]> {
        self.horizontal_shaping_instance_requests
            .request_slice_for_slot(slot)
    }

    pub(crate) fn horizontal_shaping_instance_request_counts(&self) -> (usize, u64) {
        (
            self.horizontal_shaping_instance_requests.request_count(),
            self.horizontal_shaping_instance_requests.generation(),
        )
    }

    pub(crate) fn exact_font_source_handle(
        &self,
        slot: crate::renderer::kerning::ExactFontSlot,
    ) -> Option<&crate::renderer::kerning::ExactFontSourceHandle> {
        self.exact_font_sources.handle_for_slot(slot)
    }

    pub(crate) fn exact_font_source_session(
        &self,
    ) -> crate::renderer::kerning::KerningSourceSession<'_> {
        crate::renderer::kerning::KerningSourceSession::new(&self.exact_font_sources)
    }

    pub(crate) fn exact_font_layout_session(
        &self,
    ) -> crate::renderer::kerning::KerningLayoutSession<'_> {
        crate::renderer::kerning::KerningLayoutSession::new(&self.exact_font_sources)
    }

    /// [hwpx-cowork] T1b: Copy the font inputs and start with empty layout and shaping caches.
    pub(crate) fn for_layout_trace(&self) -> Self {
        let mut layout = Self::new(self.dpi);
        layout.exact_font_sources = self.exact_font_sources.clone();
        layout.horizontal_shaping_instance_requests =
            self.horizontal_shaping_instance_requests.clone();
        layout
    }

    /// HeightMeasurer, TypesetEngine, page-tree LayoutEngine, edit reflow가 한
    /// transaction에서 같은 slot/source 결정을 읽도록 immutable snapshot을 만든다.
    /// Source payload는 Arc라 복제되지 않는다.
    pub(crate) fn exact_font_measurement_context_snapshots(
        &self,
    ) -> (
        Option<std::sync::Arc<crate::renderer::kerning::KerningMeasurementContext>>,
        Option<std::sync::Arc<crate::renderer::shaping_context::HorizontalShapingContext>>,
    ) {
        if self.exact_font_sources.slot_count() == 0 {
            return (None, None);
        }
        let registry = self.exact_font_sources.clone();
        (
            Some(std::sync::Arc::new(
                crate::renderer::kerning::KerningMeasurementContext::new(registry.clone()),
            )),
            Some(std::sync::Arc::new(
                crate::renderer::shaping_context::HorizontalShapingContext::with_instance_requests(
                    registry,
                    self.horizontal_shaping_instance_requests.clone(),
                ),
            )),
        )
    }

    /// Q4-D2 vertical table-cell activation snapshot. The registry clone keeps
    /// immutable font bytes in Arc storage and cannot observe later host
    /// registration changes during the page transaction.
    pub(crate) fn vertical_shaping_context_snapshot(
        &self,
    ) -> Option<crate::renderer::shaping_vertical::VerticalShapingContext> {
        if self.exact_font_sources.slot_count() == 0 {
            None
        } else {
            Some(
                crate::renderer::shaping_vertical::VerticalShapingContext::new(
                    self.exact_font_sources.clone(),
                ),
            )
        }
    }

    pub(crate) fn exact_font_source_registry_counts(&self) -> (usize, usize, usize, u64) {
        (
            self.exact_font_sources.slot_count(),
            self.exact_font_sources.source_count(),
            self.exact_font_sources.total_source_bytes(),
            self.exact_font_sources.generation(),
        )
    }

    pub(crate) fn exact_font_source_bytes_for_resource_key(
        &self,
        key: &str,
    ) -> Option<std::sync::Arc<[u8]>> {
        let (byte_len, digest) = crate::paint::parse_font_blob_resource_key(key)?;
        if byte_len > crate::paint::MAX_PORTABLE_FONT_BLOB_BYTES {
            return None;
        }
        self.exact_font_sources
            .source_arc_matching(byte_len, |bytes| {
                crate::paint::resource_digest_hex(bytes) == digest
            })
    }

    pub(crate) fn set_render_normalization_overlay(
        &self,
        overlay: std::sync::Arc<crate::renderer::render_normalization::RenderNormalizationOverlay>,
    ) {
        *self.render_normalization.borrow_mut() = overlay;
    }

    pub(crate) fn set_section_tab_key(&self, key: u64) {
        if self.section_tab_key.replace(key) != key {
            self.clear_layout_caches();
        }
    }

    pub(crate) fn set_section_column_spacing_hu(&self, spacing: i32) {
        if self.section_column_spacing_hu.replace(Some(spacing)) != Some(spacing) {
            self.clear_layout_caches();
        }
    }

    /// [hwpx-cowork] 2026-11-26 R6C: 구역 줄 격자 — 바뀌면 그리기 기억을 비운다(구역 단 간격과 같은 꼴).
    pub(crate) fn set_section_line_grid_hu(&self, grid: i32) {
        if self.section_line_grid_hu.replace(grid) != grid {
            self.clear_layout_caches();
        }
    }

    /// [hwpx-cowork] 2026-12-26 본문 밖 목록을 짤 문맥([`DocumentCore::site_list_setup`](crate::document_core::DocumentCore)).
    pub(crate) fn set_list_setup(&self, setup: Option<(super::list_layout::ListSetup, std::sync::Arc<super::list_layout::ListMemo>)>) {
        *self.list_setup.borrow_mut() = setup;
    }

    pub(crate) fn section_line_grid_hu(&self) -> i32 {
        self.section_line_grid_hu.get()
    }

    #[inline]
    pub(crate) fn render_table_width_scale(&self, table: &crate::model::table::Table) -> f64 {
        self.render_normalization
            .borrow()
            .nested_table_width_scale(table)
    }

    /// 기본 DPI(96)로 생성
    pub fn with_default_dpi() -> Self {
        Self::new(DEFAULT_DPI)
    }

    /// 레이아웃 검증 결과 조회 및 리셋
    pub fn take_overflows(&self) -> Vec<LayoutOverflow> {
        self.layout_overflows.borrow_mut().drain(..).collect()
    }

    /// [#3668] `LAYOUT_OVERFLOW_CELL` 누적 줄 수 조회 및 리셋.
    /// 페이지 렌더 경계마다 읽으면 페이지 단위 귀속이 된다.
    pub fn take_overflow_cell_lines(&self) -> u32 {
        self.overflow_cell_lines.replace(0)
    }

    /// [#4515] 최상위 표 y 겹침 검증 결과 조회 및 리셋
    pub fn take_table_overlaps(&self) -> Vec<LayoutTableOverlap> {
        self.layout_table_overlaps.borrow_mut().drain(..).collect()
    }

    /// [#4515] 최상위 표 y 겹침 기록
    fn record_table_overlap(&self, overlap: LayoutTableOverlap) {
        eprintln!("{}", overlap);
        self.layout_table_overlaps.borrow_mut().push(overlap);
    }

    pub(crate) fn is_body_flow_col_area(&self, col_area: &LayoutRect) -> bool {
        let (_, body_y, _, body_h) = self.current_body_area.get();
        body_h > 0.0 && (col_area.y - body_y).abs() < 1.0 && (col_area.height - body_h).abs() < 1.0
    }

    fn object_stable_index(para_index: usize, control_index: usize) -> u32 {
        ((para_index.min(u16::MAX as usize) as u32) << 16)
            | control_index.min(u16::MAX as usize) as u32
    }

    fn render_layer_from_common(
        common: &CommonObjAttr,
        para_index: usize,
        control_index: usize,
    ) -> RenderLayerInfo {
        RenderLayerInfo::new(
            Some(common.text_wrap),
            common.z_order,
            Self::object_stable_index(para_index, control_index),
        )
        .with_placement_level(Self::placement_level_from_common(common))
    }

    /// [hwpx-cowork] 2026-11-25 한/글이 개체를 쪽 배치 목록에 끼우는 차수:
    /// 글자처럼 → 2, 문단 기준이면 '본문 제한 끔 + 글 뒤/앞' → 2 아니면 1, 그 밖(쪽·종이 기준)은 글 뒤/앞 → 2 아니면 0.
    /// 그리기 동률(같은 층·같은 zOrder)의 열쇠로만 쓴다(`paint_tie_path_for_node`) — 조판 좌표는 바꾸지 않는다.
    fn placement_level_from_common(common: &CommonObjAttr) -> u8 {
        let behind_or_front = matches!(common.text_wrap, TextWrap::BehindText | TextWrap::InFrontOfText);
        if common.treat_as_char {
            2
        } else if matches!(common.vert_rel_to, VertRelTo::Para) {
            if !common.flow_with_text && behind_or_front { 2 } else { 1 }
        } else if behind_or_front {
            2
        } else {
            0
        }
    }

    fn render_layer_from_control(
        control: &Control,
        para_index: usize,
        control_index: usize,
    ) -> Option<RenderLayerInfo> {
        match control {
            Control::Shape(shape) => Some(Self::render_layer_from_common(
                shape.common(),
                para_index,
                control_index,
            )),
            Control::Picture(picture) => Some(Self::render_layer_from_common(
                &picture.common,
                para_index,
                control_index,
            )),
            Control::Table(table) => Some(Self::render_layer_from_common(
                &table.common,
                para_index,
                control_index,
            )),
            Control::Equation(equation) => Some(Self::render_layer_from_common(
                &equation.common,
                para_index,
                control_index,
            )),
            _ => None,
        }
    }

    fn control_common_attr(control: &Control) -> Option<&CommonObjAttr> {
        match control {
            Control::Shape(shape) => Some(shape.common()),
            Control::Picture(picture) => Some(&picture.common),
            Control::Table(table) => Some(&table.common),
            Control::Equation(equation) => Some(&equation.common),
            _ => None,
        }
    }

    fn master_background_common_attr(control: &Control) -> Option<&CommonObjAttr> {
        match control {
            Control::Shape(shape) => Some(shape.common()),
            Control::Picture(picture) => Some(&picture.common),
            _ => None,
        }
    }

    fn render_layer_from_master_control(
        &self,
        control: &Control,
        para_index: usize,
        control_index: usize,
        paper_area: &LayoutRect,
        body_area: &LayoutRect,
    ) -> Option<RenderLayerInfo> {
        let common = Self::control_common_attr(control)?;
        let mut layer =
            Self::render_layer_from_common(common, para_index, control_index).for_master_page();
        if Self::master_background_common_attr(control).is_some_and(|common| {
            self.is_master_paper_background_control(common, paper_area, body_area)
        }) {
            layer.text_wrap = Some(TextWrap::BehindText);
        }
        Some(layer)
    }

    fn is_master_paper_background_control(
        &self,
        common: &CommonObjAttr,
        paper_area: &LayoutRect,
        body_area: &LayoutRect,
    ) -> bool {
        if !matches!(common.text_wrap, TextWrap::InFrontOfText) {
            return false;
        }
        if !matches!(common.horz_rel_to, HorzRelTo::Paper)
            || !matches!(common.vert_rel_to, VertRelTo::Paper)
        {
            return false;
        }

        let (width, height) = self.resolve_object_size(common, paper_area, body_area, paper_area);
        let (x, y) = self.compute_object_position(
            common,
            width,
            height,
            paper_area,
            paper_area,
            body_area,
            paper_area,
            paper_area.y,
            Alignment::Left,
        );

        let near_origin = (x - paper_area.x).abs() <= 1.0 && (y - paper_area.y).abs() <= 1.0;
        let covers_paper = width >= paper_area.width * 0.95 && height >= paper_area.height * 0.95;
        near_origin && covers_paper
    }

    fn push_layered_paper_children(
        paper_images: &mut Vec<RenderNode>,
        temp_parent: &mut RenderNode,
        layer: RenderLayerInfo,
    ) {
        for mut child in temp_parent.children.drain(..) {
            child.set_layer(layer);
            paper_images.push(child);
        }
    }

    fn render_layer_plane(layer: Option<RenderLayerInfo>) -> u8 {
        match layer.and_then(|layer| layer.text_wrap) {
            Some(TextWrap::BehindText) => 1,
            Some(TextWrap::InFrontOfText) => 3,
            _ => 2,
        }
    }

    /// 종이 기준 렌더 노드의 정렬키 `(plane, z_order, doc_path)`.
    /// 레이아웃 쿼리(`get_page_control_layout_native`)가 컨트롤별 plane/zOrder/stableIndex 를
    /// 프런트 히트테스트에 노출할 때 재사용한다(렌더 정렬과 단일 진실 원천 유지). [Task #1280 v2]
    ///
    /// [#4334] 세 번째 원소는 더 이상 `RenderLayerInfo.stable_index`(패킹된 u32,
    /// layer 없으면 `node.id` 폴백) 가 아니라 [`crate::renderer::render_tree::doc_path_for_node`]
    /// 가 노드 자신의 필드(para/control/cell 경로)에서 직접 유도하는 [`DocPath`]다 —
    /// `next_id()` 카운터를 전혀 참조하지 않는다. layer 있는 노드와 없는 노드가 예전엔
    /// 서로 다른 수 공간(패킹된 u32 vs 카운터)을 썼지만 이제 하나의 좌표계를 공유한다.
    /// 문서 위치를 유도할 수 없는 노드는 빈 경로로 폴백한다 — 빈 배열은 사전식
    /// 비교에서 항상 최솟값이라 결정적이지만, 그런 노드끼리의 상대 순서는 여전히
    /// `paper_images`/`mp_node.children` 삽입 순서(Rust 안정 정렬)를 따른다. #4334
    /// stage3 실측(`issue_4334_stage3_document_position_coverage_precheck`)으로 이
    /// 잔여는 표/바탕쪽 picture 는 아니고(플러밍 결손 3곳을 고쳤다) 표 셀 배경/무늬
    /// 이미지 채우기(`render_cell_background`, 문서 Control 이 아니라 셀 스타일에서
    /// 파생된 순수 장식이라 애초에 독립된 문서 위치가 없음) 로 수렴한다.
    pub(crate) fn paper_node_sort_key(node: &RenderNode) -> (u8, i32, DocPath) {
        Self::node_sort_key_in(node, node.layer)
    }

    /// [hwpx-cowork] 2026-12-26 층을 따로 받는 [`Self::paper_node_sort_key`] — 누르기는 [`RenderNode::clicked_layer`] 를 넘긴다.
    pub(crate) fn node_sort_key_in(node: &RenderNode, layer: Option<crate::renderer::render_tree::RenderLayerInfo>) -> (u8, i32, DocPath) {
        let z_order = layer.map(|layer| layer.z_order).unwrap_or(0);
        // [hwpx-cowork] S3: 동률은 한/글 목록에 끼운 차례(차수 → 조판 부호) — `paint_tie_path_for_node`.
        let doc_path = crate::renderer::render_tree::paint_tie_path_for_node(node);

        (Self::render_layer_plane(layer), z_order, doc_path)
    }

    /// [hwpx-cowork] S3 — 본문 단의 층 있는 떠 있는 개체를 쪽 배치 목록(`paper_images`)으로 옮긴다(위 호출부 주석).
    fn lift_body_layered_objects(body_node: &mut RenderNode, paper_images: &mut Vec<RenderNode>) {
        for column in body_node.children.iter_mut() {
            if !matches!(column.node_type, RenderNodeType::Column(_)) {
                continue;
            }
            let lifts = |child: &RenderNode| {
                child
                    .layer
                    .is_some_and(|layer| !layer.master_page && layer.text_wrap.is_some())
            };
            if !column.children.iter().any(lifts) {
                continue;
            }
            let (lifted, kept): (Vec<_>, Vec<_>) =
                std::mem::take(&mut column.children).into_iter().partition(lifts);
            column.children = kept;
            paper_images.extend(lifted);
        }
    }

    fn sort_paper_render_nodes(paper_images: &mut [RenderNode]) {
        paper_images.sort_by_key(Self::paper_node_sort_key);
    }

    /// 빈 줄 감추기 문단 집합 설정
    pub fn set_hidden_empty_paras(&self, paras: &std::collections::HashSet<usize>) {
        *self.hidden_empty_paras.borrow_mut() = paras.clone();
    }

    /// [Task #1755] 이월 전 쪽에 host 텍스트가 pre-emit 된 문단 집합 설정
    pub fn set_pre_emitted_host_paras(&self, paras: &std::collections::HashSet<usize>) {
        *self.pre_emitted_host_paras.borrow_mut() = paras.clone();
    }

    /// [#2015] pre-emit 된 host 텍스트 높이 맵 설정 (vert_offset 이중계상 보정용)
    pub fn set_pre_emitted_host_heights(
        &self,
        heights: &std::collections::HashMap<usize, f64>,
        content_heights: &std::collections::HashMap<usize, f64>,
    ) {
        *self.pre_emitted_host_heights.borrow_mut() = heights.clone();
        *self.pre_emitted_host_content_heights.borrow_mut() = content_heights.clone();
    }

    /// 렌더용 가상 미주 문단과 원본 Endnote 내부 문단의 매핑을 설정한다.
    pub fn set_endnote_para_sources(&self, base: usize, sources: &[EndnoteParaSource]) {
        self.endnote_para_base.set(base);
        *self.endnote_para_sources.borrow_mut() = sources.to_vec();
        *self.endnote_note_first_paras.borrow_mut() = std::sync::Arc::new(
            sources
                .iter()
                .enumerate()
                .filter(|(_, src)| src.note_para_index == 0)
                .map(|(local_idx, _)| base + local_idx)
                .collect(),
        );
    }

    /// [hwpx-cowork] 렌더용 가상 미주 문단인가. 각주 문단은 표지 번호(`usize::MAX - 2000 - n`,
    /// `layout_footnote_area`)로 그려 `endnote_para_base` 보다 크지만 미주가 아니다 — 미주로 보면
    /// 여러 줄 각주 문단이 저장 vpos 사다리로 놓여 줄이 겹치고(쪽 첫머리에서 `0·0` 으로 다시
    /// 시작한 저장 줄), 마지막 줄간격이 두 번 빠져 다음 각주가 위로 올라와 겹친다.
    pub(crate) fn is_endnote_virtual_para(&self, para_index: usize) -> bool {
        para_index >= self.endnote_para_base.get() && para_index < usize::MAX - 3000
    }

    /// [Task #1246] 현재 섹션 미주의 between-notes 마진(HU)을 설정한다(섹션 렌더 셋업마다 호출).
    /// HeightCursor 가 미주 사이 min-gap 보정에 사용. 0 = 미적용.
    pub fn set_endnote_between_notes_hu(&self, between_notes_hu: i32) {
        self.endnote_between_notes_hu.set(between_notes_hu.max(0));
    }

    /// 현재 섹션 미주의 정규화된 "미주 모양" 여백을 설정한다.
    pub fn set_endnote_shape_margins_hu(
        &self,
        separator_above_hu: i32,
        between_notes_hu: i32,
        separator_below_hu: i32,
    ) {
        self.endnote_separator_above_hu
            .set(separator_above_hu.max(0));
        self.endnote_between_notes_hu.set(between_notes_hu.max(0));
        self.endnote_separator_below_hu
            .set(separator_below_hu.max(0));
    }

    fn endnote_para_source_for(&self, para_index: usize) -> Option<EndnoteParaSource> {
        let base = self.endnote_para_base.get();
        let local_idx = para_index.checked_sub(base)?;
        self.endnote_para_sources.borrow().get(local_idx).cloned()
    }

    fn note_ref_for_endnote_equation(
        &self,
        para_index: usize,
        inner_control_index: usize,
    ) -> Option<NoteControlRef> {
        let base = self.endnote_para_base.get();
        let local_idx = para_index.checked_sub(base)?;
        let src = self.endnote_para_sources.borrow().get(local_idx)?.clone();
        // [#7860] 편집 주소는 본문 문단의 미주 컨트롤만 표현한다. 표 셀 안 미주에
        // 표 컨트롤 주소를 내보내면 엉뚱한 개체를 가리키므로 편집 참조를 만들지 않는다.
        if !src.cell_path.is_empty() {
            return None;
        }
        Some(NoteControlRef {
            kind: "endnote".to_string(),
            section_index: src.section_index,
            para_index: src.para_index,
            control_index: src.control_index,
            note_para_index: src.note_para_index,
            inner_control_index,
        })
    }

    /// 번호 상태를 초기화한다.
    pub fn reset_numbering_state(&self) {
        self.numbering_state.borrow_mut().reset();
    }

    /// [#2403] 소스분기 프로파일 배선 — 종전 set_hwp3_variant + set_hwpx_source
    /// 통합. set_hwp3_variant 의 결합 부수효과(hwp3 변환본 → flow spacing_before
    /// 보정 동시 활성)를 그대로 승계한다; 별도 값이 필요한 호출자는 이어서
    /// set_hwp3_origin_flow_spacing_before 로 덮어쓴다 (rendering 경로 종전 순서).
    pub fn set_layout_profile(
        &self,
        profile: crate::model::provenance::LayoutCompatibilityProfile,
    ) {
        self.profile.set(profile);
        self.use_hwp3_origin_flow_spacing_before
            .set(profile.hwp3_layout());
    }

    pub fn set_hwp3_origin_flow_spacing_before(&self, enabled: bool) {
        self.use_hwp3_origin_flow_spacing_before.set(enabled);
    }

    /// HWPX page preview 이미지를 렌더 fallback용으로 설정한다.
    pub fn set_hwpx_page_preview(&self, data: Option<&[u8]>) {
        *self.hwpx_page_preview.borrow_mut() = data.and_then(|bytes| {
            if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
                Some(PagePreviewImage {
                    mime: "image/png",
                    data: bytes.to_vec(),
                })
            } else if bytes.starts_with(b"GIF8") {
                Some(PagePreviewImage {
                    mime: "image/gif",
                    data: bytes.to_vec(),
                })
            } else {
                None
            }
        });
    }

    /// 이미 렌더된 인라인 이미지 노드의 y 좌표를 dy만큼 이동 (캡션 Top 보정)
    fn offset_inline_image_y(
        node: &mut RenderNode,
        para_index: usize,
        control_index: usize,
        dy: f64,
    ) {
        for child in node.children.iter_mut() {
            if let RenderNodeType::Image(ref img) = child.node_type {
                if img.para_index == Some(para_index) && img.control_index == Some(control_index) {
                    child.bbox.y += dy;
                    return;
                }
            }
            // 재귀 탐색 (line_node 등 하위 노드)
            Self::offset_inline_image_y(child, para_index, control_index, dy);
        }
    }

    /// 번호 카운터를 진행시킨다 (이전 페이지 문단의 번호 재계산용).
    pub fn advance_numbering(&self, numbering_id: u16, level: u8) {
        self.numbering_state
            .borrow_mut()
            .advance(numbering_id, level, None);
    }

    /// 잘림 보기 여부를 설정한다.
    pub fn set_clip_enabled(&self, enabled: bool) {
        self.clip_enabled.set(enabled);
    }

    /// 투명선 표시 여부를 설정한다.
    pub fn set_show_transparent_borders(&self, enabled: bool) {
        self.show_transparent_borders.set(enabled);
    }

    /// 머리말/꼬리말 감추기 세트를 설정한다.
    pub fn set_hidden_header_footer(&self, hidden: &std::collections::HashSet<(u32, bool)>) {
        *self.hidden_header_footer.borrow_mut() = hidden.clone();
    }

    /// 총 쪽수를 설정한다 (머리말/꼬리말 필드 치환용).
    pub fn set_total_pages(&self, total: u32) {
        self.total_pages.set(total);
    }

    /// [Task #2102] 현재 렌더 페이지가 소속 구역의 첫 쪽인지 설정한다.
    /// 쪽 배경 이미지 채우기를 구역 첫 쪽에만 적용하기 위한 페이지별 컨텍스트.
    pub fn set_current_page_is_section_first(&self, is_first: bool) {
        self.current_page_is_section_first.set(is_first);
    }

    /// [#5717] 구역정의 "첫 쪽에만 테두리/배경 표시" 플래그를 설정한다.
    /// (HWP5 flags bit 8/9, HWPX visibility SHOW_FIRST). 켜진 축은
    /// `current_page_is_section_first` 가 아닐 때 해당 쪽 테두리/배경을 그리지 않는다.
    pub fn set_page_border_fill_first_page_only(&self, border: bool, fill: bool) {
        self.page_border_fill_first_page_only.set((border, fill));
    }

    /// 파일 이름을 설정한다 (머리말/꼬리말 필드 치환용).
    pub fn set_file_name(&self, name: &str) {
        *self.file_name.borrow_mut() = name.to_string();
    }

    /// 활성 필드 설정 (안내문 렌더링 스킵용)
    pub fn set_active_field(
        &self,
        info: Option<(usize, usize, usize, Option<Vec<(usize, usize, usize)>>)>,
    ) {
        *self.active_field.borrow_mut() = info;
    }

    /// 조판부호 표시 여부 설정
    pub fn set_show_control_codes(&self, enabled: bool) {
        self.show_control_codes.set(enabled);
    }

    /// 자동 번호 카운터 초기화
    pub fn reset_auto_counter(&self) {
        self.auto_counter.borrow_mut().reset();
    }

    /// 페이지 분할 결과와 원본 문단으로부터 렌더 트리를 생성한다.
    ///
    /// - `paragraphs`: 본문 구역의 문단 슬라이스
    /// - `header_paragraphs`: 머리말 컨트롤이 속한 구역의 문단 슬라이스 (구역 간 상속 시 다를 수 있음)
    /// - `footer_paragraphs`: 꼬리말 컨트롤이 속한 구역의 문단 슬라이스
    pub fn build_render_tree(
        &self,
        page_content: &PageContent,
        paragraphs: &[Paragraph],
        header_paragraphs: &[Paragraph],
        footer_paragraphs: &[Paragraph],
        composed: &[ComposedParagraph],
        styles: &ResolvedStyleSet,
        footnote_shape: &FootnoteShape,
        bin_data_content: &[BinDataContent],
        active_master_page: Option<&MasterPage>,
        measured_tables: &[MeasuredTable],
        page_border_fill: Option<&PageBorderFill>,
        outline_numbering_id: u16,
        wrap_around_paras: &[super::pagination::WrapAroundPara],
    ) -> PageRenderTree {
        let layout = &page_content.layout;
        // [hwpx-cowork] 2026-11-25 R4A P1: 앞 쪽(또는 측정용 단)의 쪽 배치 목록 내린 양을 머리말 문단이 읽지 않게 비운다.
        self.page_list_pushed.borrow_mut().clear();
        self.placement_records.borrow_mut().clear();
        self.nested_page_owners.borrow_mut().clear();
        // [hwpx-cowork] 2026-11-26 R5A: 자리 식이 읽는 호환 비트.
        self.extend_vert_limit.set(styles.flow_options.extend_vert_limit);
        // [hwpx-cowork] 2026-11-04 INSIDE/OUTSIDE 가로 정렬을 이 쪽의 홀짝으로 풀도록 쪽 색인을 정한다.
        let _page_index_scope =
            super::float_placement::layout_page_index_scope(page_content.page_index as u32);
        // [hwpx-cowork] 쪽을 그리는 동안은 구역 조판의 표 측정을 이어 쓰지 않는다.
        let _reflow_table_memo =
            super::composer::reflow_table_memo_scope(None);
        // 바탕쪽이 없는 페이지의 머리말도 현재 용지·본문 좌표계를 소비한다.
        self.prime_page_layout_env(layout);
        // [#6175] 본문 저장 행 admission의 외부-기하 증거 - 조판이 구역당 한 번
        // 계산하는 것과 **같은 함수·같은 입력**이라 두 경로가 갈리지 않는다.
        *self.body_float_carve_evidence.borrow_mut() =
            super::float_placement::paper_or_page_float_carve_evidence(paragraphs);
        let mut tree = PageRenderTree::new(
            page_content.page_index,
            layout.page_width,
            layout.page_height,
        );

        // 페이지 배경. hide_fill(쪽 배경 감추기) 시 커스텀 채우기(색/그라데이션/이미지)만
        // 숨기고 흰 종이 바탕 pageBackground 는 유지한다. 통째로 스킵하면 raster 기본 투명
        // clear 상태로 남아 export-png 가 RGB flatten 시 페이지 전체가 검게 나온다 (#2083).
        let hide_fill = page_content
            .page_hide
            .as_ref()
            .map(|ph| ph.hide_fill)
            .unwrap_or(false);
        self.build_page_background(
            &mut tree,
            layout,
            page_border_fill,
            styles,
            bin_data_content,
            hide_fill,
        );

        // 쪽 테두리선 (감추기 설정 시 건너뜀)
        let hide_border = page_content
            .page_hide
            .as_ref()
            .map(|ph| ph.hide_border)
            .unwrap_or(false);
        if !hide_border {
            self.build_page_borders(&mut tree, layout, page_border_fill, styles);
        }

        // 바탕쪽 (감추기 설정 시 건너뜀)
        let hide_master = page_content
            .page_hide
            .as_ref()
            .map(|ph| ph.hide_master_page)
            .unwrap_or(false);
        if !hide_master {
            self.build_master_page(
                &mut tree,
                active_master_page,
                layout,
                composed,
                styles,
                bin_data_content,
                page_content.section_index,
                page_content.page_number,
            );
        }

        // 머리말 (감추기 설정 시 건너뜀)
        let hide_header = page_content
            .page_hide
            .as_ref()
            .map(|ph| ph.hide_header)
            .unwrap_or(false);
        if !hide_header {
            self.build_header(
                &mut tree,
                page_content,
                header_paragraphs,
                composed,
                styles,
                layout,
                bin_data_content,
                page_border_fill,
            );
        }

        // 본문 영역 노드 (clip_rect은 콘텐츠 레이아웃 후 확정)
        let body_id = tree.next_id();
        let body_bbox = layout_rect_to_bbox(&layout.body_area);
        let mut body_node = RenderNode::new(
            body_id,
            RenderNodeType::Body {
                clip_rect: None, // 레이아웃 후 설정
            },
            body_bbox,
        );

        // 단별 콘텐츠 레이아웃
        let mut paper_images: Vec<RenderNode> = Vec::new();
        let body_flow_bottoms = self.build_columns(
            tree.frame_mut(),
            &mut body_node,
            &mut paper_images,
            page_content,
            paragraphs,
            composed,
            styles,
            bin_data_content,
            measured_tables,
            layout,
            outline_numbering_id,
            wrap_around_paras,
        );
        // [hwpx-cowork] 2026-11-25 R4A P1: 본문 단의 쪽 배치 목록 내린 양은 본문 문단 번호의 것 — 뒤 꼬리말·각주 문단이 읽지 않게 비운다.
        self.page_list_pushed.borrow_mut().clear();
        // [hwpx-cowork] 2026-11-26 R5A: 배치 기록도 본문 문단 번호의 것.
        self.placement_records.borrow_mut().clear();
        self.nested_page_owners.borrow_mut().clear();

        // 단 구분선은 build_columns 내부의 emit_zone_column_separators 가 zone(또는
        // page layout 폴백)별 콘텐츠 높이로 그린다. 과거 page-level build_column_separators
        // 는 body 전체높이를 고정으로 그려 부분 페이지에서 구분선이 과도하게 길었고,
        // zone emit 과 이중 렌더되어 [Task #1333 v2] 에서 제거되었다.

        // 콘텐츠 레이아웃 후 clip_rect 확정:
        // 자식 노드(표 등)의 실제 바운딩 박스를 재귀적으로 반영하여
        // body_area보다 큰 콘텐츠(표 외곽 테두리 등)가 잘리지 않도록 함
        if self.clip_enabled.get() {
            // [#3127] clip 하방 확장은 콘텐츠 종류로 갈린다.
            //
            // - 흐름 콘텐츠(표/문단/셀 등)는 body_area 를 넘겨 배치돼도 잘리면 안 된다.
            //   (예: body 바닥 아래로 늘어난 표 마지막 셀의 용지 규격 줄
            //   `210mm×297mm(백상지 ㎡)`. 브라우저는 clip 밖도 그리지만 svg2pdf 는
            //   엄격히 잘라 PDF 에서 소실됐다.)
            // - 부동 그림/도형은 body_bottom+10 상한을 유지한다 — 대형 부동 그림이
            //   꼬리말 영역까지 clip 을 확장하던 Task #460 회귀를 막기 위해서다.
            //
            // 그래서 흐름 콘텐츠 bbox 는 상한 없이 반영하고, 부동 그림 bbox 는 상한
            // 적용분과 별도로 모아 두 결과를 합친다.
            fn is_floating_object(node: &RenderNode) -> bool {
                matches!(
                    node.node_type,
                    RenderNodeType::Image(_)
                        | RenderNodeType::Group(_)
                        | RenderNodeType::Path(_)
                        | RenderNodeType::Ellipse(_)
                        | RenderNodeType::Rectangle(_)
                        | RenderNodeType::Line(_)
                        | RenderNodeType::TextBox
                        | RenderNodeType::Placeholder(_)
                        | RenderNodeType::RawSvg(_)
                )
            }
            // clip 을 **가시** 자식 bbox 로 확장. `float_subtree` 가 참이면 그 서브트리는
            // 부동 그림으로 취급해 상한 적용 대상 clip 만 넓힌다.
            //
            // TableCell 자체가 clip이면 그 cell 밖의 자손은 현재 PageRenderTree에는
            // 존재해도 이전/다음 페이지용 연속 흐름일 뿐 paint되지 않는다. 그 tail을
            // body clip 확장에 재귀 반영하면 Canvas/WASM이 물리 쪽 밖을 재생할 수 있고,
            // SVG의 cell clip과도 의미가 달라진다(42065 RowBreak 1×1 중첩 표).
            fn shape_visual_bbox(node: &RenderNode) -> BoundingBox {
                let b = node.bbox;
                let mut pts: Vec<(f64, f64)> = Vec::new();
                let (rotation, pad) = match &node.node_type {
                    RenderNodeType::Line(l) => {
                        pts.push((l.x1, l.y1));
                        pts.push((l.x2, l.y2));
                        (l.transform.rotation, l.style.width * 2.0 + 4.0)
                    }
                    RenderNodeType::Path(p) => {
                        for c in &p.commands {
                            match *c {
                                crate::renderer::PathCommand::MoveTo(x, y)
                                | crate::renderer::PathCommand::LineTo(x, y)
                                | crate::renderer::PathCommand::ArcTo(_, _, _, _, _, x, y) => {
                                    pts.push((x, y))
                                }
                                crate::renderer::PathCommand::CurveTo(a, b2, c2, d, x, y) => {
                                    pts.push((a, b2));
                                    pts.push((c2, d));
                                    pts.push((x, y));
                                }
                                crate::renderer::PathCommand::ClosePath => {}
                            }
                        }
                        (p.transform.rotation, p.style.stroke_width + 4.0)
                    }
                    RenderNodeType::Rectangle(r) => {
                        (r.transform.rotation, r.style.stroke_width + 2.0)
                    }
                    RenderNodeType::Ellipse(e) => {
                        (e.transform.rotation, e.style.stroke_width + 2.0)
                    }
                    _ => return b,
                };
                pts.extend([
                    (b.x, b.y),
                    (b.x + b.width, b.y),
                    (b.x + b.width, b.y + b.height),
                    (b.x, b.y + b.height),
                ]);
                if rotation != 0.0 {
                    let (cx, cy) = (b.x + b.width / 2.0, b.y + b.height / 2.0);
                    let (s, c) = rotation.to_radians().sin_cos();
                    for p in pts.iter_mut() {
                        let (dx, dy) = (p.0 - cx, p.1 - cy);
                        *p = (cx + dx * c - dy * s, cy + dx * s + dy * c);
                    }
                }
                let x0 = pts.iter().map(|p| p.0).fold(f64::MAX, f64::min) - pad;
                let y0 = pts.iter().map(|p| p.1).fold(f64::MAX, f64::min) - pad;
                let x1 = pts.iter().map(|p| p.0).fold(f64::MIN, f64::max) + pad;
                let y1 = pts.iter().map(|p| p.1).fold(f64::MIN, f64::max) + pad;
                if !(x0.is_finite() && y0.is_finite() && x1.is_finite() && y1.is_finite()) {
                    return b;
                }
                BoundingBox {
                    x: x0,
                    y: y0,
                    width: x1 - x0,
                    height: y1 - y0,
                }
            }
            fn expand_clip(
                flow: &mut BoundingBox,
                float: &mut BoundingBox,
                node: &RenderNode,
                float_subtree: bool,
                inside_textbox: bool,
            ) {
                // 배치 bbox는 변환 원점을 소유한다. clip만 실제 채움 경로를 포함한다.
                let mut cb = super::filled_path_bounds::including_shape_ink(node);
                // [hwpx-cowork] Also include rotated lines/path points outside their layout frame.
                let visual = shape_visual_bbox(node);
                let right = (cb.x + cb.width).max(visual.x + visual.width);
                let bottom = (cb.y + cb.height).max(visual.y + visual.height);
                cb.x = cb.x.min(visual.x); cb.y = cb.y.min(visual.y);
                cb.width = right - cb.x; cb.height = bottom - cb.y;
                // 위 밑줄·강조점은 글줄 상자 위로 그려져 첫 줄에서 본문 clip 에 잘린다.
                // 글자 상자는 캐럿/선택이 쓰므로 키우지 않고 clip 에만 잉크를 합친다.
                // 글상자 안은 글상자 자체 clip 이 자르므로 반영하지 않는다.
                if !inside_textbox {
                    if let RenderNodeType::TextRun(run) = &node.node_type {
                        for ink in [
                            super::text_decoration::raised_decoration_ink_bbox(cb, run),
                            super::char_overlap::ink_bounds(run, cb),
                            super::text_ink::zero_advance_ink_bbox(cb, run),
                        ]
                        .into_iter()
                        .flatten()
                        {
                            let right = (cb.x + cb.width).max(ink.x + ink.width);
                            let bottom = (cb.y + cb.height).max(ink.y + ink.height);
                            cb.x = cb.x.min(ink.x);
                            cb.y = cb.y.min(ink.y);
                            cb.width = right - cb.x;
                            cb.height = bottom - cb.y;
                        }
                    }
                }
                let is_float = float_subtree || is_floating_object(node);
                let target: &mut BoundingBox = if is_float { &mut *float } else { &mut *flow };
                let child_bottom = cb.y + cb.height;
                let child_right = cb.x + cb.width;
                if child_bottom > target.y + target.height {
                    target.height = child_bottom - target.y;
                }
                if child_right > target.x + target.width {
                    target.width = child_right - target.x;
                }
                if cb.x < target.x {
                    target.width += target.x - cb.x;
                    target.x = cb.x;
                }
                if cb.y < target.y {
                    target.height += target.y - cb.y;
                    target.y = cb.y;
                }
                let clips_descendants = matches!(
                    node.node_type,
                    RenderNodeType::TableCell(ref cell) if cell.clip
                ) || matches!(node.node_type, RenderNodeType::TextBox);
                if !clips_descendants {
                    let inside_textbox =
                        inside_textbox || matches!(node.node_type, RenderNodeType::TextBox);
                    for child in &node.children {
                        expand_clip(flow, float, child, is_float, inside_textbox);
                    }
                }
            }
            let mut flow_clip = body_bbox;
            let mut float_clip = body_bbox;
            for child in &body_node.children {
                expand_clip(&mut flow_clip, &mut float_clip, child, false, false);
            }
            // [#5855] 부동 개체 clip 의 하한은 **용지 하단**이다.
            //
            // 한글은 쪽 기준으로 앉힌 개체를 본문 영역에 가두지 않는다 — 꼬리말 자리에
            // 놓인 로고 띠(156618554_petfood_press: 정답지 이미지 하단 1056.0px, 본문 하단
            // 1028.1px)가 그대로 보인다. `body_bottom + 10` 상한은 그 20.9px 를 지웠다.
            //
            // Task #460 이 이 상한으로 막으려던 것은 대형 부동 그림이 body clip 을 넓혀
            // **흐름 콘텐츠**까지 꼬리말로 새게 하는 것이었다. 그런데 #3127 이후 흐름
            // clip(`flow_clip`)은 상한 없이 따로 잡히므로, 합집합의 하단은 이미 흐름
            // 콘텐츠가 결정한다. 이 상한이 실제로 자르고 있는 것은 부동 개체 자신뿐이다.
            // 용지 밖으로는 여전히 나가지 못한다.
            let max_bottom = layout.page_height.max(body_bbox.y + body_bbox.height);
            if float_clip.y + float_clip.height > max_bottom {
                float_clip.height = max_bottom - float_clip.y;
            }
            // 두 clip 의 합집합 = 흐름 오버플로는 보존, 부동 그림은 상한 적용.
            let x0 = flow_clip.x.min(float_clip.x);
            let y0 = flow_clip.y.min(float_clip.y);
            let x1 = (flow_clip.x + flow_clip.width).max(float_clip.x + float_clip.width);
            let y1 = (flow_clip.y + flow_clip.height).max(float_clip.y + float_clip.height);
            let clip = BoundingBox {
                x: x0,
                y: y0,
                width: x1 - x0,
                height: y1 - y0,
            };
            body_node.node_type = RenderNodeType::Body {
                clip_rect: Some(clip),
            };
        }

        // [hwpx-cowork] S3(2026-11-25) 한/글은 쪽의 떠 있는 개체를 기준(문단·쪽·종이)과 무관하게 **한 쪽 배치 목록**에
        // (층, zOrder, 끼운 차례)로 정렬해 그린다. 엔진은 쪽·종이 기준 개체를 본문 뒤
        // `paper_images` 로 따로 그려, 같은 글 뒤·글 앞 층에서 쪽·종이 기준 개체가 zOrder 와 무관하게 본문 단 개체 위에 왔다.
        // 층 있는 단 자식(떠 있는 표·그림·도형)을 같은 목록으로 옮겨 함께 정렬한다(좌표·편집 주소는 노드에 그대로).
        // 보통 층도 옮긴다 — 한/글은 보통 층 떠 있는 개체를 본문 글자 전부(뒤 문단·글자처럼 개체 포함)와 각주 뒤에 그린다(S1 해독).
        // 실측 paint2 g1(종이 기준 글 뒤 사각형 z5 < 문단 기준 글 뒤 그림 z10: 그림 위), g3(종이 기준 글 앞 표 z5 < 문단 기준 글 앞 그림 z10: 그림 위).
        Self::lift_body_layered_objects(&mut body_node, &mut paper_images);
        tree.root.children.push(body_node);

        Self::sort_paper_render_nodes(&mut paper_images);

        // 각주 영역
        self.build_footnote_area(
            &mut tree,
            page_content,
            paragraphs,
            footnote_shape,
            styles,
            layout,
            bin_data_content,
            &body_flow_bottoms,
        );

        // 꼬리말 + 쪽 번호 (감추기 설정 시 건너뜀)
        let hide_footer = page_content
            .page_hide
            .as_ref()
            .map(|ph| ph.hide_footer)
            .unwrap_or(false);
        let mut footer_node = if !hide_footer {
            self.build_footer(
                tree.frame_mut(),
                page_content,
                footer_paragraphs,
                composed,
                styles,
                layout,
                bin_data_content,
            )
        } else {
            let fid = tree.next_id();
            RenderNode::new(
                fid,
                RenderNodeType::Footer,
                layout_rect_to_bbox(&layout.footer_area),
            )
        };
        self.build_page_number(
            &mut tree,
            &mut footer_node,
            page_content,
            styles,
            layout,
            page_border_fill,
        );
        tree.root.children.push(footer_node);

        // [Task #604 Stage 6] 용지 기준 개체: body 위 z-layer 로 배치 (한컴 변환 메커니즘
        // 정합). Task #1197 부터 Picture/Table/Shape 공통 layer 메타데이터로 같은
        // text-wrap/z-order 축을 보존한다.
        // [hwpx-cowork] S3(2026-11-25) 쪽 배치 목록은 각주 영역·꼬리말·쪽 번호 **뒤**에 둔다 — 한/글 쪽 그리기
        // 그리는 차례: 글 뒤 개체 → 머리말·꼬리말·쪽 번호 → 본문 글자(글자처럼 개체 포함)·각주 → 보통 층 개체 → 글 앞 개체.
        // 재생 평면(글 뒤·흐름·글 앞)이 층을 나누므로 흐름 평면 안 나무 차례만 맞추면 된다.
        // 실측(S1 s1paint): 각주·꼬리말 글자 위에 종이 기준 자리차지 사각형이 온다(4/4).
        for img_node in paper_images {
            tree.root.children.push(img_node);
        }

        // composer를 거치지 않고 직접 만들어진 표 셀/머리말 TextRun까지 같은
        // 한컴 PDF 표시 계약을 적용한다. 원문 IR과 char offset은 변경하지 않는다.
        tree.apply_legacy_hancom_product_display_projection();
        // [hwpx-cowork] Freeze logical fill geometry before ink-only projection.
        paragraph_layout::lower_logical_character_backgrounds(&mut tree, styles);
        // [hwpx-cowork] Source HFT advances are final before one shared TTF
        // paint projection; every backend consumes these same glyphs/origins.
        super::hft_ttf::project_tree(&mut tree);

        // [#6121] 셀 안 anchored 개체 ↔ 셀 본문 텍스트 페인트 순서 정합.
        Self::settle_cell_anchored_objects(&mut tree.root);

        // [#4515] 최상위 표 y 겹침 자가 검증. paper/overlay 표가 root 에 모두 붙은
        // 페이지 조립 완료 시점에 검사해야 글앞/글뒤 표까지 대상에 들어간다.
        for (pa, pb, a0, a1, b0, b1, overlap) in detect_table_overlaps(
            collect_top_level_table_spans(&tree.root),
            TABLE_OVERLAP_THRESHOLD_PX,
        ) {
            self.record_table_overlap(LayoutTableOverlap {
                page_index: page_content.page_index,
                section_index: page_content.section_index,
                para_a: pa,
                para_b: pb,
                a_y0: a0,
                a_y1: a1,
                b_y0: b0,
                b_y1: b1,
                overlap_px: overlap,
            });
        }

        super::text_direction::resolve_page(&mut tree.root);
        super::text_decoration::resolve_page_phases(&mut tree.root);
        tree
    }

    /// 머리말/꼬리말 문단을 해당 영역에 레이아웃한다.
    /// [Task #825] `outer_section_index` + `outer_hf_ref` — 머리말/꼬리말 그림 클릭
    /// hit-test marker (Some 일 때 ImageNode 에 전파). None 이면 기존 동작 (그림 미선택).
    /// `BOTTOM` footer의 완전한 HWP5 저장 줄 grid가 갖는 첫 줄 선행 간격.
    ///
    /// 그림·자동번호가 섞인 footer는 실제 그림 상자를 줄 높이로 환산할 수 없어
    /// 일반 text-only subList 정렬을 적용할 수 없다. 다만 모든 inner 문단의 한 줄
    /// grid가 저장되어 있고 그 grid가 `textHeight` 안에 닫히면, 한컴이 첫 줄
    /// `line_spacing`을 footer 원점 뒤의 선행으로 쓰는 계약은 독립적으로 남아 있다.
    /// 이 함수는 그 좁은 경우만 허용한다.
    fn bottom_aligned_footer_grid_leading_px(
        &self,
        paragraphs: &[Paragraph],
        list_attr: u32,
        band_height_hu: u32,
    ) -> f64 {
        if (list_attr >> 21) & 0b11 != 2 || band_height_hu == 0 || paragraphs.is_empty() {
            return 0.0;
        }
        // #7333의 저장 leading은 Paper/Page 기준 그림과 쪽번호가 섞인 footer의
        // 계약이다. 도형만 든 footer에도 한 줄 grid가 있을 수 있으나 그 경우
        // 일반 footer 원점에 선행 여백을 더하면 snapshot을 이동시킨다.
        let has_picture = paragraphs.iter().any(|paragraph| {
            paragraph
                .controls
                .iter()
                .any(|control| matches!(control, Control::Picture(_)))
        });
        let has_page_number = paragraphs.iter().any(|paragraph| {
            paragraph.controls.iter().any(|control| {
                matches!(
                    control,
                    Control::AutoNumber(number)
                        if matches!(
                            number.number_type,
                            crate::model::control::AutoNumberType::Page
                                | crate::model::control::AutoNumberType::TotalPage
                        )
                )
            })
        });
        if !has_picture || !has_page_number {
            return 0.0;
        }

        let mut expected_vpos = 0_i32;
        let mut leading_hu = None;
        for paragraph in paragraphs {
            let [line] = paragraph.line_segs.as_slice() else {
                return 0.0;
            };
            if line.vertical_pos != expected_vpos || line.line_height <= 0 || line.line_spacing <= 0
            {
                return 0.0;
            }
            leading_hu.get_or_insert(line.line_spacing);
            let Some(next_vpos) = line
                .vertical_pos
                .checked_add(line.line_height)
                .and_then(|value| value.checked_add(line.line_spacing))
            else {
                return 0.0;
            };
            expected_vpos = next_vpos;
        }

        if expected_vpos > band_height_hu as i32 {
            return 0.0;
        }
        hwpunit_to_px(leading_hu.unwrap_or(0), self.dpi)
    }

    fn compose_header_footer_paragraph(
        &self,
        para: &Paragraph,
        page_number: u32,
        styles: &ResolvedStyleSet,
    ) -> ComposedParagraph {
        let mut comp = crate::renderer::composer::compose_paragraph_in_context(para, styles);
        // 번호·개요 문단은 본문처럼 번호를 그린다. 번호는 문서 순서로 미리 정해 두었다.
        // 글머리표는 한/글 인쇄본으로 확인하지 못해 그리지 않는 종전 동작을 둔다.
        let numbered_head = styles
            .para_styles
            .get(para.para_shape_id as usize)
            .is_some_and(|style| matches!(style.head_type, HeadType::Number | HeadType::Outline));
        if numbered_head {
            if let Some(numbered) = self.apply_paragraph_numbering(Some(&comp), para, styles, 0) {
                comp = numbered;
            }
        }
        self.substitute_hf_field_markers(&mut comp, page_number);
        if para.controls.iter().any(|ctrl| {
            matches!(ctrl, Control::AutoNumber(an)
                if an.number_type == crate::model::control::AutoNumberType::Page)
        }) {
            self.substitute_page_auto_numbers_in_composed(para, &mut comp, page_number);
        }
        if para.controls.iter().any(|ctrl| {
            matches!(ctrl, Control::AutoNumber(an)
                if an.number_type == crate::model::control::AutoNumberType::TotalPage)
        }) {
            self.substitute_total_page_auto_numbers_in_composed(
                para,
                &mut comp,
                self.total_pages.get(),
            );
        }
        comp
    }

    /// 머리말/꼬리말 ComposedParagraph의 필드 마커를 실제 값으로 치환한다.
    /// - `\u{0015}` → 현재 쪽번호
    /// - `\u{0016}` → 총 쪽수
    /// - `\u{0017}` → 파일 이름
    ///
    /// 치환 결과는 `run.text` 가 아니라 `display_text` 에 넣고, 마커 하나를 제 런으로
    /// 떼어낸다. `text` 가 모델과 같은 글자 수를 유지해야 `char_start` 와 같은 공간에
    /// 있고, 그래야 히트테스트가 모델 오프셋을 돌려준다 — `convert_pua_display_text`
    /// 가 세운 규약과 같다 (Task #3216).
    fn substitute_hf_field_markers(&self, comp: &mut ComposedParagraph, page_number: u32) {
        let total = self.total_pages.get();
        let file_name = self.file_name.borrow();

        let field_value = |ch: char| -> Option<String> {
            match ch {
                '\u{0015}' => Some(page_number.to_string()),
                '\u{0016}' => Some(total.to_string()),
                '\u{0017}' => Some(file_name.clone()),
                _ => None,
            }
        };

        for line in &mut comp.lines {
            let mut new_runs = Vec::new();
            for run in &line.runs {
                if !run.text.chars().any(|ch| field_value(ch).is_some()) {
                    new_runs.push(run.clone());
                    continue;
                }
                // 마커마다 [앞 텍스트][필드][뒤 텍스트] 로 쪼갠다. 필드 런은 모델 1자에
                // 표시값 N자라, 캐럿이 필드 안으로 들어가지 않고 앞뒤로만 놓인다.
                // 조각은 자기 글자에 맞는 표시 텍스트를 새로 갖는다. 원본 런의
                // `display_text` 는 **런 전체**에 대해 만들어진 값이라(이 함수는
                // `convert_pua_display_text` 직후에 돌아간다) 그대로 물려주면 조각이
                // 남의 글자를 그린다. 형제 `substitute_page_auto_numbers_in_composed`도
                // 원본 marker 문자열은 보존하고 해당 문단의 표시 문자열을 다시 만든다.
                let mut plain = String::new();
                let push_plain = |new_runs: &mut Vec<_>, text: String| {
                    let mut piece = run.clone();
                    piece.display_text = Self::pua_display_for(&text);
                    piece.text = text;
                    new_runs.push(piece);
                };
                for ch in run.text.chars() {
                    let Some(value) = field_value(ch) else {
                        plain.push(ch);
                        continue;
                    };
                    if !plain.is_empty() {
                        push_plain(&mut new_runs, std::mem::take(&mut plain));
                    }
                    let mut field = run.clone();
                    field.text = ch.to_string();
                    field.display_text = Some(value);
                    new_runs.push(field);
                }
                if !plain.is_empty() {
                    push_plain(&mut new_runs, plain);
                }
            }
            line.runs = new_runs;
        }
    }

    /// PUA 표시 확장이 필요한 글자가 있으면 그 표시 문자열을, 없으면 `None` 을 준다.
    ///
    /// `convert_pua_display_text` 와 같은 규칙(`expand_pua_render_text`)을 쓰되 조각
    /// 단위로 다시 만든다 — 원본 런의 값을 잘라 쓸 수 없기 때문이다(표시 길이가 모델과
    /// 다르므로 모델 인덱스로 자를 수 없다).
    fn pua_display_for(text: &str) -> Option<String> {
        let expanded = crate::renderer::composer::expand_pua_render_text(text);
        (expanded != text).then_some(expanded)
    }

    /// `AutoNumber(Page)` 컨트롤의 placeholder 문자만 현재 쪽번호로 치환한다.
    ///
    /// HWPX는 `<hp:autoNum numType="PAGE">` 뒤에 `<hp:fwSpace/>` 같은 공백 텍스트를
    /// 같은 문단에 둘 수 있다. 공백 run 전체를 쪽번호로 바꾸면 짝수 머리말처럼
    /// `쪽번호 + 전각공백 + 제목` 구조에서 쪽번호가 두 번 출력될 수 있으므로,
    /// 컨트롤 placeholder 한 글자만 치환한다.
    pub(crate) fn substitute_page_auto_numbers_in_composed(
        &self,
        para: &Paragraph,
        comp: &mut ComposedParagraph,
        page_number: u32,
    ) {
        // [#6986] 총쪽수도 함께 넘겨 한 번에 치환한다 — 따로 부르면 서로를 지운다.
        self.substitute_auto_numbers_in_composed(para, comp, page_number, self.total_pages.get());
    }

    /// `AutoNumber(TotalPage)` 컨트롤의 placeholder 문자를 문서 총 쪽수로 치환한다.
    ///
    /// HWP atno 컨트롤의 번호 종류(표 144) 값 6은 "총 쪽수" 필드다. 과거엔 파서가 이
    /// 값을 인식하지 못해 Page로 폴백했고, 렌더러도 Page 치환만 수행해서 꼬리말의
    /// 총 쪽수 상자가 현재 쪽번호와 같은 값을 두 번 표시했다 (예: "3/8" 이어야 할 것이
    /// "3/3"으로 표시).
    pub(crate) fn substitute_total_page_auto_numbers_in_composed(
        &self,
        para: &Paragraph,
        comp: &mut ComposedParagraph,
        total_pages: u32,
    ) {
        // [#6986] 현재 쪽번호도 함께 넘겨 한 번에 치환한다.
        self.substitute_auto_numbers_in_composed(
            para,
            comp,
            self.current_page_number.get(),
            total_pages,
        );
    }

    /// `AutoNumber(Page)` 와 `AutoNumber(TotalPage)` 를 **한 번에** 치환한다.
    ///
    /// [#6986] 둘을 따로 치환하면 안 된다 — 같은 런에 두 자리가 있으면 뒤 치환이
    /// `display_text` 를 `run.text` 에서 다시 만들면서 앞 치환을 버린다.
    pub(crate) fn substitute_auto_numbers_in_composed(
        &self,
        para: &Paragraph,
        comp: &mut ComposedParagraph,
        page_number: u32,
        total_pages: u32,
    ) {
        let mut replacements: Vec<(usize, String)> = Vec::new();
        for (an_type, value) in [
            (crate::model::control::AutoNumberType::Page, page_number),
            (
                crate::model::control::AutoNumberType::TotalPage,
                total_pages,
            ),
        ] {
            if value == 0 {
                continue;
            }
            // [hwpx-cowork] 컨트롤의 번호 모양·장식대로(로마 숫자 쪽 번호 `xi` 등) — 종전에는 늘 아라비아 숫자.
            for (pos, ctrl_idx) in self.auto_number_placeholder_slots(para, an_type) {
                let text = match para.controls.get(ctrl_idx) {
                    Some(Control::AutoNumber(an)) => format_auto_number_text(an, value),
                    _ => value.to_string(),
                };
                replacements.push((pos, text));
            }
        }
        if replacements.is_empty() {
            return;
        }
        replacements.sort_unstable_by_key(|(pos, _)| *pos);
        replacements.dedup_by_key(|(pos, _)| *pos);
        Self::replace_composed_chars_with_display(comp, &replacements);
    }

    fn auto_number_placeholder_positions(
        &self,
        para: &Paragraph,
        an_type: crate::model::control::AutoNumberType,
    ) -> Vec<usize> {
        self.auto_number_placeholder_slots(para, an_type)
            .into_iter()
            .map(|(pos, _)| pos)
            .collect()
    }

    /// [hwpx-cowork] 자리표 위치와 그 `AutoNumber` 컨트롤 인덱스 — 번호 모양을 컨트롤마다 적용하려고.
    fn auto_number_placeholder_slots(
        &self,
        para: &Paragraph,
        an_type: crate::model::control::AutoNumberType,
    ) -> Vec<(usize, usize)> {
        let ctrl_positions = para.control_text_positions();
        let text_chars: Vec<char> = para.text.chars().collect();
        let mut positions = Vec::new();
        let mut search_from = 0usize;

        // [#6986] 종류가 다른 `AutoNumber` 도 **자리를 소비한다.**
        //
        // 종전에는 다른 종류를 `continue` 로 건너뛰면서 `search_from` 을 전진시키지
        // 않았다. 그래서 한 문단에 `PAGE` 와 `TOTAL_PAGE` 가 같이 있으면, 두 번째
        // 종류의 폴백 탐색이 0 부터 시작해 **첫 번째 컨트롤의 자리**를 집었다.
        //
        // 법령 HWPX 의 꼬리말 표 셀이 그 형상이다 —
        // `<hp:t>- </hp:t><PAGE/><hp:t> / </hp:t><TOTAL_PAGE/><hp:t> -</hp:t>`.
        // 두 치환이 같은 자리를 쓰면 나중 것이 앞 것을 덮어, 한쪽은 총쪽수가 찍히고
        // 다른 쪽은 빈칸이 된다(`- / 187 -`). v0.8.3 에서 `TOTAL_PAGE` 치환이
        // 들어오면서 생긴 회귀다(`e69a2d286`).
        //
        // 그래서 **모든** `AutoNumber` 를 순서대로 돌며 자리를 하나씩 소비하고,
        // 그중 요청한 종류의 것만 돌려준다.
        for (ctrl_idx, ctrl) in para.controls.iter().enumerate() {
            let Control::AutoNumber(an) = ctrl else {
                continue;
            };
            let wanted = an.number_type == an_type;

            let direct_pos = ctrl_positions.get(ctrl_idx).copied().filter(|&pos| {
                Self::is_auto_number_placeholder_at(para, &text_chars, pos)
                    || text_chars
                        .get(pos)
                        .map_or(false, |ch| Self::is_auto_number_placeholder_char(*ch))
            });

            let pos = direct_pos.or_else(|| {
                Self::find_auto_number_placeholder_char(para, &text_chars, search_from)
            });

            if let Some(pos) = pos {
                if wanted {
                    positions.push((pos, ctrl_idx));
                }
                search_from = pos.saturating_add(1);
            }
        }

        positions
    }

    pub(crate) fn resolve_auto_number_placeholder_positions(
        para: &Paragraph,
        an_type: crate::model::control::AutoNumberType,
    ) -> Vec<usize> {
        Self::resolve_auto_number_placeholder_addresses(para, an_type)
            .into_iter()
            .map(|position| position.source)
            .collect()
    }

    fn is_auto_number_placeholder_char(ch: char) -> bool {
        ch == '\u{0015}' || ch.is_whitespace()
    }

    fn is_auto_number_placeholder_at(para: &Paragraph, text_chars: &[char], idx: usize) -> bool {
        if !text_chars
            .get(idx)
            .map_or(false, |ch| Self::is_auto_number_placeholder_char(*ch))
        {
            return false;
        }

        let Some(&current) = para.char_offsets.get(idx) else {
            return false;
        };
        let next = para
            .char_offsets
            .get(idx.saturating_add(1))
            .copied()
            .unwrap_or_else(|| para.char_count.saturating_sub(1));

        next.saturating_sub(current) >= 8
    }

    fn find_auto_number_placeholder_char(
        para: &Paragraph,
        text_chars: &[char],
        search_from: usize,
    ) -> Option<usize> {
        let preferred = text_chars
            .iter()
            .enumerate()
            .skip(search_from)
            .find(|(idx, _)| Self::is_auto_number_placeholder_at(para, text_chars, *idx))
            .map(|(idx, _)| idx);

        preferred.or_else(|| {
            if !para.char_offsets.is_empty() {
                return text_chars
                    .iter()
                    .enumerate()
                    .rev()
                    .find(|(idx, ch)| {
                        *idx >= search_from && Self::is_auto_number_placeholder_char(**ch)
                    })
                    .map(|(idx, _)| idx);
            }
            text_chars
                .iter()
                .enumerate()
                .skip(search_from)
                .find(|(_, ch)| Self::is_auto_number_placeholder_char(**ch))
                .map(|(idx, _)| idx)
        })
    }

    /// AutoNumber의 모델 placeholder 한 글자를 유지한 채 표시값만 바꾼다.
    ///
    /// 같은 문단에 명시적으로 넣은 쪽번호 필드(`U+0015`)가 있어도 AutoNumber 컨트롤이
    /// 가리키는 위치만 처리해야 한다. 모든 `U+0015`를 일괄 치환하면 명시 필드의
    /// `display_text` 규약을 깨고, 필드 뒤의 캐럿이 다시 표시 문자열 공간으로 밀린다.
    ///
    /// marker와 뒤 공백을 별도 run으로 자르면 각 run의 정수 폭 반올림 때문에 SVG의
    /// 소수 glyph advance와 다음 공백의 앵커가 어긋난다. 따라서 raw `text` 전체는
    /// 그대로 두고, 그 동일 모델 run의 `display_text`만 재구성한다. 모델 길이는
    /// 보존되며 SVG는 연속 표시 문자열의 문자별 정확한 advance를 사용한다.
    /// 모델 문자 위치 → 치환 문자열 목록을 **런 단위로 한 번에** 적용한다.
    ///
    /// [#6986] 종전에는 위치 하나마다 `display_text` 를 `run.text` 에서 **새로
    /// 만들었다.** 그래서 같은 런에 치환 자리가 둘이면 뒤 치환이 앞 치환을 통째로
    /// 버렸다 — 법령 HWPX 꼬리말의
    /// `<hp:t>- </hp:t><PAGE/><hp:t> / </hp:t><TOTAL_PAGE/><hp:t> -</hp:t>` 에서
    /// `PAGE` 치환이 사라져 `- / 187 -` 로 렌더된다(v0.8.3 회귀).
    ///
    /// 위치를 모아 한 번에 재구성하면 서로를 지우지 않는다.
    fn replace_composed_chars_with_display(
        comp: &mut ComposedParagraph,
        replacements: &[(usize, String)],
    ) -> bool {
        if replacements.is_empty() {
            return false;
        }
        let mut applied = false;
        for line in &mut comp.lines {
            let mut run_start = line.char_start;
            for run_idx in 0..line.runs.len() {
                let run_len = line.runs[run_idx].text.chars().count();
                let run_end = run_start + run_len;

                let mut in_run: Vec<(usize, &str)> = replacements
                    .iter()
                    .filter(|(pos, _)| *pos >= run_start && *pos < run_end)
                    .map(|(pos, rep)| (pos - run_start, rep.as_str()))
                    .collect();
                if !in_run.is_empty() {
                    in_run.sort_unstable_by_key(|(rel, _)| *rel);
                    let chars: Vec<char> = line.runs[run_idx].text.chars().collect();
                    // 번호 자리만 든 런은 표시 숫자의 언어별 글꼴을 사용한다. 원본
                    // 공백의 한글 슬롯을 유지하면 영문 슬롯에 저장된 숫자 글꼴이
                    // 사라지고, 글상자의 오른쪽 정렬 폭까지 달라진다.
                    let replacement_lang =
                        (chars.len() == 1 && in_run.len() == 1 && in_run[0].0 == 0)
                            .then(|| in_run[0].1.chars().next())
                            .flatten()
                            .map(crate::renderer::style_resolver::detect_lang_category);
                    let mut display = String::new();
                    let mut cursor = 0usize;
                    for (rel, rep) in in_run {
                        if rel >= chars.len() {
                            continue;
                        }
                        let plain: String = chars[cursor..rel].iter().collect();
                        display
                            .push_str(&crate::renderer::composer::expand_pua_render_text(&plain));
                        display.push_str(rep);
                        cursor = rel + 1;
                    }
                    let tail: String = chars[cursor.min(chars.len())..].iter().collect();
                    display.push_str(&crate::renderer::composer::expand_pua_render_text(&tail));
                    // `line.runs[run_idx].text` 는 marker 를 포함한 원 모델 문자열이다.
                    // 바꾸지 않아야 char_start/offset 이 표시 자릿수에 끌려가지 않는다.
                    line.runs[run_idx].display_text = Some(display);
                    if let Some(lang) = replacement_lang {
                        line.runs[run_idx].lang_index = lang;
                    }
                    applied = true;
                }
                run_start = run_end;
            }
        }
        applied
    }

    /// 페이지 배경 노드를 생성하여 tree에 추가한다.
    fn build_page_background(
        &self,
        tree: &mut PageRenderTree,
        layout: &PageLayoutInfo,
        page_border_fill: Option<&PageBorderFill>,
        styles: &ResolvedStyleSet,
        bin_data_content: &[BinDataContent],
        hide_fill: bool,
    ) {
        // hide_fill: 커스텀 채우기(색/그라데이션/이미지)는 억제하되 흰 종이 바탕은 유지 (#2083).
        // [#5717] 구역정의 bit9(첫 쪽에만 배경)가 켜진 구역에서는 첫 쪽이 아니면
        // 커스텀 채우기 전체를 hide_fill 과 동일하게 억제한다(흰 종이 바탕 유지).
        // 성북구 실측: 한글은 남색 배경을 1쪽에만 칠한다 — rhwp 는 172쪽 전부였다.
        let hide_fill = hide_fill
            || (self.page_border_fill_first_page_only.get().1
                && !self.current_page_is_section_first.get());
        let (page_bg_color, page_bg_gradient, page_bg_image) = if hide_fill {
            (Some(0x00FFFFFF), None, None)
        } else if let Some(pbf) = page_border_fill {
            if pbf.border_fill_id > 0 {
                let bf_idx = (pbf.border_fill_id - 1) as usize;
                if let Some(bs) = styles.border_styles.get(bf_idx) {
                    // 색·그라데이션과 같은 구역 표시 조건을 소비한다. SHOW_ALL인
                    // 이미지 배경도 미주 등 뒤쪽에 새로 생긴 쪽에 유지해야 한다.
                    let img = {
                        bs.image_fill.as_ref().and_then(|img_fill| {
                            find_bin_data_bytes(bin_data_content, img_fill.bin_data_id).map(
                                |data| {
                                    crate::renderer::image_resolver::resolve_page_background_tone(
                                        PageBackgroundImage {
                                            data,
                                            fill_mode: img_fill.fill_mode,
                                            brightness: img_fill.brightness,
                                            contrast: img_fill.contrast,
                                            effect: img_fill.effect,
                                        },
                                    )
                                },
                            )
                        })
                    };
                    (bs.fill_color.or(Some(0x00FFFFFF)), bs.gradient.clone(), img)
                } else {
                    (Some(0x00FFFFFF), None, None)
                }
            } else {
                (Some(0x00FFFFFF), None, None)
            }
        } else {
            (Some(0x00FFFFFF), None, None)
        };

        let fill_area = if hide_fill {
            0 // 종이 바탕은 페이지 전체
        } else {
            page_border_fill
                .map(|pbf| (pbf.attr >> 3) & 0x03)
                .unwrap_or(0)
        };
        let bg_bbox = match fill_area {
            1 => BoundingBox::new(
                layout.body_area.x,
                layout.body_area.y,
                layout.body_area.width,
                layout.body_area.height,
            ),
            _ => BoundingBox::new(0.0, 0.0, layout.page_width, layout.page_height),
        };

        let bg_id = tree.next_id();
        let bg_node = RenderNode::new(
            bg_id,
            RenderNodeType::PageBackground(PageBackgroundNode {
                background_color: page_bg_color,
                border_color: None,
                border_width: 0.0,
                gradient: page_bg_gradient,
                image: page_bg_image,
            }),
            bg_bbox,
        );
        tree.root.children.push(bg_node);
    }

    /// 자동 쪽번호의 최종 글자 기준선(96dpi 등의 레이아웃 좌표)이다.
    /// 꼬리말 밴드의 아래끝은 종이 높이에서 아래쪽 여백을 뺀 선이다.
    /// 밴드가 있는 경우 꼬리말 여백만 바꾼 한컴 대조군에서는 쪽번호가 이동하지 않는다.
    fn footer_page_number_y(
        &self,
        layout: &PageLayoutInfo,
        footer_area: &LayoutRect,
        style: &TextStyle,
        source_hft: bool,
        source_descent_em: Option<f64>,
    ) -> f64 {
        let font_size = style.font_size;
        let margin_footer = (layout.page_height - (footer_area.y + footer_area.height)).max(0.0);
        let band_bottom = if margin_footer > 1e-6 {
            footer_area.y + margin_footer
        } else {
            // 꼬리말 밴드가 없으면 자동 번호는 남은 아래쪽 여백의 중앙을 쓴다.
            // 뺄셈으로 복구한0의 부동소수점 오차만 허용한다.
            footer_area.y + footer_area.height / 2.0
        };
        // 글상자 상단과 기준선을 혼용하지 않고 아래끝에서 기준선 여유를 뺀다.
        band_bottom - Self::page_number_descent(style, source_hft, source_descent_em)
    }

    /// 위쪽 자동 쪽번호의 최종 글자 기준선이다. 꼬리말 쪽의 거울이다.
    /// 한컴 Print는 글자 칸(1em)의 위끝을 머리말 밴드의 위끝(위쪽 여백 선)에 두고,
    /// 머리말 밴드가 없으면 위쪽 여백의 중앙에 둔다. 위쪽 10mm·머리말 30mm는 36.12pt,
    /// 위쪽 20mm·머리말 15mm는 64.44pt, 위쪽 25mm·머리말 0mm는 43.20pt(10pt 함초롬바탕)다.
    fn header_page_number_y(
        header_area: &LayoutRect,
        style: &TextStyle,
        source_hft: bool,
        source_descent_em: Option<f64>,
    ) -> f64 {
        let band_top = if header_area.height > 1e-6 {
            header_area.y
        } else {
            header_area.y / 2.0
        };
        band_top + style.font_size - Self::page_number_descent(style, source_hft, source_descent_em)
    }

    /// 자동 쪽번호 글자 칸의 기준선 아래 여유.
    /// 독립 한컴 Print의 HFT Type3 글상자는 em=1000, yMin=-200이다.
    /// TTF의 기존 기준선 여유를 HFT에도 쓰면 자동 번호가 약 0.133em 위에 놓인다.
    /// 미수록 TTF는 기존 여유를 유지한다. SFNT 하강 메트릭이 있는 경우
    /// 측정 원본의 값을 쓰며 출력용 대체 face의 메트릭으로 바꾸지 않는다.
    fn page_number_descent(
        style: &TextStyle,
        source_hft: bool,
        source_descent_em: Option<f64>,
    ) -> f64 {
        let font_size = style.font_size;
        if source_hft {
            font_size * 0.2
        } else {
            let face = super::style_resolver::primary_font_name(
                style
                    .metric_font_family
                    .as_deref()
                    .unwrap_or(&style.font_family),
            );
            let descent_em = source_descent_em
                .or_else(|| font_metrics_data::win_descent_em(face, style.bold, style.italic));
            font_size * descent_em.unwrap_or(1.0 / 3.0)
        }
    }

    fn page_number_baseline_y(
        &self,
        layout: &PageLayoutInfo,
        page_border_fill: Option<&PageBorderFill>,
        style: &TextStyle,
        source_hft: bool,
        source_descent_em: Option<f64>,
    ) -> Option<f64> {
        let pbf = page_border_fill.filter(|p| p.border_fill_id > 0)?;
        let paper_based = matches!(pbf.basis, PageBorderBasis::PaperBased);
        if paper_based {
            return None;
        }
        // 쪽 테두리 경로도 같은 아래쪽 여백 기준선을 소비한다.
        Some(self.footer_page_number_y(
            layout,
            &layout.footer_area,
            style,
            source_hft,
            source_descent_em,
        ))
    }

    fn build_page_borders(
        &self,
        tree: &mut PageRenderTree,
        layout: &PageLayoutInfo,
        page_border_fill: Option<&PageBorderFill>,
        styles: &ResolvedStyleSet,
    ) {
        // [#5717] 구역정의 bit8(첫 쪽에만 테두리)가 켜진 구역에서는 첫 쪽이 아니면
        // 쪽 테두리를 그리지 않는다. 꺼진 문서(코퍼스 [X,1,1] 테두리 11건)는 한글도
        // 전 쪽에 그리므로 현행 유지.
        if self.page_border_fill_first_page_only.get().0
            && !self.current_page_is_section_first.get()
        {
            return;
        }
        if let Some(pbf) = page_border_fill.filter(|p| p.border_fill_id > 0) {
            let bf_idx = (pbf.border_fill_id - 1) as usize;
            if let Some(bs) = styles.border_styles.get(bf_idx) {
                // 외곽선 위치 기준: PageBorderFill.basis (PaperBased/BodyBased).
                // 회귀 history:
                //   - task877: paper_based = (attr & 0x01) != 0 — sample16 정합, 시험지 회귀
                //   - #920: paper_based = (attr & 0x01) == 0 — 시험지 정합, sample16 회귀
                //   - #952: paper_based = true 전역 — 당시 모든 sample 정합 판정
                //   - #987: bfid 정정 + attr 존중 — 변환본 logo overlap 회귀 (#1006)
                // 정답: PageBorderFill.basis 를 직접 따른다.
                // HWP3 원본은 쪽 기준(BodyBased), HWP5/HWPX는 저장된 UI 기준에 따라
                // PaperBased/BodyBased를 분리한다.
                // 또한 머리말 conditional clip 제거 (그림 이동 시 외곽선 shrink 회귀 해소),
                // 꼬리말 clip 은 유지 (페이지 번호 외곽선 안쪽 회귀 해소 — PR #1011).
                // [Task #1029] PR #1003 cherry-pick `--theirs` 충돌 해소로 본 로직이
                // PR #987 attr 비트 해석으로 revert 되어 HWP3 native (attr=0) 만
                // body-edge 로 좁아진 시각 회귀 발생 — 본 task 에서 PR #1011 상태 복원.
                let paper_based = matches!(pbf.basis, PageBorderBasis::PaperBased);
                if std::env::var("RHWP_DEBUG_PAGE_BORDER").is_ok() {
                    eprintln!(
                        "PAGE_BORDER: attr=0x{:08x} bit0={} bit1={} bit2={} paper_based={} bfid={} spacing(L={},R={},T={},B={})",
                        pbf.attr, pbf.attr & 0x01, (pbf.attr >> 1) & 0x01, (pbf.attr >> 2) & 0x01,
                        paper_based, pbf.border_fill_id,
                        pbf.spacing_left, pbf.spacing_right, pbf.spacing_top, pbf.spacing_bottom,
                    );
                }
                let borders = &bs.borders;
                let rect = page_border_rect(pbf, layout, self.dpi);
                let (bx, by, bw, bh) = (rect.x, rect.y, rect.width, rect.height);

                let top_nodes =
                    create_border_line_nodes(tree.frame_mut(), &borders[2], bx, by, bx + bw, by);
                let bottom_nodes = create_border_line_nodes(
                    tree.frame_mut(),
                    &borders[3],
                    bx,
                    by + bh,
                    bx + bw,
                    by + bh,
                );
                let left_nodes =
                    create_border_line_nodes(tree.frame_mut(), &borders[0], bx, by, bx, by + bh);
                let right_nodes = create_border_line_nodes(
                    tree.frame_mut(),
                    &borders[1],
                    bx + bw,
                    by,
                    bx + bw,
                    by + bh,
                );
                for mut n in top_nodes
                    .into_iter()
                    .chain(bottom_nodes)
                    .chain(left_nodes)
                    .chain(right_nodes)
                {
                    if let RenderNodeType::Line(line) = &mut n.node_type {
                        // 독립 Print의 용지 테두리는 최소 한 장치 픽셀의
                        // 폭을 유지하면서 원래 분수 좌표에 coverage를 나눈다.
                        // 표 격자·일반 도형의 기존 화소 중심 정렬과 구분한다.
                        line.style.preserve_fractional_position = true;
                    }
                    tree.root.children.push(n);
                }
            }
        }
    }

    fn header_table_area_from_page_border(
        &self,
        layout: &PageLayoutInfo,
        page_border_fill: Option<&PageBorderFill>,
    ) -> Option<LayoutRect> {
        let pbf = page_border_fill.filter(|p| p.border_fill_id > 0)?;
        if !matches!(pbf.basis, PageBorderBasis::PaperBased) {
            return None;
        }

        let left = hwpunit_to_px(pbf.spacing_left as i32, self.dpi);
        let right = layout.page_width - hwpunit_to_px(pbf.spacing_right as i32, self.dpi);
        if right <= left {
            return None;
        }

        let mut area = layout.header_area;
        area.x = left;
        area.width = right - left;
        Some(area)
    }

    /// 확장 바탕쪽을 기존 렌더 트리에 추가한다 (외부 호출용).
    pub(crate) fn build_master_page_into(
        &self,
        tree: &mut PageRenderTree,
        active_master_page: Option<&MasterPage>,
        layout: &PageLayoutInfo,
        composed: &[ComposedParagraph],
        styles: &ResolvedStyleSet,
        bin_data_content: &[BinDataContent],
        section_index: usize,
        page_number: u32,
    ) {
        self.build_master_page(
            tree,
            active_master_page,
            layout,
            composed,
            styles,
            bin_data_content,
            section_index,
            page_number,
        );
    }

    /// 바탕쪽 영역 노드를 생성하여 tree에 추가한다.
    fn build_master_page(
        &self,
        tree: &mut PageRenderTree,
        active_master_page: Option<&MasterPage>,
        layout: &PageLayoutInfo,
        composed: &[ComposedParagraph],
        styles: &ResolvedStyleSet,
        bin_data_content: &[BinDataContent],
        section_index: usize,
        page_number: u32,
    ) {
        if let Some(mp) = active_master_page {
            // [hwpx-cowork] 2026-12-16 영역 0×0 바탕쪽도 그린다. 종전 '0×0 = MEMO 컨트롤 오분류' 가드는
            // HWP5 파서가 LIST_HEADER 를 읽을 때 이미 걸러낸다(parser/body_text.rs) — 여기서 다시 막으면
            // HWPX 바탕쪽(masterpage*.xml 은 오분류가 없다)의 `textWidth="0" textHeight="0"` 문서에서 바탕쪽 전체가
            // 빠졌다. 한/글 2022 실측: 그런 바탕쪽도 그리고 글 영역은 본문 영역(column_separators::master_text_frame).
            if !mp.paragraphs.is_empty() {
                let previous_page_number = self.current_page_number.get();
                // HWPX masterPage@pageNumber/hasNumRef is not a reliable signal to suppress
                // inline autoNum(PAGE) controls. exam_social.hwpx uses pageNumber=0 and
                // hasNumRef=0 even though the bottom master-page table contains the visible
                // page number. Header duplicate page numbers are handled at the AutoNumber
                // placeholder level instead of disabling master-page numbering wholesale.
                self.current_page_number.set(page_number);
                let mp_id = tree.next_id();
                let paper_area = LayoutRect {
                    x: 0.0,
                    y: 0.0,
                    width: layout.page_width,
                    height: layout.page_height,
                };
                let body_area = &layout.body_area;
                // HWP/HWPX에서 `PAGE` 기준은 물리 용지(PAPER)가 아니라 본문 영역 기준이다.
                // 바탕쪽은 본문보다 먼저 렌더링되므로 표 위치 계산용 현재 페이지 context를
                // 여기서 명시적으로 채워야 `vertRelTo=PAGE`, `horzRelTo=PAGE`가 올바르게 동작한다.
                self.prime_page_layout_env(layout);
                let mut mp_node = RenderNode::new(
                    mp_id,
                    RenderNodeType::MasterPage,
                    layout_rect_to_bbox(&paper_area),
                );
                // 바탕쪽 그룹에 provenance layer 부여 (#2318): layer 없는 자식(텍스트 라인 등)이
                // 상속받아 replay plane 분류에서 BehindText 상한이 적용된다.
                mp_node.layer = Some(RenderLayerInfo::new(None, 0, 0).for_master_page());
                // 바탕쪽 문단 렌더링: 컨트롤(표/도형/그림)은 compute_object_position으로 배치,
                // 텍스트 문단은 layout_paragraph로 배치
                // Master-page plain paragraphs belong to the declared text frame,
                // whose origin is the page's body margin (as for master column
                // separators). Paper-relative objects retain paper_area below.
                let text_area = column_separators::master_text_frame(mp, layout, self.dpi);
                let mut mp_y_offset = text_area.y;
                let mut mp_positioned: Option<Vec<Paragraph>> = None;
                for (pi, para) in mp.paragraphs.iter().enumerate() {
                    let has_controls = !para.controls.is_empty();
                    // [hwpx-cowork] 바탕쪽 문단 위 = 본문 위 + 저장 줄 vpos, 저장 줄이 없으면 앞 문단까지의
                    // 흐름 끝. 한/글 실측: 문단·단 기준 개체가 앵커 문단 위(첫 문단 = 본문 왼쪽 위)에 놓이고,
                    // 앞 글 문단 한 줄 뒤 앵커 문단의 표는 본문 위 + 1980HU(159px).
                    // 문단 기준 자리차지 개체가 있으면 저장 첫 줄 vpos 는 개체 아래로 밀린 줄이다
                    // (한/글 재저장: 표 1980~7980, 앵커 줄 vpos 7980) — 그때는 앞 문단 흐름 끝을 쓴다.
                    let mp_para_pushes = para.controls.iter().any(|c| {
                        let common = match c {
                            Control::Table(t) => &t.common,
                            Control::Picture(p) => &p.common,
                            Control::Shape(s) => s.common(),
                            _ => return false,
                        };
                        !common.treat_as_char
                            && common.text_wrap == crate::model::shape::TextWrap::TopAndBottom
                            && common.vert_rel_to == VertRelTo::Para
                    });
                    let mp_para_y = para
                        .line_segs
                        .first()
                        .filter(|ls| !ls.is_missing_lineseg_placeholder() && !mp_para_pushes)
                        .map(|ls| {
                            (body_area.y + hwpunit_to_px(ls.vertical_pos.max(0), self.dpi))
                                .max(mp_y_offset)
                        })
                        .unwrap_or(mp_y_offset);
                    let mp_region = crate::renderer::float_placement::RegionFloatFrame {
                        horz: *body_area,
                        page: *body_area,
                        paper: paper_area,
                        para_y: mp_para_y,
                        dpi: self.dpi,
                    };
                    // 이 문단의 문단 기준 자리차지 개체 바닥(앵커 글 줄은 그 아래로 밀린다).
                    let mut mp_para_flow_bottom = mp_para_y;
                    if has_controls {
                        for (ci, ctrl) in para.controls.iter().enumerate() {
                            let layer = self.render_layer_from_master_control(
                                ctrl,
                                pi,
                                ci,
                                &paper_area,
                                body_area,
                            );
                            let mut temp_parent = layer.map(|_| {
                                RenderNode::new(
                                    0,
                                    RenderNodeType::MasterPage,
                                    layout_rect_to_bbox(&paper_area),
                                )
                            });
                            let target_node = temp_parent.as_mut().unwrap_or(&mut mp_node);
                            match ctrl {
                                Control::Shape(shape) => {
                                    // [hwpx-cowork] 바탕쪽 도형: 영역 틀 규칙으로 원점을 정하고
                                    // 종이 기준 사본으로 그린다(아래 종전 col_area 경로 대체).
                                    let common = shape.common();
                                    let (w, h) = self.resolve_object_size(
                                        common,
                                        body_area,
                                        body_area,
                                        &paper_area,
                                    );
                                    let (x, y) = mp_region.ink_origin(common, w, h);
                                    let positioned = mp_positioned
                                        .get_or_insert_with(|| mp.paragraphs.clone());
                                    if let Some(Control::Shape(s)) = positioned
                                        .get_mut(pi)
                                        .and_then(|p| p.controls.get_mut(ci))
                                    {
                                        *s.common_mut() =
                                            crate::renderer::float_placement::region_positioned_common(
                                                common, x, y, self.dpi,
                                            );
                                    }
                                    self.layout_shape(
                                        tree.frame_mut(),
                                        target_node,
                                        positioned,
                                        pi,
                                        ci,
                                        section_index,
                                        styles,
                                        body_area,
                                        body_area,
                                        &paper_area,
                                        mp_region.para_y,
                                        Alignment::Left,
                                        bin_data_content,
                                        &std::collections::HashMap::new(),
                                        false,
                                        Some((x, y)), // [hwpx-cowork] 영역 틀이 확정한 바탕쪽 원점.
                                    );
                                }
                                Control::Equation(_) => {
                                    // [바탕쪽 col_area] 바탕쪽에는 단(column)·문단 흐름이
                                    // 없다. `Para`/`Column` 기준 가로 위치는 물리 용지가
                                    // 아니라 본문 텍스트 영역을 기준으로 해석해야 한다
                                    // (한컴 정합). col_area 로 paper_area 를 그대로 넘기면
                                    // Para-Left 개체가 용지 좌단(x=0), Para-Right 개체가
                                    // 용지 우단(x=용지폭)에 붙어 좌우 여백 밖으로 튄다
                                    // (머리말 쪽번호/홀수형 상자). 세로 기준은 기존 동작을
                                    // 보존하기 위해 용지 y/height 를 유지하고, 가로(x/width)
                                    // 만 본문 영역으로 교정한다. `Paper`/`Page` 기준은
                                    // compute_object_position 에서 paper_area/body_area 를
                                    // 직접 쓰므로 이 값에 영향받지 않는다.
                                    let master_col_area = LayoutRect {
                                        x: body_area.x,
                                        y: paper_area.y,
                                        width: body_area.width,
                                        height: paper_area.height,
                                    };
                                    self.layout_shape(
                                        tree.frame_mut(),
                                        target_node,
                                        &mp.paragraphs,
                                        pi,
                                        ci,
                                        section_index,
                                        styles,
                                        &master_col_area,
                                        body_area,
                                        &paper_area,
                                        paper_area.y,
                                        Alignment::Left,
                                        bin_data_content,
                                        &std::collections::HashMap::new(),
                                        false,
                                        None,
                                    );
                                }
                                Control::Picture(pic) => {
                                    let (pic_w, pic_h) = self.resolve_object_size(
                                        &pic.common,
                                        &paper_area,
                                        body_area,
                                        &paper_area,
                                    );
                                    // [hwpx-cowork] 영역 틀 규칙(문단·단 = 본문 영역, 여백 포함).
                                    let (pic_x, pic_y) =
                                        mp_region.ink_origin(&pic.common, pic_w, pic_h);
                                    let pic_area = super::layout::LayoutRect {
                                        x: pic_x,
                                        y: pic_y,
                                        width: pic_w,
                                        height: pic_h,
                                    };
                                    let mut positioned = (**pic).clone();
                                    positioned.common.horizontal_offset = 0;
                                    positioned.common.vertical_offset = 0;
                                    positioned.common.horz_rel_to = HorzRelTo::Para;
                                    positioned.common.vert_rel_to = VertRelTo::Para;
                                    positioned.common.horz_align = HorzAlign::Left;
                                    positioned.common.vert_align = VertAlign::Top;
                                    self.layout_picture(
                                        tree.frame_mut(),
                                        target_node,
                                        &positioned,
                                        &pic_area,
                                        bin_data_content,
                                        Alignment::Left,
                                        Some(section_index),
                                        // [#4334] 바탕쪽 문단/컨트롤 로컬 인덱스(pi/ci) — 이전에는
                                        // None 이라 stableIndex 가 next_id() 폴백에 의존했다.
                                        // Control::Table/Shape 분기(위)가 이미 이 pi/ci 를
                                        // object_stable_index 계산에 쓰던 것과 같은 값.
                                        Some(pi),
                                        Some(ci),
                                        None, // [Task #1151 v4] cell_ctx: 바탕쪽 picture 는 셀 중첩 없음
                                        styles,
                                    );
                                }
                                Control::Table(t) => {
                                    let alignment = styles
                                        .para_styles
                                        .get(para.para_shape_id as usize)
                                        .map(|s| s.alignment)
                                        .unwrap_or(Alignment::Left);
                                    // 바탕쪽 표: PAPER 기준은 paper_area, PAGE 기준은 위에서 설정한
                                    // current_body_area를 통해 본문 영역으로 계산된다.
                                    // [hwpx-cowork] 원점은 영역 틀 규칙으로 확정해 넘긴다(문단·단 기준이
                                    // 종이 (0,0) 에 놓이던 것, 여백·음수 오프셋·쪽 영역 끌어올림).
                                    let (tw, th) = (
                                        hwpunit_to_px(t.common.width as i32, self.dpi),
                                        hwpunit_to_px(t.common.height as i32, self.dpi),
                                    );
                                    let (tx, ty) = mp_region.ink_origin(&t.common, tw, th);
                                    self.layout_table(
                                        tree.frame_mut(),
                                        target_node,
                                        t,
                                        section_index,
                                        styles,
                                        0,
                                        &paper_area,
                                        ty,
                                        bin_data_content,
                                        0,
                                        Some((pi, ci)),
                                        alignment,
                                        None,
                                        0.0,
                                        0.0,
                                        None,
                                        None,
                                        None,
                                        false,
                                        0.0,
                                        Some((Some(tx), ty)),
                                        Self::standalone_table_char_border_fill(
                                            Some(para),
                                            t,
                                            styles,
                                        ),
                                    );
                                }
                                Control::ColumnDef(definition) => {
                                    for mut line in column_separators::master_page_lines(
                                        mp, definition, layout, self.dpi,
                                    ) {
                                        line.section_index = Some(section_index);
                                        line.para_index = Some(pi);
                                        line.control_index = Some(ci);
                                        let bbox = line.ink_bbox();
                                        target_node.children.push(RenderNode::new(
                                            tree.next_id(),
                                            RenderNodeType::Line(line),
                                            bbox,
                                        ));
                                    }
                                }
                                _ => {}
                            }
                            if let (Some(layer), Some(temp_parent)) = (layer, temp_parent.as_mut())
                            {
                                Self::push_layered_paper_children(
                                    &mut mp_node.children,
                                    temp_parent,
                                    layer,
                                );
                            }
                            // [hwpx-cowork] 흐름 끝: 문단 기준 자리차지 개체는 앵커 글 줄을 아래로 민다.
                            let flow_common = match ctrl {
                                Control::Table(t) => Some(&t.common),
                                Control::Picture(p) => Some(&p.common),
                                Control::Shape(s) => Some(s.common()),
                                _ => None,
                            };
                            if let Some(c) = flow_common.filter(|c| {
                                !c.treat_as_char
                                    && c.text_wrap == crate::model::shape::TextWrap::TopAndBottom
                                    && c.vert_rel_to == VertRelTo::Para
                            }) {
                                let (_, oy) = mp_region.ink_origin(c, 0.0, 0.0);
                                let bottom = oy
                                    + hwpunit_to_px(c.height as i32, self.dpi)
                                    + hwpunit_to_px(i32::from(c.margin.bottom), self.dpi);
                                mp_para_flow_bottom = mp_para_flow_bottom.max(bottom);
                            }
                        }
                        // [hwpx-cowork] 개체가 든 바탕쪽 문단의 글도 그린다 — 한/글 실측(probe.py
                        // master_text): "앵커 문단 글" 줄이 문단 기준 자리차지 표 바닥(239px)에 놓인다.
                        // 종전에는 컨트롤이 있는 바탕쪽 문단의 글을 통째로 버렸다. 보이는 글자가 있는
                        // 문단만 그린다(그림 하나·쪽 번호 자리만 있는 실문서 바탕쪽 문단은 종전 그대로).
                        if para.text.chars().any(|c| !c.is_whitespace() && !c.is_control()) {
                            let mut comp =
                                crate::renderer::composer::compose_paragraph_in_context(para, styles);
                            self.substitute_hf_field_markers(&mut comp, page_number);
                            comp.tab_extended.clear();
                            let stored_y = para
                                .line_segs
                                .first()
                                .filter(|ls| !ls.is_missing_lineseg_placeholder())
                                .map(|ls| body_area.y + hwpunit_to_px(ls.vertical_pos, self.dpi));
                            let text_y = stored_y.map_or(mp_para_flow_bottom, |y| {
                                y.max(mp_para_flow_bottom)
                            });
                            let end = self.layout_paragraph(
                                tree.frame_mut(),
                                &mut mp_node,
                                para,
                                Some(&comp),
                                styles,
                                body_area,
                                text_y,
                                0,
                                usize::MAX - pi,
                                None,
                                None,
                                None, // 바탕쪽 컨텍스트 — wrap zone 무관
                            );
                            mp_y_offset = mp_y_offset.max(end);
                        }
                        // [hwpx-cowork] 저장 줄이 없는 다음 문단의 위: 앵커 글 첫 줄(줄 높이 + 줄 간격) 뒤.
                        let (lh, ls) = para
                            .line_segs
                            .first()
                            .filter(|l| !l.is_missing_lineseg_placeholder())
                            .map(|l| (l.line_height, l.line_spacing))
                            .or_else(|| {
                                crate::renderer::composer::compose_paragraph(para)
                                    .lines
                                    .first()
                                    .map(|l| (l.line_height, l.line_spacing))
                            })
                            .unwrap_or((0, 0));
                        mp_y_offset = mp_y_offset.max(
                            mp_para_flow_bottom
                                + hwpunit_to_px(lh, self.dpi)
                                + hwpunit_to_px(ls, self.dpi),
                        );
                    } else if !para.text.is_empty() {
                        // 컨트롤 없는 텍스트 문단: vpos 기반 y 위치 사용
                        let mut comp =
                            crate::renderer::composer::compose_paragraph_in_context(para, styles);
                        self.substitute_hf_field_markers(&mut comp, page_number);
                        // 바탕쪽 탭은 레이아웃 위치 지정용이므로 탭 리더를 그리지 않음
                        comp.tab_extended.clear();
                        // LINE_SEG vpos로 문단 시작 y 결정 (빈 문단 건너뜀 보상)
                        // [hwpx-cowork] vpos·글 영역은 본문 영역 기준(위 실측).
                        if let Some(first_ls) = para.line_segs.first() {
                            let vpos_y =
                                text_area.y + hwpunit_to_px(first_ls.vertical_pos, self.dpi);
                            if vpos_y > mp_y_offset {
                                mp_y_offset = vpos_y;
                            }
                        }
                        mp_y_offset = self.layout_paragraph(
                            tree.frame_mut(),
                            &mut mp_node,
                            para,
                            Some(&comp),
                            styles,
                            &text_area,
                            mp_y_offset,
                            0,
                            usize::MAX - pi,
                            None,
                            None,
                            None, // 바탕쪽 컨텍스트 — wrap zone 무관
                        );
                    } else {
                        // 빈 문단: LINE_SEG vpos로 y 위치 갱신
                        if let Some(first_ls) = para.line_segs.first() {
                            let vpos_y =
                                text_area.y + hwpunit_to_px(first_ls.vertical_pos, self.dpi);
                            let lh = hwpunit_to_px(first_ls.line_height, self.dpi);
                            let ls = hwpunit_to_px(first_ls.line_spacing, self.dpi);
                            mp_y_offset = (vpos_y + lh + ls).max(mp_y_offset);
                        }
                    }
                }
                // Hancom prepares master-page furniture through object order, not raw XML
                // order: text-wrap plane, zOrder, then stable source index.
                Self::sort_paper_render_nodes(&mut mp_node.children);
                tree.root.children.push(mp_node);
                self.current_page_number.set(previous_page_number);
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    /// 머리말·꼬리말에 직접 놓인 부동 그림.
    ///
    /// [#6608] 머리말·꼬리말 안 개체는 그 틀(`area`)이 배치 기준이다 — 용지(`Paper`)·
    /// 쪽(`Page`) 기준도 물리 용지나 본문 영역이 아니라 틀 원점에서 오프셋을 잰다.
    /// `pic-in-head-02.hwp` 머리말 그림(`PAPER`, 오프셋 (245, 1066)HU)을 한/글은
    /// 틀 원점 (왼쪽 여백 75.6, 위 여백 37.8)px 에서 재 (78.68, 51.94)px 에 그리는데,
    /// 종전엔 용지 (0, 0) 에서 재 (3.3, 14.2)px 였다 — 6쪽 전부 쪽 여백만큼 어긋났다.
    /// 실측은 `PAPER` 만 있고 `Page` 는 같은 틀로 푼다(본문 영역은 머리말 안에서 뜻이 없다).
    fn layout_header_footer_picture(
        &self,
        tree: &mut PageLayoutContext,
        area_node: &mut RenderNode,
        pic: &crate::model::image::Picture,
        area: &LayoutRect,
        para_y: f64,
        bin_data_content: &[BinDataContent],
        outer_section_index: Option<usize>,
        inner_para_index: usize,
        inner_control_index: usize,
        outer_hf_ref: Option<crate::renderer::render_tree::HeaderFooterImageRef>,
        // [#6284] 캡션 문단 조판에 필요하다.
        styles: &ResolvedStyleSet,
    ) {
        let rotation = pic.shape_attr.rotation_angle.rem_euclid(360);
        let uses_rotated_frame = rotation != 0
            && pic.shape_attr.current_width > 0
            && pic.shape_attr.current_height > 0
            && pic.common.width > 0
            && pic.common.height > 0;
        let (pic_width_hu, pic_height_hu) = if uses_rotated_frame {
            (
                pic.shape_attr.current_width as i32,
                pic.shape_attr.current_height as i32,
            )
        } else {
            picture_display_size_hu(pic)
        };
        let frame_width = if uses_rotated_frame {
            hwpunit_to_px(pic.common.width as i32, self.dpi)
        } else {
            hwpunit_to_px(pic_width_hu, self.dpi)
        };
        let frame_height = if uses_rotated_frame {
            hwpunit_to_px(pic.common.height as i32, self.dpi)
        } else {
            hwpunit_to_px(pic_height_hu, self.dpi)
        };

        // [hwpx-cowork] 영역 틀 규칙 — 바깥 여백(왼쪽·위)만큼 안쪽, 음수 오프셋 0
        // (한/글 실측: 머리말 그림 여백 283 → +3.8px, 세로 -1000 → 틀 위).
        let (frame_x, frame_y) = crate::renderer::float_placement::RegionFloatFrame {
            horz: *area,
            page: *area,
            paper: *area,
            para_y,
            dpi: self.dpi,
        }
        .ink_origin(&pic.common, frame_width, frame_height);
        let mut positioned = pic.clone();
        positioned.common.horizontal_offset = 0;
        positioned.common.vertical_offset = 0;
        positioned.common.horz_rel_to = HorzRelTo::Para;
        positioned.common.vert_rel_to = VertRelTo::Para;
        positioned.common.horz_align = HorzAlign::Left;
        positioned.common.vert_align = VertAlign::Top;
        let pic_container = LayoutRect {
            x: frame_x,
            y: frame_y,
            width: frame_width,
            height: frame_height,
        };
        self.layout_picture_full(
            tree,
            area_node,
            &positioned,
            &pic_container,
            bin_data_content,
            Alignment::Left,
            outer_section_index,
            Some(inner_para_index),
            Some(inner_control_index),
            outer_hf_ref,
            None,
            styles,
        );
    }

    /// 머리말 영역 노드를 생성하여 tree에 추가한다.
    fn build_header(
        &self,
        tree: &mut PageRenderTree,
        page_content: &PageContent,
        paragraphs: &[Paragraph],
        composed: &[ComposedParagraph],
        styles: &ResolvedStyleSet,
        layout: &PageLayoutInfo,
        bin_data_content: &[BinDataContent],
        page_border_fill: Option<&PageBorderFill>,
    ) {
        self.current_page_number.set(page_content.page_number);
        let header_id = tree.next_id();
        let mut header_node = RenderNode::new(
            header_id,
            RenderNodeType::Header,
            layout_rect_to_bbox(&layout.header_area),
        );
        // 감추기 플래그가 설정된 페이지는 머리말 내용을 렌더링하지 않음
        let hidden = self
            .hidden_header_footer
            .borrow()
            .contains(&(page_content.page_index, true));
        if !hidden {
            if let Some(hf_ref) = &page_content.active_header {
                {
                    if let Some(ctrl) = crate::renderer::pagination::resolve_header_footer_control(
                        paragraphs, hf_ref,
                    ) {
                        if let Control::Header(header) = ctrl {
                            let header_table_area =
                                self.header_table_area_from_page_border(layout, page_border_fill);
                            // [Task #825] 머리말 그림 hit-test marker.
                            let outer_ref = crate::renderer::render_tree::HeaderFooterImageRef {
                                outer_para_index: hf_ref.para_index,
                                outer_control_index: hf_ref.control_index,
                                kind: crate::renderer::render_tree::HeaderFooterKind::Header,
                            };
                            self.layout_header_footer_paragraphs(
                                tree.frame_mut(),
                                &mut header_node,
                                &header.paragraphs,
                                composed,
                                styles,
                                &layout.header_area,
                                header_table_area.as_ref(),
                                page_content.page_index,
                                page_content.page_number,
                                bin_data_content,
                                Some(hf_ref.source_section_index),
                                Some(outer_ref),
                                true,
                                header.list_attr,
                                header.text_height,
                            );
                        }
                    }
                }
            }
        }
        // Header bbox를 자식 노드 범위까지 확장 + 셀 클리핑 해제
        // (머리말 표 셀 내 Shape가 header_area 밖에 배치될 수 있음)
        Self::expand_bbox_to_children(&mut header_node);
        Self::disable_cell_clip_recursive(&mut header_node);
        // [Task #825] 머리말 안 모든 ImageNode 에 header_footer_ref 부여 + 인덱스 정규화.
        // TAC 인라인 picture 는 layout_paragraph 경로에서 para_index = usize::MAX - i 로
        // 인코딩되어 ImageNode 에 저장되므로, 본 후처리로 inner para idx 회복.
        if let Some(hf_ref) = &page_content.active_header {
            let outer_ref = crate::renderer::render_tree::HeaderFooterImageRef {
                outer_para_index: hf_ref.para_index,
                outer_control_index: hf_ref.control_index,
                kind: crate::renderer::render_tree::HeaderFooterKind::Header,
            };
            Self::propagate_header_footer_ref(
                &mut header_node,
                &outer_ref,
                hf_ref.source_section_index,
            );
        }
        tree.root.children.push(header_node);
    }

    /// Preserve source provenance without rewriting shape layout/cache keys.
    /// Images retain their existing header/footer editing address normalization.
    fn propagate_header_footer_ref(
        node: &mut RenderNode,
        outer_ref: &crate::renderer::render_tree::HeaderFooterImageRef,
        section_index: usize,
    ) {
        node.header_footer_source = Some((section_index, outer_ref.clone()));
        // CaptionOwner currently describes body controls, not an HF subList.
        // Do not publish an internal key (or a fabricated body address) as owner.
        if let RenderNodeType::TextLine(line) = &mut node.node_type {
            line.caption_owner = None;
        }
        if let RenderNodeType::Image(img) = &mut node.node_type {
            // TAC 경로 인코딩 회복: para_index 가 MAX 근처면 usize::MAX - i 로 저장된 것.
            if let Some(pi) = img.para_index {
                if pi >= usize::MAX - 1024 {
                    img.para_index = Some(usize::MAX - pi);
                }
            }
            img.section_index = Some(section_index);
            img.header_footer_ref = Some(outer_ref.clone());
        }
        for child in node.children.iter_mut() {
            Self::propagate_header_footer_ref(child, outer_ref, section_index);
        }
    }

    /// 노드의 bbox를 자식 노드 범위까지 확장
    fn expand_bbox_to_children(node: &mut RenderNode) {
        let mut min_x = node.bbox.x;
        let mut min_y = node.bbox.y;
        let mut max_x = node.bbox.x + node.bbox.width;
        let mut max_y = node.bbox.y + node.bbox.height;
        for child in &node.children {
            min_x = min_x.min(child.bbox.x);
            min_y = min_y.min(child.bbox.y);
            max_x = max_x.max(child.bbox.x + child.bbox.width);
            max_y = max_y.max(child.bbox.y + child.bbox.height);
        }
        node.bbox.x = min_x;
        node.bbox.y = min_y;
        node.bbox.width = max_x - min_x;
        node.bbox.height = max_y - min_y;
    }

    /// 자식 노드의 TableCell clip을 재귀적으로 해제
    fn disable_cell_clip_recursive(node: &mut RenderNode) {
        if let RenderNodeType::TableCell(ref mut tc) = node.node_type {
            tc.clip = false;
        }
        for child in &mut node.children {
            Self::disable_cell_clip_recursive(child);
        }
    }

    /// 꼬리말 영역 노드를 생성하여 반환한다.
    fn build_footer(
        &self,
        tree: &mut PageLayoutContext,
        page_content: &PageContent,
        paragraphs: &[Paragraph],
        composed: &[ComposedParagraph],
        styles: &ResolvedStyleSet,
        layout: &PageLayoutInfo,
        bin_data_content: &[BinDataContent],
    ) -> RenderNode {
        self.current_page_number.set(page_content.page_number);
        let footer_id = tree.next_id();
        let mut footer_node = RenderNode::new(
            footer_id,
            RenderNodeType::Footer,
            layout_rect_to_bbox(&layout.footer_area),
        );
        // 감추기 플래그가 설정된 페이지는 꼬리말 내용을 렌더링하지 않음
        let hidden = self
            .hidden_header_footer
            .borrow()
            .contains(&(page_content.page_index, false));
        // [#6186] 꼬리말 subList 의 세로 정렬.
        // LIST_HEADER `list_attr` bit 21~22 (0=위 1=가운데 2=아래) — 표 셀과 같은 규약이며
        // HWP5(`parser/control.rs`)·HWPX(`parser/hwpx/section.rs` 의 `2 << 21`) 양쪽이
        // 같은 자리에 싣는다.
        let mut footer_valign: u32 = 0;
        if !hidden {
            if let Some(hf_ref) = &page_content.active_footer {
                {
                    if let Some(ctrl) = crate::renderer::pagination::resolve_header_footer_control(
                        paragraphs, hf_ref,
                    ) {
                        if let Control::Footer(footer) = ctrl {
                            footer_valign = (footer.list_attr >> 21) & 0x03;
                            // [Task #825] 꼬리말 그림 hit-test marker.
                            let outer_ref = crate::renderer::render_tree::HeaderFooterImageRef {
                                outer_para_index: hf_ref.para_index,
                                outer_control_index: hf_ref.control_index,
                                kind: crate::renderer::render_tree::HeaderFooterKind::Footer,
                            };
                            self.layout_header_footer_paragraphs(
                                tree,
                                &mut footer_node,
                                &footer.paragraphs,
                                composed,
                                styles,
                                &layout.footer_area,
                                None,
                                page_content.page_index,
                                page_content.page_number,
                                bin_data_content,
                                Some(hf_ref.source_section_index),
                                Some(outer_ref),
                                false,
                                footer.list_attr,
                                footer.text_height,
                            );
                        }
                    }
                }
            }
        }
        // [#6186] 꼬리말 글을 밴드 안에서 세로 정렬한다. 종전에는 `y_offset = area.y` 로
        // 무조건 밴드 맨 위에 놓아, `vertAlign="BOTTOM"` 문서의 쪽번호가 21.8px 위에
        // 그려졌다(156755659: 겹쳐 놓인 글상자 `2 - 2` 와 두 줄로 갈라져 보인다).
        //
        // 글이 놓이는 밴드의 **아래끝은 아래쪽 여백 선**이다. `footer_area` 는 본문
        // 하단부터 **꼬리말 여백 선**까지라 아래쪽 여백만큼 더 길다(이 문서: 56.7px 대
        // 실제 37.8px — 용지 84188 / footer 2834 / bottom 4251 HU). 그 아래끝으로
        // 정렬하면 19px 더 내려간다. `margin_footer` 는 `footer_page_number_y`
        // (Task #1728)가 쓰는 것과 같은 관용구로 되찾는다.
        if footer_valign > 0 && !footer_node.children.is_empty() {
            let margin_footer =
                (layout.page_height - (layout.footer_area.y + layout.footer_area.height)).max(0.0);
            let band_bottom = layout.footer_area.y + margin_footer;
            let content_bottom = footer_node
                .children
                .iter()
                .map(|c| c.bbox.y + c.bbox.height)
                .fold(f64::MIN, f64::max);
            let slack = band_bottom - content_bottom;
            // 내용이 밴드보다 크면 종전대로 위에서 시작한다 — 위로 밀어 올리지 않는다.
            let dy = if slack > 0.0 {
                if footer_valign == 1 {
                    slack / 2.0
                } else {
                    slack
                }
            } else {
                0.0
            };
            if dy > 0.05 {
                for child in footer_node.children.iter_mut() {
                    Self::translate_subtree_y(child, dy);
                }
            }
        }
        Self::expand_bbox_to_children(&mut footer_node);
        Self::disable_cell_clip_recursive(&mut footer_node);
        // [Task #825] 꼬리말 안 모든 ImageNode 에 header_footer_ref 부여 + 인덱스 정규화.
        if let Some(hf_ref) = &page_content.active_footer {
            let outer_ref = crate::renderer::render_tree::HeaderFooterImageRef {
                outer_para_index: hf_ref.para_index,
                outer_control_index: hf_ref.control_index,
                kind: crate::renderer::render_tree::HeaderFooterKind::Footer,
            };
            Self::propagate_header_footer_ref(
                &mut footer_node,
                &outer_ref,
                hf_ref.source_section_index,
            );
        }
        footer_node
    }

    /// 쪽 번호를 렌더링한다.
    fn build_page_number(
        &self,
        tree: &mut PageRenderTree,
        footer_node: &mut RenderNode,
        page_content: &PageContent,
        styles: &ResolvedStyleSet,
        layout: &PageLayoutInfo,
        page_border_fill: Option<&PageBorderFill>,
    ) {
        // 감추기(PageHide)에서 쪽 번호 감추기가 설정되어 있으면 건너뜀
        if let Some(ref ph) = page_content.page_hide {
            if ph.hide_page_num {
                return;
            }
        }
        if let Some(pnp) = &page_content.page_number_pos {
            if pnp.position == 0 {
                return;
            }
            let page_num_text = format_page_number(
                page_content.page_number,
                pnp.format,
                pnp.prefix_char,
                pnp.suffix_char,
                pnp.dash_char,
                pnp.user_symbol,
            );
            let target_area = match pnp.position {
                1..=3 | 7 | 9 => &layout.header_area,
                _ => &layout.footer_area,
            };

            // [#3048] 스타일이 없는 pgnp 의 기본 크기는 10pt 이다. 문서에
            // `쪽 번호` 스타일이 있으면 그 글자 모양을 사용한다. 원본 PDF 의
            // #7336 쪽번호는 HCRDotum 인데, 고정 `바탕`은 폭·획·세로 위치를
            // 모두 다르게 그렸다.
            const PAGE_NUMBER_PT: f64 = 10.0;
            let page_number_style_id = styles
                .page_number_char_style_id
                .filter(|&id| styles.char_styles.get(id).is_some());
            // 쪽번호도 본문과 같은 글자모양을 소비한다. 굵게·장평·자간과
            // 선언 글꼴 메트릭을 빼면 폭 측정과 실제 glyph가 원본 계약을 잃는다.
            // 숫자·장식은 기존과 같이 영문 슬롯(1)의 스타일로 잰 뒤 그대로 칠한다.
            let mut page_num_style = page_number_style_id
                .map(|id| resolved_to_text_style(styles, id as u32, 1))
                .unwrap_or_else(|| TextStyle {
                    font_family: "바탕".to_string(),
                    font_size: PAGE_NUMBER_PT * self.dpi / 72.0,
                    ..Default::default()
                });
            if page_num_style.font_family.is_empty() {
                page_num_style.font_family = "바탕".to_string();
            }
            if page_num_style.font_size <= 0.0 {
                page_num_style.font_size = PAGE_NUMBER_PT * self.dpi / 72.0;
            }
            let font_size = page_num_style.font_size;
            let source_descent_em = font_metrics_data::source_descent_em(
                super::style_resolver::primary_font_name(
                    page_num_style
                        .metric_font_family
                        .as_deref()
                        .unwrap_or(&page_num_style.font_family),
                ),
                page_num_style.bold,
                page_num_style.italic,
            );
            // 글줄 정보가 없는 HFT 자동 번호의 숫자·장식은 정렬에 쓴 원본
            // 전진폭으로 그린다. 본문의 저장 줄·기존 글꼴 선택에는 적용하지 않는다.
            page_num_style.fixed_glyph_advances = styles.page_number_font_is_hft;
            // 자동 번호는 저장 본문 줄의 원점을 쓰지 않고 위 target_area에서
            // 독립 배치한다. 본문 HFT의 종이 CTM을 다시 적용하지 않는다.
            page_num_style.hft_print_frame = false;

            // [#3048] 폭은 실제 폰트 메트릭으로 잰다. 종전 `문자수 × 크기 × 0.6` 은
            // 장식 공백이 든 `- 1 -`(5자)을 30pt 로 과대평가해(실측 24.8pt) 가운데·
            // 오른쪽 정렬 위치를 약 2pt 왼쪽으로 밀었다. 아래 TextRunNode 가 쓰는
            // 스타일과 **같은 값**으로 재야 측정과 렌더가 어긋나지 않는다.
            let text_width = estimate_text_width(&page_num_text, &page_num_style);

            let is_odd_page = page_content.page_number % 2 == 1;
            let x = match pnp.position {
                1 | 4 => target_area.x,
                3 | 6 => target_area.x + target_area.width - text_width,
                2 | 5 => target_area.x + (target_area.width - text_width) / 2.0,
                // 바깥쪽: 홀수쪽→오른쪽, 짝수쪽→왼쪽
                7 | 8 => {
                    if is_odd_page {
                        target_area.x + target_area.width - text_width
                    } else {
                        target_area.x
                    }
                }
                // 안쪽: 홀수쪽→왼쪽, 짝수쪽→오른쪽
                9 | 10 => {
                    if is_odd_page {
                        target_area.x
                    } else {
                        target_area.x + target_area.width - text_width
                    }
                }
                _ => target_area.x + (target_area.width - text_width) / 2.0,
            };

            // 자동 쪽번호는 아래쪽 여백 선·위쪽 여백 선을 기준으로 배치한다.
            let border_drawn = !page_content
                .page_hide
                .as_ref()
                .map(|ph| ph.hide_border)
                .unwrap_or(false);
            let is_footer = !matches!(pnp.position, 1..=3 | 7 | 9);
            let footer_center = if is_footer {
                self.footer_page_number_y(
                    layout,
                    target_area,
                    &page_num_style,
                    styles.page_number_font_is_hft,
                    source_descent_em,
                )
            } else {
                Self::header_page_number_y(
                    target_area,
                    &page_num_style,
                    styles.page_number_font_is_hft,
                    source_descent_em,
                )
            };
            // 본문 기준 테두리 경로도 공통 쪽번호 기준선을 사용한다.
            // 종이 기준 테두리·감추기 여부로 별도의 글자 원점을 만들지 않는다.
            let y = if is_footer {
                self.page_number_baseline_y(
                    layout,
                    page_border_fill,
                    &page_num_style,
                    styles.page_number_font_is_hft,
                    source_descent_em,
                )
                .filter(|_| border_drawn)
                .unwrap_or(footer_center)
            } else {
                footer_center
            };
            // 줄과 글자 상자는 같은 최종 기준선을 공유한다.
            // 글꼴 이름이나 각주 유무에 따른 임시 이동은 적용하지 않는다.
            let run_y = y - font_size;

            let line_id = tree.next_id();
            let mut line_node = RenderNode::new(
                line_id,
                RenderNodeType::TextLine(TextLineNode::new(font_size * 1.2, font_size)),
                BoundingBox::new(x, y - font_size, text_width, font_size * 1.2),
            );

            let run_id = tree.next_id();
            let run_node = RenderNode::new(
                run_id,
                RenderNodeType::TextRun(TextRunNode {
                    text: page_num_text,
                    style: page_num_style,
                    char_shape_id: None,
                    para_shape_id: None,
                    section_index: None,
                    para_index: None,
                    char_start: None,
                    cell_context: None,
                    is_para_end: true,
                    is_line_break_end: false,
                    rotation: 0.0,
                    is_vertical: false,
                    char_overlap: None,
                    border_fill_id: 0,
                    baseline: font_size,
                    field_marker: FieldMarkerType::None,
                    layout_positions: None,
                    display_text: None,
                }),
                BoundingBox::new(x, run_y, text_width, font_size),
            );
            line_node.children.push(run_node);

            match pnp.position {
                1..=3 | 7 | 9 => tree.root.children.push(line_node),
                _ => footer_node.children.push(line_node),
            }
        }
    }

    /// 이 쪽의 단을 차례로 그린다. 단의 자리는 쪽 나눔이 정한 영역이다(띠가 쪽 가운데에서 시작하면 그만큼 내려온 영역 — `placed_zone_layout`).
    #[allow(clippy::too_many_arguments)]
    fn build_columns(
        &self,
        tree: &mut PageLayoutContext,
        body_node: &mut RenderNode,
        paper_images: &mut Vec<RenderNode>,
        page_content: &PageContent,
        paragraphs: &[Paragraph],
        composed: &[ComposedParagraph],
        styles: &ResolvedStyleSet,
        bin_data_content: &[BinDataContent],
        measured_tables: &[MeasuredTable],
        layout: &PageLayoutInfo,
        outline_numbering_id: u16,
        wrap_around_paras: &[super::pagination::WrapAroundPara],
    ) -> footnote_frames::BodyFlowBottoms {
        // [hwpx-cowork] 2026-12-23 새 길 표의 기록과 크기는 본문 단을 그리는 동안만 본다.
        let _body_tables = self.enter_body_tables(page_content.section_index, paragraphs, measured_tables, styles, false);
        let mut body_flow_bottoms = footnote_frames::BodyFlowBottoms::new(layout.body_area.y);
        let mut band: Option<ColumnBand<'_>> = None;
        for column in &page_content.column_contents {
            let zone = column.zone_layout.as_ref().unwrap_or(layout);
            let area = zone.column_areas.get(usize::from(column.column_index)).copied().unwrap_or(zone.body_area);
            if band.as_ref().is_none_or(|band| (band.origin - column.zone_y_offset).abs() > 0.1) {
                self.close_column_band(tree, body_node, band.take());
                band = Some(ColumnBand { origin: column.zone_y_offset, zone, top: area.y, bottom: 0.0 });
            }
            let (node, bottom) = {
                let ctx = ColumnItemCtx {
                    page_content,
                    paragraphs,
                    composed,
                    styles,
                    bin_data_content,
                    measured_tables,
                    layout,
                    col_area: &area,
                    outline_numbering_id,
                    multi_col_width: body_column::uneven_column_width_hu(zone, &area, self.dpi),
                    wrap_anchors: &column.wrap_anchors,
                    inline_flow_plans: &column.inline_flow_plans,
                    computed_paragraphs: &column.computed_paragraphs,
                    paragraph_float_placements: &column.paragraph_float_placements,
                    float_pushed_line_spacings: &column.float_pushed_line_spacings,
                };
                self.build_body_column(tree, paper_images, column, &ctx)
            };
            body_flow_bottoms.record(column.column_index, bottom);
            // 단 구분선은 수용한 줄·표·개체의 물리 끝까지만 그린다. 빈 글줄의 상자도 점유로 본다.
            if let (Some(band), Some(bottom)) = (&mut band, node.children.iter().map(render_subtree_bottom).reduce(f64::max)) {
                band.bottom = band.bottom.max(bottom);
            }
            body_node.children.push(node);
        }
        self.close_column_band(tree, body_node, band);
        body_flow_bottoms
    }

    /// 띠의 단을 다 그렸으면 그 사이에 구분선을 긋는다.
    fn close_column_band(&self, tree: &mut PageLayoutContext, body_node: &mut RenderNode, band: Option<ColumnBand<'_>>) {
        if let Some(band) = band.filter(|band| band.zone.column_areas.len() >= 2 && band.zone.separator_type > 0) {
            self.emit_zone_column_separators(tree, body_node, band.zone, band.top, band.bottom);
        }
    }
    /// [Task #866 v2 Stage 3] 단일 zone 의 단 구분선을 emit.
    /// zone_layout 기준 + y 범위 인자로 단 구분선을 그린다.
    fn emit_zone_column_separators(
        &self,
        tree: &mut PageLayoutContext,
        body_node: &mut RenderNode,
        zone_layout: &PageLayoutInfo,
        y_start: f64,
        y_end: f64,
    ) {
        for line in column_separators::separator_lines(zone_layout, y_start, y_end) {
            let bbox = line.ink_bbox();
            let node = RenderNode::new(tree.next_id(), RenderNodeType::Line(line), bbox);
            body_node.children.push(node);
        }
    }

    /// [Task #2120] 문단 테두리/배경 연속 그룹 병합 렌더링 (Task #321 v6) —
    /// 원본 무변경 통이동. stroke signature 병합 + 그룹 사각형/테두리 방출.
    #[allow(clippy::too_many_arguments)]
    fn render_para_border_groups(
        &self,
        tree: &mut PageLayoutContext,
        composed: &[ComposedParagraph],
        col_node: &mut RenderNode,
        styles: &ResolvedStyleSet,
        col_area: &LayoutRect,
        bin_data_content: &[BinDataContent],
        background_index: usize,
    ) {
        let mut ranges = self.para_border_ranges.borrow().clone();
        let final_node_ys: std::collections::HashMap<_, _> = col_node
            .children
            .iter()
            .map(|node| (node.id, node.bbox.y))
            .collect();
        // float anchor 이동 등 줄 방출 뒤의 최종 원점을 소비한다. 높이를 다시 추측하지
        // 않고, 같은 줄 전진에서 생산한 밴드를 그 줄/개체 노드와 함께 옮긴다.
        for range in &mut ranges {
            range.10.sort_by_key(|band| band.line_index);
            let old_top = range.10.iter().map(|band| band.top).reduce(f64::min);
            let old_bottom = range.10.iter().map(|band| band.bottom).reduce(f64::max);
            for band in &mut range.10 {
                if let Some((id, origin_y)) = band.anchor {
                    if let Some(final_y) = final_node_ys.get(&id) {
                        let delta = final_y - origin_y;
                        band.top += delta;
                        band.bottom += delta;
                    }
                }
            }
            if let (Some(old_top), Some(old_bottom)) = (old_top, old_bottom) {
                let new_top = range
                    .10
                    .iter()
                    .map(|band| band.top)
                    .reduce(f64::min)
                    .unwrap();
                let new_bottom = range
                    .10
                    .iter()
                    .map(|band| band.bottom)
                    .reduce(f64::max)
                    .unwrap();
                range.2 += new_top - old_top;
                range.4 += new_bottom - old_bottom;
            }
        }
        if !ranges.is_empty() {
            // 연속 ranges 를 시각적 stroke signature 로 병합 (Task #321 v6 근본 수정).
            // bf_id 가 달라도 동일한 stroke (line_type/width/color) 면 HWP/PDF 처럼 하나의
            // 사각형으로 보이도록 병합. invisible (any_w=false) 그룹은 별개로 유지.
            use crate::model::style::BorderLineType;
            type StrokeSig = Option<(BorderLineType, u8, u32)>;
            let stroke_sig = |bf_id: u16| -> StrokeSig {
                let idx = (bf_id as usize).saturating_sub(1);
                let bs = styles.border_styles.get(idx)?;
                let top = &bs.borders[2];
                let any_w = bs
                    .borders
                    .iter()
                    .any(|b| !matches!(b.line_type, BorderLineType::None));
                if any_w {
                    Some((top.line_type, top.width, top.color))
                } else {
                    None
                }
            };
            let connects = |pi: usize| {
                composed
                    .get(pi)
                    .and_then(|p| styles.para_styles.get(p.para_style_id as usize))
                    .is_some_and(|style| style.border_connect)
            };
            // 그룹 튜플: (bf_id, x, y_start, w, y_end, top_inset, bottom_inset,
            //              is_partial_start, is_partial_end, first_para_idx, last_para_idx)
            let mut groups: Vec<(
                u16,
                f64,
                f64,
                f64,
                f64,
                f64,
                f64,
                bool,
                bool,
                usize,
                usize,
                Vec<usize>,
            )> = Vec::new();
            for (
                range_index,
                &(
                    bf_id,
                    x,
                    y_start,
                    w,
                    y_end,
                    top_inset,
                    bottom_inset,
                    is_partial_start,
                    is_partial_end,
                    para_idx,
                    _,
                ),
            ) in ranges.iter().enumerate()
            {
                if let Some(last) = groups.last_mut() {
                    // bf_id 가 동일하면 기존 동작과 호환 (1차 병합).
                    // 다른 bf_id 지만 동일한 visible stroke 인 경우에만 시각 병합 (None ≠ None 으로 처리).
                    let last_sig = stroke_sig(last.0);
                    let cur_sig = stroke_sig(bf_id);
                    let same_visual = if last.0 == bf_id {
                        true
                    } else {
                        last_sig.is_some() && last_sig == cur_sig
                    };
                    // 연결(bit 28)은 양쪽 문단이 모두 연결을 허용할 때만 테두리를 잇는다.
                    // 채움만 있는 문단은 연결돼도 줄간격 틈을 칠하지 않고 맞닿은 범위만 잇는다.
                    let fill_only = last_sig.is_none() && cur_sig.is_none();
                    let joined = last.10 == para_idx
                        || (connects(last.10)
                            && connects(para_idx)
                            && (!fill_only || y_start - last.4 <= 0.5));
                    if same_visual && joined && (y_start - last.4) < 30.0 {
                        last.4 = y_end;
                        last.6 = bottom_inset;
                        // 그룹의 partial_end 는 마지막 range 의 값으로 갱신.
                        // partial_start 는 첫 range 값(last.7)을 유지.
                        last.8 = is_partial_end;
                        last.11.push(range_index);
                        last.10 = para_idx; // last_para_idx 갱신
                                            // Task #463: 첫 항목이 PartialParagraph (좁은 geometry, 예: pi=50
                                            // 우측 단 시작) 이고 후속 항목이 넓은 geometry 일 때, 박스가 좁게
                                            // 굳어 후속 paragraph 가 박스 밖으로 튀어나오는 것을 방지하기 위해
                                            // merge 그룹의 x/width 를 최대 범위로 확장한다.
                        let last_right = last.1 + last.3;
                        let cur_right = x + w;
                        let new_x = last.1.min(x);
                        let new_right = last_right.max(cur_right);
                        last.1 = new_x;
                        last.3 = new_right - new_x;
                        continue;
                    }
                }
                groups.push((
                    bf_id,
                    x,
                    y_start,
                    w,
                    y_end,
                    top_inset,
                    bottom_inset,
                    is_partial_start,
                    is_partial_end,
                    para_idx,
                    para_idx,
                    vec![range_index],
                ));
            }

            // Task #468: cross-column 박스 연속 검출.
            // sequential 인접 paragraph 가 같은 stroke_sig 면 박스가 다른 컬럼/페이지로 이어진 것.
            // [Task #471] bf_id 비교가 아닌 stroke_sig 비교 — 머지(Task #321 v6)가 visual
            // stroke 기준으로 동작하므로 그룹의 g.0 bf_id 는 첫 range 의 bf_id 만 보존됨.
            // 그룹의 visual sig 와 인접 paragraph 의 visual sig 비교가 정확.
            for g in groups.iter_mut() {
                let bf_id = g.0;
                if bf_id == 0 {
                    continue;
                }
                let first_pi = g.9;
                let last_pi = g.10;
                let group_sig = stroke_sig(bf_id);
                if group_sig.is_none() {
                    continue;
                }

                let para_bf = |pi: usize| -> u16 {
                    composed
                        .get(pi)
                        .and_then(|c| styles.para_styles.get(c.para_style_id as usize))
                        .map(|s| s.border_fill_id)
                        .unwrap_or(0)
                };

                if !g.7 && first_pi > 0 && connects(first_pi - 1) && connects(first_pi) {
                    let prev_sig = stroke_sig(para_bf(first_pi - 1));
                    if prev_sig.is_some() && prev_sig == group_sig {
                        g.7 = true;
                    }
                }

                // 머리말·꼬리말 문단은 `usize::MAX - i` 를 문단 번호로 쓰므로 넘침 없이 다음을 찾는다.
                if let Some(next_pi) = last_pi
                    .checked_add(1)
                    .filter(|&next| !g.8 && connects(last_pi) && connects(next))
                {
                    let next_sig = stroke_sig(para_bf(next_pi));
                    if next_sig.is_some() && next_sig == group_sig {
                        g.8 = true;
                    }
                }
            }

            // Task #445: paragraph border 가 col_area 바닥을 넘지 않도록 클램프.
            // vpos-reset 미지원으로 paragraph 가 col_bottom 너머에 layout 될 수 있는데,
            // border 까지 따라가면 페이지/꼬리말 영역까지 침범 (예: exam_kor p8 의 1671px).
            // 텍스트 자체의 overflow 처리는 별도 이슈.
            let col_top = col_area.y;
            let col_bot = col_area.y + col_area.height;
            for g in groups.iter_mut() {
                if g.2 < col_top {
                    g.2 = col_top;
                }
                if g.4 > col_bot {
                    g.4 = col_bot;
                }
            }
            groups.retain(|g| g.4 > g.2);

            let mut border_nodes = Vec::new();
            let mut background_nodes = Vec::new();
            for (
                bf_id,
                x,
                y_start,
                w,
                y_end,
                top_inset,
                bottom_inset,
                is_partial_start,
                is_partial_end,
                _,
                _,
                range_indices,
            ) in groups.into_iter()
            {
                let height = y_end - y_start;
                if height <= 0.0 {
                    continue;
                }
                let idx = (bf_id as usize).saturating_sub(1);
                let border_style = styles.border_styles.get(idx);
                let borders = border_style.map(|bs| bs.borders);
                let stroke_width = borders
                    .map(|borders| {
                        borders
                            .iter()
                            .filter(|border| para_border_is_visible(border))
                            .map(|border| {
                                super::layout::border_rendering::border_width_to_px(border.width)
                            })
                            .fold(0.0, f64::max)
                    })
                    .unwrap_or(0.0);
                // [#7888] 상자 위·아래 변은 묶음 범위에서 문단 모양의 테두리 위·아래 간격만큼만
                // 넓힌다. 종전의 최소 2px 여백(Task #321 v6 의 시각 여유 추정)은 한/글 PDF 에
                // 없다 — 온새미로 NOTE 쪽·exam_kor 4·20쪽·exam_eng 8쪽 아래 변이 2.0px 아래였다.
                let top_pad = top_inset;
                let bot_pad = bottom_inset;
                // Task #469: cross-column / cross-page 로 이어진 partial 박스의 후속 부분은
                // 이전/다음 컬럼에서 이미 inset 이 적용되었으므로 여기서 다시 col_top/col_bot
                // 너머로 박스를 확장하면 안 된다 (헤더선/꼬리말선과 충돌).
                // y_start/y_end 는 L1707 에서 col_top..col_bot 으로 이미 클램프됨.
                let effective_top_pad = if is_partial_start { 0.0 } else { top_pad };
                let effective_bot_pad = if is_partial_end { 0.0 } else { bot_pad };
                let rect_y = y_start - effective_top_pad;
                let rect_h = height + effective_top_pad + effective_bot_pad;
                // Wrap inner edge 처리: partial_start 면 top, partial_end 면 bottom 미렌더링.
                let skip_top = stroke_width > 0.0 && is_partial_start;
                let skip_bottom = stroke_width > 0.0 && is_partial_end;
                let can_use_rect_stroke = borders
                    .map(|borders| para_border_can_use_rect_stroke(&borders, skip_top, skip_bottom))
                    .unwrap_or(false);
                if can_use_rect_stroke {
                    // 기존 경로: 단일 Rectangle (fill + 4면 stroke)
                    let stroke_border = borders.expect("can_use_rect_stroke requires borders")[0];
                    let rect_id = tree.next_id();
                    let rect_node = RenderNode::new(
                        rect_id,
                        RenderNodeType::Rectangle(super::render_tree::RectangleNode::new(
                            0.0,
                            super::ShapeStyle {
                                stroke_color: Some(stroke_border.color),
                                stroke_width: super::layout::border_rendering::border_width_to_px(
                                    stroke_border.width,
                                ),
                                ..Default::default()
                            },
                            None,
                        )),
                        super::render_tree::BoundingBox::new(x, rect_y, w, rect_h),
                    );
                    border_nodes.push(rect_node);
                } else {
                    // 이어받는 외곽선은 필요한 면만 그린다. 채우기는 아래 문단별 paint가 소유한다.
                    let mut push_border_line =
                        |border: &BorderLine,
                         far_side: bool,
                         x1: f64,
                         y1: f64,
                         x2: f64,
                         y2: f64| {
                            if !super::layout::border_rendering::text_border_is_drawn(border) {
                                return;
                            }
                            let nodes =
                                super::layout::border_rendering::create_box_border_line_nodes(
                                    tree, border, far_side, x1, y1, x2, y2,
                                );
                            for node in nodes {
                                border_nodes.push(node);
                            }
                        };
                    let x_left = x;
                    let x_right = x + w;
                    let y_top = rect_y;
                    let y_bot = rect_y + rect_h;
                    if let Some(borders) = borders {
                        push_border_line(&borders[0], false, x_left, y_top, x_left, y_bot);
                        push_border_line(&borders[1], true, x_right, y_top, x_right, y_bot);
                        if !skip_top {
                            push_border_line(&borders[2], false, x_left, y_top, x_right, y_top);
                        }
                        if !skip_bottom {
                            push_border_line(&borders[3], true, x_left, y_bot, x_right, y_bot);
                        }
                    }
                }
                // 테두리 연결은 채우기 소유를 합치지 않는다. 같은 그라데이션도 각
                // 물리 줄에서 재시작하며, 다음 문단의 그림/없음은 원래 정의를 소비한다.
                // 줄 상자·이어받기 원점은 수집된 실제 범위를 그대로 사용한다.
                let range_count = range_indices.len();
                for (range_order, range_index) in range_indices.into_iter().enumerate() {
                    let range = &ranges[range_index];
                    let style = range
                        .0
                        .checked_sub(1)
                        .and_then(|index| styles.border_styles.get(usize::from(index)));
                    let fallback = [fill_background::ParagraphFillBand {
                        line_index: None,
                        anchor: None,
                        top: range.2,
                        bottom: range.4,
                    }];
                    let bands = if range.10.is_empty() {
                        &fallback[..]
                    } else {
                        &range.10[..]
                    };
                    for (index, band) in bands.iter().enumerate() {
                        let first_band = index == 0;
                        let last_band = index + 1 == bands.len();
                        let top = if range_order == 0 && first_band {
                            rect_y
                        } else {
                            band.top.max(col_top)
                        };
                        let bottom = band.bottom.min(range.4).min(col_bot)
                            + if range_order + 1 == range_count && last_band {
                                effective_bot_pad
                            } else {
                                0.0
                            };
                        if bottom <= top {
                            continue;
                        }
                        background_nodes.extend(Self::border_fill_background_nodes(
                            tree,
                            style,
                            BoundingBox::new(range.1, top, range.3, bottom - top),
                            bin_data_content,
                        ));
                    }
                }
            }
            background_nodes.extend(border_nodes);
            col_node
                .children
                .splice(background_index..background_index, background_nodes);
        }
    }

    /// 페이지·바탕쪽·단 프로브가 같은 물리 용지와 본문 좌표계를 소비한다.
    fn prime_page_layout_env(&self, layout: &PageLayoutInfo) {
        self.current_paper_width.set(layout.page_width);
        self.current_page_height.set(layout.page_height);
        let ba = &layout.body_area;
        self.current_body_area
            .set((ba.x, ba.y, ba.width, ba.height));
    }

    /// 단(column) 콘텐츠 레이아웃 전에 페이지 좌표계 상태를 채운다.
    /// build_single_column 과 [#4149] 셀 커서 fast path 프로브가 공유한다 —
    /// 프로브가 전량 빌드와 동일한 좌표계(용지 폭/본문 영역)에서 동작해야
    /// cell_units 메모 등 포인터-키 캐시가 동일 값으로 채워진다.
    pub(crate) fn prime_column_layout_env(&self, layout: &PageLayoutInfo) {
        self.prime_page_layout_env(layout);

        // 문단 테두리 범위 수집 초기화
        self.para_border_ranges.borrow_mut().clear();
        self.paragraph_spacing_consumed.borrow_mut().clear();
    }

    /// 노드와 모든 자손의 y 를 dy 만큼 이동한다.
    fn translate_subtree_y(node: &mut RenderNode, dy: f64) {
        node.bbox.y += dy;
        Self::translate_node_payload_y(node, dy);
        for child in node.children.iter_mut() {
            Self::translate_subtree_y(child, dy);
        }
    }

    /// [#6921] `bbox` 말고 **자기 좌표**를 들고 다니는 노드의 y 도 같이 옮긴다.
    ///
    /// 백엔드는 노드마다 다른 것을 읽는다. `Rectangle`·`Ellipse`·`Image`·글자는
    /// `node.bbox` 로 그리지만, `Line` 은 `x1/y1–x2/y2` 를, `Path` 는 `commands` 의
    /// 절대 좌표를 그대로 경로로 삼는다(`svg.rs` 의 `draw_line`·`draw_path_with_gradient`).
    /// bbox 만 옮기면 그 둘은 **옮기기 전 자리에 그려지고 bbox 만 따로 논다.**
    ///
    /// 148733091 12쪽: `vertAlign` 정렬이 꼬리말을 `dy = 23.88px` 내리는데 문단 테두리
    /// 이중선의 bbox 만 `1031.8` 로 가고 방출은 `1007.92` 에 남았다. 그 자리는 아직 본문
    /// 영역(바닥 `1009.2`) 안이라 선이 본문 마지막 글줄을 가로질렀다.
    /// 한/글 정본(engine 2020)은 같은 선을 `1028.2` 에 그린다.
    fn translate_node_payload_y(node: &mut RenderNode, dy: f64) {
        node.translate_paint_clip_y(dy);
        match &mut node.node_type {
            RenderNodeType::Line(line) => {
                line.y1 += dy;
                line.y2 += dy;
            }
            RenderNodeType::Path(path) => {
                for cmd in path.commands.iter_mut() {
                    match cmd {
                        PathCommand::MoveTo(_, y) | PathCommand::LineTo(_, y) => *y += dy,
                        PathCommand::CurveTo(_, y1, _, y2, _, y) => {
                            *y1 += dy;
                            *y2 += dy;
                            *y += dy;
                        }
                        PathCommand::ArcTo(_, _, _, _, _, _, y) => *y += dy,
                        PathCommand::ClosePath => {}
                    }
                }
            }
            _ => {}
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn layout_endnote_separator_item(
        &self,
        tree: &mut PageLayoutContext,
        col_node: &mut RenderNode,
        col_area: &LayoutRect,
        y_offset: f64,
        separator_length: i32,
        margin_above: i16,
        margin_below: i16,
        line_type: u8,
        line_width_raw: u8,
        color: crate::model::ColorRef,
    ) -> f64 {
        let geometry = super::note_separator::NoteSeparatorGeometry::new(
            margin_above as i32,
            margin_below as i32,
            line_type != 0 && line_width_raw != 0,
            line_width_raw,
            self.dpi,
        );
        let center_y = y_offset + geometry.center_offset;
        if geometry.width > 0.0 && super::note_separator::has_ink(color) {
            let sep_length = note_separator_length_px(separator_length, col_area.width, self.dpi);
            let border = crate::model::style::BorderLine {
                line_type: border_rendering::border_line_type_from_code(line_type),
                width: line_width_raw,
                color,
            };
            col_node
                .children
                .extend(border_rendering::create_border_line_nodes(
                    tree,
                    &border,
                    col_area.x,
                    center_y,
                    col_area.x + sep_length,
                    center_y,
                ));
        }
        y_offset + geometry.advance
    }

    fn fixed_cell_tac_object_for_item(
        &self,
        item: &PageItem,
        paragraphs: &[Paragraph],
        column: &super::pagination::ColumnContent,
        area: &LayoutRect,
    ) -> Option<(FixedCellBodyPlacement, f64)> {
        let (para_index, control_index) = match *item {
            PageItem::Table { para_index, control_index } => (para_index, control_index),
            // [hwpx-cowork] 2026-12-27 줄 고리가 문단째 놓은 표 하나뿐인 문단.
            PageItem::FullParagraph { para_index } if paragraphs.get(para_index).is_some_and(|para| para.controls.len() == 1) => (para_index, 0),
            _ => return None,
        };
        let control = paragraphs.get(para_index)?.controls.get(control_index)?;
        let Control::Table(table) = control else { return None; };
        let (cell, cell_para, child, common) = super::float_placement::fixed_cell_tac_object(table)?;
        let nested = super::float_placement::nested_escaped_page_objects(control).len() + 1;
        if !column.nested_page_owners.contains(&(para_index, control_index, nested, true)) {
            return None;
        }
        let start = *column.page_band_flow_starts.get(&para_index)?;
        let band = super::float_placement::fixed_cell_body_band(common, area, 0.0, self.dpi)?;
        Some((FixedCellBodyPlacement {
            parent_para: para_index,
            outer_control: control_index,
            cell,
            cell_para,
            control: child,
            x: band.x,
            y: area.y + start - band.height,
        }, start))
    }

    fn fixed_cell_body_origin(&self, context: Option<&CellContext>, control: usize) -> Option<(f64, f64)> {
        let placement = self.fixed_cell_body_placement.get()?;
        let context = context?;
        let [cell] = context.path.as_slice() else { return None; };
        (context.parent_para_index == placement.parent_para
            && cell.control_index == placement.outer_control
            && cell.cell_index == placement.cell
            && cell.cell_para_index == placement.cell_para
            && control == placement.control)
            .then_some((placement.x, placement.y))
    }

    /// [hwpx-cowork] 2026-12-23 지금 단에 실린 새 길 표 조각. 없으면 옛 길로 놓인 표다.
    fn placed_piece(&self, key: (usize, usize)) -> Option<std::sync::Arc<PlacedPiece>> {
        self.placement_records.borrow().get(&key).and_then(|record| record.piece.clone())
    }

}

/// TAC 표 앞의 선행 텍스트(주로 공백) 폭을 계산한다.
///
/// `composed.lines[0]` 의 runs 중 target TAC 이전 문자 범위의 폭을 합산.
/// TAC 문단에 `PageItem::FullParagraph` 가 발행되지 않아 `paragraph_layout`
/// 가 호출되지 않는 경우(선행 공백만 있는 TAC 표 등)에 `layout_table_item`
/// 에서 표 inline x 좌표를 복원하기 위해 사용한다.
/// Task #463: 인라인 wrap=Square floating 표의 우측 끝 x 좌표 계산.
/// `table_layout::compute_table_x_position` 의 depth=0 + Column-relative
/// 경로와 동일한 공식을 사용하여, paragraph border box 가 표를 둘러쌀 수
/// 있도록 한다. 인용 따옴표 ｢｣ 처럼 col_area 우측을 horizontal_offset 만큼
/// 넘는 표를 정확히 처리한다.
fn compute_square_wrap_tbl_x_right(
    t: &crate::model::table::Table,
    col_area: &LayoutRect,
    dpi: f64,
) -> f64 {
    use crate::model::shape::HorzAlign;
    let tbl_w = crate::renderer::hwpunit_to_px(t.common.width as i32, dpi);
    let h_offset = crate::renderer::hwpunit_to_px(t.common.horizontal_offset as i32, dpi);
    let tbl_x = match crate::renderer::float_placement::effective_horz_align(t.common.horz_align) {
        // table_layout.rs:966 와 동일: ref_x + (ref_w - table_width) - h_offset.
        // 이후 inline_x_override 경로(line 924-925)에서 +h_offset 가산되어
        // 최종 x = ref_x + (ref_w - table_width). h_offset 효과는 상쇄됨.
        // 그러나 실제 렌더된 좌표(empirical: 526.93) 는 ref_x+(ref_w-tw)+h_offset 임.
        // 여기서는 tbl_inline_x(line 2218)와 일관되게 단순 우측정렬 후
        // h_offset 가산식을 사용한다.
        HorzAlign::Right | HorzAlign::Outside => col_area.x + col_area.width - tbl_w + h_offset,
        HorzAlign::Center => col_area.x + (col_area.width - tbl_w) / 2.0 + h_offset,
        _ => col_area.x + h_offset,
    };
    tbl_x + tbl_w
}

/// [hwpx-cowork] 쪽 번호·총 쪽수 자동 번호의 글자 — 컨트롤 번호 모양 + 앞뒤 장식.
fn format_auto_number_text(an: &crate::model::control::AutoNumber, value: u32) -> String {
    let mut out = String::new();
    if an.prefix_char != '\0' {
        out.push(an.prefix_char);
    }
    out.push_str(&crate::renderer::format_number(
        value.min(u16::MAX as u32) as u16,
        crate::renderer::NumberFormat::from_hwp_format(an.format),
    ));
    if an.suffix_char != '\0' {
        out.push(an.suffix_char);
    }
    out
}

/// 한 쪽에서 단 정의가 같은 띠 하나. `bottom` = 그린 것의 아래끝.
struct ColumnBand<'a> {
    origin: f64,
    zone: &'a PageLayoutInfo,
    top: f64,
    bottom: f64,
}

/// [#6574] 노드와 그 하위 노드가 차지한 범위 하단의 최댓값. 뒤 문단을 앞으로 당길 때
/// 앞 항목이 그린 글줄·수식·개체와 겹치지 않게 하는 하한으로 쓴다.
fn render_subtree_bottom(node: &RenderNode) -> f64 {
    node.children
        .iter()
        .map(render_subtree_bottom)
        .fold(node.bbox.y + node.bbox.height, f64::max)
}

