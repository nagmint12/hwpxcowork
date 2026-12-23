//! 페이지 레이아웃 계산 (PageDef → 렌더링 영역)

use super::{hwpunit_to_px, DEFAULT_DPI};
use crate::model::page::{ColumnDef, ColumnDirection, PageAreas, PageDef};
use crate::model::Rect;

/// 페이지 레이아웃 정보 (픽셀 단위로 변환된 영역)
#[derive(Debug, Clone)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub struct PageLayoutInfo {
    /// 페이지 전체 크기 (px)
    pub page_width: f64,
    pub page_height: f64,
    /// 머리말 영역 (px)
    pub header_area: LayoutRect,
    /// 본문 영역 (px)
    pub body_area: LayoutRect,
    /// 단별 본문 영역 (px)
    pub column_areas: Vec<LayoutRect>,
    /// 원본 단 진행 방향. 단 영역 배열도 내용이 흐르는 순서로 유지한다.
    pub column_direction: ColumnDirection,
    /// 각주 영역 (px)
    pub footnote_area: LayoutRect,
    /// 꼬리말 영역 (px)
    pub footer_area: LayoutRect,
    /// DPI
    pub dpi: f64,
    /// 단 구분선 종류 (0=없음, 1=실선, 2=점선, 3=파선...)
    pub separator_type: u8,
    /// 단 구분선 굵기 (border_width 코드)
    pub separator_width: u8,
    /// 단 구분선 색상
    pub separator_color: u32,
    /// 페이지네이션 하단 허용치 (px). body_area 를 변경하지 않고 paginator 에게만 추가 공간 제공.
    pub pagination_tolerance_px: f64,
    /// [hwpx-cowork] 2026-11-25 R4B2: 구역 머리말·꼬리말이 본문을 미는 높이(호환 applyExtendHeaderFooterEachSection).
    pub header_footer_extension: HeaderFooterExtension,
    /// 위 값을 이 배치의 영역에 적용한 쪽 번호(0 = 아직 안 적용). 적용은 이 쪽의 홀짝 값으로 한다.
    pub header_footer_extension_page: u32,
    /// [hwpx-cowork] 2026-11-30 구조 정리 K14ⓒ( 쪽 기록): 이 배치의 상자를 정한 쪽 번호 셋 — 만들 때는 그 쪽 번호
    /// 하나, 구역 번호 매김 뒤에는 `page_number::publish_page_numbers` 가 한 번 셈해 싣고 `apply_page_numbers` 가 그 값으로 상자를 옮긴다.
    pub page_numbers: PageNumbers,
}
crate::storage::clone_fields!(PageLayoutInfo, {page_width, page_height, header_area, body_area, column_areas, column_direction, footnote_area, footer_area, dpi, separator_type, separator_width, separator_color, pagination_tolerance_px, header_footer_extension, header_footer_extension_page, page_numbers});

/// [hwpx-cowork] 2026-11-30 구조 정리 K14ⓒ: 쪽 기록의 번호 셋. 생산자는 `page_number::publish_page_numbers`
/// 하나(구역 이어 세기·홀짝 맞춤 뒤), 소비자는 쪽 상자(쪽 여백 공급 여백 — `margin`)·단 상자(맞쪽 단 방향 — `column_direction`)·
/// 쪽 정보 질의·`skeleton/records.rs PageRecord`. 종전에는 소비자(`rendering.rs apply_page_number_layouts_for_section`)가 여백 번호
/// (`margin_page_number`)와 단 방향 번호(앞 쪽 표시 번호 + 1)를 그 자리에서 다시 셌다.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub struct PageNumbers {
    /// 표시 번호(홀짝 맞춤·새 번호 뒤).
    pub display: u32,
    /// 여백 번호(홀짝 맞춤으로 올리기 전).
    pub margin: u32,
    /// 맞쪽 단 방향 번호(새 번호로 시작한 쪽은 앞 쪽 표시 번호 + 1, 그 밖에는 여백 번호).
    pub column_direction: u32,
}

impl PageNumbers {
    /// 셋이 같은 번호(배치를 만들 때 — 아직 번호 매김 전).
    pub fn uniform(number: u32) -> Self {
        Self { display: number, margin: number, column_direction: number }
    }
}
crate::storage::clone_copy!(PageNumbers);

/// [hwpx-cowork] 2026-11-25 R4B2: 한/글이 쪽마다 구하는 '머리말·꼬리말이 본문을 민 높이'
/// (홀짝 쪽에 하나씩).
/// 호환 구역 옵션(applyExtendHeaderFooterEachSection, MS_WORD 묶음)일 때만 0 이 아니다. 값은 HU, [짝수 쪽, 홀수 쪽].
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub struct HeaderFooterExtension {
    pub header_hu: [i32; 2],
    pub footer_hu: [i32; 2],
}
crate::storage::clone_copy!(HeaderFooterExtension);

impl HeaderFooterExtension {
    pub fn is_empty(&self) -> bool {
        self.header_hu == [0, 0] && self.footer_hu == [0, 0]
    }
}

/// 레이아웃 영역 (픽셀 단위)
#[derive(Debug, Clone, Copy, Default, PartialEq)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub struct LayoutRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}
crate::storage::clone_copy!(LayoutRect);

impl LayoutRect {
    pub fn from_hwpunit_rect(rect: &Rect, dpi: f64) -> Self {
        let scale = dpi / super::HWPUNIT_PER_INCH;
        Self {
            x: rect.left as f64 * scale,
            y: rect.top as f64 * scale,
            width: rect.width() as f64 * scale,
            height: rect.height() as f64 * scale,
        }
    }
}

impl PageLayoutInfo {
    /// PageDef와 ColumnDef로부터 페이지 레이아웃을 계산한다.
    pub fn from_page_def(page_def: &PageDef, column_def: &ColumnDef, dpi: f64) -> Self {
        match Self::from_page_def_with_storage(
            page_def,
            column_def,
            dpi,
            &crate::storage::Unbounded,
        ) {
            Ok(v) => v,
            Err(never) => match never {},
        }
    }

    pub(crate) fn from_page_def_with_storage<S: crate::storage::Storage>(
        page_def: &PageDef,
        column_def: &ColumnDef,
        dpi: f64,
        storage: &S,
    ) -> Result<Self, S::Error> {
        Self::from_page_def_for_page_with_storage(page_def, column_def, dpi, 1, storage)
    }

    /// PageDef, ColumnDef, 최종 쪽번호로부터 페이지 레이아웃을 계산한다.
    pub fn from_page_def_for_page(
        page_def: &PageDef,
        column_def: &ColumnDef,
        dpi: f64,
        page_number: u32,
    ) -> Self {
        match Self::from_page_def_for_page_with_storage(
            page_def,
            column_def,
            dpi,
            page_number,
            &crate::storage::Unbounded,
        ) {
            Ok(v) => v,
            Err(never) => match never {},
        }
    }

    pub(crate) fn from_page_def_for_page_with_storage<S: crate::storage::Storage>(
        page_def: &PageDef,
        column_def: &ColumnDef,
        dpi: f64,
        page_number: u32,
        storage: &S,
    ) -> Result<Self, S::Error> {
        // landscape=true이면 width/height 교환
        let (width_hwp, height_hwp) = if page_def.landscape {
            (page_def.height, page_def.width)
        } else {
            (page_def.width, page_def.height)
        };
        // [Task #1583] 손상/미설정 PageDef(용지 0) 방어 — A4 폴백 (PageAreas 와 동일
        // 규칙). 방치 시 0-크기 SVG 캔버스로 PDF 변환이 "SVG has an invalid size" 실패.
        let (width_hwp, height_hwp) = if width_hwp == 0 || height_hwp == 0 {
            (59528, 84188)
        } else {
            (width_hwp, height_hwp)
        };
        let page_width = hwpunit_to_px(width_hwp as i32, dpi);
        let page_height = hwpunit_to_px(height_hwp as i32, dpi);

        let areas = PageAreas::from_page_def_for_page(page_def, page_number);

        let header_area = LayoutRect::from_hwpunit_rect(&areas.header_area, dpi);
        let body_area = LayoutRect::from_hwpunit_rect(&areas.body_area, dpi);
        let footer_area = LayoutRect::from_hwpunit_rect(&areas.footer_area, dpi);
        let footnote_area = LayoutRect::from_hwpunit_rect(&areas.footnote_area, dpi);

        // 다단 영역 계산
        let mut column_areas =
            calculate_column_areas_with_storage(&body_area, column_def, dpi, storage)?;
        // [hwpx-cowork] 2026-11-27 단: 오른쪽부터(맞쪽은 짝수 쪽) 단은 상자 순서를 뒤집지 않고 본문 안에서
        // 좌우로 비춘다 — 단 i 는 제 폭 그대로, 시작 x = 전체 폭 − Σ_{j≤i} 폭 − Σ_{j<i} 간격(같은 너비
        // 단도 같은 비춤). 한/글 2022 값 probe_objects_column_colsz2(rtl-diff2 단0 x 32139 폭 10381 — 뒤집기는 단0 에 마지막 단
        // 폭 31143 을 주었다). 배열은 내용이 흐르는 차례(단 0 = 첫 단) 그대로.
        if column_def.direction == ColumnDirection::RightToLeft
            || (column_def.direction == ColumnDirection::Mirror
                && page_number != 0
                && page_number.is_multiple_of(2))
        {
            mirror_column_areas(&body_area, &mut column_areas, dpi);
        }

        let pagination_tolerance_px =
            hwpunit_to_px(page_def.pagination_bottom_tolerance as i32, dpi);
        Ok(Self {
            page_width,
            page_height,
            header_area,
            body_area,
            column_areas,
            column_direction: column_def.direction,
            footnote_area,
            footer_area,
            dpi,
            separator_type: column_def.separator_type,
            separator_width: column_def.separator_width,
            separator_color: column_def.separator_color,
            pagination_tolerance_px,
            header_footer_extension: HeaderFooterExtension::default(),
            header_footer_extension_page: 0,
            page_numbers: PageNumbers::uniform(page_number),
        })
    }

    /// [hwpx-cowork] 2026-11-30 구조 정리 K14ⓒ: 쪽 기록의 번호 셋(`publish_page_numbers`)을 싣고 그 번호로 상자를 옮긴다 — 여백은
    /// `margin`, 단 방향은 `column_direction`. 옮기는 차례는 종전 소비자(여백 번호로 여백·단 → 단 방향 번호로 단)와 같다.
    pub(crate) fn apply_page_numbers(&mut self, page_def: &PageDef, numbers: PageNumbers) {
        self.page_numbers = numbers;
        self.apply_page_number_margins(page_def, numbers.margin);
        self.apply_column_page_number(numbers.column_direction);
    }

    /// [hwpx-cowork] 2026-11-25 R4B2: 구역 머리말·꼬리말 늘림을 이 쪽(`page_number` 홀짝)의 영역에 적용한다 — 구역 머리말·꼬리말 늘림:
    /// 본문 위 += 머리말 몫, 본문 높이 −= 머리말 몫 + 꼬리말 몫(머리말 영역은 그만큼 아래로, 꼬리말 영역은 위로 늘어난다).
    /// 이미 다른 쪽 값으로 적용했으면 차이만 옮긴다(쪽 사이에 같은 배치를 이어 쓰므로).
    pub fn apply_header_footer_extension(&mut self, page_number: u32) {
        if self.header_footer_extension.is_empty() && self.header_footer_extension_page == 0 {
            return;
        }
        let px = |hu: i32| hu as f64 * self.dpi / super::HWPUNIT_PER_INCH;
        let amount = |ext: &HeaderFooterExtension, page: u32| {
            if page == 0 {
                (0.0, 0.0)
            } else {
                let parity = (page % 2) as usize;
                (px(ext.header_hu[parity]), px(ext.footer_hu[parity]))
            }
        };
        let (old_top, old_bottom) =
            amount(&self.header_footer_extension, self.header_footer_extension_page);
        let (top, bottom) = amount(&self.header_footer_extension, page_number.max(1));
        let (dt, db) = (top - old_top, bottom - old_bottom);
        self.header_footer_extension_page = page_number.max(1);
        if dt == 0.0 && db == 0.0 {
            return;
        }
        self.header_area.height += dt;
        self.body_area.y += dt;
        self.body_area.height -= dt + db;
        for column in &mut self.column_areas {
            column.y += dt;
            column.height -= dt + db;
        }
        self.footer_area.y -= db;
        self.footer_area.height += db;
    }

    /// 새로 만든 배치(단 정의가 바뀐 영역 등)에 앞 배치의 머리말·꼬리말 늘림과 적용 쪽을 이어 준다.
    pub fn inherit_header_footer_extension(&mut self, previous: &PageLayoutInfo) {
        self.header_footer_extension = previous.header_footer_extension;
        if previous.header_footer_extension_page != 0 {
            self.apply_header_footer_extension(previous.header_footer_extension_page);
        }
    }

    /// 기본 DPI(96)로 계산
    pub fn from_page_def_default(page_def: &PageDef, column_def: &ColumnDef) -> Self {
        Self::from_page_def(page_def, column_def, DEFAULT_DPI)
    }

    /// 기존 레이아웃을 최종 쪽번호 기준 좌우 여백으로 이동한다.
    ///
    /// ColumnDef가 다른 zone layout일 수 있으므로 단 너비/간격은 보존하고, page body의
    /// 기준 x 이동량만 각 영역에 적용한다.
    pub fn apply_page_number_margins(&mut self, page_def: &PageDef, page_number: u32) {
        self.apply_column_page_number(page_number);
        let target_areas = PageAreas::from_page_def_for_page(page_def, page_number);
        let target_header = LayoutRect::from_hwpunit_rect(&target_areas.header_area, self.dpi);
        let target_body = LayoutRect::from_hwpunit_rect(&target_areas.body_area, self.dpi);
        let target_footer = LayoutRect::from_hwpunit_rect(&target_areas.footer_area, self.dpi);

        let delta_x = target_body.x - self.body_area.x;
        if delta_x.abs() < f64::EPSILON
            && (target_body.width - self.body_area.width).abs() < f64::EPSILON
        {
            return;
        }

        self.header_area.x = target_header.x;
        self.header_area.width = target_header.width;
        self.body_area.x = target_body.x;
        self.body_area.width = target_body.width;
        self.footer_area.x = target_footer.x;
        self.footer_area.width = target_footer.width;

        if self.footnote_area.width > 0.0 || self.footnote_area.height > 0.0 {
            self.footnote_area.x += delta_x;
            self.footnote_area.width = target_body.width;
        }

        for column_area in &mut self.column_areas {
            column_area.x += delta_x;
        }
    }

    /// 원본 문단 순회를 유지하면서 단의 물리 위치를 바꾼다.
    /// 렌더링에서 레이아웃을 재사용하므로 같은 쪽 번호로 반복 적용해도 결과가 같다.
    pub(crate) fn apply_column_page_number(&mut self, page_number: u32) {
        if self.column_areas.len() < 2 {
            return;
        }
        let reverse = self.column_direction == ColumnDirection::RightToLeft
            || (self.column_direction == ColumnDirection::Mirror
                && page_number != 0
                && page_number.is_multiple_of(2));
        let reversed = self.column_areas[0].x > self.column_areas[self.column_areas.len() - 1].x;
        if reverse != reversed {
            // [hwpx-cowork] 2026-11-27 단: 뒤집기 대신 본문 안 비춤(위 from_page_def 과 같은 식 — 비춤은 제 역).
            let body = self.body_area;
            mirror_column_areas(&body, &mut self.column_areas, self.dpi);
        }
    }

    /// 각주 영역을 제외한 물리 본문 높이. 저장 형식의 허용치로 용지를 늘리지 않는다.
    pub fn physical_body_height(&self) -> f64 {
        self.body_area.height - self.footnote_area.height
    }

    /// 레거시 미주 흐름에서 사용하는 추가 페이지네이션 예산.
    /// 일반 본문의 줄·표 점유는 `physical_body_height`를 사용한다.
    pub fn available_body_height(&self) -> f64 {
        self.physical_body_height() + self.pagination_tolerance_px
    }

    /// 단 너비 (HWPUNIT) — vpos 보정에서 segment_width 비교에 사용
    pub fn column_width_hu(&self) -> i32 {
        self.column_areas
            .first()
            .map(|a| super::px_to_hwpunit(a.width, self.dpi))
            .unwrap_or(super::px_to_hwpunit(self.body_area.width, self.dpi))
    }

    /// 각주 영역을 동적으로 계산하여 레이아웃을 갱신한다.
    ///
    /// 각주 높이만큼 본문 영역 하단에 각주 영역을 설정한다.
    pub fn update_footnote_area(&mut self, footnote_height: f64) {
        if footnote_height <= 0.0 {
            return;
        }
        let h = footnote_height.min(self.body_area.height);
        self.footnote_area = LayoutRect {
            x: self.body_area.x,
            y: self.body_area.y + self.body_area.height - h,
            width: self.body_area.width,
            height: h,
        };
    }
}

/// 다단 영역 계산
pub(crate) fn calculate_column_areas(
    body_area: &LayoutRect,
    column_def: &ColumnDef,
    dpi: f64,
) -> Vec<LayoutRect> {
    match calculate_column_areas_with_storage(
        body_area,
        column_def,
        dpi,
        &crate::storage::Unbounded,
    ) {
        Ok(v) => v,
        Err(never) => match never {},
    }
}

pub(crate) fn calculate_column_areas_with_storage<S: crate::storage::Storage>(
    body_area: &LayoutRect,
    column_def: &ColumnDef,
    dpi: f64,
    storage: &S,
) -> Result<Vec<LayoutRect>, S::Error> {
    let col_count = column_def.column_count.max(1) as usize;
    if col_count <= 1 {
        return storage.collect([*body_area]);
    }

    // same_width=false이고 개별 너비가 있으면 사용
    if !column_def.same_width && column_def.widths.len() >= col_count {
        let mut areas = storage.vec(col_count)?;
        let mut x = body_area.x;

        if column_def.proportional_widths {
            // [hwpx-cowork] 2026-11-27 단: 단 i 의 폭·뒤 간격 = mul_div(본문 폭, 저장값(u16), 32768) — 단 폭·간격 나누기.
            // 저장값의 합으로 나누지 않는다(합이 32768 이 아닌 문서에서 갈림 — 예: 합 42520 이면 배율 1.2976).
            // 마지막 단의 뒤 간격은 0. 단 시작 x 는 앞 단들의 (폭 + 간격) HU 합.
            // 한/글 2022 값 tests/fixtures/layout/probe_objects_column_colsz_hangul.json(합 32768·42520·21000, 3단).
            let total_hu = crate::renderer::px_to_hwpunit(body_area.width, dpi);
            let mut x_hu = 0i32;
            for i in 0..col_count {
                let w_hu = int_mul_div_round(total_hu, i32::from(column_def.widths[i] as u16), 0x8000);
                let gap_hu = if i + 1 < col_count && i < column_def.gaps.len() {
                    int_mul_div_round(total_hu, i32::from(column_def.gaps[i] as u16), 0x8000)
                } else {
                    0
                };
                storage.push(
                    &mut areas,
                    LayoutRect {
                        x: body_area.x + hwpunit_to_px(x_hu, dpi),
                        y: body_area.y,
                        width: hwpunit_to_px(w_hu, dpi),
                        height: body_area.height,
                    },
                )?;
                x_hu += w_hu + gap_hu;
            }
        } else {
            // HWPX 등: 절대 HWPUNIT 값
            for i in 0..col_count {
                let w = hwpunit_to_px(column_def.widths[i] as i32, dpi);
                let gap = if i < column_def.gaps.len() {
                    hwpunit_to_px(column_def.gaps[i] as i32, dpi)
                } else {
                    0.0
                };
                storage.push(
                    &mut areas,
                    LayoutRect {
                        x,
                        y: body_area.y,
                        width: w,
                        height: body_area.height,
                    },
                )?;
                x += w + gap;
            }
        }
        return Ok(areas);
    }

    // [hwpx-cowork] 2026-11-27 단: 너비 같음 — 폭 = ((본문 폭 − (단 수 − 1) × 간격) ÷ 4 버림) ÷ 단 수 × 4(4HU 내림),
    // 단 i 의 시작 x = (폭 + 간격) × i. 한/글 2022 값 probe_objects_column-s2_refill
    // (세 단 간격 1200 → 13372HU)·probe_objects_column_colsz(same3-gap1200·same2-gap850).
    let total_hu = crate::renderer::px_to_hwpunit(body_area.width, dpi);
    let gap_hu = column_def.spacing as i32;
    let n = col_count as i32;
    let rest = total_hu - (n - 1) * gap_hu;
    let col_hu = if rest > 0 { rest / 4 / n * 4 } else { 0 };
    storage.collect((0..col_count).map(|i| LayoutRect {
        x: body_area.x + hwpunit_to_px((col_hu + gap_hu) * i as i32, dpi),
        y: body_area.y,
        width: hwpunit_to_px(col_hu, dpi),
        height: body_area.height,
    }))
}

/// [hwpx-cowork] 2026-11-27 단: 왼쪽부터 셈한 단 상자를 본문 안에서 좌우로 비춘다 — 결과는 오른쪽부터 단의 시작 x
/// (너비 다름: 전체 폭 − 앞 단 (폭 + 간격) 합 − 제 폭, 너비 같음: 전체 폭 + 간격 − (i + 1)(간격 + 폭))와 같다.
fn mirror_column_areas(body: &LayoutRect, areas: &mut [LayoutRect], dpi: f64) {
    // [hwpx-cowork] 2026-11-28 단: 비춤은 HU 정수로 — px 실수로 빼면 본문 왼쪽 밖 1HU(−1, 한/글 rtl-diff3 단 3) 같은 작은 음수가
    // −0.99… 가 되어 HU 로 되돌릴 때 0 으로 잘렸다(px_to_hwpunit 는 비트가 같지 않으면 버림). 단 상자는 HU 에서 온 값이라
    // 가장 가까운 HU 로 되돌린 뒤 정수로 비춘다.
    let hu = |px: f64| (px * crate::renderer::HWPUNIT_PER_INCH / dpi).round() as i32;
    let body_w = hu(body.width);
    for area in areas.iter_mut() {
        let x = hu(area.x - body.x);
        let w = hu(area.width);
        area.x = body.x + hwpunit_to_px(body_w - x - w, dpi);
    }
}

/// [hwpx-cowork] 2026-11-27 단: 한/글 정수 비례식 mul_div — 0.5 는 0 에서 먼 쪽
/// (typeset/paragraph/grid.rs 의 mul_div 와 같은 식, 한/글 기준값 r6cvpos).
fn int_mul_div_round(value: i32, num: i32, den: i32) -> i32 {
    let product = i64::from(value) * i64::from(num);
    let den = i64::from(den);
    let half = den / 2;
    let q = if product >= 0 { (product + half) / den } else { (product - half) / den };
    q.clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::page::{BindingMethod, ColumnDef, PageDef};

    fn a4_page_def() -> PageDef {
        PageDef {
            width: 59528,
            height: 84188,
            margin_left: 8504,
            margin_right: 8504,
            margin_top: 5669,
            margin_bottom: 4252,
            margin_header: 4252,
            margin_footer: 4252,
            margin_gutter: 0,
            ..Default::default()
        }
    }

    /// [hwpx-cowork] 2026-11-25 R4B2: 구역 머리말·꼬리말 늘림을 쪽 홀짝마다 영역에 건다 — 차이만 옮기고,
    /// 새 배치는 앞 배치의 값과 적용 쪽을 잇는다. 값은 한/글 2022 compatlimitw(MS_WORD) 6711HU.
    #[test]
    fn header_footer_extension_moves_body_by_parity() {
        let page_def = a4_page_def();
        let col_def = ColumnDef {
            column_count: 2,
            spacing: 567,
            ..Default::default()
        };
        let base = PageLayoutInfo::from_page_def_default(&page_def, &col_def);
        let px = |hu: i32| hu as f64 * DEFAULT_DPI / crate::renderer::HWPUNIT_PER_INCH;
        let mut layout = base.clone();
        layout.header_footer_extension = HeaderFooterExtension {
            header_hu: [0, 6711],
            footer_hu: [3000, 6711],
        };
        layout.apply_header_footer_extension(1);
        assert!((layout.body_area.y - (base.body_area.y + px(6711))).abs() < 1e-9);
        assert!((layout.body_area.height - (base.body_area.height - px(13422))).abs() < 1e-9);
        assert!((layout.header_area.height - (base.header_area.height + px(6711))).abs() < 1e-9);
        assert!((layout.footer_area.y - (base.footer_area.y - px(6711))).abs() < 1e-9);
        for (col, base_col) in layout.column_areas.iter().zip(&base.column_areas) {
            assert!((col.y - layout.body_area.y).abs() < 1e-9);
            assert!((col.height - layout.body_area.height).abs() < 1e-9);
            assert!((col.x - base_col.x).abs() < 1e-9);
        }
        layout.apply_header_footer_extension(2);
        assert!((layout.body_area.y - base.body_area.y).abs() < 1e-9);
        assert!((layout.body_area.height - (base.body_area.height - px(3000))).abs() < 1e-9);
        let mut zone = PageLayoutInfo::from_page_def_default(&page_def, &col_def);
        zone.inherit_header_footer_extension(&layout);
        // 쪽 1 → 2 차이 적용과 바로 2 적용은 부동소수 끝자리만 다를 수 있다.
        for (a, b) in [
            (zone.body_area.y, layout.body_area.y),
            (zone.body_area.height, layout.body_area.height),
            (zone.footer_area.y, layout.footer_area.y),
            (zone.header_area.height, layout.header_area.height),
        ] {
            assert!((a - b).abs() < 1e-9, "{a} / {b}");
        }
        assert_eq!(zone.header_footer_extension_page, 2);
        // 늘림이 없는 배치는 그대로다.
        let mut plain = base.clone();
        plain.apply_header_footer_extension(3);
        assert_eq!(plain.body_area, base.body_area);
    }

    #[test]
    fn test_single_column_layout() {
        let page_def = a4_page_def();
        let col_def = ColumnDef {
            column_count: 1,
            ..Default::default()
        };
        let layout = PageLayoutInfo::from_page_def_default(&page_def, &col_def);

        assert!((layout.page_width - 793.7).abs() < 1.0);
        assert!((layout.page_height - 1122.5).abs() < 1.0);
        assert_eq!(layout.column_areas.len(), 1);
        assert!(layout.body_area.width > 0.0);
        assert!(layout.body_area.height > 0.0);
    }

    #[test]
    fn test_two_column_layout() {
        let page_def = a4_page_def();
        let col_def = ColumnDef {
            column_count: 2,
            spacing: 567, // ~2mm
            ..Default::default()
        };
        let layout = PageLayoutInfo::from_page_def_default(&page_def, &col_def);

        assert_eq!(layout.column_areas.len(), 2);
        let col1 = &layout.column_areas[0];
        let col2 = &layout.column_areas[1];
        // 두 단의 너비는 같아야 함
        assert!((col1.width - col2.width).abs() < 0.01);
        // 두 번째 단은 첫 번째 단 오른쪽에 위치
        assert!(col2.x > col1.x + col1.width);
    }

    /// [hwpx-cowork] 2026-11-27 단: 단 폭·시작 x(HU) — 한/글 2022 값 probe_objects_column_colsz_hangul.json(본문 폭 42520).
    /// 너비 다름은 저장값 ÷ 32768 비례(합과 무관), 너비 같음은 4HU 내림.
    #[test]
    fn column_widths_follow_stored_ratio() {
        let page_def = a4_page_def();
        let hu = |layout: &PageLayoutInfo| -> Vec<(i32, i32)> {
            // HU 에서 온 상자라 가장 가까운 HU 로 읽는다(px_to_hwpunit 의 버림은 작은 음수를 0 으로 만든다 — 위 비춤 주석).
            let px = |v: f64| (v * crate::renderer::HWPUNIT_PER_INCH / DEFAULT_DPI).round() as i32;
            layout
                .column_areas
                .iter()
                .map(|c| (px(c.x - layout.body_area.x), px(c.width)))
                .collect()
        };
        let diff = |widths: &[i16], gaps: &[i16]| ColumnDef {
            column_count: widths.len() as u16,
            same_width: false,
            widths: widths.to_vec(),
            gaps: gaps.to_vec(),
            proportional_widths: true,
            ..Default::default()
        };
        let same = |count: u16, spacing: i16| ColumnDef {
            column_count: count,
            same_width: true,
            spacing,
            ..Default::default()
        };
        let cases: [(ColumnDef, Vec<(i32, i32)>); 6] = [
            (diff(&[16000, 16000], &[768, 0]), vec![(0, 20762), (21759, 20762)]),
            (diff(&[20000, 21520], &[1000, 0]), vec![(0, 25952), (27250, 27925)]),
            (diff(&[10000, 10000], &[1000, 0]), vec![(0, 12976), (14274, 12976)]),
            (diff(&[8000, 8000, 15000], &[768, 1000, 0]), vec![(0, 10381), (11378, 10381), (23057, 19464)]),
            (same(3, 1200), vec![(0, 13372), (14572, 13372), (29144, 13372)]),
            (same(2, 850), vec![(0, 20832), (21682, 20832)]),
        ];
        for (col_def, expected) in cases {
            let layout = PageLayoutInfo::from_page_def_default(&page_def, &col_def);
            assert_eq!(hu(&layout), expected, "{:?}", col_def.widths);
        }
        // 오른쪽부터 — 한/글 기준값 probe_objects_column_colsz2. 배열은 흐르는 차례(단 0 = 오른쪽 끝).
        let rtl = |mut def: ColumnDef| {
            def.direction = ColumnDirection::RightToLeft;
            def
        };
        let rtl_cases: [(ColumnDef, Vec<(i32, i32)>); 3] = [
            (rtl(diff(&[8000, 24000], &[768, 0])), vec![(32139, 10381), (-1, 31143)]),
            (rtl(diff(&[8000, 8000, 15000], &[768, 1000, 0])), vec![(32139, 10381), (20761, 10381), (-1, 19464)]),
            (rtl(same(3, 1200)), vec![(29148, 13372), (14576, 13372), (4, 13372)]),
        ];
        for (col_def, expected) in rtl_cases {
            let layout = PageLayoutInfo::from_page_def_default(&page_def, &col_def);
            assert_eq!(hu(&layout), expected, "rtl {:?}", col_def.widths);
        }
        // 맞쪽: 홀수 쪽 왼쪽부터, 짝수 쪽 오른쪽부터 — 같은 배치에 쪽 번호만 바꿔 다시 적용해도 같은 값.
        let mut mirror = same(2, 850);
        mirror.direction = ColumnDirection::Mirror;
        let mut layout = PageLayoutInfo::from_page_def_default(&page_def, &mirror);
        assert_eq!(hu(&layout), vec![(0, 20832), (21682, 20832)]);
        layout.apply_column_page_number(8);
        assert_eq!(hu(&layout), vec![(21688, 20832), (6, 20832)]);
        layout.apply_column_page_number(7);
        assert_eq!(hu(&layout), vec![(0, 20832), (21682, 20832)]);
    }

    #[test]
    fn test_available_body_height() {
        let page_def = a4_page_def();
        let col_def = ColumnDef::default();
        let layout = PageLayoutInfo::from_page_def_default(&page_def, &col_def);

        assert!(layout.available_body_height() > 0.0);
    }

    #[test]
    fn page_layout_duplex_sided_even_page_swaps_body_and_columns() {
        let page_def = PageDef {
            width: 1000,
            height: 1400,
            margin_left: 100,
            margin_right: 200,
            margin_gutter: 30,
            margin_top: 10,
            margin_header: 20,
            margin_bottom: 40,
            margin_footer: 50,
            binding: BindingMethod::DuplexSided,
            ..Default::default()
        };
        let col_def = ColumnDef {
            column_count: 2,
            spacing: 60,
            ..Default::default()
        };

        let odd = PageLayoutInfo::from_page_def_for_page(&page_def, &col_def, DEFAULT_DPI, 1);
        let even = PageLayoutInfo::from_page_def_for_page(&page_def, &col_def, DEFAULT_DPI, 2);

        assert!(even.body_area.x > odd.body_area.x);
        assert!((even.body_area.width - odd.body_area.width).abs() < 0.01);
        assert_eq!(odd.column_areas.len(), 2);
        assert_eq!(even.column_areas.len(), 2);
        assert!((even.column_areas[0].x - even.body_area.x).abs() < 0.01);
        assert!((even.column_areas[0].width - odd.column_areas[0].width).abs() < 0.01);
        assert!(
            (even.column_areas[1].x
                - even.column_areas[0].x
                - (odd.column_areas[1].x - odd.column_areas[0].x))
                .abs()
                < 0.01
        );
    }

    #[test]
    fn page_layout_from_page_def_matches_page_one_layout() {
        let page_def = PageDef {
            binding: BindingMethod::DuplexSided,
            ..a4_page_def()
        };
        let col_def = ColumnDef::default();

        let default_layout = PageLayoutInfo::from_page_def(&page_def, &col_def, DEFAULT_DPI);
        let page_one_layout =
            PageLayoutInfo::from_page_def_for_page(&page_def, &col_def, DEFAULT_DPI, 1);

        assert!((default_layout.body_area.x - page_one_layout.body_area.x).abs() < 0.01);
        assert!((default_layout.body_area.width - page_one_layout.body_area.width).abs() < 0.01);
    }

    #[test]
    fn apply_page_number_margins_moves_existing_zone_layout_without_rebuilding_columns() {
        let page_def = PageDef {
            width: 1000,
            height: 1400,
            margin_left: 100,
            margin_right: 200,
            margin_gutter: 30,
            binding: BindingMethod::DuplexSided,
            ..Default::default()
        };
        let col_def = ColumnDef {
            column_count: 2,
            same_width: false,
            widths: vec![200, 300],
            gaps: vec![40],
            ..Default::default()
        };

        let mut layout =
            PageLayoutInfo::from_page_def_for_page(&page_def, &col_def, DEFAULT_DPI, 1);
        let original_col_delta = layout.column_areas[1].x - layout.column_areas[0].x;

        layout.apply_page_number_margins(&page_def, 2);

        let expected = PageLayoutInfo::from_page_def_for_page(&page_def, &col_def, DEFAULT_DPI, 2);
        assert!((layout.body_area.x - expected.body_area.x).abs() < 0.01);
        assert!((layout.body_area.width - expected.body_area.width).abs() < 0.01);
        assert!((layout.column_areas[0].x - expected.body_area.x).abs() < 0.01);
        assert!(
            (layout.column_areas[1].x - layout.column_areas[0].x - original_col_delta).abs() < 0.01
        );
    }
}
