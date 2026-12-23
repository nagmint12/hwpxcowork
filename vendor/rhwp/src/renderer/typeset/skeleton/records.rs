//! [hwpx-cowork] 2026-11-28 K0 — 단 몫 기록 꼴(쪽 기록·단 기록). HU `i32`, px 는 소비 끝에서만.
//! 1단계(결과 그대로)에서는 아직 채우는 곳이 없다 — K1·K2 의 어댑터가 지금 rhwp 값(`PageContent`·`ColumnContent`·
//! `TypesetState`)을 그대로 옮겨 싣고, 2단계에서 소비자가 이 기록을 읽게 바꾼다. 다른 담당의 기록 꼴(줄 기록 줄 조각·줄 메트릭,
//! 개체 차지 상자 개체, 표 조각·나뉘는 표 결정 표 조각/칸, 각주 영역 주석)은 각자 자기 파일에 둔다.
//! [hwpx-cowork] 2026-11-28 K14ⓟ: `PageRecord::of_page` 가 닫힌 쪽·단의 값을 싣는다 — 쪽 여는 자리
//! (`prepare_page`·`ensure_page`·단 마감이 새 쪽을 여는 자리)와 단 마감(`close_column` = `flush_column*`)이 부르고
//! `TypesetState.page_records` 에 둔다. 아직 아무도 읽지 않는다(ⓒ 는 K14ⓒ — 쪽 번호·여백·단 상자 소비자).
#![allow(dead_code)]

use crate::renderer::pagination::PageContent;

/// 쪽 기록 — 그릇은 단, `TypesetState` 가 가진다. 안의 개체 목록은 `PagePlacementList` 가 가진다.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub(in crate::renderer::typeset) struct PageRecord {
    /// 표시 쪽 번호(pgct·nwno 적용 뒤).
    pub display_number: u32,
    ///
    pub margin_number: u32,
    /// 맞쪽 단 방향 번호(그 쪽의 새 번호·홀짝 맞춤 전 = 앞 쪽 표시 번호 + 1).
    pub column_direction_number: u32,
    /// 쪽 여백 네 칸(HU).
    pub margins_hu: [i32; 4],
    /// 단 기록들, 흐르는 차례.
    pub columns: Vec<ColumnRecord>,
}

/// 단 기록.
/// 활성 각주 목록·단 각주 예약은 주석 꼴(각주 영역 기록)이 가진다.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub(in crate::renderer::typeset) struct ColumnRecord {
    /// 단 시작 x·폭(본문 원점 기준 HU).
    pub x_hu: i32,
    pub width_hu: i32,
    /// 단 사용 높이(단 마감에서 적음).
    pub used_hu: i32,
    /// 단의 원점, 흐름 위치.
    pub origin_hu: i32,
    pub flow_hu: i32,
    /// 본문 한도, 균형 상한(0 = 없음).
    pub limit_hu: i32,
    pub balance_cap_hu: i32,
    /// 재시작 위치(문단, 원시 글자 자리, 줄). 없으면 None.
    pub restart: Option<RestartAt>,
}

impl PageRecord {
    /// [hwpx-cowork] 2026-11-28 K14ⓟ: 쪽 하나의 기록. 값은 그 쪽의 지금 rhwp 값을 그대로 옮긴다(px → HU 는 가장 가까운 값 —
    /// 쪽·단 상자는 HU 에서 온 값이다):
    /// - 번호 셋: 조판 중 쪽 번호(`page_number` — 구역 뒤 번호 매김 `page_number.rs` 가 nwno·pgct 로 바꾸기 전 값).
    ///   표시·여백·단 방향 번호를 가르는 것은 K14ⓒ(그 번호 매김이 이 기록을 고쳐 씀).
    /// - 여백: 쪽 가장자리에서 본문 상자까지(왼·오른·위·아래).
    /// - 단: 단 상자 x(본문 왼쪽 기준)·폭, 그 단을 닫을 때의 사용 높이(`ColumnContent.used_height`). 아직 닫지 않은
    ///   단은 0. 단 묶음 원점·흐름·한도·균형 상한·재시작 위치는 아직 채우지 않는다(0·None — 수용·되감기 기록과 함께).
    pub(in crate::renderer::typeset) fn of_page(page: &PageContent) -> Self {
        let layout = &page.layout;
        let hu = |px: f64| (px * crate::renderer::HWPUNIT_PER_INCH / layout.dpi).round() as i32;
        let body = &layout.body_area;
        let columns = layout
            .column_areas
            .iter()
            .enumerate()
            .map(|(index, area)| ColumnRecord {
                x_hu: hu(area.x - body.x),
                width_hu: hu(area.width),
                used_hu: page
                    .column_contents
                    .iter()
                    .rev()
                    .find(|column| usize::from(column.column_index) == index)
                    .map_or(0, |column| hu(column.used_height)),
                ..ColumnRecord::default()
            })
            .collect();
        // [hwpx-cowork] 2026-11-30 K14ⓒ: 번호 셋은 쪽 배치의 쪽 기록 번호(`layout.page_numbers` — 생산자 `publish_page_numbers`,
        // 조판 중에는 배치를 만든 번호 하나)를 읽는다. 표시 번호는 그 쪽의 지금 번호.
        let numbers = layout.page_numbers;
        Self {
            display_number: page.page_number,
            margin_number: numbers.margin,
            column_direction_number: numbers.column_direction,
            margins_hu: [
                hu(body.x),
                hu(layout.page_width - (body.x + body.width)),
                hu(body.y),
                hu(layout.page_height - (body.y + body.height)),
            ],
            columns,
        }
    }
}

/// 재시작 위치(되감기가 쓰고 다음 단 처음에 읽는다).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub(in crate::renderer::typeset) struct RestartAt {
    pub para_index: usize,
    pub char_pos: u32,
    pub line_index: u32,
}
