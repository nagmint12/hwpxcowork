//! [hwpx-cowork] 2026-11-25 — 저장 줄 없는 문단에 앵커한 쪽 기준 자리차지 표.
//!
//! 한/글 2022 는 세로 기준이 쪽인 자리차지 개체를 앵커 문단의 흐름과 떼어 먼저 놓고, 흐름은
//! 그 차지 상자에 걸리는 줄만 상자 아래끝으로 보낸다. 앵커 문단은 보통 문단으로 흐름에 남고 표 높이는
//! 흐름에 들지 않는다 — 쪽 기준 그림·도형과 같은 규칙이다(`ObjectPlacementFrame::page_anchored_topbottom_band`).
//! 한/글 2022 COM 실측(probe_objects_floats·probe_objects_capvalign, 본문 높이 65762HU):
//! 쪽 가운데 21000×4000 표의 빈 앵커 줄 1980·뒤 글 3960, 표 띠 30881..34881 에 걸린 줄은 34881 로
//! (29700 줄은 그대로), 쪽 아래 표의 뒤 글 3960, 글 있는 앵커는 글 1980·뒤 글 3960.
//! 엔진은 표를 표 경로(표 높이 전진·그리기가 뒤 글을 표 아래로)로 보내 본문 아래로 넘쳐 그렸다.
//! 실측이 덮는 조건만: 단 하나, 문단의 컨트롤이 그 표 하나, 쪽 기준(종이 기준 제외),
//! 표가 본문 높이 안에 들어감(나누지 않음).
use crate::model::control::Control;
use crate::model::paragraph::Paragraph;
use crate::model::shape::{TextWrap, VertAlign, VertRelTo};
use crate::model::table::Table;
use crate::renderer::hwpunit_to_px;

/// 이 문단이 '쪽 기준 띠 표' 하나만 품은 문단이면 그 표(저장 줄 유무와 무관 — 2026-12-08 재저장본 실측).
pub(crate) fn page_band_table(para: &Paragraph) -> Option<&Table> {
    let [Control::Table(table)] = para.controls.as_slice() else {
        return None;
    };
    // 칸 안에 표가 든 표(투명 래퍼 포함)는 측정 높이가 안쪽 표로 펼쳐져(`MeasuredTable::unwrapped_table_depth`)
    // 차지 상자를 따로 정해야 한다 — 실측 범위 밖이라 종전 경로에 둔다(조판 회귀 A `wrapper` v-PAGE-TOP·INSIDE 는
    // 종전 경로가 한/글과 같다: 앵커 9960).
    let has_nested_table = table.cells.iter().any(|cell| {
        cell.paragraphs
            .iter()
            .any(|p| p.controls.iter().any(|c| matches!(c, Control::Table(_))))
    });
    (!table.common.treat_as_char
        && table.common.text_wrap == TextWrap::TopAndBottom
        && table.common.vert_rel_to == VertRelTo::Page
        && !has_nested_table)
    // [hwpx-cowork] 2026-12-08 첫 줄 한/글 순서 정리: '앵커 문단 저장 줄 없음' 조건을 뺐다 — 개체 자리(개체 크기·자리 쪽 기준)와 띠 판정
    // (글 침범·붙들기 판정)은 저장 줄을 읽지 않는다. 한/글 2022 재저장본 한/글 실측(fl_geom g8-page-top·g8-page-mid 재저장본: 앵커 줄 0·1980·3960,
    // 뒤 문단 5940 — 원본과 같음)이 저장 줄 있는 문단도 같은 결과임을 보였다. 종전 저장 줄 문단은 표 문단 길로 가 뒤 문단을
    // 표 높이만큼(4875HU) 밀었다.
    .then_some(table)
}

/// [hwpx-cowork] 2026-12-09 held-cases: 쪽 기준 띠 표 가운데 나뉘는 표(쪽 경계에서 나눔 켬)의 차지 상자가 본문 아래끝을 넘는가 — 그 표는
///
/// 위 정렬(쪽 위 + 오프셋)만 — 잰 꼴.
pub(crate) fn page_band_table_splits(table: &Table, total_height: f64, body_height: f64, dpi: f64) -> bool {
    if table.layout_page_break() == crate::model::table::TablePageBreak::None
        || !matches!(
            super::effective_vert_align(table.common.vert_rel_to, table.common.layout_vert_align()),
            VertAlign::Top | VertAlign::Inside
        )
    {
        return false;
    }
    let height = total_height
        + hwpunit_to_px(i32::from(table.outer_margin_top), dpi)
        + hwpunit_to_px(i32::from(table.outer_margin_bottom), dpi);
    let top = hwpunit_to_px(super::signed_hwpunit(table.common.vertical_offset), dpi);
    height > 0.0 && top.is_finite() && top >= -0.5 && top + height > body_height + 0.5
}

/// 쪽 기준 띠 표의 차지 상자(본문 위 기준 px, [위, 아래)). `total_height` 는 측정 높이(캡션·간격 포함, 바깥 여백 제외).
/// 차지 상자 = 측정 높이 + 바깥 위·아래 여백을 본문 [0, 본문 높이] 안에서 정렬한다.
/// 본문 밖으로 나가거나 본문보다 크면 None(실측하지 않음).
pub(crate) fn page_band_table_box_px(
    table: &Table,
    total_height: f64,
    body_height: f64,
    dpi: f64,
) -> Option<(f64, f64)> {
    let height = total_height
        + hwpunit_to_px(i32::from(table.outer_margin_top), dpi)
        + hwpunit_to_px(i32::from(table.outer_margin_bottom), dpi);
    let offset = hwpunit_to_px(super::signed_hwpunit(table.common.vertical_offset), dpi);
    let top = match super::effective_vert_align(table.common.vert_rel_to, table.common.layout_vert_align()) {
        VertAlign::Top | VertAlign::Inside => offset,
        VertAlign::Center => (body_height - height) / 2.0 + offset,
        VertAlign::Bottom | VertAlign::Outside => body_height - offset - height,
    };
    (height > 0.0
        && top.is_finite()
        && top >= -0.5
        && top + height <= body_height + 0.5)
        .then_some((top, top + height))
}
