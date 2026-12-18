//! RowBreak 조각의 내용 수용 하단과 빈 종료 띠의 하단.

use super::{hwpunit_to_px, single_cell_page_fragment_bottom, Table};

pub(crate) struct RowbreakFragmentBounds {
    /// 실제 글줄을 수용하는 본문 경계. 빈 띠의 선언 몫과 구분한다.
    pub(crate) content_bottom: f64,
    /// 내용 뒤의 빈 띠가 예약하고 이어받는 종료선.
    pub(crate) blank_bottom: f64,
}

pub(crate) fn rowbreak_fragment_bounds(
    table: &Table,
    body_bottom: f64,
    dpi: f64,
    body_filling_source_frame: bool,
    has_original_page_frames: bool,
    page_end_guard: bool,
    // [hwpx-cowork] 2026-12-08 `rowbreak_square_frame_guard_applies` — 문단 기준 어울림 표의 조각 틀 여유(저장 줄과 무관).
    square_frame_guard: bool,
    guard_reserved_by_caller: bool,
    cached_evidence: Option<&std::sync::OnceLock<(bool, bool)>>, // [hwpx-cowork] 네이티브 조판 작업자와 공유
) -> RowbreakFragmentBounds {
    let outer_bottom = body_bottom - hwpunit_to_px(i32::from(table.outer_margin_bottom), dpi);
    let blank_bottom = if body_filling_source_frame {
        outer_bottom
    } else if guard_reserved_by_caller && !(table.row_count == 1 && table.col_count == 1) {
        // [hwpx-cowork] 2026-11-27 R8T5: 호출자가 쪽 끝 1pt 경계(100.5HU, `synthetic_rowbreak_row_guard_px`)를 이미 뺀 본문
        // 끝을 넘겼으면 빈 띠 하단에서 같은 inset(100HU)을 다시 빼지 않는다 — 두 번 빼 첫 조각이 1.33px 짧았다. 한/글 재저장본
        // 첫 조각 높이 = 본문 끝 − 표 윗변 − 아래 여백 − 101(`rowbreak_cut_reserves_outer_bottom` 주석, 여백 283 → 11635HU);
        // 회귀 20261104 W 본문 tbl margin straddle text(W-157c7187e754 자리차지·W-622841c8b35c 어울림): 0쪽 조각 아래끝 1004, 엔진 1002.6.
        // 1×1 쪽 조각의 #7095 상자 계약은 그대로 둔다.
        outer_bottom
    } else {
        single_cell_page_fragment_bottom(table, body_bottom, dpi)
    };
    // [hwpx-cowork] 두 판정은 표 원본에만 의존한다. 준비된 세대 안에서 쪽마다 다시 훑지 않는다.
    let evidence = || {
        // 분할 저장된 한 열 본문의 복제 빈 peer는 독립 내용 프레임이 아니다.
        // 원본 폭·문단 복제 출처를 인증한 소유자는 같은 쪽 조각의 물리 하단을 쓴다.
        // 일반 두 열 격자에는 이 출처 판별이 적용되지 않는다.
        let reparsed_body_owner = table.col_count == 2
            && table.cells.iter().any(|cell| {
                cell.col == 1
                    && cell.paragraphs.len() == 1
                    && cell.paragraphs[0].text.is_empty()
                    && cell.paragraphs[0].controls.is_empty()
                    && crate::renderer::typeset::is_reparsed_single_column_cell_split_row(
                        table,
                        usize::from(cell.row),
                    )
            });
        // 원본 쪽 프레임이 없다는 사실만으로 재구성된 저장 사다리가 있다고
        // 추정하지 않는다. NO_LS 본문은 새 글줄을 만들며 일반 격자 하단을 쓴다.
        // 내용 없는 앵커의 저장 줄은 본문 좌표계의 증거가 아니다.
        // [hwpx-cowork] 2026-11-27 열기 시간: 두 조건 모두 순수 판정 — 값싼 저장 줄 검사를 먼저(쪽 조각마다 칸 전체의 글 trim 이었다).
        let has_saved_text_coordinates = table.cells.iter().any(|cell| {
            cell.paragraphs.iter().any(|paragraph| {
                !crate::renderer::para_has_no_stored_line_segs(paragraph)
                    && !paragraph.text.trim().is_empty()
            })
        });
        (reparsed_body_owner, has_saved_text_coordinates)
    };
    let (reparsed_body_owner, has_saved_text_coordinates) = match cached_evidence {
        Some(cache) => *cache.get_or_init(evidence),
        None => evidence(),
    };
    // [hwpx-cowork] 2026-11-11 한/글 2022 숨은 COM 실측(vendor/README 76): 나뉠 수 있는 문단 기준 자리차지 표의 쪽 끝 줄은
    // 잉크 끝 + 칸 아래 안여백이 본문 끝 − 바깥 아래 여백 − 100HU 보다 **위**여야 앞 조각에 남는다(남은 높이 = 줄 높이 +
    // 안여백 + 100HU 이면 다음 쪽, +101HU 면 앞 쪽). 1×2 표(옆 칸 공유·비공유), 문단 끝·가운데 줄, 칸·표의 마지막 줄, 저장 줄
    // 없는 입력과 한/글 재저장본 모두 같은 문턱이다. 그래서
    // - 엔진이 새로 조판하는 NO_LS 글줄과 이 경계를 쓰는 표(`page_end_guard` = `rowbreak_page_end_guard_applies`)는 일반 격자도
    //   inset 하단을 내용 수용 하단으로 쓴다(종전에는 inset 이 없어 20pt 줄·공유 칸이 한/글보다 최대 100HU 일찍 앞 쪽에 남았다).
    // - '같음'은 다음 쪽이므로 HU 정수 격자를 가르는 0.5HU 를 뺀다(`synthetic_rowbreak_row_guard_px` 와 같은 셈).
    // native HWP5 저장 조판(`page_end_guard` 거짓)의 저장 프레임 계약은 그대로 둔다. host 글 표처럼 호출자가 같은 경계를
    // 이미 쪽 예산에서 뺐으면(`guard_reserved_by_caller`, `synthetic_rowbreak_row_guard_px`) 다시 빼지 않는다.
    // [hwpx-cowork] 2026-12-08 첫 줄 한/글 차례: 문단 기준 어울림 표도 저장 줄 유무와 무관하게 같은 여유(`square_frame_guard` —
    // fl_geom g7 원본·재저장본 첫 조각 = 본문 − 283 − 101, 표 조각 하나).
    let follows_page_end_guard = !guard_reserved_by_caller
        && (page_end_guard || square_frame_guard || !has_saved_text_coordinates)
        && !body_filling_source_frame
        && super::rowbreak_fragment_bottom_inset_hu(table) > 0;
    let blank_bottom = if follows_page_end_guard {
        blank_bottom - 0.5 * dpi / 7200.0
    } else {
        blank_bottom
    };
    RowbreakFragmentBounds {
        // 단독 셀과 출처가 인증된 분할 본문은 쪽 조각 자체가 이 프레임을 소유한다.
        // 일반 격자의 글줄에는 빈 종료 띠의 inset을 수용 예산으로 중복 적용하지 않는다.
        // [hwpx-cowork]. noAdjust 표지 줄은 1101HU에서 다음 쪽,
        // 1102HU에서 앞 쪽이다. 선언된 빈 띠의 물리 하단은 따로 소비한다.
        content_bottom: if page_end_guard && !body_filling_source_frame
            && !guard_reserved_by_caller && super::rowbreak_fragment_bottom_inset_hu(table) == 0
        {
            outer_bottom - super::rowbreak_content_guard_px(table, dpi)
        } else if follows_page_end_guard
            || (!has_original_page_frames && has_saved_text_coordinates)
            || (table.row_count == 1 && table.col_count == 1)
            || reparsed_body_owner
        {
            blank_bottom
        } else {
            outer_bottom
        },
        blank_bottom,
    }
}

pub(crate) fn rowbreak_fragment_frame_bottom(
    table: &Table,
    body_bottom: f64,
    dpi: f64,
    body_filling_source_frame: bool,
) -> f64 {
    rowbreak_fragment_bounds(
        table,
        body_bottom,
        dpi,
        body_filling_source_frame,
        true,
        false,
        false,
        false,
        None,
    )
    .content_bottom
}
