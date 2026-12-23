//! 셀의 단 설정 메타데이터와 실제 줄·개체 점유를 구분한다.

use crate::model::paragraph::Paragraph;

impl super::LayoutEngine {
    // [hwpx-cowork]. 한/글 2022 각주·글상자의 빈 표 문단에서
    // 기록 1/20000HU 모두 실제 3행을 쓴다. 여백 283×2면 줄 높이 9566HU.
    pub(in crate::renderer::layout) fn sole_fresh_nested_inline_table(
        para: &Paragraph,
    ) -> Option<&crate::model::table::Table> {
        let [crate::model::control::Control::Table(table)] = para.controls.as_slice() else {
            return None;
        };
        (para.text.is_empty()
            && crate::renderer::para_has_no_stored_line_segs(para)
            && table.common.hwpx_size_rule
            && table.common.treat_as_char
            && !table.common.size_protect
            && table.caption.is_none()
            && crate::renderer::composer::table_cells_have_no_stored_lines(table)
            && table.cells.iter().all(|cell| {
                    cell.text_direction == 0 && cell.row_span == 1 && cell.col_span == 1
                    && cell.paragraphs.iter().all(|p| p.controls.is_empty())
            }))
        .then_some(table)
    }

    pub(in crate::renderer::layout) fn plain_cell_keep_cut(
        &self,
        table: &crate::model::table::Table,
        cell: &crate::model::table::Cell,
        units: &[super::CellUnit],
        start: usize,
        end: usize,
        styles: &crate::renderer::style_resolver::ResolvedStyleSet,
    ) -> Option<usize> {
        // [hwpx-cowork]·. 한/글 2022, 저장 줄 없는 가로쓰기 일반 칸의
        // 첫 조각. 보호한 3줄 문단은 맨 위면 1+2, 한 줄 뒤면 0+3이었다.
        if start != 0
            || end == 0
            || end >= units.len()
            || cell.row_span != 1
            || cell.text_direction != 0
            || table.common.treat_as_char
            || !self.profile.get().hwpx_container()
            || table.layout_page_break() != crate::model::table::TablePageBreak::RowBreak
        {
            return None;
        }
        let para = units[end - 1].para_idx;
        let style_of = |p: usize| {
            styles.para_styles.get(cell.paragraphs.get(p)?.para_shape_id as usize)
        };
        let style = style_of(para)?;
        if !style.keep_lines && !style.widow_orphan && !style.keep_with_next {
            return Some(end);
        }
        if cell.paragraphs.iter().any(|p| !p.controls.is_empty()) {
            return None;
        }
        let mut cut = end;
        if units[end - 1].continues_same_paragraph(&units[end]) {
            let first = units.partition_point(|u| u.para_idx < para);
            let after = units.partition_point(|u| u.para_idx <= para);
            if first > start
                && (style.keep_lines || (style.widow_orphan && (after - first <= 3 || end == first + 1)))
            {
                cut = first;
            } else if style.widow_orphan && after - first > 3 && after == end + 1 {
                // [hwpx-cowork]. 한/글 2022 외톨이 5줄은 4+1 대신 3+2다.
                cut -= 1;
            } else {
                return Some(end);
            }
        }
        if units[cut - 1].para_idx != units[cut].para_idx {
            // [hwpx-cowork]. 연결 문단 2개가 조각 맨 위에 닿으면
            // 그대로 남고, 한 줄 뒤의 사슬은 둘 다 넘어간다(뒤 문단 23468HU).
            let mut linked = cut;
            while linked > start {
                let previous = units[linked - 1].para_idx;
                if !style_of(previous)?.keep_with_next {
                    break;
                }
                linked = units.partition_point(|u| u.para_idx < previous);
            }
            if linked > start {
                cut = linked;
            }
        }
        // [hwpx-cowork] 한/글 재저장본의 둘째 보호 문단은
        // 첫 줄이 직전 줄 상자 안에서 0HU로 되감긴다. 같은 물리 경계를 가리키는
        // 경우에만 저장 줄의 소유권을 옮긴다. 편집으로 무효가 된 줄은 쓰지 않는다.
        if cut < end && !cell.paragraphs.iter().all(crate::renderer::para_has_no_stored_line_segs) {
            let previous = &units[cut - 1];
            let next = &units[cut];
            let stored = |u: &super::CellUnit, line: usize| {
                let p = cell.paragraphs.get(u.para_idx)?;
                if u.reflowed_line_slot || p.stored_text_partition_is_dirty() || p.cell_format_vpos_dirty {
                    return None;
                }
                p.line_segs.get(line).filter(|s| {
                    s.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
                        && s.line_height > 0
                })
            };
            let a = stored(previous, previous.vis_end.checked_sub(1)?)?;
            let b = stored(next, next.vis_start)?;
            if b.vertical_pos != 0 || a.vertical_pos.saturating_add(a.line_height) <= b.vertical_pos {
                return None;
            }
        }
        Some(cut)
    }

    /// [hwpx-cowork] 2026-12-01 (mwoa36 표 419): 이 조각의 끝 행에서 끝나는 병합 칸(행 걸침 칸)이 이 조각에서 자기 유닛을 다 담지 못했는가.
    ///
    ///
    /// 닫아 다음 조각이 그 행(병합 칸의 마지막 행)에서 다시 시작한다. 끝 행 자신의 일반 칸이 모두 끝났어도 같다.
    /// 한/글 2022 실측(사용자 문서 사본 mwoa36 구역 2 표 419, 행 64–67 의 rowSpan 4 칸에 16줄): 셋째 조각 행 67 = 6576,
    /// 넷째 조각 행 67 = 6612(남은 6줄) 뒤 행 68. 엔진은 행 67 의 일반 칸(빈 칸 둘)만 보고 '내용을 다 담은 컷'으로 닫아 남은 6줄을 버렸다.
    pub(crate) fn ending_span_leaves_units(
        &self,
        table: &crate::model::table::Table,
        end_row: usize,
        accepted: &[crate::renderer::pagination::StraddleCellCarry],
        styles: &crate::renderer::style_resolver::ResolvedStyleSet,
    ) -> bool {
        accepted.iter().any(|carry| {
            let Some(cell) = table.cells.get(carry.cell_index) else {
                return false;
            };
            cell.row_span > 1
                && usize::from(cell.row) + usize::from(cell.row_span) == end_row
                && carry
                    .fragment_cut
                    .is_some_and(|(_, end)| end < self.cell_units(cell, table, styles).len())
        })
    }

    /// 내용이 끝난 종료 병합 칸의 미소비 최소 공간만 보존한다.
    /// 남은 글줄은 기존 유닛 원장과 이어받기 요구가 소유한다. 저장 줄 칸도 같다 —
    /// 한/글 2020 1342000 61·62쪽 첫 빈 띠(51.6·84.1px)는 일반 행 꼬리가 아니라 그 행에서
    /// 끝나는 병합 칸(행 8–17 등)의 남은 선언이다. 저장 줄 칸은 끝 행 내용이 이 조각에서
    /// 끝난(`complete_end_row`) 경우만 본다 — 블록 컷의 부분 행(1341000 29쪽)은 저장 프레임이 소유한다.
    pub(crate) fn ending_span_minimum_remainder(
        &self,
        table: &crate::model::table::Table,
        end_row: usize,
        accepted: &[crate::renderer::pagination::StraddleCellCarry],
        complete_end_row: bool,
        styles: &crate::renderer::style_resolver::ResolvedStyleSet,
    ) -> Option<f64> {
        table
            .cells
            .iter()
            .enumerate()
            .filter(|(_, cell)| {
                cell.row_span > 1
                    && usize::from(cell.row) + usize::from(cell.row_span) == end_row
                    && (complete_end_row || self.cell_uses_plain_reflow_units(cell, table))
            })
            .filter_map(|(index, cell)| {
                let owner = accepted.iter().find(|owner| owner.cell_index == index)?;
                let physical = owner.accepted_physical_height?;
                let units = self.cell_units(cell, table, styles);
                let end = owner.fragment_cut?.1.min(units.len());
                if end != units.len() {
                    return None;
                }
                let minimum = if cell.height < 0x8000_0000 {
                    super::hwpunit_to_px(cell.height as i32, self.dpi)
                } else {
                    0.0
                };
                let remaining = minimum - physical;
                // 종료 병합 칸도 자기 내용이 모두 끝난 작은 빈 꼬리는 흡수한다.
                // 일반 칸에서 흡수한 공간을 이 원장에서 다시 만들지 않는다.
                if complete_row_blank_tail_is_absorbed(remaining, self.dpi) {
                    return None;
                }
                (remaining > 0.5).then_some(remaining)
            })
            .reduce(f64::max)
    }

    /// 내용이 끝난 뒤 한 줄도 되지 않는 최소 공간만 남으면 빈 조각을 만들지 않는다.
    /// 줄이 남은 컷에는 적용하지 않으며, 큰 빈 최소는 기존 물리 원장으로 이어진다.
    pub(crate) fn row_blank_tail_is_line_sliver(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        tail: f64,
        styles: &crate::renderer::style_resolver::ResolvedStyleSet,
    ) -> bool {
        let line = self
            .indexed_row_cut_cell_order(table, row)
            .into_iter()
            .filter_map(|index| {
                let cell = &table.cells[index];
                let stored = self.stored_plain_text_cell_frame(table, cell);
                if !stored && !self.cell_uses_plain_reflow_units(cell, table) {
                    return None;
                }
                let units = self.cell_units(cell, table, styles);
                let last = units.last()?;
                // 마지막 잉크 상자에서는 다음 줄 간격을 이미 접었을 수 있다.
                // 완료 뒤의 한 줄 경계는 유효한 원본 슬롯을 소비하며,
                // 새로 조판한 줄에는 그 줄 생산자가 준 현재 높이를 쓴다.
                let source_slot = (stored && !last.reflowed_line_slot)
                    .then(|| {
                        let paragraph = cell.paragraphs.get(last.para_idx)?;
                        let line = paragraph.line_segs.get(last.vis_end.checked_sub(1)?)?;
                        line.line_height.checked_add(line.line_spacing)
                    })
                    .flatten()
                    .map_or(0.0, |height| super::hwpunit_to_px(height, self.dpi));
                Some(last.height.max(source_slot))
            })
            .fold(0.0, f64::max);
        blank_tail_is_line_sliver(tail, line, self.dpi)
    }

    /// 내용이 끝난 행의 빈 꼬리가 쪽 경계에서 흡수되는가. 저장 줄 행도 같은 상한을 쓴다.
    pub(crate) fn complete_row_blank_tail_is_absorbed(&self, tail: f64) -> bool {
        complete_row_blank_tail_is_absorbed(tail, self.dpi)
    }

    /// 셀 단위로 나누는 표의 쪽 끝 행을 이 쪽에 둘 수 있는가 — 선언 높이가 아니라 행 내용
    /// (글줄과 칸 안 여백)이 남은 공간에 드는가. 비교는 HU 격자에서 한다(`cell_lines_fit_hu`).
    ///
    ///
    /// 칸 안 줄의 한도 L = A − 위아래 안 여백, 줄 끝 y ≤ L 이면
    /// 든다. 곧 내용 + 안 여백 ≤ A 이고 **같으면 든다**. 한/글 2022 실측: tables18(첫 조각 3행·60행 표),
    /// tables20(이어지는 조각·칸 간격 250·어울림 표·문단 둘 칸·표 첫 행) 모두 A = K 수용, A = K − 1 이월.
    /// 예전의 '엄격하게 작아야'(#8464 한/글 2020 Print 합성 — 남은 공간이 2·4·6·8·12HU 크면 수용, 0HU 이월)는
    /// 그 합성 문서가 적은 이론 예산이 실제 수용 높이보다 1HU 컸던 탓이다(d14·d15·d16 의 실제 A =
    /// 1483·1482·1481, d15 동률 수용).
    pub(crate) fn row_content_fits_page_rest(&self, content: f64, rest: f64) -> bool {
        cell_lines_fit_hu(content, rest, self.dpi)
    }

    /// [hwpx-cowork] 2026-11-25 R4B1b: 행에서 시작하는 칸(병합 칸 포함)마다 첫 줄 + 위아래 안 여백 중 가장 큰 값 — 행의 첫 줄이
    ///
    /// 들 자리를 정하는 최댓값이다(쪽 중간에서 시작하는 표의 첫 행 — 조각의 첫 행이 들지 않으면 표 통째로 다음 쪽). 세로쓰기 칸은 이 셈에서 뺀다.
    pub(crate) fn row_first_lines_need(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        styles: &crate::renderer::style_resolver::ResolvedStyleSet,
    ) -> f64 {
        table
            .cells
            .iter()
            .filter(|cell| usize::from(cell.row) == row && cell.text_direction == 0)
            .filter(|cell| !self.cell_units(cell, table, styles).is_empty())
            .map(|cell| self.cell_cut_visible_height(cell, table, styles, 0, 1))
            .fold(0.0, f64::max)
    }

    /// [hwpx-cowork] 2026-11-25 R4B1: 칸 내용 유닛 수 — 쪽 나눔 행 스캔이 칸 판단의 진행 여부를 본다.
    pub(crate) fn cell_unit_count(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &crate::renderer::style_resolver::ResolvedStyleSet,
    ) -> usize {
        self.cell_units(cell, table, styles).len()
    }

    /// 현재 행을 넘어 계속되는 병합 칸의 독립적인 빈 최소 공간.
    /// 글줄이 재조판된다는 사실만으로 쪽 끝의 빈 띠를 소유하지 않는다.
    pub(crate) fn row_has_continuing_reflow_minimum(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        styles: &crate::renderer::style_resolver::ResolvedStyleSet,
    ) -> bool {
        // [hwpx-cowork] 다음 행까지 계속되는 칸은 세로 병합 칸뿐이다. 이미 열린 표 행 색인을 함께 쓴다.
        self.spanning_cells(table).any(|cell| {
            if usize::from(cell.row) > row
                || usize::from(cell.row) + usize::from(cell.row_span) <= row + 1
                || cell.height >= 0x8000_0000
                || !self.cell_uses_plain_reflow_units(cell, table)
            {
                return false;
            }
            let end = self.cell_units(cell, table, styles).len();
            super::hwpunit_to_px(cell.height as i32, self.dpi)
                > self.cell_cut_visible_height(cell, table, styles, 0, end) + 0.5
        })
    }

    /// 확정된 일반 셀 구간은 선언과 내용 요구를 함께 푼다.
    /// 재조판 요구가 선언을 넘으면 미지 행의 옛 배분도 같은 제약으로 다시 푼다.
    /// 저장 프레임의 요구는 기존 순서대로 마지막 걸침 행에서 계속 보존한다.
    /// 다만 저장 칸의 선언이 내용보다 작아 선언만으로는 행이 정해지지 않으면,
    /// 내용 요구로 모든 행이 정해질 때에 한해 그 해를 쓴다.
    pub(crate) fn resolve_span_content_requirements(
        table: &crate::model::table::Table,
        requirements: &[(usize, f64)],
        initial_rows: &[f64],
        content_floors: &[f64],
        declared_shrink_hu: &[u32],
        dpi: f64,
        render_normalization: &crate::renderer::render_normalization::RenderNormalizationOverlay,
    ) -> Option<Vec<f64>> {
        let is_plain_reflow = |cell: &crate::model::table::Cell| {
            // 이웃 셀의 줄 구성이 바뀌어도 이 셀의 저장 선언 제약은 유지한다.
            // 컷 유닛과 같은 출처로 실제 재조판 셀의 내용 요구만 먼저 배분한다.
            cell.text_direction == 0
                && Self::cell_has_plain_reflow_paragraphs(
                    cell,
                    render_normalization.cell_text_partition_reflowed(table, cell),
                )
        };
        let is_horizontal = |cell: &crate::model::table::Cell| cell.text_direction == 0;
        let overflows = |is_target: &dyn Fn(&crate::model::table::Cell) -> bool| {
            requirements.iter().any(|&(index, height)| {
                let cell = &table.cells[index];
                cell.height < 0x8000_0000
                    && is_target(cell)
                    && height > super::hwpunit_to_px(cell.height as i32, dpi)
            })
        };
        let plain_overflow = overflows(&is_plain_reflow);
        if !plain_overflow && !overflows(&is_horizontal) {
            return None;
        }
        // 행 높이가 이미 정해진 일반 셀 구간에서 작은 병합 셀의 내용이 커지면,
        // 큰 병합 선언의 잔여도 그 성장분을 소비해야 한다. 선언을 먼저 풀고 끝 행에
        // 배정한 잔여를 남겨 둔 채 자식 내용만 늘리면 같은 높이를 두 번 더한다.
        // 미지 행·세로쓰기·독립 저장 reset·개체가 있는 구간의 기존 계약은 유지한다.
        let mut ranges: Vec<(usize, usize)> = table
            .cells
            .iter()
            .filter_map(|cell| {
                let row = usize::from(cell.row);
                let span = usize::from(cell.row_span);
                (span > 1 && row + span <= initial_rows.len()).then_some((row, row + span))
            })
            .collect();
        ranges.sort_unstable();
        let mut components: Vec<(usize, usize)> = Vec::new();
        for (start, end) in ranges {
            if let Some(last) = components.last_mut().filter(|last| start < last.1) {
                last.1 = last.1.max(end);
            } else {
                components.push((start, end));
            }
        }
        let mut closed_plain_rows = vec![false; initial_rows.len()];
        for (start, end) in components {
            if initial_rows[start..end].iter().any(|&height| height <= 0.0) {
                continue;
            }
            let closed = table
                .cells
                .iter()
                .filter(|cell| {
                    usize::from(cell.row) < end
                        && usize::from(cell.row) + usize::from(cell.row_span) > start
                })
                .all(|cell| {
                    if cell.text_direction != 0
                        || cell.height >= 0x8000_0000
                        || render_normalization.cell_frame_reflowed(table, cell)
                        || cell.paragraphs.iter().any(|paragraph| {
                            paragraph.controls.iter().any(|control| {
                                !crate::renderer::cell_control_is_text_metadata(control)
                            })
                        })
                    {
                        return false;
                    }
                    let mut previous = None;
                    cell.paragraphs
                        .iter()
                        .flat_map(|paragraph| &paragraph.line_segs)
                        .all(|segment| {
                            let follows =
                                previous.is_none_or(|position| segment.vertical_pos >= position);
                            previous = Some(segment.vertical_pos);
                            follows
                        })
                });
            if closed {
                closed_plain_rows[start..end].fill(true);
            }
        }
        let is_closed_plain = |cell: &crate::model::table::Cell| {
            let row = usize::from(cell.row);
            let span = usize::from(cell.row_span);
            closed_plain_rows
                .get(row..row + span)
                .is_some_and(|rows| !rows.is_empty() && rows.iter().all(|&closed| closed))
        };
        let closed_overflow = overflows(&is_closed_plain);
        let mut required = vec![0.0f64; table.cells.len()];
        for &(index, height) in requirements {
            required[index] = height;
        }
        let span_constraints = |uses_content: &dyn Fn(&crate::model::table::Cell) -> bool| {
            let mut constraints: Vec<(usize, usize, f64)> = Vec::new();
            for (index, cell) in table.cells.iter().enumerate() {
                let row = usize::from(cell.row);
                let span = usize::from(cell.row_span);
                if span <= 1 || row + span > initial_rows.len() || cell.height >= 0x8000_0000 {
                    continue;
                }
                let declared = super::hwpunit_to_px(cell.height as i32, dpi);
                let total = if uses_content(cell) {
                    declared.max(required[index])
                } else {
                    declared
                } - super::hwpunit_to_px(1, dpi)
                    * table.inner_cell_spacing_hu(span) as f64;
                if let Some(prior) = constraints
                    .iter_mut()
                    .find(|value| value.0 == row && value.1 == span)
                {
                    prior.2 = prior.2.max(total);
                } else {
                    constraints.push((row, span, total));
                }
            }
            constraints.sort_by_key(|&(_, span, _)| span);
            constraints
        };
        let mut heights = initial_rows.to_vec();
        if plain_overflow || closed_overflow {
            crate::renderer::height_measurer::solve_rowspan_row_heights(
                &span_constraints(&|cell| is_plain_reflow(cell) || is_closed_plain(cell)),
                &mut heights,
            );
        } else {
            // 엇갈린 병합 칸 사슬에서 선언(예: 282HU)이 이미 정한 앞 행보다 작으면
            // 그 제약은 아무 행도 정하지 못하고, 남은 행은 고르게 나뉜다. 한/글은 칸의
            // 내용 높이로 사슬을 이어 푼다. 선언만으로 풀리는 표는 종전 결과를 유지한다.
            let mut declared_rows = initial_rows.to_vec();
            if crate::renderer::height_measurer::solve_rowspan_row_heights(
                &span_constraints(&|_| false),
                &mut declared_rows,
            ) || !crate::renderer::height_measurer::solve_rowspan_row_heights(
                &span_constraints(&is_horizontal),
                &mut heights,
            ) {
                return None;
            }
        }
        for (row, &shrink) in declared_shrink_hu.iter().enumerate().take(heights.len()) {
            if shrink != 0 {
                heights[row] = (heights[row] - super::hwpunit_to_px(shrink as i32, dpi))
                    .max(content_floors[row]);
            }
        }
        for &(index, required) in requirements {
            let cell = &table.cells[index];
            let row = usize::from(cell.row);
            let span = usize::from(cell.row_span);
            let combined = heights[row..row + span].iter().sum::<f64>()
                + super::hwpunit_to_px(1, dpi) * table.inner_cell_spacing_hu(span) as f64;
            if required > combined {
                heights[row + span - 1] += required - combined;
            }
        }
        Some(heights)
    }

    /// 저장 프레임을 높이 컷으로 다시 해석하지 않는 일반 재조판 출처.
    pub(crate) fn cell_has_plain_reflow_paragraphs(
        cell: &crate::model::table::Cell,
        table_reflowed: bool,
    ) -> bool {
        cell.paragraphs.iter().all(|paragraph| {
            paragraph_has_plain_flow(paragraph)
                && (table_reflowed || crate::renderer::para_has_no_stored_line_segs(paragraph))
        })
    }

    /// [hwpx-cowork] 2026-11-09 `cell_has_plain_reflow_paragraphs` 의 글줄판 — 떠 있는 개체 앵커 문단도 일반 글줄
    /// 문단으로 본다(`paragraph_has_plain_line_flow`). 개체의 흐름 몫은 유닛 원장이 따로 센다.
    pub(crate) fn cell_has_plain_reflow_line_paragraphs(
        cell: &crate::model::table::Cell,
        table_reflowed: bool,
        fixed_child_para: Option<usize>,
    ) -> bool {
        cell.paragraphs.iter().enumerate().all(|(pi, paragraph)| {
            // [hwpx-cowork] X2 flow0: 본문 소유 개체는 칸의 글줄 판정에서 제외한다.
            // [hwpx-cowork] n29 병합: R8C-17 칸 안쪽 폭 판정과 함께.
            (fixed_child_para == Some(pi) || paragraph_has_plain_line_flow_in_cell(paragraph, cell))
                && (table_reflowed || crate::renderer::para_has_no_stored_line_segs(paragraph))
        })
    }

    pub(crate) fn cell_uses_plain_reflow_units(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
    ) -> bool {
        Self::cell_has_plain_reflow_paragraphs(
            cell,
            self.render_normalization
                .borrow()
                .cell_frame_reflowed(table, cell),
        )
    }

    /// 일반 칸이 없는 행의 종료 병합 칸이 실제 수용 공간에서 모두 끝났는지 확인한다.
    /// 계속되는 다른 병합 칸의 높이와 내용 커서는 별도 원장에 남긴다.
    pub(crate) fn row_band_completes_ending_reflow_spans(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        accepted: &[crate::renderer::pagination::StraddleCellCarry],
        styles: &crate::renderer::style_resolver::ResolvedStyleSet,
    ) -> bool {
        if table.layout_page_break() != crate::model::table::TablePageBreak::RowBreak
            || !self.indexed_row_cut_cell_order(table, row).is_empty()
        {
            return false;
        }
        let mut has_ending_owner = false;
        for (index, cell) in table.cells.iter().enumerate().filter(|(_, cell)| {
            cell.row_span > 1 && usize::from(cell.row) + usize::from(cell.row_span) == row + 1
        }) {
            has_ending_owner = true;
            if !self.cell_uses_plain_reflow_units(cell, table) {
                return false;
            }
            let Some(carry) = accepted.iter().find(|carry| carry.cell_index == index) else {
                return false;
            };
            let units = self.cell_units(cell, table, styles);
            if !carry
                .fragment_cut
                .is_some_and(|(_, end)| end == units.len())
            {
                return false;
            }
            let Some(physical) = carry.accepted_physical_height else {
                return false;
            };
            // 끝 행 소속만으로 미소비 줄이 모두 들어갔다고 추정하지 않는다.
            let content = self.cell_cut_visible_height(cell, table, styles, 0, units.len());
            let roundoff = f64::EPSILON * content.abs().max(physical.abs()).max(1.0) * 8.0;
            if content > physical + roundoff {
                return false;
            }
        }
        has_ending_owner
    }
}

impl super::CellUnit {
    /// 빈 간격 유닛을 제외하고 실제 가시 줄 범위의 존재만 공유한다.
    pub(in crate::renderer::layout) fn has_visible_line(&self) -> bool {
        !self.empty_spacer && self.vis_start < self.vis_end
    }
}

/// 내용이 모두 끝난 행에서 그린 뒤 남은 빈 꼬리를 쪽 경계에서 흡수하는 상한(HU).
///
/// 한/글 2024 합성 사다리(#8105 `probes/make_declared_row_band.py`): 남은 선언이 1275HU(17.0px)
/// 이면 흡수하고 1290HU(17.2px) 이면 다음 쪽 첫머리 빈 띠로 넘긴다. 시험 행 칸 여백 283·500,
/// 표 기본 칸 여백 141·400, 칸 글자 10·16pt, 병합 칸·저장 줄 유무와 무관했다 — 칸의 줄 높이가
/// 기준이 아니다. 한/글 2020 #7642 stage3197 의 13.33px 흡수 · 21.33px 이월과도 맞는다.
/// 1282HU 는 기본 10pt 줄(1000)과 기본 칸 위아래 여백(141×2)의 합이다.
/// [hwpx-cowork] 2026-11-27 : 규칙 — 빈 꼬리 이월 문턱(1,283 이상이면 이월) 한 값에서.
pub(crate) const COMPLETE_ROW_BLANK_TAIL_ABSORB_HU: i32 =
    crate::renderer::typeset::table_piece::HANGUL_BLANK_TAIL_CARRY_HU - 1;

/// [hwpx-cowork] 2026-11-25 R4B1b: 칸 줄(내용 + 위아래 안 여백 `need`)이 남은 높이 `available` 에 드는가 — 칸 줄 수용 한도
/// 의 닫힌 상한(같으면 든다)을 HU 정수로 비교한다. 줄 높이·안 여백은 HU 정수의 합이라 가까운 정수로, 남은 높이는 내림한다.
/// [hwpx-cowork] 2026-11-27 : 규칙 — 칸 줄 수용 한 곳(`typeset::table_piece::cell_line_fits_hu`).
#[inline]
pub(crate) fn cell_lines_fit_hu(need: f64, available: f64, dpi: f64) -> bool {
    crate::renderer::typeset::table_piece::cell_line_fits_hu(need, available, dpi)
}

fn complete_row_blank_tail_is_absorbed(tail: f64, dpi: f64) -> bool {
    tail <= super::hwpunit_to_px(COMPLETE_ROW_BLANK_TAIL_ABSORB_HU, dpi)
}

/// 흡수 대상은 내용 유닛을 가진 소유 칸의 꼬리다.
fn blank_tail_is_line_sliver(tail: f64, line: f64, dpi: f64) -> bool {
    line > 0.0 && complete_row_blank_tail_is_absorbed(tail, dpi)
}

/// 한 단 설정은 이미 선택한 셀 프레임을 바꾸거나 내용 상자를 추가하지 않는다.
/// 각주·미주도 같다 — 칸 안에는 줄 속 번호 글자만 남고 본문은 쪽의 주석 영역이 소유한다.
/// 한/글 2020 Print(`samples/issue1937/gen_cell_notes_multipage.py` LINES=7, 각주가 행 첫
/// 문단에 있는 행)는 그 행을 쪽 끝에서 자를 때도 각주 없는 행처럼 마지막 줄의 뒤 줄간격을
/// 빼고 줄을 하나 더 받는다(2쪽 R12 다섯 줄).
/// 다단 설정이나 독립 개체의 흐름 계약까지 이 판정으로 확대하지 않는다.
pub(super) fn paragraph_has_plain_flow(paragraph: &Paragraph) -> bool {
    paragraph.controls.iter().all(|control| {
        crate::renderer::cell_control_is_text_metadata(control)
            || matches!(
                control,
                crate::model::control::Control::Footnote(_)
                    | crate::model::control::Control::Endnote(_)
            )
    })
}

/// [hwpx-cowork] 2026-11-09 문단의 **글줄**이 일반 글줄인가 — `paragraph_has_plain_flow` 에 더해 떠 있는
/// (글자처럼 취급 아님) 그림·도형·수식 앵커도 허용한다. 그 개체의 흐름 점유는 문단이 아니라 따로 표시된
/// 칸 유닛(`top_and_bottom_flow`·`non_inline_control_range`)이 소유하므로, 유닛 분류와 함께 쓸 때만 쓴다.
/// 표(중첩)·글자처럼 취급 개체는 글줄 상자를 바꾸므로 종전처럼 일반이 아니다.
/// [hwpx-cowork] 2026-11-27 R8C-17: `paragraph_has_plain_line_flow` 에 더해 나뉜 칸에서 흐름 몫이 없는 옆 자리 남는 어울림 표
/// (`split_cell_nested_table_is_flowless_in` — 칸 안 폭으로 판정, 글 뒤·앞·쪽/종이 기준 표처럼 원래 흐름 몫 없는 표 포함)도
/// 글줄을 일반 글줄로 둔다. 그 표는 칸 유닛을 만들지 않으므로
/// 쪽 끝 글줄의 뒤 줄간격 회수·비끝 조각 상자(본문 끝 − 100HU)·행 선언 잔여 이어받기가 글 앞/뒤 표 칸과 같아야 한다.
/// 한/글 2022 (regression-20261103 A-277412be06ee): 첫 조각 61701(= 본문 끝 − 101), 둘째 28299 = 선언 90000 − 61701,
/// 쪽 끝 줄 59400 이 앞 쪽 — 종전 엔진 첫 조각 61802·한 줄 다음 쪽·둘째 27405.
pub(super) fn paragraph_has_plain_line_flow_in_cell(
    paragraph: &Paragraph,
    cell: &crate::model::table::Cell,
) -> bool {
    use crate::model::control::Control;
    let inner = crate::renderer::layout::LayoutEngine::split_cell_side_lane_width_hu(
        cell,
        i64::from(cell.width) - i64::from(cell.padding.left) - i64::from(cell.padding.right),
    );
    paragraph.controls.iter().all(|control| match control {
        Control::Table(table) => {
            crate::renderer::layout::LayoutEngine::split_cell_nested_table_is_flowless_in(table, inner)
        }
        _ => true,
    }) && {
        // 표 밖의 조판 부호는 종전 판정 그대로.
        let mut probe = paragraph_has_plain_line_flow(paragraph);
        if !probe {
            probe = paragraph.controls.iter().all(|control| match control {
                Control::Table(table) => crate::renderer::layout::LayoutEngine::split_cell_nested_table_is_flowless_in(table, inner),
                Control::Picture(picture) => !picture.common.treat_as_char,
                Control::Shape(shape) => !shape.common().treat_as_char,
                Control::Equation(equation) => !equation.common.treat_as_char,
                other => paragraph_has_plain_flow_control(other),
            });
        }
        probe
    }
}

/// [hwpx-cowork] 2026-12-20 E-float: `paragraph_has_plain_line_flow_in_cell` 에 글자처럼 취급 표를 더한 판정 — 그 표는 글줄 상자를
/// 키우지만 줄 하나로 놓인다. 쓰는 곳(`cell_text_lines_beside_inline_table_atoms`)이 그 표의 유닛이 나뉘지 않았는지 따로 본다.
/// 글자처럼 취급 표가 하나라도 있으면 `has_inline_table` 을 켠다.
pub(super) fn paragraph_has_inline_table_line_flow_in_cell(
    paragraph: &Paragraph,
    cell: &crate::model::table::Cell,
    has_inline_table: &mut bool,
) -> bool {
    use crate::model::control::Control;
    let inner = crate::renderer::layout::LayoutEngine::split_cell_side_lane_width_hu(
        cell,
        i64::from(cell.width) - i64::from(cell.padding.left) - i64::from(cell.padding.right),
    );
    let mut found = false;
    let ok = paragraph.controls.iter().all(|control| match control {
        Control::Table(table) if table.common.treat_as_char => {
            found = true;
            true
        }
        Control::Table(table) => {
            crate::renderer::layout::LayoutEngine::split_cell_nested_table_is_flowless_in(table, inner)
        }
        Control::Picture(picture) => !picture.common.treat_as_char,
        Control::Shape(shape) => !shape.common().treat_as_char,
        Control::Equation(equation) => !equation.common.treat_as_char,
        other => paragraph_has_plain_flow_control(other),
    });
    if ok && found {
        *has_inline_table = true;
    }
    ok
}

pub(super) fn paragraph_has_plain_line_flow(paragraph: &Paragraph) -> bool {
    use crate::model::control::Control;
    paragraph.controls.iter().all(|control| {
        paragraph_has_plain_flow_control(control)
            || match control {
                Control::Picture(picture) => !picture.common.treat_as_char,
                Control::Shape(shape) => !shape.common().treat_as_char,
                Control::Equation(equation) => !equation.common.treat_as_char,
                // [hwpx-cowork] 2026-11-10 S3: 칸을 벗어나 쪽 좌표에 놓이는 쪽·종이 기준 표는 글줄 상자를 바꾸지 않고
                // 칸 흐름 몫도 없다(`cell_units` 가 유닛을 만들지 않음). 한/글 2022 splitCell tbl·래퍼 v-PAGE/v-PAPER:
                // 칸 선언 최소 높이 이어받기 그대로(다음 문단 28299 = 개체 없는 칸).
                Control::Table(table) => {
                    crate::renderer::layout::LayoutEngine::split_cell_nested_table_is_flowless(table)
                }
                _ => false,
            }
    })
}

fn paragraph_has_plain_flow_control(control: &crate::model::control::Control) -> bool {
    crate::renderer::cell_control_is_text_metadata(control)
        || matches!(
            control,
            crate::model::control::Control::Footnote(_) | crate::model::control::Control::Endnote(_)
        )
}
