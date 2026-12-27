//! 콘텐츠 높이 측정 모듈
//!
//! 페이지네이션 전에 각 콘텐츠의 실제 렌더링 높이를 측정한다.
//! LayoutEngine과 동일한 계산 로직을 사용하여 정확한 높이를 산출한다.

mod table_wrapper;
pub(crate) use table_wrapper::{
    sole_nested_table_in_paragraph, unrestricted_wrapper_frame,
    wrapper_owns_paint_or_horizontal_frame, TableWrapperVerticalFrame,
};

use super::float_placement::signed_hwpunit;
use super::style_resolver::ResolvedStyleSet;
use super::DEFAULT_DPI;
use crate::model::control::Control;
use crate::model::paragraph::Paragraph;
use crate::model::shape::{
    CommonObjAttr, HorzAlign, HorzRelTo,
};
use crate::model::table::{Table, TablePageBreak};

/// 가운데/아래 정렬과 별도의 최소 높이를 소유한 셀은 투명 래퍼가 아니다.
/// 이 경우 측정과 배치 모두 외곽 셀을 보존하고 일반 셀의 실제 정렬을 소비한다.
pub(crate) fn single_table_wrapper_has_vertical_alignment_space(
    table: &Table,
    nested: &Table,
) -> bool {
    let [cell] = table.cells.as_slice() else {
        return false;
    };
    if cell.vertical_align == crate::model::table::VerticalAlign::Top {
        return false;
    }
    let padding = cell.effective_padding(&table.padding);
    let content_height = i64::from(signed_hwpunit(nested.common.height).max(0))
        + i64::from(nested.outer_margin_top.max(0))
        + i64::from(nested.outer_margin_bottom.max(0))
        + i64::from(padding.top.max(0))
        + i64::from(padding.bottom.max(0));
    i64::from(signed_hwpunit(cell.height)) > content_height
}

pub(crate) fn transparent_table_wrapper_child<'a>(
    table: &'a Table,
    styles: &ResolvedStyleSet,
) -> Option<&'a Table> {
    if wrapper_owns_paint_or_horizontal_frame(table, styles)
        || table_wrapper::wrapper_owns_row_fragment_frame(table, styles)
    {
        return None;
    }
    let [cell] = table.cells.as_slice() else {
        return None;
    };
    let [para] = cell.paragraphs.as_slice() else {
        return None;
    };
    if table.row_count != 1
        || table.col_count != 1
        || para
            .text
            .chars()
            .any(|ch| !ch.is_whitespace() && ch != '\r' && ch != '\n')
    {
        return None;
    }
    let nested = sole_nested_table_in_paragraph(para)?;
    if unrestricted_wrapper_frame(table, nested, DEFAULT_DPI).is_none()
        && single_table_wrapper_has_vertical_alignment_space(table, nested)
    {
        return None;
    }
    Some(nested)
}

/// Whole placement keeps the unwrapped row metrics intact and folds each
/// enclosing frame around them. Split placement continues to own row cuts.
pub(crate) fn unwrapped_table_whole_height(
    table: &Table,
    measured: f64,
    dpi: f64,
    styles: &ResolvedStyleSet,
) -> f64 {
    let Some(nested) = transparent_table_wrapper_child(table, styles) else {
        return measured;
    };
    TableWrapperVerticalFrame::new(table, nested, dpi, true)
        .height(unwrapped_table_whole_height(nested, measured, dpi, styles))
}

/// treat_as_char 표가 인라인(텍스트와 나란히)인지 판별
///
/// 인라인 조건:
/// 1. 텍스트가 있으면 → 표 너비가 줄 너비의 90% 미만
/// 2. 텍스트가 없어도 → 같은 문단에 TAC 표가 2개 이상이고 합산 너비가 줄 너비 이내
pub fn is_tac_table_inline(
    table: &Table,
    seg_width: i32,
    text: &str,
    controls: &[Control],
) -> bool {
    // [#5785] 판정 폭은 **선언 폭**을 우선한다. `get_column_widths()` 는 전역
    // 그리드의 col_span==1 셀 max 합이라, 행마다 열 구획이 다른 표(#5697,
    // 3049001 약장)에서 12,872 vs 17,299HU 로 표마다 흔들렸다 — 과소합산된
    // 표만 90% 문턱을 우연히 통과해 인라인이 되고, 그 인라인 흐름이 이웃
    // 셀의 폴백 기준 x 를 +22~27px 오염시켰다(약장 2·5·11). 선언 폭이 없는
    // 합성 표만 colsum 폴백.
    let tac_width = |t: &Table| -> u32 { t.flow_width_hu() };
    let table_width: u32 = tac_width(table);

    if !text.is_empty() {
        return (table_width as i32) < (seg_width as f64 * 0.9) as i32;
    }

    // 텍스트 없는 문단: 나란히 놓일 TAC 개체들의 합산 너비가 줄 너비 이내이면 인라인.
    //
    // [#6754] 종전에는 **표만** 셌다. 그래서 `TAC 그림 + TAC 표` 문단에서 표가 하나뿐이라
    // `len() >= 2` 를 못 넘고 블록으로 떨어져, 표가 그림 **옆이 아니라 아래**에 놓였다
    // (156585314 3쪽: 그림 9302HU + 표 38274HU = 47576 ≤ 줄폭 48188 인데 세로로 쌓여
    // +147.9px, 그 아래 전부가 밀려 마지막 표의 캡션 행이 용지 밖으로 나가 19자 소실).
    // 저장 사다리도 둘을 **같은 vpos**(9237)에 적어 나란히임을 증언한다.
    //
    // 그림·도형도 같은 줄을 나눠 쓰므로 폭 합산에 함께 넣는다. 대상이 둘 이상일 때만
    // 보는 것은 종전과 같다 — 하나뿐인 표는 위 90% 규칙(텍스트 있는 문단)이나
    // `is_tac_table_inline_in_para` 의 다른 증거가 판단한다.
    let tac_widths: Vec<u32> = controls
        .iter()
        .filter_map(|c| match c {
            Control::Table(t) if t.common.treat_as_char => Some(tac_width(t)),
            // 그림·도형은 저장 프레임 폭과 요소 표시 폭 중 **큰 값**을 쓴다
            // (`ShapeObject::flow_height_hu` 의 가로 짝).
            // [hwpx-cowork] 2026-11-04 폭도 `layout_size_hu` 한 곳에서(HWPX 는 sz 만).
            Control::Picture(p) if p.common.treat_as_char => {
                Some(crate::model::shape::layout_size_hu(&p.common, &p.shape_attr).0.max(0) as u32)
            }
            Control::Shape(sh) if sh.common().treat_as_char => {
                Some(crate::model::shape::layout_size_hu(sh.common(), sh.shape_attr()).0.max(0) as u32)
            }
            _ => None,
        })
        .collect();

    if tac_widths.len() >= 2 {
        let total_width: u32 = tac_widths.iter().sum();
        return (total_width as i32) <= seg_width;
    }

    false
}

/// treat_as_char 표가 문단 문맥에서 인라인인지 판별
///
/// 앵커 양쪽에 실제 텍스트(Letter/Number 가시 글자)가 있으면 텍스트 순서를
/// 보존하기 위해 인라인으로 판정하고, 그 외에는 [`is_tac_table_inline`] 규칙을
/// 따른다. HWP TAC 필러(U+F081C 등 PUA)·공백·오브젝트마커만 있는 문단
/// (예: 복학원서.hwp pi=16)은 실제 텍스트가 아니므로 여기서 제외된다.
pub fn is_tac_table_inline_in_para(table: &Table, seg_width: i32, para: &Paragraph) -> bool {
    // [hwpx-cowork] 2026-12-26 새 길이 문단째 맡은 표는 폭과 상관없이 글자 하나다 — 어느 줄에 앉는지는 줄이 정한다.
    if table.seat.get().is_some() && crate::renderer::list_layout::rows_hold_tables(para) {
        return true;
    }
    tac_table_flows_with_text(table, seg_width, para)
}

/// [`is_tac_table_inline_in_para`] 의 옛 물음 — 폭과 저장 줄로만 정한다.
pub(crate) fn tac_table_flows_with_text(table: &Table, seg_width: i32, para: &Paragraph) -> bool {
    let chars: Vec<char> = para.text.chars().collect();
    let control_positions = para.control_text_positions();
    let has_middle_anchor = para
        .controls
        .iter()
        .enumerate()
        .any(|(control_index, control)| {
            matches!(control, Control::Table(candidate) if std::ptr::eq(candidate.as_ref(), table))
                && control_positions
                    .get(control_index)
                    .is_some_and(|&position| {
                        chars
                            .get(..position)
                            .is_some_and(|before| before.iter().any(|ch| ch.is_alphanumeric()))
                            && chars
                                .get(position..)
                                .is_some_and(|after| after.iter().any(|ch| ch.is_alphanumeric()))
                    })
        });
    if has_middle_anchor {
        return true;
    }

    // [#2322] 저장 LINE_SEG 가 이 표를 자기 줄(후행 줄, 높이 = 표높이+outer 여백)
    // 로 인코딩한 **전면급(≥30000HU≈417px)** 표는 인라인이 아니다 — 텍스트-host
    // 전면 서식 표(예: 20862337 851px/866px TAC 표 2장)가 폭 기준으로 인라인
    // 오판되어 텍스트 경로에서 문단 전체가 한 줄(1789px)로 합성, 쪽 분할이
    // 불가능해지던 결함. 소형 TAC 표는 높이 우연 일치로 오발동할 수 있어
    // (sample16 pi=394 30px 1×1 표 — 64쪽 핀 회귀) 전면급으로 한정한다.
    const FULL_PAGE_SCALE_TABLE_HU: i64 = 30_000;
    let tbl_line_h = table.seat_height() as i64
        + table.outer_margin_top as i64
        + table.outer_margin_bottom as i64;
    let own_line_evidence = tbl_line_h >= FULL_PAGE_SCALE_TABLE_HU
        && para.line_segs.len() >= 2
        && para
            .line_segs
            .iter()
            .skip(1)
            .any(|ls| (ls.line_height as i64 - tbl_line_h).abs() <= 75);
    if own_line_evidence {
        return false;
    }

    is_tac_table_inline(table, seg_width, &para.text, &para.controls)
}


/// 표의 측정된 높이 정보
#[derive(Debug, Clone)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub struct MeasuredTable {
    /// 문단 인덱스
    pub para_index: usize,
    /// 컨트롤 인덱스
    pub control_index: usize,
    /// 측정한 행의 소유 표까지 펼친 투명 래퍼 수. 분할기는 이 확정 결과를 소비한다.
    pub unwrapped_table_depth: usize,
    /// 총 높이 (px, 캡션 포함)
    pub total_height: f64,
    /// 행별 높이 목록 (px)
    pub row_heights: Vec<f64>,
    /// 원본 예약과 독립된 완료 셀의 테두리 행 높이. 부분 컷은 원본 예약을 소비한다.
    pub row_frame_heights: Option<Vec<f64>>,
    /// [편집 세션] 로드 시점(비편집) 측정의 행 배분 — 편집 재측정의 행별 하한 기준.
    /// 직전 측정이 아니라 이 값을 하한으로 써야 undo/삭제로 내용이 줄었을 때
    /// 행이 로드 배분까지 되돌아온다. 비편집 측정은 None(자기 자신이 기준).
    pub baseline_row_heights: Option<Vec<f64>>,
    /// 조각이 실제 수용한 물리 행 상자의 소유 범위. 원본 전체 측정은 비어 있다.
    pub fragment_block_frames: Vec<(usize, usize)>,
    /// 캡션 높이 (px)
    pub caption_height: f64,
    /// 셀 간격 (px)
    pub cell_spacing: f64,
    /// 누적 행 높이 (cell_spacing 포함). len = row_heights.len() + 1
    /// cumulative_heights[0] = 0, cumulative_heights[i+1] = cumulative_heights[i] + row_heights[i] + cs_i
    /// cs_i = cell_spacing if i > 0, else 0
    pub cumulative_heights: Vec<f64>,
    /// 제목행 반복 여부
    pub repeat_header: bool,
    /// 행0에 제목 셀(is_header)이 있는지 여부
    pub has_header_cells: bool,
    /// 셀별 줄 단위 측정 데이터 (page_break == CellBreak일 때만 채움)
    pub cells: Vec<MeasuredCell>,
    /// 표 쪽 나눔 설정
    pub page_break: TablePageBreak,
    /// 각 행이 속한 rowspan 묶음 블록의 시작 행 (Task #398).
    /// 단일 행 블록(rowspan=1만 포함)이면 row_block_start[r] == r.
    /// 길이는 row_heights.len()와 동일. 빈 vec이면 모든 행이 단일 블록으로 간주.
    pub row_block_start: Vec<usize>,
    /// 각 행이 속한 rowspan 묶음 블록의 종료 행 (exclusive, Task #398).
    /// 단일 행 블록이면 row_block_end[r] == r + 1.
    pub row_block_end: Vec<usize>,
    /// [hwpx-cowork] 2026-12-27 줄에 앉는 표인가, 띠인가, 자유인가. 측정할 때 한 번 정한다.
    pub seating: super::list_layout::Seating,
    /// 높이 한도 없이 짠 기록.
    pub whole: Option<std::sync::Arc<super::list_layout::WholeTable>>,
    /// 새 길 표의 바뀌지 않는 입력. 작업자에게서 받은 측정에는 없으므로 쓸 때 다시 만든다.
    #[serde(skip)]
    pub spec: Option<std::sync::Arc<super::list_layout::TableSpec>>,
}
crate::storage::clone_fields!(MeasuredTable, {para_index, control_index, unwrapped_table_depth, total_height, row_heights, row_frame_heights, baseline_row_heights, fragment_block_frames, caption_height, cell_spacing, cumulative_heights, repeat_header, has_header_cells, cells, page_break, row_block_start, row_block_end, seating, whole, spec});

/// 셀의 줄 단위 측정 정보 (행 내부 분할용)
#[derive(Debug, Clone)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub struct MeasuredCell {
    /// 행 인덱스
    pub row: usize,
    /// 열 인덱스
    pub col: usize,
    /// 행 병합 수
    pub row_span: usize,
    /// 상단 패딩 (px)
    pub padding_top: f64,
    /// 하단 패딩 (px)
    pub padding_bottom: f64,
    /// 측정한 셀의 열 폭과 좌우 패딩으로 확정한 본문 폭(px).
    pub content_width: f64,
    /// 전체 줄별 높이 (모든 문단의 줄을 평탄화, px).
    /// 각 값 = line_height + line_spacing. 마지막 줄은 line_spacing 제외.
    pub line_heights: Vec<f64>,
    /// 총 콘텐츠 높이 (line_heights의 합, px)
    pub total_content_height: f64,
    /// 문단별 줄 수 (평탄화된 인덱스를 문단/줄로 역매핑용)
    pub para_line_counts: Vec<usize>,
    /// 셀 내 중첩 표 포함 여부
    pub has_nested_table: bool,
    /// [Task #1073] 셀이 분할 가능한 단일 중첩 표(텍스트 없는 문단 + 2행 이상)를 가지면
    /// 그 표의 행 수 또는 현재 재조판 프레임이 발행한 중첩 분할 줄 수다.
    /// 아니면0. `is_row_splittable`가 실제 셀 유닛 컷의 시도 가능성을 판정한다.
    pub nested_split_row_count: usize,
}
crate::storage::clone_fields!(MeasuredCell, {row, col, row_span, padding_top, padding_bottom, content_width, line_heights, total_content_height, para_line_counts, has_nested_table, nested_split_row_count});

/// 구역의 본문 표마다의 크기와 기록([`MeasuredSection::of`]). 문단의 높이는 쪽 나눔이 줄을 놓으며 스스로 안다.
#[derive(Debug, Clone, Default)]
pub struct MeasuredSection {
    /// 잰 때의 본문 문단 수 — 표의 문단 번호가 지금 구역과 맞는지 이 수로 견준다.
    pub paragraphs: usize,
    pub tables: Vec<MeasuredTable>,
}
crate::storage::clone_fields!(MeasuredSection, {paragraphs, tables});

// 시험: 안쪽 표까지 실제로 잰 횟수와, 기억을 끄고 재는 스위치.
#[cfg(test)]
thread_local! {
    static TABLE_FRAME_MEASURES: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
    static NESTED_MEASURES_OFF: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// 개체 띠의 가로 구간과 높이 셈을 모은 이름.
pub struct HeightMeasurer;
/// [hwpx-cowork] 2026-11-19: 측정이 문단마다 하는 프레임 재구성(`recompose_stored_lines_in_frame`) 결과의 기억 —
/// 쪽 나무와 함께 쓰는 `composer::frame_memo` 의 것이다. 서식을 적용하거나 쪽을 나누면 구역의 모든 문단을 다시 재는데
/// (`measure_section_incremental`), 바뀌지 않은 문단은 줄을 다시 짜지 않는다. 줄 높이를 정하는 나머지 계산은
/// 기억하지 않고 늘 지금 문단으로 다시 한다.
pub(crate) use super::composer::frame_memo::FrameMemo as MeasureFrameMemo;

/// [#6299] 이 저장 seg 가 **앞 줄의 가로 조각**인가 — 같은 물리 줄의 오른쪽 조각.
///
/// 어울림(SQUARE) 개체를 낀 문단의 글줄은 개체 좌·우로 쪼개지고, 한글은 그 짝을
/// **같은 `vertical_pos`** 로 적어 둔다. 조각마다 줄 높이를 더하면 문단이 조각 수만큼
/// 부푼다 — 156518878 1쪽 머리글 칸은 seg 6개(물리 줄 3개)라 content 가 68.3px 대신
/// 136.5px 이 됐고, 칸이 `vertAlign=CENTER` 라 내용이 27.9pt 아래로 내려와 다음 행과
/// 겹쳤다.
///
/// **⚠ 판별은 `column_start` 가 함께 달라야 한다.** 같은 `vertical_pos` 쌍에는 세 가지
/// 뜻이 있고(좌우분할 · 쪽 리셋 · 중복), **이중 계상이 실제로 드러나는 것은 좌우분할
/// 하나뿐**이다. cs·sw 가 같은 쌍(쪽 리셋·중복)은 렌더 결함이 0 이라 건드리면 안 된다
/// — 10k 모집단 실측에서 확인된 구분이다.
/// bit31 행도 FIRST..LAST·비중첩 수평 구간이 물리 행 소유를 입증하면 같은 전진을 공유한다.
pub(crate) fn stored_seg_is_row_fragment(para: &Paragraph, idx: usize) -> bool {
    let segs = &para.line_segs;
    if idx == 0 || idx >= segs.len() {
        return false;
    }
    let (cur, prev) = (&segs[idx], &segs[idx - 1]);
    cur.vertical_pos == prev.vertical_pos
        && cur.column_start != prev.column_start
        && ((!cur.is_built()
            && !prev.is_built())
            || crate::renderer::stored_line_ladder::has_declared_fragment_boundary(para, idx))
}

impl HeightMeasurer {
    /// 개체의 가로 점유 구간과 흐름 높이. 기준(`horz_rel_to`)이 다르면 원점이 달라
    /// 좌표를 직접 비교할 수 없으므로 겹친다고 본다(종전 합산과 같은 보수적 결과).
    pub(crate) fn object_horizontal_band(
        common: &CommonObjAttr,
        reference_width: i64,
        height: f64,
    ) -> (i64, i64, f64) {
        if !matches!(common.horz_rel_to, HorzRelTo::Column | HorzRelTo::Para) {
            return (i64::MIN / 4, i64::MAX / 4, height);
        }
        let width = i64::from(common.width as i32).max(0);
        let offset = i64::from(common.horizontal_offset as i32);
        let visible_left = match crate::renderer::float_placement::effective_horz_align(common.horz_align) {
            HorzAlign::Left | HorzAlign::Inside => offset,
            HorzAlign::Center => (reference_width - width).max(0) / 2 + offset,
            HorzAlign::Right | HorzAlign::Outside => (reference_width - width).max(0) - offset,
        };
        let left = visible_left - i64::from(common.margin.left as i32);
        let right = visible_left + width + i64::from(common.margin.right as i32);
        (left, right, height)
    }

    /// [hwpx-cowork] 2026-12-22 ups093b: 한 문단의 띠 개체들을 문서 차례로 제 세로 오프셋에 놓고, 앞 개체와 가로·세로로 겹치면 그 아래로
    /// 민다. `bands` = (왼, 오른, 위 = 오프셋, 아래 = 오프셋 + 차지 높이). 오프셋이 모두 0 이면 종전 쌓기와 같다. 종전 셈은
    /// 오프셋까지 모두 더해, 서로 다른 높이에 놓인 그림 넷의 칸이 두 배로 컸다(한/글 2022 issue9038 문단 251 행 4: 안쪽 칸 19890,
    /// 종전 42743).
    pub(crate) fn placed_band_height(bands: &[(i64, i64, f64, f64)]) -> f64 {
        let mut placed: Vec<(i64, i64, f64, f64)> = Vec::with_capacity(bands.len());
        let mut bottom = 0.0f64;
        for &(left, right, top, end) in bands {
            let height = (end - top).max(0.0);
            let mut y = top;
            while let Some(below) = placed
                .iter()
                .filter(|(l, r, t, b)| left < *r && *l < right && y + 0.01 < *b && *t < y + height - 0.01)
                .map(|band| band.3)
                .reduce(f64::max)
            {
                y = below;
            }
            bottom = bottom.max(y + height);
            placed.push((left, right, y, y + height));
        }
        bottom
    }

}

pub(crate) fn compute_row_blocks_with_storage<S: crate::storage::Storage>(
    table: &crate::model::table::Table,
    row_count: usize,
    storage: &S,
) -> Result<(Vec<usize>, Vec<usize>), S::Error> {
    if row_count == 0 {
        return Ok((Vec::new(), Vec::new()));
    }
    let mut start: Vec<usize> = storage.collect(0..row_count)?;
    let mut end: Vec<usize> = storage.collect(1..=row_count)?;
    // 1단계: rowspan>1 셀로 블록 확장
    for cell in &table.cells {
        let r0 = cell.row as usize;
        let rs = (cell.row_span as usize).max(1);
        if r0 >= row_count {
            continue;
        }
        let r1 = (r0 + rs).min(row_count);
        for r in r0..r1 {
            if start[r] > r0 {
                start[r] = r0;
            }
            if end[r] < r1 {
                end[r] = r1;
            }
        }
    }
    // 2단계: 전이 폐포 (겹치는 블록 통합)
    loop {
        let mut changed = false;
        for r in 0..row_count {
            let s = start[r];
            let e = end[r];
            // 같은 블록 내 모든 행의 start 최소값, end 최대값으로 평탄화
            let mut new_s = s;
            let mut new_e = e;
            for r2 in s..e {
                if start[r2] < new_s {
                    new_s = start[r2];
                }
                if end[r2] > new_e {
                    new_e = end[r2];
                }
            }
            if new_s != s || new_e != e {
                start[r] = new_s;
                end[r] = new_e;
                changed = true;
            }
        }
        if !changed {
            break;
        }
    }
    // 3단계: 같은 블록 내 모든 행이 동일 (start, end) 가지도록 정규화
    let mut r = 0;
    while r < row_count {
        let s = start[r];
        let e = end[r];
        for r2 in s..e {
            start[r2] = s;
            end[r2] = e;
        }
        r = e;
    }
    Ok((start, end))
}

impl MeasuredSection {
    /// 문단 내 표의 측정 정보 전체를 조회한다.
    pub fn get_measured_table(
        &self,
        para_index: usize,
        control_index: usize,
    ) -> Option<&MeasuredTable> {
        self.tables
            .iter()
            .find(|t| t.para_index == para_index && t.control_index == control_index)
    }

    /// 문단 삽입 시 인덱스 조정 (전체 재측정 회피).
    /// 이후 표의 para_index를 +1.
    pub fn shift_for_insert(&mut self, insert_at: usize) {
        // 표 para_index 조정
        for table in &mut self.tables {
            if table.para_index >= insert_at {
                table.para_index += 1;
            }
        }
        self.paragraphs += 1;
    }

    /// 문단 삭제 시 인덱스 조정 (전체 재측정 회피).
    /// 그 문단의 표를 빼고, 이후 표의 para_index를 -1.
    pub fn shift_for_remove(&mut self, remove_at: usize) {
        // 삭제된 문단의 표 측정값 제거
        self.tables.retain(|t| t.para_index != remove_at);
        // 표 para_index 조정
        for table in &mut self.tables {
            if table.para_index > remove_at {
                table.para_index -= 1;
            }
        }
        self.paragraphs = self.paragraphs.saturating_sub(1);
    }
}

#[cfg(test)]
#[path = "../../tests/cases/nested_table_measurement_owner.rs"]
mod nested_table_measurement_owner_tests;

#[cfg(test)]
mod tests {
    use crate::renderer::composer::ComposedParagraph;
    use super::*;
    use crate::model::paragraph::{LineSeg, Paragraph};
    use crate::model::table::{Cell, Table};

    fn wide_tac_table(width: u32) -> Box<Table> {
        Box::new(Table {
            common: CommonObjAttr {
                treat_as_char: true,
                width,
                ..Default::default()
            },
            row_count: 1,
            col_count: 1,
            cells: vec![Cell {
                row_span: 1,
                col_span: 1,
                width,
                ..Default::default()
            }],
            ..Default::default()
        })
    }

    #[test]
    fn wide_tac_table_stays_block_at_text_boundaries() {
        let leading = Paragraph {
            text: "abc".to_string(),
            char_offsets: vec![8, 9, 10],
            controls: vec![Control::Table(wide_tac_table(950))],
            ..Default::default()
        };
        let Control::Table(leading_table) = &leading.controls[0] else {
            unreachable!()
        };
        assert!(!is_tac_table_inline_in_para(leading_table, 1000, &leading));

        let trailing = Paragraph {
            text: "abc".to_string(),
            char_offsets: vec![0, 1, 2],
            controls: vec![Control::Table(wide_tac_table(950))],
            ..Default::default()
        };
        let Control::Table(trailing_table) = &trailing.controls[0] else {
            unreachable!()
        };
        assert!(!is_tac_table_inline_in_para(
            trailing_table,
            1000,
            &trailing
        ));
    }

    #[test]
    fn wide_tac_table_uses_unicode_middle_anchor_for_only_that_table() {
        let para = Paragraph {
            text: "A🎉B".to_string(),
            // A(1 UTF-16) + 🎉(2 UTF-16) + control gap(8) + B.
            char_offsets: vec![0, 1, 11],
            controls: vec![
                Control::Table(wide_tac_table(950)),
                Control::Table(wide_tac_table(950)),
            ],
            ..Default::default()
        };
        assert_eq!(para.control_text_positions(), [2, 3]);

        let Control::Table(middle_table) = &para.controls[0] else {
            unreachable!()
        };
        let Control::Table(trailing_table) = &para.controls[1] else {
            unreachable!()
        };
        assert!(is_tac_table_inline_in_para(middle_table, 1000, &para));
        assert!(!is_tac_table_inline_in_para(trailing_table, 1000, &para));
    }

    // ─────────────────────────────────────────────────────────────────────
    // Task #398: rowspan 묶음 블록 테스트
    // ─────────────────────────────────────────────────────────────────────

    fn make_table_with_cells(
        row_count: u16,
        col_count: u16,
        cells: Vec<crate::model::table::Cell>,
    ) -> crate::model::table::Table {
        crate::model::table::Table {
            row_count,
            col_count,
            cells,
            ..Default::default()
        }
    }

    fn cell_rs(row: u16, col: u16, row_span: u16) -> crate::model::table::Cell {
        crate::model::table::Cell {
            row,
            col,
            row_span,
            col_span: 1,
            ..Default::default()
        }
    }

}
