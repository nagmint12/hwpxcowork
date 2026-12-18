//! 일반 행·rowspan 행의 요구 높이와 잔여 밴드 Query. 예산 수용과 상태 반영은 부모 소유다.

use super::RowBlockQuery;
use crate::model::control::Control;
use crate::renderer::layout::{table_layout::RowCutResult, LayoutEngine};
use crate::renderer::typeset::{MIN_TOP_KEEP_PX, TERMINAL_ROW_BOTTOM_SQUEEZE_TOLERANCE_PX};

pub(in crate::renderer::typeset) struct RowScanQuery<'a> {
    pub(in crate::renderer::typeset) rows: &'a RowBlockQuery<'a>,
    pub(in crate::renderer::typeset) r: usize,
    pub(in crate::renderer::typeset) cursor_row: usize,
    pub(in crate::renderer::typeset) start_cut: &'a [usize],
    pub(in crate::renderer::typeset) start_cut_is_block: bool,
    pub(in crate::renderer::typeset) start_row_height_override: Option<f64>,
}

pub(in crate::renderer::typeset) struct RowBandShape {
    pub(in crate::renderer::typeset) has_prior_rowspan_cover: bool,
    pub(in crate::renderer::typeset) row_has_nested: bool,
}

pub(in crate::renderer::typeset) struct RowBandProbe {
    pub(in crate::renderer::typeset) probe: RowCutResult,
    pub(in crate::renderer::typeset) visible_height: f64,
}

impl RowScanQuery<'_> {
    /// [hwpx-cowork] 한/글 2022에서 일반 칸의 빈 첫 문단도 한 줄을 차지한다.
    /// 빈 줄과 이웃 칸의 첫 글줄이 안 여백까지 들어가면 본문 끝을 앞 조각에
    /// 예약한다. 이웃에 병합 칸이 열리거나 닫힐 때도 일반 칸의 줄 높이는 같다.
    pub(in crate::renderer::typeset) fn reflow_first_line_band(
        &self,
        cut: &RowCutResult,
        padding: f64,
        available: f64,
        dpi: f64,
    ) -> Option<f64> {
        use crate::renderer::px_to_hwpunit;
        let rows = self.rows;
        if self.r <= self.cursor_row
            || !rows.mt.allows_row_break_split()
            || rows.table.common.treat_as_char
            || cut.end_cut.is_empty()
            || cut.end_cut.iter().any(|&units| units != 1)
            || cut.consumed_height <= 0.0
            || px_to_hwpunit(cut.consumed_height + padding, dpi) >= px_to_hwpunit(available, dpi)
        {
            return None;
        }
        let mut blank_first_line = false;
        let mut text_first_line = false;
        for cell in &rows.table.cells {
            let start = usize::from(cell.row);
            if !(start..start + usize::from(cell.row_span)).contains(&self.r) {
                continue;
            }
            if cell.text_direction != 0
                || !LayoutEngine::cell_has_plain_reflow_paragraphs(cell, false)
            {
                return None;
            }
            // 병합 칸의 수용 유닛은 별도 원장에 있다. 이미 앞쪽 행에 들어가는
            // 내용만 있는 병합 칸은 이 행에서 시작되는 일반 칸의 첫 줄을 막지 않는다.
            if start < self.r {
                if start < self.cursor_row
                    || (start == self.cursor_row && !self.start_cut.is_empty())
                {
                    return None;
                }
                let (_, _, top, bottom) = rows.layout_engine.resolve_cell_padding(cell, rows.table);
                let content = rows.layout_engine
                    .cell_units_content_height(cell, rows.table, rows.styles);
                let preceding: f64 = rows.cut_row_h[start..self.r].iter().sum();
                if content + top + bottom > preceding {
                    return None;
                }
                continue;
            }
            let first = cell.paragraphs.first()?;
            let style = rows.styles.para_styles.get(first.para_shape_id as usize)?;
            // [hwpx-cowork]·. 일반 칸 첫 유닛만 수용한 이 경로에서
            // 문단 보호·외톨이·연결은 맨 위 첫 줄을 되감지 않는다(한/글 16709/16988HU).
            if (style.keep_lines || style.keep_with_next || style.widow_orphan)
                && (cell.row_span != 1 || cell.paragraphs.iter().any(|p| !p.controls.is_empty()))
            {
                return None;
            }
            if cell.row_span == 1 {
                blank_first_line |= first.text.trim().is_empty() && cell.paragraphs.len() > 1;
                text_first_line |= !first.text.trim().is_empty();
            }
        }
        (blank_first_line && text_first_line).then_some(available)
    }

    /// [hwpx-cowork] 2026-11-25 R4B1·R4B1b: 행의 칸마다 남은 높이 `available` 로 첫 줄을 놓을 수 있는가 —
    ///
    /// 한/글 2022 는 같은 기준으로 '이 행에 들어가 칸을 쪼갤지 /
    /// 이 행 앞에서 자를지'를 정한다 — 엔진의 쪽 끝 행 갈래(선언 초과 행 #8105· 동률, 일반 행 밴드 컷
    /// #5585, 병합 행 밴드 컷 #2236, 부분 컷, 나눌 수 없는 병합 행의 빈 꼬리)가 모두 이 판단을 부른다.
    /// 이 행에서 시작하는 가로쓰기 칸만 본다 — 앞 행에서 시작한 병합 칸은 그 행에서 이미 판단했고
    /// 이 행에서는 공통 하단만 정한다. 세로쓰기 칸은 이 판단을 하지 않는다.
    /// 칸마다 시작 컷 다음 유닛 하나와 위아래 안 여백이 남은 높이에 드는지 HU 로 잰다(`row_content_fits_page_rest`,
    ///
    /// 한/글 tables20 twofirst-1381: 첫 줄 1382 > 남은 1381 이면 그 행 앞에서 자른다(엔진 컷은 그 줄을 받았다).
    pub(in crate::renderer::typeset) fn row_cells_place_first_line(
        &self,
        start_cut: &[usize],
        available: f64,
    ) -> bool {
        let RowBlockQuery {
            layout_engine,
            table,
            styles,
            ..
        } = *self.rows;
        if !(available.is_finite() && available > 0.0) {
            return false;
        }
        let first_line_fits = |cell: &crate::model::table::Cell, start: usize| {
            cell.text_direction != 0
                || start >= layout_engine.cell_unit_count(cell, table, styles)
                || layout_engine.row_content_fits_page_rest(
                    layout_engine.cell_cut_visible_height(cell, table, styles, start, start + 1),
                    available,
                )
        };
        // 이어받은 조각의 첫 행에서 시작한 병합 칸의 진행은 걸침 원장(앞 조각 높이 합 이미 그린 몫)이 따로 들고 있다.
        let spans_fresh = !(self.r == self.cursor_row && !self.start_cut.is_empty());
        // [hwpx-cowork] 행 하나 칸 조판의 첫 줄 판정도 해당 행에 속한 칸만 원래 열 차례로 검사한다.
        layout_engine.indexed_row_cut_cell_order(table, self.r)
            .into_iter()
            .enumerate()
            .all(|(slot, index)| first_line_fits(&table.cells[index], start_cut.get(slot).copied().unwrap_or(0)))
            && (!spans_fresh
                // [hwpx-cowork] 이 행에서 시작하는 걸침 칸만 첫 줄 판정에 참여한다.
                || layout_engine.cells_starting_on_row(table, self.r)
                    .filter(|cell| cell.row_span > 1)
                    .all(|cell| first_line_fits(cell, 0)))
    }

    /// 유닛 소비 완료와 실제 칸 상자의 수용을 구분한다.
    /// 밴드 컷은 내용과 안 여백이 모두 들어갈 때만 남은 물리 공간을 소유한다.
    pub(in crate::renderer::typeset) fn complete_cut_band_height(
        &self,
        end_cut: &[usize],
        available: f64,
    ) -> Option<f64> {
        let start = if self.r == self.cursor_row {
            self.start_cut
        } else {
            &[]
        };
        let occupied = self.rows.layout_engine.row_cut_content_height(
            self.rows.table,
            self.r,
            start,
            end_cut,
            self.rows.styles,
        );
        (available.is_finite() && available > 0.0 && occupied <= available).then_some(available)
    }

    /// 문단 유지 계약을 통과한 컷이 실제로 소유할 상자를 수용 전에 확정한다.
    /// 내용 높이만으로 최소 조각을 검사한 뒤 paint에서 상자를 늘리지 않는다.
    /// 반환값은 누적 예약과 부분 행 상자에 함께 전달한다.
    pub(in crate::renderer::typeset) fn plain_cut_physical_height(
        &self,
        end_cut: &[usize],
        visible_height: f64,
        available_height: f64,
        owns_minimum: bool,
        fills_page_end: bool,
    ) -> Option<f64> {
        let table = self.rows.table;
        // [hwpx-cowork] 2026-11-27 R8T11: 세로 병합 칸이 조각 끝을 걸쳐도 쪽 끝까지 채우는 것은 쪼개진 행의 선언이 내용을
        // 덮을 때(H = 선언 > 내용)뿐이다 — 쪼갠 행 몫 규칙(R8C-10 시험지 72검사): 선언 < 내용이면 첫 몫 = 첫 쪽에 든 줄까지의
        // 내용(조각 상자도 쪽 끝 − 100 보다 짧다). 한/글 2022 재저장본 merge lo 문단 앞 간격 500·1000(쪽이 문단 경계에서 끊김):
        // 첫 몫 25162·25162·27162HU, 엔진은 쪽 남은 자리 27255·25275·27255 로 채웠다. 선언 > 내용 꼴은 종전대로 채운다.
        // 쪽 나눔의 끝 행 띠(`emit.rs` span_rule)도 같은 판정으로 걸침 칸 몫까지만 준다.
        // [hwpx-cowork] 행 하나 칸 조판의 같은 행 소유자와 쪽 경계를 지나는 칸은 준비한 표 색인에서 읽는다.
        let declared_short_split_row = self.rows.layout_engine.cells_starting_on_row(table, self.r)
            .any(|cell| cell.row_span == 1)
            && !self.rows.layout_engine.row_single_cells_declared_cover_content(
                table,
                self.r,
                self.rows.mt.row_heights[self.r],
            );
        if fills_page_end
            && !declared_short_split_row
            && self.rows.layout_engine.spanning_cells(table).any(|cell| {
                crate::renderer::layout::cell_crosses_fragment_end(cell, self.r + 1, end_cut)
            })
        {
            return Some(available_height.max(visible_height));
        }
        if !owns_minimum {
            return None;
        }
        let minimum = self.rows.layout_engine.reflow_row_physical_minimum(
            table,
            self.r,
            self.rows.mt.row_heights[self.r],
            Some(end_cut),
            self.rows.styles,
        )?;
        let remaining = if self.r == self.cursor_row {
            self.start_row_height_override.unwrap_or(minimum)
        } else {
            minimum
        };
        Some(if visible_height <= available_height {
            remaining.min(available_height).max(visible_height)
        } else {
            visible_height
        })
    }

    /// 통짜/분할 경로가 내용 완결 후 같은 실제 끝 띠를 소비한다.
    /// 다른 칸의 미래 공간과 이 행에서 닫히는 원본 병합 칸을 구분한다.
    pub(in crate::renderer::typeset) fn complete_source_band_can_close(
        &self,
        row_heights: &[f64],
        row_total: f64,
        physical: f64,
    ) -> bool {
        let Self {
            rows,
            r,
            cursor_row,
            ..
        } = *self;
        // [hwpx-cowork] 현재 행을 지나 다음 행까지 이어지는 칸만 검사한다.
        let continues = rows.layout_engine.spanning_cells(rows.table).any(|cell| {
            let first = cell.row as usize;
            first <= r && first + cell.row_span as usize > r + 1
        });
        row_total <= physical + TERMINAL_ROW_BOTTOM_SQUEEZE_TOLERANCE_PX
            && (!continues
                || rows.layout_engine.stored_closing_span_content_fits(
                    rows.table,
                    r,
                    cursor_row,
                    row_heights,
                    physical,
                    rows.styles,
                ))
    }

    /// 앞 행이 실제 수용한 높이를 차감한다. 원본 측정 행과 컷용 행 높이를 합치지 않는다.
    pub(in crate::renderer::typeset) fn required_height(
        &self,
        height: f64,
        consumed: f64,
        cs_before: f64,
    ) -> f64 {
        let Self {
            rows,
            r,
            cursor_row,
            start_cut,
            start_cut_is_block,
            start_row_height_override,
        } = *self;
        let RowBlockQuery {
            layout_engine,
            mt,
            table,
            styles,
            ..
        } = *rows;
        layout_engine
            .straddle_continuation_demand(
                table,
                r,
                cursor_row,
                start_cut,
                start_cut_is_block,
                start_row_height_override,
                &mt.row_heights,
                rows.straddle_page_bands,
                styles,
                (r + 1, true),
            )
            .map_or(height, |need| {
                height.max(need.required() - consumed - cs_before)
            })
    }

    pub(in crate::renderer::typeset) fn whole_row_height(
        &self,
        row_start_cut: &[usize],
        whole_row_fit_h: &[f64],
    ) -> f64 {
        let Self { rows, r, .. } = *self;
        let RowBlockQuery {
            layout_engine,
            table,
            styles,
            ..
        } = *rows;
        if r == self.cursor_row {
            if let Some(height) = LayoutEngine::carried_span_row_physical_height(
                table,
                r,
                row_start_cut,
                self.start_cut_is_block,
                self.start_row_height_override,
            ) {
                return height;
            }
        }
        if row_start_cut.is_empty() {
            whole_row_fit_h[r]
        } else {
            // 연속분 cursor_row — 시작 컷 적용. row_cut_content_height 가
            // 셀별 (content+pad) 행 max 를 반환(분할 행이므로 cell.height
            // 강제 없음).
            let content =
                layout_engine.row_cut_content_height(table, r, row_start_cut, &[], styles);
            // The continuation cursor carries space already accepted by the
            // previous fragment, independently of its consumed content units.
            self.start_row_height_override
                .map_or(content, |physical| content.max(physical))
        }
    }

    pub(in crate::renderer::typeset) fn band_shape(&self) -> RowBandShape {
        let Self { rows, r, .. } = *self;
        let table = rows.table;
        // [hwpx-cowork] 보통 행과 병합 행이 같은 원본 색인에서 자기 몫을 읽는다.
        let has_prior_rowspan_cover = rows.layout_engine.spanning_cells(table).any(|c| {
            (c.row as usize) < r && r < c.row as usize + c.row_span as usize
        });
        let row_has_nested = rows.layout_engine.cells_starting_on_row(table, r).any(|c| {
            c.paragraphs.iter().any(|p| {
                    p.controls
                        .iter()
                        .any(|ctrl| matches!(ctrl, Control::Table(_)))
                })
        });

        RowBandShape {
            has_prior_rowspan_cover,
            row_has_nested,
        }
    }

    /// 부모의 기존 guard 안에서만 실행한다. 컷 조회와 실제 표시 높이 조회 순서를 유지한다.
    pub(in crate::renderer::typeset) fn probe_band(
        &self,
        row_start_cut: &[usize],
        rest: f64,
    ) -> RowBandProbe {
        let Self { rows, r, .. } = *self;
        let RowBlockQuery {
            layout_engine,
            table,
            styles,
            ..
        } = *rows;
        let (probe, _) =
            layout_engine.advance_row_cut_for_physical_band(table, r, row_start_cut, rest, styles);
        let visible_height =
            layout_engine.row_cut_content_height(table, r, row_start_cut, &probe.end_cut, styles);

        RowBandProbe {
            probe,
            visible_height,
        }
    }
}

pub(in crate::renderer::typeset) fn retains_blank_tail(
    probe: &RowCutResult,
    visible_height: f64,
    rest: f64,
) -> bool {
    let retained_blank_tail = (rest - visible_height).max(0.0);
    probe.fully_consumed && visible_height <= rest + 0.5 && retained_blank_tail >= MIN_TOP_KEEP_PX
}

/// [#5585] 일반 행 밴드 컷(내용과 안 여백은 남은 쪽에 다 들어가지만 선언 행 높이가 넘치는
/// 행을 쪽 경계에서 자름)을 받을 수 있는 행의 형상. rowspan 이 걸친 행은 `#2236` 밴드 컷이
/// 따로 맡고, 쪽의 첫 행은 이미 강제 배치된다(호출부 조건).
///
/// 칸 내용이 글줄 유닛만으로 이뤄진 행만 자른다. 칸 안의 그림·도형·표·수식·각주 등
/// 개체는 내용 컷(`end_cut`)에 높이가 잡히지 않아, 글줄이 다 들어가도 개체가 선언 높이를
/// 채우고 있을 수 있다 — 한글도 그런 행은 통째로 넘긴다(1220000-202100003 23쪽 13×7 표
/// 행 3: 글앞으로 그림 세 장이 선언 247.6px 를 채우고 글줄은 29.3px, 한글 41쪽 유지).
///
/// 빈 밴드는 선언 행 높이가 내용보다 클 때만 생긴다 — 측정 행 높이가 칸의 선언 높이를
/// 넘으면 그 높이는 내용이 만든 것이고 내용 컷이 그 내용을 다 담지 못한 것이므로 기존
/// 행내 분할 경로에 맡긴다.
pub(in crate::renderer::typeset) fn ordinary_band_row_shape(
    layout: &crate::renderer::layout::LayoutEngine,
    table: &crate::model::table::Table,
    row: usize,
    row_total: f64,
    dpi: f64,
) -> bool {
    // [hwpx-cowork] 전체 조판·행 창 모두 현재 행의 원본 칸만 한 번 읽는다. 판정과 물리 높이는 같다.
    let mut declared = 0.0_f64;
    for cell in layout.cells_starting_on_row(table, row) {
        if cell.row_span <= 1 {
            declared = declared.max(crate::renderer::hwpunit_to_px(cell.height as i32, dpi));
        }
        if !cell_line_units_only(cell) {
            return false;
        }
    }
    row_total <= declared + 0.5
}

/// 행의 칸들이 글줄 유닛 밖의 개체(표·도형·그림·수식·양식·각주/미주)를 품지 않는가.
fn cell_line_units_only(cell: &crate::model::table::Cell) -> bool {
    cell.paragraphs.iter()
        .flat_map(|paragraph| paragraph.controls.iter())
        .all(|control| {
            !matches!(
                control,
                Control::Table(_)
                    | Control::Shape(_)
                    | Control::Picture(_)
                    | Control::Equation(_)
                    | Control::Form(_)
                    | Control::Footnote(_)
                    | Control::Endnote(_)
                    | Control::Unknown(_)
            )
        })
}

/// 이 행이 병합 칸의 경계를 갖는다 — 병합 칸이 이 행에서 시작하거나 끝난다. 그런 칸은
/// 남은 내용을 다음 쪽에서 같은 행의 컷으로 이어야 하므로(한/글도 그 띠를 다음 쪽
/// 첫머리에 잇는다) 기존 밴드 규칙을 쓴다. 앞 행의 병합 칸 안쪽에만 있는 행이
/// «남은 높이로 끝내기» 규칙의 대상이다.
pub(in crate::renderer::typeset) fn row_bounds_a_rowspan(
    layout: &LayoutEngine,
    table: &crate::model::table::Table,
    r: usize,
) -> bool {
    // [hwpx-cowork] 행 경계의 걸침 여부는 두 행 이상을 점유한 원본 칸에서만 결정한다.
    layout.spanning_cells(table).any(|cell| {
        let first = cell.row as usize;
        let last = first + cell.row_span.max(1) as usize - 1;
        first == r || last == r
    })
}

/// 내용 상자 높이가 남은 높이를 넘지 않는다. 픽셀 미만 허용치는 없다 — 한/글은
/// 0.04px 넘치는 행도 다음 쪽으로 넘긴다(`samples/table_scattered_header_rowbreak.hwp`
/// 2쪽 끝 행 61). 부동소수 오차만 받는다.
pub(in crate::renderer::typeset) fn row_box_fits(height: f64, rest: f64) -> bool {
    height <= rest + 1e-6
}
