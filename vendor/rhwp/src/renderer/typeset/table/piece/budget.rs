//! [hwpx-cowork] 2026-11-28 표 조각 K5e: 표 조각 예산의 쪽 끝 여유 묶음 — `renderer/float_placement.rs` 에서
//! 글자 그대로 옮긴 자유 함수·상수(결과 그대로). 이 파일은 `float_placement` 의 하위 모듈(`#[path]`)이라 `use super::*;` 로 같은 이름을
//! 보고, 옛 이름은 `float_placement` 가 다시 내보낸다. 확인.
use super::*;

/// [hwpx-cowork] 2026-11-04 문단 기준 자리차지 행 단위 표가 문단 첫머리에 있을 때(host 글 유무·저장 줄 유무 무관) — 쪽 끝 컷이
/// 아래 바깥 여백과 1pt(100HU) 경계를 남긴다(`synthetic_rowbreak_row_guard_px`). 한/글 재저장본(회귀 W/B 본문 tbl straddle,
/// 빈·공백·글 host 모두): 첫 조각 높이 `hp:sz height` = 본문 끝 − 표 윗변 − 아래 여백 − 101(여백 0 이면 12201, 283 이면 11635).
pub(crate) fn rowbreak_cut_reserves_outer_bottom(
    para: &Paragraph,
    table: &Table,
    control_index: usize,
) -> bool {
    is_para_topbottom_float(&table.common)
        && matches!(table.layout_page_break(), TablePageBreak::RowBreak)
        && !para.line_segs.is_empty()
        && para.control_text_positions().get(control_index).copied() == Some(0)
}

/// [hwpx-cowork] 위 host 의 행 단위 표가 쪽 끝에 행을 담는 여유 — 행 끝 + 아래 바깥 여백이 본문 끝보다 1pt(100HU) **넘게** 위여야
/// 그 행이 이 쪽에 들어간다. 한/글 2022 실측(조판 시험 45+28 사례, 2026-10-29): 마지막 행 끝이 본문 끝 X HU 앞일 때 아래 여백 57 이면
/// X ≤ 156 은 다음 쪽 · X ≥ 160 은 이 쪽, 여백 0 이면 X ≤ 100 다음 쪽 · X ≥ 130 이 쪽. 앵커 글자 크기(1pt/9pt)·칸 줄간격(110%/180%)·
/// 세로 병합과 무관했다. 경계(정확히 100)를 넘겨야 하므로 0.5HU 를 더 둔다.
pub(crate) fn synthetic_rowbreak_row_guard_px(dpi: f64) -> f64 {
    hwpunit_to_px(100, dpi) + 0.5 * dpi / 7200.0
}

// [hwpx-cowork]. 한/글 2022 noAdjust 칸 줄은 잉크 아래 1HU가 남으면
// 이월, 2HU면 수용한다. 조각 테두리의 inset과 내용 수용 예산은 다르다.
pub(crate) fn rowbreak_content_guard_px(table: &Table, dpi: f64) -> f64 {
    if rowbreak_fragment_bottom_inset_hu(table) == 0 {
        1.5 * dpi / 7200.0
    } else {
        synthetic_rowbreak_row_guard_px(dpi)
    }
}

/// [hwpx-cowork] 2026-11-11 나뉠 수 있는(HWPX CELL = `RowBreak`) 문단 기준 자리차지 표는 host 글 유무·저장 줄 유무와
/// 관계없이 위 1pt 경계를 둔다 — 통째 표의 끝도, 나뉜 칸의 쪽 끝 줄도 본문 끝보다 100HU **넘게** 위여야 이 쪽에 남는다.
/// 한/글 2022(12.0.0.3146) 숨은 COM 실측(쪽 그림 + 재저장 vertpos, `scripts/layout-probe-cellcut.mjs`, vendor/README 76):
/// 칸의 마지막 줄이 표의 마지막 줄이어도(빈 host) 줄 끝 + 칸 아래 안여백이 본문 끝 − 100HU 이하이면 앞 쪽(1201HU 남음),
/// 정확히 −100HU 이면 다음 쪽(1200HU).의 noAdjust 일반 칸은 1HU 경계를 쓴다.
/// native HWP5 저장 조판 경로에는 별도의 저장 프레임 계약이 있다.
pub(crate) fn rowbreak_page_end_guard_applies(table: &Table, native_hwp5_layout: bool) -> bool {
    !native_hwp5_layout
        && !table.common.treat_as_char
        && is_para_topbottom_float(&table.common)
        && matches!(table.layout_page_break(), TablePageBreak::RowBreak)
        // [hwpx-cowork]. 한/글 2022 단일·다행의 일반 가로 칸,
        // 안여백 0/141HU, noAdjust 입력·재저장본에서 1102/1243HU부터 수용.
        && (rowbreak_fragment_bottom_inset_hu(table) > 0
            || (table.cell_spacing == 0
                && table.cells.iter().all(|cell| {
                    cell.row_span == 1
                        && cell.text_direction == 0
                        && cell.paragraphs.iter().all(|p| p.controls.is_empty())
                })))
}

/// [hwpx-cowork] 2026-12-08 첫 줄 한/글 차례: 문단 기준 어울림(Square) 행 단위 표의 나뉜 조각 틀도 자리차지 표와 같은 쪽 끝 여유
/// (100HU, noAdjust 면 0)를 둔다 — 표 조각 하나 행 예산 b = A − 여유 − y 는 감싸기 종류·저장 줄과 무관하다.
/// 한/글 2022 개체 기록 fl_geom g7-square-tbl-right-split(Square·문단 기준·세로 1945·바깥 여백 283): 원본(저장 줄 없음)과
/// 한/글 재저장본(저장 줄 있음)이 같다 — 첫 조각 2228 + 63150 = 본문 65762 − 283 − 101. 종전 엔진은 저장 줄이 있는 어울림 표에서
/// 이 여유를 빼지 않아(`rowbreak_fragment_bounds` 의 저장 줄 갈래) 첫 조각이 본문 끝 − 바깥 여백까지 늘었다.
/// [hwpx-cowork] 2026-12-08 rel-square r2: 쪽·종이 기준 어울림 표도 같은 여유다 — 한/글 2022 실측 fl_rel(원본·재저장 같음)
/// c-page-right-split-f0·f1·left 2228 + 63150 = 65762 − 283 − 101, b-page-v47000-cell 47283 + 18095 = 65378,
/// c-page-split-noadjust 2228 + 63249(여유 0, ±2). native HWP5 저장 조판은 저장 프레임 계약을 그대로 둔다.
pub(crate) fn rowbreak_square_frame_guard_applies(table: &Table, native_hwp5_layout: bool) -> bool {
    !native_hwp5_layout
        && !table.common.treat_as_char
        && matches!(table.common.text_wrap, TextWrap::Square)
        && matches!(table.common.vert_rel_to, VertRelTo::Para | VertRelTo::Page | VertRelTo::Paper)
        && matches!(table.layout_page_break(), TablePageBreak::RowBreak)
        && rowbreak_fragment_bottom_inset_hu(table) > 0
}

/// [hwpx-cowork] 2026-12-08 rel-square r8: 나뉘는 조각의 틀이 **용지**인 표 — 종이 기준(세로 PAPER) 어울림 나뉘는 표(가로 단·종이 기준,
/// 글자처럼 아님, 나눔 켬). 쪽 기준·문단 기준 표의 틀은 본문이다. 조각 예산(`fragment/budget.rs`)·틀 여유(`rowbreak_frame.rs` 에 넘기는 틀 끝)·
/// 이어진 조각 원점·그리기 상한(`table_partial.rs`)이 이 술어 하나를 쓴다. 한/글 2022 실측 fl_rel c-paper-right-split-f0(원본·재저장 같음):
/// 첫 조각 위끝 363(용지 10283) · 높이 73519 → 아래끝 용지 83802 = 용지 84186 − 283 − 101, 이어진 조각 y −9637 = 용지 위 + 283, 높이 11481.
pub(crate) fn paper_frame_split_table(table: &Table) -> bool {
    use crate::model::shape::HorzRelTo;
    !table.common.treat_as_char
        && table.layout_text_wrap() == TextWrap::Square
        && matches!(table.common.vert_rel_to, VertRelTo::Paper)
        && matches!(table.common.horz_rel_to, HorzRelTo::Column | HorzRelTo::Paper)
        && table.layout_page_break() != TablePageBreak::None
}

/// [#7095] 본문을 통째로 담은 1×1 `RowBreak` 쪽 조각의 비끝 상자 아래 안쪽 거리 (HU).
///
/// 한/글 2020 정본에서 비끝 조각 상자 아래 = 본문 아래 − `outer_margin_bottom` − 이 값.
/// 정본 PDF 는 A4 쪽을 595×841pt 로 내 내용이 0.99895 배 축소되므로 그 척도를 걷은 뒤 쟀다:
/// 156060125 104HU · 30269 103HU(쪽 rect 척도), 위 가장자리 적합 척도로는 101HU.
/// 156060125 한 필드 돌연변이 7종(바깥 아래 여백 · 표 안 여백 · 칸 테두리 · 쪽 위/아래 여백
/// ±30000HU)에서 흔들리지 않는 상수라 이름 붙은 필드가 아니다.
pub(crate) const SINGLE_CELL_PAGE_FRAGMENT_BOTTOM_INSET_HU: i32 = 100;

/// [#8101] 이 표의 비끝 조각 상자 아래 안쪽 거리 (HU).
///
/// `noAdjust`(표 속성 bit 3) 표는 이 inset 없이 본문 아래 − `outer_margin_bottom` 에서 닫는다.
/// 한/글 2020 정본 1342000 의 쪽 끝 표 아래 괘선(쪽 척도를 걷은 값)은 `noAdjust` 표 121·170·
/// 99·49쪽이 본문 아래 − 바깥 아래 여백 −0.15·−0.14·−0.14·−0.03px, 같은 문서의 `noAdjust` 아닌
/// 표 157·213·108쪽은 그 선 − 100HU 에 ±0.12px 로 맞는다. inset 을 넣으면 `noAdjust` 표의
/// 조각마다 걸침 칸 몫이 100HU 씩 덜 소비되어 그 칸의 끝 행이 남는 몫을 한꺼번에 받는다
/// (126쪽 행 60 +490HU → 쪽 끝 한 줄이 밀려 127–145쪽 연쇄).
pub(crate) fn rowbreak_fragment_bottom_inset_hu(table: &Table) -> i32 {
    if (table.attr | table.raw_table_record_attr) & 0x08 != 0 {
        0
    } else {
        SINGLE_CELL_PAGE_FRAGMENT_BOTTOM_INSET_HU
    }
}

/// [#7095] 본문을 통째로 담은 1×1 `RowBreak` 표의 쪽 조각인가.
///
/// 이 형상에서 한/글은 조각마다 표 바깥 여백(위·아래)을 다시 연다. 저장된 쪽 프레임의
/// 비끝 조각 상자는 본문 아래에서 [`SINGLE_CELL_PAGE_FRAGMENT_BOTTOM_INSET_HU`] 만큼
/// 더 안쪽에 고정한다. 형상만으로 저장 프레임을 보장하지는 않는다. runtime 파생 줄의
/// 내용 컷은 paint에서 출처를 확인해 내용 높이를 보존한다.
/// 페이지네이터 예산(`typeset.rs`)과 렌더러 상자(`table_partial.rs`)가 같은 술어를 써야
/// 컷과 그림이 어긋나지 않는다.
///
/// 근거는 native HWP5 저장본(156060125 · 30269)이다. HWPX 계보는 조각 기하 계약이 따로
/// 있고(`hwpx_stored_layout` 계열), 넓히면 `rowbreak-problem-pages.hwpx` 16쪽에서 칸 안
/// 글상자가 꼬리말과 겹친다(PR #7098 실측).
pub(crate) fn native_single_cell_rowbreak_page_fragment(
    native_hwp5_layout: bool,
    table: &Table,
) -> bool {
    native_hwp5_layout
        && table.row_count == 1
        && table.col_count == 1
        && !table.common.treat_as_char
        && matches!(table.layout_page_break(), TablePageBreak::RowBreak)
}

/// 저장된 native RowBreak 표는 새 쪽에서 잘린 셀을 마칠 수 있다. 호스트의 양수
/// 개체 오프셋이 없어도 한컴은 바깥 위 여백을 다시 연다(86712 p28: 141HU,
/// PDF 첫 괘선 77.5px, 본문 상단 75.6px).
/// #2097에서 반증한 광범위한 빈 호스트 여백 규칙과 구분한다. 다열 격자의
/// 새 조각은 중간 행 내부 컷에서도 독립 프레임을 연다. 원본의 위 여백만
/// 0·141·282 HU로 바꾼 한컴 Print는 모두74쪽이며, 중간 행에서 이어지는
/// 조각의 위 괘선도 선언 여백에 따라 이동했다. 마지막 행인지로 바깥
/// 프레임 소유를 제한하지 않는다. 한 열의 거대 셀은 이 여백을
/// 다시 열지 않아야 PDF와 맞는다.
/// [#7418] 두 열 표도 여백을 다시 연다. 76076 p34의 첫 괘선은 77.3px(HWP
/// 2020) / 77.5px(2024), 78494 p20·p21은 77.5px이다. 모두 본문 상단
/// 75.6px에 141HU를 더한 값이다. 이전 `col_count > 2` 조건은 76076 p34가
/// 여백 없이 정렬된 것으로 잘못 판단했다.
/// [#8105] 표의 문단 기준 세로 오프셋은 첫 조각에서 소진되므로 이어지는 조각의 여백과
/// 무관하다. 1342000 구역 1 표(오프셋 5280·752HU)의 한/글 2020 이어지는 조각 윗변은
/// 26·27·28·29·31·34·55쪽 모두 본문 위 + 141HU 다(종전 `vertical_offset == 0` 조건은 여백을 빠뜨렸다).
pub(crate) fn native_multirow_rowbreak_reopens_outer_top(
    native_hwp5_layout: bool,
    table: &Table,
    is_continuation: bool,
    start_cut: &[usize],
) -> bool {
    native_hwp5_layout
        && is_continuation
        && table.row_count > 1
        && table.col_count > 1
        && !start_cut.is_empty()
        && table.outer_margin_top > 0
        && is_para_topbottom_float(&table.common)
        && matches!(table.layout_page_break(), TablePageBreak::RowBreak)
}

/// Physical bottom of a nonterminal single-cell page fragment. Callers use
/// the same column-relative boundary for row fitting and page-relative painting.
pub(crate) fn single_cell_page_fragment_bottom(table: &Table, body_bottom: f64, dpi: f64) -> f64 {
    body_bottom
        - hwpunit_to_px(i32::from(table.outer_margin_bottom), dpi)
        - hwpunit_to_px(rowbreak_fragment_bottom_inset_hu(table), dpi)
}
