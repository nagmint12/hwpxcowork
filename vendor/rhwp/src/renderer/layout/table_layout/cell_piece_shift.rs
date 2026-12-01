//! [hwpx-cowork] 2026-11-28 칸 K10b: 칸 조각 세로 정렬 옮김·사용 높이 셈 — 표 조각 기록(표 조각 K10a-2)의 칸 조각을 그리기가 읽을 때 쓴다.
//!
//! 규칙: 옮김은 확정 조각의 안쪽 높이(조각 높이 − 고른 위·아래 여백)와 그 조각에 놓인 내용 높이로
//! 한 번 정하고, 글 줄·개체에 같은 값을 쓴다. 조각 높이·컷에는 더하지 않는다. 판단은 i32 HU, px 는 경계에서만.
//! 표 조각 조판(측정·배치)은 칸 세로 정렬을 쓰지 않는다 — 이 옮김을 읽지 않는다.

use super::super::super::style_resolver::ResolvedStyleSet;
use super::super::LayoutEngine;
use crate::model::table::VerticalAlign;

/// [hwpx-cowork] 2026-11-27: 규칙 — 여유(안쪽 − 사용)가 양수일 때 TOP 0·CENTER 정수 절반·BOTTOM 전부,
/// 여유가 0 이하이면 0 — 칸 조각 세로 정렬. 그 밖의 정렬 값은 엔진 모델에 없다(HWPX 세 값만 읽음).
pub(crate) fn piece_shift_hu(align: VerticalAlign, inner_hu: i32, used_hu: i32) -> i32 {
    let free = inner_hu - used_hu;
    if free <= 0 {
        return 0;
    }
    match align {
        VerticalAlign::Top => 0,
        VerticalAlign::Center => free / 2,
        VerticalAlign::Bottom => free,
    }
}

impl LayoutEngine {
    /// [hwpx-cowork] 2026-11-28 칸 K10b: 칸 조각 사용 높이의 생산자 — 표 조각 기록을 만들 때(표 조각 `records.rs cell_pieces`)
    /// 이 함수 하나로 `used_height_hu` 를 채우고 그리기는 읽기만 한다('한 번 세어 기록'). 기록이 없는 조각(행 공간이 안쪽 표인
    /// 조각·칸 안 표·편집 질의)과 기록이 줄 범위를 못 정한 칸만 그리기가 같은 함수를 부른다 — 경계 연결부, 제거 조건 = 표 조각 가 그
    /// 조각·칸도 기록(K10a-3).
    /// - 컷이 있는 칸(나뉜 행·걸친 칸): 이 조각이 그리는 줄 범위의 조판 측정(`cell_cut_lines_used_height_hu`) — 중첩 표 컷 몫이 든
    ///   조각은 칸 유닛 셈과 큰 쪽(cell-d 판정: 줄 범위는 중첩 행·이어받기 머리·꼬리를 덜 센다).
    /// - 컷이 없는 칸(통째): 칸 유닛 셈(`cell_units_used_height_hu`).
    pub(crate) fn cell_piece_used_height_hu(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        cut: Option<(usize, usize)>,
    ) -> i32 {
        match cut {
            Some((start, end)) => {
                let (lines_hu, has_nested) = self.cell_cut_lines_used_height_hu(cell, table, styles, start, end);
                if has_nested {
                    lines_hu.max(self.cell_units_used_height_hu(cell, table, styles, cut))
                } else {
                    lines_hu
                }
            }
            None => self.cell_units_used_height_hu(cell, table, styles, None),
        }
    }

    /// [hwpx-cowork] 2026-11-27  (2026-11-28 K10b 에서 그리기 `table_partial.rs` 의 조각 측정을 이리로 옮김 — 그리기
    /// 사본 없음): 나뉜 칸 조각의 사용 높이 = 이 조각이 그리는 줄 범위(`cell_line_ranges_from_cut`)의 조판 측정 — 줄마다 줄 높이 +
    /// 줄 간격, 조각의 마지막 가시 줄은 줄 높이만(뒤 조각으로 넘어가는 간격은 내용이 아니다), 문단 앞 띠·끝 문단 뒤 간격·자리차지 개체
    /// 띠, 중첩 표 컷 몫(`nested_cell_cut_content_height`)과 큰 쪽 — 조각에서 쓴 높이(조판이 그 조각에 채택한 내용 높이).
    /// n13b 회귀 판정 G1(쪽 끝 나뉜 칸 앞 조각, 한/글 2022 실측: 110쪽 r1c2 한/글 620 / 운영 615 / 칸 유닛 합 472 — 저장 줄 간격이 음수인
    /// 줄 사다리에서 유닛은 vpos 피치로 세어 끝 줄 뒤 전진을 내용에 넣었다). 이어지는 조각에서도 끝 줄 뒤 간격은 늘 빼고 상자(행 높이)는
    /// 따로 둔다 — 한/글 실측 넷이 한 식: A 5쪽 r1c3 1100, 110쪽 r1c2 2676, form-002 7쪽 T4 r20c0 28262, 112쪽 T488 r2c2.
    /// 줄 구성은 칸 유닛(`cell_units_uncached`)과 같은 폭(원 여백 — 조각 칸은 넘침 여백 줄이기를 하지 않는다)·같은 조판기
    /// (`compose_cell_unit_paragraph`)로 짠다. 창 구성에서도 같은 셈이다 — 줄 범위가 빈 문단은 셈에 들지 않는다(cell-c 판정).
    /// 반환 = (사용 높이 HU, 조각에 중첩 표 컷 몫이 있는가).
    fn cell_cut_lines_used_height_hu(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        start_unit: usize,
        end_unit: usize,
    ) -> (i32, bool) {
        let cut = Some((start_unit, end_unit));
        let ranges = self.cell_line_ranges_from_cut(cell, table, styles, start_unit, end_unit);
        let (pad_left, pad_right, _, _) = self.resolve_cell_padding(cell, table);
        let cell_w = self.paragraph_frame_width_override(cell, table).unwrap_or_else(|| {
            if cell.width < 0x8000_0000 {
                crate::renderer::hwpunit_to_px(cell.width as i32, self.dpi) * self.render_table_width_scale(table)
            } else {
                0.0
            }
        });
        let inner_width = crate::renderer::composer::cell_inner_text_width(cell_w, pad_left, pad_right, self.dpi);
        let wrap = cell.composition_line_wrap(crate::renderer::px_to_hwpunit(inner_width, self.dpi));
        let compose = |pi: usize| {
            self.compose_cell_unit_paragraph(&cell.paragraphs[pi], cell.text_direction, wrap, inner_width, styles)
        };
        // 빈 문단 판정·소유는 그리기와 같은 셈(#7032 — 저장 빈 줄 전진 또는 저장 줄 없는 빈 문단 지표가 있는 빈 문단).
        let stored_empty_line_advances = if self.direct_hwpx_cell_preserves_stored_frame(cell, table) {
            self.stored_empty_line_advances_for_cut(cell, table, styles, cut)
        } else {
            vec![None; cell.paragraphs.len()]
        };
        let empty_paragraphs: Vec<bool> = cell
            .paragraphs
            .iter()
            .enumerate()
            .map(|(index, para)| {
                cell.text_direction == 0
                    && !self.profile.get().hwp3_layout()
                    && para.text.is_empty()
                    && (stored_empty_line_advances.get(index).is_some_and(|advance| advance.is_some())
                        || super::super::paragraph_layout::empty_no_lineseg_paragraph_metrics(
                            para,
                            styles,
                            styles.para_styles.get(para.para_shape_id as usize),
                            false,
                            self.dpi,
                        )
                        .is_some())
            })
            .collect();
        let empty_owners = empty_paragraphs
            .iter()
            .any(|&empty| empty)
            .then(|| self.cell_cut_empty_paragraph_owners(cell, table, styles, start_unit, end_unit));
        let control_owned_empty_paragraph = |pi: usize| {
            empty_paragraphs[pi]
                && !empty_owners.as_ref().is_none_or(|owners| owners[pi])
                && self.cell_cut_contains_non_inline_control_units(cell, table, styles, start_unit, end_unit, pi)
        };
        let owns_empty_paragraph = |pi: usize| {
            empty_paragraphs[pi]
                && (empty_owners.as_ref().is_none_or(|owners| owners[pi]) || control_owned_empty_paragraph(pi))
        };
        let last_visible_line = ranges
            .iter()
            .enumerate()
            .rev()
            .find_map(|(pi, &(start, end))| (start < end).then_some((pi, end.saturating_sub(1))));
        let para_count = cell.paragraphs.len();
        let mut total = 0.0;
        for (pi, &(start, end)) in ranges.iter().enumerate().take(para_count) {
            let para = &cell.paragraphs[pi];
            let para_style = styles.para_styles.get(para.para_shape_id as usize);
            let is_last_para = last_visible_line.is_some_and(|(last_pi, _)| pi == last_pi);
            if empty_paragraphs[pi] {
                if owns_empty_paragraph(pi) {
                    let comp = compose(pi);
                    let lines_h =
                        self.calc_para_lines_height(&comp.lines, para, false, false, pi, para_count, para_style, styles);
                    total += if control_owned_empty_paragraph(pi) {
                        lines_h.max(self.calc_cell_wrap_objects_bottom_height(std::slice::from_ref(para), styles))
                    } else {
                        lines_h
                    };
                }
                continue;
            }
            if start >= end {
                continue;
            }
            if start == 0 {
                let spacing_before = para_style.map(|s| s.spacing_before).unwrap_or(0.0);
                total += crate::renderer::cell_paragraph_spacing::paragraph_before(para, pi, spacing_before, self.dpi)
                    .occupied_before();
            }
            let comp = compose(pi);
            let line_count = comp.lines.len();
            for li in start..end {
                // 칸 유닛은 좌우 조각의 마지막 seg 에서만 한 물리 줄을 전진한다 — 같은 저장 줄 소속을 쓴다.
                if line_count == para.line_segs.len()
                    && li + 1 < end
                    && crate::renderer::height_measurer::stored_seg_is_row_fragment(para, li + 1)
                {
                    continue;
                }
                if let Some(line) = comp.lines.get(li) {
                    let h = crate::renderer::hwpunit_to_px(line.line_height, self.dpi);
                    total += if last_visible_line == Some((pi, li)) {
                        h
                    } else {
                        h + crate::renderer::hwpunit_to_px(line.line_spacing, self.dpi)
                    };
                }
            }
            if end == line_count && !is_last_para {
                total += para_style.map(|s| s.spacing_after).unwrap_or(0.0);
            }
            total += self.paragraph_cell_non_inline_controls_flow_height(&para.controls);
        }
        let nested_cut_height = self.nested_cell_cut_content_height(cell, table, styles, start_unit, end_unit);
        (
            crate::renderer::px_to_hwpunit(total.max(nested_cut_height).max(0.0), self.dpi),
            nested_cut_height > 0.0,
        )
    }

    /// [hwpx-cowork] 2026-11-27: 규칙 — 조각 사용 높이 = 이 조각이 수용한 칸 유닛 [시작, 끝) 의 높이 합에서
    /// 끝 유닛 뒤 다음 줄 간격을 뺀 값(마지막 줄 아래 간격은 내용이 아니다) — 조각에서 쓴 높이/글 밴드 높이.
    /// 유닛은 쪽 나눔이 컷을 정할 때 쓴 같은 측정 단위다(그리기에서 줄을 다시 구성하지 않는다).
    fn cell_units_used_height_hu(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        cut: Option<(usize, usize)>,
    ) -> i32 {
        // [hwpx-cowork] 2026-11-28 칸 K10b2: 끝 유닛 뒤 줄 간격은 칸 유닛 생산자가 적는다(`cut.rs trailing_spacing_follows_line` —
        // 글 속 부호·글자처럼 수식 문단도). 예전 이 자리의 '끝 간격 다시 빼기'(하이퍼링크 문단 — n13 판정)는 생산자로 옮겨 지웠다.
        let units = self.cell_units(cell, table, styles);
        units_used_height_hu(&units, cut, self.dpi)
    }
}

/// [hwpx-cowork] 2026-11-27: 위 규칙의 유닛 셈 — 칸 사본(행 범위로 잘라 낸 문단 조각)처럼 유닛 기억에 넣지 않는
/// 칸도 같은 셈을 쓴다 — 조각에서 쓴 높이.
pub(super) fn units_used_height_hu(units: &[super::CellUnit], cut: Option<(usize, usize)>, dpi: f64) -> i32 {
    let (start, end) = cut.unwrap_or((0, units.len()));
    let (start, end) = (start.min(units.len()), end.min(units.len()));
    if start >= end {
        return 0;
    }
    let px = units[start..end].iter().map(|unit| unit.height).sum::<f64>()
        - units[end - 1].following_line_advance;
    crate::renderer::px_to_hwpunit(px.max(0.0), dpi)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shift_follows_free_space_only() {
        // cell-align-odd(probe_objects_cell_s2): 안쪽 4719·사용 1100 → 가운데 1809, 아래 3619.
        assert_eq!(piece_shift_hu(VerticalAlign::Top, 4719, 1100), 0);
        assert_eq!(piece_shift_hu(VerticalAlign::Center, 4719, 1100), 1809);
        assert_eq!(piece_shift_hu(VerticalAlign::Bottom, 4719, 1100), 3619);
        // 여유 1·0·음수(cell-align-free-1, cell-window-empty).
        assert_eq!(piece_shift_hu(VerticalAlign::Center, 1101, 1100), 0);
        assert_eq!(piece_shift_hu(VerticalAlign::Bottom, 1101, 1100), 1);
        assert_eq!(piece_shift_hu(VerticalAlign::Bottom, 1100, 1100), 0);
        assert_eq!(piece_shift_hu(VerticalAlign::Center, 900, 1100), 0);
    }
}
