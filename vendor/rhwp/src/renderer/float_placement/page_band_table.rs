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
    // [hwpx-cowork] 2026-12-21 ups093 task2279: 1×1 틀 표(칸 하나에 표가 든 래퍼)는 받는다 — 차지 상자는 래퍼의 물리 높이
    // (`page_band_table_height_px` — 측정기가 펼친 자식 높이를 래퍼 여백으로 다시 감쌈)로 낸다. 한/글 2022 실측 upstream
    // samples/task2279 결재 문서 8개: 쪽 기준·아래 정렬·자리차지 1×1 틀(26793HU, 안에 12×41 표) — 표 47475..74268 = 본문 아래끝 −
    // 선언 높이, 앵커 줄(46285)이 띠에 걸려 붙들기 갈래 넘김 신호 → 앵커와 표가 다음 쪽(앵커 0, 표 47475).
    let wrapper_1x1 = table.row_count == 1 && table.col_count == 1;
    let has_nested_table = !wrapper_1x1
        && table.cells.iter().any(|cell| {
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

/// [hwpx-cowork] 2026-12-21 ups093 task2279: 띠 상자에 쓰는 표 높이(바깥 여백 제외). 측정기가 1×1 틀을 자식까지 펼쳤으면
/// (`unwrapped_table_depth` > 0) 측정 높이는 자식 높이라, 그리기와 같은 접기(`unwrapped_table_whole_height`)로 틀 높이를 다시 낸다.
pub(crate) fn page_band_table_height_px(
    table: &Table,
    measured: &crate::renderer::height_measurer::MeasuredTable,
    dpi: f64,
    styles: &crate::renderer::style_resolver::ResolvedStyleSet,
) -> f64 {
    let physical = if measured.unwrapped_table_depth > 0 {
        crate::renderer::height_measurer::unwrapped_table_whole_height(table, measured.total_height, dpi, styles)
    } else {
        measured.total_height
    };
    // 1×1 틀은 그리기가 쓰는 높이(선언 sz 와 잰 높이 가운데 큰 것 — `shape_layout` 의 `table_reserved_height_hu` 보정과 같은 뜻)로 —
    // 칸에 표가 둘 든 틀(결재 문서 36437313·36456688: 본 표 + 글 뒤 도장 표)은 측정기가 펼치지 않아 잰 높이가 선언보다 작게 나와 띠가
    // 앵커 줄에 닿지 않았다. 한/글 2022 개체 상자 높이 = 선언 sz(28271), 그리기 위끝 45998 = 본문 74268 − 28271.
    if table.row_count == 1 && table.col_count == 1 {
        physical.max(hwpunit_to_px(super::signed_hwpunit(table.common.height), dpi))
    } else {
        physical
    }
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
