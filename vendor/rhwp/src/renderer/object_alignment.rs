//! 부동 개체의 기준 영역과 실제 가로 원점을 연결한다.
//!
//! [hwpx-cowork] 2026-11-26 R5A: 개체 하나 놓기의 세 규칙(차지 상자·세로 오프셋·정렬)을 엔진의 **한 곳**으로 모은다.
//! - occupied_box 차지 상자 = 개체 자신(sz) + 바깥 여백 4변(음수 → 0,) + 도형 평행 그림자(· — 그리기 도형만)
//!   + 캡션(옆 = 캡션 폭 + 간격 — 폭에만, 위·아래 = 캡션 높이 + 간격).
//!
//!   그리기(잉크 원점)가 같은 상자를 쓴다 — 예전에는 그림자 몫이 길마다 달랐다).
//! - vertical_offset 세로 오프셋: 글자처럼 아님 · 세로 기준 문단 · 본문 제한(flowWithText) · 음수 · 호환 `extendVertLimitToPageMargins`
//!   꺼짐이면 0, 그 밖은 저장값 그대로(배치 방식과 무관, 실측
//!   import-voff-neg-para-free: 본문 제한 끔 −3000 은 그대로).
//! - 개체 정렬 정렬: 기준 영역 안에서 **차지 상자**를 정렬해 상자 원점을 낸다(왼/위 = 시작 + 오프셋, 가운데 = 시작 + (길이 − 상자)/2
//!   + 오프셋, 오른/아래 = 시작 + 길이 − 상자 − 오프셋). 잉크는 상자 원점에서 안쪽 몫(바깥 여백 + 캡션 + 그림자)만큼 들어간다.

use crate::model::shape::{Caption, CaptionDirection, CommonObjAttr, HorzAlign, VertAlign, VertRelTo};
use crate::renderer::hwpunit_to_px;

// [hwpx-cowork] 2026-11-28 구조 정리 K12a( — 주인 개체): 도형·그림 그리기 틀(합성 C = T×R×S·배율 K) 생산자.
#[path = "object_geometry/draw_frame.rs"]
pub(crate) mod draw_frame;

/// [hwpx-cowork] 2026-11-28 구조 정리 K5i( — occupied_box 차지 상자): 블록 표 빈 앵커 호스트
/// (`typeset/table/block/computed_host_frame.rs` `resolve_with`)가 쓰는 표 상자(px, 단 상대). 옮기기 전 그 몸통의 식·더하는 차례
/// 그대로(결과 그대로) — 2단계에서 `para_object_box_hu` 기록 `ObjectBox`)을 읽게 바꾼다.
#[derive(Debug, Clone, Copy)]
pub(crate) struct ComputedHostTableBox {
    /// 표 위끝 = 원점 + 표 앞 간격 + 세로 오프셋(부호 있음).
    pub(crate) table_top: f64,
    /// 흐름 끝 = 위끝 + 측정 높이 + 표 뒤 간격.
    pub(crate) table_end: f64,
    /// 바깥 상자 위끝 = 위끝 − 바깥 위 여백.
    pub(crate) outer_box_top: f64,
    /// 바깥 상자 아래끝 = 위끝 + 측정 높이 + 바깥 아래 여백.
    pub(crate) outer_box_bottom: f64,
}

pub(crate) fn computed_host_table_box(
    table: &crate::model::table::Table,
    origin: f64,
    spacing_before: f64,
    effective_height: f64,
    spacing_after: f64,
    dpi: f64,
) -> ComputedHostTableBox {
    let table_top = origin
        + spacing_before
        + hwpunit_to_px(crate::renderer::float_placement::signed_hwpunit(table.common.vertical_offset), dpi);
    let table_end = table_top + effective_height + spacing_after;
    let outer_box_top = table_top - hwpunit_to_px(i32::from(table.outer_margin_top), dpi);
    let outer_box_bottom = table_top + effective_height + hwpunit_to_px(i32::from(table.outer_margin_bottom), dpi);
    ComputedHostTableBox { table_top, table_end, outer_box_top, outer_box_bottom }
}

/// 상자 둘레 네 변(px).
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub(crate) struct Sides {
    pub left: f64,
    pub right: f64,
    pub top: f64,
    pub bottom: f64,
}

impl Sides {
    fn from_hu(left: i32, right: i32, top: i32, bottom: i32, dpi: f64) -> Self {
        Self {
            left: hwpunit_to_px(left, dpi),
            right: hwpunit_to_px(right, dpi),
            top: hwpunit_to_px(top, dpi),
            bottom: hwpunit_to_px(bottom, dpi),
        }
    }
}

/// occupied_box 차지 상자(px). 개체 자신의 크기(`width`·`height` — 그림은 표시 틀, 도형은 sz, 표는 조판한 크기)와
/// 그 둘레의 바깥 여백·그림자·캡션 몫.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub(crate) struct OccupiedBox {
    pub width: f64,
    pub height: f64,
    pub margin: Sides,
    pub shadow: Sides,
    pub caption: Sides,
}

impl OccupiedBox {
    /// 차지 폭 = 왼 몫 + 개체 + 오른 몫.
    pub(crate) fn outer_width(&self) -> f64 {
        self.inner_left() + self.width + self.margin.right + self.caption.right + self.shadow.right
    }

    /// 차지 높이 = 위 몫 + 개체 + 아래 몫.
    pub(crate) fn outer_height(&self) -> f64 {
        self.inner_top() + self.height + self.margin.bottom + self.caption.bottom + self.shadow.bottom
    }

    /// 상자 원점에서 개체(잉크) 왼끝까지 — 바깥 여백 + 왼 캡션 + 왼 그림자.
    pub(crate) fn inner_left(&self) -> f64 {
        self.margin.left + self.caption.left + self.shadow.left
    }

    /// 상자 원점에서 개체(잉크) 위끝까지 — 바깥 여백 + 위 캡션 + 위 그림자.
    pub(crate) fn inner_top(&self) -> f64 {
        self.margin.top + self.caption.top + self.shadow.top
    }

    /// 바깥 여백을 뺀 상자(글자처럼 개체 — 줄이 여백을 따로 셈).
    pub(crate) fn without_margin(mut self) -> Self {
        self.margin = Sides::default();
        self
    }

    /// [hwpx-cowork] 2026-11-30 구조 정리 K11b: 몸 크기(px — 부른 쪽이 확정한 그리기 크기)에 차지 상자 기록의
    /// 둘레 몫(바깥 여백·캡션·그림자 — [`ObjectBox`] 규칙 하나, HU)을 그대로 붙인 px 상자. 종전 생성자 셋(그림·도형·표)이 둘레 몫을
    /// 각자 셌다(그림은 그림자 없음·표는 표 바깥 여백·도형은 그림자 — 규칙은 같으나 자리가 셋).
    pub(crate) fn with_body(sides: &ObjectBox, width: f64, height: f64, dpi: f64) -> Self {
        Self { width, height, ..sides.occupied_px(dpi) }
    }

    /// 그림: 표시 틀 크기(px) + 차지 상자 기록의 둘레 몫(바깥 여백 + 캡션 — 그림의 평행 그림자 몫은 엔진에 아직 없음,).
    /// 캡션 높이는 부른 쪽이 잰 값(px — 글자 모양 문맥).
    pub(crate) fn picture(
        picture: &crate::model::image::Picture,
        width: f64,
        height: f64,
        caption_height: f64,
        dpi: f64,
    ) -> Self {
        let caption_hu = crate::renderer::px_to_hwpunit(caption_height, dpi);
        let b = box_from_parts(
            &picture.common,
            shape_margins(&picture.common),
            (0, 0),
            picture.caption.as_ref(),
            Some(caption_hu),
            (0, 0, 0, 0),
            false,
        );
        Self::with_body(&b, width, height, dpi)
    }

    /// 도형: 크기(px — sz, 그리기는 상대 크기·글상자 늘림을 푼 값) + 차지 상자 기록의 둘레 몫(바깥 여백 + 평행 그림자 + 캡션).
    pub(crate) fn shape(
        shape: &crate::model::shape::ShapeObject,
        width: f64,
        height: f64,
        caption: Option<&Caption>,
        caption_height: f64,
        dpi: f64,
    ) -> Self {
        let caption_hu = crate::renderer::px_to_hwpunit(caption_height, dpi);
        let b = box_from_parts(
            shape.common(),
            shape_margins(shape.common()),
            (0, 0),
            caption,
            Some(caption_hu),
            shape.shadow_extent_hu(),
            false,
        );
        Self::with_body(&b, width, height, dpi)
    }

    /// 표: 조판한 크기(px) + 차지 상자 기록의 둘레 몫(표 바깥 여백 + 캡션). 표에는 그림 추가 몫이 없다.
    pub(crate) fn table(
        table: &crate::model::table::Table,
        width: f64,
        height: f64,
        caption_height: f64,
        dpi: f64,
    ) -> Self {
        let caption_hu = crate::renderer::px_to_hwpunit(caption_height, dpi);
        let b = box_from_parts(
            &table.common,
            table_margins(table),
            (0, 0),
            table.caption.as_ref(),
            Some(caption_hu),
            (0, 0, 0, 0),
            false,
        );
        Self::with_body(&b, width, height, dpi)
    }
}

/// vertical_offset: 조판이 쓰는 세로 오프셋(HU). 글자처럼 아님 · 문단 기준 · 본문 제한 · 음수 · 호환 `extendVertLimitToPageMargins`
/// 꺼짐이면 0, 그 밖은 저장값 그대로. 배치 방식(자리차지·어울림·글 뒤·글 앞)은 보지 않는다.
pub(crate) fn vertical_offset_hu(common: &CommonObjAttr, extend_vert_limit: bool) -> i32 {
    let offset = crate::renderer::float_placement::signed_hwpunit(common.vertical_offset);
    if offset < 0
        && !common.treat_as_char
        && common.vert_rel_to == VertRelTo::Para
        && common.flow_with_text
        && !extend_vert_limit
    {
        0
    } else {
        offset
    }
}

/// [hwpx-cowork] 2026-11-27 개체 조각 3 — 세로 자리(vertical_offset)·차지 높이(occupied_box)
/// — 문단 기준 떠 있는 개체의 차지 상자 — 세로만, HU 정수, 문단 위(글 상단) 기준.
/// - `top` = 세로 오프셋(vertical_offset — 글자처럼 아님·문단 기준·본문 제한·음수·`extendVertLimitToPageMargins` 꺼짐이면 0, 그 밖 저장값).
/// - `height` = 위 바깥 여백 + 개체(그림 표시 틀·도형 sz·표 조판 높이) + 아래 바깥 여백 + 위/아래 캡션(간격 + 캡션 줄) + 도형 평행 그림자
///   위·아래(그림·표에는 그림자 몫 없음). 바깥 여백 음수는 0. 옆 캡션은 폭에만 들어 높이에 없다.
/// 겹침 피하기로 내린 몫은 들지 않는다 — 그것은 배치 기록(`page_placement_list`)의 y 다. 쪽·단·종이 기준 개체는 문단 위 기준
/// 상자가 아니라 `None`. 표의 조판 높이는 부른 쪽이 넘긴다(표 조각/칸 값 — 없으면 선언 높이). 줄 슬롯(다음 줄 = 상자
/// 아래끝)과 빈 앵커 판정은 줄 조각(`line_pieces`)이 이 상자를 읽는다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct ParaObjectBox {
    pub top: i32,
    pub height: i32,
}

impl ParaObjectBox {
    pub(crate) fn bottom(&self) -> i32 {
        self.top.saturating_add(self.height)
    }
}

/// [hwpx-cowork] 2026-11-28 구조 정리 K11a: 개체 차지 상자 기록(occupied_box — 크기·바깥 여백·캡션·그림자,
/// 세로 오프셋 vertical_offset). 생산자는 [`object_box_hu`] 하나 — 쪽 배치 목록 기록(`page_placement_list::PlacedObject.object_box`)에 쓴다.
/// 2단계 ⓟ: 아직 아무도 읽지 않는다(소비 자리 바꾸기는 K11b). 자리(겹침 피하기 뒤 위끝·가로)는 같은 기록의 `horizontal`·`vertical` 이다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub(crate) struct ObjectBox {
    /// 세로 오프셋(vertical_offset — [`vertical_offset_hu`]), 기준 영역 위 기준. 겹침 피하기 전.
    pub(crate) top: i32,
    /// 흐름용 차지 높이 = 위 바깥 여백 + 몸 + 아래 바깥 여백 + 위/아래 캡션(간격 + 줄) + 도형 평행 그림자 위·아래.
    pub(crate) height: i32,
    /// 차지 폭 = 왼 바깥 여백 + 몸 폭 + 오른 바깥 여백 + 옆 캡션(폭 + 간격) + 도형 평행 그림자 왼·오른.
    pub(crate) width: i32,
    /// 바깥 여백 네 칸(음수 → 0, —. `height`·`width` 에 이미 들어 있다(소비자는 칸을 읽고 다시 더하지 않는다).
    pub(crate) margin_top: i32,
    pub(crate) margin_bottom: i32,
    pub(crate) margin_left: i32,
    pub(crate) margin_right: i32,
    /// 세로 기준이 문단인가(`top` 이 문단 위 기준인가).
    pub(crate) para_relative: bool,
    /// [hwpx-cowork] 2026-11-30 K11b: 몸 크기(그림 표시 틀·도형 sz·표 흐름 폭 × 조판 높이)와 둘레 몫 칸 — `height`·`width` 에 이미
    /// 들어 있다. 소비자는 px 로 바꿀 때 칸마다 바꾼다([`ObjectBox::occupied_px`]).
    pub(crate) body_width: i32,
    pub(crate) body_height: i32,
    /// 캡션 몫(간격 포함) — 옆 캡션은 왼·오른에(캡션 폭 + 간격), 위·아래 캡션은 위·아래에(캡션 높이 + 간격). 문단 없는 캡션은 0.
    pub(crate) caption_top: i32,
    pub(crate) caption_bottom: i32,
    pub(crate) caption_left: i32,
    pub(crate) caption_right: i32,
    /// 도형 평행 그림자 몫(`ShapeObject::shadow_extent_hu` — 그림·표는 0,).
    pub(crate) shadow_top: i32,
    pub(crate) shadow_bottom: i32,
    pub(crate) shadow_left: i32,
    pub(crate) shadow_right: i32,
}
crate::storage::clone_copy!(ObjectBox);

impl ObjectBox {
    /// [hwpx-cowork] 2026-11-30 K11b: 이 기록의 px 상자(그리기·배제가 쓰는 꼴). 칸마다 HU → px.
    pub(crate) fn occupied_px(&self, dpi: f64) -> OccupiedBox {
        OccupiedBox {
            width: hwpunit_to_px(self.body_width, dpi),
            height: hwpunit_to_px(self.body_height, dpi),
            margin: Sides::from_hu(self.margin_left, self.margin_right, self.margin_top, self.margin_bottom, dpi),
            shadow: Sides::from_hu(self.shadow_left, self.shadow_right, self.shadow_top, self.shadow_bottom, dpi),
            caption: Sides::from_hu(self.caption_left, self.caption_right, self.caption_top, self.caption_bottom, dpi),
        }
    }

    /// 몸 위끝까지의 몫(바깥 여백 + 위 캡션 + 위 그림자, HU).
    pub(crate) fn inner_top(&self) -> i32 {
        self.margin_top.saturating_add(self.caption_top).saturating_add(self.shadow_top)
    }
}

/// [hwpx-cowork] 2026-11-30 K11b: 캡션의 차지 높이(HU — 간격 뺀 캡션 줄 높이). 규칙은 그리기·측정이 함께 쓰는 `caption_height_px`
/// (#4320 — 저장 줄 높이와 다시 지은 줄 높이 중 큰 값, 저장 줄 없는 빈 문단은 기본 400)를 HU 로 잰 것 하나. 종전 차지 상자 기록은
/// 저장 줄 합(`tac_caption_extra_height_hu`)을 따로 써서 저장 줄 없는 캡션을 0 으로 셌다.
pub(crate) fn caption_box_height_hu(caption: Option<&Caption>) -> i32 {
    let caption = caption.filter(|c| !c.paragraphs.is_empty()).cloned();
    crate::renderer::composer::caption_height_px(&caption, crate::renderer::HWPUNIT_PER_INCH).round() as i32
}

fn shape_margins(common: &CommonObjAttr) -> (i32, i32, i32, i32) {
    (
        i32::from(common.margin.top).max(0),
        i32::from(common.margin.bottom).max(0),
        i32::from(common.margin.left).max(0),
        i32::from(common.margin.right).max(0),
    )
}

fn table_margins(table: &crate::model::table::Table) -> (i32, i32, i32, i32) {
    (
        i32::from(table.outer_margin_top).max(0),
        i32::from(table.outer_margin_bottom).max(0),
        i32::from(table.outer_margin_left).max(0),
        i32::from(table.outer_margin_right).max(0),
    )
}

/// [hwpx-cowork] 2026-11-30 K11b: 차지 상자 규칙 하나(occupied_box) — 몸 + 바깥 여백(음수 → 0,) + 캡션(옆 = 폭 + 간격, 위·아래 = 높이
/// + 간격, 문단 없는 캡션 0) + 평행 그림자. 캡션 높이를 부른 쪽이 재어 넘기면(글자 모양 문맥) 그 값, 아니면 [`caption_box_height_hu`].
fn box_from_parts(
    common: &CommonObjAttr,
    margins: (i32, i32, i32, i32),
    body: (i32, i32),
    caption: Option<&Caption>,
    caption_height_hu: Option<i32>,
    shadow: (i32, i32, i32, i32),
    extend_vert_limit: bool,
) -> ObjectBox {
    let (margin_top, margin_bottom, margin_left, margin_right) = margins;
    let (shadow_left, shadow_right, shadow_top, shadow_bottom) = shadow;
    let (body_w, body_h) = (body.0.max(0), body.1.max(0));
    let (mut caption_top, mut caption_bottom, mut caption_left, mut caption_right) = (0, 0, 0, 0);
    if let Some(cap) = caption.filter(|c| !c.paragraphs.is_empty()) {
        let spacing = i32::from(cap.spacing);
        match cap.direction {
            CaptionDirection::Top | CaptionDirection::Bottom => {
                let h = caption_height_hu
                    .unwrap_or_else(|| caption_box_height_hu(Some(cap)))
                    .saturating_add(spacing);
                if cap.direction == CaptionDirection::Top {
                    caption_top = h;
                } else {
                    caption_bottom = h;
                }
            }
            CaptionDirection::Left => caption_left = (cap.width as i32).saturating_add(spacing),
            CaptionDirection::Right => caption_right = (cap.width as i32).saturating_add(spacing),
        }
    }
    let height = margin_top
        .saturating_add(caption_top)
        .saturating_add(shadow_top)
        .saturating_add(body_h)
        .saturating_add(margin_bottom)
        .saturating_add(caption_bottom)
        .saturating_add(shadow_bottom);
    let width = margin_left
        .saturating_add(caption_left)
        .saturating_add(shadow_left)
        .saturating_add(body_w)
        .saturating_add(margin_right)
        .saturating_add(caption_right)
        .saturating_add(shadow_right);
    ObjectBox {
        top: vertical_offset_hu(common, extend_vert_limit),
        height,
        width,
        margin_top,
        margin_bottom,
        margin_left,
        margin_right,
        para_relative: common.vert_rel_to == VertRelTo::Para,
        body_width: body_w,
        body_height: body_h,
        caption_top,
        caption_bottom,
        caption_left,
        caption_right,
        shadow_top,
        shadow_bottom,
        shadow_left,
        shadow_right,
    }
}

/// [`ObjectBox`] 의 생산자(occupied_box · vertical_offset). 글자처럼 개체는 `None`(줄 안 상자 — 글자처럼 개체 상자 미리 재기 길). 표의 몸 높이는 부른 쪽이 넘긴다
/// (표 조각/칸 조판 높이 — 없으면 선언 높이). 몸 크기: 그림 = 표시 틀(`picture_flow_frame_size_hu`), 도형 = `sz`, 표 = 칸 격자 폭 ·
/// 넘긴 높이.
pub(crate) fn object_box_hu(
    control: &crate::model::control::Control,
    table_height_hu: Option<i32>,
    extend_vert_limit: bool,
) -> Option<ObjectBox> {
    let common = crate::renderer::page_placement_list::control_common(control)?;
    if common.treat_as_char {
        return None;
    }
    object_box_any_hu(control, table_height_hu, None, extend_vert_limit)
}

/// [hwpx-cowork] 2026-12-02 개체의 차지 높이(px) — 차지 상자 기록(occupied_box: 바깥 여백 + 위/아래 캡션(간격 + 줄) + 몸 + 그림자)의
/// 바깥 높이. 칸·글상자 흐름의 측정(`HeightMeasurer::non_inline_control_flow_height`)과 그리기 띠
/// (`LayoutEngine::non_inline_control_flow_height_of` · 글상자 `hc_object_band` · 저장 앵커 `stored_head_float_pushdown_hu`)가 이 값
/// 하나를 읽는다 — 종전에는 측정만 캡션을 세어(K11b) 행은 캡션만큼 컸는데 그리기는 글을 캡션 위에 놓았다(한/글 2022 재저장 실측
/// `artifacts/codes-audit-20261202/5-anchor-caption.md` M2·M3·M6·M7). 기록 생산자가 받지 않는 개체(수식)는 sz + 바깥 여백.
pub(crate) fn object_flow_box_height_px(
    control: &crate::model::control::Control,
    common: &CommonObjAttr,
    dpi: f64,
) -> f64 {
    match object_box_any_hu(control, None, None, false) {
        Some(record) => record.occupied_px(dpi).outer_height(),
        None => {
            hwpunit_to_px(common.height as i32, dpi)
                + hwpunit_to_px(common.margin.top as i32, dpi)
                + hwpunit_to_px(common.margin.bottom as i32, dpi)
        }
    }
}

/// [hwpx-cowork] 2026-11-30 K11b: [`object_box_hu`] 의 몸 — 글자처럼 개체도 받는다(그림 바깥 상자 `picture_outer_box` 가 여백을 빼고
/// 쓴다). `caption_height_hu` 는 부른 쪽이 잰 캡션 높이(없으면 [`caption_box_height_hu`]).
pub(crate) fn object_box_any_hu(
    control: &crate::model::control::Control,
    table_height_hu: Option<i32>,
    caption_height_hu: Option<i32>,
    extend_vert_limit: bool,
) -> Option<ObjectBox> {
    use crate::model::control::Control;
    Some(match control {
        Control::Picture(picture) => picture_box_hu(picture, caption_height_hu, extend_vert_limit),
        Control::Shape(shape) => shape_box_hu(shape, caption_height_hu, extend_vert_limit),
        Control::Table(table) => table_box_hu(table, table_height_hu, caption_height_hu, extend_vert_limit),
        Control::Equation(equation) => equation_box_hu(equation, extend_vert_limit),
        _ => return None,
    })
}

/// [hwpx-cowork] 2026-11-30 K11b: 그림의 차지 상자 기록 — 몸 = 표시 틀(`picture_flow_frame_size_hu`), 그림자 몫 없음.
pub(crate) fn picture_box_hu(
    picture: &crate::model::image::Picture,
    caption_height_hu: Option<i32>,
    extend_vert_limit: bool,
) -> ObjectBox {
    box_from_parts(
        &picture.common,
        shape_margins(&picture.common),
        crate::renderer::layout::picture_flow_frame_size_hu(picture),
        picture.caption.as_ref(),
        caption_height_hu,
        (0, 0, 0, 0),
        extend_vert_limit,
    )
}

/// [hwpx-cowork] 2026-11-30 K11b: 도형의 차지 상자 기록 — 몸 = sz, 평행 그림자·`shape_caption_for_layout` 캡션.
pub(crate) fn shape_box_hu(
    shape: &crate::model::shape::ShapeObject,
    caption_height_hu: Option<i32>,
    extend_vert_limit: bool,
) -> ObjectBox {
    use crate::renderer::float_placement::signed_hwpunit;
    box_from_parts(
        shape.common(),
        shape_margins(shape.common()),
        (signed_hwpunit(shape.common().width), signed_hwpunit(shape.common().height)),
        crate::renderer::composer::shape_caption_for_layout(shape).as_ref(),
        caption_height_hu,
        shape.shadow_extent_hu(),
        extend_vert_limit,
    )
}

/// [hwpx-cowork] 2026-12-22 수식의 차지 상자 기록 — 몸 = sz, 바깥 여백(캡션·그림자 없음). 한/글은 떠 있는 수식도 그림·도형과 같은 개체로
/// 놓는다(한/글 2022 실측 regression-20261103 A 묶음 equation 본문·다단 104사례: 앵커 줄·뒤 문단이 같은 속성의 그림·도형과 같은 값).
pub(crate) fn equation_box_hu(equation: &crate::model::control::Equation, extend_vert_limit: bool) -> ObjectBox {
    use crate::renderer::float_placement::signed_hwpunit;
    box_from_parts(
        &equation.common,
        shape_margins(&equation.common),
        (signed_hwpunit(equation.common.width), signed_hwpunit(equation.common.height)),
        None,
        None,
        (0, 0, 0, 0),
        extend_vert_limit,
    )
}

/// [hwpx-cowork] 2026-11-30 K11b: 표의 차지 상자 기록 — 몸 = 흐름 폭 × 넘긴 조판 높이(없으면 선언 높이), 표 바깥 여백.
pub(crate) fn table_box_hu(
    table: &crate::model::table::Table,
    table_height_hu: Option<i32>,
    caption_height_hu: Option<i32>,
    extend_vert_limit: bool,
) -> ObjectBox {
    use crate::renderer::float_placement::signed_hwpunit;
    box_from_parts(
        &table.common,
        table_margins(table),
        (
            table.flow_width_hu() as i32,
            table_height_hu.unwrap_or_else(|| signed_hwpunit(table.seat_height())),
        ),
        table.caption.as_ref(),
        caption_height_hu,
        (0, 0, 0, 0),
        extend_vert_limit,
    )
}

#[allow(dead_code)] // 줄 조각 2-b 의 여섯 자리가 이 함수로 바뀌면 지운다.
/// [hwpx-cowork] 2026-11-28 K11a: 문단 기준 개체의 세로 몫만 — [`object_box_hu`] 의 투영(같은 식).
pub(crate) fn para_object_box_hu(
    control: &crate::model::control::Control,
    table_height_hu: Option<i32>,
    extend_vert_limit: bool,
) -> Option<ParaObjectBox> {
    object_box_hu(control, table_height_hu, extend_vert_limit)
        .filter(|b| b.para_relative)
        .map(|b| ParaObjectBox { top: b.top, height: b.height })
}

/// 정렬 한 축의 자리(개체 정렬의 갈래 — 쪽 번호로 푼 안쪽·바깥쪽 포함).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Edge {
    Start,
    Center,
    End,
}

impl Edge {
    /// 가로 정렬(안쪽·바깥쪽은 부른 쪽이 쪽 번호로 이미 풀어 넘긴다 — `effective_horz_align`).
    pub(crate) fn horizontal(align: HorzAlign) -> Self {
        match align {
            HorzAlign::Left | HorzAlign::Inside => Self::Start,
            HorzAlign::Center => Self::Center,
            HorzAlign::Right | HorzAlign::Outside => Self::End,
        }
    }

    /// 세로 정렬(문단 기준은 늘 위 — `effective_vert_align`).
    pub(crate) fn vertical(align: VertAlign) -> Self {
        match align {
            VertAlign::Top | VertAlign::Inside => Self::Start,
            VertAlign::Center => Self::Center,
            VertAlign::Bottom | VertAlign::Outside => Self::End,
        }
    }
}

/// 개체 정렬: 기준 영역 `[start, start + length]` 안에서 길이 `box_length` 의 차지 상자를 정렬한 상자 원점.
/// 상자가 기준 영역보다 커도 가운데·끝 정렬과 오프셋을 그대로 쓴다(여유 공간은 부호 있는 값 — 상자를 줄이지 않는다).
pub(crate) fn aligned_origin(start: f64, length: f64, box_length: f64, edge: Edge, offset: f64) -> f64 {
    match edge {
        Edge::Start => start + offset,
        Edge::Center => start + (length - box_length) / 2.0 + offset,
        Edge::End => start + length - box_length - offset,
    }
}

/// [hwpx-cowork] 2026-12-23 [`aligned_origin`] 의 정수(HU)판 — 목록 조판용. 가운데는 여유 공간의 정수 절반이다(음수는 0 쪽으로
/// 버림). 한/글은 이 자리를 정수로 셈하므로 f64 판을 HU 로 되돌리면 홀수 여유에서 1HU 갈릴 수 있다.
#[allow(dead_code)] // 부르는 곳은 다음 묶음에서 생긴다.
pub(crate) fn aligned_origin_hu(start: i32, length: i32, box_length: i32, edge: Edge, offset: i32) -> i32 {
    let room = length.saturating_sub(box_length);
    start.saturating_add(match edge {
        Edge::Start => offset,
        Edge::Center => (room / 2).saturating_add(offset),
        Edge::End => room.saturating_sub(offset),
    })
}

/// 개체가 기준 영역보다 넓어도 중점·우단 정렬과 원본 오프셋을 보존한다.
/// 너비 차이는 여유 공간의 부호 있는 값이며, 개체 폭을 줄이는 예산이 아니다.
pub(crate) fn aligned_horizontal_origin(
    reference_x: f64,
    reference_width: f64,
    object_width: f64,
    alignment: HorzAlign,
    offset: f64,
) -> f64 {
    aligned_origin(reference_x, reference_width, object_width, Edge::horizontal(alignment), offset)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aligned_origin_matches_hangul_branches() {
        assert_eq!(aligned_origin(10.0, 100.0, 20.0, Edge::Start, 5.0), 15.0);
        assert_eq!(aligned_origin(10.0, 100.0, 20.0, Edge::Center, 5.0), 55.0);
        assert_eq!(aligned_origin(10.0, 100.0, 20.0, Edge::End, 5.0), 85.0);
        // 상자가 기준보다 넓어도 줄이지 않는다.
        assert_eq!(aligned_origin(0.0, 10.0, 30.0, Edge::Center, 0.0), -10.0);
    }

    // [hwpx-cowork] 2026-12-23 정수판: 짝수 여유는 f64 판과 같고, 홀수 여유의 가운데는 0 쪽으로 버린다.
    #[test]
    fn aligned_origin_hu_halves_the_room_as_an_integer() {
        for (edge, expected) in [(Edge::Start, 15), (Edge::Center, 55), (Edge::End, 85)] {
            assert_eq!(aligned_origin_hu(10, 100, 20, edge, 5), expected);
            assert_eq!(aligned_origin(10.0, 100.0, 20.0, edge, 5.0), f64::from(expected));
        }
        assert_eq!(aligned_origin_hu(0, 10_001, 4_000, Edge::Center, 0), 3_000);
        assert_eq!(aligned_origin_hu(0, 4_000, 10_001, Edge::Center, 0), -3_000);
        assert_eq!(aligned_origin_hu(0, 4_000, 10_001, Edge::End, 7), -6_008);
    }

    #[test]
    fn vertical_offset_clamps_only_para_flow_negative() {
        let mut common = CommonObjAttr::default();
        common.vertical_offset = (-3000i32) as u32;
        common.vert_rel_to = VertRelTo::Para;
        common.flow_with_text = true;
        assert_eq!(vertical_offset_hu(&common, false), 0);
        // 호환 extendVertLimitToPageMargins 면 그대로.
        assert_eq!(vertical_offset_hu(&common, true), -3000);
        // 본문 제한 끔(import-voff-neg-para-free)이면 그대로.
        common.flow_with_text = false;
        assert_eq!(vertical_offset_hu(&common, false), -3000);
        // 쪽 기준은 그대로.
        common.flow_with_text = true;
        common.vert_rel_to = VertRelTo::Page;
        assert_eq!(vertical_offset_hu(&common, false), -3000);
        // 글자처럼은 그대로(자리식 밖).
        common.vert_rel_to = VertRelTo::Para;
        common.treat_as_char = true;
        assert_eq!(vertical_offset_hu(&common, false), -3000);
    }
}
