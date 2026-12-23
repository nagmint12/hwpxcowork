//! [hwpx-cowork] 2026-11-28 표 조각 K5a: 표 조각 노드의 칸 유닛·행 컷·칸 줄 자르기·저장 닫힘 —
//! `layout/table_layout.rs` 에서 글자 그대로 옮긴 `impl LayoutEngine` 메서드(결과 그대로). 이 파일은 `table_layout` 의 하위 모듈
//! (`#[path]`)이라 `use super::*;` 로 같은 이름을 본다. 바꾼 글자는 보이는 범위(`fn`→`pub(super) fn`, `pub(super)`→
//! `pub(in crate::renderer::layout)`)와 `super::` 한 단뿐이다 — 확인.
use super::*;

impl LayoutEngine {
    /// Closing a certified source fragment consumes the complete last line,
    /// but not the advance to a line in the next physical frame. Padding and
    /// the original alignment remain part of the required footprint.
    pub(crate) fn stored_closing_row_occupancy(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        natural_height: f64,
        fragment_height: f64,
        styles: &ResolvedStyleSet,
    ) -> Option<f64> {
        if !self.stored_plain_fragment_table(table)
            || table.cells.iter().any(|cell| {
                cell.row_span > 1
                    && usize::from(cell.row) <= row
                    && row < usize::from(cell.row) + usize::from(cell.row_span)
            })
        {
            return None;
        }
        let mut required = 0.0f64;
        let mut top_aligned_closing_advance = None::<f64>;
        let mut owners = 0;
        for cell in table
            .cells
            .iter()
            .filter(|cell| usize::from(cell.row) == row)
        {
            if cell.row_span != 1 {
                return None;
            }
            let units = self.cell_units(cell, table, styles);
            let last = units.last()?;
            let para = cell.paragraphs.get(last.para_idx)?;
            let line = para.line_segs.last()?;
            if last.para_idx + 1 != cell.paragraphs.len()
                || last.vis_end != para.line_segs.len()
                || last.vis_end != last.vis_start + 1
            {
                return None;
            }
            let advance = hwpunit_to_px(line.line_spacing, self.dpi)
                .max(0.0)
                .min((last.height - hwpunit_to_px(line.line_height, self.dpi)).max(0.0));
            if cell.vertical_align == crate::model::table::VerticalAlign::Top {
                top_aligned_closing_advance = Some(
                    top_aligned_closing_advance.map_or(advance, |current| current.min(advance)),
                );
            }
            let occupancy =
                self.cell_cut_visible_height(cell, table, styles, 0, units.len()) - advance;
            required = required.max(occupancy);
            owners += 1;
        }
        (owners > 0).then(|| {
            let content_end =
                self.row_aligned_content_bottom(table, row, required, fragment_height, styles);
            // A top-aligned cell keeps its declared band after the content.
            // Center/bottom alignment owns alignment slack instead; the
            // source frame can close that slack once all aligned content fits.
            top_aligned_closing_advance.map_or(content_end, |advance| {
                content_end.max(natural_height - advance)
            })
        })
    }

    /// [Task #1949] `cell_units_uncached` 의 메모이즈 래퍼. 거대 셀이 RowBreak 로
    /// 여러 페이지에 걸칠 때 각 페이지 컷 판정이 같은 셀 units 를 재계산하는 O(pages×cell)
    /// 폭증을 제거한다. 셀 포인터를 키로 표 단위 캐시(문서 재조판 경계에서 clear).
    pub(in crate::renderer::layout) fn cell_units(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> std::sync::Arc<Vec<CellUnit>> {
        let key = cell as *const crate::model::table::Cell as usize;
        if let Some(cached) = self.cell_units_cache.borrow().get(&key) {
            if issue2424_profile_enabled() {
                ISSUE2424_CELL_UNITS_HITS.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            }
            return std::sync::Arc::clone(cached);
        }
        let issue2424_started = issue2424_profile_enabled().then(std::time::Instant::now);
        let units = std::sync::Arc::new(self.cell_units_uncached(cell, table, styles));
        if std::env::var_os("RHWP_DIAG_CELL_UNITS").is_some() {
            for (i, unit) in units.iter().enumerate() {
                eprintln!("DIAG_CELL_UNIT id={} r={} c={} u={} p={} lines={}..{} h={:.6} empty={} hard={} frame={}",
                    table.common.instance_id, cell.row, cell.col, i, unit.para_idx,
                    unit.vis_start, unit.vis_end, unit.height, unit.empty_spacer,
                    unit.hard_break_before, unit.stored_frame_break_before);
            }
        }
        unit_diagnostics::trace_units(cell, &units);
        if let Some(started) = issue2424_started {
            use std::sync::atomic::Ordering::Relaxed;
            ISSUE2424_CELL_UNITS_MISSES.fetch_add(1, Relaxed);
            ISSUE2424_CELL_UNITS_MISS_NANOS.fetch_add(started.elapsed().as_nanos() as u64, Relaxed);
        }
        self.cell_units_cache
            .borrow_mut()
            .insert(key, std::sync::Arc::clone(&units));
        units
    }

    /// 재조판 문단의 첫 유닛에 예약한 앞 간격을 같은 조각이 소비한다.
    /// 글줄 메트릭을 보존한 채 물리 프레임만 갱신한 셀도 생산자의 현재
    /// 재조판 판정을 공유한다. 문단 중간 컷과 유효한 저장 프레임은 제외한다.
    pub(in crate::renderer::layout) fn cell_cut_owns_reflow_paragraph_start(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        start_unit: usize,
        para_idx: usize,
    ) -> bool {
        (cell.paragraphs.get(para_idx).is_some_and(|paragraph| {
            crate::renderer::para_has_no_stored_line_segs(paragraph)
                || (self
                    .render_normalization
                    .borrow()
                    .cell_frame_reflowed(table, cell)
                    && crate::renderer::cell_paragraph_has_only_text_metadata(paragraph))
        })) && self
            .cell_units(cell, table, styles)
            .get(start_unit)
            .is_some_and(|unit| {
                unit.para_idx == para_idx && unit.vis_start == 0 && unit.vis_end > 0
            })
    }

    /// 저장 쪽 프레임에서 재개하는 컷의 원점. 가시 줄 범위 대신 같은 source unit을
    /// 읽으므로 프레임 앞의 빈 문단도 원점과 소유권을 잃지 않는다.
    /// [#7095] `unit` 앞에 한/글이 저장한 쪽 프레임 되감김이 있는가(가시-텍스트 게이트 전).
    pub(crate) fn cell_unit_opens_stored_page_frame(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        unit: usize,
    ) -> bool {
        self.cell_units(cell, table, styles)
            .get(unit)
            .is_some_and(|u| u.page_frame_reset_before)
    }

    /// 저장 쪽 재시작 유닛의 원본 원점. 판정과 좌표 전달은 같은 컷 유닛을 읽는다.
    pub(crate) fn cell_unit_stored_page_frame_origin(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        unit: usize,
    ) -> Option<i32> {
        let units = self.cell_units(cell, table, styles);
        let unit = units.get(unit)?;
        if !unit.page_frame_reset_before {
            return None;
        }
        let seg = cell
            .paragraphs
            .get(unit.para_idx)?
            .line_segs
            .get(unit.vis_start)?;
        Some(
            if unit.vis_start == 0
                && self.stored_cell_paragraph_has_zero_before_origin(cell, unit.para_idx, styles)
            {
                0
            } else {
                seg.vertical_pos.max(0)
            },
        )
    }

    /// Measurement and paint certify the same continuation owner before
    /// preserving a positive saved before-space at the local zero origin.
    pub(in crate::renderer::layout) fn stored_cut_has_zero_before_origin(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        start_unit: usize,
    ) -> bool {
        self.cell_units(cell, table, styles)
            .get(start_unit)
            .is_some_and(|unit| {
                unit.page_frame_reset_before
                    && unit.vis_start == 0
                    && self.stored_cell_paragraph_has_zero_before_origin(
                        cell,
                        unit.para_idx,
                        styles,
                    )
            })
    }

    pub(in crate::renderer::layout) fn stored_frame_origin_for_cut(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        start_unit: usize,
    ) -> Option<i32> {
        let units = self.cell_units(cell, table, styles);
        let unit = units.get(start_unit)?;
        // [#7095] 표 host(저장 LINE_SEG 없음) 바로 뒤의 되감김은 앞 글줄 끝이 쪽 규모가 아니어서
        // `stored_frame_break_before` 가 서지 않는다(7062 p19: 앞 글줄 p17 끝 57.8px, 그 사이
        // 3×3 표 915px 는 어느 줄에도 없다). 그 경계에서 컷이 시작했다면 저장 쪽 프레임이다.
        let seg_less_table_host_before = unit.para_idx > 0
            && cell.paragraphs.get(unit.para_idx - 1).is_some_and(|prev| {
                prev.line_segs.is_empty()
                    && prev
                        .controls
                        .iter()
                        .any(|control| matches!(control, Control::Table(_)))
            });
        if !unit.page_frame_reset_before
            || !(unit.stored_frame_break_before
                || seg_less_table_host_before
                || self.stored_cut_has_zero_before_origin(cell, table, styles, start_unit))
        {
            return None;
        }
        let seg = cell
            .paragraphs
            .get(unit.para_idx)?
            .line_segs
            .get(unit.vis_start)?;
        Some(
            if self.stored_cut_has_zero_before_origin(cell, table, styles, start_unit) {
                0
            } else {
                seg.vertical_pos.max(0)
            },
        )
    }

    /// A source reset may close a short opening frame whose final line owns
    /// the unused trailing band. It need not satisfy the page-height heuristic
    /// used to force pagination at an otherwise unselected reset.
    pub(crate) fn stored_cut_closes_declared_opening_frame(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        start_unit: usize,
    ) -> bool {
        let units = self.cell_units(cell, table, styles);
        let Some(unit) = units.get(start_unit) else {
            return false;
        };
        let Some(previous_unit) = start_unit.checked_sub(1).and_then(|i| units.get(i)) else {
            return false;
        };
        if cell
            .paragraphs
            .iter()
            .any(|p| p.stored_text_partition_is_dirty() || p.cell_format_vpos_dirty)
        {
            return false;
        }
        let current = &cell.paragraphs[unit.para_idx];
        let previous = &cell.paragraphs[previous_unit.para_idx];
        let (Some(line), Some(last)) = (
            current.line_segs.get(unit.vis_start),
            previous_unit
                .vis_end
                .checked_sub(1)
                .and_then(|i| previous.line_segs.get(i)),
        ) else {
            return false;
        };
        let same_paragraph = unit.para_idx == previous_unit.para_idx;
        let zero_restart = same_paragraph
            && previous_unit.vis_start == 0
            && previous_unit.vis_end == 1
            && unit.vis_start == 1
            && last.vertical_pos == 0
            && current.line_segs.get(2).is_some_and(|next| {
                next.vertical_pos == line.line_height.saturating_add(line.line_spacing.max(0))
            });
        if (line.tag | last.tag) & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
            != 0
            || line.vertical_pos != 0
            || (last.vertical_pos <= 0 && !zero_restart)
            || last.line_height <= 0
            || last.line_spacing < 0
            || (same_paragraph && previous_unit.vis_end != unit.vis_start)
            || (!same_paragraph
                && (unit.para_idx != previous_unit.para_idx + 1
                    || unit.vis_start != 0
                    || previous_unit.vis_end != previous.line_segs.len()))
        {
            return false;
        }
        let padding = cell.effective_padding(&table.padding);
        let occupied = i64::from(last.vertical_pos)
            + i64::from(last.line_height)
            + i64::from(padding.top)
            + i64::from(padding.bottom);
        let declared = i64::from(table.common.height);
        occupied <= declared
            && (same_paragraph || declared <= occupied + i64::from(last.line_spacing))
    }

    /// Original two-frame text cells can own blank space beyond the last ink.
    /// Authenticate the complete row with its independent successor origin,
    /// then keep the source cut and both physical boxes together.
    pub(crate) fn native_single_cell_source_row_frames(
        &self,
        host: &Paragraph,
        successor: &Paragraph,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> Option<crate::renderer::float_placement::StoredSingleCellRowFrames> {
        if !self.profile.get().hwp5_stored_pagination_layout()
            || self.profile.get().session_edited()
            || self
                .render_normalization
                .borrow()
                .table_text_reflowed(table)
            || table.common.treat_as_char
            || !crate::renderer::float_placement::is_para_topbottom_float(&table.common)
            || table.layout_page_break() != crate::model::table::TablePageBreak::RowBreak
            || table.caption.is_some()
            || !host.text.is_empty()
            || !matches!(host.controls.as_slice(), [Control::Table(_)])
            || host.stored_text_partition_is_dirty()
            || host.cell_format_vpos_dirty
        {
            return None;
        }
        let [anchor] = host.line_segs.as_slice() else {
            return None;
        };
        let next_origin = crate::renderer::float_placement::stored_two_frame_successor_origin_hu(
            table, successor,
        )?;
        if anchor.vertical_pos <= next_origin
            || anchor.line_height <= 0
            || anchor.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        {
            return None;
        }
        let cell = table.cells.first()?;
        if cell.row != 0
            || cell.col != 0
            || cell.row_span != 1
            || cell.col_span != 1
            || cell.text_direction != 0
            || cell.height <= table.common.height
            || cell.paragraphs.iter().any(|p| !p.controls.is_empty())
        {
            return None;
        }
        let units = self.cell_units(cell, table, styles);
        if self.cell_cut_has_projected_lines(cell, table, styles, 0, units.len()) {
            return None;
        }
        let opening_height = hwpunit_to_px(table.common.height as i32, self.dpi);
        let closing_height = hwpunit_to_px((cell.height - table.common.height) as i32, self.dpi);
        let opening_end = (1..units.len()).find(|&end| {
            self.stored_cut_closes_declared_opening_frame(cell, table, styles, end)
                && self.row_cut_content_height(table, 0, &[], &[end], styles) <= opening_height
                && self.row_cut_content_height(table, 0, &[end], &[], styles) <= closing_height
        })?;
        Some(
            crate::renderer::float_placement::StoredSingleCellRowFrames {
                opening_anchor_hu: anchor.vertical_pos,
                opening_table_top_hu: i32::try_from(
                    i64::from(anchor.vertical_pos)
                        + i64::from(table.common.vertical_offset as i32)
                        + i64::from(table.outer_margin_top),
                )
                .ok()?,
                opening_end,
                opening_height,
                closing_height,
            },
        )
    }

    /// 셀 컷·각주 소유·온전한 배치와 지연 조각 배치가 같은 줄 구성을 사용한다.
    pub(in crate::renderer::layout) fn compose_cell_unit_paragraph(
        &self,
        p: &Paragraph,
        text_direction: u8,
        cell_line_wrap: u8,
        inner_width: f64,
        styles: &ResolvedStyleSet,
    ) -> ComposedParagraph {
        if text_direction == 0 {
            // [hwpx-cowork] 가로 글 칸 문단은 문서의 줄 구성 기억을 거친다(같은 내용·같은 폭이면 다시 나누지 않는다 —
            // `composer::cell_compose_memo`). 기억이 없거나 기억하지 않는 문단이면 아래 계산을 그대로 한다.
            let memo = self.cell_compose_memo.borrow().clone();
            let policy = self.profile.get().stored_geometry_policy();
            let native_hwp5 = self.profile.get().native_hwp5_layout();
            let composed = crate::renderer::composer::cell_compose_memo::compose_cell_paragraph::<
                std::convert::Infallible,
            >(
                memo.as_deref(),
                p,
                inner_width,
                cell_line_wrap,
                self.dpi,
                policy,
                native_hwp5,
                || {
                    let mut comp =
                        crate::renderer::composer::compose_paragraph_in_context(p, styles);
                    crate::renderer::composer::recompose_cell_lines_with_nested_tables(
                        &mut comp,
                        p,
                        inner_width,
                        cell_line_wrap,
                        styles,
                        self.dpi,
                        policy,
                        native_hwp5,
                        &self.single_line_overflow_cache,
                        |nested| self.nested_table_body_height(nested, styles),
                    );
                    Ok(comp)
                },
            );
            return match composed {
                Ok(comp) => comp,
                Err(never) => match never {},
            };
        }
        let mut comp = crate::renderer::composer::compose_paragraph_in_context(p, styles);
        {
            crate::renderer::composer::recompose_cell_lines_in_frame(
                &mut comp,
                p,
                crate::renderer::composer::ParagraphBox::content_width_px(inner_width, self.dpi),
                styles,
                self.dpi,
                self.profile.get().stored_geometry_policy(),
            );
        }
        comp
    }

    /// 확정한 끝 컷 이전에 실제 각주 마커의 CellUnit이 소비됐는지 조회한다.
    /// 앞 조각에서 이미 소비한 마커의 밀린 각주도 허용하지만 미래 행/줄은 금지한다.
    /// 중첩 각주도 실제 paint가 소비하는 부모/자식 컷의 같은 경계에서 소유를 확인한다.
    /// 부모 표 control이 먼저 보였다는 이유로 아직 안 놓인 자식 줄의 각주를 등록하지 않는다.
    pub(crate) fn table_footnote_path_precedes_cut(
        &self,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        path: &[crate::renderer::pagination::TableFootnotePathEntry],
        end_row: usize,
        end_cut: &[usize],
    ) -> bool {
        let Some((entry, remaining)) = path.split_first() else {
            return false;
        };
        if remaining.is_empty() {
            return self.table_footnote_marker_precedes_cut(
                table,
                styles,
                entry.cell_index,
                entry.cell_para_index,
                entry.control_index,
                end_row,
                end_cut,
            );
        }
        let Some(cell) = table.cells.get(entry.cell_index) else {
            return false;
        };
        let Some(para) = cell.paragraphs.get(entry.cell_para_index) else {
            return false;
        };
        let Some(Control::Table(child)) = para.controls.get(entry.control_index) else {
            return false;
        };
        if cell.row as usize >= end_row {
            return false;
        }
        if end_cut.is_empty() || cell.row as usize + 1 < end_row {
            return true;
        }
        let cut_index = table
            .cells
            .iter()
            .filter(|other| other.row == cell.row && other.row_span == 1 && other.col < cell.col)
            .count();
        let Some(&end_unit) = end_cut.get(cut_index) else {
            return false;
        };
        let mixed = self.mixed_nested_split_from_cut(
            cell,
            table,
            styles,
            0,
            end_unit,
            entry.cell_para_index,
        );
        let nested = self.nested_table_split_from_cut_units(
            cell,
            table,
            styles,
            0,
            end_unit,
            entry.cell_para_index,
        );
        if let Some(cut) = mixed
            .as_ref()
            .and_then(|split| split.recursive_cut.as_ref())
            .or_else(|| {
                nested
                    .as_ref()
                    .and_then(|split| split.recursive_cut.as_ref())
            })
        {
            return self.table_footnote_path_precedes_cut(
                child,
                styles,
                remaining,
                cut.end_row,
                &cut.end_cut,
            );
        }
        if let Some((_, child_end_row)) = self.nested_row_range_from_cut_units(
            cell,
            table,
            styles,
            0,
            end_unit,
            entry.cell_para_index,
        ) {
            return self.table_footnote_path_precedes_cut(
                child,
                styles,
                remaining,
                child_end_row,
                &[],
            );
        }
        // 원자 인라인 개체는 부모의 해당 구성 줄이 수용된 경우에만 통째 소유된다.
        // 기존 compose/cell-unit 투영을 사용하며 픽셀 영역으로 줄을 고르지 않는다.
        let (pad_left, pad_right, _, _) = self.resolve_cell_padding(cell, table);
        let width = if cell.width < 0x8000_0000 {
            hwpunit_to_px(cell.width as i32, self.dpi) * self.render_table_width_scale(table)
        } else {
            0.0
        };
        let inner =
            crate::renderer::composer::cell_inner_text_width(width, pad_left, pad_right, self.dpi);
        let composed = self.compose_cell_unit_paragraph(para, cell.text_direction, cell.composition_line_wrap(crate::renderer::px_to_hwpunit(inner, self.dpi)), inner, styles);
        let Some(position) = para
            .control_text_positions()
            .get(entry.control_index)
            .copied()
        else {
            return false;
        };
        let line = composed
            .lines
            .iter()
            .rposition(|line| line.char_start <= position)
            .unwrap_or(0);
        self.cell_unit_ordinal_for(cell, table, styles, entry.cell_para_index, line)
            .is_some_and(|unit| unit < end_unit)
    }

    pub(crate) fn table_footnote_marker_precedes_cut(
        &self,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        cell_index: usize,
        cell_para_index: usize,
        cell_control_index: usize,
        end_row: usize,
        end_cut: &[usize],
    ) -> bool {
        let Some(cell) = table.cells.get(cell_index) else {
            return false;
        };
        if cell.row as usize >= end_row {
            return false;
        }
        if end_cut.is_empty() || cell.row as usize + 1 < end_row {
            return true;
        }
        let Some(para) = cell.paragraphs.get(cell_para_index) else {
            return false;
        };
        let (pad_left, pad_right, _, _) = self.resolve_cell_padding(cell, table);
        let cell_width = self
            .paragraph_frame_width_override(cell, table)
            .unwrap_or_else(|| {
                if cell.width < 0x8000_0000 {
                    hwpunit_to_px(cell.width as i32, self.dpi)
                        * self.render_table_width_scale(table)
                } else {
                    0.0
                }
            });
        let inner_width = crate::renderer::composer::cell_inner_text_width(
            cell_width, pad_left, pad_right, self.dpi,
        );
        let composed =
            self.compose_cell_unit_paragraph(para, cell.text_direction, cell.composition_line_wrap(crate::renderer::px_to_hwpunit(inner_width, self.dpi)), inner_width, styles);
        let Some(&(marker_pos, _, _)) = composed
            .footnote_positions
            .iter()
            .find(|(_, _, ci)| *ci == cell_control_index)
        else {
            return false;
        };
        let Some(marker_line) = composed
            .lines
            .iter()
            .rposition(|line| line.char_start <= marker_pos)
        else {
            return false;
        };
        let Some(unit) =
            self.cell_unit_ordinal_for(cell, table, styles, cell_para_index, marker_line)
        else {
            return false;
        };
        // advance_row_cut과 같은 row_span=1·col 순서의 셀 인덱스.
        let cut_index = table
            .cells
            .iter()
            .filter(|other| other.row == cell.row && other.row_span == 1 && other.col < cell.col)
            .count();
        end_cut.get(cut_index).is_some_and(|end| unit < *end)
    }

    /// [#4128] `(cell_para_idx, target_line)` 이 속한 `cell_units` 서수.
    /// 텍스트 줄 유닛 `(li, li+1)` / atom 유닛 `(0, line_count.max(1))` 의
    /// `vis_start..vis_end` 계약을 그대로 조회한다. 콘텐츠(비 spacer) 유닛을
    /// 우선하되, 빈 문단처럼 spacer 유닛만 있는 문단은 spacer 서수로 폴백한다.
    /// 없으면 None.
    pub(in crate::renderer::layout) fn cell_unit_ordinal_for(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        cell_para_idx: usize,
        target_line: usize,
    ) -> Option<usize> {
        let units = self.cell_units(cell, table, styles);
        let hit = |u: &CellUnit| {
            u.para_idx == cell_para_idx
                && u.vis_start <= target_line
                && target_line < u.vis_end.max(u.vis_start + 1)
        };
        units
            .iter()
            .position(|u| !u.empty_spacer && hit(u))
            .or_else(|| units.iter().position(|u| hit(u)))
    }

    /// 빈 native HWP5 RowBreak parent의 마지막 1×1 block child가, parent의 선언
    /// 높이보다 content flow가 커서 페이지 tail에서 child unit을 나눠야 하는 구조인지 판별한다.
    ///
    /// 이 조건은 `cell_units()`가 단일행 child를 mixed fragment로 전개하는 경로와
    /// paginator의 split-eligibility가 반드시 공유해야 한다. 한 쪽만 열면 unit은
    /// 생성돼도 `MeasuredTable`이 row를 atomic으로 보고 `advance_row_cut()`까지
    /// 도달하지 않는다 (76076 p81→82).
    pub(super) fn native_short_parent_child_fragment_eligible(
        &self,
        table: &crate::model::table::Table,
        cell: &crate::model::table::Cell,
        child: &crate::model::table::Table,
        child_flow_height: f64,
    ) -> bool {
        let parent_declared_height = hwpunit_to_px(table.common.height as i32, self.dpi);
        let eligible = self.profile.get().hwp5_stored_pagination_layout()
            && !table.common.treat_as_char
            && matches!(table.common.text_wrap, TextWrap::TopAndBottom)
            && matches!(table.common.vert_rel_to, VertRelTo::Para)
            && matches!(table.layout_page_break(), TablePageBreak::RowBreak)
            && table.row_count > 1
            && cell.row_span == 1
            && cell.row as usize + 1 == table.row_count as usize
            // HWP5 저장기는 block child 뒤에 vpos=0의 빈 reset 문단을 남길 수
            // 있다. 그것은 별 content host가 아니므로 허용하되, field/표/텍스트를
            // 가진 후속 문단이 있으면 일반 원자 경로를 유지한다.
            && cell.paragraphs.first().is_some_and(|host| {
                host.text.trim().is_empty()
                    && host
                        .controls
                        .iter()
                        .filter(|control| matches!(control, Control::Table(_)))
                        .count()
                        == 1
            })
            && cell.paragraphs.iter().skip(1).all(|paragraph| {
                paragraph.text.trim().is_empty()
                    && paragraph.controls.is_empty()
                    && paragraph.line_segs.len() <= 1
            })
            && child.col_count == 1
            && !child.common.treat_as_char
            // p831의 7문단 `산식 설명` child처럼 일반적인 큰 tail은 여기서
            // 분해하지 않는다. 이 경로는 page-tail에 한두 줄만 배치되는 short
            // child의 source owner를 보존하기 위한 것이다.
            && child.cells.len() == 1
            && child.cells[0].paragraphs.len() <= 3
            && parent_declared_height > 0.0
            && child_flow_height > parent_declared_height + 0.5;
        if std::env::var("RHWP_DIAG_SHORT_CHILD").is_ok()
            && child.row_count == 1
            && child.col_count == 1
            && child.cells.len() == 1
        {
            eprintln!(
                "DIAG_SHORT_CHILD eligible={} native={} parent=(rows={},h={:.1},wrap={:?},vert={:?},break={:?}) cell=(row={},span={},paras={}) child=(cols={},tac={},cells={},paras={},flow={:.1})",
                eligible,
                self.profile.get().hwp5_stored_pagination_layout(),
                table.row_count,
                parent_declared_height,
                table.common.text_wrap,
                table.common.vert_rel_to,
                table.layout_page_break(),
                cell.row,
                cell.row_span,
                cell.paragraphs.len(),
                child.col_count,
                child.common.treat_as_char,
                child.cells.len(),
                child.cells.first().map(|c| c.paragraphs.len()).unwrap_or(0),
                child_flow_height,
            );
        }
        eligible
    }

    /// Native HWP5 `RowBreak`의 마지막 행에서 이미 outer `CellUnit` cut으로
    /// 분할된 1×1 block child인지 판별한다.
    ///
    /// 짧은 child는 `native_short_parent_child_fragment_eligible`가 paginator의
    /// 분할 가능 여부까지 함께 결정한다. 이 helper는 그보다 좁은 후속 단계다:
    /// mixed split이 이미 child의 source height를 소비한 **terminal** tail에서
    /// 시작 cursor만 전달한다. 따라서 큰 child를 새로 fragment 단위로 승격하거나
    /// HWPCTRL/WASM API 계약을 바꾸지 않는다.
    pub(super) fn native_terminal_rowbreak_child_source_cursor_eligible(
        &self,
        table: &crate::model::table::Table,
        cell: &crate::model::table::Cell,
        child: &crate::model::table::Table,
    ) -> bool {
        self.profile.get().hwp5_stored_pagination_layout()
            && !table.common.treat_as_char
            && matches!(table.common.text_wrap, TextWrap::TopAndBottom)
            && matches!(table.common.vert_rel_to, VertRelTo::Para)
            && matches!(table.layout_page_break(), TablePageBreak::RowBreak)
            && table.row_count > 1
            && cell.row_span == 1
            && cell.row as usize + 1 == table.row_count as usize
            && cell.paragraphs.first().is_some_and(|host| {
                host.text.trim().is_empty()
                    && host
                        .controls
                        .iter()
                        .filter(|control| matches!(control, Control::Table(_)))
                        .count()
                        == 1
            })
            && cell.paragraphs.iter().skip(1).all(|paragraph| {
                paragraph.text.trim().is_empty()
                    && paragraph.controls.is_empty()
                    && paragraph.line_segs.len() <= 1
            })
            && child.row_count == 1
            && child.col_count == 1
            && !child.common.treat_as_char
            && child.cells.len() == 1
    }

    /// 새 문자 줄로 갱신한 단일 칸은 원본 저장 reset의 인증을 빌리지 않는다.
    /// 실제 현재 유닛이 둘 이상이면 쪽보다 짧아도 남은 공간에서 나눌 수 있다.
    /// 측정·부모 컷·자식 배치가 같은 유닛 서수를 그대로 전달한다.
    pub(super) fn reflowed_single_cell_child_is_fragmentable(
        &self,
        child: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> bool {
        let [cell] = child.cells.as_slice() else {
            return false;
        };
        !child.common.treat_as_char
            && child.common.text_wrap == TextWrap::TopAndBottom
            && child.layout_page_break() == TablePageBreak::RowBreak
            && child.row_count == 1
            && child.col_count == 1
            && cell.row == 0
            && cell.col == 0
            && cell.row_span == 1
            && cell.col_span == 1
            && self
                .render_normalization
                .borrow()
                .table_text_reflowed(child)
            && self
                .cell_units(cell, child, styles)
                .iter()
                .filter(|unit| !unit.empty_spacer)
                .take(2)
                .count()
                == 2
    }

    /// 정상 저장 HWP5의 자식 셀은 전체 높이가 한 쪽보다 작아도 이미 두 쪽에
    /// 나뉘어 있을 수 있다. canonical 원장의 실제 저장 경계를 크기 휴리스틱으로
    /// 없애지 않고, 유닛 전개·분할 허용·자식 배치가 동일하게 소비한다.
    pub(super) fn native_child_has_stored_frame_boundary(
        &self,
        child: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> bool {
        self.profile.get().hwp5_stored_pagination_layout()
            && child.cells.iter().all(Self::cell_has_stored_line_segs)
            && self
                .nested_table_mixed_fragment_heights(child, styles)
                .iter()
                .any(|fragment| fragment.recursive && fragment.stored_frame_break_before)
    }

    /// `RowBreak` scan에서 short parent의 마지막 child row를 분할할 수 있는지
    /// 반환한다. 구조만 맞아도 child가 실제로 한 unit이면 분할할 것이 없으므로,
    /// non-spacer unit이 둘 이상인 것을 함께 확인한다.
    pub(crate) fn native_short_parent_child_row_is_fragmentable(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        styles: &ResolvedStyleSet,
    ) -> bool {
        self.cells_starting_on_row(table, row).filter(|cell| cell.row_span == 1)
            .any(|cell| {
                let Some(host) = cell.paragraphs.first() else {
                    return false;
                };
                let children: Vec<&crate::model::table::Table> = host
                    .controls
                    .iter()
                    .filter_map(|control| match control {
                        Control::Table(child) => Some(child.as_ref()),
                        _ => None,
                    })
                    .collect();
                let Some(child) = children.as_slice().first().copied() else {
                    return false;
                };
                let eligible = self.native_short_parent_child_fragment_eligible(
                    table,
                    cell,
                    child,
                    self.nested_table_mixed_fragment_heights(child, styles)
                        .iter()
                        .map(|fragment| fragment.height)
                        .sum::<f64>(),
                );
                if children.len() != 1
                    || !(eligible
                        || self.reflowed_single_cell_child_is_fragmentable(child, styles)
                        || self.native_child_has_stored_frame_boundary(child, styles)
                        || self
                            .stored_nested_text_frame_fragments(child, styles)
                            .is_some())
                {
                    return false;
                }
                let units = self.cell_units(cell, table, styles);
                units
                    .iter()
                    .filter(|unit| !unit.empty_spacer)
                    .take(2)
                    .count()
                    == 2
            })
    }

    /// [#4128 테스트 전용] cell_units 요약: (para_idx, vis_start, vis_end,
    /// empty_spacer, nested_row).
    #[cfg(test)]
    pub(crate) fn debug_cell_units(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> Vec<(usize, usize, usize, bool, Option<usize>)> {
        self.cell_units(cell, table, styles)
            .iter()
            .map(|u| {
                (
                    u.para_idx,
                    u.vis_start,
                    u.vis_end,
                    u.empty_spacer,
                    u.nested_row,
                )
            })
            .collect()
    }

    /// The first saved line can include the paragraph's leading band.
    /// Preserve that band in the cell frame; it is not a section-relative
    /// coordinate to discard when making a fragment-local origin.
    pub(in crate::renderer::layout) fn stored_cell_initial_frame_origin_hu(
        &self,
        cell: &crate::model::table::Cell,
        styles: &ResolvedStyleSet,
    ) -> i32 {
        let Some(para) = cell.paragraphs.first() else {
            return 0;
        };
        let Some(seg) = para.line_segs.first() else {
            return 0;
        };
        let origin = seg.vertical_pos.max(0);
        if self.profile.get().session_edited()
            || !(self.profile.get().hwp5_stored_pagination_layout()
                || self.profile.get().hwpx_stored_layout())
            || para.stored_text_partition_is_dirty()
            || para.cell_format_vpos_dirty
            || seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        {
            return origin;
        }
        let before = styles
            .para_styles
            .get(para.para_shape_id as usize)
            .map_or(0.0, |style| style.spacing_before);
        let lead = crate::renderer::cell_first_para_stored_lead(para, before, self.dpi);
        origin.saturating_sub(crate::renderer::px_to_hwpunit(lead, self.dpi))
    }

    /// The saved line starts after exactly its own before-space. This proves
    /// a local zero origin, not a page break by itself.
    pub(in crate::renderer::layout) fn stored_cell_paragraph_has_zero_before_origin(
        &self,
        cell: &crate::model::table::Cell,
        index: usize,
        styles: &ResolvedStyleSet,
    ) -> bool {
        if self.profile.get().session_edited() || cell.dirty_flag {
            return false;
        }
        let Some(paragraph) = cell.paragraphs.get(index) else {
            return false;
        };
        let before = styles
            .para_styles
            .get(paragraph.para_shape_id as usize)
            .map_or(0.0, |style| style.spacing_before);
        crate::renderer::float_placement::stored_column_top_spacing_before(
            &cell.paragraphs,
            index,
            before,
            styles,
            self.dpi,
        )
        .is_some_and(|frame| frame.source_origin_hu == 0)
            || matches!(paragraph.controls.as_slice(), [Control::Table(child)]
                if self.declared_nested_opening_frame_reset(child).is_some()
                    && paragraph.text.chars().all(|ch| ch.is_whitespace() || ch.is_control() || ch == '\u{FFFC}')
                    && !paragraph.stored_text_partition_is_dirty()
                    && !paragraph.cell_format_vpos_dirty
                    && paragraph.line_segs.len() == 1
                    && paragraph.line_segs[0].tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
                    && paragraph.line_segs[0].line_height > 0
                    && (i64::from(paragraph.line_segs[0].vertical_pos)
                        - i64::from(crate::renderer::px_to_hwpunit(before, self.dpi))).abs() <= 1)
    }

    /// A natural source rewind closes the available physical frame when its
    /// next line slot cannot follow the closing ink. An empty paragraph owns
    /// a slot too; it must not be consumed on the preceding page merely because
    /// it has no ink. Local resets in small boxes do not satisfy this geometry.
    pub(in crate::renderer::layout) fn stored_cell_reset_closes_body(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        index: usize,
        line_index: usize,
        styles: &ResolvedStyleSet,
    ) -> bool {
        if !(self.profile.get().hwp5_stored_pagination_layout()
            || self.profile.get().hwpx_stored_layout())
            || self.profile.get().session_edited()
            || self
                .render_normalization
                .borrow()
                .table_text_reflowed(table)
            || cell.dirty_flag
            || table.common.treat_as_char
            || table.layout_page_break() != crate::model::table::TablePageBreak::RowBreak
            || cell.row_span != 1
            || cell.col_span != table.col_count
        {
            return false;
        }
        let Some(current) = cell.paragraphs.get(index) else {
            return false;
        };
        let previous = if line_index > 0 {
            Some(current)
        } else {
            index.checked_sub(1).and_then(|i| cell.paragraphs.get(i))
        };
        let Some(previous) = previous else {
            return false;
        };
        // A negative saved line spacing can place following empty lines inside
        // an inline picture's band. It changes advance, not physical occupancy.
        let inline_picture_slot = |paragraph: &crate::model::paragraph::Paragraph| {
            let [Control::Picture(picture)] = paragraph.controls.as_slice() else {
                return None;
            };
            let [line] = paragraph.line_segs.as_slice() else {
                return None;
            };
            let height = i64::from(picture.common.height)
                + i64::from(picture.common.margin.top)
                + i64::from(picture.common.margin.bottom);
            (picture.common.treat_as_char
                && picture.caption.is_none()
                && paragraph.text.trim().is_empty()
                && height > 0
                && i64::from(line.line_height) == height)
                .then_some(hwpunit_to_px(line.line_height, self.dpi))
        };
        let natural = |paragraph: &crate::model::paragraph::Paragraph| {
            !paragraph.stored_text_partition_is_dirty()
                && !paragraph.cell_format_vpos_dirty
                && !paragraph.line_segs.is_empty()
                && paragraph.line_segs.iter().all(|line| {
                    line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
                        && line.vertical_pos >= 0
                        && line.line_height > 0
                        && (line.line_spacing >= 0 || inline_picture_slot(paragraph).is_some())
                })
        };
        if !natural(previous) || !natural(current) {
            return false;
        }
        if !cell.paragraphs.first().is_some_and(|initial| {
            initial
                .line_segs
                .first()
                .is_some_and(|line| line.vertical_pos == 0)
        }) && !self.stored_cell_paragraph_has_zero_before_origin(cell, 0, styles)
        {
            return false;
        }
        let last = if line_index > 0 {
            current.line_segs.get(line_index - 1)
        } else {
            previous.line_segs.last()
        };
        let (Some(last), Some(first)) = (last, current.line_segs.get(line_index)) else {
            return false;
        };
        if (first.vertical_pos != 0
            && !(line_index == 0
                && self.stored_cell_paragraph_has_zero_before_origin(cell, index, styles)))
            || first.vertical_pos >= last.vertical_pos
        {
            return false;
        }
        let (_, _, top, bottom) = self.resolve_cell_padding(cell, table);
        let ink_end = hwpunit_to_px(last.vertical_pos.saturating_add(last.line_height), self.dpi);
        // Inline objects own the saved line box itself. Their complete box
        // closes the same physical frame as text, without a separate float
        // placement. Requiring a non-inline float here loses the next blank
        // line's page ownership after an intact inline table.
        let float_end = if previous.controls.is_empty()
            || crate::renderer::stored_frame_boundary::owns_saved_object_line(previous)
        {
            None
        } else if line_index == 0 && previous.line_segs.len() == 1 {
            let [Control::Table(child)] = previous.controls.as_slice() else {
                return false;
            };
            let Some(frame) = self.stored_nested_float_placement(
                table,
                cell,
                index - 1,
                child,
                0,
                hwpunit_to_px(last.vertical_pos, self.dpi),
                styles,
            ) else {
                return false;
            };
            Some(frame.occupied_bottom)
        } else {
            return false;
        };
        let closing = float_end.map_or(ink_end, |end| end.max(ink_end)) + top + bottom;
        let next_slot = if current.controls.is_empty() {
            hwpunit_to_px(
                first.line_height.saturating_add(first.line_spacing),
                self.dpi,
            )
        } else if let Some(slot) = inline_picture_slot(current).filter(|_| line_index == 0) {
            slot
        } else if line_index == 0 {
            let [Control::Table(child)] = current.controls.as_slice() else {
                return false;
            };
            if self.declared_nested_opening_frame_reset(child).is_none() {
                return false;
            }
            hwpunit_to_px(child.common.height as i32, self.dpi)
                + hwpunit_to_px(first.vertical_pos, self.dpi)
        } else {
            return false;
        };
        let body = self.current_body_area.get().3;
        body > 0.0
            && closing <= body
            && closing
                + if float_end.is_some() {
                    0.0
                } else {
                    hwpunit_to_px(last.line_spacing, self.dpi)
                }
                + next_slot
                > body
    }

    pub(in crate::renderer::layout) fn stored_cut_closes_body(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        start_unit: usize,
    ) -> bool {
        self.cell_units(cell, table, styles)
            .get(start_unit)
            .is_some_and(|unit| {
                start_unit > 0
                    && unit.page_frame_reset_before
                    && self.stored_cell_reset_closes_body(
                        cell,
                        table,
                        unit.para_idx,
                        unit.vis_start,
                        styles,
                    )
            })
    }

    pub(super) fn cell_units_uncached(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> Vec<CellUnit> {
        if let Some(flow) = self.stored_single_column_cell_flow(&cell.paragraphs) {
            return flow
                .line_advances_hu()
                .into_iter()
                .map(|(pi, li, advance)| CellUnit {
                    height: hwpunit_to_px(advance, self.dpi),
                    following_line_advance: 0.0,
                    reflowed_line_slot: false,
                    hard_break_before: false,
                    stored_frame_break_before: false,
                    page_frame_reset_before: false,
                    vpos_gap_before: false,
                    para_idx: pi,
                    vis_start: li,
                    vis_end: li + 1,
                    nested_row: None,
                    nested_row_flow_edges: None,
                    nested_table_fragment: None,
                    mixed_nested_fragment: false,
                    mixed_nested_trailing: false,
                    mixed_nested_content_height: 0.0,
                    mixed_nested_recursive: false,
                    mixed_nested_starts_after_table: false,
                    mixed_nested_source_para_idx: None,
                    recursive_block_prelude_role: RecursiveBlockPreludeRole::None,
                    top_and_bottom_flow: false,
                    empty_spacer: cell.paragraphs[pi].text.trim().is_empty(),
                    owns_stored_closing_line: false,
                    nested_host_closing_line_height: 0.0,
                    non_inline_control_range: None,
                    host_trailing_spacing_charged: false,
                    carried_float_lead: 0.0,
                })
                .collect();
        }
        {
            let mut nested = self.nested_table_ptrs.borrow_mut();
            for paragraph in &cell.paragraphs {
                for control in &paragraph.controls {
                    if let Control::Table(inner) = control {
                        nested.insert(inner.as_ref() as *const crate::model::table::Table as usize);
                    }
                }
            }
        }
        if let Some(frame) = self.stored_empty_picture_cell_frame(cell, table) {
            // 같은 원본 프레임의 그림 띠와 마지막 빈 줄은 하나의 배치 소유다.
            // 작은 빈 줄만 먼저 소비하면 그림의 흐름 공간이 뒤 조각으로 갈라진다.
            return vec![CellUnit {
                height: hwpunit_to_px(frame.content_height_hu, self.dpi),
                following_line_advance: 0.0,
                reflowed_line_slot: false,
                hard_break_before: false,
                stored_frame_break_before: false,
                page_frame_reset_before: false,
                vpos_gap_before: false,
                para_idx: 0,
                vis_start: 0,
                vis_end: 1,
                nested_row: None,
                nested_row_flow_edges: None,
                nested_table_fragment: None,
                mixed_nested_fragment: false,
                mixed_nested_trailing: false,
                mixed_nested_content_height: 0.0,
                mixed_nested_recursive: false,
                mixed_nested_starts_after_table: false,
                mixed_nested_source_para_idx: None,
                recursive_block_prelude_role: RecursiveBlockPreludeRole::None,
                top_and_bottom_flow: cell.paragraphs[0].controls.iter().any(|control| {
                    matches!(control, Control::Picture(picture)
                        if picture.common.text_wrap == TextWrap::TopAndBottom)
                }),
                empty_spacer: false,
                owns_stored_closing_line: false,
                nested_host_closing_line_height: 0.0,
                non_inline_control_range: Some((0, cell.paragraphs[0].controls.len() - 1)),
                host_trailing_spacing_charged: false,
                carried_float_lead: 0.0,
            }];
        }
        let (pad_left, pad_right, pad_top, pad_bottom) = self.resolve_cell_padding(cell, table);
        let cell_w = self
            .paragraph_frame_width_override(cell, table)
            .unwrap_or_else(|| {
                if cell.width < 0x8000_0000 {
                    hwpunit_to_px(cell.width as i32, self.dpi)
                        * self.render_table_width_scale(table)
                } else {
                    0.0
                }
            });
        // [#2279 axis B 보류] 측정에 렌더의 오버플로 패딩 축소 폭을 적용하는 안은
        // 당시 잘못 생성된 86712 입력(저장 줄 누락)의 5줄/4줄 차이를 줄였지만, 사다리
        // 교정된 문서(80168 pi=1056 r7: 한글 PDF 8줄 실측)에서는 한글이 지키는 패딩을
        // 깨 7줄로 과소(157→156 회귀) — shrink 는 폰트 폭 오차의 문서별 보상재로,
        // 일반화 불가(#2279 코멘트). 측정 폭은 원 패딩 유지.
        //
        // 최소 줄 너비는 다르다. 그것은 문서별 보상재가 아니라 한/글이 지키는 규칙이고
        // (samples 전수 7,862줄 중 98.7%), 측정과 렌더가 갈리면 줄 수가 어긋난다.
        // 그래서 shrink 와 달리 `cell_inner_text_width` 안에서 여기에도 적용된다.
        let inner_width =
            crate::renderer::composer::cell_inner_text_width(cell_w, pad_left, pad_right, self.dpi);
        let line_seg_is_synthetic = |seg: &crate::model::paragraph::LineSeg| {
            seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        };
        let is_block_rowbreak_table = matches!(
            table.layout_page_break(),
            crate::model::table::TablePageBreak::RowBreak
        ) && !table.common.treat_as_char;
        let text_reflowed = self
            .render_normalization
            .borrow()
            .cell_frame_reflowed(table, cell);
        let direct_hwpx_stored_frame_cell =
            self.direct_hwpx_cell_has_declared_stored_frame(cell, table);
        let original_text_frame_cell = self.original_stored_text_frame_cell(cell, table, styles);
        let before_space_proves_local_origin = is_block_rowbreak_table
            && !self
                .render_normalization
                .borrow()
                .cell_frame_reflowed(table, cell)
            && self.stored_cell_paragraph_has_zero_before_origin(cell, 0, styles);
        let declared_opening_reset = self.declared_nested_opening_frame_reset(table);
        let joint_zero_origin_boundary = self.stored_joint_zero_origin_boundary(cell, table);
        let cell_uses_overlapping_line_boxes =
            crate::renderer::cell_uses_overlapping_line_boxes(&cell.paragraphs);
        let is_stored_frame_rewind = |prev: &crate::model::paragraph::LineSeg,
                                      cur: &crate::model::paragraph::LineSeg,
                                      current_para: usize,
                                      source_line: usize|
         -> bool {
            // 현재 문자 줄 소속으로 갱신된 표의 원본 vpos는 현재 물리 컷을
            // 인증하지 않는다. 같은 현재 유닛을 측정·수용·배치에서 사용한다.
            if text_reflowed {
                return false;
            }
            let profile = self.profile.get();
            // 생성 줄은 원점 해석에 남길 수 있어도 원본 쪽 컷의 증거가 아니다.
            // 보조 인증이 먼저 반환해 이 출처 검사를 우회하지 않게 한다.
            if line_seg_is_synthetic(prev) || line_seg_is_synthetic(cur) {
                return false;
            }
            // 공통 판별자가 원본 줄의 물리 경계를 입증했다면 직접 HWPX의
            // 선언 셀 span 휴리스틱과 무관하게 같은 경계를 유닛에 전달한다.
            // 원점0으로 시작하는 짧은 첫 프레임도 이어받는 줄을 소유한다.
            if self.stored_zero_origin_text_frame_break(table, cell, prev, cur) {
                return true;
            }
            if cell.paragraphs.get(current_para).is_some_and(|para| {
                self.stored_plain_zero_origin_line_boundary(cell, table, para, source_line)
            }) {
                return true;
            }
            if joint_zero_origin_boundary == Some((current_para, source_line)) {
                return true;
            }
            if source_line == 0 && declared_opening_reset == Some(current_para) {
                return true;
            }
            if self.stored_cell_reset_closes_body(cell, table, current_para, source_line, styles) {
                return true;
            }
            // Positive before-space is a valid local origin. A rewind from that
            // origin is a physical break only when the closing ink fits and the
            // successor's first line cannot fit the same body budget.
            let before_origin_frame_break = before_space_proves_local_origin
                && profile.hwpx_stored_layout()
                && cell.paragraphs.get(current_para).is_some_and(|para| {
                    (para.controls.is_empty()
                        || self.stored_cell_paragraph_has_zero_before_origin(
                            cell,
                            current_para,
                            styles,
                        ))
                        && !para.stored_text_partition_is_dirty()
                        && !para.cell_format_vpos_dirty
                })
                && (cur.vertical_pos == 0
                    || (source_line == 0
                        && self.stored_cell_paragraph_has_zero_before_origin(
                            cell,
                            current_para,
                            styles,
                        )))
                && {
                    let closing =
                        hwpunit_to_px(prev.vertical_pos.saturating_add(prev.line_height), self.dpi)
                            + pad_top
                            + pad_bottom;
                    let successor =
                        hwpunit_to_px(cur.vertical_pos.saturating_add(cur.line_height), self.dpi);
                    let body = self.current_body_area.get().3;
                    body > 0.0 && closing <= body && closing + successor > body
                };
            if !profile.hwp5_stored_pagination_layout()
                && !profile.hwp5_origin_hwpx()
                && !direct_hwpx_stored_frame_cell
                && !before_origin_frame_break
            {
                return false;
            }
            let prev_end = prev.vertical_pos.saturating_add(prev.line_height);
            if cur.vertical_pos < 0 || prev_end <= 0 || cur.vertical_pos >= prev_end {
                return false;
            }
            // [#5585] 줄 상자가 겹치는 사다리에서는 앞 줄 바닥보다 앞선 vpos 가 평범한
            // 한 걸음이다. 되감김은 앞 줄의 시작보다 뒤로 갈 때뿐이며, `line_reset_before`
            // 와 같은 계약을 저장 프레임 경계에도 적용한다(#7840: 148738070 p64→p65).
            if cell_uses_overlapping_line_boxes && cur.vertical_pos >= prev.vertical_pos {
                return false;
            }
            if before_origin_frame_break {
                return cur.vertical_pos < prev.vertical_pos;
            }
            // 원본의 쪽·단 시작 표지는 양수 원점에서도 물리 경계를 명시한다.
            if cur.vertical_pos < prev.vertical_pos
                && (cur.is_first_line_of_page() || cur.is_first_line_of_column())
            {
                return true;
            }
            if direct_hwpx_stored_frame_cell {
                // 선언 object frame이 없는 synthetic 표의 vpos reset은 물리 쪽
                // 경계를 증명하지 못한다. 실제 저장 표는 선언 높이가 있으므로
                // 기존 direct HWPX frame 계약을 그대로 따른다.
                // 안내 줄과 그림 줄의 상자는 겹칠 수 있다. 물리 쪽 경계는
                // 줄 상자의 끝이 아닌 저장 원점 자체가 되감길 때만 생긴다.
                return table.common.height > 0 && cur.vertical_pos < prev.vertical_pos;
            }
            // 한 쪽 중간에 시작한 1×1 저장 표는 첫 조각이 본문 절반보다
            // 작아도 물리 경계를 갖는다. 선언 상자가 직전 저장 줄의 잉크와
            // 상하 여백에서 정확히 끝나면 다음 reset은 그 상자의 이어받기다.
            // 정상 86712: 26188 + 1300 + 141 + 141 = 27770 HU.
            // 임의의 비율 대신 선언 frame과 실제 저장 끝의 동일성을 사용한다.
            // 컷이 실제 사용하는 패딩으로 동일성을 확인한다. 최소 셀 높이로
            // 패딩이 축소된 경로의 원시 선언만으로 frame을 승격하면 예약과
            // paint가 달라져 이어받기 뒤 문단과 겹친다(rowbreak p8).
            let stored_frame_end = hwpunit_to_px(prev_end, self.dpi) + pad_top + pad_bottom;
            if self.profile.get().hwp5_stored_pagination_layout()
                && table.row_count == 1
                && table.col_count == 1
                && table.common.height > 0
                && (hwpunit_to_px(table.common.height as i32, self.dpi) - stored_frame_end).abs()
                    <= hwpunit_to_px(2, self.dpi)
            {
                return true;
            }
            if self.stored_row_reset_closes_declared_frame(cell, table, prev) {
                return true;
            }
            // HWPX 저장 lineseg의 reset은 중첩 셀 로컬 좌표계일 수 있다
            // . HWP5 저장 계약 안에서도 작은 내부 표의 로컬 reset
            // (rowbreak-problem-pages.hwp: 9600→0HU)을 페이지 경계로 올리지
            // 않도록 직전 줄이 body 하단 절반에 도달한 경우만 인정한다.
            let body_height = self.current_body_area.get().3;
            let frame_floor = if body_height > 0.0 {
                body_height * 0.5
            } else {
                450.0
            };
            hwpunit_to_px(prev_end, self.dpi) >= frame_floor
        };
        let has_visible_text_with_nested_table =
            self.table_has_visible_text_with_nested_table(table);
        // [Task #700] vpos 동기화 가드와 동일 — 한컴 정상 인코딩(첫 문단 vpos=0) 한정.
        let cell_first_vpos = cell
            .paragraphs
            .first()
            .and_then(|p| p.line_segs.first().map(|s| s.vertical_pos))
            .unwrap_or(-1);
        // 첫 저장 줄의 문단 위 간격은 셀 좌표계의 이동이 아니다. 배치가 사용하는
        // 같은 원점에서 이 간격을 분리해, 뒤의 실제 저장 되감김도 보존한다.
        let cell_has_local_vpos_origin = !text_reflowed
            && (direct_hwpx_stored_frame_cell
                || before_space_proves_local_origin
                || cell_first_vpos == 0
                || (is_block_rowbreak_table
                    && (0..=500)
                        .contains(&self.stored_cell_initial_frame_origin_hu(cell, styles))));
        // [#5995] 셀 내부 vpos 사다리는 셀 콘텐츠 기준 좌표라 표 자신의 세로
        // 오프셋과 무관하다. 저자가 남긴 미세 오프셋(30269 문단 0.136: -98HU =
        // -0.03mm)이 `== 0` 판정으로 vpos 유닛 체계 전체를 끄면, 리셋(조각 경계)
        // 하드 브레이크가 사라지고 유닛이 재흐름 높이로 계산돼 조각 배분과 총
        // 높이가 저장 사다리(=한글 2020)에서 이탈한다. 반 mm 미만은 배치 의도가
        // 아니라 잔여값으로 보고 유지한다. render 쪽 게이트(table_partial.rs)와
        // 같은 완화다. 이 분기는 한컴 계산의 권위 입력 주장이 아니라 기존
        // 저장-배치 호환 경로(c7dbe8a2c)의 형상 완화다.
        // [#5585] `reset_before` 는 "앞 줄 **바닥**보다 앞선 vpos" 를 되감김으로 본다.
        // 줄 전진량이 줄 높이보다 작은 사다리(줄 상자가 서로 겹치는 문서)에서는 **평범한
        // 한 걸음**도 그 조건을 만족한다 — 148738070 실측: p2 vpos 9800 lh 1400(끝 11200)
        // → p3 vpos 10640. 840 전진인데 되감김으로 잡혀 조각이 거기서 끊긴다. 그 셀은
        // 933.5px 본문에 47~340px 만 담은 쪽을 12장 만들었다(한/글 7쪽, rhwp 16쪽).
        //
        // 진짜 되감김은 앞 줄의 **시작**보다 뒤로 간다(p5 45290 → p6 0). 다만 그 규칙을
        // 전역으로 세우면 게이트 8건이 깨진다(`overflow_cell` 2 · `off_canvas` 3 ·
        // `issue_2097` · row-cut 단위시험) — 되감김이 우연히 `[앞 줄 시작, 앞 줄 바닥)`
        // 구간에 떨어지는 문서가 있다. 그래서 **겹침 걸음이 계통적인 셀**에서만 좁힌다.
        // 셋 이상이면 "겹치는 줄 상자" 가 이 사다리의 서명이다. 한두 건은 우연이다.
        let preserve_linear_single_cell_vpos = !text_reflowed
            && is_block_rowbreak_table
            && table.row_count == 1
            && table.col_count == 1
            && (table.common.vertical_offset as i32).unsigned_abs() <= 141
            && cell_first_vpos >= 0;
        let use_vpos_unit_positions = !text_reflowed
            && is_block_rowbreak_table
            && ((table.row_count > 1 && has_visible_text_with_nested_table)
                || preserve_linear_single_cell_vpos);
        let vpos_origin = if preserve_linear_single_cell_vpos {
            self.stored_cell_initial_frame_origin_hu(cell, styles)
        } else {
            0
        };
        let normalized_vpos_px = |vertical_pos: i32| -> f64 {
            hwpunit_to_px((vertical_pos - vpos_origin).max(0), self.dpi)
        };
        let first_unit_lead =
            hwpunit_to_px(cell_first_vpos.max(0).saturating_sub(vpos_origin), self.dpi);
        let saved_unit_start_px =
            |vertical_pos: i32, first_unit: bool, leading_in_unit: f64| -> f64 {
                normalized_vpos_px(vertical_pos)
                    - if preserve_linear_single_cell_vpos || before_space_proves_local_origin {
                        if first_unit {
                            first_unit_lead
                        } else {
                            leading_in_unit
                        }
                    } else {
                        0.0
                    }
            };
        // [#7840] 저장 되감김(앞 줄 **시작**보다 앞선 vpos) 뒤의 줄은 새 좌표 프레임이다.
        // 이어받는 조각의 배치(table_partial)는 그 프레임의 첫 줄을 원점으로 저장 vpos 에
        // 줄을 놓는다. 측정이 셀 처음부터의 누적을 프레임 지역 vpos 와 비교하면 되감김 뒤의
        // 저장 간격이 늘 0 이 되어, 조각 예산이 배치보다 작아지고 그 차이만큼 뒤 개체가
        // 눌린다(148738070 4쪽 중첩 표 둘째 행 174.4 → 146.2px). 측정도 같은 프레임
        // 원점에서 간격을 채운다. 겹친 줄 상자의 한 걸음은 앞 줄 시작보다 앞서지 않는다.
        // 배치의 이어받기 스냅(table_partial `resumed_stored_frame_origin`)과 같은 대상:
        // 1×1 RowBreak 원본 셀의 인증된 저장 프레임. 셀 앞부분의 기존 측정은 그대로 둔다.
        let resumed_stored_frame_cell = is_block_rowbreak_table
            && table.row_count == 1
            && table.col_count == 1
            // 셀 안 표는 쪽 조각으로 이어받지 않는다 — 배치 스냅도 바깥 조각 표에만 있다.
            && !self
                .nested_table_ptrs
                .borrow()
                .contains(&(table as *const crate::model::table::Table as usize))
            && (self.profile.get().hwp5_stored_pagination_layout()
                || self.direct_hwpx_cell_preserves_stored_frame(cell, table))
            && !cell
                .paragraphs
                .iter()
                .any(|para| para.stored_text_partition_is_dirty());
        let stored_vpos_frames: Vec<(usize, usize, i32)> = if resumed_stored_frame_cell {
            let mut frames = Vec::new();
            let mut previous: Option<&crate::model::paragraph::LineSeg> = None;
            for (para_idx, para) in cell.paragraphs.iter().enumerate() {
                for (line_idx, seg) in para.line_segs.iter().enumerate() {
                    if line_seg_is_synthetic(seg) {
                        continue;
                    }
                    if previous.is_some_and(|prev| {
                        seg.vertical_pos < prev.vertical_pos
                            && (self.native_intra_paragraph_source_restart(
                                table, cell, para_idx, line_idx,
                            ) || is_stored_frame_rewind(prev, seg, para_idx, line_idx))
                    }) {
                        // 내용 좌표의 새 원점을 이전 프레임의 누적 유닛 뒤에 잇는다.
                        // 이 변환은 물리 쪽 나눔을 강제하지 않는다. 실제 쪽 수용은
                        // 원본 개체 프레임을 닫는 독립 인증과 스캐너가 결정한다.
                        frames.push((para_idx, line_idx, seg.vertical_pos.max(0)));
                    }
                    previous = Some(seg);
                }
            }
            frames
        } else {
            Vec::new()
        };
        let snaps_to_stored_frame = |para_idx: usize, line_idx: usize| -> bool {
            use_vpos_unit_positions
                || (resumed_stored_frame_cell
                    && stored_vpos_frames
                        .iter()
                        .any(|frame| (frame.0, frame.1) <= (para_idx, line_idx)))
        };
        let stored_unit_start_px = |units: &[CellUnit],
                                    vertical_pos: i32,
                                    first_unit: bool,
                                    leading_in_unit: f64,
                                    para_idx: usize,
                                    line_idx: usize|
         -> f64 {
            let Some(&(frame_para, frame_line, origin)) =
                stored_vpos_frames
                    .iter()
                    .rev()
                    .find(|(frame_para, frame_line, _)| {
                        (*frame_para, *frame_line) <= (para_idx, line_idx)
                    })
            else {
                return saved_unit_start_px(vertical_pos, first_unit, leading_in_unit);
            };
            let frame_base: f64 = units
                .iter()
                .filter(|unit| (unit.para_idx, unit.vis_start) < (frame_para, frame_line))
                .map(|unit| unit.height)
                .sum();
            // 배치 스냅처럼 표 호스트 문단은 앞 간격을 미리 빼지 않는다.
            let hosts_table = cell.paragraphs.get(para_idx).is_some_and(|para| {
                para.controls
                    .iter()
                    .any(|control| matches!(control, Control::Table(_)))
            });
            // 프레임 기준과 유닛 누적은 같은 값을 다른 덧셈 순서로 얻는다. 부동소수 끝자리만
            // 앞선 목표를 저장 간격으로 읽으면 간격 없는 줄에 vpos_gap_before 가 서서 꼬리
            // 되감기가 조각을 일찍 끊는다(1382000 33쪽 59 → 57).
            const FRAME_SNAP_FP_EPSILON_PX: f64 = 1e-6;
            frame_base + hwpunit_to_px((vertical_pos - origin).max(0), self.dpi)
                - if hosts_table { 0.0 } else { leading_in_unit }
                - FRAME_SNAP_FP_EPSILON_PX
        };
        let para_count = cell.paragraphs.len();
        let cell_has_visible_content = cell
            .paragraphs
            .iter()
            .any(|p| !p.text.trim().is_empty() || !p.controls.is_empty());
        // Native HWP5 RowBreak 표에는 문단 기준 Square/Tight/Through 개체 사이에,
        // 실제 줄간격이 아니라 개체 anchor를 저장한 연속 빈 문단 사다리가 남을 수 있다.
        // 이를 일반 em line으로 누적하면 row cut의 physical footprint가 Hancom보다 커져
        // 다음 개체 owner가 한 page 늦어진다 (59043 p11/p12). 단일 빈 줄은 저자가
        // 의도한 여백일 수 있으므로, 양쪽이 non-inline flow 문단인 2개 이상 run만 대상이다.
        // [#5880] 직접 HWPX 도 같은 anchor 사다리를 남긴다 — 1×1 RowBreak 본문 칸의
        // 빈 줄 보존(preserve_forward_stored_empty_spacer 확장)이 legacy collapse 를
        // 대체하면서, 개체 사이 anchor run 까지 살아나면 issue3637 표본이 31→32쪽이
        // 된다(실측). run≥2 + 양쪽 non-inline flow 라는 기존 판별은 그대로 쓴다.
        let native_hwp5_rowbreak_float_ladder =
            (self.profile.get().hwp5_stored_pagination_layout()
                || self.profile.get().hwpx_stored_layout())
                && is_block_rowbreak_table;
        // [#5880] 이 셀의 저장 사다리에 쪽 스케일 프레임 리셋(직전 문단 끝이 본문
        // 높이의 70% 이상 내려간 뒤 vpos 되감김)이 있는가 — 한글이 이 칸을 여러
        // 쪽으로 조각내며 저장했다는 증거. 본문 높이를 모르면 판정하지 않는다(작은
        // 상자의 로컬 리셋을 쪽 프레임으로 오인하면 issue3637 계열이 +1쪽 된다).
        let cell_has_page_scale_frame_reset = {
            // 기준은 `current_body_area` 가 아니라 **표 선언 높이**다 — 전자는 셀
            // 유닛 캐시가 본문 영역 설정 전에 계산되면 0 이라 판정이 호출 순서에
            // 따라 흔들린다(2737927 8쪽↔7쪽 플레이크 실측). 쪽 스케일 틀(선언
            // ≥ 800px)만 대상이고, 그보다 작은 데이터 박스는 로컬 리셋을 쪽
            // 프레임으로 오인하지 않도록 처음부터 제외한다(issue3637 +1쪽).
            let declared_px =
                hwpunit_to_px(table.common.height.min(i32::MAX as u32) as i32, self.dpi);
            let frame_floor = if declared_px >= 800.0 {
                declared_px * 0.7
            } else {
                f64::INFINITY
            };
            cell.paragraphs.windows(2).any(|pair| {
                match (
                    pair[0]
                        .line_segs
                        .iter()
                        .rev()
                        .find(|seg| !line_seg_is_synthetic(seg)),
                    pair[1]
                        .line_segs
                        .iter()
                        .find(|seg| !line_seg_is_synthetic(seg)),
                ) {
                    (Some(prev), Some(cur)) => {
                        let prev_end = prev.vertical_pos.saturating_add(prev.line_height);
                        cur.vertical_pos >= 0
                            && cur.vertical_pos < prev_end
                            && hwpunit_to_px(prev_end, self.dpi) >= frame_floor
                    }
                    _ => false,
                }
            })
        };
        // [#5880] 칸 전체 저장 사다리가 자명하게 선형-정확한가 — 이웃 문단마다
        // (프레임 리셋 제외) `cur.vpos - prev_last.vpos == prev_last.lh + prev_last.ls`
        // (±2HU). 2737927 처럼 균일 사다리(+2800HU)를 저장한 칸만 통과하고, 어긋난
        // 델타가 있는 칸(issue3637 계열 — 상쇄 위에 선 쪽수)은 걸러진다.
        let cell_ladder_uniform_exact = cell.paragraphs.windows(2).all(|pair| {
            match (
                pair[0]
                    .line_segs
                    .iter()
                    .rev()
                    .find(|seg| !line_seg_is_synthetic(seg)),
                pair[1]
                    .line_segs
                    .iter()
                    .find(|seg| !line_seg_is_synthetic(seg)),
            ) {
                (Some(prev), Some(cur)) => {
                    let prev_end = i64::from(prev.vertical_pos) + i64::from(prev.line_height);
                    if i64::from(cur.vertical_pos) < prev_end {
                        // 프레임 리셋 — 선형성 판정에서 제외.
                        return true;
                    }
                    let delta = i64::from(cur.vertical_pos) - i64::from(prev.vertical_pos);
                    let slot = i64::from(prev.line_height) + i64::from(prev.line_spacing.max(0));
                    (delta - slot).abs() <= 2
                }
                _ => true,
            }
        });
        let authenticated_hwpx_frame = self.direct_hwpx_cell_preserves_stored_frame(cell, table);
        let plain_empty_paragraph: Vec<bool> = cell
            .paragraphs
            .iter()
            .map(|p| p.text.trim().is_empty() && p.controls.is_empty())
            .collect();
        let other_non_inline_flow_paragraph: Vec<bool> = cell
            .paragraphs
            .iter()
            .map(|p| {
                self.paragraph_cell_other_non_inline_control_heights(&p.controls)
                    .iter()
                    .any(|(_, height)| *height > 0.5)
            })
            .collect();
        let cell_has_stored_square_picture_flow =
            self.profile.get().hwp5_stored_pagination_layout()
                && cell.paragraphs.iter().enumerate().any(|(para_idx, para)| {
                    para.controls.iter().enumerate().any(|(control_idx, _)| {
                        stored_square_picture_has_adjacent_text(cell, para_idx, control_idx)
                    })
                });
        let mut units: Vec<CellUnit> = Vec::new();
        let split_non_inline_extra =
            |extra_h: f64, top_and_bottom_h: f64, other_h: f64| -> (f64, f64) {
                if extra_h <= 0.5 {
                    return (0.0, 0.0);
                }
                if top_and_bottom_h <= 0.5 {
                    return (0.0, extra_h);
                }
                if other_h <= 0.5 {
                    return (extra_h, 0.0);
                }
                let total_h = top_and_bottom_h + other_h;
                let top_extra = extra_h * (top_and_bottom_h / total_h);
                (top_extra, extra_h - top_extra)
            };
        let append_fragment_units =
            |units: &mut Vec<CellUnit>, para_idx: usize, mut non_inline_h: f64| {
                const FILLER_UNIT_PX: f64 = 16.0;
                while non_inline_h > 0.5 {
                    let h = non_inline_h.min(FILLER_UNIT_PX);
                    units.push(CellUnit {
                        height: h,
                        following_line_advance: 0.0,
                        reflowed_line_slot: false,
                        hard_break_before: false,
                        stored_frame_break_before: false,
                        page_frame_reset_before: false,
                        vpos_gap_before: false,
                        para_idx,
                        vis_start: 0,
                        vis_end: 0,
                        nested_row: None,
                        nested_row_flow_edges: None,
                        nested_table_fragment: None,
                        mixed_nested_fragment: false,
                        mixed_nested_trailing: false,
                        mixed_nested_content_height: 0.0,
                        mixed_nested_recursive: false,
                        mixed_nested_starts_after_table: false,
                        mixed_nested_source_para_idx: None,
                        recursive_block_prelude_role: RecursiveBlockPreludeRole::None,
                        top_and_bottom_flow: false,
                        empty_spacer: false,
                        owns_stored_closing_line: false,
                        nested_host_closing_line_height: 0.0,
                        non_inline_control_range: None,
                        host_trailing_spacing_charged: false,
                        carried_float_lead: 0.0,
                    });
                    non_inline_h -= h;
                }
            };
        let append_atomic_unit =
            |units: &mut Vec<CellUnit>,
             para_idx: usize,
             non_inline_h: f64,
             tb_range: Option<(usize, usize)>| {
                if non_inline_h <= 0.5 {
                    return;
                }
                units.push(CellUnit {
                    height: non_inline_h,
                    following_line_advance: 0.0,
                    reflowed_line_slot: false,
                    hard_break_before: false,
                    stored_frame_break_before: false,
                    page_frame_reset_before: false,
                    vpos_gap_before: false,
                    para_idx,
                    vis_start: 0,
                    vis_end: 0,
                    nested_row: None,
                    nested_row_flow_edges: None,
                    nested_table_fragment: None,
                    mixed_nested_fragment: false,
                    mixed_nested_trailing: false,
                    mixed_nested_content_height: 0.0,
                    mixed_nested_recursive: false,
                    mixed_nested_starts_after_table: false,
                    mixed_nested_source_para_idx: None,
                    recursive_block_prelude_role: RecursiveBlockPreludeRole::None,
                    top_and_bottom_flow: true,
                    empty_spacer: false,
                    owns_stored_closing_line: false,
                    // [#4468] 쪽을 걸친 셀에서 TopAndBottom 그림이 앞·뒤 조각에 중복
                    // 페인트되지 않도록, atomic unit 을 control identity 로 표지한다.
                    // Square 경로와 같이 그 control 의 **첫** unit 을 품은 cut 만 emit 한다.
                    nested_host_closing_line_height: 0.0,
                    non_inline_control_range: tb_range,
                    host_trailing_spacing_charged: false,
                    carried_float_lead: 0.0,
                });
            };
        let append_non_inline_units = |units: &mut Vec<CellUnit>,
                                       para_idx: usize,
                                       extra_h: f64,
                                       top_and_bottom_h: f64,
                                       other_h: f64,
                                       tb_range: Option<(usize, usize)>|
         -> std::ops::Range<usize> {
            let (top_extra_h, other_extra_h) =
                split_non_inline_extra(extra_h, top_and_bottom_h, other_h);
            // TopAndBottom flow 는 그림/도형이 통째로 다음 조각에 넘어가야 해서 atomic 으로
            // 유지한다. Square/Tight/Through flow 는 텍스트 박스 꼬리가 페이지를 걸쳐
            // 이어질 수 있으므로 기존 fragment 모델을 유지한다.
            let other_start = units.len();
            append_fragment_units(units, para_idx, other_extra_h);
            let other_end = units.len();
            append_atomic_unit(units, para_idx, top_extra_h, tb_range);
            other_start..other_end
        };
        // 기존 16px generic fragment의 높이·개수·순서는 그대로 두고, 각 fragment가
        // 겹치는 Square/Tight/Through source control range만 복원한다. TopAndBottom
        // atomic unit 은 `tb_range` 로 control identity 를 붙인다 .
        let tag_other_non_inline_control_units =
            |units: &mut [CellUnit], range: std::ops::Range<usize>, controls: &[(usize, f64)]| {
                if range.is_empty() || controls.is_empty() {
                    return;
                }
                let source_h: f64 = controls.iter().map(|(_, height)| *height).sum();
                let represented_h: f64 = units[range.clone()].iter().map(|unit| unit.height).sum();
                if source_h <= 0.5 || represented_h <= 0.5 {
                    return;
                }
                // TopAndBottom과 섞인 문단에서는 기존 비례 분할로 other flow가
                // 축소되어 있으므로, current unit 좌표를 source other-flow 좌표로
                // 환산한 뒤 겹치는 control 범위를 기록한다.
                let scale = represented_h / source_h;
                let mut rendered_offset = 0.0;
                for unit in &mut units[range] {
                    let source_start = rendered_offset / scale;
                    let source_end = (rendered_offset + unit.height) / scale;
                    let mut control_start = 0.0;
                    let mut first = None;
                    let mut last = None;
                    for (control_idx, control_h) in controls {
                        let control_end = control_start + control_h;
                        if control_end > source_start + 0.001 && control_start < source_end - 0.001
                        {
                            first.get_or_insert(*control_idx);
                            last = Some(*control_idx);
                        }
                        control_start = control_end;
                    }
                    unit.non_inline_control_range = first.zip(last);
                    rendered_offset += unit.height;
                }
            };
        let stored_square_picture_control_range = |para_idx: usize| {
            let controls = &cell.paragraphs[para_idx].controls;
            let mut first = None;
            let mut last = None;
            for (control_idx, _) in controls.iter().enumerate().filter(|(control_idx, _)| {
                stored_square_picture_has_adjacent_text(cell, para_idx, *control_idx)
            }) {
                first.get_or_insert(control_idx);
                last = Some(control_idx);
            }
            first.zip(last)
        };
        let attach_stored_square_picture_owner = |units: &mut [CellUnit], para_idx: usize| {
            let Some(control_range) = stored_square_picture_control_range(para_idx) else {
                return;
            };
            // The source line unit owns the picture. Generic flow filler units are appended
            // after this point and must not become the picture owner of every continuation.
            if let Some(unit) = units.iter_mut().find(|unit| {
                unit.para_idx == para_idx
                    && unit.vis_start < unit.vis_end
                    && unit.nested_row.is_none()
                    && !unit.mixed_nested_fragment
            }) {
                unit.non_inline_control_range = Some(control_range);
            }
        };
        // [hwpx-cowork] X2 flow0: 본문 소유 자식의 높이는 행의 칸 줄 유닛과 별도다.
        let fixed_child_para = self.fixed_cell_rowbreak_paragraph(table, cell);
        for (pi, p) in cell.paragraphs.iter().enumerate() {
            let para_unit_start = units.len();
            let source_controls: &[Control] = if fixed_child_para == Some(pi) { &[] } else { &p.controls };
            let stored_picture_flow = (!self.profile.get().session_edited()
                && (self.profile.get().hwp5_stored_pagination_layout()
                    || self.profile.get().hwpx_stored_layout())
                && !self
                    .render_normalization
                    .borrow()
                    .cell_frame_reflowed(table, cell))
            .then(|| {
                crate::renderer::float_placement::stored_partitioned_picture_cell_flow(cell, table)
            })
            .flatten();
            if let Some(flow) = stored_picture_flow {
                for (index, &(control_index, height)) in flow.controls.iter().enumerate() {
                    let last = index + 1 == flow.controls.len();
                    let height = height
                        + if index + 1 == flow.opening_count {
                            flow.opening_slack_hu
                        } else {
                            0
                        }
                        + if last { flow.closing_line_height_hu } else { 0 };
                    append_atomic_unit(
                        &mut units,
                        pi,
                        hwpunit_to_px(height, self.dpi),
                        Some((control_index, control_index)),
                    );
                    let unit = units.last_mut().expect("positive picture flow height");
                    unit.hard_break_before = index == flow.opening_count;
                    unit.stored_frame_break_before = index == flow.opening_count;
                    if last {
                        unit.vis_end = 1;
                    }
                }
                continue;
            }
            // [#6697] 문단 기준 자리차지 중첩 표의 `vertOffset` 몫은 **호스트가 칸의
            // 마지막 문단일 때만** 흐름 계상에 싣는다. 뒤에 형제 문단이 있으면 한/글은
            // 그 몫으로 뒷내용을 밀지 않는다 — 밀면 59043 p36 의 `□ 편익` 이 p37 로
            // 넘어간다(한/글 2024 오라클은 `②피규제 이외 일반국민` 과 같은 쪽).
            // 마지막 문단이면 그 몫은 칸 내용 하단을 늘릴 뿐이라 80550 의 잘린
            // 표 꼬리(`총편익`·`연간균등순비용` 59자)가 살아난다.
            let host_is_cell_last_para = pi + 1 == cell.paragraphs.len();
            let is_block_rowbreak = matches!(
                table.layout_page_break(),
                crate::model::table::TablePageBreak::RowBreak
            ) && !table.common.treat_as_char;
            let (para_top_and_bottom_h, summed_para_other_non_inline_h) =
                self.paragraph_cell_non_inline_control_flow_parts(source_controls, Some(cell.width));
            // 문단 호스트와 CellUnit이 캡션까지 포함한 같은 물리 띠를 쓴다.
            // 호스트 줄·끝 줄간격은 이 띠와 겹치므로 별도 개체 슬롯이 아니다.
            let picture_host_advance = (fixed_child_para != Some(pi))
                .then(|| crate::renderer::float_placement::reflow_picture_host_advance(p, self.dpi))
                .flatten();
            let para_top_and_bottom_h =
                para_top_and_bottom_h.max(picture_host_advance.unwrap_or(0.0));
            let stored_square_picture_controls: Vec<usize> = p
                .controls
                .iter()
                .enumerate()
                .filter_map(|(control_idx, _)| {
                    stored_square_picture_has_adjacent_text(cell, pi, control_idx)
                        .then_some(control_idx)
                })
                .collect();
            // A verified empty guide owns no image-height reservation. A distinct
            // source row still owns its exact advance to the following paragraph.
            let collapse_stored_square_picture_source_line = native_hwp5_rowbreak_float_ladder
                && p.text.trim().is_empty()
                && p.controls.len() == 1
                && stored_square_picture_controls.len() == 1
                && matches!(p.controls.first(), Some(Control::Picture(_)))
                && (!self.profile.get().hwp5_stored_pagination_layout()
                    || stored_square_picture_empty_anchor_advance(cell, pi, styles, self.dpi)
                        .is_none());
            let stored_square_picture_flow_h: f64 = stored_square_picture_controls
                .iter()
                .filter_map(|&control_idx| p.controls.get(control_idx))
                .filter_map(|control| match control {
                    Control::Picture(picture) => {
                        Some(self.cell_non_inline_control_flow_height(&picture.common))
                    }
                    _ => None,
                })
                .sum();
            // [#7500] 저장 줄이 없는 공백 문단도 나란히 놓인 그림 띠를 한 번만 센다 — 측정과
            // 배치는 그림을 가로로 늘어놓은 높이를 쓰는데, 합산하면 행 나눔 장부만 그
            // 띠를 그림 수만큼 부풀려 행이 쪽에 못 들어간다.
            let no_stored_ladder = crate::renderer::para_has_no_stored_line_segs(p);
            let parallel_other_band = if (native_hwp5_rowbreak_float_ladder || no_stored_ladder)
                && p.text.trim().is_empty()
                && !p.text.contains(['\r', '\n'])
            {
                self.paragraph_parallel_other_non_inline_flow_band_height(&p.controls)
            } else {
                None
            };
            // 겹침 허용 안 함으로 쌓인 그림은 합산 대신 쌓인 범위를 센다 — 배치·정렬과
            // 같은 쌓기 결과를 써서 나란히 놓인 열을 두 번 세지 않는다.
            let no_overlap_stack_band = parallel_other_band.is_none().then(|| {
                crate::renderer::float_placement::cell_paragraph_no_overlap_square_stack(
                    &cell.paragraphs,
                    pi,
                    self.dpi,
                )
                .map(|stack| stack.bottom)
            });
            let para_other_non_inline_h = (parallel_other_band
                .or(no_overlap_stack_band.flatten())
                .unwrap_or(summed_para_other_non_inline_h)
                - stored_square_picture_flow_h)
                .max(0.0);
            let para_other_non_inline_controls =
                self.paragraph_cell_other_non_inline_control_heights(source_controls);
            let para_other_non_inline_controls: Vec<(usize, f64)> = para_other_non_inline_controls
                .into_iter()
                .filter(|(control_idx, _)| !stored_square_picture_controls.contains(control_idx))
                .collect();
            let para_non_inline_h = para_top_and_bottom_h + para_other_non_inline_h;
            let comp =
                self.compose_cell_unit_paragraph(p, cell.text_direction, cell.composition_line_wrap(crate::renderer::px_to_hwpunit(inner_width, self.dpi)), inner_width, styles);
            // 재조판 좌표 뷰의 임시 복사본을 원본 주소 기반 캐시에 넘기지 않는다.
            let frame_paragraph = comp.paragraph_with_frame_geometry(p);
            let p = frame_paragraph.as_ref();
            let para_style = styles.para_styles.get(p.para_shape_id as usize);
            let is_empty_spacer_para = p.text.trim().is_empty() && source_controls.is_empty();
            // This source relation is certified from the two unchanged
            // paragraphs. Editing another paragraph does not invalidate it.
            let stored_empty_successor_geometry =
                (self.profile.get().hwp5_stored_pagination_layout()
                    || self.profile.get().hwpx_stored_layout())
                .then(|| {
                    crate::renderer::float_placement::stored_empty_successor_geometry(
                        &cell.paragraphs,
                        pi,
                        styles,
                        self.dpi,
                    )
                })
                .flatten();
            let stored_empty_successor_advance = stored_empty_successor_geometry
                .as_ref()
                .map(|geometry| geometry.advance);
            let closing_empty_line_advance = is_empty_spacer_para
                .then(|| {
                    self.stored_closing_empty_line_advance_hu(
                        table,
                        cell,
                        pi,
                        cell.paragraphs[pi]
                            .line_segs
                            .first()
                            .zip(
                                cell.paragraphs
                                    .get(pi + 1)
                                    .and_then(|next| next.line_segs.first()),
                            )
                            .is_some_and(|(line, next)| {
                                is_stored_frame_rewind(line, next, pi + 1, 0)
                            }),
                        styles,
                    )
                })
                .flatten();
            let stored_frame_empty_advance = authenticated_hwpx_frame
                .then(|| self.stored_empty_line_advance_hu(cell, pi))
                .flatten()
                .or(closing_empty_line_advance)
                .map(|advance| hwpunit_to_px(advance, self.dpi));
            // [#6923] 겹침 걸음 사다리(음수 line_spacing)의 빈 줄은 접지 않는다 — 저장
            // 사다리가 그 줄의 점유를 직접 말한다. 규칙과 근거는
            // `crate::renderer::stored_overlap_spacer_advance_hu` 에 한 곳으로 있고,
            // 배치(`layout_horizontal_cell_paragraphs`)가 같은 결과를 소비한다.
            let stored_overlap_spacer_advance_px: Option<f64> = if cell_uses_overlapping_line_boxes
                && self.profile.get().hwp5_stored_pagination_layout()
            {
                crate::renderer::stored_overlap_spacer_advance_hu(&cell.paragraphs, pi)
                    .map(|hu| hwpunit_to_px(hu, self.dpi))
            } else {
                None
            };
            let preserve_forward_stored_empty_spacer = {
                let profile = self.profile.get();
                // [#5880] 직접 HWPX 는 여러 쪽에 걸쳐 조각나는 1×1 RowBreak 본문
                // 칸(쪽 스케일 프레임 리셋 실재 + 사다리 전체 선형-정확)으로 한정해
                // 보존한다 — 2737927 의 빈 Enter(lh=1400, 사다리 +2800 정확)를
                // 0높이로 접으면 컷 회계가 조각당 빈 줄 합(~100px)만큼 과적재해
                // 조각 말미 줄·표가 clip 소실된다(-125자, 쪽수 7 vs 한글 8).
                // 말미 빈 문단 run 은 제외(뒤에 가시 내용이 남은 빈 줄만) —
                // 한글에 없는 빈 쪽이 생긴다.
                (profile.hwp5_stored_pagination_layout()
                    || profile.hwp5_origin_hwpx()
                    || stored_frame_empty_advance.is_some()
                    || (profile.hwpx_stored_layout()
                        && is_block_rowbreak
                        && table.row_count == 1
                        && table.col_count == 1
                        && cell_has_page_scale_frame_reset
                        && cell_ladder_uniform_exact
                        && cell.paragraphs[pi + 1..]
                            .iter()
                            .any(|q| !q.text.trim().is_empty() || !q.controls.is_empty())))
                    && is_empty_spacer_para
                    && matches!(p.line_segs.as_slice(), [seg] if !line_seg_is_synthetic(seg))
                    && match (p.line_segs.first(), cell.paragraphs.get(pi + 1)) {
                        // [#7086] 다음 문단이 **저장 LINE_SEG 를 아예 갖지 않으면** 그
                        // vpos 로는 이 빈 줄을 판정할 수 없다(비교할 좌표가 없다). 대신
                        // **앞 문단의 저장 슬롯**이 이 문단의 vpos 에 정확히 닿는지 본다 —
                        // 156060125 2쪽: p[16](vpos=0 lh=2982 ls=752) 의 슬롯 끝 3734 가
                        // p[17].vpos 와 일치하고, p[18] 은 seg 가 없다. 이 빈 줄을 0 으로
                        // 접으면 그 아래 쪽 전체가 11.8px 위로 올라간다(정본 대비 −21px 중
                        // 큰 성분). 앞 슬롯이 어긋나면 종전대로 접는다.
                        (Some(seg), Some(next_para))
                            if next_para.line_segs.is_empty() && pi > 0 =>
                        {
                            let prev_slot_lands_here = cell.paragraphs[pi - 1]
                                .line_segs
                                .last()
                                .is_some_and(|prev| {
                                    !line_seg_is_synthetic(prev) && prev.line_height > 0 && {
                                        let slot = i64::from(prev.vertical_pos)
                                            + i64::from(prev.line_height)
                                            + i64::from(prev.line_spacing.max(0));
                                        (slot - i64::from(seg.vertical_pos)).abs() <= 2
                                    }
                                });
                            seg.line_height > 0 && prev_slot_lands_here
                        }
                        // [#6925] 다음 문단이 개체를 품으면 그 vpos 는 개체 배치 좌표라
                        // 빈 줄의 독립 줄박스 증거로 쓰지 않는다 — 다만 **전진이 이 빈 줄의
                        // 슬롯과 정확히 같으면**(±2HU) 그 좌표가 곧 빈 줄 다음 자리다.
                        // 148751598 p[8](lh=800 ls=392, 전진 1192)이 그 경우이며, 접으면
                        // 뒤의 표가 15.9px 위로 올라간다.
                        (Some(seg), Some(next_para))
                            if !next_para.controls.is_empty()
                                && profile.hwp5_stored_pagination_layout()
                                && seg.line_height > 0 =>
                        {
                            next_para.line_segs.first().is_some_and(|next| {
                                !line_seg_is_synthetic(next) && {
                                    let forward =
                                        i64::from(next.vertical_pos) - i64::from(seg.vertical_pos);
                                    let slot = i64::from(seg.line_height)
                                        + i64::from(seg.line_spacing.max(0));
                                    (forward - slot).abs() <= 2
                                }
                            })
                        }
                        (Some(seg), Some(next_para)) if next_para.controls.is_empty() => {
                            match next_para.line_segs.first() {
                                Some(next) if !line_seg_is_synthetic(next) => {
                                    let full_line_box = seg.line_height > 0
                                        && next.line_height > 0
                                        && i64::from(seg.line_height) * 4
                                            >= i64::from(next.line_height) * 3;
                                    // [#5880] 직접 HWPX 는 이 빈 줄의 저장 슬롯이
                                    // 정확히 lh+ls 인 경우만(±2HU) 인정한다 —
                                    // 사다리가 접힌 빈 줄을 걸러 한 쪽에 들어가는
                                    // 문서의 쪽수를 지킨다.
                                    let forward =
                                        i64::from(next.vertical_pos) - i64::from(seg.vertical_pos);
                                    let slot = i64::from(seg.line_height)
                                        + i64::from(seg.line_spacing.max(0));
                                    let hwpx_exact_slot = !profile.hwpx_stored_layout()
                                        || profile.hwp5_origin_hwpx()
                                        || (forward - slot).abs() <= 2;
                                    // [#6925] `full_line_box` 는 **다음 문단 높이의 75%**
                                    // 라는 대리 지표다 — 빈 줄 자신이 얼마를 차지하는지는
                                    // 사다리가 직접 말한다. 저장 전진이 이 문단의 슬롯
                                    // (lh+ls)과 정확히 같으면(±2HU) 그 빈 줄은 자기 줄박스를
                                    // 온전히 점유한 것이다. 148751598 1쪽의 빈 문단 다섯은
                                    // 전부 정확히 일치하는데(1492/896/1788/1192/884), 그중
                                    // 둘은 다음 줄이 커서(1000 vs 1500 · 600 vs 1500) 75%
                                    // 규칙에 걸려 접혔고 그만큼 뒤 문단이 위로 당겨졌다
                                    // (표에 이르러 정본 대비 −67.3px).
                                    //
                                    // 접힌 빈 줄은 이 검사를 통과하지 못한다 — 사다리가
                                    // 자기 슬롯보다 덜 전진하기 때문이다. HWPX 는 종전
                                    // `hwpx_exact_slot` 계약을 그대로 둔다.
                                    let stored_slot_exact = profile.hwp5_stored_pagination_layout()
                                        && seg.line_height > 0
                                        && (forward - slot).abs() <= 2;
                                    (full_line_box || stored_slot_exact)
                                        && hwpx_exact_slot
                                        && next.vertical_pos
                                            >= seg.vertical_pos.saturating_add(seg.line_height)
                                }
                                _ => false,
                            }
                        }
                        _ => false,
                    }
            };
            let preserve_vpos_empty_spacer = is_empty_spacer_para
                && ((preserve_linear_single_cell_vpos
                    && p.line_segs.len() == 1
                    && p.line_segs
                        .first()
                        .is_some_and(|seg| seg.vertical_pos >= cell_first_vpos))
                    // #2430 물리 16쪽의 1×1 비인라인 표는 vertical_offset이
                    // 1801HU라 선형 vpos 모드가 아니지만, p[0] 빈 Enter 뒤의
                    // p[1]이 0→1800HU로 전진하고 빈 줄 높이도 다음 본문 줄의
                    // 82%다. 이 저장 순방향 full-line box는 overlay가 아니므로
                    // 0높이로 접지 않는다. 반면 작은 장식 간격용 빈 문단은 기존
                    // collapse를 유지한다(hwpx_sample2.hwp: 500~600/1000HU).
                    // 다음 문단이 중첩 control을 host하면 그 vpos는 control 배치
                    // 좌표이므로 빈 Enter의 독립 줄박스 증거로 사용하지 않는다.
                    || preserve_forward_stored_empty_spacer);
            // 저장 프레임의 빈 오버레이만 접는다. 물리 프레임을 갱신한 빈
            // 문단은 현재 줄 상자와 앞 간격을 소유하며 유닛에서 지울 수 없다.
            let legacy_single_cell_empty_spacer = !text_reflowed
                && is_block_rowbreak
                && table.row_count == 1
                && table.col_count == 1
                && is_empty_spacer_para
                && cell_has_visible_content
                && !preserve_vpos_empty_spacer
                // [#6776] 저장 좌표가 없는 HWP5 원본/계보 HWPX 빈 문단은 겹침용
                // overlay라는 근거가 없다. 원문 글자 크기와 줄 간격으로 만든
                // 줄박스를 보존한다. 합성 LINE_SEG도 저장 좌표로 취급하지 않는다.
                // 원본과 자기-export HWPX에 같은 계약을 적용한다.
                && !(self.profile.get().hwp5_stored_pagination_layout()
                    && crate::renderer::para_has_no_stored_line_segs(p))
                // [hwpx-cowork] 2026-12-01 K9e: 같은 계약을 저장 줄 없는 HWPX 빈 문단에도 — 겹침용이라는 근거(저장 좌표)가 없으면 줄 상자를 둔다.
                // 한/글 2022 실측 mwoip 구역 3 표 1251(1×1, 행 나눔): 칸 끝 빈 문단 9 = 둘째 조각 vpos 6500·높이 1000,
                // 조각 7782 = 141 + 6500 + 1000 + 141(엔진 종전 0줄로 접어 6782).
                && !crate::renderer::para_has_no_stored_line_segs(p);
            let collapse_native_float_ladder_spacer = if native_hwp5_rowbreak_float_ladder
                && is_empty_spacer_para
                && cell_has_visible_content
            {
                let run_start = (0..pi)
                    .rev()
                    .find(|&idx| !plain_empty_paragraph[idx])
                    .map_or(0, |idx| idx + 1);
                let run_end = ((pi + 1)..para_count)
                    .find(|&idx| !plain_empty_paragraph[idx])
                    .unwrap_or(para_count);
                run_end - run_start >= 2
                    && run_start > 0
                    && run_end < para_count
                    && other_non_inline_flow_paragraph[run_start - 1]
                    && other_non_inline_flow_paragraph[run_end]
            } else {
                false
            };
            let collapse_stored_square_picture_empty_run = is_block_rowbreak
                && cell_has_stored_square_picture_flow
                && stored_nested_table_empty_wrap_spacer(cell, pi);
            // Saved side lines in an already represented object band do not
            // own an additional sequential advance. The existing band owner
            // applies to picture flow too, not just nested-table flow.
            // Standalone empty paragraphs keep their successor advance.
            let stored_empty_successor_geometry = stored_empty_successor_geometry.filter(|_| {
                !collapse_stored_square_picture_empty_run && !collapse_native_float_ladder_spacer
            });
            let stored_empty_successor_advance = stored_empty_successor_geometry
                .as_ref()
                .map(|geometry| geometry.advance);
            // [#6923] 저장 전진량이 있는 겹침 걸음 빈 줄은 접지 않는다 — 접으면 유닛의
            // 가시 범위가 비어 배치 루프가 이 문단을 통째로 건너뛰고(`start_line >=
            // end_line`) 흐름이 전진하지 않는다. 그러면 측정만 커지고 내용은 제자리라
            // 조각 상자와 내용이 갈린다.
            let collapse_empty_rowbreak_spacer = (legacy_single_cell_empty_spacer
                || collapse_native_float_ladder_spacer
                || collapse_stored_square_picture_empty_run)
                && stored_overlap_spacer_advance_px.is_none()
                && closing_empty_line_advance.is_none();
            let is_last_para = pi + 1 == para_count;
            // [Task #1488] 가시 텍스트 문단 여부 — 비가시(빈) 오버레이 스페이서 문단이 만든
            // vpos 리셋을 하드 브레이크(강제 페이지 분할)에서 제외하기 위한 게이트.
            // 가시 텍스트 문단 사이 리셋(Task #993 의도)은 그대로 하드 브레이크로 보존한다.
            let para_has_visible_text = p.text.chars().any(|c| c > '\u{001F}' && c != '\u{FFFC}');
            let para_uses_synthetic_line_segs =
                !p.line_segs.is_empty() && p.line_segs.iter().all(|seg| line_seg_is_synthetic(seg));
            let raw_spacing_before = para_style.map(|s| s.spacing_before).unwrap_or(0.0);
            // 인증된 로컬 개체 프레임은 호스트 앞 간격과 다음 글줄 원점을
            // 이미 소유한다. 현재 본체로 갱신한 같은 프레임을 측정·배치가 쓴다.
            let before_owned_by_object = text_reflowed
                && [pi.checked_sub(1), Some(pi)]
                    .into_iter()
                    .flatten()
                    .any(|host_index| {
                        cell.paragraphs[host_index].controls.iter().enumerate().any(
                            |(control, item)| {
                                let Control::Table(child) = item else {
                                    return false;
                                };
                                self.stored_nested_float_placement(
                                    table, cell, host_index, child, control, 0.0, styles,
                                )
                                .is_some_and(|frame| frame.stored_successor_line_origin.is_some())
                            },
                        )
                    });
            let spacing_before = if before_owned_by_object {
                0.0
            } else {
                crate::renderer::cell_paragraph_spacing::paragraph_before(
                    p,
                    pi,
                    raw_spacing_before,
                    self.dpi,
                )
                .occupied_before()
            };
            let spacing_after = if !is_last_para || styles.flow_options.keep_cell_tail(p) {
                para_style.map(|s| s.spacing_after).unwrap_or(0.0)
            } else {
                0.0
            };
            // vpos 리셋 검출: 직전 문단 끝보다 현재 문단 시작 vpos 가 작으면 리셋.
            // Equal local zero origins are a physical frame boundary only
            // when the original two-line cell boxes close cellSz and the full
            // row ladder extends beyond the first declared object frame.
            let declared_two_line_frame = pi == 1
                && cell.paragraphs.len() == 2
                && self.stored_two_line_row_cut_frame(table, usize::from(cell.row), styles);
            // 같은 인증을 강제 컷과 저장 프레임 플래그가 소비한다.
            // 양수 문단 앞 간격도 원본 셀의 공유 좌표계가 입증한 재시작을 소유한다.
            let source_text_frame_reset = original_text_frame_cell
                && pi > 0
                && cell.paragraphs.get(pi - 1).is_some_and(|previous| {
                    stored_plain_text_paragraph_frame_reset(previous, p, styles, self.dpi)
                });
            // 되감김 기하와 강제 컷의 인증은 다른 상태다. 원본 첫 조각의
            // 높이를 대조하는 소비자는 양수·동일 원점의 기하도 보존해야 한다.
            let paragraph_origin_rewind = (pi > 0 && cell_has_local_vpos_origin)
                .then(|| {
                    cell.paragraphs[..pi]
                        .iter()
                        .rev()
                        .find_map(|para| para.line_segs.last())
                        .zip(p.line_segs.first())
                })
                .flatten()
                .filter(|(previous, current)| {
                    let end = previous.vertical_pos.saturating_add(previous.line_height);
                    !line_seg_is_synthetic(previous)
                        && !line_seg_is_synthetic(current)
                        && current.vertical_pos >= 0
                        && end > 0
                        && current.vertical_pos < end
                        && (!cell_uses_overlapping_line_boxes
                            || current.vertical_pos < previous.vertical_pos)
                });
            // 그림 띠와 다음 원본 글줄은 셀의 다른 문단을 편집했는지와 무관한
            // 로컬 출처를 공유한다. 인증 함수는 앞뒤 원본 줄·실제 본문 예산·
            // 같은 그림 띠 높이를 대조하며, 재조판한 당사자 문단은 기각한다.
            let deferred_picture_source_reset =
                self.stored_deferred_picture_frame_before(cell, table, pi, p);
            let reset_before = declared_two_line_frame
                || source_text_frame_reset
                || deferred_picture_source_reset
                || paragraph_origin_rewind.is_some_and(|(previous, current)| {
                    current.vertical_pos == 0 || is_stored_frame_rewind(previous, current, pi, 0)
                });
            // #2430 p14의 비선형 부모 셀에는 한컴이 무시하는 빈 Enter가 있고,
            // 그 단일 lineseg도 다음 저장 좌표 0으로 rewind한다. 이를 프레임
            // 경계로 올리면 39쪽 정본이 38쪽으로 줄어든다. 실제 빈 문단은
            // #4069처럼 1×1 선형 부모의 저장 vpos를 보존하는 경우에만 증거로 쓴다.
            let stored_frame_tail_before_next_para = if cell_has_local_vpos_origin {
                match (p.line_segs.last(), cell.paragraphs.get(pi + 1)) {
                    (Some(prev), Some(next))
                        if !next.text.is_empty()
                            || !next.controls.is_empty()
                            || (preserve_linear_single_cell_vpos
                                && next.text.is_empty()
                                && next.controls.is_empty()
                                && next.line_segs.len() == 1
                                && next.line_segs.first().is_some_and(|seg| {
                                    seg.vertical_pos >= cell_first_vpos
                                        && !line_seg_is_synthetic(seg)
                                })) =>
                    {
                        next.line_segs
                            .first()
                            .is_some_and(|cur| is_stored_frame_rewind(prev, cur, pi + 1, 0))
                    }
                    _ => false,
                }
            } else {
                false
            };
            let stored_frame_break_before_para = declared_two_line_frame
                || source_text_frame_reset
                || deferred_picture_source_reset
                || if pi > 0 && cell_has_local_vpos_origin {
                    let prev_para = &cell.paragraphs[pi - 1];
                    match (prev_para.line_segs.last(), p.line_segs.first()) {
                        (Some(prev), Some(cur)) => is_stored_frame_rewind(prev, cur, pi, 0),
                        _ => false,
                    }
                } else {
                    false
                };
            let prev_para_has_mixed_nested_table = if pi > 0 {
                let prev = &cell.paragraphs[pi - 1];
                !prev.text.trim().is_empty()
                    && prev.controls.iter().any(|c| matches!(c, Control::Table(_)))
            } else {
                false
            };
            let vpos_gap_threshold_hu = (12.0 / self.dpi * 7200.0).round() as i32;
            let vpos_gap_before_para = if use_vpos_unit_positions && pi > 0 && cell_first_vpos == 0
            {
                let prev = &cell.paragraphs[pi - 1];
                match (prev.line_segs.last(), p.line_segs.first()) {
                    (Some(prev_seg), Some(cur_seg))
                        if !line_seg_is_synthetic(prev_seg) && !line_seg_is_synthetic(cur_seg) =>
                    {
                        let prev_end = prev_seg
                            .vertical_pos
                            .saturating_add(prev_seg.line_height)
                            .saturating_add(prev_seg.line_spacing);
                        cur_seg.vertical_pos >= 0
                            && prev_end > 0
                            && cur_seg.vertical_pos > prev_end + vpos_gap_threshold_hu
                    }
                    _ => false,
                }
            } else {
                false
            };
            let line_reset_before = |li: usize| -> bool {
                if self.stored_plain_zero_origin_line_boundary(cell, table, p, li) {
                    return true;
                }
                if li == 0 {
                    return reset_before;
                }
                if !cell_has_local_vpos_origin {
                    return false;
                }
                let Some(prev) = p.line_segs.get(li - 1) else {
                    return false;
                };
                let Some(cur) = p.line_segs.get(li) else {
                    return false;
                };
                if line_seg_is_synthetic(prev) || line_seg_is_synthetic(cur) {
                    return false;
                }
                // A negative saved line spacing deliberately places the next
                // line inside the previous ink box. Even one such step is
                // forward flow when it exactly matches the stored advance;
                // counting overlapping lines cannot establish page ownership.
                let saved_advance = i64::from(prev.line_height) + i64::from(prev.line_spacing);
                let is_forward_overlap = prev.line_spacing < 0
                    && saved_advance > 0
                    && i64::from(cur.vertical_pos) - i64::from(prev.vertical_pos) == saved_advance;
                let prev_end = prev.vertical_pos.saturating_add(prev.line_height);
                cur.vertical_pos >= 0
                    && prev_end > 0
                    && cur.vertical_pos < prev_end
                    && !is_forward_overlap
                    // [#5585] 문단 안 줄에도 같은 계약 — 앞 줄 시작보다 뒤로 가야 되감김이다.
                    && (!cell_uses_overlapping_line_boxes
                        || cur.vertical_pos < prev.vertical_pos
                        || self.stored_zero_origin_text_frame_break(table, cell, prev, cur))
            };
            let stored_frame_break_before = |li: usize| -> bool {
                if li == 0 {
                    return stored_frame_break_before_para;
                }
                if !line_reset_before(li) {
                    return false;
                }
                let Some(prev) = p.line_segs.get(li - 1) else {
                    return false;
                };
                let Some(cur) = p.line_segs.get(li) else {
                    return false;
                };
                // 42065 p10의 같은 문단 58620→0HU도 위의 HWP5 저장 프레임
                // 판정과 같은 계약을 사용한다.
                is_stored_frame_rewind(prev, cur, pi, li)
            };
            // [Task #993] 줄 높이는 렌더러(layout_composed_paragraph)와 동일하게
            // corrected_line_height 를 적용한다 — raw line_height 가 폰트보다
            // 작은 폴백 케이스에서 렌더러가 키운 높이를 컷 측정이 따라가지
            // 못하면 분할 표가 페이지를 넘는다(측정 공간 불일치).
            // [#2070 실험] 셀 마지막 줄 인덱스 - em 공식 게이트.
            let cell_last_line_idx = if is_last_para && !comp.lines.is_empty() {
                Some(comp.lines.len() - 1)
            } else {
                None
            };
            // [#6114] 쪽 분할 칸의 그림-only TAC 줄만 페인트 높이를 조각 회계에
            // 넣는다. 일반 칸·본문 섞인 줄까지 max 하면 컷이 빨라져 글이 겹친다.
            let apply_split_cell_tac = cell_is_page_split_candidate(cell, table, self.dpi);
            let corrected_h = |line: &ComposedLine, li: usize| -> f64 {
                if !self.profile.get().session_edited() && !self.profile.get().hwp3_layout() {
                    if let Some(height) =
                        crate::renderer::stored_picture_guide_line_height_px(p, &comp, li, self.dpi)
                    {
                        return height;
                    }
                }
                let raw_lh = hwpunit_to_px(line.line_height, self.dpi);
                let tac_h = if apply_split_cell_tac {
                    crate::renderer::composed_line_tac_object_height_px(p, &comp, li, self.dpi)
                        .unwrap_or(0.0)
                } else {
                    0.0
                };
                let with_tac = |h: f64| h.max(tac_h);
                // [Task #1811] HWPX RowBreak 셀의 synthetic lineSeg 는 저장 근거가 아니라
                // reflow 산물이다. row cut 측정에서 다시 corrected_line_height 를 적용하면
                // HWP 기준보다 줄 유닛이 커져 p4→p5 split 이 한 유닛 빨라진다.
                if self.profile.get().hwpx_stored_layout()
                    && is_block_rowbreak
                    && para_uses_synthetic_line_segs
                {
                    return with_tac(raw_lh);
                }
                // [#2112] 실제 저장 LINE_SEG 를 보유한 셀 문단은 저장 줄높이를 신뢰한다.
                // 한글은 압축 줄높이(lh < 글자크기)를 저장값대로 렌더하는데 corrected
                // 보정이 fs×줄간격% 로 대체해 행높이가 부풀었다(39607: 행별 +3.8~
                // +76.8px, 표 합계 +335px → 다쪽 표 쪽수 밀림). 보정은 lineseg 부재
                // 폴백(#674/#993 원 목적)에만 유지.
                if p.line_segs.iter().any(|ls| !line_seg_is_synthetic(ls)) {
                    return with_tac(raw_lh);
                }
                match para_style {
                    Some(ps) => {
                        let max_fs = line
                            .runs
                            .iter()
                            .map(|r| {
                                let ts = r.text_style(styles);
                                if ts.font_size > 0.0 {
                                    ts.font_size
                                } else {
                                    12.0
                                }
                            })
                            .fold(0.0f64, f64::max);
                        // [#2169] NO_LS 순수 빈 문단(runs 없음 → max_fs=0)은 한글이
                        // 완전한 em 줄박스로 취급(80168 r4: 한글 = 10줄×em + 9gap 정확).
                        // 문단 char shape fs 로 폴백 — 컨트롤 앵커 문단은 제외(r6 중첩).
                        let max_fs = if max_fs <= 0.0
                            && crate::renderer::para_has_no_stored_line_segs(p)
                            && source_controls.is_empty()
                        {
                            p.char_shapes
                                .first()
                                .and_then(|cs| styles.char_styles.get(cs.char_shape_id as usize))
                                .map(|cs| cs.font_size)
                                .unwrap_or(0.0)
                        } else {
                            max_fs
                        };
                        // [Issue #1842] 부재 LINE_SEG 셀의 placeholder(400)→corrected
                        // max_fs*ls% 팽창을 em 으로 교정 — CellBreak 표.
                        // [#2150/#2169] 일반화: 한글 NO_LS fresh 공식 — 비마지막 줄
                        // fs×ls% 동치 + 셀 마지막 줄만 em (ls 사다리 + 80168 per-row 확정).
                        with_tac(
                            crate::renderer::corrected_line_height_for_variant_synthetic(
                                raw_lh,
                                max_fs,
                                ps.line_spacing_type,
                                ps.line_spacing,
                                crate::renderer::para_has_no_stored_line_segs(p)
                                    && (!p.text.is_empty() || source_controls.is_empty())
                                    && (matches!(table.layout_page_break(), TablePageBreak::CellBreak)
                                    // [#2070 실험] 셀 마지막 줄 = em (5축 전면).
                                    || cell_last_line_idx == Some(li)),
                            ),
                        )
                    }
                    None => with_tac(raw_lh),
                }
            };
            // [hwpx-cowork] 2026-11-10: 칸을 벗어나 쪽 좌표에 놓이는 쪽·종이 기준 중첩 표는 칸 흐름 유닛이 없다
            // (`nested_table_flow_advance` 와 같은 규칙 — 온전한 칸 측정·배치는 이미 그렇다). 한/글 2022 splitCell
            // tbl·래퍼 v-PAGE/v-PAPER(BOTTOM·CENTER·OUTSIDE 등): 표는 앵커 쪽의 쪽 좌표, 칸 글은 밀리지 않음(28299).
            // [hwpx-cowork] 2026-11-27 R8C-8: 글 문단의 글자처럼 취급 표를 그 줄이 이미 품으면(줄 높이 ≥ 표 높이) 따로 표 유닛을
            // 만들지 않는다 — 줄 유닛이 표 몫을 세므로 더하면 표 높이만큼 두 번 센다(그리기도 표를 두 번 그렸다). 온전한 칸 측정
            // (`height_measurer`)은 줄 하나로 센다. 한/글 2022 회귀 regression-20261103 splitCell 표·래퍼 inline·inline-line-spacing
            // (2×2 글자처럼 표 6000 + 앵커 글, 앵커가 둘째 조각): 재저장 앵커 줄 vertsize 6000, 뒤 줄 6880·10800, 다음 문단
            // 36266·40186 — 종전 +6000.
            let tac_table_held_by_line = |index: usize, t: &crate::model::table::Table| -> bool {
                t.common.treat_as_char
                    && !p.text.trim().is_empty()
                    && comp.tac_controls.iter().any(|&(pos, _, ci)| {
                        ci == index
                            && comp
                                .lines
                                .iter()
                                .rposition(|line| line.char_start <= pos)
                                .and_then(|li| comp.lines.get(li))
                                .is_some_and(|line| {
                                    i64::from(line.line_height) + 2 >= i64::from(t.common.height)
                                })
                    })
            };
            let has_table_in_para = source_controls.iter().enumerate().any(|(index, c)| {
                matches!(c, Control::Table(t) if !Self::split_cell_nested_table_is_flowless_in(t, Self::split_cell_side_lane_width_hu(cell, i64::from(crate::renderer::px_to_hwpunit(inner_width, self.dpi))))
                    && !tac_table_held_by_line(index, t))
            });
            let frame_owns_table_bands = comp.frame_owns_multiple_inline_tables()
                && source_controls.iter().enumerate().all(|(index, control)| {
                    !matches!(control, Control::Table(_)) || comp.frame_owns_inline_table(index)
                });
            let has_separate_table_units = has_table_in_para && !frame_owns_table_bands;
            // [hwpx-cowork] 2026-11-10: 자리차지 수식도 같은 칸 흐름 개체(`cell_flow_object_common`).
            let para_has_top_and_bottom_non_inline_control =
                source_controls.iter().any(|control| {
                    crate::renderer::float_placement::cell_flow_object_common(control)
                        .is_some_and(|common| matches!(common.text_wrap, TextWrap::TopAndBottom))
                });
            let line_count = comp.lines.len();
            let line_core_height: f64 = comp
                .lines
                .iter()
                .enumerate()
                .map(|(li, line)| corrected_h(line, li))
                .sum();
            let overlapping_host_height = if picture_host_advance.is_some() {
                line_core_height
                    + comp
                        .lines
                        .iter()
                        .enumerate()
                        .map(|(li, line)| {
                            let include_spacing = !is_last_para || styles.flow_options.keep_cell_tail(p)
                                || li + 1 < line_count
                                || (para_count > 1 && table.common.treat_as_char);
                            if include_spacing {
                                hwpunit_to_px(line.line_spacing, self.dpi)
                            } else {
                                0.0
                            }
                        })
                        .sum::<f64>()
            } else {
                line_core_height
            };
            let following_block_host_height = if has_separate_table_units
                && line_count == 1
                && !p.controls.iter().enumerate().any(|(ci, control)| {
                    matches!(control, Control::Table(child) if crate::renderer::float_placement::block_table_trailing_whitespace_line_hu(p, child, ci).is_some())
                })
                && crate::renderer::float_placement::whitespace_follows_block_table(p)
            {
                self.calc_para_lines_height(
                    &comp.lines,
                    p,
                    false,
                    !crate::renderer::para_has_no_stored_line_segs(p),
                    pi,
                    para_count,
                    para_style,
                    styles,
                )
            } else {
                0.0
            };
            let para_non_inline_extra_h = if p.text.trim().is_empty() && line_count > 0 {
                (para_non_inline_h - overlapping_host_height).max(0.0)
            } else {
                // Square·Tight·Through 개체는 호스트 줄 옆에 놓여 같은 세로 띠를 쓴다.
                // 표 높이 측정(calc_cell_wrap_objects_bottom_height)처럼 줄과 개체 중
                // 큰 쪽만 점유하고, 줄 아래로 띠를 차지하는 TopAndBottom만 더한다.
                // [hwpx-cowork] 2026-12-22 rhwp 0.9.3 #10335: 글줄 아래에서 시작하는 자리차지 그림은 줄 전진과 문단 원점을 공유한다(측정과 같은 규칙).
                (para_top_and_bottom_h
                    - crate::renderer::float_placement::text_host_topbottom_picture_overlap_px(p, self.dpi))
                .max(0.0)
                    + (para_other_non_inline_h - overlapping_host_height).max(0.0)
            };
            let para_top_and_bottom_flow_unit =
                para_has_top_and_bottom_non_inline_control && !para_has_visible_text;
            let previous_single_empty_unit_idx = if pi > 0
                && plain_empty_paragraph[pi - 1]
                && units
                    .last()
                    .is_some_and(|unit| unit.para_idx == pi - 1 && unit.empty_spacer)
                && (units.len() == 1 || units[units.len() - 2].para_idx != pi - 1)
            {
                Some(units.len() - 1)
            } else {
                None
            };
            let is_exact_recursive_prelude = line_count == 1
                && para_has_visible_text
                && !has_table_in_para
                && previous_single_empty_unit_idx.is_some()
                && cell
                    .paragraphs
                    .get(pi + 1)
                    .is_some_and(Self::paragraph_hosts_single_cell_nested_table);
            if is_exact_recursive_prelude {
                let separator_idx = previous_single_empty_unit_idx.expect("checked above");
                let separator_is_explicit_page_break = matches!(
                    cell.paragraphs[pi - 1].column_type,
                    crate::model::paragraph::ColumnBreakType::Page
                        | crate::model::paragraph::ColumnBreakType::Section
                );
                units[separator_idx].recursive_block_prelude_role =
                    if separator_is_explicit_page_break {
                        RecursiveBlockPreludeRole::ExplicitPageBreakSeparator
                    } else {
                        RecursiveBlockPreludeRole::EmptySeparator
                    };
            }
            let mut unit_cum = units.iter().map(|u| u.height).sum::<f64>();
            // [Task #1073] 텍스트 없는 문단(가시 텍스트 없음 — 합성 줄은 placeholder)에 단일
            // 중첩 표가 있고 그 표가 2행 이상이면 per-중첩행 유닛으로 분해 — advance_row_cut 가
            // 중첩 표 행 경계에서 페이지 분할할 수 있게 한다. whole-row 높이 합은
            // calc_nested_table_height 와 정확히 일치(드리프트 0):
            // Σ row_h + cs*(n-1) + om_top + om_bottom + spacing.
            // 2단계+ 중첩/텍스트 동거 문단은 아래 atom 폴백 유지(범위 외).
            //
            // [#7870] 글자처럼 취급(TAC) 중첩 표는 줄 안의 글자 하나다 — 한/글은 그 줄을
            // 쪽째 넘기고 표를 행 사이에서 나누지 않는다(쪽보다 커도 다음 쪽 머리에 통째로
            // 놓고 넘친 행은 잘린다). 한/글 2024 합성 대조: 4×4 TAC 표가 쪽 바닥에 걸리면
            // pageBreak CELL·NONE 모두 다음 쪽으로 통째, 같은 표의 자리차지 판은 행 사이에서
            // 나뉜다. 행 유닛 분해는 자리차지 표(70833 조문대비표의 안쪽 RowBreak 표 등)만.
            if has_separate_table_units && p.text.trim().is_empty() {
                let nested_tables: Vec<&crate::model::table::Table> = source_controls
                    .iter()
                    .filter_map(|c| match c {
                        Control::Table(t) => Some(t.as_ref()),
                        _ => None,
                    })
                    .collect();
                if nested_tables.len() == 1
                    && !nested_tables[0].common.treat_as_char
                    && nested_tables[0].row_count >= 2
                    && !matches!(
                        nested_tables[0].layout_page_break(),
                        crate::model::table::TablePageBreak::None
                    )
                {
                    let nt = nested_tables[0];
                    // 행 유닛의 첫 원점과 실제 표가 같은 원본 바깥 상자를 사용한다.
                    let stored_pre_host = use_vpos_unit_positions
                        .then(|| {
                            source_controls
                                .iter()
                                .enumerate()
                                .find_map(|(ci, control)| {
                                    let Control::Table(child) = control else {
                                        return None;
                                    };
                                    self.stored_nested_float_placement(
                                        table, cell, pi, child, ci, 0.0, styles,
                                    )
                                })
                        })
                        .flatten()
                        .filter(|frame| {
                            matches!(
                                frame.flow,
                                crate::renderer::float_placement::ParagraphFloatFlow::NextLine
                            )
                        });
                    let ncol = nt.col_count as usize;
                    let nrow = nt.row_count as usize;
                    // [#7140] 행 유닛은 페인트가 쓰는 행 높이(`resolve_row_heights`)로 센다.
                    // 렌더러는 통째 배치(`layout_table`)든 조각(`table_partial`)이든 행 합이
                    // 선언 표 높이보다 작으면 마지막 행을 선언까지 늘려 그린다(성장 전용).
                    // 유닛이 내용 높이만 세면 그 늘어난 몫이 쪽 예산에서 빠진다 — overfill
                    // `pi324` 5×3 은 내용 행 합 149.8px 에 선언 174.0px 이라 19쪽 표 조각이
                    // 본문 바닥을 4.0px 넘었다. 내용이 선언보다 긴 page-larger 표에는
                    // 맞춤이 아무것도 더하지 않으므로 행 단위 분할은 그대로다.
                    // [hwpx-cowork] 2026-11-04 통째 배치가 이제 측정기 행 높이로 그리므로 같은 측정을 넘긴다.
                    let nmt = self.measure_table_for_layout(nt, styles, 1);
                    let rhs = self.resolve_row_heights(nt, ncol, nrow, Some(&nmt), styles, true);
                    let ncs = hwpunit_to_px(nt.cell_spacing as i32, self.dpi);
                    let om_top = hwpunit_to_px(nt.outer_margin_top as i32, self.dpi);
                    let om_bot = hwpunit_to_px(nt.outer_margin_bottom as i32, self.dpi);
                    // 일반/부분 배치가 인증한 개체 상자를 행 예약도 소비한다.
                    // 앞 호스트 줄에서 내려가는 개체는 오프셋까지 첫 행이 소유한다.
                    // 저장 후속 줄이 표를 닫으면 종료 문단 밴드도 그 프레임의 몫이다.
                    let stored_frame =
                        source_controls
                            .iter()
                            .enumerate()
                            .find_map(|(ci, control)| {
                                matches!(control, Control::Table(_))
                                    .then(|| {
                                        self.stored_nested_float_placement(
                                            table, cell, pi, nt, ci, 0.0, styles,
                                        )
                                    })
                                    .flatten()
                            });
                    let measured_body =
                        rhs.iter().sum::<f64>() + ncs * nrow.saturating_sub(1) as f64;
                    let trailing_host_line = p.controls.iter().enumerate().find_map(|(ci, c)| {
                        matches!(c, Control::Table(_))
                            .then(|| crate::renderer::float_placement::block_table_trailing_whitespace_line_hu(p, nt, ci))
                            .flatten()
                    }).or_else(|| {
                        // [hwpx-cowork] 2026-12-22 upstream v0.9.3 #9040: 앞 줄 끝 + 표 바깥 상자 = 빈 host 줄로 저장값이 닫히면 표 뒤 host 줄도 칸의 몫이다
                        // (한/글 2022 issue9040 9쪽 표 조각 32848 — 종전 57532).
                        (!text_reflowed
                            && (self.profile.get().hwp5_stored_pagination_layout()
                                || self.profile.get().hwpx_stored_layout()))
                            .then(|| {
                                crate::renderer::float_placement::stored_empty_host_line_after_band(
                                    &cell.paragraphs,
                                    pi,
                                    styles,
                                    self.dpi,
                                )
                            })
                            .flatten()
                    });
                    let (om_top, terminal_band) = stored_frame
                        .filter(|frame| {
                            (frame.stored_successor_line_origin.is_some()
                                || frame.flow
                                    == crate::renderer::float_placement::ParagraphFloatFlow::Exclusion)
                                && frame.occupied_bottom - frame.table_top >= measured_body
                        })
                        .map_or(
                            (
                                om_top,
                                om_bot
                                    + spacing_after
                                    + trailing_host_line
                                        .map_or(0.0, |h| hwpunit_to_px(h, self.dpi)),
                            ),
                            |frame| {
                                (
                                    frame.table_top,
                                    frame.occupied_bottom - frame.table_top - measured_body,
                                )
                            },
                        );
                    // 마지막 호스트가 표 뒤의 원본 글줄이면 그 줄 상자도 셀의
                    // 내용이다. 앞 줄 끝과 표 바깥 상자가 닫는 같은 계획을 쓰며,
                    // 다음 줄이 없는 셀 끝의 line-spacing은 추가하지 않는다.
                    let terminal_host_slot = stored_frame
                        .filter(|frame| {
                            host_is_cell_last_para
                                && frame.flow
                                    == crate::renderer::float_placement::ParagraphFloatFlow::NextLine
                        })
                        .and_then(|frame| {
                            frame.stored_host_origin.map(|origin| frame.occupied_bottom - origin)
                        })
                        .unwrap_or(0.0);
                    let terminal_band = terminal_band + terminal_host_slot;
                    // [#6599] 행 유닛 합에 **중첩 표의 캡션**이 빠져 있었다. 같은
                    // 호스트를 통째로 한 유닛(atom)으로 올리는 갈래는 저장 줄높이가
                    // 캡션을 이미 품지만, 행 단위로 쪼개는 이 갈래는 행 높이만 센다.
                    //
                    // 2181727 7쪽 조각(한 칸, 문단 7개) 실측 — 페인트 전진량 vs 유닛 합:
                    //
                    // ```text
                    //   p3 atom      187.08 / 187.08   ✔
                    //   p5 행유닛     146.33 / 122.77   ← +23.56 = <표2> 캡션 25.43
                    //   p6 atom      197.53 / 207.01   (유닛이 큼 — 안전)
                    //   p9 행유닛     162.48 / 169.39   (캡션 없음, 유닛이 큼 — 안전)
                    // ```
                    //
                    // 모자란 몫이 조각 셀 상자(= 유닛 합 + 안 여백)를 그만큼 짧게 만들어,
                    // 마지막 중첩 표 밑줄이 바깥 표 밑줄을 4.16px 넘어 겹쳤다.
                    let (nt_cap_top, nt_cap_bot) = {
                        let ch = self.calculate_caption_height(&nt.caption, styles);
                        let cs = nt
                            .caption
                            .as_ref()
                            .map(|c| hwpunit_to_px(c.spacing as i32, self.dpi))
                            .unwrap_or(0.0);
                        match nt.caption.as_ref().map(|c| c.direction) {
                            Some(CaptionDirection::Top) => (ch + cs, 0.0),
                            Some(CaptionDirection::Bottom) => (0.0, ch + cs),
                            _ => (0.0, 0.0),
                        }
                    };
                    // 쪽에서 갈린 원본 중첩 표는 개체 높이로 첫 조각만 저장한다. 그 높이가
                    // 닫는 행 경계는 한/글이 실제로 쪽을 넘긴 자리이므로 셀 내부 쪽 나눔과
                    // 같이 보존한다. 첫 조각 뒤의 행만 이 경계를 연다.
                    let stored_object_frame_row = self.stored_object_frame_row_count(nt);
                    let measured_object_frame_row = self.stored_measured_object_frame_row_count(nt);
                    for (ri, rh) in rhs.iter().enumerate() {
                        // [#4069] CELL 분할 중첩 표는 큰 행을 단일 atom으로 바깥
                        // 원장에 올리지 않는다. 행에서 콘텐츠가 가장 높은 셀의 unit
                        // 경계를 공통 높이 축으로 삼고, 각 경계에서 모든 셀의 누적
                        // cursor를 기록한다. 따라서 첫 조각과 continuation 모두 같은
                        // 자식 RowCut을 렌더러에 전달할 수 있다.
                        if matches!(nt.layout_page_break(), TablePageBreak::RowBreak) {
                            let mut row_cells: Vec<&crate::model::table::Cell> = nt
                                .cells
                                .iter()
                                .filter(|cell| cell.row as usize == ri && cell.row_span == 1)
                                .collect();
                            row_cells.sort_by_key(|cell| cell.col);
                            let row_has_crossing_span = nt.cells.iter().any(|cell| {
                                let start = cell.row as usize;
                                let end = start + (cell.row_span as usize).max(1);
                                cell.row_span > 1 && start <= ri && ri < end
                            });
                            let row_units: Vec<std::sync::Arc<Vec<CellUnit>>> = row_cells
                                .iter()
                                .map(|cell| self.cell_units(cell, nt, styles))
                                .collect();
                            let driver = row_units
                                .iter()
                                .enumerate()
                                .filter(|(_, cell_units)| !cell_units.is_empty())
                                .max_by(|(_, a), (_, b)| {
                                    let ah: f64 = a.iter().map(|unit| unit.height).sum();
                                    let bh: f64 = b.iter().map(|unit| unit.height).sum();
                                    ah.total_cmp(&bh)
                                })
                                .map(|(index, _)| index);

                            // [#6837] 선언 행높이가 **자기 내용의 한 줄보다도 작으면**
                            // 그것은 실제 높이가 아니라 껍데기다 — 그 행의 높이는
                            // 내용이 정한다. `height == 0` 만 auto 로 보던 종전 술어는
                            // 그런 행을 원자로 묶어, 남은 예산보다 큰 행이 통째로 다음
                            // 쪽에 넘어가고 그만큼 앞쪽이 빈다(17544911: 1쪽 예산
                            // 1005.4 중 874.4 만 소비 — 130.8px 낭비). 한/글은 그 행
                            // 안에서 끊는다.
                            //
                            // ⚠ **비율로 가르지 않는다.** `issue3637` 의 4x3 중첩 표는
                            // 선언 28.4px 에 실제 34.4px(83%)로 살짝 넘칠 뿐이라 선언이
                            // 진짜 높이다 — 한 줄(13.3px)보다 크므로 여기서 갈린다.
                            // 17544911 은 선언 3.8px 에 한 줄이 16.0px 다.
                            let row_declared_px = row_cells
                                .iter()
                                .map(|cell| hwpunit_to_px(cell.height as i32, self.dpi))
                                .fold(0.0f64, f64::max);
                            let row_min_unit_px = row_units
                                .iter()
                                .flat_map(|cell_units| cell_units.iter())
                                .map(|unit| unit.height)
                                .fold(f64::MAX, f64::min);
                            let declared_is_stub = row_min_unit_px.is_finite()
                                && row_declared_px + 0.5 < row_min_unit_px;
                            let row_is_auto_height = !row_cells.is_empty()
                                && (row_cells.iter().all(|cell| cell.height == 0)
                                    || (declared_is_stub && *rh > row_declared_px + 0.5));
                            // [#7418] 행을 대표하는 칸의 내용이 **또 하나의 중첩 표**(유닛이 모두
                            // 그 표의 행)이면 선언 높이가 실제 값이어도 그 표의 행 경계에서 끊는다.
                            // `70833` 조문대비표는 2×2 → 7×1 → 12×3 의 세 단 RowBreak 표다. 한/글
                            // 2020 정본 4쪽은 7×1 의 행 3(선언 479px, 12×3 표 하나) 안에서 12×3 의
                            // 행 경계로 끊어 쪽을 채운다. 행 3 을 원자로 두면 4쪽이 443.6px 에서
                            // 끝나 조문대비표가 한 쪽 늘어난다. 안쪽 표도 RowBreak 라 행 단위
                            // 분할이 그 표의 계약이다.
                            let driver_is_nested_table_rows = driver.is_some_and(|driver_index| {
                                let units = &row_units[driver_index];
                                !units.is_empty()
                                    && units.iter().all(|unit| unit.nested_row.is_some())
                            });
                            // 원본 문단 내부의 재시작 표식을 행 원자로 감추지 않는다.
                            // 같은 셀 유닛의 컷을 상위 예약과 실제 부분 표 배치에 전달한다.
                            let row_has_stored_in_paragraph_cut = self
                                .stored_nested_row_has_in_paragraph_cut(nt, &row_cells, &row_units);
                            let row_has_joint_source_boundary = row_cells.iter().any(|cell| {
                                self.stored_joint_zero_origin_boundary(cell, nt).is_some()
                            });
                            // 재시작 컷 후보와 원본의 물리 쪽 프레임 인증을 구분한다.
                            let plain_restart_cut =
                                self.stored_plain_restart_cut(nt, ri, &[], styles, false, None);
                            let row_has_plain_restart_cut = plain_restart_cut.is_some();
                            let parent_keeps_child_source_frame =
                                !crate::renderer::typeset::is_reparsed_single_column_cell_split_row(
                                    table,
                                    usize::from(cell.row),
                                );
                            let row_has_plain_source_boundary =
                                parent_keeps_child_source_frame && row_has_plain_restart_cut;
                            // [hwpx-cowork] 2026-12-22 ups093b: 이 행에서 시작한 세로 병합도 옆 일반 칸의 문단 사이 저장 쪽 경계를 지우지
                            // 않는다(rhwp 0.9.3 663516753e·df8b634814, #10379). 이전 행에서 내려온 병합이 덮으면 종전대로 나누지 않고, 뒤
                            // 문단의 재시작으로 앞 문단 안의 컷을 열지 않는다. 한/글 2022: issue-10379 안쪽 표 조각 9899·8800, 두 쪽.
                            let span_allows_cut = !row_has_crossing_span
                                || (!self.row_has_prior_rowspan_cover(nt, ri)
                                    && stored_object_frame_row != Some(ri)
                                    && row_has_plain_source_boundary
                                    && !self.profile.get().session_edited()
                                    && driver.zip(plain_restart_cut.as_ref()).is_some_and(
                                        |(index, cut)| {
                                            let units = &row_units[index];
                                            let end = cut[index];
                                            end > 0
                                                && units.get(end).is_some_and(|next| {
                                                    next.vis_start == 0
                                                        && next.para_idx > units[end - 1].para_idx
                                                })
                                        },
                                    ));
                            let row_has_plain_line_cuts = driver.is_some_and(|index| {
                                self.nested_plain_text_row_has_line_cuts(
                                    &row_cells,
                                    &row_units[index],
                                )
                            });
                            let row_has_blank_source_frame = row_units.iter().any(|units| {
                                units.iter().any(CellUnit::is_stored_blank_frame_tail)
                            });
                            if let Some(driver_index) = driver.filter(|driver_index| {
                                (row_is_auto_height
                                    || row_has_plain_line_cuts
                                    || row_has_blank_source_frame
                                    || driver_is_nested_table_rows
                                    || row_has_joint_source_boundary
                                    || row_has_plain_restart_cut
                                    || row_has_stored_in_paragraph_cut)
                                    && span_allows_cut
                                    && row_units[*driver_index].len() > 1
                            }) {
                                let driver_units = &row_units[driver_index];
                                let driver_total: f64 =
                                    driver_units.iter().map(|unit| unit.height).sum();
                                let row_extra = (*rh - driver_total).max(0.0);
                                let mut driver_before = 0.0;
                                let mut source_frame_start = vec![0; row_cells.len()];

                                for (fragment_index, driver_unit) in driver_units.iter().enumerate()
                                {
                                    let driver_after = driver_before + driver_unit.height;
                                    let cuts_at = |height: f64| -> RowCut {
                                        row_units
                                            .iter()
                                            .map(|cell_units| {
                                                let mut consumed = 0.0;
                                                let mut count = 0usize;
                                                while count < cell_units.len()
                                                    && consumed + cell_units[count].height
                                                        <= height + 0.1
                                                {
                                                    consumed += cell_units[count].height;
                                                    count += 1;
                                                }
                                                count
                                            })
                                            .collect()
                                    };
                                    let start_cut = cuts_at(driver_before);
                                    let end_cut = cuts_at(driver_after);
                                    let terminal = row_units
                                        .iter()
                                        .zip(end_cut.iter())
                                        .all(|(cell_units, end)| *end >= cell_units.len());
                                    let fragment = NestedTableUnitCut {
                                        start_cut,
                                        end_cut,
                                        terminal,
                                    };
                                    let mut flow_edges =
                                        reflowed_nested_row::NestedRowFlowEdges::default();
                                    let last_row_fragment =
                                        fragment_index + 1 == driver_units.len();
                                    if last_row_fragment && ri + 1 == nrow {
                                        flow_edges.after = terminal_band + nt_cap_bot;
                                    }
                                    let mut uh = driver_unit.height;
                                    if fragment_index == 0 {
                                        uh += row_extra * 0.5;
                                    }
                                    if last_row_fragment {
                                        uh += row_extra - row_extra * 0.5;
                                    }
                                    if row_has_plain_source_boundary
                                        || row_has_plain_line_cuts
                                        || row_has_blank_source_frame
                                        || row_has_stored_in_paragraph_cut
                                    {
                                        if driver_unit.stored_frame_break_before {
                                            source_frame_start.clone_from(&fragment.start_cut);
                                        }
                                        uh = self.nested_plain_row_unit_height(
                                            nt,
                                            (ri, *rh),
                                            &source_frame_start,
                                            &fragment,
                                            styles,
                                        );
                                    }
                                    if parent_keeps_child_source_frame {
                                        if let Some(opening) = self.stored_joint_row_opening_height(
                                            nt,
                                            ri,
                                            &rhs,
                                            &fragment.start_cut,
                                            &fragment.end_cut,
                                            styles,
                                        ) {
                                            uh = opening;
                                        }
                                    }
                                    if last_row_fragment {
                                        uh += if ri + 1 < nrow { ncs } else { flow_edges.after };
                                    }
                                    if ri == 0 && fragment_index == 0 {
                                        flow_edges.before = om_top
                                            + spacing_before
                                            + nt_cap_top
                                            + if host_is_cell_last_para
                                                && crate::renderer::para_has_no_stored_line_segs(p)
                                            {
                                                para_relative_float_table_lead(nt, self.dpi)
                                            } else {
                                                0.0
                                            };
                                        uh += flow_edges.before;
                                    }

                                    let mut hard_break_before = driver_unit.hard_break_before
                                        || (reset_before && ri == 0 && fragment_index == 0)
                                        || (measured_object_frame_row == Some(ri)
                                            && fragment_index == 0);
                                    let mut stored_frame_break_before = driver_unit
                                        .stored_frame_break_before
                                        || (measured_object_frame_row == Some(ri)
                                            && fragment_index == 0);
                                    let mut vpos_gap_before =
                                        vpos_gap_before_para && ri == 0 && fragment_index == 0;
                                    for ((cell_units, start), end) in row_units
                                        .iter()
                                        .zip(fragment.start_cut.iter())
                                        .zip(fragment.end_cut.iter())
                                    {
                                        if end > start {
                                            if cell_units
                                                .get(*start)
                                                .is_some_and(|unit| unit.hard_break_before)
                                            {
                                                hard_break_before = true;
                                            }
                                            if cell_units
                                                .get(*start)
                                                .is_some_and(|unit| unit.stored_frame_break_before)
                                            {
                                                stored_frame_break_before = true;
                                            }
                                            if cell_units
                                                .get(*start)
                                                .is_some_and(|unit| unit.vpos_gap_before)
                                            {
                                                vpos_gap_before = true;
                                            }
                                        }
                                    }
                                    if snaps_to_stored_frame(pi, 0)
                                        && ri == 0
                                        && fragment_index == 0
                                        && !hard_break_before
                                    {
                                        if let Some(seg) = p.line_segs.first() {
                                            let mut target_top = stored_unit_start_px(
                                                &units,
                                                seg.vertical_pos,
                                                pi == 0,
                                                spacing_before,
                                                pi,
                                                0,
                                            );
                                            // [#6095] 중첩 표 호스트의 저장 vpos 가 표
                                            // **아래** host 줄 좌표면(점프가 중첩 표 선언
                                            // 높이 규모) 표 상단 목표는 vpos − 표 높이다.
                                            // 그대로 gap 에 넣으면 표 높이가 gap 유닛과
                                            // 중첩 행 유닛으로 이중 계상되어 조각 회계가
                                            // 페인트보다 커지고 컷이 일러진다(3090867:
                                            // gap 328 + nested 286, used 953 vs 페인트
                                            // 744). table_partial 의 페인트측 스냅 억제와
                                            // 같은 판별을 쓴다.
                                            let nested_total_px: f64 = source_controls
                                                .iter()
                                                .filter_map(|control| match control {
                                                    Control::Table(nested) => Some(hwpunit_to_px(
                                                        nested.common.height.min(i32::MAX as u32)
                                                            as i32,
                                                        self.dpi,
                                                    )),
                                                    _ => None,
                                                })
                                                .sum();
                                            if let Some(frame) = stored_pre_host {
                                                target_top += frame.anchor_y;
                                            } else if nested_total_px > 0.0
                                                && target_top - unit_cum >= nested_total_px - 24.0
                                            {
                                                target_top -= nested_total_px;
                                            }
                                            if target_top > unit_cum {
                                                let gap = target_top - unit_cum;
                                                uh += gap;
                                                flow_edges.before += gap;
                                                vpos_gap_before = true;
                                            }
                                        }
                                    }

                                    units.push(CellUnit {
                                        height: uh,
                                        following_line_advance: 0.0,
                                        reflowed_line_slot: false,
                                        hard_break_before,
                                        stored_frame_break_before,
                                        page_frame_reset_before: hard_break_before,
                                        vpos_gap_before,
                                        para_idx: pi,
                                        vis_start: 0,
                                        vis_end: line_count.max(1),
                                        nested_row: Some(ri),
                                        nested_row_flow_edges: Some(flow_edges),
                                        nested_table_fragment: Some(fragment),
                                        mixed_nested_fragment: false,
                                        mixed_nested_trailing: false,
                                        mixed_nested_content_height: 0.0,
                                        mixed_nested_recursive: false,
                                        mixed_nested_starts_after_table: false,
                                        mixed_nested_source_para_idx: None,
                                        recursive_block_prelude_role:
                                            RecursiveBlockPreludeRole::None,
                                        top_and_bottom_flow: false,
                                        empty_spacer: false,
                                        owns_stored_closing_line: false,
                                        nested_host_closing_line_height: 0.0,
                                        non_inline_control_range: None,
                                        host_trailing_spacing_charged: false,
                                        carried_float_lead: 0.0,
                                    });
                                    unit_cum += uh;
                                    driver_before = driver_after;
                                }
                                continue;
                            }
                        }

                        let mut uh = *rh;
                        let mut flow_edges = reflowed_nested_row::NestedRowFlowEdges::default();
                        let hard_break_before =
                            (reset_before && ri == 0) || stored_object_frame_row == Some(ri);
                        let mut vpos_gap_before = vpos_gap_before_para && ri == 0;
                        if snaps_to_stored_frame(pi, 0) && ri == 0 && !hard_break_before {
                            if let Some(seg) = p.line_segs.first() {
                                let mut target_top = stored_unit_start_px(
                                    &units,
                                    seg.vertical_pos,
                                    pi == 0,
                                    spacing_before,
                                    pi,
                                    0,
                                );
                                // [#6095] 중첩 표 호스트의 저장 vpos 가 표 **아래**
                                // host 줄 좌표면(직전 흐름에서의 점프가 중첩 표 선언
                                // 높이 규모) 표 상단 목표는 vpos − 표 높이다. 그대로
                                // gap 에 넣으면 표 높이가 gap 과 중첩 행 유닛으로
                                // 이중 계상되어 조각 회계가 페인트보다 커지고 컷이
                                // 일러진다(3090867: gap 328 + rows 302, used 953 vs
                                // 페인트 744 — 본문 2문단이 2쪽으로 밀림).
                                // table_partial 의 페인트측 스냅 억제와 같은 판별.
                                let nested_total_px: f64 = source_controls
                                    .iter()
                                    .filter_map(|control| match control {
                                        Control::Table(nested) => Some(hwpunit_to_px(
                                            nested.common.height.min(i32::MAX as u32) as i32,
                                            self.dpi,
                                        )),
                                        _ => None,
                                    })
                                    .sum();
                                if let Some(frame) = stored_pre_host {
                                    target_top += frame.anchor_y;
                                } else if nested_total_px > 0.0
                                    && target_top - unit_cum >= nested_total_px - 24.0
                                {
                                    target_top -= nested_total_px;
                                }
                                if target_top > unit_cum {
                                    let gap = target_top - unit_cum;
                                    uh += gap;
                                    flow_edges.before += gap;
                                    vpos_gap_before = true;
                                }
                            }
                        }
                        if ri + 1 < nrow {
                            uh += ncs;
                        }
                        if ri == 0 {
                            let leading = om_top
                                + spacing_before
                                + nt_cap_top
                                + if host_is_cell_last_para && stored_frame.is_none() {
                                    para_relative_float_table_lead(nt, self.dpi)
                                } else {
                                    0.0
                                };
                            uh += leading;
                            flow_edges.before += leading;
                        }
                        let mut host_trailing_spacing_charged = false;
                        if ri + 1 == nrow {
                            let before_trailing = uh;
                            uh += terminal_band + nt_cap_bot;
                            // [#5880] 직접 HWPX 의 저장 사다리는 중첩 표 host 문단
                            // 뒤 흐름을 `lh + ls` 만큼 전진시킨다(2737927 p71:
                            // 델타 10414 = lh 9994 + ls 420 정확). 유닛 합이 행합
                            // (≈lh)에서 멈추면 표 하나당 ls 만큼 컷 회계가 짧아져,
                            // 조각 말미에서 페인터(사다리 스냅)와 어긋난 표가
                            // 압착·절단된다. 다음 문단 저장 델타가 이 등식과 ±2HU
                            // 로 일치하는 host, 또는 되감김(프레임 종단) 직전
                            // host 만 계상한다 — 등식 없는 사다리에 광역 적용하면
                            // issue3637 표본의 p26/p27 조각 경계가 한 줄 밀린다
                            // (로컬 게이트 실측).
                            // 셀 단위 전제(위 빈 줄 보존과 동일): 쪽 스케일 프레임
                            // 리셋 실재 + 사다리 전체 선형-정확. 이 증거가 없는
                            // 셀(issue3637 계열)에 문단 등식만으로 계상하면 조각
                            // 경계가 한 줄 밀린다(로컬 게이트 실측).
                            // [#6126] 같은 계상 결손이 native HWP5 에도 있다 —
                            // 3171199 별표 1 3쪽 조각은 중첩 표 host 하나당 ls
                            // (9.6px)씩 컷 회계가 짧아, 마지막 한 줄이 조각 상자
                            // 밖(칸 하단 +7.6px)에 그려진다. HWPX 갈래가 요구하는
                            // 사다리 전제(쪽 스케일 리셋·선형-정확)는 HWPX 저장
                            // 형상에만 있는 것이라, HWP5 는 **문단 델타 등식**
                            // 증거만으로 계상한다(등식 없는 host 는 종전대로).
                            let native_stored_ladder =
                                self.profile.get().hwp5_stored_pagination_layout();
                            // [#7140] 등식 증거가 있으면 HWPX 도 쪽 스케일 틀 전제 없이
                            // 계상한다. issue3637 래퍼(선언 572px)는 그 전제에서 빠져
                            // pi16·pi17 호스트의 ls 500HU(6.67px)가 각각 누락됐고, 유닛 합이
                            // 페인트보다 13.3px 짧아 30쪽이 29쪽 마지막 줄을 다시 그렸다.
                            // 증거 없는 1×1 래퍼 폴백만 종전 쪽 프레임 전제를 유지한다.
                            let hwpx_page_frame = self.profile.get().hwpx_stored_layout()
                                && cell_has_page_scale_frame_reset
                                && cell_ladder_uniform_exact;
                            if trailing_host_line.is_none()
                                && (self.profile.get().hwpx_stored_layout() || native_stored_ladder)
                            {
                                if let Some(seg) =
                                    p.line_segs.iter().find(|seg| !line_seg_is_synthetic(seg))
                                {
                                    let evidence = cell
                                        .paragraphs
                                        .get(pi + 1)
                                        .and_then(|next| {
                                            next.line_segs
                                                .iter()
                                                .find(|seg| !line_seg_is_synthetic(seg))
                                        })
                                        .map(|next_seg| {
                                            i64::from(next_seg.vertical_pos)
                                                - i64::from(seg.vertical_pos)
                                        });
                                    let slot = i64::from(seg.line_height)
                                        + i64::from(seg.line_spacing.max(0));
                                    // 등식 성립이면 계상. 되감김(프레임 종단)·증거
                                    // 부재는 1×1 RowBreak 본문 래퍼에서만 계상 —
                                    // 다열 표까지 열면 issue3637 표본의 p26/p27
                                    // 조각 경계가 한 줄 밀린다(로컬 게이트 실측).
                                    let wrapper_shape = !table.common.treat_as_char
                                        && matches!(
                                            table.layout_page_break(),
                                            crate::model::table::TablePageBreak::RowBreak
                                        )
                                        && table.row_count == 1
                                        && table.col_count == 1;
                                    // 작은 placeholder 줄의 lh+ls 등식은 옆에 놓인
                                    // 개체의 끝 간격을 소유하지 않는다. 저장 줄이
                                    // 개체 상자를 포함할 때만 그 종료 간격을 계상한다.
                                    let line_owns_object = nt.common.height > 0
                                        && i64::from(seg.line_height) + 2
                                            >= i64::from(nt.common.height);
                                    let charge = match evidence {
                                        Some(delta) if delta >= 0 => {
                                            line_owns_object && (delta - slot).abs() <= 2
                                        }
                                        // 증거가 없을 때의 1×1 래퍼 폴백은 HWPX
                                        // 저장 형상 전용이다 — HWP5 는 등식만 본다.
                                        _ => wrapper_shape && hwpx_page_frame,
                                    };
                                    if charge {
                                        uh += hwpunit_to_px(seg.line_spacing.max(0), self.dpi);
                                        host_trailing_spacing_charged = true;
                                    }
                                }
                            }
                            flow_edges.after += uh - before_trailing;
                        }
                        units.push(CellUnit {
                            height: uh,
                            following_line_advance: 0.0,
                            reflowed_line_slot: false,
                            hard_break_before,
                            // The host's frame boundary belongs to its first
                            // nested row. Project it once, just like the host's
                            // hard break, so capacity selection keeps the header
                            // with the following stored frame.
                            stored_frame_break_before: (stored_frame_break_before_para && ri == 0)
                                || measured_object_frame_row == Some(ri),
                            page_frame_reset_before: hard_break_before,
                            vpos_gap_before,
                            para_idx: pi,
                            vis_start: 0,
                            vis_end: line_count.max(1),
                            nested_row: Some(ri),
                            nested_row_flow_edges: Some(flow_edges),
                            // Repeated headers require a child row cursor even
                            // when every body row is atomic. A scalar viewport
                            // cannot represent the additional header ownership.
                            nested_table_fragment: (nt.repeat_header
                                && !nt.leading_header_rows().is_empty())
                            .then(|| NestedTableUnitCut {
                                start_cut: Vec::new(),
                                end_cut: Vec::new(),
                                terminal: true,
                            }),
                            mixed_nested_fragment: false,
                            mixed_nested_trailing: false,
                            mixed_nested_content_height: 0.0,
                            mixed_nested_recursive: false,
                            mixed_nested_starts_after_table: false,
                            mixed_nested_source_para_idx: None,
                            recursive_block_prelude_role: RecursiveBlockPreludeRole::None,
                            top_and_bottom_flow: false,
                            empty_spacer: false,
                            owns_stored_closing_line: false,
                            nested_host_closing_line_height: 0.0,
                            non_inline_control_range: None,
                            host_trailing_spacing_charged,
                            carried_float_lead: 0.0,
                        });
                        unit_cum += uh;
                    }
                    // 일반 행과 성장한 행의 재귀 컷이 같은 호스트 종료 간격을 쓴다.
                    // 부모 흐름만 전진하며 자식 viewport에는 이 간격을 포함하지 않는다.
                    if pi + 1 < cell.paragraphs.len() {
                        if let Some(spacing) =
                            crate::renderer::height_measurer::no_ls_tac_table_host_trailing_spacing_px(
                                p, styles, self.dpi,
                            )
                        {
                            if let Some(last) = units.last_mut().filter(|unit| unit.para_idx == pi) {
                                last.height += spacing;
                                last.nested_host_closing_line_height += spacing;
                                if let Some(edges) = last.nested_row_flow_edges.as_mut() {
                                    edges.after += spacing;
                                }
                                unit_cum += spacing;
                            }
                        }
                    }
                    // 마지막 저장 호스트 줄이 자식 표의 종료를 증명하면 마지막 자식 유닛과
                    // 같은 예산으로 예약한다. 줄만 따로 이월해 빈 후속 페이지를 만들지 않는다.
                    if host_is_cell_last_para
                        && !cell.dirty_flag
                        && !self.profile.get().session_edited()
                        && (self.profile.get().hwp5_stored_pagination_layout()
                            || self.profile.get().hwpx_stored_layout())
                        && !self
                            .render_normalization
                            .borrow()
                            .cell_frame_reflowed(table, cell)
                        && !self.render_normalization.borrow().table_text_reflowed(nt)
                    {
                        let body = rhs.iter().sum::<f64>() + ncs * (nrow + 1) as f64;
                        let closing = crate::renderer::float_placement::stored_nested_terminal_host_line_height_hu(p, nt, body, self.dpi)
                            .or_else(|| self.projected_nested_terminal_host_line(p, nt, pi, &units, styles));
                        if let Some(height) = closing {
                            let closing = hwpunit_to_px(height, self.dpi);
                            let last = units.last_mut().expect("projected nested rows");
                            last.height += closing;
                            last.nested_host_closing_line_height = closing;
                        }
                    }
                    if following_block_host_height > 0.0 {
                        if let Some(last) = units.last_mut().filter(|unit| {
                            unit.para_idx == pi && unit.nested_host_closing_line_height == 0.0
                        }) {
                            last.height += following_block_host_height;
                            last.nested_host_closing_line_height = following_block_host_height;
                            last.host_trailing_spacing_charged = true;
                        }
                    }
                    attach_stored_square_picture_owner(&mut units, pi);
                    let non_inline_range = append_non_inline_units(
                        &mut units,
                        pi,
                        para_non_inline_extra_h,
                        para_top_and_bottom_h,
                        para_other_non_inline_h,
                        self.paragraph_cell_top_and_bottom_control_range(&source_controls),
                    );
                    tag_other_non_inline_control_units(
                        &mut units,
                        non_inline_range,
                        &para_other_non_inline_controls,
                    );
                    continue;
                } else if nested_tables.len() == 1 && nested_tables[0].row_count == 1 {
                    // [#2007] 1×1(단일 행) 중첩 표: per-중첩행 분해(row_count>=2)가 불가하나,
                    // 그 단일 셀 콘텐츠가 페이지보다 크면(42065 pi=7: 135문단 8164px) atomic 으로
                    // 두면 못 쪼개져 under-pagination. 텍스트+중첩표 문단에 쓰이는
                    // nested_table_mixed_fragment_heights(단일 행 셀 문단을 페이지 분할 가능한
                    // fragment 로 분해)를 빈-텍스트 문단에도 적용해 splittable 유닛으로 산출.
                    let nt = nested_tables[0];
                    let source_frames = self.stored_nested_text_frame_fragments(nt, styles);
                    let frags = source_frames
                        .clone()
                        .unwrap_or_else(|| self.nested_table_mixed_fragment_heights(nt, styles));
                    if std::env::var("RHWP_DIAG_NESTED_OWNER").is_ok()
                        && nt.cells.len() == 1
                        && nt.cells[0].paragraphs.iter().any(|paragraph| {
                            paragraph
                                .controls
                                .iter()
                                .any(|control| matches!(control, Control::Table(_)))
                        })
                    {
                        eprintln!(
                            "DIAG_NESTED_OWNER parent_pi={pi} child_paras={} fragments={}",
                            nt.cells[0].paragraphs.len(),
                            frags.len(),
                        );
                        for (fragment_index, fragment) in frags.iter().enumerate() {
                            let is_child_table = fragment
                                .source_para_idx
                                .and_then(|source_pi| nt.cells[0].paragraphs.get(source_pi))
                                .is_some_and(|paragraph| {
                                    paragraph
                                        .controls
                                        .iter()
                                        .any(|control| matches!(control, Control::Table(_)))
                                });
                            eprintln!(
                                "  unit={fragment_index} source={:?} table={} h={:.1} trailing={} after_table={}",
                                fragment.source_para_idx,
                                is_child_table,
                                fragment.height,
                                fragment.trailing,
                                fragment.starts_after_table,
                            );
                        }
                    }
                    // 게이트: 콘텐츠가 **명백히 여러 페이지가 필요**(≥ MULTI_PAGE_PX)할 때만
                    // fragment 분해한다. 임계를 넉넉히(≈2 페이지) 두는 이유:
                    // - 한 페이지에 맞는 1×1 중첩 표(서식): fragment 렌더 미세차로 회귀(form-002).
                    // - 1~2 페이지 경계선 표(76076 규제영향분석서의 여러 ~1000px 중첩셀): fragment
                    //   경계가 기존 배치와 ±1 어긋나 공식 PDF 쪽수(issue_1891) 회귀.
                    // 42065 pi=7(8164px, 8쪽분)·2781515 별표(수쪽분)처럼 ≫ 2페이지인 거대 셀만 대상.
                    let page_avail = self.current_body_area.get().3;
                    let multi_page_px = if page_avail > 0.0 {
                        page_avail * 1.0
                    } else {
                        900.0
                    };
                    let total_frag_h: f64 = frags.iter().map(|fragment| fragment.height).sum();
                    // 저장된 fragment 높이가 표의 물리 행 높이보다 작을 수 있다.
                    // (59043 p35/p36 의 1×1 child 는 물리 높이가 아니라 단일 저장 reset —
                    // `native_child_has_stored_frame_boundary` — 으로 펼친다. #7972)
                    // page의 남은 공간이 아니라 문서 고유 물리 높이만 사용해
                    // `cell_units_cache`가 page context에 의존하지 않게 한다.
                    let physical_nested_h = self.calc_nested_table_height(nt, styles);
                    let exceeds_physical_page = physical_nested_h > multi_page_px + 0.5;
                    // child content flow가 parent 선언 높이보다 큰 native short-parent
                    // 구조에서만 1×1 child를 fragment unit으로 전개한다. `common.height`
                    // 자체는 stale viewport일 수 있으므로, 같은 mixed fragment 원장의
                    // 합으로 판단한다. paginator도 같은 helper로 이 row만 split 가능으로
                    // 올린다 (76076 p81→82).
                    let native_short_parent_child_fragment = self
                        .native_short_parent_child_fragment_eligible(
                            table,
                            cell,
                            nt,
                            total_frag_h.max(physical_nested_h),
                        );
                    // [#4069 Stage 3] 한 페이지 이하 1×1 자식 표라도 host line이
                    // 저장 프레임 하단까지 차지하고 다음 문단이 새 프레임으로
                    // rewind하면 현재 쪽의 남은 공간에서 시작해야 한다. 원자 처리하면
                    // 42065 p15의 `조달청` 다음 표가 통째로 p16으로 밀린다.
                    // HWP5 저장 경계로 확인된 경우만 열어 form-002/#1891의 일반
                    // 단일 페이지 중첩 표 배치는 유지한다.
                    if frags.len() > 1
                        && (total_frag_h > multi_page_px
                            || exceeds_physical_page
                            || native_short_parent_child_fragment
                            || self.reflowed_single_cell_child_is_fragmentable(nt, styles)
                            // 뒤 문단의 reset은 현재 개체 내부의 분할 경계가 아니다.
                            // 저장 TAC 줄이 완전한 개체 상자를 소유하면 일반 행 측정이
                            // 선언 최소 높이와 정렬 여유를 보존한다. 실제로 여러 쪽인
                            // 자식·내부 source reset은 다른 분해 조건을 그대로 따른다.
                            || (stored_frame_tail_before_next_para
                                && !crate::renderer::stored_frame_boundary::owns_saved_object_line(p))
                            || self.native_child_has_stored_frame_boundary(nt, styles)
                            // [hwpx-cowork] 2026-12-22: 저장 높이가 나뉜 조각의 것인 한 칸 표(issue10235·5966).
                            || self.stored_child_height_is_split_fragment(nt, styles)
                            || source_frames.is_some())
                    {
                        // 확인된 프레임 투영은 쪽마다 바깥 여백까지 이미 소유한다.
                        let om_top = if source_frames.is_some() {
                            0.0
                        } else {
                            hwpunit_to_px(nt.outer_margin_top as i32, self.dpi)
                        };
                        let om_bot = if source_frames.is_some() {
                            0.0
                        } else {
                            hwpunit_to_px(nt.outer_margin_bottom as i32, self.dpi)
                        };
                        let n = frags.len();
                        // [Refs #7387] 조각은 칸 글줄로만 나뉘어, 옆 칸의 **쪼갤 수 없는
                        // 개체**(Square·글 앞/뒤 그림 — 저장 줄이 담지 않는다)가 정하는 행
                        // 높이를 모른다. 그 개체 바닥 + 칸 상하 안 여백보다 조각 합이 작으면
                        // 모자란 몫을 끝 조각에 싣는다. 선언 표 높이(`common.height`)는 낡은
                        // 뷰포트일 수 있어(위 `native_short_parent` 주석) 기준으로 쓰지 않는다.
                        // hwpx_sample2.hwp 19쪽 pi=182 p[30] 1×2 표: 글줄 조각 합 97.9px,
                        // 그림 칸 103.95 + 안 여백 3.76 = 107.7px(한/글 PDF 표 965.8~1073.4 =
                        // 107.6px). 종전에는 조각 상자가 표를 101.6px 로 잘라 그렸다.
                        let object_row_floor = nt
                            .cells
                            .iter()
                            .map(|c| {
                                let obj = self
                                    .calc_cell_wrap_objects_bottom_height(&c.paragraphs, styles);
                                if obj <= 0.0 {
                                    return 0.0;
                                }
                                let pad = c.effective_padding(&nt.padding);
                                obj + hwpunit_to_px(i32::from(pad.top), self.dpi)
                                    + hwpunit_to_px(i32::from(pad.bottom), self.dpi)
                            })
                            .fold(0.0f64, f64::max);
                        let row_deficit = (object_row_floor - total_frag_h).max(0.0);
                        for (fi, fragment) in frags.into_iter().enumerate() {
                            let mut uh = fragment.height;
                            if fi + 1 == n {
                                uh += row_deficit;
                            }
                            let hard_break_before =
                                fragment.hard_break_before || (reset_before && fi == 0);
                            let mut vpos_gap_before = vpos_gap_before_para && fi == 0;
                            if snaps_to_stored_frame(pi, 0) && fi == 0 && !hard_break_before {
                                if let Some(seg) = p.line_segs.first() {
                                    let target_top = stored_unit_start_px(
                                        &units,
                                        seg.vertical_pos,
                                        pi == 0,
                                        spacing_before,
                                        pi,
                                        0,
                                    );
                                    if target_top > unit_cum {
                                        uh += target_top - unit_cum;
                                        vpos_gap_before = true;
                                    }
                                }
                            }
                            if fi == 0 {
                                uh += om_top
                                    + spacing_before
                                    + if host_is_cell_last_para
                                        && crate::renderer::para_has_no_stored_line_segs(p)
                                    {
                                        para_relative_float_table_lead(nt, self.dpi)
                                    } else {
                                        0.0
                                    };
                            }
                            if fi + 1 == n {
                                uh += om_bot + spacing_after;
                            }
                            units.push(CellUnit {
                                height: uh,
                                following_line_advance: 0.0,
                                reflowed_line_slot: false,
                                hard_break_before,
                                stored_frame_break_before: fragment.stored_frame_break_before,
                                page_frame_reset_before: false,
                                vpos_gap_before,
                                para_idx: pi,
                                vis_start: line_count,
                                vis_end: line_count,
                                nested_row: None,
                                nested_row_flow_edges: None,
                                nested_table_fragment: None,
                                mixed_nested_fragment: true,
                                mixed_nested_trailing: fragment.trailing,
                                mixed_nested_content_height: fragment.content_height,
                                mixed_nested_recursive: fragment.recursive,
                                mixed_nested_starts_after_table: fragment.starts_after_table,
                                mixed_nested_source_para_idx: fragment.source_para_idx,
                                recursive_block_prelude_role: fragment.recursive_block_prelude_role,
                                top_and_bottom_flow: false,
                                empty_spacer: false,
                                owns_stored_closing_line: false,
                                nested_host_closing_line_height: 0.0,
                                non_inline_control_range: None,
                                host_trailing_spacing_charged: false,
                                carried_float_lead: 0.0,
                            });
                            unit_cum += uh;
                        }
                        attach_stored_square_picture_owner(&mut units, pi);
                        let non_inline_range = append_non_inline_units(
                            &mut units,
                            pi,
                            para_non_inline_extra_h,
                            para_top_and_bottom_h,
                            para_other_non_inline_h,
                            self.paragraph_cell_top_and_bottom_control_range(&source_controls),
                        );
                        tag_other_non_inline_control_units(
                            &mut units,
                            non_inline_range,
                            &para_other_non_inline_controls,
                        );
                        continue;
                    }
                }
            }
            if has_separate_table_units && !p.text.trim().is_empty() && line_count > 0 {
                let nested_h: f64 = source_controls
                    .iter()
                    .map(|ctrl| {
                        if let Control::Table(t) = ctrl {
                            self.calc_nested_table_height(t, styles)
                                + if host_is_cell_last_para {
                                    para_relative_float_table_lead(t, self.dpi)
                                } else {
                                    0.0
                                }
                        } else {
                            0.0
                        }
                    })
                    .sum();
                if nested_h > 0.0 {
                    let before_host_units = unit_cum;
                    let stored_float_frame =
                        source_controls.iter().enumerate().find_map(|(ci, c)| {
                            let Control::Table(child) = c else {
                                return None;
                            };
                            self.stored_nested_float_placement(
                                table, cell, pi, child, ci, 0.0, styles,
                            )
                        });
                    for (li, line) in comp.lines.iter().enumerate() {
                        let h = corrected_h(line, li);
                        let ls = hwpunit_to_px(line.line_spacing, self.dpi);
                        let is_cell_last_line = is_last_para && li + 1 == line_count;
                        // 셀 마지막 줄의 높이는 유지하고, 뒤에 줄이 없으면 줄간격은 제외한다.
                        let include_trailing_ls = !is_cell_last_line;
                        let mut lh = if include_trailing_ls { h + ls } else { h };
                        if li == 0 {
                            lh += spacing_before;
                        }
                        if li == line_count - 1 {
                            lh += spacing_after;
                        }
                        let hard_break_before = line_reset_before(li);
                        let mut vpos_gap_before = if li == 0 {
                            vpos_gap_before_para
                        } else if use_vpos_unit_positions && cell_first_vpos == 0 {
                            match (p.line_segs.get(li - 1), p.line_segs.get(li)) {
                                (Some(prev), Some(cur))
                                    if !line_seg_is_synthetic(prev)
                                        && !line_seg_is_synthetic(cur) =>
                                {
                                    cur.vertical_pos
                                        > prev.vertical_pos
                                            + prev.line_height
                                            + prev.line_spacing
                                            + vpos_gap_threshold_hu
                                }
                                _ => false,
                            }
                        } else {
                            false
                        };
                        if snaps_to_stored_frame(pi, li) {
                            if let Some(seg) = p.line_segs.get(li) {
                                if !line_seg_is_synthetic(seg) {
                                    let target_top = stored_unit_start_px(
                                        &units,
                                        seg.vertical_pos,
                                        pi == 0 && li == 0,
                                        if li == 0 { spacing_before } else { 0.0 },
                                        pi,
                                        li,
                                    );
                                    if target_top > unit_cum {
                                        lh += target_top - unit_cum;
                                        vpos_gap_before = true;
                                    }
                                }
                            }
                        }
                        units.push(CellUnit {
                            height: lh,
                            following_line_advance: 0.0,
                            reflowed_line_slot: false,
                            hard_break_before,
                            stored_frame_break_before: stored_frame_break_before(li),
                            // 일반 글줄 경로와 같이 가시성 게이트 전의 저장
                            // 되감김을 보존한다. TAC 줄을 포함한 mixed 문단도
                            // 같은 원본 쪽 프레임 경계를 가진다.
                            page_frame_reset_before: hard_break_before,
                            vpos_gap_before,
                            para_idx: pi,
                            vis_start: li,
                            vis_end: li + 1,
                            nested_row: None,
                            nested_row_flow_edges: None,
                            nested_table_fragment: None,
                            mixed_nested_fragment: false,
                            mixed_nested_trailing: false,
                            mixed_nested_content_height: 0.0,
                            mixed_nested_recursive: false,
                            mixed_nested_starts_after_table: false,
                            mixed_nested_source_para_idx: None,
                            recursive_block_prelude_role: RecursiveBlockPreludeRole::None,
                            top_and_bottom_flow: false,
                            empty_spacer: false,
                            owns_stored_closing_line: false,
                            nested_host_closing_line_height: 0.0,
                            non_inline_control_range: None,
                            host_trailing_spacing_charged: false,
                            carried_float_lead: 0.0,
                        });
                        unit_cum += lh;
                    }

                    let has_internal_line_reset = p
                        .line_segs
                        .windows(2)
                        .any(|pair| pair[1].vertical_pos < pair[0].vertical_pos);
                    let stored_square_offset = (self.profile.get().hwp5_stored_pagination_layout()
                        && is_block_rowbreak
                        && cell_has_stored_square_picture_flow)
                        .then(|| {
                            crate::renderer::height_measurer::stored_square_table_anchor_offset(
                                cell, pi,
                            )
                        })
                        .flatten();
                    let target_h = if let Some(frame) = stored_float_frame {
                        // 위에서 이미 계상한 호스트 줄과 float의 겹치는 예약을 뺀다.
                        // 이 원장과 paint가 동일한 앵커 줄 및 바깥 여백을 소비한다.
                        frame.occupied_bottom - (unit_cum - before_host_units)
                    } else if let Some(offset) = stored_square_offset {
                        // 전체·부분 paint가 사용하는 같은 저장 호스트 원점이다.
                        // 표의 바깥 여백을 포함한 상자는 offset+nested_h에서 끝난다.
                        // 호스트 글줄 뒤에 표와 추정 간격을 다시 더하지 않는다.
                        hwpunit_to_px(offset, self.dpi) + nested_h - (unit_cum - before_host_units)
                    } else if source_controls.iter().any(|control| {
                        matches!(control, Control::Table(t)
                            if self.split_cell_nested_table_pushes_first_line(
                                cell, table, styles, p, t, 1.0,
                            ))
                    }) {
                        // [hwpx-cowork] 2026-11-10: 앵커 첫 줄 위를 차지하는 표(세로 오프셋 0 자리차지·옆 자리 없는
                        // 어울림)의 띠는 표 상자(바깥 위·아래 여백 포함) 그대로다 — 추정 간격 4px 를 더하지 않는다.
                        // 한/글 2022 splitCell 2×2 표 재저장 줄: 앵커 줄 6000(표 6000), 바깥 여백 283×2 이면 6566.
                        // 같은 띠를 나뉜 칸 그리기(`table_partial` 글줄을 표 띠 아래부터)가 쓴다.
                        nested_h
                    } else if has_internal_line_reset {
                        (nested_h + 4.0 - line_core_height).max(0.0)
                    } else {
                        nested_h + 4.0
                    };
                    if target_h > 0.5 {
                        let mut fragment_heights: Vec<NestedFlowFragment> = source_controls
                            .iter()
                            .filter_map(|ctrl| {
                                if let Control::Table(t) = ctrl {
                                    let mut fragments =
                                        self.nested_table_mixed_fragment_heights(t, styles);
                                    if (self.profile.get().hwp5_stored_pagination_layout()
                                        || self.profile.get().hwp5_origin_hwpx())
                                        && !self.profile.get().session_edited()
                                        && t.cells.len() == 1
                                        && (t.cells[0].saved_reset_closes_initial_table_frame(t)
                                            || self.saved_nested_row_frames(t, styles).is_some())
                                        && fragments.iter().all(|fragment| fragment.recursive)
                                    {
                                        // Each child owns its own outer margins, including
                                        // every source viewport, before fragments concatenate.
                                        for index in 0..fragments.len() {
                                            let starts = index == 0
                                                || fragments[index].stored_frame_break_before;
                                            let ends = fragments
                                                .get(index + 1)
                                                .is_none_or(|next| next.stored_frame_break_before);
                                            fragments[index].height += if starts {
                                                hwpunit_to_px(t.outer_margin_top as i32, self.dpi)
                                            } else {
                                                0.0
                                            } + if ends {
                                                hwpunit_to_px(
                                                    t.outer_margin_bottom as i32,
                                                    self.dpi,
                                                )
                                            } else {
                                                0.0
                                            };
                                        }
                                    }
                                    Some(fragments)
                                } else {
                                    None
                                }
                            })
                            .flatten()
                            .collect();
                        let row_fragments = if fragment_heights.is_empty() {
                            match source_controls
                                .iter()
                                .filter_map(|ctrl| match ctrl {
                                    Control::Table(t) => Some(t.as_ref()),
                                    _ => None,
                                })
                                .collect::<Vec<_>>()
                                .as_slice()
                            {
                                [nt] => self.text_host_nested_row_fragments(nt, styles),
                                _ => None,
                            }
                        } else {
                            None
                        };
                        if let Some(mut rows) = row_fragments {
                            // 행 조각 합과 이 문단의 표 예약(`target_h`)의 차이는 호스트
                            // 글줄 끝에서 표 위끝까지의 오프셋과 아래 바깥여백이다. 앞 몫은
                            // 첫 행 조각이 소유한다(빈 호스트 행 유닛의 om_top 과 같은 자리).
                            let rows_total: f64 = rows.iter().map(|fragment| fragment.height).sum();
                            let lead = (target_h - rows_total).max(0.0);
                            if let Some(first) = rows.first_mut() {
                                first.height += lead;
                            }
                            // 바깥여백을 뺀 나머지가 호스트 글줄 끝→표 위끝 오프셋이다.
                            let carried_lead = source_controls
                                .iter()
                                .find_map(|ctrl| match ctrl {
                                    Control::Table(t) => Some(
                                        lead - hwpunit_to_px(
                                            i32::from(t.outer_margin_top)
                                                + i32::from(t.outer_margin_bottom),
                                            self.dpi,
                                        ),
                                    ),
                                    _ => None,
                                })
                                .unwrap_or(0.0)
                                .max(0.0);
                            for (index, fragment) in rows.into_iter().enumerate() {
                                let height = fragment.height;
                                units.push(CellUnit {
                                    height,
                                    following_line_advance: 0.0,
                                    reflowed_line_slot: false,
                                    hard_break_before: fragment.hard_break_before,
                                    stored_frame_break_before: fragment.stored_frame_break_before,
                                    page_frame_reset_before: fragment.hard_break_before,
                                    vpos_gap_before: false,
                                    para_idx: pi,
                                    vis_start: line_count,
                                    vis_end: line_count,
                                    nested_row: Some(fragment.row),
                                    nested_row_flow_edges: None,
                                    nested_table_fragment: Some(fragment.cut),
                                    mixed_nested_fragment: false,
                                    mixed_nested_trailing: false,
                                    mixed_nested_content_height: 0.0,
                                    mixed_nested_recursive: false,
                                    mixed_nested_starts_after_table: false,
                                    mixed_nested_source_para_idx: None,
                                    recursive_block_prelude_role: RecursiveBlockPreludeRole::None,
                                    top_and_bottom_flow: false,
                                    empty_spacer: false,
                                    owns_stored_closing_line: false,
                                    nested_host_closing_line_height: 0.0,
                                    non_inline_control_range: None,
                                    host_trailing_spacing_charged: false,
                                    carried_float_lead: if index == 0 { carried_lead } else { 0.0 },
                                });
                                unit_cum += height;
                            }
                        } else if fragment_heights.is_empty() {
                            const NESTED_FRAGMENT_UNIT_PX: f64 = 16.0;
                            let mut remaining = target_h;
                            while remaining > 0.5 {
                                let h = remaining.min(NESTED_FRAGMENT_UNIT_PX);
                                fragment_heights.push(NestedFlowFragment {
                                    height: h,
                                    hard_break_before: false,
                                    stored_frame_break_before: false,
                                    trailing: false,
                                    content_height: h,
                                    recursive: false,
                                    starts_after_table: false,
                                    source_para_idx: None,
                                    recursive_block_prelude_role: RecursiveBlockPreludeRole::None,
                                });
                                remaining -= h;
                            }
                        } else if self.profile.get().hwp5_stored_pagination_layout()
                            && !self.profile.get().session_edited()
                            && source_controls
                                .iter()
                                .filter_map(|ctrl| match ctrl {
                                    Control::Table(table) => Some(table),
                                    _ => None,
                                })
                                .all(|table| {
                                    table.cells.len() == 1
                                        && table.cells[0]
                                            .saved_reset_closes_initial_table_frame(table)
                                })
                            && fragment_heights.iter().all(|fragment| fragment.recursive)
                        {
                            // Source viewport padding and each child's outer margins
                            // already belong to the projected fragments, not an aggregate
                            // legacy target that can transfer the final frame into the first.
                        } else {
                            let current_h: f64 = fragment_heights
                                .iter()
                                .map(|fragment| fragment.height)
                                .sum();
                            // [Task #1809] top pad 차감(c7dbe8a2, 종전 HWPX 한정)을 소스
                            // 무관화 — 한글 편집기 대조에서 pad 적용 컷 위치가 정답
                            // (admrul_0556 p1 조각 하단: 한글 808.8 = pad 적용 808.7,
                            // 미적용 810.1). HWP5 재파스에도 동일 적용해야 정합.
                            let hwpx_rowbreak_top_pad = if is_block_rowbreak
                                && !has_internal_line_reset
                                && stored_float_frame.is_none()
                            {
                                source_controls
                                    .iter()
                                    .filter_map(|ctrl| {
                                        if let Control::Table(t) = ctrl {
                                            let top_pad = t
                                                .cells
                                                .iter()
                                                .filter(|cell| cell.row == 0)
                                                .map(|cell| {
                                                    let (_, _, pad_top, _) =
                                                        self.resolve_cell_padding(cell, t);
                                                    pad_top
                                                })
                                                .fold(0.0f64, f64::max);
                                            Some(top_pad)
                                        } else {
                                            None
                                        }
                                    })
                                    .sum::<f64>()
                            } else {
                                0.0
                            };
                            let top_up = (target_h - current_h).max(0.0);
                            let target_h = target_h - hwpx_rowbreak_top_pad.min(top_up);
                            if target_h > current_h + 0.5 {
                                if let Some(first) = fragment_heights.first_mut() {
                                    first.height += target_h - current_h;
                                    first.content_height = first.content_height.max(first.height);
                                }
                            }
                        }
                        for fragment in fragment_heights {
                            units.push(CellUnit {
                                height: fragment.height,
                                following_line_advance: 0.0,
                                reflowed_line_slot: false,
                                hard_break_before: fragment.hard_break_before,
                                stored_frame_break_before: fragment.stored_frame_break_before,
                                page_frame_reset_before: false,
                                vpos_gap_before: false,
                                para_idx: pi,
                                vis_start: line_count,
                                vis_end: line_count,
                                nested_row: None,
                                nested_row_flow_edges: None,
                                nested_table_fragment: None,
                                mixed_nested_fragment: true,
                                mixed_nested_trailing: fragment.trailing,
                                mixed_nested_content_height: fragment.content_height,
                                mixed_nested_recursive: fragment.recursive,
                                mixed_nested_starts_after_table: fragment.starts_after_table,
                                mixed_nested_source_para_idx: fragment.source_para_idx,
                                recursive_block_prelude_role: fragment.recursive_block_prelude_role,
                                top_and_bottom_flow: false,
                                empty_spacer: false,
                                owns_stored_closing_line: false,
                                nested_host_closing_line_height: 0.0,
                                non_inline_control_range: None,
                                host_trailing_spacing_charged: false,
                                carried_float_lead: 0.0,
                            });
                            unit_cum += fragment.height;
                        }
                    }
                    attach_stored_square_picture_owner(&mut units, pi);
                    let non_inline_range = append_non_inline_units(
                        &mut units,
                        pi,
                        para_non_inline_extra_h,
                        para_top_and_bottom_h,
                        para_other_non_inline_h,
                        self.paragraph_cell_top_and_bottom_control_range(&source_controls),
                    );
                    tag_other_non_inline_control_units(
                        &mut units,
                        non_inline_range,
                        &para_other_non_inline_controls,
                    );
                    continue;
                }
            }
            // 공백만 있는 문단도 서로 다른 원본 글줄을 소유한다. 뒤 글줄의
            // TAC 표와 앞 빈 글줄을 한 atom으로 묶으면 쪽 경계에서 앞 줄을
            // 다음 쪽에 재생한다. 저장 줄이 개체 상자를 포함한다고 입증될 때
            // 기존 글줄 유닛 경로를 사용해 컷과 paint의 control 소속을 공유한다.
            let mut has_later_inline_owner = false;
            let stored_inline_line_owners = has_table_in_para
                && line_count > 1
                && line_count == p.line_segs.len()
                && !self.profile.get().session_edited()
                && (self.profile.get().hwp5_stored_pagination_layout()
                    || self.profile.get().hwpx_stored_layout())
                && !cell.dirty_flag
                && !p.stored_text_partition_is_dirty()
                && !p.cell_format_vpos_dirty
                && p.line_segs.iter().all(|line| !line_seg_is_synthetic(line))
                && p.controls.iter().enumerate().all(|(ci, control)| {
                    let Control::Table(child) = control else {
                        return matches!(control, Control::ColumnDef(columns)
                            if columns.column_count == 1);
                    };
                    let Some(owner) = super::super::control_line_seg_index(p, ci) else {
                        return false;
                    };
                    let Some(line) = p.line_segs.get(owner) else {
                        return false;
                    };
                    let object_box = i64::from(child.common.height)
                        + i64::from(child.outer_margin_top)
                        + i64::from(child.outer_margin_bottom);
                    has_later_inline_owner |=
                        owner > 0 && line.vertical_pos > p.line_segs[0].vertical_pos;
                    child.common.treat_as_char
                        && child.common.height > 0
                        && i64::from(line.line_height) + 2 >= object_box
                })
                && has_later_inline_owner;
            if (line_count == 0 || has_separate_table_units) && !stored_inline_line_owners {
                // [#6776] **글자처럼 취급(TAC) 그림도 함께 센다.** 종전에는 `Control::Table`
                // 만 계상해, 줄이 0개인 문단의 TAC 그림이 회계에서 통째로 빠졌다
                // (78494 자식 1×1 칸 `pi=12` 312.4px · `pi=23` 725.4px, 합 1,037.8px).
                // 페인트는 그 높이만큼 자리를 잡으므로 컷만 짧아져 조각이 프레임을 넘었다.
                // 비-TAC 그림은 `para_non_inline_h` 소관이라 제외한다(이중 계상 방지).
                let nested_h: f64 = source_controls
                    .iter()
                    .map(|ctrl| match ctrl {
                        // [hwpx-cowork] 2026-11-10: 쪽 좌표로 벗어나는 표는 칸 흐름 몫이 없다(위 `has_table_in_para`).
                        Control::Table(t) if Self::split_cell_nested_table_is_flowless_in(t, Self::split_cell_side_lane_width_hu(cell, i64::from(crate::renderer::px_to_hwpunit(inner_width, self.dpi)))) => 0.0,
                        Control::Table(t) => {
                            self.calc_nested_table_height(t, styles)
                                + if host_is_cell_last_para {
                                    para_relative_float_table_lead(t, self.dpi)
                                } else {
                                    0.0
                                }
                        }
                        Control::Picture(pic) if pic.common.treat_as_char && line_count == 0 => {
                            hwpunit_to_px(pic.common.height.min(i32::MAX as u32) as i32, self.dpi)
                                + hwpunit_to_px(pic.common.margin.top as i32, self.dpi)
                                + hwpunit_to_px(pic.common.margin.bottom as i32, self.dpi)
                        }
                        _ => 0.0,
                    })
                    .sum();
                let para_h = if let Some(advance) = stored_empty_successor_advance {
                    // 저장 전진량은 현재 앞 간격까지 포함한다. 온전한 셀과
                    // 조각 paint도 이 결과를 그대로 소비하므로 다시 더하지 않는다.
                    advance
                } else if let Some(advance) = stored_frame_empty_advance {
                    spacing_before + advance + spacing_after
                } else if let Some(advance) = stored_overlap_spacer_advance_px {
                    advance
                } else if collapse_empty_rowbreak_spacer {
                    0.0
                } else if line_count == 0 {
                    let h = if nested_h > 0.0 {
                        // 원자 표도 호스트 글줄의 뒤 간격을 소유한다. 행별 투영과
                        // 측정·부분 배치에서 쓰는 같은 간격을 한 번 계상한다.
                        // 조각 끝의 이송 간격 제외는 nested_atom_invisible_tail이
                        // 이 유닛과 실제 표 상자의 차이로 판정한다.
                        nested_h
                            + if is_last_para {
                                0.0
                            } else {
                                crate::renderer::height_measurer::no_ls_tac_table_host_trailing_spacing_px(
                                    p, styles, self.dpi,
                                )
                                .unwrap_or(0.0)
                            }
                    } else if crate::renderer::para_has_no_stored_line_segs(p)
                        && source_controls.is_empty()
                    {
                        // [#2169] NO_LS 순수 빈 문단 = 완전한 em 줄박스 (한글 공식:
                        // 80168 r4 c2 = 10줄×em + 9gap 정확). 비마지막 문단은
                        // fs×ls%(gap 포함 동치), 셀 마지막 문단은 em.
                        self.reflow_empty_cell_line_metrics(p, styles, para_style, is_last_para)
                            .0
                    } else {
                        hwpunit_to_px(400, self.dpi)
                    };
                    spacing_before + h + spacing_after
                } else {
                    let line_based_h: f64 = comp
                        .lines
                        .iter()
                        .enumerate()
                        .map(|(li, line)| {
                            let h = corrected_h(line, li);
                            let ls = hwpunit_to_px(line.line_spacing, self.dpi);
                            let is_cell_last_line = is_last_para && li + 1 == line_count;
                            // 셀 마지막 줄의 높이는 유지하고, 뒤에 줄이 없으면 줄간격은 제외한다.
                            let include_trailing_ls = !is_cell_last_line;
                            let mut lh = if include_trailing_ls { h + ls } else { h };
                            if li == 0 {
                                lh += spacing_before;
                            }
                            if li == line_count - 1 {
                                lh += spacing_after;
                            }
                            lh
                        })
                        .sum();
                    let has_visible_text_with_nested = use_vpos_unit_positions
                        && comp
                            .lines
                            .iter()
                            .any(|line| line.runs.iter().any(|run| !run.text.trim().is_empty()));
                    if let Some(occupied) =
                        crate::renderer::float_placement::reflow_block_table_host_occupied_height(
                            p,
                            line_based_h - spacing_before - spacing_after,
                            // 칸 마지막 문단의 `nested_h` 는 세로 오프셋(`para_relative_float_table_lead`)을 이미 품는다 — 규칙 함수가
                            // 오프셋을 더하므로 표 몫만 넘긴다.
                            nested_h
                                - if host_is_cell_last_para {
                                    source_controls
                                        .iter()
                                        .map(|ctrl| match ctrl {
                                            Control::Table(t) => para_relative_float_table_lead(t, self.dpi),
                                            _ => 0.0,
                                        })
                                        .sum::<f64>()
                                } else {
                                    0.0
                                },
                            spacing_after,
                            self.dpi,
                        )
                    {
                        spacing_before + occupied + spacing_after
                    } else if has_visible_text_with_nested && nested_h > 0.0 {
                        line_based_h + nested_h + 4.0
                    } else {
                        nested_h.max(line_based_h)
                    }
                };
                let hard_break_before = reset_before;
                let mut para_h = para_h;
                let mut vpos_gap_before = vpos_gap_before_para;
                if snaps_to_stored_frame(pi, 0) {
                    if let Some(seg) = p.line_segs.first() {
                        if !line_seg_is_synthetic(seg) {
                            let target_top = stored_unit_start_px(
                                &units,
                                seg.vertical_pos,
                                pi == 0,
                                spacing_before,
                                pi,
                                0,
                            );
                            if target_top > unit_cum {
                                let delta = target_top - unit_cum;
                                let suppress_hwpx_mixed_nested_gap =
                                    self.profile.get().hwpx_stored_layout()
                                        && prev_para_has_mixed_nested_table
                                        && delta <= 24.0;
                                if !suppress_hwpx_mixed_nested_gap {
                                    para_h += delta;
                                    vpos_gap_before = true;
                                }
                            }
                        }
                    }
                }
                let following_line_advance =
                    if let Some(geometry) = &stored_empty_successor_geometry {
                        geometry.trailing
                    } else if closing_empty_line_advance.is_some() {
                        p.line_segs
                            .last()
                            .map_or(0.0, |line| hwpunit_to_px(line.line_spacing, self.dpi))
                    } else if line_count == 0
                        && source_controls.is_empty()
                        && p.text.is_empty()
                        && crate::renderer::para_has_no_stored_line_segs(p)
                        && !collapse_empty_rowbreak_spacer
                    {
                        self.reflow_empty_cell_line_metrics(p, styles, para_style, is_last_para)
                            .1
                    } else if trailing_spacing_follows_line(source_controls)
                        && para_has_visible_text
                        && stored_empty_successor_advance.is_none()
                        && stored_frame_empty_advance.is_none()
                        && stored_overlap_spacer_advance_px.is_none()
                        && !collapse_empty_rowbreak_spacer
                        && (!is_last_para || (para_count > 1 && table.common.treat_as_char))
                    {
                        comp.lines.last().map_or(0.0, |line| {
                            if line.runs.iter().any(|run| !run.text.trim().is_empty()) {
                                hwpunit_to_px(line.line_spacing, self.dpi).max(0.0)
                            } else {
                                0.0
                            }
                        })
                    } else {
                        0.0
                    };
                units.push(CellUnit {
                    height: para_h,
                    following_line_advance,
                    reflowed_line_slot: p.line_segs.last().is_none_or(line_seg_is_synthetic),
                    // [Task #1488] 비가시 빈 문단(중첩표 없음)의 오버레이 리셋은 페이지를
                    // 강제 분할하지 않는다 — 여분 빈 연속 페이지 방지. 중첩표가 있으면
                    // 가시 콘텐츠를 가지므로 리셋 보존.
                    hard_break_before: hard_break_before
                        && (has_table_in_para
                            || para_has_visible_text
                            || self.stored_cell_reset_closes_body(cell, table, pi, 0, styles)),
                    // [#6013] 빈 문단이어도 **쪽-스케일 저장 프레임 되감김**
                    // (is_stored_frame_rewind: 직전 끝이 본문 절반 이상 내려간 뒤
                    // 되감김)은 나른다 — 30269 p[17](vpos 67053+1200 → 500)이
                    // 이 플래그를 잃으면 capacity cut 이 저장 chunk 경계 0.8px
                    // 앞(28유닛)에서 멈춰 마지막 줄이 다음 쪽으로 밀린다(한글
                    // 2020 은 29유닛 수용). hard_break_before 는 #1488 그대로
                    // 꺼져 있어 빈 문단 리셋이 쪽을 강제 분할하지는 않는다 —
                    // 이 플래그는 absorb_tail_before_stored_frame_break 의 흡수
                    // 목표로만 쓰인다.
                    stored_frame_break_before: stored_frame_break_before_para,
                    // 원본 기하는 첫 조각 인증에 전달한다. 가시 내용의 강제 컷은
                    // 위 별도 인증을 사용하므로 빈 문단이 임의의 쪽을 만들지 않는다.
                    page_frame_reset_before: hard_break_before || paragraph_origin_rewind.is_some(),
                    vpos_gap_before: vpos_gap_before && !collapse_empty_rowbreak_spacer,
                    para_idx: pi,
                    vis_start: 0,
                    vis_end: if collapse_empty_rowbreak_spacer {
                        0
                    } else {
                        line_count.max(1)
                    },
                    nested_row: None,
                    nested_row_flow_edges: None,
                    nested_table_fragment: None,
                    mixed_nested_fragment: false,
                    mixed_nested_trailing: false,
                    mixed_nested_content_height: 0.0,
                    mixed_nested_recursive: false,
                    mixed_nested_starts_after_table: false,
                    mixed_nested_source_para_idx: None,
                    recursive_block_prelude_role: RecursiveBlockPreludeRole::None,
                    top_and_bottom_flow: para_top_and_bottom_flow_unit,
                    empty_spacer: is_empty_spacer_para,
                    owns_stored_closing_line: closing_empty_line_advance.is_some(),
                    nested_host_closing_line_height: 0.0,
                    non_inline_control_range: None,
                    host_trailing_spacing_charged: false,
                    carried_float_lead: 0.0,
                });
                unit_cum += para_h;
            } else {
                // 저장 좌우 조각은 한 물리 줄이므로 조각 사이에서는 셀을 분할하지 않는다.
                let is_row_fragment = |li| {
                    line_count == p.line_segs.len()
                        && crate::renderer::height_measurer::stored_seg_is_row_fragment(p, li)
                };
                for li in 0..line_count {
                    if is_row_fragment(li) {
                        continue;
                    }
                    let mut row_end = li + 1;
                    while row_end < line_count && is_row_fragment(row_end) {
                        row_end += 1;
                    }
                    // layout_composed_paragraph도 마지막 가로 조각에서만 y를 전진한다.
                    let last_fragment = row_end - 1;
                    let line = &comp.lines[last_fragment];
                    let h = corrected_h(line, last_fragment);
                    let ls = hwpunit_to_px(line.line_spacing, self.dpi);
                    let is_cell_last_line = is_last_para && row_end == line_count;
                    // 셀 마지막 줄의 높이는 유지하고, 뒤에 줄이 없으면 줄간격은 제외한다.
                    let include_trailing_ls = !is_cell_last_line;
                    let mut lh = if collapse_stored_square_picture_source_line {
                        0.0
                    } else if include_trailing_ls {
                        h + ls
                    } else {
                        h
                    };
                    if let Some(advance) = stored_empty_successor_advance {
                        lh = advance;
                    } else if let Some(advance) = stored_overlap_spacer_advance_px {
                        // 접기 대신 저장 전진량을 그대로 점유로 쓴다 (위 #6923 주석).
                        lh = advance;
                    } else if collapse_empty_rowbreak_spacer {
                        lh = 0.0;
                    } else {
                        if li == 0 {
                            lh += spacing_before;
                        }
                        if row_end == line_count {
                            lh += spacing_after;
                        }
                    }
                    let hard_break_before = line_reset_before(li);
                    let mut vpos_gap_before = if li == 0 {
                        vpos_gap_before_para
                    } else if use_vpos_unit_positions && cell_first_vpos == 0 {
                        match (p.line_segs.get(li - 1), p.line_segs.get(li)) {
                            (Some(prev), Some(cur))
                                if !line_seg_is_synthetic(prev) && !line_seg_is_synthetic(cur) =>
                            {
                                cur.vertical_pos
                                    > prev.vertical_pos
                                        + prev.line_height
                                        + prev.line_spacing
                                        + vpos_gap_threshold_hu
                            }
                            _ => false,
                        }
                    } else {
                        false
                    };
                    if snaps_to_stored_frame(pi, li) {
                        if let Some(seg) = p.line_segs.get(li) {
                            if !line_seg_is_synthetic(seg) {
                                let target_top = stored_unit_start_px(
                                    &units,
                                    seg.vertical_pos,
                                    pi == 0 && li == 0,
                                    if li == 0
                                        && stored_overlap_spacer_advance_px.is_none()
                                        && !collapse_empty_rowbreak_spacer
                                    {
                                        spacing_before
                                    } else {
                                        0.0
                                    },
                                    pi,
                                    li,
                                );
                                if target_top > unit_cum {
                                    let delta = target_top - unit_cum;
                                    let suppress_hwpx_mixed_nested_gap =
                                        self.profile.get().hwpx_stored_layout()
                                            && li == 0
                                            && prev_para_has_mixed_nested_table
                                            && delta <= 24.0;
                                    if !suppress_hwpx_mixed_nested_gap {
                                        lh += delta;
                                        vpos_gap_before = true;
                                    }
                                }
                            }
                        }
                    }
                    // 줄간격은 실제 조판 결과에서 한 번 생산한다. 빈 줄·개체의
                    // 대체 점유나 저장 spacer는 글줄 뒤의 여백으로 추측하지 않는다.
                    let following_line_advance =
                        if let Some(geometry) = &stored_empty_successor_geometry {
                            geometry.trailing
                        } else if closing_empty_line_advance.is_some() {
                            p.line_segs
                                .get(last_fragment)
                                .map_or(0.0, |line| hwpunit_to_px(line.line_spacing, self.dpi))
                        } else if trailing_spacing_follows_line(source_controls)
                            && include_trailing_ls
                            && stored_empty_successor_advance.is_none()
                            && stored_overlap_spacer_advance_px.is_none()
                            && !collapse_empty_rowbreak_spacer
                            && !collapse_stored_square_picture_source_line
                        {
                            ls.max(0.0)
                        } else {
                            0.0
                        };
                    units.push(CellUnit {
                        height: lh,
                        following_line_advance,
                        reflowed_line_slot: p
                            .line_segs
                            .get(last_fragment)
                            .is_none_or(line_seg_is_synthetic),
                        // [Task #1488] 비가시(빈 텍스트) 오버레이 스페이서 문단이 만든 vpos
                        // 리셋은 페이지를 강제 분할하지 않는다. 셀 안에서 본문 텍스트 위에
                        // 겹쳐 놓인 빈 문단(동일/역방향 vpos)들이 리셋마다 페이지를 1장씩
                        // 양산하던 여분 빈 연속 페이지 회귀를 제거한다. 가시 텍스트 문단 사이
                        // 리셋(Task #993 의도)은 그대로 하드 브레이크로 보존한다.
                        hard_break_before: hard_break_before
                            && (para_has_visible_text
                                || self.stored_cell_reset_closes_body(cell, table, pi, li, styles)),
                        // [#6013] 쪽-스케일 저장 프레임 되감김은 빈 문단이어도
                        // 나른다(위 whole-para 분기와 동일 원칙 — 판정 자체가
                        // is_stored_frame_rewind 의 본문-절반 하한을 통과한 신호다).
                        // hard_break_before 는 #1488 그대로 가시 문단 한정이라
                        // 빈 문단 리셋이 쪽을 강제 분할하지는 않는다.
                        stored_frame_break_before: stored_frame_break_before(li),
                        // 첫 줄 원점의 되감김도 원본 조각 인증까지 보존한다.
                        page_frame_reset_before: hard_break_before
                            || (li == 0 && paragraph_origin_rewind.is_some()),
                        vpos_gap_before: vpos_gap_before && !collapse_empty_rowbreak_spacer,
                        para_idx: pi,
                        vis_start: if collapse_empty_rowbreak_spacer {
                            0
                        } else {
                            li
                        },
                        vis_end: if collapse_empty_rowbreak_spacer {
                            0
                        } else {
                            row_end
                        },
                        nested_row: None,
                        nested_row_flow_edges: None,
                        nested_table_fragment: None,
                        mixed_nested_fragment: false,
                        mixed_nested_trailing: false,
                        mixed_nested_content_height: 0.0,
                        mixed_nested_recursive: false,
                        mixed_nested_starts_after_table: false,
                        mixed_nested_source_para_idx: None,
                        recursive_block_prelude_role: if is_exact_recursive_prelude {
                            RecursiveBlockPreludeRole::OneLineHeadingBeforeSingleCellTable
                        } else {
                            RecursiveBlockPreludeRole::None
                        },
                        top_and_bottom_flow: para_top_and_bottom_flow_unit,
                        empty_spacer: is_empty_spacer_para,
                        owns_stored_closing_line: closing_empty_line_advance.is_some(),
                        nested_host_closing_line_height: 0.0,
                        non_inline_control_range: None,
                        host_trailing_spacing_charged: false,
                        carried_float_lead: 0.0,
                    });
                    unit_cum += lh;
                }
            }
            attach_stored_square_picture_owner(&mut units, pi);
            // 그림 띠와 호스트 줄은 같은 원점에서 시작한다. 실제로 생산한
            // 호스트 전진을 한 번 빼고 남는 점유만 별도 flow 유닛에 맡긴다.
            let (para_non_inline_extra_h, para_top_and_bottom_h) = if let Some(band) =
                crate::renderer::float_placement::paragraph_picture_band(p, self.dpi)
            {
                let host_advance: f64 = units[para_unit_start..]
                    .iter()
                    .map(|unit| unit.height)
                    .sum();
                (
                    (band.height + spacing_before + spacing_after - host_advance).max(0.0),
                    band.height,
                )
            } else {
                (para_non_inline_extra_h, para_top_and_bottom_h)
            };
            let non_inline_range = append_non_inline_units(
                &mut units,
                pi,
                para_non_inline_extra_h,
                para_top_and_bottom_h,
                para_other_non_inline_h,
                self.paragraph_cell_top_and_bottom_control_range(&source_controls),
            );
            tag_other_non_inline_control_units(
                &mut units,
                non_inline_range,
                &para_other_non_inline_controls,
            );
            if parallel_other_band.is_some()
                && para_top_and_bottom_h == 0.0
                && stored_square_picture_controls.is_empty()
                && comp.lines.len() == 1
                && crate::renderer::float_placement::parallel_cell_picture_band_height(p, self.dpi)
                    .is_some()
                && units.len() > para_unit_start + 1
                && units[para_unit_start].vis_start == 0
                && units[para_unit_start].vis_end == 1
            {
                // The host line and the parallel object band share an origin.
                // Keep a source line owner, but transfer its overlapping advance to
                // the indivisible object owner. A cut between them preserves the
                // blank cell while reserving the entire band on the continuation.
                let overlap = corrected_h(&comp.lines[0], 0).min(units[para_unit_start].height);
                units[para_unit_start].height -= overlap;
                let band_height = overlap
                    + units[para_unit_start + 1..]
                        .iter()
                        .map(|u| u.height)
                        .sum::<f64>();
                let mut band = units.remove(para_unit_start + 1);
                band.height = band_height;
                band.non_inline_control_range = Some((0, source_controls.len() - 1));
                units.truncate(para_unit_start + 1);
                units.push(band);
            }
        }

        if self.profile.get().hwp5_stored_pagination_layout()
            && !self.profile.get().session_edited()
            && !self
                .render_normalization
                .borrow()
                .cell_frame_reflowed(table, cell)
        {
            if let Some(flow) = crate::renderer::float_placement::stored_picture_cell_flow(cell) {
                // 다음 저장 앵커까지의 전진량은 이미 그림과 빈 줄을 함께 담는다.
                // 내용·그림 소유 유닛은 유지하고 같은 공간을 다시 더한 몫만 회수한다.
                for (pi, para) in cell.paragraphs.iter().enumerate() {
                    let origin = flow.paragraph_origins_hu[pi];
                    let next = flow
                        .paragraph_origins_hu
                        .get(pi + 1)
                        .copied()
                        .unwrap_or(flow.content_end_hu);
                    if origin != para.line_segs[0].vertical_pos && para.controls.len() > 1 {
                        if let Some(template) = units
                            .iter()
                            .find(|unit| {
                                unit.para_idx == pi && unit.non_inline_control_range.is_some()
                            })
                            .cloned()
                        {
                            // 첫 그림을 이미 담은 앵커는 공간을 다시 점유하지 않는다.
                            // 서로 다른 원본 그림은 각각의 컷 소유로 유지한다.
                            let insertion = units
                                .iter()
                                .position(|unit| unit.para_idx > pi)
                                .unwrap_or(units.len());
                            let mut replacements = Vec::new();
                            let mut previous_end = 0;
                            for (control, picture) in para.controls.iter().enumerate() {
                                let Control::Picture(picture) = picture else {
                                    unreachable!();
                                };
                                let end = flow.control_offsets_hu[pi][control]
                                    .saturating_add(picture.common.height as i32)
                                    .max(previous_end);
                                let mut unit = template.clone();
                                unit.height = hwpunit_to_px(end - previous_end, self.dpi);
                                unit.non_inline_control_range = Some((control, control));
                                replacements.push(unit);
                                previous_end = end;
                            }
                            units.splice(insertion..insertion, replacements);
                            units.retain_mut(|unit| {
                                if unit.para_idx == pi && unit.non_inline_control_range.is_none() {
                                    unit.height = 0.0;
                                }
                                unit.para_idx != pi
                                    || unit.non_inline_control_range
                                        != template.non_inline_control_range
                            });
                        }
                    }
                    let mut remaining = hwpunit_to_px(next - origin, self.dpi);
                    for unit in units.iter_mut().filter(|unit| unit.para_idx == pi) {
                        let height = unit.height.min(remaining);
                        remaining -= height;
                        unit.height = height;
                    }
                    if remaining > 0.0 {
                        if let Some(unit) = units.iter_mut().rev().find(|unit| unit.para_idx == pi)
                        {
                            unit.height += remaining;
                        }
                    }
                }
            }
        }
        let mut units =
            self.delay_empty_anchor_topandbottom_flow_units_before_hard_break(units, cell, table);

        // [#5885] 저장 사다리 종점 정합 — 중첩 표 호스트 문단이 셀 마지막이면 그
        // 문단 뒤 간격을 흡수할 다음 유닛이 없어 유닛 합이 저장 종점보다 짧아진다
        // (3171199 p2: 유닛 521.7 vs 저장 531.4, 행이 9.6px 짧아 바깥 행 구분선이
        // 중첩 표 마지막 행 한가운데를 가로지르고 다음 행이 겹쳐 그려진다). 한글은
        // 저장 사다리 종점까지 행을 닫는다. 텍스트-전용 문단 유닛은 corrected
        // line height 가 문단 간격을 이미 담아 차이가 안 나므로, 마지막 문단이
        // 중첩 표 호스트이고 사다리가 단조·비합성일 때만 차액을 마지막 유닛에
        // 가산한다. use_vpos_unit_positions(같은 문단 텍스트+표 셀 한정)가 꺼진
        // 표에서도 성립하는 물리 계약이라 별도 후처리로 둔다.
        if native_hwp5_rowbreak_float_ladder
            && cell_has_local_vpos_origin
            && cell
                .paragraphs
                .last()
                .is_some_and(|p| p.controls.iter().any(|c| matches!(c, Control::Table(_))))
        {
            let mut monotonic = true;
            let mut prev_vpos = i32::MIN;
            let mut stored_end = 0i32;
            let mut any = false;
            'scan: for p in &cell.paragraphs {
                for seg in &p.line_segs {
                    if line_seg_is_synthetic(seg) || seg.vertical_pos < 0 {
                        monotonic = false;
                        break 'scan;
                    }
                    if seg.vertical_pos < prev_vpos {
                        monotonic = false;
                        break 'scan;
                    }
                    prev_vpos = seg.vertical_pos;
                    stored_end = stored_end.max(seg.vertical_pos.saturating_add(seg.line_height));
                    any = true;
                }
            }
            if monotonic && any {
                let stored_end_px = normalized_vpos_px(stored_end);
                let unit_sum: f64 = units.iter().map(|u| u.height).sum();
                let shortfall = stored_end_px - unit_sum;
                // 한 문단 간격 규모만 인정 — 그 이상은 쪽 스케일 사다리 등 다른
                // 축이므로 손대지 않는다.
                if shortfall > 0.5 && shortfall <= 32.0 {
                    if let Some(last) = units.last_mut() {
                        last.height += shortfall;
                    }
                }
            }
        }

        // [#5782] 저장 사다리 구간별 스팬 정합 — 중첩 표 호스트 유닛은 표 높이
        // 분해값이라 호스트 문단 뒤 간격이 없다. 텍스트 문단 유닛은 corrected
        // line height 가 문단 간격을 담아 다음 유닛이 그 갭을 흡수하지만, 호스트
        // 문단 뒤 갭(특히 lh 미흡수 표: 표가 줄 아래로 흐르고 다음 문단 vpos 가
        // 그 공간을 증언)은 아무 유닛도 담지 않아 유닛 합이 저장 스팬보다 짧아진다.
        // 그러면 쪽나눔 회계(유닛 합)와 페인트(저장 vpos)가 어긋나 조각 셀 clip 이
        // 마지막 글줄과 표 아래 괘선을 삼킨다(2181727 p7: 회계 867.5 vs 저장
        // 891.1, 19.8px 절단 · 3171199 p3: 7.6px). 한글은 저장 스팬대로 조각을
        // 닫는다. 저장 vpos 정렬(use_vpos_unit_positions)은 "같은 문단 텍스트+표"
        // 셀 한정이라 마커-전용 호스트 문단 셀에선 꺼져 있다 — 이 후처리는 그
        // 형상에서 리셋(쪽 경계) 구간별로 유닛 합을 저장 스팬에 맞춘다.
        if native_hwp5_rowbreak_float_ladder && cell_has_local_vpos_origin {
            // 리셋 경계로 (문단, 줄) 키의 구간을 나눈다. 비합성 사다리만 신뢰.
            // 키는 (para_idx, line_idx) 사전식 — 문단 중간 리셋(쪽 경계가 문단
            // 안에 있는 흔한 형상)도 줄 단위로 정확히 갈린다.
            type SegKey = (usize, usize);
            let mut all_stored = true;
            // (start_key, end_key_exclusive, first_vpos, end_vpos, has_table_host,
            //  리셋으로 닫힌 구간인가)
            let mut spans: Vec<(SegKey, SegKey, i32, i32, bool, bool)> = Vec::new();
            let mut cur: Option<(SegKey, i32, i32, bool)> = None;
            let mut previous_segment = None;
            'seg_scan: for (pi, p) in cell.paragraphs.iter().enumerate() {
                let hosts_table = p.controls.iter().any(|c| matches!(c, Control::Table(_)));
                for (si, seg) in p.line_segs.iter().enumerate() {
                    if line_seg_is_synthetic(seg) || seg.vertical_pos < 0 {
                        all_stored = false;
                        break 'seg_scan;
                    }
                    // 순방향으로 겹치는 줄 상자는 새 프레임이 아니다.
                    // 실제 컷과 같은 원본 되감김 판정을 소비한다.
                    let reset = previous_segment
                        .is_some_and(|previous| is_stored_frame_rewind(previous, seg, pi, si));
                    if reset {
                        if let Some((s, fv, ev, host)) = cur.take() {
                            // 다음 줄이 위로 되감겼다 = 이 구간은 여기서 닫혔다.
                            spans.push((s, (pi, si), fv, ev, host, true));
                        }
                    }
                    let end = seg.vertical_pos.saturating_add(seg.line_height);
                    match &mut cur {
                        Some((_, _, ev, host)) => {
                            *ev = (*ev).max(end);
                            // 컨트롤은 호스트 줄(첫 줄)이 속한 구간에 귀속한다.
                            *host |= hosts_table && si == 0;
                        }
                        None => cur = Some(((pi, si), seg.vertical_pos, end, hosts_table)),
                    }
                    previous_segment = Some(seg);
                }
            }
            if let Some((s, fv, ev, host)) = cur.take() {
                // 마지막 구간은 셀 안에서 닫혔다는 증거가 없다 — 열린 채로 표시한다.
                spans.push((s, (usize::MAX, 0), fv, ev, host, false));
            }
            if all_stored && !spans.is_empty() {
                // 대상은 **리셋으로 닫힌** 구간 중 표-호스트를 품은 것뿐이다.
                //
                // 닫힌 구간은 저장 사다리가 "여기서 조각이 끝났다"를 스스로 증언한다
                // (다음 줄이 위로 되감겼다). 그 구간의 유닛 합은 한 쪽 조각의 회계
                // 전부이므로 저장 스팬에 맞춰도 조각이 자기 경계를 넘지 않는다.
                //
                // 반면 **마지막 열린 구간**은 셀 안에 끝 증거가 없다. 그 높이는 남은
                // 흐름이 어디서 잘리는지에 달렸고, 저장 스팬은 이 셀이 쪽 하단까지
                // 쓸 수 있었을 때의 값이다. 거기에 맞춰 마지막 유닛을 키우면 조각이
                // 쪽 하단을 넘어 자라, 다음 쪽 소유 줄이 이 쪽 clip 안으로 끌려
                // 들어온다 — issue3637 `regulatory_impact_nested_table_escape.hwpx`
                // 에서 p26 이 p27 첫 줄("사업체노동력조사")을 가시 상태로 물고,
                // 같은 문서에 `LAYOUT_OVERFLOW_CELL` 14줄이 새로 생겼다.
                //
                // 셀 **끝**의 종점 정합은 이 후처리의 몫이 아니다. 리셋이 없는
                // 단조 사다리(단일 구간)에서 마지막 문단이 표 호스트인 경우는 위
                // #5885 후처리가 셀 종점 기준으로 이미 닫는다. 둘은 겹치지 않는다.
                for (sk, ek, fv, ev, host, closed) in &spans {
                    if !*closed {
                        continue; // 열린 마지막 구간 — 쪽 하단을 넘길 위험
                    }
                    if !*host {
                        continue; // 텍스트-전용 구간은 corrected lh 로 이미 정합
                    }
                    let span_px = hwpunit_to_px(ev - fv, self.dpi);
                    let mut unit_sum = 0.0f64;
                    let mut last_unit: Option<usize> = None;
                    for (ui, u) in units.iter().enumerate() {
                        let key: SegKey = (u.para_idx, u.vis_start);
                        if key >= *sk && key < *ek {
                            unit_sum += u.height;
                            last_unit = Some(ui);
                        }
                    }
                    // 구간 **끝**이 호스트일 때만 보정한다. 이 후처리의 근거는
                    // "호스트 문단 뒤 갭을 흡수할 유닛이 없다"인데, 호스트 뒤에 같은
                    // 구간의 텍스트 유닛이 더 있으면 그 갭은 이미 그 유닛의 corrected
                    // line height 가 담는다 — 그때 차액을 또 얹으면 구간이 실제보다
                    // 길어져 조각이 쪽 하단을 넘는다. issue3637
                    // `regulatory_impact_nested_table_escape.hwpx` 의 문단 7~27 구간이
                    // 그 형상이다(span 941.1 · 유닛 합 922.3 · 차액 18.7, 구간 끝은
                    // 호스트가 아니라 문단 27 본문). 그 18.7 을 얹으면 p26 조각이
                    // 8.2px 넘쳐 p27 소유 줄("사업체노동력조사")이 p26 clip 안으로
                    // 끌려 들어오고 `LAYOUT_OVERFLOW_CELL` 14줄이 새로 생겼다.
                    let ends_on_host = last_unit.is_some_and(|ui| {
                        cell.paragraphs.get(units[ui].para_idx).is_some_and(|p| {
                            p.controls.iter().any(|c| matches!(c, Control::Table(_)))
                        })
                    });
                    if !ends_on_host {
                        continue;
                    }
                    let shortfall = span_px - unit_sum;
                    // 한두 문단 간격 규모만 인정 — 그 이상은 다른 축.
                    if shortfall > 0.5 && shortfall <= 32.0 {
                        if let Some(ui) = last_unit {
                            units[ui].height += shortfall;
                        }
                    }
                }
            }
        }

        let _ = (pad_top, pad_bottom); // [Task #1022] cell.height 필러 제거 — row_cut_content_height 가 셀별 max(cell.height, content+pad) 로 행 단계에서 정합.
        if std::env::var("RHWP_DIAG_6923").is_ok() && units.len() > 40 {
            let mut cum = 0.0;
            for (i, u) in units.iter().enumerate() {
                cum += u.height;
                eprintln!(
                    "DIAG_6923 unit={i} para={} h={:.1} cum={:.1} vis={}..{} nested_row={:?} hard={} stored_frame={} mixed={} atom_lines={}",
                    u.para_idx, u.height, cum, u.vis_start, u.vis_end, u.nested_row,
                    u.hard_break_before, u.stored_frame_break_before, u.mixed_nested_fragment,
                    u.vis_end.saturating_sub(u.vis_start)
                );
            }
        }
        if self
            .stored_plain_closed_cell_height(cell, table, styles)
            .is_some()
        {
            if let Some(unit) = units.last_mut() {
                if let Some(line) = cell.paragraphs[unit.para_idx]
                    .line_segs
                    .get(unit.vis_end.saturating_sub(1))
                {
                    let spacing = hwpunit_to_px(line.line_spacing, self.dpi);
                    unit.height -= spacing
                        .min((unit.height - hwpunit_to_px(line.line_height, self.dpi)).max(0.0));
                }
            }
        }
        if let Some(frame) = self.stored_editor_tail_frame(cell, table, styles) {
            let prefix = units
                .iter()
                .filter(|unit| unit.para_idx < frame.empty_from)
                .map(|unit| unit.height)
                .sum::<f64>();
            let content_end = hwpunit_to_px(frame.content_end_hu, self.dpi);
            if prefix <= content_end {
                let mut available = content_end - prefix;
                for unit in units
                    .iter_mut()
                    .filter(|unit| unit.para_idx >= frame.empty_from)
                {
                    // 흐름 전진만 원본 프레임의 남은 몫을 소비한다. 원본 문단 색인과
                    // 가시 줄 범위·LineSeg·글줄 높이는 삭제하거나 변경하지 않는다.
                    let advance = unit.height.min(available).max(0.0);
                    available -= advance;
                    unit.height = advance;
                }
            }
        }
        self.preserve_source_page_frame_extents(cell, table, styles, &mut units);
        self.preserve_stored_blank_opening_frame(cell, table, styles, &mut units);
        self.append_overlay_table_reach_units(cell, styles, &mut units);
        units
    }

    /// [hwpx-cowork] 2026-12-22 ups093b: 저장 줄 없는 문단의 글 앞/글 뒤 중첩 표는 글줄을 밀지 않지만 칸은 그 표 끝까지 자란다
    /// (rhwp 0.9.3 eb1bb288a1 의 규칙). 흐름 유닛 끝에서 표 끝까지를 중첩 행마다 높이만 가진 유닛으로 이어, 나뉜 칸의 남은 행이
    /// 다음 쪽 조각으로 간다. 선언 칸 높이는 최소 높이일 뿐이다 — 한/글 2022 개체 기록 pr9349 grow-declared-{fit,near,short,under}
    /// 는 선언이 달라도 바깥 표 첫 조각 67751·둘째 24213 으로 같다. 나누지 못하는 글 앞/뒤 표는 종전 규칙
    /// (`split_cell_nested_table_is_atomic` — 통째로 다음 조각, 글을 민다) 그대로.
    fn append_overlay_table_reach_units(
        &self,
        cell: &crate::model::table::Cell,
        styles: &ResolvedStyleSet,
        units: &mut Vec<CellUnit>,
    ) {
        let mut origin = 0.0f64;
        let mut seen_para: Option<usize> = None;
        // (표 바깥 상자 끝, 행 끝 자리들, 호스트 문단)
        let mut reach: Option<(f64, Vec<f64>, usize)> = None;
        for unit in units.iter() {
            if seen_para != Some(unit.para_idx) {
                seen_para = Some(unit.para_idx);
                for control in cell
                    .paragraphs
                    .get(unit.para_idx)
                    .map_or(&[][..], |para| para.controls.as_slice())
                {
                    let Control::Table(child) = control else {
                        continue;
                    };
                    if !crate::renderer::float_placement::overlay_table_grows_cell(
                        &cell.paragraphs[unit.para_idx],
                        child,
                    ) {
                        continue;
                    }
                    let Some(frame) = crate::renderer::float_placement::nested_overlay_outer_frame(
                        child,
                        origin,
                        self.calc_nested_table_height(child, styles),
                        self.dpi,
                    ) else {
                        continue;
                    };
                    if reach.as_ref().is_some_and(|(end, ..)| *end >= frame.end) {
                        continue;
                    }
                    let mut edge =
                        frame.start + hwpunit_to_px(i32::from(child.outer_margin_top), self.dpi);
                    let ncol = child.col_count as usize;
                    let nrow = child.row_count as usize;
                    let gap = hwpunit_to_px(i32::from(child.cell_spacing), self.dpi);
                    let edges = self
                        .resolve_row_heights(child, ncol, nrow, None, styles, true)
                        .into_iter()
                        .enumerate()
                        .map(|(row, height)| {
                            edge += height + if row + 1 < nrow { gap } else { 0.0 };
                            edge
                        })
                        .collect();
                    reach = Some((frame.end, edges, unit.para_idx));
                }
            }
            origin += unit.height;
        }
        let Some((end, edges, host_para)) = reach else {
            return;
        };
        if end <= origin + 0.5 {
            return;
        }
        // 높이 유닛은 표의 호스트 문단에 속하되 글줄은 갖지 않는다(호스트 글줄 끝 위치).
        let host_vis_end = units
            .iter()
            .filter(|unit| unit.para_idx == host_para)
            .map(|unit| unit.vis_end)
            .max()
            .unwrap_or(0);
        let count = edges.len();
        let mut cursor = origin;
        for (row, edge) in edges.into_iter().enumerate() {
            let stop = if row + 1 == count {
                end
            } else {
                edge.clamp(cursor, end)
            };
            units.push(CellUnit {
                height: (stop - cursor).max(0.0),
                following_line_advance: 0.0,
                reflowed_line_slot: false,
                hard_break_before: false,
                stored_frame_break_before: false,
                page_frame_reset_before: false,
                vpos_gap_before: false,
                para_idx: host_para,
                vis_start: host_vis_end,
                vis_end: host_vis_end,
                nested_row: Some(row),
                nested_row_flow_edges: None,
                nested_table_fragment: None,
                mixed_nested_fragment: false,
                mixed_nested_trailing: false,
                mixed_nested_content_height: 0.0,
                mixed_nested_recursive: false,
                mixed_nested_starts_after_table: false,
                mixed_nested_source_para_idx: None,
                recursive_block_prelude_role: RecursiveBlockPreludeRole::None,
                top_and_bottom_flow: false,
                empty_spacer: false,
                owns_stored_closing_line: false,
                nested_host_closing_line_height: 0.0,
                non_inline_control_range: None,
                host_trailing_spacing_charged: false,
                carried_float_lead: 0.0,
            });
            cursor = cursor.max(stop);
        }
    }

    /// 이어받는 조각 첫머리에서 컷 선택기가 높이 없이 소비하는 빈 spacer 인가.
    /// `advance_row_cut_inner`·`advance_row_block_cut` 과
    /// [`Self::skip_leading_free_spacers_in_row_cut`] 가 같은 술어를 쓴다.
    pub(super) fn is_free_leading_spacer(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        unit: &CellUnit,
        styles: &ResolvedStyleSet,
    ) -> bool {
        unit.empty_spacer
            && !unit.hard_break_before
            // 앞 조각에 못 들어가 이월된 실제 빈 줄은 다음 조각에서 점유한다.
            // 원본 프레임의 종료 줄이라는 이유만으로 소비를 건너뛰지 않는다.
            && !self.empty_unit_owns_flow_line_box(cell, table, unit, styles)
    }

    /// 연속 소스 컷으로부터, 칸마다 **앞 쪽 프레임의 꼬리**인 빈 spacer를 제외한 물리 시작점.
    ///
    /// 컷 선택기는 이어받는 조각이 무높이 spacer 로 시작하면 높이 없이 소비한다. 그런데 조각
    /// 상자를 재는 `row_cut_content_height` 와 그리기는 시작 컷부터 유닛 높이를 싣는다.
    /// 두 쪽이 다른 높이를 쓰면 컷은 예산 안인데 조각은 본문을 넘는다
    /// (1382000_domestic_violence_survey.hwp 24쪽: 빈 문단 p77 29.3px — 컷 885.3 /
    /// 상자 918.4 / 본문 890.7).
    ///
    /// 건너뛰는 것은 그 spacer 들 **바로 뒤에 저장 프레임 재시작**이 오는 경우뿐이다. 저장
    /// 사다리에서 그 빈 줄은 앞 쪽 프레임에 있고(p77 vpos 64462), 다음 쪽은 재시작 줄에서
    /// 시작한다(p78 vpos 0). 빈 줄 자체가 새 프레임의 첫 줄이면(같은 표 p30 vpos 0 → p31
    /// 1980) 한/글은 그 빈 줄을 쪽 위에 두므로 건너뛰지 않는다. 소스의 시작/끝 컷은
    /// 연속으로 보존하고, 다음 조각의 선택·예약·그리기가 이 같은 물리 시작점을 소비한다.
    pub(crate) fn skip_leading_free_spacers_in_row_cut(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> Vec<usize> {
        match self.skip_leading_free_spacers_in_row_cut_with_storage(
            table,
            row,
            cut,
            styles,
            &crate::storage::Unbounded,
        ) {
            Ok(v) => v,
            Err(never) => match never {},
        }
    }

    pub(crate) fn skip_leading_free_spacers_in_row_cut_with_storage<S: crate::storage::Storage>(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        cut: &[usize],
        styles: &ResolvedStyleSet,
        storage: &S,
    ) -> Result<Vec<usize>, S::Error> {
        Ok({
            let order = self.indexed_row_cut_cell_order(table, row);
            storage.collect(cut.iter().enumerate().map(|(index, &start)| {
                let Some(cell) = order.get(index).and_then(|&ci| table.cells.get(ci)) else {
                    return start;
                };
                if start == 0 {
                    return start;
                }
                let units = self.cell_units(cell, table, styles);
                self.physical_start_after_leading_spacers(cell, table, &units, start, styles)
            }))?
        })
    }

    /// `RowCut`(`start_cut`/`end_cut`) 의 슬롯 순서 — `row` 의 `row_span == 1` 칸을 col
    /// 오름차순으로 센 셀 인덱스다.
    ///
    /// 종전에는 같은 정의가 컷 walk 마다 인라인으로 다섯 벌 있었다. 컷을 **읽는** 저장
    /// 경로(`DocumentCore::writeback_reflowed_table_frames`, #7114)가 생기면서 정의가
    /// 갈리면 저장본이 엉뚱한 칸의 사다리를 고쳐 쓰게 되므로 한 곳으로 모았다.
    pub(crate) fn row_cut_cell_order(table: &crate::model::table::Table, row: usize) -> Vec<usize> {
        match Self::row_cut_cell_order_with_storage(table, row, &crate::storage::Unbounded) {
            Ok(v) => v,
            Err(never) => match never {},
        }
    }

    pub(crate) fn row_cut_cell_order_with_storage<S: crate::storage::Storage>(
        table: &crate::model::table::Table,
        row: usize,
        storage: &S,
    ) -> Result<Vec<usize>, S::Error> {
        Ok({
            let mut cells: Vec<(u16, usize)> = storage.collect(
                table
                    .cells
                    .iter()
                    .enumerate()
                    .filter(|(_, cell)| cell.row as usize == row && cell.row_span == 1)
                    .map(|(idx, cell)| (cell.col, idx)),
            )?;
            storage.stable_sort_by(&mut cells, |a, b| a.0.cmp(&b.0))?;
            storage.collect(cells.into_iter().map(|(_, idx)| idx))?
        })
    }

    /// [#7114] 셀 유닛 서수 → 저장 사다리에서 그 유닛이 여는 줄([`CellUnitLineAnchor`]).
    ///
    /// 컷 판정이 쓰는 `cell_units` 를 그대로 소비하므로 조판과 저장이 같은 유닛 정의를 본다.
    pub(crate) fn cell_unit_line_anchors(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> Vec<CellUnitLineAnchor> {
        match self.cell_unit_line_anchors_with_storage(
            cell,
            table,
            styles,
            &crate::storage::Unbounded,
        ) {
            Ok(v) => v,
            Err(never) => match never {},
        }
    }

    pub(crate) fn cell_unit_line_anchors_with_storage<S: crate::storage::Storage>(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        storage: &S,
    ) -> Result<Vec<CellUnitLineAnchor>, S::Error> {
        Ok({
            let mut opened: Option<(usize, usize)> = None;
            storage.collect(self.cell_units(cell, table, styles).iter().map(|unit| {
                if unit.vis_start >= unit.vis_end {
                    return CellUnitLineAnchor::NoLineOfItsOwn;
                }
                let line = (unit.para_idx, unit.vis_start);
                if opened == Some(line) {
                    return CellUnitLineAnchor::InsideAnOpenLine;
                }
                opened = Some(line);
                CellUnitLineAnchor::Opens(line.0, line.1)
            }))?
        })
    }

    /// Source rewinds that also order a deferred floating band cannot be
    /// moved to an earlier text-capacity cut. That would move the picture
    /// before text which the shared unit stream places ahead of it.
    pub(crate) fn cell_deferred_picture_source_frames(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> Vec<(usize, usize)> {
        match self.cell_deferred_picture_source_frames_with_storage(
            cell,
            table,
            styles,
            &crate::storage::Unbounded,
        ) {
            Ok(v) => v,
            Err(never) => match never {},
        }
    }

    pub(crate) fn cell_deferred_picture_source_frames_with_storage<S: crate::storage::Storage>(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        storage: &S,
    ) -> Result<Vec<(usize, usize)>, S::Error> {
        Ok({
            let units = self.cell_units(cell, table, styles);
            storage.collect(units.windows(2).filter_map(|pair| {
                let owner = &pair[0];
                let next = &pair[1];
                let para = cell.paragraphs.get(owner.para_idx)?;
                (owner.vis_start == owner.vis_end
                    && owner.non_inline_control_range
                        == Some((0, para.controls.len().checked_sub(1)?))
                    && crate::renderer::float_placement::deferred_picture_band_height(
                        para, self.dpi,
                    )
                    .is_some()
                    && next.stored_frame_break_before
                    && owner.para_idx < next.para_idx)
                    .then_some((owner.para_idx, next.para_idx))
            }))?
        })
    }

    /// [#7114] 행 유닛이 host 줄의 줄간격을 계상하지 않은 중첩 표 host 문단들.
    ///
    /// 저장 되쓰기가 이 문단 뒤의 되감김을 없앨 때, 재열기 판정이 같은 결과를 내도록
    /// 채울 간격을 정하는 데 쓴다. 컷 판정과 같은 `cell_units` 를 소비한다.
    pub(crate) fn cell_uncharged_nested_hosts(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> std::collections::BTreeSet<usize> {
        match self.cell_uncharged_nested_hosts_with_storage(
            cell,
            table,
            styles,
            &crate::storage::Unbounded,
        ) {
            Ok(v) => v,
            Err(never) => match never {},
        }
    }

    pub(crate) fn cell_uncharged_nested_hosts_with_storage<S: crate::storage::Storage>(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        storage: &S,
    ) -> Result<std::collections::BTreeSet<usize>, S::Error> {
        Ok({
            let units = self.cell_units(cell, table, styles);
            let host_rows = || units.iter().filter(|unit| unit.nested_row.is_some());
            let charged: std::collections::BTreeSet<usize> = storage.set_from(
                host_rows()
                    .filter(|unit| unit.host_trailing_spacing_charged)
                    .map(|unit| unit.para_idx),
            )?;
            storage.set_from(
                host_rows()
                    .map(|unit| unit.para_idx)
                    .filter(|para_idx| !charged.contains(para_idx)),
            )?
        })
    }

    /// [#2097] 셀 문단 cp_idx 의 첫 유닛 앞까지의 누적 콘텐츠 높이(셀-로컬).
    /// 각주 앵커 문단이 컷 조각에 포함되는 경계(인서트-인지 컷 예산 상한) 산정용.
    /// 해당 문단 유닛이 없으면 None.
    pub(crate) fn cell_para_unit_offset(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        cp_idx: usize,
    ) -> Option<f64> {
        let units = self.cell_units(cell, table, styles);
        let mut h = 0.0f64;
        for u in units.iter() {
            if u.para_idx >= cp_idx {
                return Some(h);
            }
            h += u.height;
        }
        None
    }

    pub(crate) fn cell_units_content_height(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> f64 {
        let units = self.cell_units(cell, table, styles);
        units.iter().map(|unit| unit.height).sum::<f64>()
            + self.mixed_nested_flow_extra_from_cut(cell, table, styles, 0, units.len())
    }

    /// [#1921] 예산 정지 유닛 `j` 부터 다음 저장 hard-break 유닛까지의 잔여 높이가
    /// 소량(오버플로 한도 48px)이면 `(흡수 후 높이, hard-break 유닛 인덱스)` 를 반환한다.
    ///
    /// 저장 hard-break 는 한글이 실제로 페이지를 넘긴 지점이므로, 그 직전의 극소 잔여
    /// 유닛은 한글 기준으로 현재 페이지에 담겨 있었다. 흡수하지 않으면 다음 fragment 가
    /// 그 잔여만 담은 sliver 페이지(59043 pi=160: 22px/쪽)가 되어 과분할된다.
    pub(super) fn absorb_tail_before_stored_hard_break(
        units: &[CellUnit],
        j: usize,
        h: f64,
        avail_height: f64,
    ) -> Option<(f64, usize)> {
        const SLIVER_ABSORB_OVERFLOW_TOLERANCE_PX: f64 = 48.0;
        let mut extra = 0.0f64;
        for (k, u) in units.iter().enumerate().skip(j) {
            if k > j && u.hard_break_before {
                return Some((h + extra, k));
            }
            extra += u.height;
            if h + extra > avail_height + SLIVER_ABSORB_OVERFLOW_TOLERANCE_PX {
                return None;
            }
        }
        None
    }

    /// `absorb_tail_before_stored_hard_break`의 더 좁은 변형이다. 일반
    /// hard-break가 아니라 원본 LINE_SEG가 기록한 frame 경계에만 도달한다.
    /// RowBreak의 일반 capacity cut에서 이 tail을 남기면 그 tail만 든 물리
    /// 페이지가 생기므로, 동일한 sliver 정책을 direct row-cut에도 쓴다.
    pub(super) fn absorb_tail_before_stored_frame_break(
        units: &[CellUnit],
        j: usize,
        h: f64,
        avail_height: f64,
    ) -> Option<(f64, usize)> {
        const SLIVER_ABSORB_OVERFLOW_TOLERANCE_PX: f64 = 48.0;
        let mut extra = 0.0f64;
        for (k, unit) in units.iter().enumerate().skip(j) {
            if k > j && unit.stored_frame_break_before {
                return Some((h + extra, k));
            }
            extra += unit.height;
            if h + extra > avail_height + SLIVER_ABSORB_OVERFLOW_TOLERANCE_PX {
                return None;
            }
        }
        None
    }

    /// A source boundary shared by row siblings closes the preceding ink
    /// before its trailing paragraph/line gap. The next frame may start with
    /// a blank line, which deliberately lacks a visible-text hard-break flag.
    pub(super) fn shared_saved_reset_trailing_trim(
        &self,
        table: &crate::model::table::Table,
        cell: &crate::model::table::Cell,
        units: &[CellUnit],
        end: usize,
        styles: &ResolvedStyleSet,
    ) -> Option<f64> {
        let profile = self.profile.get();
        if !(profile.hwpx_stored_layout() || profile.hwp5_stored_pagination_layout())
            || profile.session_edited()
            || table.common.treat_as_char
            || !matches!(table.page_break, crate::model::table::TablePageBreak::RowBreak)
            || cell.row_span != 1
            || self.render_normalization.borrow().table_text_reflowed(table)
        {
            return None;
        }
        let closing = units.get(end.checked_sub(1)?)?;
        let next = units.get(end)?;
        if closing.empty_spacer
            || closing.vis_start >= closing.vis_end
            || !next.page_frame_reset_before
            || next.para_idx != closing.para_idx + 1
        {
            return None;
        }
        let before_para = cell.paragraphs.get(closing.para_idx)?;
        let after_para = cell.paragraphs.get(next.para_idx)?;
        if !before_para.controls.is_empty()
            || !after_para.controls.is_empty()
            || before_para.stored_text_partition_is_dirty()
            || after_para.stored_text_partition_is_dirty()
            || closing.vis_end != before_para.line_segs.len()
        {
            return None;
        }
        let before = before_para.line_segs.last()?;
        let after = after_para.line_segs.first()?;
        let origin = cell.paragraphs.first()?.line_segs.first()?.vertical_pos;
        if before.vertical_pos <= after.vertical_pos
            || after.vertical_pos != origin
            || [before, after].iter().any(|line| {
                line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
            })
        {
            return None;
        }
        let shared = table.cells.iter().filter(|other| {
            other.row == cell.row && other.col != cell.col && other.row_span == 1
        }).any(|other| {
            if other.paragraphs.iter().any(|para| {
                !para.controls.is_empty() || para.stored_text_partition_is_dirty()
            }) {
                return false;
            }
            let lines: Vec<_> = other.paragraphs.iter().flat_map(|para| &para.line_segs).collect();
            lines.windows(2).any(|pair| {
                pair[0].vertical_pos == before.vertical_pos
                    && pair[0].line_height == before.line_height
                    && pair[1].vertical_pos == after.vertical_pos
                    && pair.iter().all(|line| {
                        line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
                    })
            })
        });
        // A negative line spacing is part of the advance, not the ink box.
        // Adding it back when closing the frame preserves the full last line.
        let trailing = hwpunit_to_px(before.line_spacing, self.dpi)
            + styles.para_styles.get(before_para.para_shape_id as usize)
                .map_or(0.0, |style| style.spacing_after.max(0.0));
        (shared && trailing > 0.0).then_some(trailing.min(closing.height))
    }

    /// A closed continuation frame aligns the remaining source slice. Its
    /// opening reset must be shared by a row sibling, and no later reset may
    /// leave content for another physical frame.
    pub(in crate::renderer::layout) fn cell_resumes_shared_saved_frame(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        start: usize,
    ) -> bool {
        let units = self.cell_units(cell, table, styles);
        start > 0
            && start < units.len()
            && self.shared_saved_reset_trailing_trim(table, cell, &units, start, styles).is_some()
            && units.iter().skip(start + 1).all(|unit| {
                !unit.page_frame_reset_before && !unit.stored_frame_break_before && !unit.hard_break_before
            })
    }

    /// [#3931] 저장 다행 RowBreak 셀의 물리 쪽 재시작 직전에서
    /// 그려지지 않는 마지막 줄간격과 문단 뒤 간격.
    ///
    /// `CellUnit` 전체 높이는 표를 통째로 측정할 때 필요하므로 변경하지 않는다.
    /// 실제 컷이 control-free 종료 문단의 `양수 vpos -> 0 이하`에서 끝날 때만
    /// 이 값을 빼서, 마지막 가시 줄은 현 쪽에 남기고 그 뒤의 공백은 물리 쪽
    /// 경계에서 버린다. 다음 문단의 control 유무 대신 저장 경계의 소유를 확인한다.
    /// 표의 감싸기 방식은 저장 문단의 쪽 경계 소유를 바꾸지 않는다.
    pub(super) fn native_multirow_saved_reset_trailing_trim(
        &self,
        table: &crate::model::table::Table,
        cell: &crate::model::table::Cell,
        units: &[CellUnit],
        end_cut: usize,
        styles: &ResolvedStyleSet,
    ) -> f64 {
        self.native_multirow_saved_reset_frame_cut(table, cell, units, end_cut, styles)
            .unwrap_or(0.0)
    }

    /// 저장 경계와 종료 간격의 공통 판정. Some(0)은 유효한 프레임이지만
    /// 버릴 간격이 없는 경우이며, None인 로컬 reset과 구분한다.
    pub(super) fn native_multirow_saved_reset_frame_cut(
        &self,
        table: &crate::model::table::Table,
        cell: &crate::model::table::Cell,
        units: &[CellUnit],
        end_cut: usize,
        styles: &ResolvedStyleSet,
    ) -> Option<f64> {
        let profile = self.profile.get();
        let direct_hwpx_frame = profile.hwpx_stored_layout()
            && !profile.hwp5_origin_hwpx()
            && !profile.session_edited()
            && !self
                .render_normalization
                .borrow()
                .cell_frame_reflowed(table, cell);
        if !(profile.hwp5_stored_pagination_layout() || direct_hwpx_frame)
            || table.row_count <= 1
            || table.common.treat_as_char
            || !matches!(
                table.layout_page_break(),
                crate::model::table::TablePageBreak::RowBreak
            )
            || end_cut == 0
            || end_cut >= units.len()
        {
            return None;
        }

        let previous_unit = &units[end_cut - 1];
        let next_unit = &units[end_cut];
        if next_unit.para_idx < previous_unit.para_idx
            || (previous_unit.vis_start >= previous_unit.vis_end && !previous_unit.empty_spacer)
        {
            return None;
        }
        let previous_para = cell.paragraphs.get(previous_unit.para_idx)?;
        let next_para = cell.paragraphs.get(next_unit.para_idx)?;
        let same_paragraph = next_unit.para_idx == previous_unit.para_idx;
        if (same_paragraph || previous_unit.empty_spacer) && !Self::cell_has_stored_line_segs(cell)
        {
            return None;
        }
        // 개체 문단의 로컬 좌표 reset은 물리 쪽 경계가 아니다. 실제 저장
        // 쪽 프레임을 여는 그림·표는 앞 문단의 종료 줄간격을 소유하지 않는다.
        if !previous_para.controls.is_empty()
            || (!next_para.controls.is_empty() && !next_unit.page_frame_reset_before)
            || (same_paragraph
                && (!next_unit.stored_frame_break_before
                    || !Self::cut_has_shared_stored_frame(cell, table, units, end_cut)))
            || (!same_paragraph
                && !previous_unit.empty_spacer
                && previous_unit.vis_end != previous_para.line_segs.len())
            // CellUnit already merges stored left/right fragments into one
            // physical row. An empty spacer may own that same paired row;
            // requiring one raw LineSeg rejects its actual page boundary.
            || (previous_unit.empty_spacer
                && (previous_para.line_segs.is_empty()
                    || (1..previous_para.line_segs.len()).any(|index| {
                        !crate::renderer::height_measurer::stored_seg_is_row_fragment(
                            previous_para,
                            index,
                        )
                    })))
        {
            return None;
        }
        let previous_seg = previous_para
            .line_segs
            .get(previous_unit.vis_end.saturating_sub(1))?;
        let next_seg = next_para.line_segs.get(next_unit.vis_start)?;
        // 셀의 저장 프레임은 문단 앞 간격을 포함한 양수 원점에서도 시작한다.
        // 0으로의 되감김과 같은 원점으로의 되감김을 같은 물리 경계로 처리한다.
        // 중간 양수 좌표의 로컬 재시작에는 마지막 줄 간격을 버리지 않는다.
        let source_origin = cell
            .paragraphs
            .first()
            .and_then(|paragraph| paragraph.line_segs.first())
            .filter(|seg| {
                seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
            })
            .map(|seg| seg.vertical_pos);
        let returns_to_positive_origin = next_seg.vertical_pos > 0
            && source_origin == Some(next_seg.vertical_pos)
            && next_seg.vertical_pos < previous_seg.vertical_pos;
        if previous_seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
            || next_seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
            || previous_seg.vertical_pos <= 0
            || (next_seg.vertical_pos > 0 && !returns_to_positive_origin)
        {
            return None;
        }

        if !next_unit.hard_break_before
            && !Self::cut_has_shared_stored_frame(cell, table, units, end_cut)
        {
            // 빈 문단의 unit에는 hard-break 표지가 없을 수 있다. 원시 저장 줄과
            // 앞 행들의 선언 높이가 첫 object frame을 정확히 닫을 때만 인정한다.
            let preceding_rows: i64 = self
                .indexed_raw_row_heights(table)
                .iter()
                .take(cell.row as usize)
                .map(|&height| i64::from(height))
                .sum();
            let frame_end = preceding_rows
                + i64::from(table.cell_spacing) * i64::from(cell.row)
                + i64::from(previous_seg.vertical_pos)
                + i64::from(previous_seg.line_height)
                + i64::from(cell.padding.top)
                + i64::from(cell.padding.bottom);
            if !previous_unit.empty_spacer
                || !next_unit.empty_spacer
                || table.common.height == 0
                || (i64::from(table.common.height) - frame_end).abs() > 2
            {
                return None;
            }
        }

        let line_spacing = hwpunit_to_px(previous_seg.line_spacing.max(0), self.dpi);
        // 문단 내부의 물리 frame 경계도 줄 뒤 간격을 칠하지 않는다.
        // 문단 자체는 이어지므로 spacing_after는 문단 경계에서만 뺀다.
        let paragraph_spacing = styles
            .para_styles
            .get(previous_para.para_shape_id as usize)
            .map(|style| style.spacing_after)
            .unwrap_or(0.0)
            .max(0.0);
        let trim = (line_spacing
            + if same_paragraph {
                0.0
            } else {
                paragraph_spacing
            })
        .min(previous_unit.height.max(0.0));
        if direct_hwpx_frame {
            // 셀 최소 높이나 로컬 재시작만으로 물리 쪽을 추정하지 않는다.
            // 선언 첫 표 프레임이 이 가시 prefix와 형제 셀 전체를 정확히 담아야 한다.
            if table.common.height == 0
                || cell.row == 0
                || same_paragraph
                || table.cells.iter().any(|cell| {
                    cell.row_span != 1
                        || cell.paragraphs.iter().any(|para| {
                            !para.controls.is_empty()
                                || para.stored_text_partition_is_dirty()
                                || para.line_segs.iter().any(|line| {
                                    line.tag
                            & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
                                })
                        })
                })
            {
                return None;
            }
            let (_, _, top, bottom) = self.resolve_cell_padding(cell, table);
            let prefix =
                units[..end_cut].iter().map(|unit| unit.height).sum::<f64>() - trim + top + bottom;
            let before = (0..cell.row as usize)
                .map(|row| self.row_cut_content_height(table, row, &[], &[], styles))
                .sum::<f64>()
                + hwpunit_to_px(table.cell_spacing as i32, self.dpi) * f64::from(cell.row);
            if (before + prefix - hwpunit_to_px(table.common.height as i32, self.dpi)).abs() > 0.5
                || table
                    .cells
                    .iter()
                    .filter(|other| other.row == cell.row && other.col != cell.col)
                    .any(|other| {
                        let (_, _, top, bottom) = self.resolve_cell_padding(other, table);
                        self.cell_units(other, table, styles)
                            .iter()
                            .map(|unit| unit.height)
                            .sum::<f64>()
                            + top
                            + bottom
                            > prefix + 0.5
                    })
            {
                return None;
            }
        }
        Some(trim)
    }

    /// [hwpx-cowork] Shared source-frame closure query, retaining the zero-origin first frame.
    pub(crate) fn row_block_cut_ends_at_saved_first_line_restart(
        &self,
        table: &crate::model::table::Table,
        block: (usize, usize),
        start_cut: &[usize],
        end_cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> bool {
        if self.row_block_cut_ends_at_shared_zero_origin_frame(
            table, block, start_cut, end_cut, styles,
        ) {
            return true;
        }
        let mut cells = Self::row_block_cells(table, block.0, block.1);
        cells.sort_by_key(|cell| (cell.row, cell.col));
        let mut consumed = false;
        for (i, cell) in cells.iter().enumerate() {
            let units = self.cell_units(cell, table, styles);
            let start = start_cut.get(i).copied().unwrap_or(0).min(units.len());
            let end = end_cut
                .get(i)
                .copied()
                .unwrap_or(start)
                .clamp(start, units.len());
            if end == start {
                continue;
            }
            if self.native_first_line_restart_cut_trailing_trim(
                table, cell, &units, start, end, styles,
            ) <= 0.0
            {
                return false;
            }
            consumed = true;
        }
        consumed
    }

    /// A one-line opening frame may have identical zero origins on both
    /// sides of its page boundary. Two independent columns must confirm the
    /// restart and then resume a positive source ladder. Completed short
    /// labels share that frame without needing a fictitious following line.
    pub(super) fn row_block_cut_ends_at_shared_zero_origin_frame(
        &self,
        table: &crate::model::table::Table,
        block: (usize, usize),
        start_cut: &[usize],
        end_cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> bool {
        if !start_cut.is_empty() || !self.row_has_shared_zero_origin_frame(table, block.0) {
            return false;
        }
        let mut cells = Self::row_block_cells(table, block.0, block.1);
        cells.sort_by_key(|cell| (cell.row, cell.col));
        let mut consumed = false;
        for (index, cell) in cells.iter().enumerate() {
            let units = self.cell_units(cell, table, styles);
            let end = end_cut.get(index).copied().unwrap_or(0).min(units.len());
            if end == 0 {
                continue;
            }
            if usize::from(cell.row) != block.0
                || end != 1
                || !units.first().is_some_and(|u| u.para_idx == 0 && u.vis_start == 0 && u.vis_end == 1)
            {
                return false;
            }
            consumed = true;
        }
        consumed
    }

    pub(super) fn row_has_shared_zero_origin_frame(
        &self,
        table: &crate::model::table::Table,
        row: usize,
    ) -> bool {
        let profile = self.profile.get();
        if !(profile.hwpx_stored_layout() || profile.hwp5_stored_pagination_layout())
            || profile.session_edited()
            || table.common.treat_as_char
            || table.page_break != TablePageBreak::RowBreak
            || self.render_normalization.borrow().table_text_reflowed(table)
        {
            return false;
        }
        // [hwpx-cowork] 2026-11-27 행마다 불린다 — 행 높이·행의 칸은 표를 빌린 범위의 행 색인에서 읽는다
        // (같은 값·같은 칸 집합, 판정은 칸 순서와 무관). 1,000쪽 단일 표 열기에서 행×칸 훑기였다.
        let raw_rows = self.indexed_raw_row_heights(table);
        let before = self.indexed_raw_height_before(table, row, &raw_rows); // [hwpx-cowork] 같은 정수 높이 합
        let frame = i64::from(table.common.height);
        if !raw_rows.get(row).is_some_and(|&height| {
            before < frame && frame < before + i64::from(height)
        }) {
            return false;
        }
        let mut witnesses = 0;
        for cell in self.cells_starting_on_row(table, row) {
            if cell.paragraphs.iter().any(|p| {
                !p.controls.is_empty() || p.stored_text_partition_is_dirty() || p.cell_format_vpos_dirty
            }) {
                return false;
            }
            let lines: Vec<_> = cell.paragraphs.iter().flat_map(|p| &p.line_segs).collect();
            if lines.iter().any(|line| {
                line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
            }) || !lines.first().is_some_and(|line| line.vertical_pos == 0 && line.line_height > 0)
            {
                return false;
            }
            if lines.len() > 1 {
                if !lines.get(1).is_some_and(|line| line.vertical_pos == 0) {
                    return false;
                }
                if lines.get(2).is_some_and(|line| line.vertical_pos > 0) {
                    witnesses += 1;
                }
            }
        }
        witnesses >= 2
    }

    pub(super) fn shared_zero_origin_frame_trailing_trim(
        &self,
        table: &crate::model::table::Table,
        cell: &crate::model::table::Cell,
        units: &[CellUnit],
        start: usize,
        end: usize,
    ) -> Option<f64> {
        if start != 0 || end != 1 || !self.row_has_shared_zero_origin_frame(table, usize::from(cell.row)) {
            return None;
        }
        let unit = units.first()?;
        if unit.para_idx != 0 || unit.vis_start != 0 || unit.vis_end != 1 {
            return None;
        }
        let line = cell.paragraphs.first()?.line_segs.first()?;
        Some((unit.height - hwpunit_to_px(line.line_height, self.dpi)).max(0.0))
    }

    /// [#7203] 저장 사다리가 **같은 문단 안에서** 되감기는 조각 경계의 트림.
    ///
    /// 위 `native_multirow_saved_reset_trailing_trim` 은 **문단 경계** reset 만 본다.
    /// 한/글은 문단 중간에서도 쪽을 넘기며(`ls[i].vpos > 0` → `ls[i+1].vpos = 0`),
    /// 그 경계의 마지막 줄도 같은 계약을 받는다 — 조각 상자는 그 줄의 **줄 높이**에서
    /// 끝나고 뒤따르는 줄간격은 다음 쪽의 것이다.
    ///
    /// 문서 자신이 그렇게 말한다. `hwpctl_API_v2.4` pi=1274 의 1×1 RowBreak 칸은
    /// 셀 줄이 `0 · 1600 · 3200` 뒤 `0` 으로 되감기고, 표의 선언 높이는 4482HU 다.
    ///
    /// ```text
    ///   pad 141 + 1600 + 1600 + lh 1000 + pad 141 = 4482 HU   (= 선언 높이)
    ///   pad 141 + 1600 + 1600 + 1600    + pad 141 = 5082 HU   (트림 없이 요구한 값)
    /// ```
    ///
    /// 정본도 같다(`pdf/hwpctl_API_v2.4-hwp-2020.pdf` 52쪽): 조각 상자
    /// `940.73~1000.51` = 59.78px = 4482HU, 안에 세 줄(빈 줄 + 코드 2줄)이 들어간다.
    /// 트림이 없으면 세 줄이 예산을 0.32px 넘겨 마지막 줄을 잃고, 그 줄이 뒤로 밀려
    /// 두 줄짜리 고아 쪽을 만든다.
    ///
    /// 문단이 끝나지 않으므로 `spacing_after` 는 더하지 않는다 — 줄간격만 트림한다.
    /// 컷 선택과 예약/paint가 동일한 유닛 범위의 끝 간격을 소비한다.
    /// 행 컷이 어느 칸에서든 셀 저장 사다리의 쪽 되감김(다음 줄이 vpos 0 에서 다시 시작)과
    /// 정확히 맞물리는가. 한/글이 그 자리에서 쪽을 갈랐다는 저장 증거라, 쪽 끝에 남는 조각이
    /// 짧아도(첫 줄 하나) 그 조각을 지운다 — 21298295 별표5 행 13: 칸 첫 줄만 1쪽 끝에
    /// 남는다(정본 2020·2022 PDF 1쪽 989px).
    /// 행 컷이 저장 쪽 되감김에서 끝날 때 앞 조각에서 뺀 되감김 앞 줄간격(칸별 최댓값).
    pub(crate) fn row_cut_stored_reset_trim(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        start_cut: &[usize],
        end_cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> f64 {
        let order = self.indexed_row_cut_cell_order(table, row);
        order
            .iter()
            .enumerate()
            .filter_map(|(index, &cell_index)| {
                let cell = table.cells.get(cell_index)?;
                if cell.row as usize != row {
                    return None;
                }
                let units = self.cell_units(cell, table, styles);
                let start = start_cut.get(index).copied().unwrap_or(0);
                let end = *end_cut.get(index)?;
                Some(
                    self.stored_page_reset_cut_trailing_trim(
                        table, cell, &units, start, end, styles,
                    ),
                )
            })
            .fold(0.0, f64::max)
    }

    pub(crate) fn row_cut_ends_at_stored_page_reset(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        start_cut: &[usize],
        end_cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> bool {
        if !(self.profile.get().hwp5_stored_pagination_layout()
            || self.profile.get().hwpx_stored_layout())
            || self.profile.get().session_edited()
            || self
                .render_normalization
                .borrow()
                .table_text_reflowed(table)
        {
            return false;
        }
        let order = self.indexed_row_cut_cell_order(table, row);
        order.iter().enumerate().any(|(index, &cell_index)| {
            let Some(cell) = table.cells.get(cell_index) else {
                return false;
            };
            if cell.row as usize != row {
                return false;
            }
            let units = self.cell_units(cell, table, styles);
            let start = start_cut.get(index).copied().unwrap_or(0);
            let Some(&end) = end_cut.get(index) else {
                return false;
            };
            if end <= start || end >= units.len() {
                return false;
            }
            let closing = &units[end - 1];
            let next = &units[end];
            // 재귀 자식의 줄은 부모 host 글줄 범위를 소유하지 않는다. 자식 컷이
            // 인증된 물리 프레임을 정확히 닫으면 그 경계를 부모의 이월 판정에도
            // 전달한다. 임의 mixed/reset 유닛만으로 쪽 경계를 승격하지 않는다.
            if closing.mixed_nested_recursive
                && next.mixed_nested_recursive
                && next.stored_frame_break_before
                && closing.para_idx == next.para_idx
                && self
                    .mixed_nested_split_from_cut(cell, table, styles, start, end, closing.para_idx)
                    .and_then(|split| split.recursive_cut)
                    .zip(cell.paragraphs[closing.para_idx].controls.iter().find_map(
                        |control| match control {
                            Control::Table(child) => Some(child.as_ref()),
                            _ => None,
                        },
                    ))
                    .is_some_and(|(cut, child)| {
                        self.stored_nested_text_frame_for_cut(
                            child,
                            &cut.start_cut,
                            &cut.end_cut,
                            cut.start_cut_is_block,
                            cut.is_block_split,
                        )
                        .is_some()
                    })
            {
                return true;
            }
            if !(next.hard_break_before || next.stored_frame_break_before) {
                return false;
            }
            let (Some(closing_para), Some(next_para)) = (
                cell.paragraphs.get(closing.para_idx),
                cell.paragraphs.get(next.para_idx),
            ) else {
                return false;
            };
            let stored = |seg: &crate::model::paragraph::LineSeg| {
                seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
            };
            matches!(
                (stored_frame_picture_lines::source_physical_lines(closing_para, closing)
                    .and_then(|lines| lines.last()), next_para.line_segs.get(next.vis_start)),
                (Some(last), Some(first))
                    if stored(last) && stored(first) && last.vertical_pos >= 0 && first.vertical_pos == 0
                        && last.line_height > 0
                        && stored_zero_restart_is_confirmed(
                            cell, closing.para_idx, last, next.para_idx, next.vis_start,
                            self.profile.get().hwp5_stored_pagination_layout(),
                        )
            )
        })
    }

    /// The first object frame can close inside the first source row. Its
    /// synchronized CellUnit resets own a physical box, rather than the sum of
    /// the consumed advances. The remaining box belongs to the same row even
    /// when its cells declare different heights or use different alignments.
    pub(crate) fn saved_first_row_opening_frame(
        &self,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        body_height: f64,
    ) -> Option<(Vec<usize>, f64, f64)> {
        let profile = self.profile.get();
        if !body_height.is_finite()
            || body_height <= 0.0
            || !(profile.hwp5_stored_pagination_layout() || profile.hwpx_stored_layout())
            || profile.session_edited()
            || self
                .render_normalization
                .borrow()
                .table_text_reflowed(table)
            || table.common.treat_as_char
            || table.layout_page_break() != TablePageBreak::RowBreak
            || table.common.text_wrap != TextWrap::TopAndBottom
            || table.common.height == 0
            || table.common.height > i32::MAX as u32
            || table.cell_spacing != 0
            || self
                .nested_table_ptrs
                .borrow()
                .contains(&(table as *const crate::model::table::Table as usize))
        {
            return None;
        }
        let order = self.indexed_row_cut_cell_order(table, 0);
        let full_height = *self.indexed_raw_row_heights(table).first()?;
        if full_height <= table.common.height || full_height > i32::MAX as u32 {
            return None;
        }
        let mut next_col = 0;
        let mut cut = Vec::with_capacity(order.len());
        let mut last_advance_bottom = 0.0_f64;
        let opening = hwpunit_to_px(table.common.height as i32, self.dpi);
        for &index in &order {
            let cell = &table.cells[index];
            if cell.row != 0
                || cell.row_span != 1
                || cell.col != next_col
                || cell.col_span == 0
                || cell.height == 0
                || cell.height > i32::MAX as u32
                || cell.dirty_flag
                || cell
                    .paragraphs
                    .iter()
                    .any(|p| p.stored_text_partition_is_dirty() || p.cell_format_vpos_dirty)
            {
                return None;
            }
            next_col = next_col.checked_add(cell.col_span)?;
            let units = self.cell_units(cell, table, styles);
            let end = units.iter().enumerate().skip(1).find_map(|(i, unit)| {
                (unit.page_frame_reset_before || unit.stored_frame_break_before).then_some(i)
            })?;
            // This plan certifies one opening and one closing source frame.
            // A later reset follows the existing multi-frame continuation path.
            if units[end + 1..]
                .iter()
                .any(|unit| unit.page_frame_reset_before || unit.stored_frame_break_before)
            {
                return None;
            }
            let (_, _, top, bottom) = self.resolve_cell_padding(cell, table);
            for unit in &units[..end] {
                let para = cell.paragraphs.get(unit.para_idx)?;
                if !stored_frame_picture_lines::source_line_controls_fit(para) {
                    return None;
                }
                let lines = stored_frame_picture_lines::source_physical_lines(para, unit)?;
                for line in lines {
                    if line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
                        || line.vertical_pos < 0
                        || line.line_height <= 0
                    {
                        return None;
                    }
                    let ink_bottom =
                        top + hwpunit_to_px(
                            line.vertical_pos.saturating_add(line.line_height),
                            self.dpi,
                        ) + bottom;
                    // Authenticate the box through stored line extents. A
                    // declared frame that cuts ink is not accepted or clamped.
                    if ink_bottom > opening + 2.0 * self.dpi / 7200.0 {
                        return None;
                    }
                    last_advance_bottom = last_advance_bottom
                        .max(ink_bottom + hwpunit_to_px(line.line_spacing.max(0), self.dpi));
                }
            }
            cut.push(end);
        }
        if next_col != table.col_count
            || opening > last_advance_bottom + 2.0 * self.dpi / 7200.0
            || !self.row_cut_ends_at_stored_page_reset(table, 0, &[], &cut, styles)
        {
            return None;
        }
        let remaining = hwpunit_to_px((full_height - table.common.height) as i32, self.dpi);
        if opening > body_height || remaining > body_height {
            return None;
        }
        // A source minimum cannot make grown/reflowed content fit a smaller
        // physical tail. Both scan and paint consume this exact accepted plan.
        (self.row_cut_content_height(table, 0, &cut, &[], styles)
            <= remaining + 2.0 * self.dpi / 7200.0)
            .then_some((cut, opening, remaining))
    }

    /// 셀 저장 사다리가 다음 줄을 쪽 위(vpos 0)에서 다시 시작하면 한/글은 그 자리에서
    /// 쪽을 갈랐다(앞 줄이 칸 첫 줄이라 vpos 0 이어도 같다 — 편람 부록 행 83: 줄 0·1 이
    /// 모두 vpos 0, 정본은 줄 0 만 앞 쪽 끝에 둔다). 이때 앞 줄 뒤의 줄 간격(문단이 바뀌면 문단 뒤 간격까지)은 다음 프레임
    /// 앞에 놓이지 현재 쪽 프레임을 차지하지 않는다.
    ///
    /// `2025 행정업무운영 편람(최종).hwp` 구역 11 부록 103×2 표 행 5(셀 10): 저장 줄 0~9 가
    /// 0..13698HU, 줄 10 이 vpos 0 에서 다시 시작한다. 첫 쪽 표 선언 프레임 550.5px =
    /// 앞 행 326.6 + 위 여백 7.5 + 줄 0~9(마지막 줄 간격 제외 196.6) + 아래 여백 15.1(≒545.8,
    /// 표 아래 괘선 정본 644.7). 마지막 줄 간격 6.3px 를 싣으면 본문(551.9)을 0.2px 넘겨
    /// 한 줄 앞(줄 9)에서 잘리고, 그 한 줄이 다음 조각을 본문 밖으로 밀어 쪽마다 쌓인다.
    pub(super) fn stored_page_reset_cut_trailing_trim(
        &self,
        table: &crate::model::table::Table,
        cell: &crate::model::table::Cell,
        units: &[CellUnit],
        start_cut: usize,
        end_cut: usize,
        styles: &ResolvedStyleSet,
    ) -> f64 {
        if !(self.profile.get().hwp5_stored_pagination_layout()
            || self.profile.get().hwpx_stored_layout())
            || table.common.treat_as_char
            || !matches!(table.layout_page_break(), TablePageBreak::RowBreak)
            // 셀 안 표의 되감김은 바깥 쪽 프레임이 아니라 그 칸 안의 위치다 — 바깥 표 조각
            // 상자가 그 줄간격을 그대로 싣는다(17544911 1쪽 중첩 표 칸 (4,1), 정본 상자 포함).
            || self
                .nested_table_ptrs
                .borrow()
                .contains(&(table as *const crate::model::table::Table as usize))
            // 걸침 칸 블록도 row_block_content_height와 cell_cut_visible_height에서
            // 같은 저장 컷의 끝 간격을 제외한다. 병합 셀 존재만으로 제외하지 않는다.
            || end_cut <= start_cut
            || end_cut >= units.len()
        {
            return 0.0;
        }
        let closing = &units[end_cut - 1];
        let next = &units[end_cut];
        // A certified next physical frame also closes an intentional empty
        // line. Keep its full line box; only its unused successor advance can
        // be removed below. The incoming-slot helper requires a progressing
        // next origin and cannot certify a page reset to zero.
        if (closing.empty_spacer && !next.stored_frame_break_before)
            || closing.nested_row.is_some()
            || closing.vis_end == 0
            || closing.vis_start >= closing.vis_end
        {
            return 0.0;
        }
        let (Some(closing_para), Some(next_para)) = (
            cell.paragraphs.get(closing.para_idx),
            cell.paragraphs.get(next.para_idx),
        ) else {
            return 0.0;
        };
        // An edit elsewhere in the table does not invalidate this source pair.
        // A changed closing line or successor has no stored-frame authority.
        if closing_para.stored_text_partition_is_dirty()
            || next_para.stored_text_partition_is_dirty()
            || closing_para.cell_format_vpos_dirty
            || next_para.cell_format_vpos_dirty
        {
            return 0.0;
        }
        let (Some(last), Some(first)) = (
            closing_para.line_segs.get(closing.vis_end - 1),
            next_para.line_segs.get(next.vis_start),
        ) else {
            return 0.0;
        };
        let stored = |seg: &crate::model::paragraph::LineSeg| {
            seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
        };
        // A capacity-selected fragment may end before a still-progressing
        // source line (the following heading itself does not fit). The last
        // line's advance belongs to that unconsumed successor, not this page's
        // ink box. Certify the source boundary against declared paragraph
        // spaces; never trim an unexplained blank band or an empty Enter.
        let progressing_source_boundary = self.profile.get().hwpx_stored_layout()
            && self.stored_cell_paragraph_has_zero_before_origin(cell, 0, styles)
            && next_para.controls.is_empty()
            && !closing_para.stored_text_partition_is_dirty()
            && !next_para.stored_text_partition_is_dirty()
            && !closing_para.cell_format_vpos_dirty
            && !next_para.cell_format_vpos_dirty
            && {
                let declared_gap = if closing.para_idx == next.para_idx {
                    0.0
                } else {
                    styles
                        .para_styles
                        .get(closing_para.para_shape_id as usize)
                        .map_or(0.0, |style| style.spacing_after)
                        + styles
                            .para_styles
                            .get(next_para.para_shape_id as usize)
                            .map_or(0.0, |style| style.spacing_before)
                };
                let gap = i64::from(first.vertical_pos)
                    - i64::from(last.vertical_pos)
                    - i64::from(last.line_height)
                    - i64::from(last.line_spacing);
                gap >= 0
                    && (gap as f64 * self.dpi / 7200.0 - declared_gap).abs() <= self.dpi / 7200.0
            };
        // [#8105] 다음 문단이 자기 앞 간격 원점(vpos = 앞 간격)으로 되감기면 저장 제품이 그 앞에서
        // 쪽을 나눈 기록이다(1342000 55쪽 행 21 p2 vpos 500 = 앞 간격 500, 앞 줄 p1 vpos 1800).
        //
        let own_before_restart = next.vis_start == 0
            && next.para_idx == closing.para_idx + 1
            && first.vertical_pos > 0
            && first.vertical_pos < last.vertical_pos
            && i64::from(first.vertical_pos)
                == crate::renderer::px_to_hwpunit(
                    styles
                        .para_styles
                        .get(next_para.para_shape_id as usize)
                        .map_or(0.0, |style| style.spacing_before),
                    self.dpi,
                ) as i64;
        if !(next.hard_break_before
            || next.stored_frame_break_before
            || progressing_source_boundary
            || own_before_restart)
        {
            return 0.0;
        }
        // A physical source frame may restart at its positive paragraph-before
        // origin. Authenticate the complete progressing cell ladder and its
        // declared span; a local configuration reset is not a page boundary.
        let positive_before_restart = next.vis_start == 0
            && self.stored_cell_paragraph_has_zero_before_origin(cell, 0, styles)
            && self.stored_cell_paragraph_has_zero_before_origin(cell, next.para_idx, styles);
        let positive_source_frame_restart = first.vertical_pos > 0
            && first.vertical_pos < last.vertical_pos
            && (positive_before_restart
                || (next.stored_frame_break_before
                    && cell.paragraphs.iter().all(|para| para.controls.is_empty())
                    && self.direct_hwpx_cell_has_declared_stored_frame(cell, table)
                    && self.direct_hwpx_cell_has_progressing_source_frames(cell)
                    && stored_text_paragraphs_share_vpos_frame(cell, styles, self.dpi)));
        if !stored(last)
            || !stored(first)
            || !closing_para.controls.is_empty()
            || last.vertical_pos < 0
            || (!progressing_source_boundary
                && first.vertical_pos != 0
                && !positive_source_frame_restart
                && !own_before_restart)
            || last.line_height <= 0
            || (!progressing_source_boundary
                && !stored_zero_restart_is_confirmed(
                    cell,
                    closing.para_idx,
                    last,
                    next.para_idx,
                    next.vis_start,
                    self.profile.get().hwp5_stored_pagination_layout(),
                ))
        {
            return 0.0;
        }
        let after = if next.para_idx == closing.para_idx {
            0.0
        } else {
            styles
                .para_styles
                .get(closing_para.para_shape_id as usize)
                .map(|style| style.spacing_after)
                .unwrap_or(0.0)
                .max(0.0)
        };
        // 유닛 높이에 실제로 실린 줄 아래 몫만 거둔다 — 줄 상자 자체는 이 쪽에 남는다
        // (21298295 별표5 행 13: 유닛 16.0 = 줄 상자뿐, 줄간격 20.8 을 그대로 빼면 보이는
        // 줄까지 0 이 되어 첫 줄이 쪽 끝에 남지 못했다).
        let line_box = hwpunit_to_px(last.line_height, self.dpi);
        (hwpunit_to_px(last.line_spacing.max(0), self.dpi) + after)
            .min((closing.height - line_box).max(0.0))
    }

    /// A spanning cell can declare the sum of several independently padded
    /// stored text frames. Only that closed declaration authorizes dropping a
    /// closing line's advance when selecting a frame boundary by physical height.
    pub(super) fn stored_spanning_frame_cut_trailing_spacing(
        &self,
        table: &crate::model::table::Table,
        cell: &crate::model::table::Cell,
        units: &[CellUnit],
        end: usize,
    ) -> f64 {
        let profile = self.profile.get();
        if !(profile.hwp5_stored_pagination_layout() || profile.hwpx_stored_layout())
            || profile.session_edited()
            || cell.row_span <= 1
            || cell.dirty_flag
            || table.common.treat_as_char
            || !matches!(table.layout_page_break(), TablePageBreak::RowBreak)
            || self
                .render_normalization
                .borrow()
                .cell_frame_reflowed(table, cell)
            || end == 0
            || end >= units.len()
        {
            return 0.0;
        }
        let closing = &units[end - 1];
        let next = &units[end];
        let mut previous: Option<&crate::model::paragraph::LineSeg> = None;
        let mut frame_end = 0_i64;
        let mut completed = 0_i64;
        let mut frames = 1_i64;
        let mut owns_cut = false;
        for (pi, para) in cell.paragraphs.iter().enumerate() {
            if !para.controls.is_empty()
                || para.stored_text_partition_is_dirty()
                || para.cell_format_vpos_dirty
                || para.line_segs.is_empty()
            {
                return 0.0;
            }
            for (li, line) in para.line_segs.iter().enumerate() {
                if line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
                    || line.line_height <= 0
                    || line.line_spacing < 0
                    || line.vertical_pos < 0
                {
                    return 0.0;
                }
                if previous.is_none() && line.vertical_pos != 0 {
                    return 0.0;
                }
                let reset =
                    previous.is_some_and(|prior| prior.vertical_pos > 0 && line.vertical_pos == 0);
                if reset {
                    completed += frame_end;
                    frame_end = 0;
                    frames += 1;
                    owns_cut |= next.para_idx == pi && next.vis_start == li;
                } else if previous.is_some_and(|prior| line.vertical_pos < prior.vertical_pos) {
                    return 0.0;
                }
                frame_end =
                    frame_end.max(i64::from(line.vertical_pos) + i64::from(line.line_height));
                previous = Some(line);
            }
        }
        let padding = cell.effective_padding(&table.padding);
        let declared_frames =
            completed + frame_end + frames * (i64::from(padding.top) + i64::from(padding.bottom));
        if !owns_cut || (declared_frames - i64::from(cell.height)).abs() > 2 {
            return 0.0;
        }
        let Some(line) = cell
            .paragraphs
            .get(closing.para_idx)
            .and_then(|para| para.line_segs.get(closing.vis_end.saturating_sub(1)))
        else {
            return 0.0;
        };
        hwpunit_to_px(line.line_spacing.max(0), self.dpi)
            .min((closing.height - hwpunit_to_px(line.line_height, self.dpi)).max(0.0))
    }

    /// A capacity-selected cut between plain paragraphs owns the closing ink,
    /// not the advance to the unconsumed successor. Certify the complete stored
    /// flow against the cell box; local zero positions alone do not force a page.
    pub(super) fn stored_closed_paragraph_restart(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        closing: &CellUnit,
        next: &CellUnit,
        styles: &ResolvedStyleSet,
    ) -> bool {
        let profile = self.profile.get();
        if !(profile.hwp5_stored_pagination_layout() || profile.hwpx_stored_layout())
            || profile.session_edited()
            || cell.dirty_flag
            || table.common.treat_as_char
            || table.layout_page_break() != TablePageBreak::RowBreak
            || !self.indexed_stored_row_boxes_exceed_object_frame(table)
            || self
                .render_normalization
                .borrow()
                .cell_frame_reflowed(table, cell)
            || next.para_idx != closing.para_idx + 1
            || next.vis_start != 0
            || closing.vis_start >= closing.vis_end
            || next.vis_start >= next.vis_end
        {
            return false;
        }
        let Some(before_para) = cell.paragraphs.get(closing.para_idx) else {
            return false;
        };
        let Some(after_para) = cell.paragraphs.get(next.para_idx) else {
            return false;
        };
        let (Some(before), Some(after)) =
            (before_para.line_segs.last(), after_para.line_segs.first())
        else {
            return false;
        };
        if closing.vis_end != before_para.line_segs.len()
            || before.vertical_pos != 0
            || after.vertical_pos != 0
            || before.column_start != after.column_start
            || before.segment_width != after.segment_width
        {
            return false;
        }
        let mut advance = 0i64;
        let mut last_spacing = None;
        for para in &cell.paragraphs {
            if !para.controls.is_empty()
                || para.text.trim().is_empty()
                || para.stored_text_partition_is_dirty()
                || para.cell_format_vpos_dirty
                || para.line_segs.is_empty()
                || !styles
                    .para_styles
                    .get(para.para_shape_id as usize)
                    .is_some_and(|style| style.spacing_before == 0.0 && style.spacing_after == 0.0)
            {
                return false;
            }
            for line in &para.line_segs {
                if line.vertical_pos < 0
                    || line.line_height <= 0
                    || line.line_spacing < 0
                    || line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
                {
                    return false;
                }
                advance += i64::from(line.line_height) + i64::from(line.line_spacing);
                last_spacing = Some(i64::from(line.line_spacing));
            }
        }
        last_spacing.is_some_and(|tail| {
            advance - tail + i64::from(cell.effective_vertical_padding_hu(&table.padding))
                == i64::from(cell.height)
        })
    }

    /// [#8060] 행의 보이는 칸 **둘 이상이 각자 첫 되감김**을 가지면 그 자리는 한/글이 저장한
    /// 쪽 경계다. 칸 하나의 되감김은 로컬 재시작일 수 있지만, 둘 이상의 칸이 함께
    /// 되감는 것은 행을 가른 물리 경계다. 그 경계를 닫는 줄의 줄간격은 이 조각에 예약하지
    /// 않는다(한/글 2024: 조각 = 위 안 여백 + 마지막 줄 상자 + 아래 안 여백).
    ///
    /// 되감는 높이는 칸마다 조금 다를 수 있다 — 쪽 경계는 하나지만 닫는 줄의 크기가 칸마다
    /// 다르다(71352 42쪽 6행: `셀[20]` 1200HU · `셀[21]` 1100HU 뒤 `vpos=0`). 그래서 닫는 줄
    /// 바닥의 차이가 **닫는 줄 한 줄 높이 이내**인 칸만 같은 경계의 증언으로 센다. 그보다
    /// 멀리 떨어진 첫 되감김은 같은 쪽 경계가 아니다(22081993 여러 쪽 칸: 과 이름 칸과
    /// 분장 사무 칸이 서로 다른 높이에서 처음 되감는다 — 이를 증언으로 세면 첫 조각이 비어
    /// 121 → 123쪽). 되감김 없이 첫 조각에서 끝나는 칸(71352 6행 `셀[19]` 「⑥」 한 줄)과 빈
    /// 칸은 경계와 모순되지 않으므로 세지 않고 건너뛴다. 71352 9쪽 4행은 `셀[12]`·`셀[14]`
    /// 가 같은 1200HU 에서 되감는다.
    pub(super) fn stored_row_first_restart_is_joint(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        closing: &CellUnit,
        next: &CellUnit,
    ) -> bool {
        use crate::model::paragraph::LineSeg;
        let profile = self.profile.get();
        if !(profile.hwp5_stored_pagination_layout() || profile.hwpx_stored_layout())
            || profile.session_edited()
            || table.common.treat_as_char
            || table.layout_page_break() != TablePageBreak::RowBreak
            || self
                .render_normalization
                .borrow()
                .cell_frame_reflowed(table, cell)
            || closing.vis_start >= closing.vis_end
            || next.vis_start >= next.vis_end
        {
            return false;
        }
        let continues = (next.para_idx == closing.para_idx && next.vis_start == closing.vis_end)
            || (next.para_idx == closing.para_idx + 1
                && next.vis_start == 0
                && cell
                    .paragraphs
                    .get(closing.para_idx)
                    .is_some_and(|para| closing.vis_end == para.line_segs.len()));
        if !continues {
            return false;
        }
        // 칸의 첫 되감김 (문단, 줄, 닫는 줄 바닥 HU, 닫는 줄 높이 HU).
        // 되감김이 없거나 빈 칸은 Some(None), 판정 불가는 None.
        let first_restart =
            |peer: &crate::model::table::Cell| -> Option<Option<(usize, usize, i64, i64)>> {
                if peer.dirty_flag
                    || peer
                        .paragraphs
                        .iter()
                        .all(|para| para.text.trim().is_empty())
                {
                    return (!peer.dirty_flag).then_some(None);
                }
                let mut previous: Option<&LineSeg> = None;
                for (pi, para) in peer.paragraphs.iter().enumerate() {
                    if para.controls.iter().any(|control| {
                        matches!(
                            control,
                            Control::Table(_) | Control::Picture(_) | Control::Shape(_)
                        )
                    }) || para.stored_text_partition_is_dirty()
                        || para.cell_format_vpos_dirty
                        || para.line_segs.is_empty()
                    {
                        return None;
                    }
                    for (li, line) in para.line_segs.iter().enumerate() {
                        if line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
                            || line.vertical_pos < 0
                            || line.line_height <= 0
                        {
                            return None;
                        }
                        if let Some(before) = previous {
                            let bottom =
                                i64::from(before.vertical_pos) + i64::from(before.line_height);
                            if i64::from(line.vertical_pos) < bottom {
                                return Some(Some((pi, li, bottom, i64::from(before.line_height))));
                            }
                        }
                        previous = Some(line);
                    }
                }
                Some(None)
            };
        let Some(Some((pi, li, bottom, line_height))) = first_restart(cell) else {
            return false;
        };
        if (pi, li) != (next.para_idx, next.vis_start) {
            return false;
        }
        let mut witnesses = 0usize;
        for peer in table.cells.iter().filter(|peer| peer.row == cell.row) {
            if peer.row_span != 1 {
                return false;
            }
            match first_restart(peer) {
                None => return false,
                Some(None) => {}
                Some(Some((_, _, peer_bottom, peer_line_height)))
                    if (peer_bottom - bottom).abs() <= line_height.max(peer_line_height) =>
                {
                    witnesses += 1
                }
                Some(Some(_)) => return false,
            }
        }
        witnesses >= 2
    }

    pub(crate) fn row_cut_ends_at_closed_paragraph_restart(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        end_cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> bool {
        self.indexed_row_cut_cell_order(table, row)
            .iter()
            .enumerate()
            .any(|(index, &cell_index)| {
                let cell = &table.cells[cell_index];
                let units = self.cell_units(cell, table, styles);
                let end = end_cut.get(index).copied().unwrap_or(units.len());
                end > 0
                    && end < units.len()
                    && self.stored_closed_paragraph_restart(
                        cell,
                        table,
                        &units[end - 1],
                        &units[end],
                        styles,
                    )
            })
    }

    pub(super) fn native_saved_reset_cut_trailing_trim(
        &self,
        table: &crate::model::table::Table,
        cell: &crate::model::table::Cell,
        units: &[CellUnit],
        start_cut: usize,
        end_cut: usize,
        styles: &ResolvedStyleSet,
    ) -> f64 {
        let nested_bottom =
            self.nested_source_frame_bottom_padding(table, cell, units, start_cut, end_cut, styles);
        if nested_bottom > 0.0 {
            return nested_bottom;
        }
        let reflow_trim = self.reflow_cut_trailing_spacing(cell, table, units, end_cut, styles);
        if reflow_trim > 0.0 {
            return reflow_trim;
        }
        if let Some(trim) = self.shared_zero_origin_frame_trailing_trim(
            table, cell, units, start_cut, end_cut,
        ) {
            return trim;
        }
        if let Some(trim) = self.shared_saved_reset_trailing_trim(table, cell, units, end_cut, styles) {
            return trim;
        }
        if end_cut > 0 && end_cut < units.len() {
            let next = &units[end_cut];
            let closing = &units[end_cut - 1];
            if self.stored_closed_paragraph_restart(cell, table, closing, next, styles) {
                if let Some(line) = cell.paragraphs[closing.para_idx].line_segs.last() {
                    return hwpunit_to_px(line.line_spacing.max(0), self.dpi).min(
                        (closing.height - hwpunit_to_px(line.line_height, self.dpi)).max(0.0),
                    );
                }
            }
            if next.para_idx == closing.para_idx {
                if let Some(para) = cell.paragraphs.get(next.para_idx) {
                    if self.stored_plain_zero_origin_line_boundary(
                        cell,
                        table,
                        para,
                        next.vis_start,
                    ) || (
                        // A capacity tail in a nested cell remains space in
                        // its parent's frame; it is not a physical page end.
                        !self
                            .nested_table_ptrs
                            .borrow()
                            .contains(&(table as *const crate::model::table::Table as usize))
                            && self.stored_plain_line_restart(cell, table, para, next.vis_start)
                            && self
                                .stored_plain_restart_cut(
                                    table,
                                    usize::from(cell.row),
                                    &[],
                                    styles,
                                    false,
                                    Some((cell, start_cut)),
                                )
                                .is_some_and(|cut| {
                                    self.indexed_row_cut_cell_order(table, usize::from(cell.row))
                                        .iter()
                                        .zip(cut)
                                        .any(|(index, end)| {
                                            std::ptr::eq(&table.cells[*index], cell)
                                                && end == end_cut
                                        })
                                })
                    ) {
                        if let Some(line) = para.line_segs.get(closing.vis_end.saturating_sub(1)) {
                            return hwpunit_to_px(line.line_spacing.max(0), self.dpi).min(
                                (closing.height - hwpunit_to_px(line.line_height, self.dpi))
                                    .max(0.0),
                            );
                        }
                    }
                }
            }
        }
        let spanning_trim =
            self.stored_spanning_frame_cut_trailing_spacing(table, cell, units, end_cut);
        if spanning_trim > 0.0 {
            return spanning_trim;
        }
        // A newly published ladder carries paragraph-after spacing to its
        // successor. At a physical cut between those paragraphs that gap is
        // not ink owned by the closing fragment. Keep it inside an uncut
        // paragraph stream, but do not move a fitting title to the next page
        // merely to retain the separation from a successor already there.
        if self.profile.get().hwp5_stored_pagination_layout()
            && !self.profile.get().session_edited()
            && !cell.dirty_flag
            && crate::renderer::typeset::is_reparsed_single_column_cell_split_row(
                table,
                usize::from(cell.row),
            )
            && end_cut > start_cut
            && end_cut < units.len()
        {
            let closing = &units[end_cut - 1];
            let next = &units[end_cut];
            if closing.para_idx != next.para_idx {
                if let Some(para) = cell.paragraphs.get(closing.para_idx).filter(|para| {
                    para.controls.is_empty()
                        && closing.vis_end == para.line_segs.len()
                        && !para.stored_text_partition_is_dirty()
                        && !para.cell_format_vpos_dirty
                }) {
                    let paragraph_gap = styles
                        .para_styles
                        .get(para.para_shape_id as usize)
                        .map_or(0.0, |style| style.spacing_after);
                    // A plain closing blank still owns its line box. Its
                    // following line spacing, however, cannot create an
                    // otherwise empty opening slot on the next page.
                    let blank_line_gap =
                        if (closing.empty_spacer && para.text.trim().is_empty()) || start_cut > 0 {
                            para.line_segs.last().map_or(0.0, |line| {
                                hwpunit_to_px(line.line_spacing.max(0), self.dpi)
                            })
                        } else {
                            0.0
                        };
                    let gap = paragraph_gap + blank_line_gap;
                    if gap > 0.0 {
                        return gap.min(closing.height.max(0.0));
                    }
                }
            }
        }
        // A capacity cut between progressing saved lines closes at the last
        // line's ink. Its advance positions the successor in the next frame,
        // independently of whether the cell spans one row or several rows.
        let advance = self.stored_plain_cut_closing_advance(cell, table, units, start_cut, end_cut);
        if advance > 0.0 {
            return advance;
        }
        // 문단별 원점0인 두 줄의 전체 상자가 cellSz를 닫고 개체 선언이 저장 표보다
        // 짧으면 두 물리 행 조각을 소유한다. 온전한 한 줄 형제도 같은 경계를 공유하므로
        // 그 뒤 줄 간격을 현재 조각의 별도 가시 밴드로 더하지 않는다.
        let two_line_row_frame = start_cut == 0
            && end_cut == 1
            && self.stored_two_line_row_cut_frame(table, usize::from(cell.row), styles);
        if two_line_row_frame {
            if let Some(closing) = units.first().filter(|u| {
                // The last whole-cell unit already excludes trailing spacing.
                end_cut < units.len() && u.para_idx == 0 && u.vis_start == 0 && u.vis_end == 1
            }) {
                if let Some([line]) = cell.paragraphs.first().map(|p| p.line_segs.as_slice()) {
                    if line.vertical_pos == 0
                        && line.line_height > 0
                        && line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
                            == 0
                    {
                        return hwpunit_to_px(line.line_spacing.max(0), self.dpi)
                            .min(closing.height);
                    }
                }
            }
        }
        let first_line_trim = self.native_first_line_restart_cut_trailing_trim(
            table, cell, units, start_cut, end_cut, styles,
        );
        if first_line_trim > 0.0 {
            return first_line_trim;
        }
        let stored_reset_trim = self
            .stored_page_reset_cut_trailing_trim(table, cell, units, start_cut, end_cut, styles);
        if stored_reset_trim > 0.0 {
            return stored_reset_trim;
        }
        // 저장 HWPX의 pageBreak="CELL" 속성은 보이는 문단으로 물리 조각을 끝낸 뒤
        // 다음 문단을 vpos=0에서 다시 시작할 수 있다. 마지막 줄의 간격은
        // 다음 프레임에 속하므로 현재 쪽에 그 보이는 줄이 들어가는 것을
        // 막으면 안 된다(#7406, 79→80쪽).
        if self.profile.get().hwpx_stored_layout()
            && !self.profile.get().session_edited()
            && !table.common.treat_as_char
            && matches!(
                table.layout_page_break(),
                crate::model::table::TablePageBreak::RowBreak
            )
            && table.row_count == 1
            && table.col_count == 1
            && start_cut == 0
            && end_cut > 0
            && end_cut < units.len()
        {
            let closing = &units[end_cut - 1];
            let next = &units[end_cut];
            if !closing.empty_spacer
                && closing.vis_start < closing.vis_end
                && next.hard_break_before
                && next.para_idx == closing.para_idx + 1
                && next.vis_start == 0
            {
                if let (Some(closing_para), Some(next_para)) = (
                    cell.paragraphs.get(closing.para_idx),
                    cell.paragraphs.get(next.para_idx),
                ) {
                    if let (Some(before), Some(after)) =
                        (closing_para.line_segs.last(), next_para.line_segs.first())
                    {
                        if closing.vis_end == closing_para.line_segs.len()
                            && closing_para.controls.is_empty()
                            && next_para.controls.is_empty()
                            && closing_para.text.chars().any(|c| !c.is_whitespace())
                            && next_para.text.chars().any(|c| !c.is_whitespace())
                            && before.tag
                                & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
                                == 0
                            && after.tag
                                & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
                                == 0
                            && before.vertical_pos > 0
                            && after.vertical_pos == 0
                        {
                            // reset은 다음 내용의 소유 경계이지 현재 물리 프레임의
                            // 마지막 간격을 항상 버리라는 뜻이 아니다. 선언 첫 프레임이
                            // 온전한 prefix와 padding을 담으면 그 간격도 첫 쪽에 남는다.
                            if self
                                .saved_single_cell_full_prefix_frame_height(
                                    table,
                                    &[],
                                    &[end_cut],
                                    styles,
                                )
                                .is_some()
                            {
                                return 0.0;
                            }
                            return hwpunit_to_px(before.line_spacing.max(0), self.dpi)
                                .min(closing.height);
                        }
                    }
                }
            }
        }
        // 원본 HWPX 표는 다음 쪽의 vpos=0 문단 바로 앞에 빈 종료 줄을 저장할 수 있다.
        // 종료 줄은 첫 조각에 속하지만 그 줄간격은 해당 쪽을 점유하지 않는다.
        // 컷 선택과 배치 상자가 같은 종료 줄간격 제외 높이를 사용해야 한다.
        if self.profile.get().hwpx_stored_layout()
            && !self.profile.get().session_edited()
            && !table.common.treat_as_char
            && matches!(
                table.layout_page_break(),
                crate::model::table::TablePageBreak::RowBreak
            )
            && start_cut == 0
            && end_cut > 1
            && end_cut < units.len()
        {
            let closing = &units[end_cut - 1];
            let next = &units[end_cut];
            if closing.empty_spacer
                && next.hard_break_before
                && next.para_idx > closing.para_idx
                && units[..end_cut - 1].iter().any(|unit| !unit.empty_spacer)
            {
                if let (Some(closing_para), Some(next_para)) = (
                    cell.paragraphs.get(closing.para_idx),
                    cell.paragraphs.get(next.para_idx),
                ) {
                    if let (Some(before), Some(after)) =
                        (closing_para.line_segs.last(), next_para.line_segs.first())
                    {
                        if closing_para.text.trim().is_empty()
                            && closing_para.controls.is_empty()
                            && next_para.text.chars().any(|c| !c.is_whitespace())
                            && before.tag
                                & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
                                == 0
                            && after.tag
                                & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
                                == 0
                            && before.vertical_pos > 0
                            && after.vertical_pos == 0
                        {
                            if table.row_count > 1 {
                                // 앞 행과 빈 종료 줄의 가시 끝이 선언 첫 프레임 안에
                                // 있어야 한다. 셀 최소 높이만으로 쪽 경계를 추정하지 않는다.
                                let preceding_rows: i64 = self
                                    .indexed_raw_row_heights(table)
                                    .iter()
                                    .take(cell.row as usize)
                                    .map(|&height| i64::from(height))
                                    .sum();
                                let padding = cell.effective_padding(&table.padding);
                                let visible_end = preceding_rows
                                    + i64::from(table.cell_spacing) * i64::from(cell.row)
                                    + i64::from(before.vertical_pos)
                                    + i64::from(before.line_height)
                                    + i64::from(padding.top)
                                    + i64::from(padding.bottom);
                                if table.common.height == 0
                                    || cell.row == 0
                                    || visible_end > i64::from(table.common.height)
                                {
                                    return 0.0;
                                }
                            }
                            return hwpunit_to_px(before.line_spacing.max(0), self.dpi)
                                .min(closing.height);
                        }
                    }
                }
            }
        }
        let trim =
            self.native_multirow_saved_reset_trailing_trim(table, cell, units, end_cut, styles);
        let trim = if trim > 0.0 || start_cut != 0 || end_cut == 0 || end_cut > units.len() {
            trim
        } else {
            self.native_intra_para_saved_reset_trailing_trim(
                table,
                cell,
                units,
                end_cut,
                units[..end_cut - 1].iter().map(|u| u.height).sum(),
                units[end_cut - 1].height,
                styles,
            )
        };
        if trim > 0.0 || end_cut == 0 || end_cut >= units.len() {
            return trim;
        }
        // [#8060] 위 저장 형상별 갈래가 모두 경계를 못 알아봤을 때만 쓴다. 앞에 두면 더 큰
        // 몫(닫는 전진 등)을 빼는 기존 갈래를 가로채 컷이 커진다(22081993 102쪽 +2px →
        // 행 전체 이월, 121 → 123쪽).
        let (closing, next) = (&units[end_cut - 1], &units[end_cut]);
        if self.stored_row_first_restart_is_joint(cell, table, closing, next) {
            if let Some(line) = cell.paragraphs[closing.para_idx]
                .line_segs
                .get(closing.vis_end.saturating_sub(1))
            {
                return hwpunit_to_px(line.line_spacing.max(0), self.dpi)
                    .min((closing.height - hwpunit_to_px(line.line_height, self.dpi)).max(0.0));
            }
        }
        0.0
    }

    /// 두 문단의 원점0 줄은 줄 상자·중간 간격·패딩이 cellSz를 닫을 때 별도 프레임을 소유한다.
    /// 컷 순회와 첫 물리 프레임 예약은 같은 근거를 공유한다.
    pub(crate) fn native_saved_two_line_row_frame(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        styles: &ResolvedStyleSet,
    ) -> bool {
        // 문단 내부 원점0만으로 물리 쪽 컷을 판정하지 않는다. 첫 선언 프레임을
        // 가로지르는 행만 해당하며 같은 두 줄 형상을 가진 뒤 행은 이어받는 쪽의 일반 내용일 수 있다.
        let raw_rows = self.indexed_raw_row_heights(table);
        let preceding_height: i64 = raw_rows.iter().take(row).map(|&h| i64::from(h)).sum();
        let declared_frame = i64::from(table.common.height);
        let row_straddles_declared_frame = raw_rows.get(row).is_some_and(|&height| {
            preceding_height < declared_frame
                && declared_frame < preceding_height + i64::from(height)
        });
        self.profile.get().hwp5_stored_pagination_layout()
            && row_straddles_declared_frame
            && self.stored_two_line_row_cut_frame(table, row, styles)
    }

    /// 재조판 조각의 마지막 줄 뒤 간격은 다음 줄과의 거리다.
    /// 다음 줄을 이월할 때 현재 조각의 마지막 줄 높이에 그 거리를 더하지 않는다.
    /// 저장 사다리의 되감김 판정과 구분하며, 컷 선택과 조각 예약이 같은 값을 사용한다.
    pub(super) fn reflow_cut_trailing_spacing(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        units: &[CellUnit],
        end_cut: usize,
        styles: &ResolvedStyleSet,
    ) -> f64 {
        if table.common.treat_as_char
            // 중첩 표 컷은 부모의 child-unit/viewport ledger가 전진량을 소유한다.
            // 이 줄의 끝 간격을 빼서 자식 유닛 하나를 다른 쪽으로 재배정하지 않는다.
            || self
                .nested_table_ptrs
                .borrow()
                .contains(&(table as *const crate::model::table::Table as usize))
            || !matches!(
                table.layout_page_break(),
                crate::model::table::TablePageBreak::RowBreak
            )
            || end_cut == 0
            || end_cut >= units.len()
        {
            return 0.0;
        }
        let closing = &units[end_cut - 1];
        if closing.empty_spacer {
            return self.plain_reflow_empty_line_cut_spacing(table, cell, closing, styles);
        }
        if closing.vis_start >= closing.vis_end
            || closing.mixed_nested_fragment
            || closing.non_inline_control_range.is_some()
        {
            return 0.0;
        }
        let Some(para) = cell.paragraphs.get(closing.para_idx) else {
            return 0.0;
        };
        // 원본 NO_LS와 정규화한 synthetic 줄은 같은 재조판 컷이다.
        // 저장 줄이 없는 입력만 예약에서 뒤 간격을 남기면 paint와 높이가 달라진다.
        // 병렬 셀의 중첩 표는 자기 전진을 소유한다. 그 표가 있다는 이유로
        // 현재 일반 텍스트 셀의 종료 간격까지 중첩 유닛으로 취급하지 않는다.
        if !plain_cell_flow::paragraph_has_plain_flow(para)
            || !crate::renderer::para_has_no_stored_line_segs(para)
            // [hwpx-cowork] 2026-11-09 K1: 칸의 자리차지 개체 띠 유닛은 이 글줄의 줄 뒤 간격 소유와 무관하다
            // (`cell_has_plain_text_line_units`). 한/글 2022 splitCell pic/rect TOP_AND_BOTTOM 생성본: 띠를 다음 쪽으로
            // 미룬 조각도 쪽 끝 줄을 뒤 줄간격 없이 담는다(다음 문단 31426 = fork 31427).
            || !(self.cell_has_plain_text_line_units(cell, table, styles)
                || self.cell_plain_text_lines_beside_deferred_table(cell, table, styles, units, end_cut)
                || self.cell_text_lines_beside_inline_table_atoms(cell, table, styles))
        {
            return 0.0;
        }
        let (left, right, _, _) = self.resolve_cell_padding(cell, table);
        let width =
            hwpunit_to_px(cell.width as i32, self.dpi) * self.render_table_width_scale(table);
        let inner_width =
            crate::renderer::composer::cell_inner_text_width(width, left, right, self.dpi);
        let comp = self.compose_cell_unit_paragraph(para, cell.text_direction, cell.composition_line_wrap(crate::renderer::px_to_hwpunit(inner_width, self.dpi)), inner_width, styles);
        // 본문을 전진시키는 행 밴드만 문단 내부의 줄 뒤 간격을 쪽 밖으로 이월한다.
        // 어울림/배경 개체는 고유 프레임 안에서 같은 문단의 전진량을 보존한다.
        if closing.vis_end != comp.lines.len()
            && !matches!(
                table.common.text_wrap,
                crate::model::shape::TextWrap::TopAndBottom
            )
        {
            return 0.0;
        }
        // 물리 쪽이 끝나면 마지막 줄의 뒤 간격은 다음 줄과 함께 이월한다.
        // 문단을 닫은 컷만 문단 뒤 간격도 이월한다. 중첩/개체 경로는 위에서
        // 제외했으므로 부모 viewport의 자식 유닛 소유를 바꾸지 않는다.
        let Some(line) = comp.lines.get(closing.vis_end - 1) else {
            return 0.0;
        };
        let after = if closing.vis_end == comp.lines.len() {
            styles
                .para_styles
                .get(para.para_shape_id as usize)
                .map(|style| style.spacing_after)
                .unwrap_or(0.0)
        } else {
            0.0
        };
        // [hwpx-cowork] 2026-12-01 K9e — 칸 줄 수용 규칙(칸 줄 수용 = 줄 위끝 + 줄 높이 vertsize, 행 예산 b − 안 여백과 HU 정수로): 끝 줄의
        // 뒤 몫은 줄 간격(음수 그대로) + 문단 뒤 간격이다. 줄 간격이 음수면 줄 높이가 피치보다 아래로 나가므로 그 몫을 덜 뺀다(종전 `.max(0)` 은
        // 피치 끝으로 받아 줄 아래끝이 예산을 넘는 줄을 받았다). 한/글 2022 실측 mwu2xx 구역 3
        // 표 485 행 1(b = 3916, 안 여백 141·141): 칸 (1,2)·(1,3) 문단 0–2 만 첫 조각(문단 3 줄 아래끝 2964 + 700 = 3664 > 3634), 줄 700·간격 −212.
        (hwpunit_to_px(line.line_spacing, self.dpi) + after).clamp(0.0, closing.height.max(0.0))
    }

    /// [#7552] 같은 행의 다른 칸이 문단 중간 저장 되감김으로 첫 물리 조각 상자를 증명하는가.
    /// 판정식은 `native_intra_para_saved_reset_trailing_trim` 의 선언 상자 등식과 같다.
    pub(super) fn row_sibling_proves_intra_para_frame(
        &self,
        table: &crate::model::table::Table,
        cell: &crate::model::table::Cell,
        preceding_rows_px: f64,
        declared_box: f64,
        styles: &ResolvedStyleSet,
    ) -> bool {
        table
            .cells
            .iter()
            .filter(|other| other.row == cell.row && other.col != cell.col && other.row_span == 1)
            .any(|other| {
                let units = self.cell_units(other, table, styles);
                (1..units.len()).any(|k| {
                    let previous = &units[k - 1];
                    let next = &units[k];
                    if !next.hard_break_before
                        || next.para_idx != previous.para_idx
                        || previous.vis_end != next.vis_start
                        || previous.vis_start >= previous.vis_end
                    {
                        return false;
                    }
                    let Some(para) = other.paragraphs.get(previous.para_idx) else {
                        return false;
                    };
                    let (Some(before), Some(after)) = (
                        para.line_segs.get(previous.vis_end - 1),
                        para.line_segs.get(next.vis_start),
                    ) else {
                        return false;
                    };
                    if !para.controls.is_empty()
                        || before.tag
                            & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
                            != 0
                        || after.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
                            != 0
                        || before.vertical_pos <= 0
                        || after.vertical_pos > 0
                    {
                        return false;
                    }
                    let trim = hwpunit_to_px(before.line_spacing.max(0), self.dpi)
                        .min(previous.height.max(0.0));
                    let padding = hwpunit_to_px(i32::from(other.padding.top), self.dpi)
                        + hwpunit_to_px(i32::from(other.padding.bottom), self.dpi);
                    let untrimmed = preceding_rows_px
                        + units[..k].iter().map(|unit| unit.height).sum::<f64>()
                        + padding;
                    let excess = untrimmed - declared_box;
                    trim > 0.0 && excess > 0.0 && excess <= trim + 0.5
                })
            })
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn native_intra_para_saved_reset_trailing_trim(
        &self,
        table: &crate::model::table::Table,
        cell: &crate::model::table::Cell,
        units: &[CellUnit],
        end_cut: usize,
        consumed_before_px: f64,
        last_unit_height_px: f64,
        styles: &ResolvedStyleSet,
    ) -> f64 {
        // [#7552] 미편집 원본 HWPX 도 같은 저장 사다리를 갖는다 — 칸 문단 중간의
        // `vpos > 0 → 0` 되감김은 한/글이 그 줄 뒤에서 쪽을 넘겼다는 같은 증언이다.
        let stored_ladder = self.profile.get().hwp5_stored_pagination_layout()
            || (self.profile.get().hwpx_stored_layout() && !self.profile.get().session_edited());
        if !stored_ladder
            || table.common.treat_as_char
            || !matches!(
                table.layout_page_break(),
                crate::model::table::TablePageBreak::RowBreak
            )
            || end_cut == 0
            || end_cut >= units.len()
        {
            return 0.0;
        }

        let previous_unit = &units[end_cut - 1];
        let next_unit = &units[end_cut];
        // 같은 문단의 **이웃한 두 줄**만 다룬다. 문단 경계 reset 은 위 helper 의 계약이다.
        if !next_unit.hard_break_before
            || next_unit.para_idx != previous_unit.para_idx
            || previous_unit.vis_end != next_unit.vis_start
            || previous_unit.vis_start >= previous_unit.vis_end
        {
            return 0.0;
        }
        let Some(para) = cell.paragraphs.get(previous_unit.para_idx) else {
            return 0.0;
        };
        if !crate::renderer::cell_paragraph_has_only_text_metadata(para) {
            return 0.0;
        }
        let Some(previous_seg) = para.line_segs.get(previous_unit.vis_end - 1) else {
            return 0.0;
        };
        let Some(next_seg) = para.line_segs.get(next_unit.vis_start) else {
            return 0.0;
        };
        if previous_seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
            || next_seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
            || (previous_seg.vertical_pos <= 0
                && !self.stored_zero_origin_text_frame_break(table, cell, previous_seg, next_seg))
            || next_seg.vertical_pos > 0
        {
            return 0.0;
        }

        let trim = hwpunit_to_px(previous_seg.line_spacing.max(0), self.dpi)
            .min(previous_unit.height.max(0.0));
        if trim <= 0.0 {
            return 0.0;
        }

        // The original object closes this first source frame in actual measured
        // row coordinates. This contract also applies to Square tables.
        if let Some((owner, opening)) = self.first_source_frame_owner(table, cell, styles) {
            if owner == end_cut {
                // 상자 인증과 컷 높이가 소비하는 유효 안여백을 그대로 사용한다.
                let (_, _, top, bottom) = self.resolve_cell_padding(cell, table);
                let padding = top + bottom;
                return (consumed_before_px + last_unit_height_px + padding - opening)
                    .max(0.0)
                    .min(trim);
            }
        }
        // A later, short restart requires an independent overlapping source
        // owner. Its final advance cannot be charged to both physical frames.
        if self.stored_shared_cell_frame(table, cell, end_cut, styles) {
            return trim;
        }
        if table.common.text_wrap != crate::model::shape::TextWrap::TopAndBottom {
            return 0.0;
        }

        // 원본 셀 선언보다 앞 프레임의 잉크·여백이 이미 큰 경우에는 실제
        // 글줄 상자까지 확장한다. 다음 프레임으로 전진하는 마지막 줄간격까지
        // 덧붙이면 앞 조각과 그 안의 가운데 정렬을 한 간격씩 늘리게 된다.
        // 선택 유닛의 누적 끝이 원본 잉크 끝과 일치하는 첫 프레임만 인증한다.
        if cell.row_span == 1
            && cell.height > 0
            && cell.height < 0x8000_0000
            && self.stored_in_paragraph_unit_is_original_restart(table, cell, next_unit)
        {
            let (_, _, top, bottom) = self.resolve_stored_nested_cell_padding(cell, table, styles);
            let padding = top + bottom;
            let source_ink = hwpunit_to_px(
                previous_seg
                    .vertical_pos
                    .saturating_add(previous_seg.line_height),
                self.dpi,
            ) + padding;
            let selected_ink = consumed_before_px + last_unit_height_px - trim + padding;
            let epsilon = hwpunit_to_px(2, self.dpi);
            if source_ink > hwpunit_to_px(cell.height as i32, self.dpi) + epsilon
                && (selected_ink - source_ink).abs() <= epsilon
            {
                return trim;
            }
        }

        if self.stored_zero_origin_text_frame_break(table, cell, previous_seg, next_seg) {
            return trim;
        }

        let declared_box = hwpunit_to_px(signed_hwpunit(table.common.height), self.dpi);
        if declared_box <= 0.0 {
            return 0.0;
        }
        // An opening physical box can include several source rows. Preserve
        // its blank-space contract even when the cut is in a later row.
        // Only rows whose stored minimum prefix already passes that opening
        // box belong to later frames; the opening height cannot bound them.
        if cell.row > 0 && next_unit.stored_frame_break_before {
            let raw_heights = self.indexed_raw_row_heights(table);
            let starts_after_opening_box = raw_heights
                .get(..usize::from(cell.row))
                .filter(|heights| heights.iter().all(|&height| height < 0x8000_0000))
                .is_some_and(|heights| {
                    heights
                        .iter()
                        .map(|&height| hwpunit_to_px(height as i32, self.dpi))
                        .sum::<f64>()
                        >= declared_box
                });
            if starts_after_opening_box {
                return trim;
            }
        }

        let declared_box = self
            .stored_first_cell_frame_height(table, cell)
            .unwrap_or(declared_box);

        // 문단 안 되감김은 **물리 쪽 프레임**일 수도, 공간이 남은 **로컬 재시작**일
        // 수도 있다(기계 문서의 촘촘한 리셋 — `#1658` 낭비 쪽 회귀의 근거). 둘을
        // 가르는 것은 문서 자신이다: 저장 `common.height` 는 이 형상에서 **첫 물리
        // 조각의 상자**를 담고 있으므로, 선언 하단이 마지막 줄의 잉크 뒤 간격
        // 안에 있을 때 그 되감김을 쪽 프레임으로 인정하고 초과분만 제거한다.
        //
        //   pad 141 + 1600 + 1600 + lh 1000 + pad 141 = 4482 HU = 선언 높이  (일치)
        //   pad 141 + 1600 + 1600 + 1600    + pad 141 = 5082 HU             (트림 없이)
        //
        // 이 동일성은 컷이 **첫 조각**일 때만 성립한다(`consumed_before_px` 가 셀
        // 시작부터 누적된 값이어야 상자가 선언 높이와 맞는다) — 이어받는 조각에는
        // 저절로 적용되지 않는다.
        let padding = hwpunit_to_px(i32::from(cell.padding.top), self.dpi)
            + hwpunit_to_px(i32::from(cell.padding.bottom), self.dpi);
        // [#7552] 선언 높이는 첫 물리 조각 **표 상자**다. 둘째 행 이후 칸의 컷이면 그 앞 행들이
        // 같은 상자를 먼저 차지한다(issue1853 13쪽 2×2 표: 앞 행 1782HU + 칸 내용 = 선언
        // 12980HU 안, 정본 첫 조각 상자도 선언 높이와 같다).
        let preceding_rows_px = if cell.row > 0 {
            let raw_heights = self.indexed_raw_row_heights(table);
            let Some(heights) = raw_heights
                .get(..usize::from(cell.row))
                .filter(|heights| heights.iter().all(|&height| height < 0x8000_0000))
            else {
                return 0.0;
            };
            heights
                .iter()
                .map(|&height| hwpunit_to_px(height as i32, self.dpi))
                .sum::<f64>()
                + hwpunit_to_px(i32::from(table.cell_spacing), self.dpi) * f64::from(cell.row)
        } else {
            0.0
        };
        let untrimmed_box = preceding_rows_px + consumed_before_px + last_unit_height_px + padding;
        let excess = untrimmed_box - declared_box;
        // [#7552] 같은 행의 칸들은 하나의 물리 조각을 공유한다. 칸 안 여백이 작아 이 칸의
        // 상자가 선언 하단 안에서 끝나도, 형제 칸이 **같은 행에서** 같은 되감김으로 그 상자를
        // 증명하면 이 칸의 되감김도 쪽 프레임이다(issue1853 37쪽 2×2 표: 왼쪽 칸 121.39px 이
        // 선언 118.67px 을 줄간격 안에서 넘고, 여백 0 인 오른쪽 칸은 117.63px). 잉크가 선언
        // 상자를 넘는 칸은 여기 오지 않는다.
        if excess <= 0.0
            && untrimmed_box - trim <= declared_box + 0.5
            && self.row_sibling_proves_intra_para_frame(
                table,
                cell,
                preceding_rows_px,
                declared_box,
                styles,
            )
        {
            return trim;
        }
        // 선언 하단이 마지막 줄의 잉크 뒤 간격 안에 있어야 한다. 마지막 간격
        // 전부를 버리는 경우뿐 아니라 그 일부를 상자 안에 남기는 저장본도 있다
        // (hwpctl pi176: 7879 HU, PDF 105.01px). 선언값이 잉크를 자르거나
        // 로컬 reset 뒤 내용까지 포함하면 이 첫 물리 조각의 증거가 아니다.
        if excess <= 0.0 || excess > trim + 0.5 {
            return 0.0;
        }
        excess.min(trim)
    }

    /// [hwpx-cowork] 2026-12-22 ups093b: 중첩 표의 나누지 않은 행 유닛이 남은 높이 `rest` 를 선언 꼬리만큼만 넘는가. 한/글 2022 issue1949:
    /// 칸 문단 81 안쪽 표(행 합 7895)가 쪽 끝에서 7635 로 닫히고 다음 문단은 다음 쪽 0 — 종전에는 끝 행 5331(내용 4482)만 다음 쪽에 남아
    /// 쪽이 하나 더 생겼다.
    fn nested_row_unit_closes_in_rest(
        &self,
        cell: &crate::model::table::Cell,
        unit: &CellUnit,
        rest: f64,
        styles: &ResolvedStyleSet,
    ) -> bool {
        let Some(row) = unit.nested_row.filter(|_| {
            unit.nested_table_fragment.is_none()
                && !unit.mixed_nested_fragment
                && unit.nested_host_closing_line_height <= 0.0
        }) else {
            return false;
        };
        let over = unit.height - rest;
        if rest <= 0.0 || over <= 0.0 || !self.complete_row_blank_tail_is_absorbed(over) {
            return false;
        }
        let Some([Control::Table(nested)]) =
            cell.paragraphs.get(unit.para_idx).map(|para| para.controls.as_slice())
        else {
            return false;
        };
        let (ncol, nrow) = (nested.col_count as usize, nested.row_count as usize);
        if !matches!(nested.layout_page_break(), TablePageBreak::RowBreak)
            || row + 1 != nrow
            || self.row_has_prior_rowspan_cover(nested, row)
        {
            return false;
        }
        let heights = self.resolve_row_heights(nested, ncol, nrow, None, styles, true);
        let content = self.row_complete_cut_content_height(nested, row, styles);
        heights.get(row).is_some_and(|height| content > 0.0 && over <= height - content)
    }

    /// [#5920] 중첩 표만 든 문단 유닛에서 **상자 아래 보이지 않는 이송 여백**.
    ///
    /// 가시 텍스트 없이 표 control 만 든 문단의 유닛 높이는
    /// `max(중첩 표 높이, 줄 이송 높이)` 다. 줄 이송이 표보다 크면 상자 아래에
    /// 아무것도 그리지 않는 여백이 남는다. 한글은 이 여백을 쪽 하단 예산에 넣지
    /// 않는다 — 상자 자체가 본문 안에 들어가면 그 쪽에 앉히고 여백은 쪽 경계
    /// 밖으로 흘린다(#5920 정본 8쪽: 결론 상자 512.0~778.0pt, 본문 하단 785.2pt).
    ///
    /// 표가 아닌 유닛, 분할된 중첩 행/조각 유닛, 표와 글자가 섞인 문단은 상자
    /// 아래가 비어 있다고 볼 수 없으므로 0 을 돌려준다.
    pub(super) fn nested_atom_invisible_tail(
        &self,
        cell: &crate::model::table::Cell,
        unit: &CellUnit,
        styles: &ResolvedStyleSet,
    ) -> f64 {
        if unit.empty_spacer
            // 별도로 소유한 실제 호스트 글줄은 보이지 않는 이송 꼬리가 아니다.
            || unit.nested_host_closing_line_height > 0.0
            || unit.nested_row.is_some()
            || unit.nested_table_fragment.is_some()
            || unit.mixed_nested_fragment
            || unit.mixed_nested_trailing
        {
            return 0.0;
        }
        let Some(para) = cell.paragraphs.get(unit.para_idx) else {
            return 0.0;
        };
        // `cell_units` 의 atom 분기와 같은 가시 텍스트 판정 — 표와 글자가 함께
        // 있는 문단은 높이가 `line_based_h + nested_h + 4.0` 이라 꼬리가 여백이 아니다.
        // [#7870] 그 분기는 공백만 있는 줄을 가시 텍스트로 보지 않는다(`trim`) — 표 뒤
        // 공백 하나가 든 7336 4쪽 TAC 표 문단도 `max(nested_h, line_based_h)` atom 이다.
        if para
            .text
            .chars()
            .any(|c| c > '\u{001F}' && c != '\u{FFFC}' && !c.is_whitespace())
        {
            return 0.0;
        }
        // [#7870] 보이는 상자에는 위·아래 캡션도 든다(행 유닛 갈래의 #6599 와 같은
        // 셈). 캡션을 빼면 캡션 높이가 «보이지 않는 여백» 으로 잘못 분류된다 —
        // 2181727 6쪽에서 `<표 1>` 캡션 표가 그 몫만큼 바닥에 앉을 수 있다고 오판했다.
        let nested_h: f64 = para
            .controls
            .iter()
            .map(|ctrl| match ctrl {
                Control::Table(t) => {
                    let caption_h = match t.caption.as_ref() {
                        Some(caption)
                            if matches!(
                                caption.direction,
                                CaptionDirection::Top | CaptionDirection::Bottom
                            ) =>
                        {
                            self.calculate_caption_height(&t.caption, styles)
                                + hwpunit_to_px(caption.spacing as i32, self.dpi)
                        }
                        _ => 0.0,
                    };
                    self.calc_nested_table_height(t.as_ref(), styles) + caption_h
                }
                _ => 0.0,
            })
            .sum();
        if nested_h <= 0.0 {
            return 0.0;
        }
        (unit.height - nested_h).max(0.0)
    }

    /// [#7870] 칸 내용이 다음 조각으로 이어지는 컷 `[start, end)` 의 마지막 유닛이 중첩 표
    /// atom 이면 그 상자 아래 이송 여백은 쪽 경계 밖으로 흐른다. 용량 컷이 `h` 에
    /// 가시 높이만 더한 것과 같은 회계를 물리 밴드 재맞춤과 세로 정렬 높이에도 준다 —
    /// 7336 4쪽 가운데 정렬 칸은 이 여백(줄간격 452HU)을 내용으로 세어 칸 내용 전체가
    /// 3px 위로 올라갔다. 칸 끝까지 소비한 컷은 여백이 칸 상자 안에 남으므로 0 이다.
    pub(in crate::renderer::layout) fn continued_cut_nested_atom_tail(
        &self,
        cell: &crate::model::table::Cell,
        units: &[CellUnit],
        start: usize,
        end: usize,
        styles: &ResolvedStyleSet,
    ) -> f64 {
        if end <= start || end >= units.len() {
            return 0.0;
        }
        self.nested_atom_invisible_tail(cell, &units[end - 1], styles)
    }

    pub(super) fn is_non_inline_control_flow_unit(unit: &CellUnit) -> bool {
        unit.vis_start == unit.vis_end
            && !unit.empty_spacer
            && unit.nested_row.is_none()
            && !unit.mixed_nested_fragment
            && !unit.mixed_nested_trailing
            && unit.mixed_nested_content_height <= 0.0
    }

    /// `unit_idx`가 tagged Square/Tight/Through control의 source entry라면, 그
    /// control이 차지하는 마지막 generic unit의 exclusive index를 돌려준다. 같은
    /// 16px fragment가 경계에서 두 control range에 걸칠 수 있으므로, entry가 되는
    /// control 모두의 마지막 unit 중 가장 뒤를 사용한다.
    pub(super) fn entering_non_inline_control_range_end(units: &[CellUnit], unit_idx: usize) -> Option<usize> {
        let unit = units.get(unit_idx)?;
        let (first_control, last_control) = unit.non_inline_control_range?;
        let mut range_end = None;
        for control_idx in first_control..=last_control {
            let control_start = units.iter().position(|candidate| {
                candidate.para_idx == unit.para_idx
                    && candidate
                        .non_inline_control_range
                        .is_some_and(|(first, last)| first <= control_idx && control_idx <= last)
            });
            if control_start != Some(unit_idx) {
                continue;
            }
            let control_end = units
                .iter()
                .rposition(|candidate| {
                    candidate.para_idx == unit.para_idx
                        && candidate
                            .non_inline_control_range
                            .is_some_and(|(first, last)| {
                                first <= control_idx && control_idx <= last
                            })
                })
                .map(|idx| idx + 1)?;
            range_end = Some(range_end.unwrap_or(0).max(control_end));
        }
        range_end
    }

    pub(super) fn would_orphan_non_inline_flow_before_spacer(
        units: &[CellUnit],
        j: usize,
        consumed_height: f64,
        avail_height: f64,
    ) -> bool {
        let Some(next) = units.get(j + 1) else {
            return false;
        };
        Self::is_non_inline_control_flow_unit(&units[j])
            && next.empty_spacer
            && !next.hard_break_before
            // [hwpx-cowork] 2026-12-22 rhwp 0.9.3 #10335: 저장 쪽 되감김으로 다음 조각을 여는 빈 줄은 이 개체와 묶이는 뒤 줄이 아니다.
            && !next.page_frame_reset_before
            && consumed_height + units[j].height <= avail_height
            && consumed_height + units[j].height + next.height > avail_height
    }

    /// [#6045] 잔여 쪽 높이에 안 들어가는 TopAndBottom 원자 그림은 강제 소비하지
    /// 않는다. 쪽보다 큰 개체는 진행 보장을 위해 그대로 두고, 다음 쪽 본문에
    /// 들어가면 그쪽에서 통째로 그린다.
    ///
    /// `advance_row_cut` 의 `j==start` 강제 소비가 156684746 표8 r7c1 서울경제TV
    /// 캡처(h=289px)를 9쪽 y=991 에 올려 지면(1122) 밖으로 자르고, 10쪽 오른쪽
    /// 칸을 빈 칸으로 남겼다.
    pub(super) fn should_defer_overflowing_top_and_bottom_entry(
        &self,
        unit: &CellUnit,
        unit_idx: usize,
        start: usize,
        consumed_in_cell: f64,
        cell_avail: f64,
    ) -> bool {
        // 페이지 렌더 경로만 `current_body_area` 를 채운다. typeset scan 은
        // (0,0,0,0) 이라 96dpi A4 본문(≈1028px) 근사로 "다음 쪽에 들어가면"
        // 을 판정한다.
        let page_body_h = {
            let body = self.current_body_area.get().3;
            if body > 0.5 {
                body
            } else {
                1100.0
            }
        };
        unit_idx == start
            && consumed_in_cell <= 0.5
            && unit.top_and_bottom_flow
            && !unit.empty_spacer
            && unit.height > cell_avail + 0.5
            && unit.height <= page_body_h + 0.5
    }

    /// 컷 끝 `j` 가 자리차지 그림 몫(`non_inline_control_range` 를 가진 유닛) 바로 앞이고 그 앞에
    /// 같은 빈 앵커 문단의 줄 유닛이 있으면, 그 문단의 첫 유닛까지 되감는다.
    pub(super) fn rewind_topandbottom_anchor_lines(
        cell: &crate::model::table::Cell,
        units: &[CellUnit],
        start: usize,
        j: &mut usize,
        h: &mut f64,
    ) {
        let cut = *j;
        if cut <= start
            || cut >= units.len()
            || !units[cut].top_and_bottom_flow
            || units[cut].non_inline_control_range.is_none()
        {
            return;
        }
        let para_idx = units[cut].para_idx;
        // 근거는 글자 없는 앵커 문단(그림만 단 줄)이다. 글자가 있는 앵커 문단의 분할은 확인하지
        // 않았으므로 종전 컷을 둔다.
        if !cell
            .paragraphs
            .get(para_idx)
            .is_some_and(|para| para.text.trim().is_empty())
        {
            return;
        }
        let mut first = cut;
        while first > start
            && units[first - 1].para_idx == para_idx
            && units[first - 1].non_inline_control_range.is_none()
        {
            first -= 1;
        }
        if first == cut {
            return;
        }
        *h -= units[first..cut]
            .iter()
            .map(|unit| unit.height)
            .sum::<f64>();
        *h = h.max(0.0);
        *j = first;
    }

    pub(super) fn rewind_rowbreak_fragment_tail_before_topandbottom_flow(
        table: &crate::model::table::Table,
        units: &[CellUnit],
        start: usize,
        avail_height: f64,
        j: &mut usize,
        h: &mut f64,
    ) -> bool {
        if !matches!(
            table.layout_page_break(),
            crate::model::table::TablePageBreak::RowBreak
        ) || table.common.treat_as_char
            || *j >= units.len()
            || *j <= start + 1
            || !units[*j].top_and_bottom_flow
        {
            return false;
        }

        let Some(prev_idx) = units[start..*j]
            .iter()
            .rposition(|unit| !unit.empty_spacer)
            .map(|idx| start + idx)
        else {
            return false;
        };
        if prev_idx + 1 < *j
            && !units[prev_idx + 1..*j]
                .iter()
                .all(|unit| unit.empty_spacer && !unit.hard_break_before)
        {
            return false;
        }

        let prev = &units[prev_idx];
        if prev.top_and_bottom_flow || !Self::is_non_inline_control_flow_unit(prev) {
            return false;
        }
        let fragment_run = prev.height <= 16.5
            || (prev_idx > start
                && units[prev_idx - 1].para_idx == prev.para_idx
                && Self::is_non_inline_control_flow_unit(&units[prev_idx - 1])
                && !units[prev_idx - 1].top_and_bottom_flow);
        if !fragment_run {
            return false;
        }

        let rewind_h: f64 = units[prev_idx..*j].iter().map(|unit| unit.height).sum();
        let rewound_h = *h - rewind_h;
        const MAX_REWIND_BLANK_PX: f64 = 96.0;
        let max_rewind_blank = MAX_REWIND_BLANK_PX.max(units[*j].height * 0.4);
        if avail_height - rewound_h > max_rewind_blank {
            return false;
        }
        *h = rewound_h;
        *j = prev_idx;
        true
    }

    /// Mixed 1×1 nested-cell projection에서 완결 중첩 표와 뒤 tail을 fresh page로
    /// 함께 이월한다.
    ///
    /// 상위 `CellUnit`에는 깊은 자식 문단 index가 남지 않는다. 대신 자식 표 뒤의
    /// 첫 실제 unit만 `mixed_nested_starts_after_table` ownership marker를 보존한다.
    /// 표 자체가 현재 쪽에 들어가더라도 출처·설명·뒤 표를 더는 담지 못하면, 표를
    /// 현재 쪽 하단에 소비해 다음 쪽에서 순서가 뒤집힌다.
    pub(super) fn rewind_rowbreak_mixed_nested_table_tail_for_fresh_page(
        table: &crate::model::table::Table,
        units: &[CellUnit],
        start: usize,
        fresh_page_height: f64,
        j: &mut usize,
        h: &mut f64,
    ) -> bool {
        if !matches!(
            table.layout_page_break(),
            crate::model::table::TablePageBreak::RowBreak
        ) || table.common.treat_as_char
            // 이 rewind는 outer RowBreak 표가 아니라, 한 셀짜리 mixed nested
            // projection 자체의 table atom/tail 경계만 다룬다. 다열 본문 표에도
            // marker가 우연히 전파될 수 있는데(21217935: 17×4), 거기서 한 cell의
            // tail을 이월하면 COM 기준 8쪽을 9쪽으로 늘린다.
            || table.row_count != 1
            || table.col_count != 1
            || *j <= start + 1
            || *j >= units.len()
            || !fresh_page_height.is_finite()
            || fresh_page_height <= 0.0
        {
            return false;
        }

        let Some(after_table) = units[start..*j]
            .iter()
            .rposition(|unit| unit.mixed_nested_fragment && unit.mixed_nested_starts_after_table)
            .map(|index| start + index)
        else {
            return false;
        };
        let Some(after_source_para) = units[after_table].mixed_nested_source_para_idx else {
            return false;
        };
        let Some(last_table_atom) = (start..after_table).rev().find(|&index| {
            let unit = &units[index];
            unit.mixed_nested_fragment
                && !unit.mixed_nested_trailing
                && unit.mixed_nested_content_height > 0.5
                && unit
                    .mixed_nested_source_para_idx
                    .is_some_and(|source_para| source_para != after_source_para)
        }) else {
            return false;
        };
        let Some(table_source_para) = units[last_table_atom].mixed_nested_source_para_idx else {
            return false;
        };
        let mut table_atom = last_table_atom;
        while table_atom > start
            && units[table_atom - 1].mixed_nested_fragment
            && units[table_atom - 1].mixed_nested_source_para_idx == Some(table_source_para)
        {
            table_atom -= 1;
        }
        let Some(end_before_table) = table_atom.checked_sub(1).filter(|end| *end > start) else {
            return false;
        };
        let tail = &units[table_atom..];
        let tail_height: f64 = tail.iter().map(|unit| unit.height).sum();
        if tail.iter().any(|unit| unit.hard_break_before) || tail_height > fresh_page_height + 0.5 {
            return false;
        }
        *h = units[start..=end_before_table]
            .iter()
            .map(|unit| unit.height)
            .sum();
        *j = end_before_table;
        true
    }

    pub(super) fn should_absorb_midpage_saved_vpos_reset(
        &self,
        table: &crate::model::table::Table,
        unit: &CellUnit,
        consumed_height: f64,
        avail_height: f64,
        allow_midpage_reset_absorb: bool,
    ) -> bool {
        // RowBreak 셀에는 한컴 저장 LINE_SEG vertical_pos 리셋이 남아 있다.
        // 대부분은 쪽 경계 근처의 저장 페이지 경계로 보존해야 하지만, 현재 조각이
        // 페이지 절반도 채우지 못한 중간 리셋은 같은 쪽 안의 로컬 좌표 재시작으로
        // 보는 편이 기준 PDF와 맞다. 파일명/쪽번호가 아니라 저장 위치와 현재 예산에
        // 근거해 구분한다.
        allow_midpage_reset_absorb
            && matches!(
                table.layout_page_break(),
                crate::model::table::TablePageBreak::RowBreak
            )
            && !unit.empty_spacer
            && unit.vis_start < unit.vis_end
            && avail_height.is_finite()
            && avail_height > 0.0
            && (avail_height - consumed_height) > avail_height * 0.5
    }

    /// [Task #993] 분할 표 행 컷을 전진시킨다 — 분할 표 페이지네이션의 단일 권위 함수.
    ///
    /// `start_cut`(이전 페이지까지 셀별 소비 유닛 수)에서 시작해, 각 셀을 공통
    /// 높이 예산 `avail_height` 안에서 동시 전진시킨다. 어느 유닛도 `avail_height`
    /// 안에 안 들어가면 진행 보장을 위해 셀당 유닛 1개는 강제 소비한다. vpos
    /// 리셋(hard break)을 만나면 그 셀은 거기서 정지한다.
    ///
    /// 페이지네이터(분할 판정)와 렌더러(가시 범위)가 모두 이 함수를 호출하므로
    /// 두 경로의 컷이 정의상 일치한다.
    /// [hwpx-cowork] 나뉜 칸에서 다음 조각으로 미룰 수 있는 자리차지 개체 띠 유닛인가.
    ///
    /// 한/글 2022 회귀 시험 splitCell(쪽을 넘어 나뉘는 칸, 앵커가 쪽 끝): 문단 기준 자리차지 그림·도형이
    /// 조각에 다 들어가지 않으면 개체만 다음 조각 맨 위로 가고, 앵커 글과 뒤 글줄은 이 조각을 계속 채운다.
    /// 다음 조각의 글은 개체 아래부터(재저장 줄: 앵커 55440, 뒤 0·1 은 57420·59400, 뒤 2 는 다음 쪽 6000).
    pub(super) fn split_cell_band_is_deferrable(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        unit: &CellUnit,
    ) -> bool {
        // HWPX pageBreak="CELL"(셀 단위로 나눔)은 모델에서 RowBreak 다. HWP5 저장 쪽 나눔 경로는 제외(별도 계약).
        if matches!(table.page_break, crate::model::table::TablePageBreak::None)
            || self.profile.get().hwp5_stored_pagination_layout()
            || table.common.treat_as_char
            || unit.vis_start != unit.vis_end
            || unit.empty_spacer
            || unit.nested_row.is_some()
            || unit.mixed_nested_fragment
            || unit.height <= 0.5
        {
            return false;
        }
        let Some((first, last)) = unit.non_inline_control_range else {
            return false;
        };
        let Some(para) = cell.paragraphs.get(unit.para_idx) else {
            return false;
        };
        last < para.controls.len()
            && para.controls[first..=last].iter().all(|control| {
                // [hwpx-cowork] 2026-11-10: 자리차지 수식 띠도 같은 규칙으로 미룬다(한/글 2022 splitCell
                // equation TOP_AND_BOTTOM: 앵커 55440·뒤 57420·59400 앞 쪽, 수식 다음 쪽 맨 위, 뒤 2 vpos 6000).
                let Some(common) =
                    crate::renderer::float_placement::cell_flow_object_common(control)
                else {
                    return false;
                };
                !common.treat_as_char
                    && common.flow_with_text
                    && matches!(common.text_wrap, TextWrap::TopAndBottom)
                    && matches!(common.vert_rel_to, VertRelTo::Para)
            })
    }

    /// [hwpx-cowork] 2026-11-10: 다음 조각 맨 위로 미룬 자리차지 띠가 그 조각에서 차지하는 높이.
    ///
    /// 띠 유닛 높이(앵커 문단 원점 + 양수 세로 오프셋 + 개체 + 바깥 여백)에서 세로 오프셋을 뺀다 — 오프셋은
    /// 앵커 문단 원점에서 개체를 띄우는 몫이라 조각 맨 위로 옮긴 띠에는 들지 않는다. 한/글 2022 회귀 시험
    /// splitCell(그림·수식 × v-offset 2000·−1000·90000): 개체 상자가 오프셋 0 과 같은 다음 쪽 맨 위(그림 137px,
    /// 수식 142px), 다음 문단 31426(= base). 바깥 여백은 띠에 든다(margin: 상자 +4px, 다음 문단 31992).
    /// 띠의 개체(바깥 여백 포함) 높이보다 낮게 줄이지 않는다.
    pub(in crate::renderer::layout) fn split_cell_top_and_bottom_band_opening(
        &self,
        cell: &crate::model::table::Cell,
        unit: &CellUnit,
    ) -> f64 {
        let Some((first, last)) = unit.non_inline_control_range else {
            return unit.height;
        };
        let Some(controls) = cell
            .paragraphs
            .get(unit.para_idx)
            .and_then(|para| para.controls.get(first..=last))
        else {
            return unit.height;
        };
        let commons: Vec<&crate::model::shape::CommonObjAttr> = controls
            .iter()
            .filter_map(crate::renderer::float_placement::cell_flow_object_common)
            .filter(|common| {
                !common.treat_as_char
                    && common.flow_with_text
                    && matches!(common.text_wrap, TextWrap::TopAndBottom)
                    && matches!(common.vert_rel_to, VertRelTo::Para)
            })
            .collect();
        if commons.is_empty() {
            return unit.height;
        }
        let offset = commons
            .iter()
            .map(|common| {
                hwpunit_to_px(
                    crate::renderer::float_placement::topbottom_flow_vertical_offset_hu(common),
                    self.dpi,
                )
            })
            .fold(f64::INFINITY, f64::min);
        let object = commons
            .iter()
            .map(|common| {
                hwpunit_to_px(common.height as i32, self.dpi)
                    + hwpunit_to_px(i32::from(common.margin.top), self.dpi)
                    + hwpunit_to_px(i32::from(common.margin.bottom), self.dpi)
            })
            .fold(0.0, f64::max);
        (unit.height - offset).max(object.min(unit.height))
    }

    /// [hwpx-cowork] 컷 유닛 `cut` 에서 끝난(또는 시작하는) 조각이 미룬 개체 띠 유닛.
    pub(crate) fn split_cell_deferred_band(
        &self,
        cell: &crate::model::table::Cell,
        cut: usize,
    ) -> Option<usize> {
        let key = (cell as *const crate::model::table::Cell as usize, cut);
        super::super::split_cell_deferred_bands_get(key.0, key.1).filter(|band| *band < cut)
    }

    /// [hwpx-cowork] 컷 `cut` 에서 미룬 개체 띠의 주인: (문단, 첫·끝 컨트롤, 띠 높이).
    /// [hwpx-cowork] 2026-11-10: 띠 높이는 여는 조각 맨 위에서 글이 비키는 높이
    /// (`split_cell_deferred_band_extent` — 자리차지 = 띠 유닛 높이, 어울림 = 옆 자리 없을 때만 개체 높이).
    pub(crate) fn split_cell_deferred_band_owner(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        cut: usize,
    ) -> Option<(usize, usize, usize, f64)> {
        let band = self.split_cell_deferred_band(cell, cut)?;
        let units = self.cell_units(cell, table, styles);
        let unit = units.get(band)?;
        let (band_end, _, opening) =
            self.split_cell_deferred_band_extent(cell, table, styles, &units, band)?;
        // [hwpx-cowork] 2026-11-10: 나누지 못하는 중첩 표 띠의 주인은 그 표 컨트롤.
        if Self::is_split_cell_table_band_unit(unit) {
            let (ctrl, _) = cell
                .paragraphs
                .get(unit.para_idx)
                .and_then(Self::split_cell_single_flow_table)?;
            return Some((unit.para_idx, ctrl, ctrl, opening));
        }
        // 어울림 띠는 16px 채움 유닛 여럿이 컨트롤을 나눠 가진다 — 범위를 합친다.
        let (first, last) = units[band..band_end]
            .iter()
            .filter_map(|u| u.non_inline_control_range)
            .fold(unit.non_inline_control_range?, |(f, l), (uf, ul)| (f.min(uf), l.max(ul)));
        Some((unit.para_idx, first, last, opening))
    }

    /// [hwpx-cowork] 2026-11-10: 미룬 개체 띠 `band`(등록부 값 = 띠 첫 유닛)의 범위와 높이.
    /// (띠 끝 유닛(배타), 닫는 조각이 이 띠로 세지 않는 높이, 여는 조각 맨 위에서 글이 비키는 높이).
    ///
    /// - 자리차지(TopAndBottom) 띠는 원자 유닛 하나다 — 닫는·여는 높이 모두 그 유닛 높이(종전 K1 규칙 그대로).
    /// - 어울림(Square·Tight·Through) 띠는 앵커 글줄 뒤의 16px 채움 유닛 묶음이다. 닫는 조각은 그 묶음을 세지 않고,
    ///   여는 조각 맨 위의 개체 옆에 글이 설 자리가 있으면(같은 배제 규칙 `LayoutFrame`) 글은 맨 위부터, 없으면
    ///   개체 아래부터. 한/글 2022 회귀 시험 splitCell 어울림 그림·도형·글상자·묶음 재저장 줄: BOTH·LARGEST·RIGHT 는
    ///   다음 쪽 0·1980·3960·5940 줄이 폭 29432(개체 옆), LEFT_ONLY(개체가 왼끝)는 6000 부터 전폭.
    pub(in crate::renderer::layout) fn split_cell_deferred_band_extent(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        units: &[CellUnit],
        band: usize,
    ) -> Option<(usize, f64, f64)> {
        let unit = units.get(band)?;
        // [hwpx-cowork] 2026-11-10: 나누지 못하는 중첩 표 띠(혼합 조각·행 유닛 묶음) — 닫는 조각은 그 묶음을 세지 않고,
        // 여는 조각 맨 위는 표 상자(바깥 위·아래 여백 포함, 세로 오프셋 버림).
        if let Some((band_end, opening)) = self.split_cell_atomic_table_band(cell, styles, units, band) {
            let closing: f64 = units[band..band_end].iter().map(|u| u.height).sum();
            return Some((band_end, closing, opening));
        }
        if unit.top_and_bottom_flow || !Self::is_split_cell_wrap_filler(unit) {
            // [hwpx-cowork] 2026-11-10: 여는 높이는 세로 오프셋을 뺀 띠(`split_cell_top_and_bottom_band_opening`).
            return Some((
                band + 1,
                unit.height,
                self.split_cell_top_and_bottom_band_opening(cell, unit),
            ));
        }
        let band_end = Self::split_cell_wrap_band_run_end(units, band);
        let closing: f64 = units[band..band_end].iter().map(|u| u.height).sum();
        let opening = self.split_cell_wrap_band_opening(cell, table, styles, units, band, band_end);
        Some((band_end, closing, opening))
    }

    /// [hwpx-cowork] 2026-11-10: 어울림 개체 몫의 16px 채움 유닛(앵커 글줄 뒤, 줄 없음, 컨트롤 표지).
    pub(super) fn is_split_cell_wrap_filler(unit: &CellUnit) -> bool {
        !unit.top_and_bottom_flow
            && unit.vis_start == unit.vis_end
            && !unit.empty_spacer
            && unit.nested_row.is_none()
            && !unit.mixed_nested_fragment
            && unit.non_inline_control_range.is_some()
            && !unit.hard_break_before
            && !unit.stored_frame_break_before
    }

    /// [hwpx-cowork] 2026-11-10: `start` 부터 같은 문단의 어울림 채움 유닛이 이어지는 끝(배타).
    pub(super) fn split_cell_wrap_band_run_end(units: &[CellUnit], start: usize) -> usize {
        let para = units[start].para_idx;
        let mut end = start + 1;
        while end < units.len()
            && units[end].para_idx == para
            && Self::is_split_cell_wrap_filler(&units[end])
        {
            end += 1;
        }
        end
    }

    /// [hwpx-cowork] 2026-11-10: 나뉜 칸에서 다음 조각으로 미룰 수 있는 어울림 개체 띠의 시작이면
    /// (띠 끝, 개체 바닥 = 앵커 문단 위 + 개체 흐름 높이 px, `h` 와 같은 축).
    ///
    /// 한/글 2022 회귀 시험 splitCell(앵커가 쪽 끝, 문단 기준 어울림 그림·사각형·벡터·묶음·글상자 ×
    /// SQUARE/TIGHT/THROUGH × 네 흐름): 개체가 조각에 다 들지 않으면 개체만 다음 조각 맨 위로 가고 앵커·뒤 글줄은
    /// 이 조각을 전폭으로 계속 채운다(재저장 줄 앵커 55440·뒤 57420·59400, 줄 폭 41432).
    /// 자리차지 띠(`split_cell_band_is_deferrable`)와 같은 조건(문단 기준·글과 함께 이동·글자처럼 아님,
    /// 쪽 나눔 있는 표, HWP5 저장 쪽 나눔 제외)에 어울림 배치만 다르다.
    pub(super) fn split_cell_wrap_band_start(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        units: &[CellUnit],
        j: usize,
        h: f64,
    ) -> Option<(usize, f64)> {
        if matches!(table.page_break, crate::model::table::TablePageBreak::None)
            || self.profile.get().hwp5_stored_pagination_layout()
            || table.common.treat_as_char
        {
            return None;
        }
        let unit = units.get(j)?;
        if !Self::is_split_cell_wrap_filler(unit) {
            return None;
        }
        // 띠의 첫 유닛이어야 한다(앞 유닛은 같은 문단의 글줄).
        let prev = units.get(j.checked_sub(1)?)?;
        if prev.para_idx != unit.para_idx || prev.vis_start >= prev.vis_end {
            return None;
        }
        let band_end = Self::split_cell_wrap_band_run_end(units, j);
        let para = cell.paragraphs.get(unit.para_idx)?;
        let mut object_h = 0.0f64;
        for u in &units[j..band_end] {
            let (first, last) = u.non_inline_control_range?;
            for control in para.controls.get(first..=last)? {
                // [hwpx-cowork] 2026-11-10 b4: 어울림 수식도 같은 띠(`cell_flow_object_common`).
                let common = crate::renderer::float_placement::cell_flow_object_common(control)?;
                if common.treat_as_char
                    || !common.flow_with_text
                    || !matches!(common.vert_rel_to, VertRelTo::Para)
                    || !matches!(
                        common.text_wrap,
                        TextWrap::Square | TextWrap::Tight | TextWrap::Through
                    )
                {
                    return None;
                }
                object_h = object_h.max(self.cell_non_inline_control_flow_height(common));
            }
        }
        if object_h <= 0.5 {
            return None;
        }
        // 앵커 문단 위 = 지금까지 쌓은 높이 − 이 문단의 앞 글줄 유닛들.
        let para_lines: f64 = units[..j]
            .iter()
            .rev()
            .take_while(|u| u.para_idx == unit.para_idx)
            .map(|u| u.height)
            .sum();
        Some((band_end, h - para_lines + object_h))
    }

    /// [hwpx-cowork] 2026-11-10: 여는 조각 맨 위에 미룬 어울림 개체 옆에 첫 글줄이 설 수 있으면 0,
    /// 없으면 글이 비켜 내려가는 높이(px). 개체 가로 자리는 칸 그릇 규칙(`nested_float_origin_x`),
    /// 옆 자리 판정은 본문·칸 흐름이 쓰는 같은 배제 틀(`LayoutFrame::carve`, 최소 폭·흐름 방향).
    /// [hwpx-cowork] 2026-11-10: 중첩 표의 혼합 조각·행 유닛(저장 쪽 경계 없는 것).
    pub(super) fn is_split_cell_table_band_unit(unit: &CellUnit) -> bool {
        (unit.mixed_nested_fragment || unit.nested_row.is_some())
            && !unit.hard_break_before
            && !unit.stored_frame_break_before
    }

    /// [hwpx-cowork] 2026-11-10: 문단의 유일한 중첩 표가 문단 기준·글과 함께 이동·글자처럼 아님이고 쪽 끝에서 나눌 자리가
    /// 없는 표(`split_cell_nested_table_is_atomic`)이면 (컨트롤 번호, 표).
    pub(crate) fn split_cell_atomic_flow_table(
        para: &Paragraph,
    ) -> Option<(usize, &crate::model::table::Table)> {
        Self::split_cell_single_flow_table(para)
            .filter(|(_, t)| Self::split_cell_nested_table_is_atomic(t))
    }

    /// [hwpx-cowork] 2026-11-10: 문단의 유일한 중첩 표가 문단 기준·글과 함께 이동·글자처럼 아님이면 (컨트롤 번호, 표).
    pub(crate) fn split_cell_single_flow_table(
        para: &Paragraph,
    ) -> Option<(usize, &crate::model::table::Table)> {
        let mut found = None;
        for (idx, control) in para.controls.iter().enumerate() {
            if let Control::Table(t) = control {
                if found.is_some() {
                    return None;
                }
                found = Some((idx, t.as_ref()));
            }
        }
        let (idx, t) = found?;
        let common = &t.common;
        (!common.treat_as_char
            && common.flow_with_text
            && matches!(common.vert_rel_to, VertRelTo::Para))
        .then_some((idx, t))
    }

    /// [hwpx-cowork] 2026-11-10: `band` 가 (미룬) 중첩 표 띠의 첫 유닛이면 (띠 끝, 여는 조각 높이 = 표 상자).
    /// 미룰지는 `split_cell_atomic_table_band_start` 가 정한다(나누지 못하는 표, 또는 윗변이 조각 끝 아래인 표).
    pub(super) fn split_cell_atomic_table_band(
        &self,
        cell: &crate::model::table::Cell,
        styles: &ResolvedStyleSet,
        units: &[CellUnit],
        band: usize,
    ) -> Option<(usize, f64)> {
        let unit = units.get(band)?;
        if !Self::is_split_cell_table_band_unit(unit) {
            return None;
        }
        let para = cell.paragraphs.get(unit.para_idx)?;
        let (_, nested) = Self::split_cell_single_flow_table(para)?;
        let mut end = band + 1;
        while end < units.len()
            && units[end].para_idx == unit.para_idx
            && Self::is_split_cell_table_band_unit(&units[end])
        {
            end += 1;
        }
        Some((end, self.calc_nested_table_height(nested, styles)))
    }

    /// [hwpx-cowork] 2026-11-10: 나뉜 칸에서 다음 조각으로 미룰 수 있는 나누지 못하는 중첩 표 띠의 시작이면
    /// (띠 끝, 표 바닥 = 앵커 문단 위 + 세로 오프셋 + 표 상자 px, `h` 와 같은 축).
    ///
    /// 한/글 2022 회귀 시험 splitCell 래퍼(1×1 표 안에 글자처럼 표 — 한 행·한 줄 칸이라 나눌 자리가 없음, 앵커 문단 55440):
    /// 가로 정렬·기준·오프셋, 세로 오프셋 −1000·2000·90000, 바깥 여백, 겹침, 배치(자리차지·어울림 ×4 흐름·글 앞·글 뒤)
    /// 모든 변형에서 표만 다음 조각 맨 위(140px)로 가고 앵커·뒤 두 줄은 앞 조각(55440·57420·59400), 다음 조각 글은 표 아래
    /// 6000 부터(다음 문단 31426). 그림·도형의 자리차지 띠 미룸과 같은 규칙이다(vendor/README «나뉜 칸에서도 개체만 다음 조각으로»).
    pub(super) fn split_cell_atomic_table_band_start(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        units: &[CellUnit],
        j: usize,
        h: f64,
        avail_height: f64,
    ) -> Option<(usize, f64)> {
        if matches!(table.page_break, crate::model::table::TablePageBreak::None)
            || self.profile.get().hwp5_stored_pagination_layout()
            || table.common.treat_as_char
        {
            return None;
        }
        let unit = units.get(j)?;
        let prev = units.get(j.checked_sub(1)?)?;
        if prev.para_idx != unit.para_idx
            || prev.vis_start >= prev.vis_end
            || prev.mixed_nested_fragment
            || prev.nested_row.is_some()
        {
            return None;
        }
        let (band_end, height) = self.split_cell_atomic_table_band(cell, styles, units, j)?;
        let (_, nested) = Self::split_cell_single_flow_table(cell.paragraphs.get(unit.para_idx)?)?;
        // 칸 오른쪽 끝 밖에서 시작하는 표는 띠가 없다(한/글 2022 splitCell 래퍼 h-offset-70000: 28299).
        if crate::renderer::float_placement::cell_float_starts_beyond_cell(&nested.common, cell.width) {
            return None;
        }
        let para_lines: f64 = units[..j]
            .iter()
            .rev()
            .take_while(|u| u.para_idx == unit.para_idx)
            .map(|u| u.height)
            .sum();
        let offset = hwpunit_to_px(
            crate::renderer::float_placement::topbottom_flow_vertical_offset_hu(&nested.common),
            self.dpi,
        );
        let table_top = h - para_lines + offset;
        // 나눌 수 있는 표도 윗변이 이 조각 끝 아래면(큰 세로 오프셋) 이 조각에 둘 조각이 없다 — 한/글 2022 splitCell
        // 2×2 표 v-offset 90000: 앵커 55440 앞 쪽, 표는 다음 쪽 맨 위 통째(136px), 다음 줄 6000(31426).
        // [hwpx-cowork] 2026-11-27 표 조각 원칙 6(HU 통일 — 노드 규칙 아님): 칸 안 중첩 표 윗변이 이 조각 안인가 — 남은 자리(칸 안 중첩 표, 표 조각 차례 4).
        if !Self::split_cell_nested_table_is_atomic(nested)
            && crate::renderer::typeset::table_piece::engine_hu_le(table_top, avail_height, self.dpi)
        {
            return None;
        }
        Some((band_end, table_top + height))
    }

    pub(super) fn split_cell_wrap_band_opening(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        units: &[CellUnit],
        band: usize,
        band_end: usize,
    ) -> f64 {
        let closing: f64 = units[band..band_end].iter().map(|u| u.height).sum();
        let Some(para) = cell.paragraphs.get(units[band].para_idx) else {
            return closing;
        };
        let mut objects = Vec::new();
        for u in &units[band..band_end] {
            let Some((first, last)) = u.non_inline_control_range else {
                continue;
            };
            for control in para.controls.get(first..=last).unwrap_or(&[]) {
                // [hwpx-cowork] 2026-11-10 b4: 어울림 수식도 같은 띠(`cell_flow_object_common`).
                let Some(common) = crate::renderer::float_placement::cell_flow_object_common(control)
                else {
                    continue;
                };
                // 미룬 개체는 조각 맨 위(세로 오프셋 버림) + 바깥 위 여백.
                objects.push((
                    common,
                    hwpunit_to_px(common.width as i32, self.dpi),
                    hwpunit_to_px(common.height as i32, self.dpi)
                        + hwpunit_to_px(i32::from(common.margin.top), self.dpi)
                        + hwpunit_to_px(i32::from(common.margin.bottom), self.dpi),
                    hwpunit_to_px(i32::from(common.margin.left), self.dpi),
                    hwpunit_to_px(i32::from(common.margin.right), self.dpi),
                ));
            }
        }
        let first_line_h = units
            .get(band_end)
            .map(|u| (u.height - u.following_line_advance).max(1.0))
            .unwrap_or(1.0);
        self.split_cell_flow_top_beside_objects(cell, table, styles, para, &objects, first_line_h)
            .unwrap_or(closing)
    }

    /// [hwpx-cowork] 2026-11-10: 칸 글 흐름 맨 위(y=0)에 놓인 개체들 옆에 높이 `line_h` 의 첫 글줄이 설 수 있으면 0,
    /// 없으면 글줄이 내려가는 y(px). 개체 가로 자리는 칸 그릇 규칙(`nested_float_origin_x`, 바깥 여백 포함),
    /// 옆 자리 판정은 본문·칸 흐름이 쓰는 같은 배제 틀(`LayoutFrame::carve` — 최소 폭 1440HU, 흐름 방향).
    /// `objects`: (속성, 폭, 바깥 위·아래 여백 포함 높이, 바깥 왼·오른 여백) px. 개체가 없거나 가로 자리를 못 정하면 `None`.
    pub(crate) fn split_cell_flow_top_beside_objects(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        para: &Paragraph,
        objects: &[(&CommonObjAttr, f64, f64, f64, f64)],
        line_h: f64,
    ) -> Option<f64> {
        use crate::renderer::layout_frame::{FrameExclusion, FrameExclusionPolicy, LayoutFrame};
        if objects.is_empty() {
            return None;
        }
        let (pad_left, pad_right, _, _) = self.resolve_cell_padding(cell, table);
        let cell_w = self
            .paragraph_frame_width_override(cell, table)
            .unwrap_or_else(|| {
                if cell.width < 0x8000_0000 {
                    hwpunit_to_px(cell.width as i32, self.dpi) * self.render_table_width_scale(table)
                } else {
                    0.0
                }
            });
        let inner_w =
            crate::renderer::composer::cell_inner_text_width(cell_w, pad_left, pad_right, self.dpi);
        let style = styles.para_styles.get(para.para_shape_id as usize);
        let frame = crate::renderer::float_placement::NestedFloatFrame {
            text_x: 0.0,
            text_w: inner_w,
            box_x: -pad_left,
            box_w: cell_w,
            para_margin_left: style.map(|s| s.margin_left).unwrap_or(0.0),
            para_margin_right: style.map(|s| s.margin_right).unwrap_or(0.0),
        };
        let hu = |px: f64| crate::renderer::px_to_hwpunit(px, self.dpi);
        let mut exclusions = Vec::new();
        for &(common, w, h, ml, mr) in objects {
            let x = crate::renderer::float_placement::nested_float_origin_x(
                common, w, ml, mr, &frame, self.dpi,
            )?;
            let policy = match common.text_flow {
                crate::model::shape::TextFlow::BothSides => FrameExclusionPolicy::BothSides,
                crate::model::shape::TextFlow::LargestOnly => FrameExclusionPolicy::LargestSide,
                crate::model::shape::TextFlow::LeftOnly => FrameExclusionPolicy::LeftSide,
                crate::model::shape::TextFlow::RightOnly => FrameExclusionPolicy::RightSide,
            };
            exclusions.push(FrameExclusion {
                horizontal: hu(x - ml)..hu(x + w + mr),
                vertical: 0..hu(h),
                policy,
            });
        }
        let left = hu(frame.para_margin_left);
        let right = hu((inner_w - frame.para_margin_right).max(frame.para_margin_left));
        let mut layout = LayoutFrame::new(left..right, 0, exclusions);
        layout.carve(hu(line_h.max(1.0)).max(1));
        Some(hwpunit_to_px(layout.top.max(0), self.dpi))
    }

    /// [hwpx-cowork] 2026-11-10: 나뉜 칸에서 앵커 첫 줄을 미는 중첩 표의 문단은 표를 쪼개지 않고 문단째 다음 조각으로.
    ///
    /// 한/글 2022 회귀 시험 splitCell 중첩 표(2×2, 문단 기준, 앵커 문단이 쪽 끝 55440, 칸 첫 조각 가용 61236HU):
    /// 세로 오프셋 0(음수는 0)인 자리차지 표와 옆 자리 없는 어울림 표(LEFT_ONLY·왼끝)는 앵커 문단째 다음 조각
    /// (재저장 줄: 앵커 6000, 뒤 7980 …, 표 상자 다음 쪽 136px, 다음 문단 37366 — 가로 정렬·기준·오프셋·바깥 여백
    /// 변형 모두 같다). 세로 오프셋 2000 이면 앵커 줄이 앞 쪽(55440)에 서고 표만 행 경계에서 나뉜다(0.9.0 행 나눔이
    /// 이미 같음 — 여기서 건드리지 않는다). 표가 앵커 첫 줄 위를 차지하므로 첫 줄이 다음 조각으로 가면 표도 그 문단과
    /// 함께 간다. 나누지 못하는 표(한 행에 한 줄 칸, 쪽 나눔 없음)는 대상이 아니다(한/글은 그림처럼 개체만 미룸 — 미구현).
    /// 문단이 이 조각 맨 위에서 시작했거나 새 조각에도 다 들지 않으면 종전 행 나눔을 둔다.
    pub(super) fn rewind_split_cell_line_pushing_nested_table(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        units: &[CellUnit],
        start: usize,
        fresh_height: f64,
        j: &mut usize,
        h: &mut f64,
    ) -> bool {
        let cut = *j;
        if matches!(table.page_break, TablePageBreak::None)
            || self.profile.get().hwp5_stored_pagination_layout()
            || table.common.treat_as_char
            || cut <= start
            || cut >= units.len()
            || units[cut - 1].para_idx != units[cut].para_idx
            || !fresh_height.is_finite()
        {
            return false;
        }
        let para_idx = units[cut].para_idx;
        let Some(para) = cell.paragraphs.get(para_idx) else {
            return false;
        };
        // [hwpx-cowork] 2026-12-22 ups093b: 글 없는 앵커(자리차지 표 하나)는 줄이 표 위 제자리에 남고(줄 자리·가로 조각 깎기 빈 앵커 특례) 표만 나뉜다 — 밀릴
        // 글줄이 없으므로 문단째 넘기지 않는다. 한/글 2022 issue6790(칸 문단 4, 저장 줄 13560 폭 0, 표 53336): 첫 조각 73824 로 쪽을 채움,
        // 종전 18960 에서 끊겨 한 쪽이 더 생겼다.
        if para.text.is_empty()
            && matches!(para.controls.as_slice(), [Control::Table(nested)]
                if nested.common.text_wrap == TextWrap::TopAndBottom)
        {
            return false;
        }
        let mut first = cut;
        while first > start && units[first - 1].para_idx == para_idx {
            first -= 1;
        }
        if first <= start {
            return false;
        }
        let mut end = cut;
        while end < units.len() && units[end].para_idx == para_idx {
            end += 1;
        }
        if !units[first..end]
            .iter()
            .any(|u| u.mixed_nested_fragment || u.nested_row.is_some())
        {
            return false;
        }
        let first_line_h = units[first..end]
            .iter()
            .find(|u| u.vis_start < u.vis_end && !u.mixed_nested_fragment && u.nested_row.is_none())
            .map_or(1.0, |u| (u.height - u.following_line_advance).max(1.0));
        let pushes = para.controls.iter().any(|control| match control {
            Control::Table(nested) => self.split_cell_nested_table_pushes_first_line(
                cell,
                table,
                styles,
                para,
                nested,
                first_line_h,
            ),
            _ => false,
        });
        if !pushes {
            return false;
        }
        let para_h: f64 = units[first..end].iter().map(|u| u.height).sum();
        // [hwpx-cowork] 2026-11-27 표 조각 원칙 6(HU 통일 — 노드 규칙 아님): 중첩 표가 민 문단이 새 쪽에 드는가 — 남은 자리(표 조각 차례 4).
        if !crate::renderer::typeset::table_piece::engine_hu_le(para_h, fresh_height, self.dpi) {
            return false;
        }
        *h = (*h - units[first..cut].iter().map(|u| u.height).sum::<f64>()).max(0.0);
        *j = first;
        true
    }

    /// [hwpx-cowork] 2026-11-10: 칸 안 문단 기준 중첩 표가 앵커 문단 첫 줄 위를 차지하는가(세로 오프셋 0 의 자리차지,
    /// 또는 옆 자리 없는 어울림) — 나눌 수 있는 표만(`split_cell_nested_table_is_atomic` 아님).
    pub(crate) fn split_cell_nested_table_pushes_first_line(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        para: &Paragraph,
        nested: &crate::model::table::Table,
        first_line_h: f64,
    ) -> bool {
        let common = &nested.common;
        if common.treat_as_char
            || !common.flow_with_text
            || !matches!(common.vert_rel_to, VertRelTo::Para)
            || Self::split_cell_nested_table_is_atomic(nested)
            || crate::renderer::float_placement::topbottom_flow_vertical_offset_hu(common) > 0
            // 칸 오른쪽 끝 밖에서 시작하는 표는 칸 글 흐름에 자리를 주지 않는다 `cell_float_starts_beyond_cell`,
            // 한/글 2022 splitCell tbl h-offset-70000: 다음 문단 28299 = 개체 없는 칸).
            || crate::renderer::float_placement::cell_float_starts_beyond_cell(common, cell.width)
        {
            return false;
        }
        match common.text_wrap {
            TextWrap::TopAndBottom => true,
            TextWrap::Square | TextWrap::Tight | TextWrap::Through => {
                let px = |v: i16| hwpunit_to_px(i32::from(v), self.dpi);
                let object = (
                    common,
                    hwpunit_to_px(common.width as i32, self.dpi),
                    hwpunit_to_px(common.height as i32, self.dpi)
                        + px(nested.outer_margin_top)
                        + px(nested.outer_margin_bottom),
                    px(nested.outer_margin_left),
                    px(nested.outer_margin_right),
                );
                self.split_cell_flow_top_beside_objects(
                    cell,
                    table,
                    styles,
                    para,
                    &[object],
                    first_line_h,
                )
                .is_some_and(|top| top > 0.5)
            }
            _ => false,
        }
    }

    /// [hwpx-cowork] 2026-11-10: 칸 글 흐름 몫이 없는 중첩 표 — 칸을 벗어나 쪽 좌표에 놓이는 쪽·종이 기준 표,
    /// 그리고 나눌 수 있는 글 앞/글 뒤 표(온전한 칸의 `nested_table_flow_advance` 와 같은 규칙). 나누지 못하는 글 앞/뒤
    /// 표(래퍼)는 나뉜 칸 쪽 끝에서 다음 조각으로 통째로 가고 그 아래로 글을 민다(한/글 2022 splitCell 래퍼
    /// BEHIND·IN_FRONT 31426)이므로 흐름 표로 남긴다(`split_cell_atomic_table_band_start`).
    /// 한/글 2022 splitCell 2×2 표 BEHIND·IN_FRONT: 표는 앵커 자리(928px, 칸 끝에서 잘림), 다음 문단 28299 = 개체 없는 칸.
    /// [hwpx-cowork] 2026-11-27 R8C-16: 나뉜 칸에서 칸 흐름 몫이 없는 중첩 표 — `split_cell_nested_table_is_flowless` 에 더해 옆에 글이
    /// 흐를 자리가 남는 문단 기준 어울림(Square·Tight·Through) 표(`!list_object_blocks_lines`). 한/글 2022 값(regression-20261103
    /// splitCell tbl wrap SQUARE·TIGHT·THROUGH × BOTH·LARGEST·RIGHT, A-277412be06ee 기록): 표는 앵커 쪽 앵커 줄(55440)에 놓이고 조각
    /// 끝에서 잘리며(기록 높이 5594 < 6000 — 다음 쪽으로 잇지 않음), 앵커·뒤 줄은 표 옆(폭 29432), 다음 쪽 글은 전폭·밀리지 않음(28299 =
    /// 개체 없는 칸). 옆 자리 없는 LEFT_ONLY(왼쪽 표)는 종전대로(표가 다음 쪽 위, 글은 그 아래 — 같은 한/글 기록).
    pub(crate) fn split_cell_nested_table_is_flowless_in(
        nested: &crate::model::table::Table,
        cell_inner_width_hu: i64,
    ) -> bool {
        let common = &nested.common;
        Self::split_cell_nested_table_is_flowless(nested)
            || (!common.treat_as_char
                && common.flow_with_text
                && matches!(common.vert_rel_to, VertRelTo::Para)
                && matches!(common.text_wrap, TextWrap::Square | TextWrap::Tight | TextWrap::Through)
                && cell_inner_width_hu > 0
                && !crate::renderer::float_placement::list_object_blocks_lines(common, cell_inner_width_hu))
    }

    /// [hwpx-cowork] 2026-12-22: 나뉜 칸의 옆 자리 판정에 쓰는 폭. 칸의 내용이 어울림 표 하나뿐이면(글 없는 한 문단) 옆에 흐를 글이 없고 그 표가 곧 칸의
    /// 흐름이다 — 0(옆 자리 없음)을 주어 자리차지 표처럼 쪽을 넘겨 잇는다. 한/글 2022 issue8060 문단 631(칸 안 폭 46604, 안쪽 표 44790 어울림):
    /// 바깥 표 66758 + 18666 = 안쪽 표 전체. 종전 유닛에서 빠져 뒤 7줄을 용지 밖에 그렸다.
    pub(crate) fn split_cell_side_lane_width_hu(
        cell: &crate::model::table::Cell,
        inner_width_hu: i64,
    ) -> i64 {
        let table_is_whole_content = matches!(cell.paragraphs.as_slice(), [only]
            if only.text.trim().is_empty()
                && matches!(only.controls.as_slice(), [Control::Table(_)]));
        if table_is_whole_content {
            0
        } else {
            inner_width_hu
        }
    }

    pub(crate) fn split_cell_nested_table_is_flowless(nested: &crate::model::table::Table) -> bool {
        let common = &nested.common;
        crate::renderer::float_placement::nested_float_escapes_to_page(common)
            || (!common.treat_as_char
                && matches!(common.text_wrap, TextWrap::BehindText | TextWrap::InFrontOfText)
                && !Self::split_cell_nested_table_is_atomic(nested))
    }

    /// [hwpx-cowork] 2026-11-10: 쪽 끝에서 나눌 자리가 없는 중첩 표 — 쪽 나눔 없음(HWPX NONE), 또는 한 행인데
    /// 행 경계에서만 나누거나(HWPX TABLE) 모든 칸이 한 줄뿐(HWPX CELL 도 줄 경계가 없음).
    pub(crate) fn split_cell_nested_table_is_atomic(nested: &crate::model::table::Table) -> bool {
        match nested.layout_page_break() {
            TablePageBreak::None => true,
            TablePageBreak::CellBreak => nested.row_count <= 1,
            TablePageBreak::RowBreak => {
                nested.row_count <= 1
                    && nested.cells.iter().all(|c| {
                        c.paragraphs.len() <= 1
                            && c.paragraphs
                                .iter()
                                .all(|p| p.line_segs.len() <= 1 && !p.text.contains(['\r', '\n']))
                    })
            }
        }
    }

    #[track_caller]
    pub(crate) fn advance_row_cut(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        start_cut: &[usize],
        avail_height: f64,
        styles: &ResolvedStyleSet,
    ) -> RowCutResult {
        let issue2424_started = issue2424_profile_enabled().then(std::time::Instant::now);
        let result = self.advance_row_cut_inner(
            table,
            row,
            start_cut,
            avail_height,
            styles,
            row_physical_band::RowCutCapacity::Content,
        );
        if let Some(started) = issue2424_started {
            use std::sync::atomic::Ordering::Relaxed;
            ISSUE2424_ADVANCE_ROW_CUT_CALLS.fetch_add(1, Relaxed);
            ISSUE2424_ADVANCE_ROW_CUT_NANOS.fetch_add(started.elapsed().as_nanos() as u64, Relaxed);
        }
        result
    }

    /// Return the complete source-owned frame beginning at `start_cut` when it
    /// ends at an explicit stored vpos-frame reset.  Unlike a numeric overflow
    /// allowance, this exposes the exact CellUnit boundary that the source
    /// recorded for the current physical fragment.
    /// 현재 이어받기 시작이 저장된 프레임의 시작과 같은 유닛 경계인지 확인한다.
    /// 앞 조각이 저장 프레임 중간에서 용량 때문에 잘렸다면 이후 저장 재시작은
    /// 현재 물리 쪽의 끝을 뜻하지 않는다. 이미 끝난 셀은 판정에서 제외한다.
    pub(crate) fn row_start_owns_stored_frame(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        start_cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> bool {
        if start_cut.is_empty() {
            return true;
        }
        let mut cells: Vec<_> = self.cells_starting_on_row(table, row).filter(|cell| cell.row_span == 1)
            .collect();
        cells.sort_by_key(|cell| cell.col);
        if cells.len() != start_cut.len() {
            return false;
        }
        cells.iter().zip(start_cut).all(|(cell, &start)| {
            let units = self.cell_units(cell, table, styles);
            start == 0
                || start == units.len()
                || units
                    .get(start)
                    .is_some_and(|unit| unit.stored_frame_break_before)
        })
    }

    pub(crate) fn stored_frame_cut_for_row(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        start_cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> Option<RowCutResult> {
        let mut row_cells: Vec<&crate::model::table::Cell> = self.cells_starting_on_row(table, row).filter(|cell| cell.row_span == 1)
            .collect();
        row_cells.sort_by_key(|cell| cell.col);
        if row_cells.is_empty() {
            return None;
        }

        // Do not use `advance_row_cut(f64::MAX)` here.  Its normal orphan
        // protection may intentionally rewind a unit *before* the stored
        // boundary, which is correct for a capacity cut but not when asking
        // for the source frame itself.
        let frame_height = row_cells
            .iter()
            .enumerate()
            .filter_map(|(cell_idx, cell)| {
                let units = self.cell_units(cell, table, styles);
                let start = start_cut
                    .get(cell_idx)
                    .copied()
                    .unwrap_or(0)
                    .min(units.len());
                units
                    .iter()
                    .enumerate()
                    .skip(start + 1)
                    .find(|(_, unit)| unit.stored_frame_break_before)
                    .map(|(end, _)| {
                        units[start..end]
                            .iter()
                            .map(|unit| unit.height)
                            .sum::<f64>()
                    })
            })
            .filter(|height| *height > 0.5)
            .reduce(f64::min)?;

        let mut end_cut = Vec::with_capacity(row_cells.len());
        let mut consumed_height = 0.0f64;
        let mut fully_consumed = true;
        for (cell_idx, cell) in row_cells.iter().enumerate() {
            let units = self.cell_units(cell, table, styles);
            let start = start_cut
                .get(cell_idx)
                .copied()
                .unwrap_or(0)
                .min(units.len());
            let mut end = start;
            let mut height = 0.0f64;
            while end < units.len()
                && (end == start || !units[end].stored_frame_break_before)
                && (height <= 0.5 || height + units[end].height <= frame_height + 0.5)
            {
                height += units[end].height;
                end += 1;
            }
            fully_consumed &= end == units.len();
            consumed_height = consumed_height.max(height);
            end_cut.push(end);
        }

        (!fully_consumed && consumed_height > 0.5).then_some(RowCutResult {
            end_cut,
            hit_hard_break: true,
            fully_consumed,
            consumed_height,
            physical_height: None,
        })
    }

    /// Extend an existing row cut to the end of the omitted source paragraph.
    ///
    /// This is deliberately narrower than a row-height allowance: it only
    /// consumes the visible paragraph already selected by the normal cut and
    /// never crosses a stored frame reset.  Callers use it for a terminal
    /// response followed by a source-empty spacer, where moving a short
    /// paragraph suffix alone would otherwise create a tail-only fragment.
    pub(crate) fn paragraph_tail_cut_for_row(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        start_cut: &[usize],
        base_end_cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> Option<RowCutResult> {
        let mut row_cells: Vec<&crate::model::table::Cell> = self.cells_starting_on_row(table, row).filter(|cell| cell.row_span == 1)
            .collect();
        row_cells.sort_by_key(|cell| cell.col);
        if row_cells.is_empty() {
            return None;
        }

        let mut end_cut = Vec::with_capacity(row_cells.len());
        let mut consumed_height = 0.0f64;
        let mut fully_consumed = true;
        let mut extended = false;
        for (cell_idx, cell) in row_cells.iter().enumerate() {
            let units = self.cell_units(cell, table, styles);
            let start = start_cut
                .get(cell_idx)
                .copied()
                .unwrap_or(0)
                .min(units.len());
            let mut end = base_end_cut
                .get(cell_idx)
                .copied()
                .unwrap_or(start)
                .clamp(start, units.len());
            if let Some(first_omitted) = units.get(end) {
                if !first_omitted.empty_spacer
                    && first_omitted.vis_start < first_omitted.vis_end
                    && !first_omitted.stored_frame_break_before
                {
                    let para_idx = first_omitted.para_idx;
                    while let Some(unit) = units.get(end) {
                        if unit.para_idx != para_idx || unit.stored_frame_break_before {
                            break;
                        }
                        end += 1;
                    }
                    extended |= end > base_end_cut.get(cell_idx).copied().unwrap_or(start);
                }
            }
            fully_consumed &= end == units.len();
            consumed_height =
                consumed_height.max(units[start..end].iter().map(|unit| unit.height).sum());
            end_cut.push(end);
        }

        extended.then_some(RowCutResult {
            end_cut,
            hit_hard_break: false,
            fully_consumed,
            consumed_height,
            physical_height: None,
        })
    }

    /// 그림을 수용하지 않는 첫 행의 빈 물리 조각과 다음 조각의 요구 높이.
    /// 공백 host 줄을 소비한 뒤 parallel picture owner가 남은 컷은 셀의
    /// 선언 최소 공간을 보존한다. 그림 높이는 다음 컷의 같은 유닛으로 예약한다.
    pub(crate) fn parallel_picture_row_opening_height(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        start_cut: &[usize],
        end_cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> Option<f64> {
        if !start_cut.is_empty() || end_cut.is_empty() {
            return None;
        }
        let mut cells: Vec<_> = self.cells_starting_on_row(table, row).filter(|cell| cell.row_span == 1)
            .collect();
        cells.sort_by_key(|cell| cell.col);
        let mut deferred_band = false;
        let mut opening_height = 0.0f64;
        for (index, cell) in cells.iter().enumerate() {
            let units = self.cell_units(cell, table, styles);
            let end = *end_cut.get(index)?;
            if end > units.len() || cell.height > i32::MAX as u32 {
                return None;
            }
            if end < units.len() {
                let [host, band] = units.as_slice() else {
                    return None;
                };
                let para = cell.paragraphs.get(host.para_idx)?;
                if end != 1
                    || host.vis_start != 0
                    || host.vis_end != 1
                    || host.non_inline_control_range.is_some()
                    || band.para_idx != host.para_idx
                    || band.non_inline_control_range
                        != Some((0, para.controls.len().checked_sub(1)?))
                    || !para.text.trim().is_empty()
                    || self
                        .paragraph_parallel_other_non_inline_flow_band_height(&para.controls)
                        .is_none()
                {
                    return None;
                }
                deferred_band = true;
            }
            opening_height = opening_height
                .max(hwpunit_to_px(cell.height as i32, self.dpi))
                .max(self.cell_cut_visible_height(cell, table, styles, 0, end));
        }
        (deferred_band && opening_height > 0.0).then_some(opening_height)
    }

    /// 그림을 수용하지 않는 첫 행의 빈 물리 조각과 다음 조각의 요구 높이.
    /// 저장 셀 높이는 내용 높이가 아니라 여러 물리 조각에 걸친 최소 공간이다.
    /// 다음 저장 문단의 되감긴 원점이 잔여 행·캡션·바깥 여백을 정확히 닫을 때만
    /// 내용 유닛을 소비하지 않는 시작 조각을 인정한다. 수용 예산은 호출자가 확인한다.
    pub(crate) fn saved_picture_row_empty_opening_frame(
        &self,
        host: &Paragraph,
        successor: &Paragraph,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> Option<crate::renderer::float_placement::StoredEmptyOpeningRowFrame> {
        use crate::model::paragraph::LineSeg;
        use crate::model::shape::{HorzRelTo, TextWrap, VertAlign, VertRelTo};
        use crate::model::table::TablePageBreak;
        let profile = self.profile.get();
        let valid_source = |para: &Paragraph| {
            !para.stored_text_partition_is_dirty()
                && !para.line_segs.is_empty()
                && para.line_segs.iter().all(|line| {
                    line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
                })
        };
        if !(profile.hwpx_stored_layout() || profile.hwp5_stored_pagination_layout())
            || profile.session_edited()
            || self
                .render_normalization
                .borrow()
                .table_text_reflowed(table)
            || !valid_source(host)
            || !valid_source(successor)
            || !crate::renderer::float_placement::object_only_saved_table_anchor(host, table)
            || !table.common.flow_with_text
            || table.common.vert_rel_to != VertRelTo::Para
            || !matches!(table.common.layout_vert_align(), VertAlign::Top | VertAlign::Inside)
            || table.common.horz_rel_to != HorzRelTo::Column
            || table.layout_page_break() != TablePageBreak::RowBreak
            // [hwpx-cowork] 2026-12-22 ups093: 행 수는 묻지 않는다. 한/글 2022 는 첫 칸의 앵커 줄만 들어가면 첫 조각을 쪽 끝까지
            // 비워 그리고 그림은 다음 조각 맨 위에 둔다 — 설명 행이 없는 1행 표도 같다(간장 보고서 문단 344: 18257 + 30123,
            // HACCP 보고서 문단 663·684: 3858 + 37893, 7265 + 32262). 아래 저장 원점 등식이 자리를 확인한다.
            || table.row_count == 0
            || table.col_count != 1
            || table.cells.len() != usize::from(table.row_count)
            || table.cell_spacing != 0
            || table.common.height == 0
            || table.common.height > i32::MAX as u32
            || table.cells.iter().any(|cell| {
                cell.row_span != 1
                    || cell.col_span != 1
                    || cell.col != 0
                    || cell.paragraphs.iter().any(|para| !valid_source(para))
            })
        {
            return None;
        }
        let first = table.cells.iter().find(|cell| cell.row == 0)?;
        let [picture_para] = first.paragraphs.as_slice() else {
            return None;
        };
        let [Control::Picture(picture)] = picture_para.controls.as_slice() else {
            return None;
        };
        if !picture_para.text.trim().is_empty()
            || !picture.common.flow_with_text
            || picture.common.vert_rel_to != VertRelTo::Para
            || picture.common.treat_as_char
            || picture.common.text_wrap != TextWrap::TopAndBottom
            || first.height == 0
            || first.height > i32::MAX as u32
            || table.cells.iter().filter(|cell| cell.row > 0).any(|cell| {
                !cell
                    .paragraphs
                    .iter()
                    .any(|para| !para.text.trim().is_empty())
                    || cell.paragraphs.iter().any(|para| {
                        para.controls.iter().any(|control| {
                            !matches!(control, Control::Footnote(_) | Control::Endnote(_))
                        })
                    })
            })
        {
            return None;
        }
        let source_start = host.line_segs.first()?.vertical_pos;
        let source_end = successor.line_segs.first()?.vertical_pos;
        if source_end <= 0 || source_end >= source_start {
            return None;
        }
        let opening_height = hwpunit_to_px(table.common.height as i32, self.dpi);
        // 비어 있지 않은 0 컷은 선언 높이를 재사용하지 않고 모든 실제 내용과 패딩을 잰다.
        let content_minimum = self.row_cut_content_height(table, 0, &[0], &[], styles);
        if opening_height >= content_minimum || content_minimum <= 0.0 {
            return None;
        }
        let continuation_height =
            (hwpunit_to_px(first.height as i32, self.dpi) - opening_height).max(content_minimum);
        let terminal_frame = continuation_height
            + (1..usize::from(table.row_count))
                .map(|row| self.row_cut_content_height(table, row, &[], &[], styles))
                .sum::<f64>()
            + hwpunit_to_px(
                i32::from(table.outer_margin_top) + i32::from(table.outer_margin_bottom),
                self.dpi,
            );
        // 원본 HU 사다리의 반올림만 허용한다. 기준 PDF 점수나 임의 픽셀 허용치가 아니다.
        if (terminal_frame * 7200.0 / self.dpi).round() != f64::from(source_end) {
            return None;
        }
        Some(
            crate::renderer::float_placement::StoredEmptyOpeningRowFrame {
                opening_height,
                continuation_height,
            },
        )
    }

    /// 저장된 다행 시작 프레임은 일반 문단 재시작에서 소비한 텍스트 유닛과
    /// 별도로 물리 공간을 소유한다. 페이지 분할과 배치는 같은 원본 프레임을
    /// 조회하며, 실제 수용 예산은 호출자가 확인한다.
    pub(crate) fn saved_multirow_opening_frame_height(
        &self,
        table: &crate::model::table::Table,
        start_row: usize,
        end_row: usize,
        start_cut: &[usize],
        end_cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> Option<f64> {
        let profile = self.profile.get();
        let two_line_source_cut = end_row.checked_sub(1).is_some_and(|row| {
            let count = table
                .cells
                .iter()
                .filter(|cell| usize::from(cell.row) == row)
                .count();
            !end_cut.is_empty()
                && end_cut.len() == count
                && end_cut.iter().all(|&cut| cut == 1)
                && self.native_saved_two_line_row_frame(table, row, styles)
        });
        if !(profile.hwpx_stored_layout() || profile.hwp5_stored_pagination_layout())
            || profile.session_edited()
            || self
                .render_normalization
                .borrow()
                .table_text_reflowed(table)
            || table.common.treat_as_char
            || !matches!(
                table.common.text_wrap,
                crate::model::shape::TextWrap::TopAndBottom
            )
            || !matches!(
                table.layout_page_break(),
                crate::model::table::TablePageBreak::RowBreak
            )
            || start_row != 0
            || !start_cut.is_empty()
            || end_cut.is_empty()
            || end_row == 0
            // [hwpx-cowork] A one-row, multi-cell saved table also owns a
            // finite opening frame when its unchanged source cut proves the
            // page reset below. Hancom M01/M07/M13 records 58335 HU there;
            // rebuilding only the consumed ink drops its alignment slack.
            // Keep the separate single-cell contract and all reset/dirty gates.
            || (table.row_count <= 1 && !(table.row_count == 1 && table.cells.len() > 1))
            // 종료 컷보다 앞에서 완결된 제목 병합은 이어받는 행의 소유를 바꾸지 않는다.
            || (!two_line_source_cut && table.cells.iter().any(|cell| {
                if cell.row_span <= 1
                    || cell.row as usize >= end_row
                    || cell.row as usize + cell.row_span as usize <= end_row.saturating_sub(1)
                {
                    return false;
                }
                // 경계를 가로지르는 라벨도 모든 원본 내용이 첫 프레임 안에
                // 완결되면 다음 조각의 내용 컷을 소유하지 않는다.
                let rows = self.indexed_raw_row_heights(table);
                let before = rows.iter().take(cell.row as usize)
                    .map(|height| hwpunit_to_px(*height as i32, self.dpi)).sum::<f64>()
                    + hwpunit_to_px(table.cell_spacing as i32, self.dpi) * f64::from(cell.row);
                let units = self.cell_units(cell, table, styles);
                let (_, _, top, bottom) = self.resolve_cell_padding(cell, table);
                // 컷 행에서 시작한 병합도 선언이 원본 행합과 같고 라벨이
                // 첫 프레임 안에 완결되면 이후 내용 컷의 소유를 바꾸지 않는다.
                let span_end = cell.row as usize + cell.row_span as usize;
                let opening_span_disagrees = cell.row as usize == end_row.saturating_sub(1)
                    && (span_end > rows.len()
                        || rows.iter().skip(cell.row as usize).take(cell.row_span as usize)
                            .map(|height| u64::from(*height)).sum::<u64>() != u64::from(cell.height));
                cell.row as usize > end_row.saturating_sub(1)
                    || opening_span_disagrees
                    || cell.paragraphs.iter().any(|para| !para.controls.is_empty()
                        || para.stored_text_partition_is_dirty()
                        || para.line_segs.is_empty()
                        || para.line_segs.iter().any(|line| line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0))
                    || units.iter().any(|unit| unit.page_frame_reset_before)
                    || before + units.iter().map(|unit| unit.height).sum::<f64>() + top + bottom
                        > hwpunit_to_px(table.common.height as i32, self.dpi)
            }))
            || table.cells.iter().any(|cell| cell.dirty_flag || cell.paragraphs.iter().any(|p|
                p.stored_text_partition_is_dirty() || p.cell_format_vpos_dirty))
            || table.common.height == 0
            || table.common.height > i32::MAX as u32
            || (!two_line_source_cut && !(self.row_cut_ends_at_plain_text_saved_reset(
                table,
                end_row - 1,
                start_cut,
                end_cut,
                styles,
            ) || self.row_cut_ends_at_native_saved_page_frame(
                table, end_row - 1, start_cut, end_cut, styles,
            ) || self.row_cut_starts_intra_paragraph_stored_frame(
                table, end_row - 1, end_cut, styles,
            )))
        {
            return None;
        }
        Some(hwpunit_to_px(table.common.height as i32, self.dpi))
    }

    /// 병합 블록의 저장 쪽 경계에서 첫 물리 상자와 내용 컷을 연결한다.
    /// 걸침 라벨이 모두 앞쪽 소유이고, 단일 행의 원본 텍스트가 새 쪽에서
    /// 재개하며, 뒤 행들이 아직 소비되지 않은 경우에만 선언 프레임을 쓴다.
    pub(crate) fn saved_block_reset_opening_frame_height(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> Option<f64> {
        let diag = std::env::var("RHWP_DIAG_BLKCUT").is_ok();
        if diag {
            eprintln!("DIAG_OPENFRAME enter height={} row={} cut={:?}", table.common.height, row, cut);
        }
        // 컨테이너가 아니라 아래 원본 행·걸침 선언·저장 재시작이 물리
        // 프레임을 증명한다. Native HWP5도 같은 저장 계약을 소비한다.
        if !(self.profile.get().hwpx_stored_layout()
            || self.profile.get().hwp5_stored_pagination_layout())
            || self.profile.get().session_edited()
            || self
                .render_normalization
                .borrow()
                .table_text_reflowed(table)
            || table.common.treat_as_char
            || table.common.height == 0
            || table.common.height > i32::MAX as u32
            || table.cell_spacing != 0
            || !matches!(
                table.layout_page_break(),
                crate::model::table::TablePageBreak::RowBreak
            )
            || table.common.text_wrap != crate::model::shape::TextWrap::TopAndBottom
        {
            if diag { eprintln!("DIAG_OPENFRAME reject policy stored={} edited={} reflow={} tac={} spacing={} break={:?} wrap={:?}", self.profile.get().hwpx_stored_layout(), self.profile.get().session_edited(), self.render_normalization.borrow().table_text_reflowed(table), table.common.treat_as_char, table.cell_spacing, table.page_break, table.common.text_wrap); }
            return None;
        }
        let block = super::super::table_partial::rowspan_block_range(table, row);
        if block.0 != row || block.1 <= row + 1 {
            if diag { eprintln!("DIAG_OPENFRAME reject block={:?}", block); }
            return None;
        }
        let mut cells = Self::row_block_cells(table, block.0, block.1);
        cells.sort_by_key(|cell| (cell.row, cell.col));
        if cells.len() != cut.len() {
            if diag { eprintln!("DIAG_OPENFRAME reject cells={} cut={}", cells.len(), cut.len()); }
            return None;
        }
        let raw = self.indexed_raw_row_heights(table);
        if raw
            .iter()
            .any(|height| *height == 0 || *height > i32::MAX as u32)
        {
            if diag { eprintln!("DIAG_OPENFRAME reject raw={:?}", raw); }
            return None;
        }
        let before = raw
            .iter()
            .take(row)
            .map(|h| hwpunit_to_px(*h as i32, self.dpi))
            .sum::<f64>();
        let frame = hwpunit_to_px(table.common.height as i32, self.dpi);
        let first = frame - before;
        if diag { eprintln!("DIAG_OPENFRAME frame={frame} before={before} first={first} raw={raw:?}"); }
        if first <= 0.0 || first >= hwpunit_to_px(*raw.get(row)? as i32, self.dpi) {
            if diag { eprintln!("DIAG_OPENFRAME reject band"); }
            return None;
        }
        if self.row_block_cut_ends_at_shared_zero_origin_frame(table, block, &[], cut, styles) {
            let fits = cells.iter().zip(cut).all(|(cell, &end)| {
                end == 0 || self.cell_cut_visible_height(cell, table, styles, 0, end) <= first + 0.5
            });
            return fits.then_some(frame);
        }
        let mut reset = false;
        let mut spanning = false;
        for (cell, &end) in cells.into_iter().zip(cut) {
            if cell.paragraphs.iter().any(|p| {
                p.stored_text_partition_is_dirty()
                    // [hwpx-cowork] A single-column definition has no ink,
                    // advance, or internal width change. Hancom table46 keeps
                    // this marker inside the saved MSU cell opening frame.
                    || p.controls.iter().any(|control| !matches!(control,
                        Control::ColumnDef(columns) if columns.column_count == 1))
                    || p.line_segs.is_empty()
                    || p.line_segs.iter().any(|line| {
                        line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
                            != 0
                    })
            }) {
                if diag { eprintln!("DIAG_OPENFRAME reject source r={} c={}", cell.row, cell.col); }
                return None;
            }
            let units = self.cell_units(cell, table, styles);
            if diag { eprintln!("DIAG_OPENFRAME cell r={} c={} span={} end={} len={}", cell.row, cell.col, cell.row_span, end, units.len()); }
            if cell.row as usize > row {
                if end != 0 {
                    return None;
                }
                continue;
            }
            if end == 0 || end > units.len() {
                return None;
            }
            let mut demand = self.cell_cut_visible_height(cell, table, styles, 0, end);
            if let (Some(closing), Some(next)) = (units.get(end - 1), units.get(end)) {
                if next.para_idx > closing.para_idx
                    && next.vis_start == 0
                    && cell
                        .paragraphs
                        .get(next.para_idx)?
                        .line_segs
                        .first()?
                        .vertical_pos
                        == 0
                {
                    let line = cell
                        .paragraphs
                        .get(closing.para_idx)?
                        .line_segs
                        .get(closing.vis_end.checked_sub(1)?)?;
                    let already_trimmed = self
                        .native_saved_reset_cut_trailing_trim(table, cell, &units, 0, end, styles);
                    demand -=
                        (hwpunit_to_px(line.line_spacing, self.dpi) - already_trimmed).max(0.0);
                }
            }
            if demand > first + 0.5 {
                if diag { eprintln!("DIAG_OPENFRAME reject demand={demand}"); }
                return None;
            }
            if cell.row_span > 1 {
                let raw_span: u64 = raw
                    .iter()
                    .skip(row)
                    .take(cell.row_span as usize)
                    .map(|h| u64::from(*h))
                    .sum();
                if end != units.len() || raw_span != u64::from(cell.height) {
                    if diag { eprintln!("DIAG_OPENFRAME reject span raw={raw_span} declared={}", cell.height); }
                    return None;
                }
                spanning = true;
            } else {
                // A shorter sibling may finish inside this physical frame.
                // It does not need an invented next-frame unit and is not a
                // reset witness: another unfinished cell must prove the reset.
                if end == units.len() {
                    continue;
                }
                let previous = units.get(end.checked_sub(1)?)?;
                let next = units.get(end)?;
                if next.para_idx <= previous.para_idx
                    || next.vis_start != 0
                    || cell
                        .paragraphs
                        .get(next.para_idx)?
                        .line_segs
                        .first()?
                        .vertical_pos
                        != 0
                    || cell
                        .paragraphs
                        .get(previous.para_idx)?
                        .line_segs
                        .get(previous.vis_end.checked_sub(1)?)?
                        .vertical_pos
                        <= 0
                {
                    if diag { eprintln!("DIAG_OPENFRAME reject reset"); }
                    return None;
                }
                reset = true;
            }
        }
        if diag { eprintln!("DIAG_OPENFRAME result reset={reset} spanning={spanning}"); }
        (reset && spanning).then_some(frame)
    }

    /// 선언 첫 프레임이 마지막 줄간격까지 포함한 온전한 prefix를 소유하는지 확인한다.
    /// 물리 간격 소비와 첫 조각의 정렬이 같은 원본 증거를 사용한다.
    pub(crate) fn saved_single_cell_full_prefix_frame_height(
        &self,
        table: &crate::model::table::Table,
        start_cut: &[usize],
        end_cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> Option<f64> {
        if !self.profile.get().hwpx_stored_layout()
            || self.profile.get().session_edited()
            || table.common.treat_as_char
            || table.row_count != 1
            || table.col_count != 1
            || table.cells.len() != 1
            || !start_cut.is_empty()
            || end_cut.len() != 1
            || !matches!(
                table.layout_page_break(),
                crate::model::table::TablePageBreak::RowBreak
            )
            || !self.row_cut_ends_at_plain_text_saved_reset(table, 0, start_cut, end_cut, styles)
            || table.common.height == 0
            || table.common.height > i32::MAX as u32
        {
            return None;
        }
        let cell = &table.cells[0];
        let units = self.cell_units(cell, table, styles);
        let end = end_cut[0];
        let prefix = units.get(..end)?;
        let closing = prefix.last()?;
        let next = units.get(end)?;
        let closing_para = cell.paragraphs.get(closing.para_idx)?;
        let next_para = cell.paragraphs.get(next.para_idx)?;
        if closing.para_idx + 1 != next.para_idx
            || closing.vis_end != closing_para.line_segs.len()
            || next.vis_start != 0
            || closing_para.line_segs.last()?.vertical_pos <= 0
            || next_para.line_segs.first()?.vertical_pos != 0
            || next_para.stored_text_partition_is_dirty()
        {
            return None;
        }
        if prefix.iter().any(|unit| {
            cell.paragraphs.get(unit.para_idx).is_none_or(|para| {
                !para.controls.is_empty()
                    || para.stored_text_partition_is_dirty()
                    || para.line_segs.iter().any(|line| {
                        line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
                            != 0
                    })
            })
        }) {
            return None;
        }
        let (_, _, top, bottom) = self.resolve_cell_padding(cell, table);
        let full_prefix = prefix.iter().map(|unit| unit.height).sum::<f64>() + top + bottom;
        let declared = hwpunit_to_px(table.common.height as i32, self.dpi);
        ((declared - full_prefix).abs() <= 0.5).then_some(declared)
    }

    /// Aligned source owners in a multi-row table share a declared minimum
    /// physical height across continuation fragments, just as a standalone cell.
    /// Return no frame for edited/projected content or rows with competing owners.
    pub(crate) fn stored_full_width_row_declared_height(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        styles: &ResolvedStyleSet,
        body_height: f64,
    ) -> Option<f64> {
        if !body_height.is_finite() || body_height <= 0.0 {
            return None;
        }
        let height = self.stored_full_width_row_source_height(table, row, styles)?;
        (height > body_height
            || self.stored_minimum_row_has_text_frame_boundary(table, row, styles))
        .then_some(height)
    }

    /// A HWPX CELL (IR RowBreak) stream can reset inside one owning row. The row's
    /// declared box is independent of how many content units each page accepts.
    /// Native RowBreak authentication keeps its existing object-frame contract.
    pub(super) fn stored_minimum_row_has_text_frame_boundary(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        styles: &ResolvedStyleSet,
    ) -> bool {
        self.native_stored_row_has_text_frame_boundary(table, row, styles)
            || (self.profile.get().hwpx_stored_layout()
                && !self.profile.get().session_edited()
                && !self
                    .render_normalization
                    .borrow()
                    .table_text_reflowed(table)
                && !table.common.treat_as_char
                && matches!(
                    table.layout_page_break(),
                    crate::model::table::TablePageBreak::RowBreak
                )
                && self.cells_starting_on_row(table, row).any(|cell| { // [hwpx-cowork] 같은 원본 행의 텍스트 프레임.
                    cell.row_span == 1
                        && stored_text_paragraphs_share_vpos_frame(cell, styles, self.dpi)
                        && stored_plain_text_cell_has_frame_reset(cell, styles, self.dpi)
                }))
    }

    /// Source-owned minimum space, independent of a consumer's page budget.
    /// A reset in content alone does not give an auto-height row a stored box.
    pub(super) fn stored_full_width_row_source_height(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        styles: &ResolvedStyleSet,
    ) -> Option<f64> {
        // 단일 원본 셀도 전체 행 상자와 첫 물리 조각을 따로 선언한다.
        // 같은 인증·컷 조회를 사용해 빈 꼬리 공간을 내용 컷으로 재소비하지 않는다.
        if table.row_count == 1 {
            let [cell] = table.cells.as_slice() else {
                return None;
            };
            return (row == 0
                && table.col_count == 1
                && cell.height > table.common.height
                && self.direct_hwpx_cell_preserves_stored_frame(cell, table)
                && self
                    .saved_single_cell_opening_frame_cut(table, styles)
                    .is_some())
            .then(|| hwpunit_to_px(cell.height as i32, self.dpi));
        }
        let native_row_source = self.profile.get().hwp5_stored_pagination_layout()
            && matches!(
                table.layout_page_break(),
                crate::model::table::TablePageBreak::RowBreak
            );
        let hwpx_row_source = self.profile.get().hwpx_stored_layout()
            && matches!(
                table.layout_page_break(),
                crate::model::table::TablePageBreak::RowBreak
            );
        if !(native_row_source || hwpx_row_source)
            || (self.profile.get().session_edited()
                && !crate::renderer::float_placement::stored_plain_table_source_is_current(table))
            // 다른 행의 재조판과 이 행의 원본 프레임 소유를 아래에서 따로 확인한다.
            || self
                .render_normalization
                .borrow()
                .row_frame_reflowed(table, row)
            || table.common.treat_as_char
            || table.row_count <= 1
        {
            return None;
        }
        let owners = self.cells_covering_row_by_column(table, row); // [hwpx-cowork] 한/글 행 R의 원본 칸과 걸침 칸.
        let cell = *owners.first()?;
        // Multiple aligned owners can share the original single-owner frame
        // contract when they declare the same box and explicit source cut.
        // A Top-aligned source height alone does not authenticate that minimum
        // across fragments; keep the existing alignment-frame precondition.
        if owners.len() > 1 {
            if !self.stored_minimum_row_has_text_frame_boundary(table, row, styles)
                || cell.height == 0
                || cell.height >= 0x8000_0000
            {
                return None;
            }
            let mut next_col = 0;
            for owner in &owners {
                if usize::from(owner.row) != row
                    || owner.row_span != 1
                    || owner.col != next_col
                    || owner.col_span == 0
                    || owner.height != cell.height
                    || matches!(
                        owner.vertical_align,
                        crate::model::table::VerticalAlign::Top
                    )
                    || owner.dirty_flag
                    || owner.paragraphs.iter().any(|para| {
                        para.stored_text_partition_is_dirty() || para.cell_format_vpos_dirty
                    })
                {
                    return None;
                }
                if hwpx_row_source {
                    let units = self.cell_units(owner, table, styles);
                    if self.cell_cut_has_projected_lines(owner, table, styles, 0, units.len()) {
                        return None;
                    }
                }
                next_col = next_col.checked_add(owner.col_span)?;
            }
            return (next_col == table.col_count)
                .then(|| hwpunit_to_px(cell.height as i32, self.dpi));
        }
        if cell.row as usize != row
            || cell.row_span != 1
            || cell.col != 0
            || cell.col_span != table.col_count
            || cell.height >= 0x8000_0000
            || cell.dirty_flag
            || cell
                .paragraphs
                .iter()
                .any(|para| para.stored_text_partition_is_dirty() || para.cell_format_vpos_dirty)
            || matches!(cell.vertical_align, crate::model::table::VerticalAlign::Top)
        {
            return None;
        }
        let height = hwpunit_to_px(cell.height as i32, self.dpi);
        let units = self.cell_units(cell, table, styles);
        if !units.iter().any(|unit| unit.page_frame_reset_before)
            || self.cell_cut_has_projected_lines(cell, table, styles, 0, units.len())
        {
            return None;
        }
        Some(height)
    }

    /// 정확한 저장 컷에서 첫 프레임의 물리 높이를 반환한다.
    /// 스캐너와 부분 표 배치는 같은 높이를 소비해야 한다.
    pub(crate) fn saved_single_cell_opening_frame_height(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        start_cut: &[usize],
        end_cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> Option<f64> {
        if !self.profile.get().hwpx_stored_layout()
            || self.profile.get().session_edited()
            || self
                .render_normalization
                .borrow()
                .table_text_reflowed(table)
            || table.common.treat_as_char
            || !matches!(
                table.layout_page_break(),
                crate::model::table::TablePageBreak::RowBreak
            )
            || row != 0
            || !start_cut.is_empty()
            || table.row_count != 1
            || table.col_count != 1
            || table.cells.len() != 1
            || table.common.height >= 0x8000_0000
        {
            return None;
        }
        let cell = &table.cells[0];
        let units = self.cell_units(cell, table, styles);
        let end = *end_cut.first()?;
        if end == 0 || end >= units.len() || end_cut.len() != 1 {
            return None;
        }
        let closing = &units[end - 1];
        let next = &units[end];
        let declared_source_boxes = cell.height > table.common.height
            && next.stored_frame_break_before
            && self.direct_hwpx_cell_preserves_stored_frame(cell, table);
        let closing_empty_source_line = declared_source_boxes
            && closing.empty_spacer
            && cell
                .paragraphs
                .get(closing.para_idx)
                .is_some_and(|paragraph| {
                    paragraph.text.is_empty()
                        && paragraph.controls.is_empty()
                        && paragraph.line_segs.len() == 1
                });
        if closing.para_idx + 1 != next.para_idx
            || (closing.vis_start >= closing.vis_end && !closing_empty_source_line)
            || next.vis_start >= next.vis_end
        {
            return None;
        }
        let closing_para = cell.paragraphs.get(closing.para_idx)?;
        let next_para = cell.paragraphs.get(next.para_idx)?;
        // 인라인 각주 표시는 저장된 글줄에 속한다. 하단의 각주 본문을
        // 이 셀의 시작 프레임에 별도 블록으로 더하지 않는다. 패딩 이상과
        // 프레임 소유는 별도 계약이며, 저장된 종료 줄과 여백의 정확한 합으로
        // 이 물리 프레임의 유효성을 확인한다.
        let only_inline_notes = |para: &Paragraph| {
            para.controls
                .iter()
                .all(|control| matches!(control, Control::Footnote(_) | Control::Endnote(_)))
        };
        if !only_inline_notes(closing_para)
            || !only_inline_notes(next_para)
            || (closing.vis_end != closing_para.line_segs.len() && !closing_empty_source_line)
        {
            return None;
        }
        let before = closing_para.line_segs.last()?;
        let after = next_para.line_segs.first()?;
        if before.vertical_pos <= 0
            || (after.vertical_pos != 0 && !declared_source_boxes)
            || after.vertical_pos < 0
            || after.vertical_pos >= before.vertical_pos
            || before.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
            || after.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        {
            return None;
        }
        let pad = cell.effective_padding(&table.padding);
        let saved_frame_bottom = i64::from(before.vertical_pos)
            + i64::from(before.line_height)
            + i64::from(pad.top)
            + i64::from(pad.bottom);
        // 선언 셀 전체와 저장 되감김이 인증한 첫 상자는 마지막 잉크 뒤
        // 빈 밴드까지 소유할 수 있다. 정확한 기존 각주 계약은 그대로 남긴다.
        if saved_frame_bottom != i64::from(table.common.height)
            && !(declared_source_boxes && saved_frame_bottom < i64::from(table.common.height))
        {
            return None;
        }
        Some(hwpunit_to_px(table.common.height as i32, self.dpi))
    }

    /// 단일 셀 각주 큐를 예약하기 전에 정확한 원본 컷을 찾는다.
    /// 이후 스캐너와 실제 배치도 같은 유효성 검사를 소비한다.
    pub(crate) fn saved_single_cell_opening_frame_cut(
        &self,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> Option<(Vec<usize>, f64)> {
        let cell = table.cells.first()?;
        let units = self.cell_units(cell, table, styles);
        (1..units.len()).find_map(|end| {
            self.saved_single_cell_opening_frame_height(table, 0, &[], &[end], styles)
                .map(|height| (vec![end], height))
        })
    }

    /// 저장된 단일 셀 프레임은 앵커 줄 상자를 소유하며, 앵커의 뒤 줄 간격과
    /// 바깥 아래 여백은 호스트 흐름을 닫는다. 폭0의 개체 전용 앵커는
    /// 캡션 호스트 간격과 같은 계약에 따라 글줄 흐름을 전진시키지 않으므로
    /// 이 공간을 추가하지 않는다. 종료 조각 뒤에서 표 상자 바깥의 여백을
    /// 한 번만 소비한다.
    pub(crate) fn saved_single_cell_terminal_host_spacing_px(
        &self,
        table: &crate::model::table::Table,
        para: &Paragraph,
        styles: &ResolvedStyleSet,
    ) -> f64 {
        if !para.text.is_empty()
            || para.controls.len() != 1
            || para.line_segs.len() != 1
            || crate::renderer::float_placement::object_only_saved_table_anchor(para, table)
            || !crate::renderer::float_placement::is_para_topbottom_float(&table.common)
            || self
                .saved_single_cell_opening_frame_cut(table, styles)
                .is_none()
        {
            return 0.0;
        }
        let line = &para.line_segs[0];
        if line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0 {
            return 0.0;
        }
        hwpunit_to_px(table.outer_margin_bottom as i32, self.dpi)
            + hwpunit_to_px(line.line_spacing, self.dpi)
    }

    /// 일반 컷은 저장 첫 프레임 끝보다 한 줄 앞에서 멈출 수 있다.
    /// 선언 프레임이 여전히 들어갈 때에만 그 밀려난 한 줄을 포함한다.
    pub(crate) fn saved_single_cell_opening_frame_tail(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        start_cut: &[usize],
        ordinary_end_cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> Option<(RowCutResult, f64)> {
        let cell = table.cells.first()?;
        let units = self.cell_units(cell, table, styles);
        let ordinary_end = *ordinary_end_cut.first()?;
        if ordinary_end == 0
            || ordinary_end >= units.len()
            || units[ordinary_end - 1].para_idx != units[ordinary_end].para_idx
        {
            return None;
        }
        let candidate =
            self.paragraph_tail_cut_for_row(table, row, start_cut, ordinary_end_cut, styles)?;
        let end = *candidate.end_cut.first()?;
        if candidate.fully_consumed || end != ordinary_end + 1 {
            return None;
        }
        let frame_height = self.saved_single_cell_opening_frame_height(
            table,
            row,
            start_cut,
            &candidate.end_cut,
            styles,
        )?;
        Some((candidate, frame_height))
    }

    /// Extend a row cut by exactly the next visible source unit in the cell
    /// that owns a stored frame reset, or in a single-cell continuation.
    ///
    /// This is narrower than `paragraph_tail_cut_for_row`: a stored frame can
    /// own one response line without owning the remainder of that paragraph.
    /// The returned height is therefore the measured line unit, not a
    /// fixture-specific pixel allowance.
    pub(crate) fn next_visible_unit_cut_for_row(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        start_cut: &[usize],
        base_end_cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> Option<RowCutResult> {
        let mut row_cells: Vec<&crate::model::table::Cell> = self.cells_starting_on_row(table, row).filter(|cell| cell.row_span == 1)
            .collect();
        row_cells.sort_by_key(|cell| cell.col);
        if row_cells.is_empty() {
            return None;
        }
        let single_cell_row = row_cells.len() == 1;

        let mut end_cut = Vec::with_capacity(row_cells.len());
        let mut consumed_height = 0.0f64;
        let mut fully_consumed = true;
        let mut extended = false;
        for (cell_idx, cell) in row_cells.iter().enumerate() {
            let units = self.cell_units(cell, table, styles);
            let start = start_cut
                .get(cell_idx)
                .copied()
                .unwrap_or(0)
                .min(units.len());
            let mut end = base_end_cut
                .get(cell_idx)
                .copied()
                .unwrap_or(start)
                .clamp(start, units.len());
            let owns_stored_frame_reset = cell.paragraphs.iter().any(|paragraph| {
                paragraph
                    .line_segs
                    .iter()
                    .skip(1)
                    .any(|segment| segment.vertical_pos == 0)
            });
            if let Some(first_omitted) = units.get(end) {
                if (owns_stored_frame_reset || single_cell_row)
                    && !first_omitted.empty_spacer
                    && first_omitted.vis_start < first_omitted.vis_end
                    && !first_omitted.stored_frame_break_before
                {
                    end += 1;
                    extended = true;
                }
            }
            fully_consumed &= end == units.len();
            consumed_height =
                consumed_height.max(units[start..end].iter().map(|unit| unit.height).sum());
            end_cut.push(end);
        }

        extended.then_some(RowCutResult {
            end_cut,
            hit_hard_break: false,
            fully_consumed,
            consumed_height,
            physical_height: None,
        })
    }

    /// Return whether exactly one physical-row cell owns visible source
    /// content.  Direct HWPX RowBreak tables use the opposite empty cell as a
    /// structural band; a stored frame rewind in the sole visible cell must
    /// therefore not be erased by the whole-row fast path.
    pub(crate) fn row_has_single_visible_source_cell(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        styles: &ResolvedStyleSet,
    ) -> bool {
        self.cells_starting_on_row(table, row).filter(|cell| cell.row_span == 1)
            .filter(|cell| {
                self.cell_units(cell, table, styles)
                    .iter()
                    .any(|unit| !unit.empty_spacer && unit.vis_start < unit.vis_end)
            })
            .count()
            == 1
    }

    /// Direct HWPX RowBreak cell의 reset이 선언된 cell box 안에서 source frame을
    /// 완결하는지 판별한다. reset 뒤의 저장 lineSeg가 선언 높이를 계속 넘으면
    /// writer-local cursor일 뿐, 물리 fragment owner가 아니다.
    pub(super) fn direct_hwpx_cell_has_declared_stored_frame(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
    ) -> bool {
        let profile = self.profile.get();
        if !profile.hwpx_stored_layout()
            || profile.hwp5_origin_hwpx()
            || table.common.treat_as_char
            || !matches!(
                table.layout_page_break(),
                crate::model::table::TablePageBreak::RowBreak
            )
            || cell.height >= 0x8000_0000
            || cell.paragraphs.iter().any(|paragraph| {
                paragraph
                    .controls
                    .iter()
                    .any(|control| matches!(control, Control::Table(_)))
            })
        {
            return false;
        }

        let mut reset_count = 0usize;
        let mut in_paragraph_reset_count = 0usize;
        let mut previous_frame_end: Option<i32> = None;
        let mut preceding_frame_end = 0i32;
        let mut trailing_frame_end = 0i32;
        for paragraph in &cell.paragraphs {
            for (seg_idx, seg) in paragraph
                .line_segs
                .iter()
                .filter(|seg| {
                    seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
                })
                .enumerate()
            {
                let frame_end = seg.vertical_pos.saturating_add(seg.line_height);
                if previous_frame_end
                    .is_some_and(|previous_end| previous_end > 0 && seg.vertical_pos <= 0)
                {
                    reset_count += 1;
                    if seg_idx > 0 {
                        in_paragraph_reset_count += 1;
                    }
                    preceding_frame_end =
                        preceding_frame_end.max(previous_frame_end.unwrap_or_default());
                    trailing_frame_end = 0;
                }
                if reset_count > 0 {
                    trailing_frame_end = trailing_frame_end.max(frame_end);
                }
                previous_frame_end = Some(frame_end);
            }
        }

        self.direct_hwpx_cell_has_progressing_source_frames(cell)
            || reset_count >= 2
            || (reset_count == 1 && {
                let declared_height = cell.height as i32;
                let source_frame_span = preceding_frame_end.saturating_add(trailing_frame_end);
                let sum_fits_declared = source_frame_span >= declared_height.saturating_mul(4) / 5
                    && source_frame_span <= declared_height;
                if cell.vertical_align == VerticalAlign::Center && in_paragraph_reset_count == 0 {
                    // CENTER 평가표는 문단 로컬 vpos=0 줄합이 선언 높이와 비슷해
                    // sum 4/5 가 우연히 참이 되고 한 줄만 남긴다 .
                    // 같은 문단 내부의 vpos reset은 한 문단이 물리 쪽 경계를 건넌
                    // 흔적이므로 #6025처럼 기존 sum 계약을 유지한다.
                    preceding_frame_end >= declared_height.saturating_mul(4) / 5
                        && preceding_frame_end <= declared_height
                        && trailing_frame_end > 0
                        && trailing_frame_end <= declared_height
                } else {
                    sum_fits_declared
                }
            })
    }

    /// 공유 셀 좌표가 문단 경계를 넘어 진행한 뒤 되감기는 원본 프레임.
    /// 새 쪽의 안 여백 때문에 원점은 양수일 수도 있다. 문단마다 로컬
    /// vpos=0인 CENTER 셀은 진행 증거가 없어 이 계약을 사용하지 않는다.
    pub(super) fn direct_hwpx_cell_has_progressing_source_frames(
        &self,
        cell: &crate::model::table::Cell,
    ) -> bool {
        if self.profile.get().session_edited()
            || cell.dirty_flag
            || cell.height == 0
            || cell.paragraphs.iter().any(|paragraph| {
                paragraph.stored_text_partition_is_dirty()
                    || paragraph.cell_format_vpos_dirty
                    || paragraph.line_segs.iter().any(|line| {
                        line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
                            != 0
                            || line.vertical_pos < 0
                            || line.line_height <= 0
                    })
            })
        {
            return false;
        }
        let mut previous: Option<(usize, i32, i64)> = None;
        let mut frame_end = 0i64;
        let mut completed_span = 0i64;
        let mut resets = 0usize;
        let mut shared_paragraph_axis = false;
        for (paragraph_index, paragraph) in cell.paragraphs.iter().enumerate() {
            for line in &paragraph.line_segs {
                let origin = i64::from(line.vertical_pos);
                let end = origin + i64::from(line.line_height);
                if let Some((previous_paragraph, previous_origin, previous_end)) = previous {
                    if line.vertical_pos < previous_origin {
                        // A column-definition change starts a new local axis,
                        // even when it defines one column. Its origin rewind
                        // is not evidence of a physical page-fragment boundary.
                        if previous_paragraph != paragraph_index
                            && paragraph
                                .controls
                                .iter()
                                .any(|control| matches!(control, Control::ColumnDef(_)))
                        {
                            return false;
                        }
                        completed_span += frame_end;
                        frame_end = 0;
                        resets += 1;
                    } else if previous_paragraph != paragraph_index && origin >= previous_end {
                        shared_paragraph_axis = true;
                    }
                }
                frame_end = frame_end.max(end);
                previous = Some((paragraph_index, line.vertical_pos, end));
            }
        }
        let span = completed_span + frame_end;
        let declared = i64::from(cell.height);
        resets > 0 && shared_paragraph_axis && span >= declared * 4 / 5 && span <= declared
    }

    /// 컷이 인증한 원본 프레임의 줄 상자는 측정과 실제 배치가 함께 보존한다.
    /// 편집·합성된 사다리는 원본 저장 좌표로 취급하지 않는다.
    pub(in crate::renderer::layout) fn direct_hwpx_cell_preserves_stored_frame(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
    ) -> bool {
        !self.profile.get().session_edited()
            && cell.text_direction == 0
            && !cell.dirty_flag
            && cell.paragraphs.iter().all(|paragraph| {
                !paragraph.stored_text_partition_is_dirty() && !paragraph.cell_format_vpos_dirty
            })
            && self.direct_hwpx_cell_has_declared_stored_frame(cell, table)
    }

    /// 다음 원본 줄의 시작이 닫는 빈 줄의 점유 전진량. 전체 셀의 그림 여백이나
    /// 선언 크기 대신 해당 줄의 저장 높이·간격·후속 원점으로 입증한다.
    pub(super) fn stored_empty_line_advance_hu(
        &self,
        cell: &crate::model::table::Cell,
        paragraph_index: usize,
    ) -> Option<i32> {
        let paragraph = cell.paragraphs.get(paragraph_index)?;
        if !paragraph.text.is_empty() || !paragraph.controls.is_empty() {
            return None;
        }
        let [line] = paragraph.line_segs.as_slice() else {
            return None;
        };
        let next = cell
            .paragraphs
            .get(paragraph_index + 1)?
            .line_segs
            .first()?;
        if (line.tag | next.tag) & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
            != 0
            || line.vertical_pos < 0
            || line.line_height <= 0
            || line.line_spacing < 0
        {
            return None;
        }
        let advance = line.line_height.checked_add(line.line_spacing)?;
        (line.vertical_pos.checked_add(advance)? == next.vertical_pos).then_some(advance)
    }

    /// 행의 셀별 "보이는 소스 셀인가" 표지 — 열 순서로 정렬한 셀 순서다.
    ///
    /// `row_has_single_visible_source_cell` 과 같은 가시성 정의를 쓰되 개수만 세지 않고
    /// 어느 셀인지 남긴다. 두 열이 같은 물리 경계를 적어 둔 신·구조문대비표를 가르려면
    /// 셀 단위 표지가 필요하다(`#6973`).
    pub(crate) fn row_visible_source_cell_flags(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        styles: &ResolvedStyleSet,
    ) -> Vec<bool> {
        let mut cells: Vec<&crate::model::table::Cell> = self.cells_starting_on_row(table, row).filter(|cell| cell.row_span == 1)
            .collect();
        cells.sort_by_key(|cell| cell.col);
        cells
            .iter()
            .map(|cell| {
                self.cell_units(cell, table, styles)
                    .iter()
                    .any(|unit| !unit.empty_spacer && unit.vis_start < unit.vis_end)
            })
            .collect()
    }

    /// 행의 저장 `lineseg` 되감김을 **CellUnit 경계로 투영한** 셀별 목록.
    ///
    /// 되감김(양수 vpos → 0)은 한/글이 그 행 안에서 쪽을 끊은 자리다. 이 함수는 프로필·
    /// 선언 높이 같은 **수용 조건을 보지 않고** 저장 데이터가 적어 둔 자리 자체를 돌려준다 —
    /// 수용은 호출부가 판정한다(`#6973`).
    ///
    /// ⭐ **번호 축을 반드시 옮긴다.** 저장 `LineSeg` 번호와 컷 인덱스(`end_cut`)는 같은 축이
    /// 아니다 — 같은 물리 줄의 좌우 분할 `LineSeg` 는 하나의 `CellUnit` 으로 합쳐질 수 있고,
    /// 중첩 표는 한 문단이 여러 unit 으로 전개된다(PR #6996 검토 지적). 그래서 되감김이
    /// 시작하는 `(문단, 줄)` 을 `cell_unit_ordinal_for` 로 unit 번호로 바꾸고, **그 unit 이
    /// 실제로 그 줄에서 시작할 때만**(`vis_start == 줄`) 경계로 인정한다. 합쳐진 줄·중첩
    /// atom 처럼 unit 이 되감김 줄 한가운데를 덮으면 경계를 만들지 않는다.
    ///
    /// 되감김이 여럿이면 **모두** 돌려준다 — 호출부가 현재 컷 이후의 경계를 고를 수 있어야
    /// 반복되는 물리 쪽 경계도 보호된다(같은 검토 지적).
    pub(crate) fn row_stored_rewind_unit_indices(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        styles: &ResolvedStyleSet,
    ) -> Vec<Vec<usize>> {
        let mut cells: Vec<&crate::model::table::Cell> = self.cells_starting_on_row(table, row).filter(|cell| cell.row_span == 1)
            .collect();
        cells.sort_by_key(|cell| cell.col);
        cells
            .iter()
            .map(|cell| {
                let units = self.cell_units(cell, table, styles);
                let mut found: Vec<usize> = Vec::new();
                for (para_idx, paragraph) in cell.paragraphs.iter().enumerate() {
                    for (li, pair) in paragraph.line_segs.windows(2).enumerate() {
                        if pair[0].vertical_pos <= 0 || pair[1].vertical_pos != 0 {
                            continue;
                        }
                        let rewind_line = li + 1;
                        let Some(unit_idx) =
                            self.cell_unit_ordinal_for(cell, table, styles, para_idx, rewind_line)
                        else {
                            continue;
                        };
                        // 투영이 성립하는 경우만 — unit 이 그 줄에서 **시작**해야 컷 경계가 된다.
                        let Some(unit) = units.get(unit_idx) else {
                            continue;
                        };
                        if unit.para_idx != para_idx || unit.vis_start != rewind_line {
                            continue;
                        }
                        if !found.contains(&unit_idx) {
                            found.push(unit_idx);
                        }
                    }
                }
                found.sort_unstable();
                found
            })
            .collect()
    }

    /// [#6761] 줄 원점(`vpos = 0`)에서 시작한 줄 **바로 다음 줄도 0** 인 저장 되감김을 셀마다
    /// CellUnit 번호로 돌려준다. 앞 줄이 양수에서 되감기는 `row_stored_rewind_unit_indices` 가
    /// 못 보는 형상이다 — 셀의 첫 줄이 쪽 끝에 남고 둘째 줄이 새 쪽 원점에서 재개한 자리다.
    ///
    /// ```text
    ///   1480000-201900042 <표 2-5> r=3 셀[9]
    ///     p[0] ls[0] vpos=0  ls[1] vpos=0     ← 둘째 줄이 새 쪽 원점으로 되감김
    ///     p[1] ls[0] vpos=1320 = 1100 + 220   ← 되감긴 줄에서 한 줄만큼 전진
    /// ```
    ///
    /// 모든 줄을 0 으로 적는 입력과 가르기 위해, 두 번째 값으로 **되감긴 줄 다음 seg 가 그 줄의
    /// `lh + ls` 만큼 전진했는지**(저장 사다리가 실제로 이어지는지)를 확인한 CellUnit 번호를
    /// 셀마다 돌려준다.
    /// 번호 투영 규칙은 `row_stored_rewind_unit_indices` 와 같다.
    pub(crate) fn row_stored_zero_origin_rewind_unit_indices(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        styles: &ResolvedStyleSet,
    ) -> Vec<(Vec<usize>, Vec<usize>)> {
        let mut cells: Vec<&crate::model::table::Cell> = self.cells_starting_on_row(table, row).filter(|cell| cell.row_span == 1)
            .collect();
        cells.sort_by_key(|cell| cell.col);
        cells
            .iter()
            .map(|cell| {
                let units = self.cell_units(cell, table, styles);
                let mut found: Vec<usize> = Vec::new();
                let mut confirmed: Vec<usize> = Vec::new();
                for (para_idx, paragraph) in cell.paragraphs.iter().enumerate() {
                    for (li, pair) in paragraph.line_segs.windows(2).enumerate() {
                        if pair[0].vertical_pos != 0 || pair[1].vertical_pos != 0 {
                            continue;
                        }
                        let rewind_line = li + 1;
                        let Some(unit_idx) =
                            self.cell_unit_ordinal_for(cell, table, styles, para_idx, rewind_line)
                        else {
                            continue;
                        };
                        let Some(unit) = units.get(unit_idx) else {
                            continue;
                        };
                        if unit.para_idx != para_idx || unit.vis_start != rewind_line {
                            continue;
                        }
                        if !found.contains(&unit_idx) {
                            found.push(unit_idx);
                        }
                        let rewound = &pair[1];
                        let next = paragraph.line_segs.get(rewind_line + 1).or_else(|| {
                            cell.paragraphs
                                .get(para_idx + 1)
                                .and_then(|next_para| next_para.line_segs.first())
                        });
                        if let Some(next) = next {
                            let advance = i64::from(rewound.line_height)
                                + i64::from(rewound.line_spacing.max(0));
                            if rewound.line_height > 0 && i64::from(next.vertical_pos) == advance {
                                if !confirmed.contains(&unit_idx) {
                                    confirmed.push(unit_idx);
                                }
                            }
                        }
                    }
                }
                found.sort_unstable();
                confirmed.sort_unstable();
                (found, confirmed)
            })
            .collect()
    }

    /// 한 셀의 마지막 줄만 새 원점에서 이어지고 나머지 셀은 첫 줄로 끝나는
    /// 저장 행의 공통 내용 컷이다. 같은 열의 서로 다른 텍스트 줄만 인정하며,
    /// 합성 줄·다문단·개체·rowspan·모든 셀의 0 좌표는 근거로 사용하지 않는다.
    /// Distinct plain-text ranges in the same stored horizontal region cannot
    /// share the page-top origin within one physical frame. Side-by-side line
    /// fragments, object guides and edited/reflowed lines have different contracts.
    pub(super) fn stored_plain_line_restart(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        para: &crate::model::paragraph::Paragraph,
        line: usize,
    ) -> bool {
        let profile = self.profile.get();
        if !(profile.hwp5_stored_pagination_layout() || profile.hwpx_stored_layout())
            || cell.dirty_flag
            || table.common.treat_as_char
            || !matches!(table.layout_page_break(), TablePageBreak::RowBreak)
            || self
                .render_normalization
                .borrow()
                .cell_frame_reflowed(table, cell)
            || !crate::renderer::cell_paragraph_has_only_text_metadata(para)
            || para.stored_text_partition_is_dirty()
            || para.cell_format_vpos_dirty
            || line == 0
        {
            return false;
        }
        let Some(previous) = para.line_segs.get(line - 1) else {
            return false;
        };
        let Some(current) = para.line_segs.get(line) else {
            return false;
        };
        let original = |seg: &crate::model::paragraph::LineSeg| {
            seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
                && seg.line_height > 0
                && seg.line_spacing >= 0
        };
        original(previous)
            && original(current)
            && previous.vertical_pos >= 0
            && current.vertical_pos == 0
            && previous.text_start < current.text_start
            && previous.column_start == current.column_start
            && previous.segment_width > 0
            && previous.segment_width == current.segment_width
    }

    // A local line restart permits a content cut, but does not by itself
    // force a physical page boundary. Keep those two contracts separate.
    pub(super) fn stored_plain_zero_origin_line_boundary(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        para: &crate::model::paragraph::Paragraph,
        line: usize,
    ) -> bool {
        if !self.stored_plain_line_restart(cell, table, para, line) {
            return false;
        }
        let previous = &para.line_segs[line - 1];
        (previous.vertical_pos == 0
            && self.stored_row_reset_closes_declared_frame(cell, table, previous))
            || i64::from(previous.vertical_pos)
                + i64::from(previous.line_height)
                + i64::from(previous.line_spacing)
                + i64::from(cell.effective_vertical_padding_hu(&table.padding))
                == i64::from(cell.height)
    }

    pub(crate) fn row_stored_zero_origin_cut(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        styles: &ResolvedStyleSet,
    ) -> Option<Vec<usize>> {
        self.stored_plain_restart_cut(table, row, &[], styles, true, None)
    }

    /// 셀 저장 줄의 새 원점 재시작에서 자른 쪽 끝 행 상자: max(행 선언 높이, 그 컷까지의 내용 높이).
    /// 한/글은 남은 쪽 공간을 채우지 않고 이 상자에서 표를 닫는다(1613000 126·127쪽 행 17·28 내용
    /// 20.0·96.6px, 1480000 43쪽 행 118 선언 18.9px, myeonjeok 1쪽 행 29 선언 31.5px — 한/글 2020).
    /// scan 이 예약하고 paint 가 끝 줄간격 접기 없이 그대로 그리는 공통 값이다.
    pub(crate) fn stored_restart_end_row_box(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> f64 {
        self.row_cut_content_height(table, row, &[], cut, styles)
            .max(self.declared_row_frame_height(table, row))
    }

    /// 행의 선언 상자 높이(px): 병합하지 않은 칸의 저장 높이 중 최댓값.
    pub(crate) fn declared_row_frame_height(
        &self,
        table: &crate::model::table::Table,
        row: usize,
    ) -> f64 {
        table
            .cells
            .iter()
            .filter(|cell| cell.row as usize == row && cell.row_span <= 1)
            .map(|cell| hwpunit_to_px(cell.height as i32, self.dpi))
            .fold(0.0f64, f64::max)
    }

    /// A capacity-selected cut may separate distinct original text ranges at
    /// a local restart without proving that the restart forces a new page.
    /// The scanner still has to fit the fragment's actual physical height.
    pub(crate) fn row_plain_restart_capacity_cut(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        styles: &ResolvedStyleSet,
    ) -> Option<Vec<usize>> {
        // The capacity-selected cut, not the number of remaining lines,
        // identifies ownership. A restart may leave a complete multi-line
        // suffix; its actual physical height is still checked by the scanner.
        self.stored_plain_restart_cut(table, row, &[], styles, false, None)
    }

    /// 이미 시작 컷에서 이어받은 행의 다음 저장 재시작 컷. 셀마다 시작 컷 뒤 첫 새 원점
    /// (문단 안 또는 앞 문단이 같은 셀 좌표로 이어진 문단 첫 줄)이 한/글이 기록한 다음 쪽
    /// 경계다(1613000 123·124쪽 표 2행: 컷 [40,37]·[51,70], 한/글 2020). 재시작이 없는
    /// 셀은 남은 유닛을 모두 소유한다. 예산 적합은 호출자가 검사한다.
    pub(crate) fn row_stored_restart_cut_after(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        start_cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> Option<Vec<usize>> {
        if start_cut.is_empty() {
            return None;
        }
        self.stored_plain_restart_cut(table, row, start_cut, styles, false, None)
    }

    /// 문단 첫 줄의 새 원점이 셀 좌표 재시작인가. 앞 문단도 같은 셀 좌표(첫 줄 양수
    /// 원점)로 이어져 있어야 하며, 문단마다 0에서 시작하는 지역 원점은 경계가 아니다.
    pub(super) fn stored_plain_paragraph_restart(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        previous: &crate::model::paragraph::Paragraph,
        para: &crate::model::paragraph::Paragraph,
    ) -> bool {
        let profile = self.profile.get();
        if !(profile.hwp5_stored_pagination_layout() || profile.hwpx_stored_layout())
            || cell.dirty_flag
            || table.common.treat_as_char
            || !matches!(table.layout_page_break(), TablePageBreak::RowBreak)
            || self
                .render_normalization
                .borrow()
                .cell_frame_reflowed(table, cell)
            || [previous, para].iter().any(|p| {
                !crate::renderer::cell_paragraph_has_only_text_metadata(p)
                    || p.stored_text_partition_is_dirty()
                    || p.cell_format_vpos_dirty
            })
        {
            return false;
        }
        let original = |seg: &crate::model::paragraph::LineSeg| {
            seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
                && seg.line_height > 0
                && seg.line_spacing >= 0
        };
        match (
            previous.line_segs.first(),
            previous.line_segs.last(),
            para.line_segs.first(),
        ) {
            (Some(first), Some(last), Some(current)) => {
                // [hwpx-cowork] 2026-12-22 ups093: 0.9.3 d7b5286cbf에서 옮김 — 셀의 첫 문단은 셀 좌표에서도 0에서
                // 시작하므로 앞쪽 증거를 낼 수 없다. 그때는 새 원점 문단의 저장 끝에서 다음 문단이 이어지는 것이 같은
                // 셀 좌표의 증거다(문단마다 0에서 시작하는 지역 원점은 이어지지 않는다). 한/글 2022: issue9216 문단 37
                // (안쪽 표 셋째 행 '0,1624,3248 / 0 / 752…')은 되감긴 문단부터 다음 쪽, 뒤 문단은 4쪽 6428.
                let continues_after_restart = || {
                    std::ptr::eq(previous, &cell.paragraphs[0])
                        && first.vertical_pos == 0
                        && para.line_segs.iter().all(original)
                        && cell
                            .paragraphs
                            .iter()
                            .position(|p| std::ptr::eq(p, para))
                            .and_then(|index| cell.paragraphs.get(index + 1))
                            .and_then(|next| next.line_segs.first())
                            .zip(para.line_segs.last())
                            .is_some_and(|(next, tail)| {
                                original(next)
                                    && i64::from(next.vertical_pos)
                                        == i64::from(tail.vertical_pos)
                                            + i64::from(tail.line_height)
                                            + i64::from(tail.line_spacing)
                            })
                };
                original(first)
                    && original(last)
                    && original(current)
                    && ((first.vertical_pos > 0 && last.vertical_pos > 0)
                        || continues_after_restart())
                    && current.vertical_pos == 0
                    && last.column_start == current.column_start
            }
            _ => false,
        }
    }

    pub(super) fn stored_plain_restart_cut(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        start_cut: &[usize],
        styles: &ResolvedStyleSet,
        source_owned: bool,
        capacity_cell_start: Option<(&crate::model::table::Cell, usize)>,
    ) -> Option<Vec<usize>> {
        // [hwpx-cowork] 2026-11-27 그 행 칸을 행 색인에서(같은 칸·같은 원본 순서).
        let mut cells: Vec<_> = self
            .cells_starting_on_row(table, row)
            // RowCut indices enumerate ordinary cells. Spanning owners have
            // their own continuation cuts and cannot invalidate this stream.
            .filter(|cell| cell.row_span == 1)
            .collect();
        cells.sort_by_key(|cell| cell.col);
        let mut cut = Vec::new();
        let mut resumed = false;
        let mut confirmed_source_boundary = !source_owned;
        for cell in cells {
            if cell.row_span != 1
                || cell.paragraphs.iter().any(|para| {
                    !crate::renderer::cell_paragraph_has_only_text_metadata(para)
                        || para.stored_text_partition_is_dirty()
                        || para.cell_format_vpos_dirty
                        || para.line_segs.is_empty()
                        || para.line_segs.iter().any(|seg| {
                            seg.line_height <= 0
                                || seg.tag
                                    & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
                                    != 0
                        })
                })
            {
                return None;
            }
            let units = self.cell_units(cell, table, styles);
            // Capacity fitting already owns a current cut in this cell. Search
            // after that cut, rather than authenticating only the row's first
            // restart. Sibling cells retain their existing cut and source checks.
            // This query permits a fitting tail; it does not force a page break.
            let cell_start = capacity_cell_start
                .filter(|(owner, _)| std::ptr::eq(*owner, cell))
                .map(|(_, start)| start);
            let after_start = !start_cut.is_empty() || cell_start.is_some_and(|start| start > 0);
            let start = cell_start
                .or_else(|| start_cut.get(cut.len()).copied())
                .unwrap_or(0);
            if after_start && start >= units.len() {
                cut.push(units.len());
                continue;
            }
            let boundary = units.iter().enumerate().position(|(index, unit)| {
                if after_start && index <= start {
                    return false;
                }
                // 시작 컷이 없는 행도 셀 좌표로 이어진 앞 문단 뒤에서 문단 첫 줄이
                // 새 원점(0)으로 다시 시작하면 같은 저장 쪽 경계다. 줄 단위 재시작
                // 판정은 문단 첫 줄을 다루지 않으므로 문단 재시작 판정을 함께 쓴다.
                if (after_start || !source_owned) && unit.vis_start == 0 && unit.para_idx > 0 {
                    return self.stored_plain_paragraph_restart(
                        cell,
                        table,
                        &cell.paragraphs[unit.para_idx - 1],
                        &cell.paragraphs[unit.para_idx],
                    );
                }
                cell.paragraphs.get(unit.para_idx).is_some_and(|para| {
                    if source_owned {
                        self.stored_plain_zero_origin_line_boundary(
                            cell,
                            table,
                            para,
                            unit.vis_start,
                        )
                    } else {
                        self.stored_plain_line_restart(cell, table, para, unit.vis_start)
                    }
                })
            });
            if let Some(boundary) = boundary {
                cut.push(boundary);
                resumed = true;
                let unit = &units[boundary];
                let para = &cell.paragraphs[unit.para_idx];
                let previous = if unit.vis_start == 0 {
                    cell.paragraphs[unit.para_idx - 1].line_segs.last()?
                } else {
                    &para.line_segs[unit.vis_start - 1]
                };
                let current = &para.line_segs[unit.vis_start];
                let next = para.line_segs.get(unit.vis_start + 1).or_else(|| {
                    cell.paragraphs
                        .get(unit.para_idx + 1)
                        .and_then(|para| para.line_segs.first())
                });
                // Forcing a physical page needs evidence at this exact cut.
                // A later confirmed restart cannot authenticate an earlier one.
                confirmed_source_boundary |= previous.vertical_pos > 0
                    || next.is_some_and(|next| {
                        i64::from(next.vertical_pos)
                            == i64::from(current.line_height)
                                + i64::from(current.line_spacing.max(0))
                    });
            } else {
                cut.push(units.len());
            }
        }
        // Every ordinary cell may continue, or there may be only one such
        // cell under spanning owners. A source restart remains a valid cut;
        // it does not require an independently completed sibling.
        (resumed && confirmed_source_boundary).then_some(cut)
    }

    pub(super) fn stored_editor_tail_frame(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> Option<crate::renderer::float_placement::StoredEditorTailFrame> {
        let profile = self.profile.get();
        if profile.session_edited()
            || !(profile.hwp5_stored_pagination_layout() || profile.hwpx_stored_layout())
            || self
                .render_normalization
                .borrow()
                .cell_frame_reflowed(table, cell)
        {
            return None;
        }
        crate::renderer::float_placement::stored_editor_tail_frame(cell, table, styles)
    }

    pub(super) fn stored_plain_closed_cell_height(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> Option<f64> {
        let profile = self.profile.get();
        if !(profile.hwp5_stored_pagination_layout() || profile.hwpx_stored_layout())
            || profile.session_edited()
            || self
                .render_normalization
                .borrow()
                .cell_frame_reflowed(table, cell)
        {
            return None;
        }
        crate::renderer::float_placement::stored_plain_closed_cell_ink_height(cell, table)
            .or_else(|| {
                self.stored_editor_tail_frame(cell, table, styles)
                    .map(|frame| frame.content_end_hu)
            })
            .map(|ink| {
                hwpunit_to_px(
                    ink + cell.effective_vertical_padding_hu(&table.padding),
                    self.dpi,
                )
            })
    }

    /// A source-owned first line frame may contain blank space after its ink.
    /// The row's original cell box owns that space; a content cursor does not
    /// consume it. A page budget can split this physical band independently.
    pub(in crate::renderer::layout) fn stored_plain_cut_frame_minimum(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        start_cut: &[usize],
        end_cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> Option<f64> {
        if start_cut.iter().any(|cut| *cut > 0)
            || self
                .stored_plain_restart_cut(table, row, &[], styles, true, None)?
                .as_slice()
                != end_cut
        {
            return None;
        }
        // 재시작은 내용 컷을 허용하지만 선언 셀 높이의 빈 띠를 입증하지 않는다.
        // 원본 줄 끝·간격·여백이 선언 상자를 닫는 컷에만 그 최소 높이를 예약한다.
        let minimum = table
            .cells
            .iter()
            .filter(|cell| usize::from(cell.row) == row && cell.row_span == 1)
            .filter(|cell| cell.height < 0x8000_0000)
            .map(|cell| hwpunit_to_px(cell.height as i32, self.dpi))
            .fold(0.0, f64::max);
        let content = self.row_cut_content_height(table, row, start_cut, end_cut, styles);
        (minimum > content).then_some(minimum)
    }

    /// Extra physical space of the selected child's last source row, before
    /// applying the enclosing page budget. Only the last selected owner can
    /// extend the fragment; preceding content keeps its existing positions.
    pub(crate) fn stored_nested_plain_cut_frame_extra(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        start_cut: &[usize],
        end_cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> Option<f64> {
        if end_cut.is_empty() {
            return None;
        }
        let cell_order = self.indexed_row_cut_cell_order(table, row);
        let occupied = self.row_cut_content_height(table, row, start_cut, end_cut, styles);
        let mut required = occupied;
        let mut has_source_frame = false;
        for (slot, &cell_index) in cell_order.iter().enumerate() {
            let cell = &table.cells[cell_index];
            let units = self.cell_units(cell, table, styles);
            let start = start_cut.get(slot).copied().unwrap_or(0);
            let Some(&end) = end_cut.get(slot) else {
                continue;
            };
            let Some(last) = end.checked_sub(1).and_then(|end| units.get(end)) else {
                continue;
            };
            let Some(child) = cell.paragraphs.get(last.para_idx).and_then(|para| {
                para.controls.iter().find_map(|control| match control {
                    Control::Table(child) => Some(child.as_ref()),
                    _ => None,
                })
            }) else {
                continue;
            };
            let Some(cut) = self
                .nested_table_split_from_cut_units(cell, table, styles, start, end, last.para_idx)
                .or_else(|| {
                    self.mixed_nested_split_from_cut(cell, table, styles, start, end, last.para_idx)
                })
                .and_then(|split| split.recursive_cut)
            else {
                continue;
            };
            let Some(extra) = self.stored_child_cut_frame_extra(child, &cut, styles) else {
                continue;
            };
            has_source_frame = true;
            // 여러 열은 각 칸의 내용+빈 띠 중 최댓값을 예약한다. 짧은 칸의
            // 여분을 이미 더 긴 다른 칸의 높이에 다시 더하지 않는다.
            let start: Vec<_> = (0..cell_order.len())
                .map(|i| start_cut.get(i).copied().unwrap_or(0))
                .collect();
            let mut isolated_end = start.clone();
            isolated_end[slot] = end;
            let cell_height =
                self.row_cut_content_height(table, row, &start, &isolated_end, styles);
            required = required.max(cell_height + extra);
        }
        has_source_frame.then_some(required - occupied)
    }

    pub(in crate::renderer::layout) fn stored_child_cut_frame_extra(
        &self,
        table: &crate::model::table::Table,
        cut: &NestedTableCut,
        styles: &ResolvedStyleSet,
    ) -> Option<f64> {
        if cut.is_block_split || cut.start_cut_is_block {
            return None;
        }
        let row = cut.end_row.checked_sub(1)?;
        let start = if cut.start_row == row {
            cut.start_cut.as_slice()
        } else {
            &[]
        };
        if let Some(minimum) =
            self.stored_plain_cut_frame_minimum(table, row, start, &cut.end_cut, styles)
        {
            return Some(
                minimum - self.row_cut_content_height(table, row, start, &cut.end_cut, styles),
            );
        }
        // 자식 개체의 선언 첫 상자에서 닫힌 컷도 부모 행의 최소 공간을
        // 소비한다. 원본 행 선언과 정확한 자식 행 경계가 함께 있어야 하며,
        // 임의 용량 컷이나 이어받은 내용에 선언 높이를 다시 부과하지 않는다.
        if let Some(minimum) =
            self.stored_nested_object_opening_row_minimum(table, row, start, &cut.end_cut, styles)
        {
            return Some(
                minimum - self.row_cut_content_height(table, row, start, &cut.end_cut, styles),
            );
        }
        if let Some(extra) =
            self.stored_nested_plain_cut_frame_extra(table, row, start, &cut.end_cut, styles)
        {
            return Some(extra);
        }
        // A first object box can end at a rowspan's authenticated source
        // frame even though the span continues. Its blank closing band is
        // physical space, not another source line to consume.
        if cut.start_row != 0
            || !cut.start_cut.is_empty()
            || !cut.end_cut.is_empty()
            || cut.end_row >= usize::from(table.row_count)
            || table.common.height >= 0x8000_0000
        {
            return None;
        }
        let rows = self.resolve_row_heights(
            table,
            usize::from(table.col_count),
            usize::from(table.row_count),
            None,
            styles,
            true,
        );
        let spacing = hwpunit_to_px(table.cell_spacing as i32, self.dpi);
        let first = rows[..cut.end_row].iter().sum::<f64>() + spacing * (cut.end_row - 1) as f64;
        let minimum = hwpunit_to_px(table.common.height as i32, self.dpi);
        let total = rows.iter().sum::<f64>() + spacing * rows.len().saturating_sub(1) as f64;
        if minimum <= first || minimum >= total {
            return None;
        }
        let owns_boundary = table.cells.iter().any(|cell| {
            let sr = usize::from(cell.row);
            if cell.row_span <= 1
                || sr >= cut.end_row
                || sr + usize::from(cell.row_span) <= cut.end_row
            {
                return false;
            }
            let height =
                rows[sr..cut.end_row].iter().sum::<f64>() + spacing * (cut.end_row - sr - 1) as f64;
            let padding = cell.effective_padding(&table.padding);
            let end = self.cell_units_fitting_height(
                cell,
                table,
                styles,
                height - hwpunit_to_px(i32::from(padding.top), self.dpi),
            );
            let units = self.cell_units(cell, table, styles);
            self.stored_spanning_frame_cut_trailing_spacing(table, cell, &units, end) > 0.0
        });
        owns_boundary.then_some(minimum - first)
    }

    pub(super) fn stored_nested_object_opening_row_minimum(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        start: &[usize],
        end: &[usize],
        styles: &ResolvedStyleSet,
    ) -> Option<f64> {
        if start.iter().any(|&cut| cut > 0) || end.is_empty() {
            return None;
        }
        let order = self.indexed_row_cut_cell_order(table, row);
        let [index] = order.as_slice() else {
            return None;
        };
        let cell = &table.cells[*index];
        if cell.dirty_flag || cell.row_span != 1 || cell.height >= 0x8000_0000 {
            return None;
        }
        let [para] = cell.paragraphs.as_slice() else {
            return None;
        };
        if !para.text.trim().is_empty() {
            return None;
        }
        let child = para.controls.iter().find_map(|control| match control {
            Control::Table(child) => Some(child.as_ref()),
            _ => None,
        })?;
        let units = self.cell_units(cell, table, styles);
        let cut = Self::nested_row_projection_cut(units.get(..*end.first()?)?)?;
        if cut.start_row != 0
            || !cut.start_cut.is_empty()
            || !cut.end_cut.is_empty()
            || self.stored_object_frame_row_count(child) != Some(cut.end_row)
        {
            return None;
        }
        let minimum = hwpunit_to_px(cell.height as i32, self.dpi);
        let content = self.row_cut_content_height(table, row, start, end, styles);
        (minimum > content).then_some(minimum)
    }

    /// Return whether a row records an in-paragraph return from a positive
    /// stored vertical position to the top of a new physical frame.  This is
    /// source pagination data, not a measured-height heuristic.
    pub(crate) fn row_has_stored_vpos_frame_rewind(
        &self,
        table: &crate::model::table::Table,
        row: usize,
    ) -> bool {
        let profile = self.profile.get();
        // Direct HWPX의 physical frame reset은 문단 내부뿐 아니라 문단 사이에도
        // 저장된다. 이 profile에서는 raw in-paragraph window를 다시 검사하지 않고,
        // 선언 cell 안에서 source frame이 완결되는 동일 predicate를 사용한다.
        // 따라서 writer-local single reset은 Stage 227 수용성 검사에서 계속 제외된다.
        if profile.hwpx_stored_layout() && !profile.hwp5_origin_hwpx() {
            return self.cells_starting_on_row(table, row).filter(|cell| cell.row_span == 1)
                .any(|cell| self.direct_hwpx_cell_has_declared_stored_frame(cell, table));
        }

        let has_raw_rewind = self.cells_starting_on_row(table, row).filter(|cell| cell.row_span == 1)
            .flat_map(|cell| &cell.paragraphs)
            .any(|paragraph| {
                paragraph
                    .line_segs
                    .windows(2)
                    .any(|lines| lines[0].vertical_pos > 0 && lines[1].vertical_pos == 0)
            });
        if !has_raw_rewind {
            return false;
        }

        has_raw_rewind
    }

    /// 두 셀이 같은 저장 좌표에서 되감기면 빈 줄 쪽도 동일 물리 frame을 소유한다.
    /// 한 셀만의 overlay/local reset을 강제 쪽 나눔으로 승격하지 않는다.
    pub(super) fn cut_has_shared_stored_frame(
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        units: &[CellUnit],
        index: usize,
    ) -> bool {
        let Some(unit) = units.get(index) else {
            return false;
        };
        if index == 0 || !unit.stored_frame_break_before {
            return false;
        }
        let previous = &units[index - 1];
        let Some(prev) = cell
            .paragraphs
            .get(previous.para_idx)
            .and_then(|para| para.line_segs.get(previous.vis_end.saturating_sub(1)))
        else {
            return false;
        };
        let Some(cur) = cell
            .paragraphs
            .get(unit.para_idx)
            .and_then(|para| para.line_segs.get(unit.vis_start))
        else {
            return false;
        };
        let others: Vec<_> = table
            .cells
            .iter()
            .filter(|other| other.row == cell.row && other.col != cell.col && other.row_span == 1)
            .collect();
        !others.is_empty()
            && others.into_iter().all(|other| {
                let mut prior: Option<&crate::model::paragraph::LineSeg> = None;
                other
                    .paragraphs
                    .iter()
                    .filter(|para| para.controls.is_empty())
                    .flat_map(|para| &para.line_segs)
                    .any(|seg| {
                        let matches = prior.is_some_and(|before| {
                            before.tag
                                & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
                                == 0
                                && seg.tag
                                    & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
                                    == 0
                                && before.vertical_pos == prev.vertical_pos
                                && before.line_height == prev.line_height
                                && seg.vertical_pos == cur.vertical_pos
                                && seg.vertical_pos < before.vertical_pos
                        });
                        prior = Some(seg);
                        matches
                    })
            })
    }

    /// 재조판한 중첩 표의 마지막 본문과 뒤의 구조상 종료 줄은 함께 닫힌다.
    /// 빈 종료 문단만 다음 쪽에 남겨 본문 없는 조각을 만들지 않는다.
    /// 유닛·문단 소유는 합치지 않고 같은 수용 예산으로 두 높이를 확인한다.
    pub(super) fn nested_terminal_pair_height(
        &self,
        cell: &crate::model::table::Cell,
        units: &[CellUnit],
        index: usize,
        styles: &ResolvedStyleSet,
    ) -> Option<f64> {
        if index.checked_add(2)? != units.len() {
            return None;
        }
        let current = &units[index];
        let closing = &units[index + 1];
        if !current.mixed_nested_fragment
            || !current.mixed_nested_recursive
            || !closing.empty_spacer
            || closing.para_idx != current.para_idx + 1
        {
            return None;
        }
        let host = cell.paragraphs.get(current.para_idx)?;
        let tail = cell.paragraphs.get(closing.para_idx)?;
        // 단일 단 정의는 셀 프레임의 메타데이터이며 별도 본문 개체가 아니다.
        // 여러 단 정의와 표시 문자를 가진 다른 컨트롤은 같은 계약이 아니다.
        let mut children = host.controls.iter().filter_map(|control| match control {
            Control::Table(child) => Some(child.as_ref()),
            _ => None,
        });
        let child = children.next()?;
        if children.next().is_some()
            || host.controls.iter().any(|control| {
                !matches!(control, Control::Table(_))
                    && !crate::renderer::cell_control_is_text_metadata(control)
            })
        {
            return None;
        }
        (host.text.is_empty()
            && tail.text.is_empty()
            && tail.controls.is_empty()
            && tail.column_type == crate::model::paragraph::ColumnBreakType::None
            && tail.line_segs.len() == 1
            && self.reflowed_single_cell_child_is_fragmentable(child, styles))
        .then_some(current.height + closing.height)
    }

    pub(super) fn advance_row_cut_inner(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        start_cut: &[usize],
        avail_height: f64,
        styles: &ResolvedStyleSet,
        capacity: row_physical_band::RowCutCapacity<'_>,
    ) -> RowCutResult {
        if let Some(cut) =
            self.advance_reflow_external_row_cut(table, row, start_cut, avail_height, styles)
        {
            return cut;
        }
        let row_cells: Vec<&crate::model::table::Cell> = self
            .indexed_row_cut_cell_order(table, row)
            .into_iter()
            .filter_map(|idx| table.cells.get(idx))
            .collect();

        let mut end_cut: RowCut = Vec::with_capacity(row_cells.len());
        let mut hit_hard_break = false;
        let mut fully_consumed = true;
        let mut consumed_height = 0.0f64;
        const HARD_BREAK_REMAINING_TOLERANCE_PX: f64 = 32.0;
        let row_has_top_and_bottom_flow = row_cells
            .iter()
            .any(|cell| self.cell_has_top_and_bottom_non_inline_flow(cell));
        // [#3820 Stage 11] native HWP5의 1×1 TopAndBottom RowBreak float는 셀 문단
        // 경계의 `양수 vpos -> 0`을 실제 물리 쪽 전환으로 저장하는 경우가 있다.
        // 일반 1~2열 RowBreak 표에 적용하는 relaxed rule은 이 reset을 "공간이 남은
        // 로컬 재시작"으로 흡수하지만, p172의 `<OPTN>` 뒤 `간 특수 검사`처럼 다음
        // fragment의 내용을 기존 FootnoteArea 위에 과적재한다. 표 내부의 같은 문단
        // 줄 reset과 달리 **문단 경계** reset이고, native HWP5·empty-host float가
        // 갖는 1×1 저장 형상일 때만 relaxed rule에서 제외한다.
        let native_hwp5_single_cell_topbottom_cross_para_reset = self
            .profile
            .get()
            .hwp5_stored_pagination_layout()
            && !table.common.treat_as_char
            && matches!(
                table.layout_page_break(),
                crate::model::table::TablePageBreak::RowBreak
            )
            && matches!(
                table.common.text_wrap,
                crate::model::shape::TextWrap::TopAndBottom
            )
            && table.row_count == 1
            && table.col_count == 1
            && row_cells.len() == 1
            && row_cells[0].paragraphs.windows(2).any(|pair| {
                match (
                    pair[0].line_segs.iter().rev().find(|seg| {
                        seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
                    }),
                    pair[1].line_segs.iter().find(|seg| {
                        seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
                    }),
                ) {
                    (Some(previous), Some(current)) => {
                        previous.vertical_pos > 0 && current.vertical_pos <= 0
                    }
                    _ => false,
                }
            });
        let relaxed_hard_break = matches!(
            table.layout_page_break(),
            crate::model::table::TablePageBreak::RowBreak
        ) && (table.col_count <= 2 || table.row_count > 5)
            && !row_has_top_and_bottom_flow
            && !native_hwp5_single_cell_topbottom_cross_para_reset;
        let allow_midpage_reset_absorb =
            self.profile.get().hwpx_stored_layout() || row_has_top_and_bottom_flow;
        let rewind_internal_hard_break_orphan = self.row_has_prior_rowspan_cover(table, row);
        let rowbreak_atomic_non_inline_entry = matches!(
            table.layout_page_break(),
            crate::model::table::TablePageBreak::RowBreak
        ) && !table.common.treat_as_char;
        let source_frames_are_current = !self
            .render_normalization
            .borrow()
            .table_text_reflowed(table);
        for (i, cell) in row_cells.iter().enumerate() {
            // Parallel cells own their padding independently. A short sibling
            // with larger padding must not shorten this cell's content band.
            let avail_height = avail_height
                + capacity
                    .deltas()
                    .and_then(|deltas| deltas.get(i))
                    .copied()
                    .unwrap_or(0.0);
            let units = self.cell_units(cell, table, styles);
            // 재조판은 옛 좌표계 전체를 없애지 않는다. 그러나 그 좌표의 reset을
            // 현재 물리 컷으로 재사용할 수는 없다. 명시적인 구역·쪽·단 나누기는
            // 원본 속성 계약이므로 기존 컷 권한을 유지한다.
            let frame_cut_is_current = |index: usize| {
                source_frames_are_current
                    || units.get(index).is_some_and(|unit| {
                        unit.vis_start == 0
                            && (index == 0 || units[index - 1].para_idx != unit.para_idx)
                            && cell.paragraphs.get(unit.para_idx).is_some_and(|paragraph| {
                                paragraph.column_type
                                    != crate::model::paragraph::ColumnBreakType::None
                            })
                    })
            };
            let source_row_height = self.stored_full_width_row_source_height(table, row, styles);
            let start = start_cut.get(i).copied().unwrap_or(0).min(units.len());
            let nested_header = self.nested_continuation_header_height(cell, &units, start, styles);
            let avail_height = (avail_height - nested_header).max(0.0);
            let mut j = start;
            // [hwpx-cowork] 앞 조각이 미룬 자리차지 개체 띠는 이 조각 맨 위를 차지한다.
            // [hwpx-cowork] 2026-11-10: 어울림 띠는 옆 자리가 없을 때만(`split_cell_deferred_band_extent`).
            let mut h = self
                .split_cell_deferred_band(cell, start)
                .and_then(|band| {
                    self.split_cell_deferred_band_extent(cell, table, styles, &units, band)
                })
                .map_or(0.0, |(_, _, opening)| opening);
            let mut applied_trailing_trim = 0.0f64;
            let mut deferred_band_here = false;
            let flow_range =
                self.cell_cut_flow_range(cell, table, &units, start, units.len(), styles);
            // [#8539] `[start, j]` 를 받을 때 끝 줄간격을 빼면 `limit` 안에 드는가. 들면 뺄 몫을 준다.
            // 용량 컷과 아래 선언 상자 판정이 같은 끝 줄간격 계산을 소비한다(#7870 과 같은 원칙).
            let trimmed_capacity_fit = |j: usize, h: f64, limit: f64| -> Option<f64> {
                let u = &units[j];
                let trailing_trim = match capacity {
                    row_physical_band::RowCutCapacity::Content => self
                        .native_saved_reset_cut_trailing_trim(
                            table,
                            cell,
                            &units,
                            start,
                            j + 1,
                            styles,
                        ),
                    row_physical_band::RowCutCapacity::Physical { .. } => self
                        .row_cut_capacity_trailing_trim(table, cell, &units, start, j + 1, styles),
                };
                // [hwpx-cowork] 2026-11-27 : 끝 줄 다듬기의 갈래별 여유(0.1px·0.5px, `cell_cut_capacity_tail_trim`)는 지웠다
                // — 다듬은 높이도 같은 HU 정수 수용 규칙 하나로 견준다.
                let capacity_trim = trailing_trim;
                let trimmed_height = h + u.height - capacity_trim;
                (capacity_trim > 0.0 && crate::renderer::typeset::table_piece::cell_line_fits_hu(trimmed_height, limit, self.dpi))
                    .then_some(capacity_trim)
            };
            // [#8539] 행의 첫 조각에서 선언 상자가 이 쪽 남은 공간에 통째로 들면, 그 상자 안쪽의
            // 저장 재시작은 이 쪽의 경계가 아니다 — 지금 배치와 다른 옛 조판이 남긴 쪽 경계다
            // (law.go.kr 부양요건 9행: 선언 82.32px 가 남은 84.15px 에 들고 재시작은 51.2px 지점,
            // 한/글 2020 은 셋째 줄까지 1쪽). 상자가 쪽을 넘는 행(16418295 6행 88.83 > 73.89)이나
            // 상자 밖의 재시작(issue1937 6행)은 종전대로 저장 재시작을 쪽 경계로 따른다.
            let declared_frame_content = (start == 0)
                .then(|| {
                    self.declared_row_frame_height(table, row)
                        - hwpunit_to_px(
                            cell.effective_vertical_padding_hu(&table.padding),
                            self.dpi,
                        )
                })
                .filter(|content| {
                    *content > 0.0 && crate::renderer::typeset::table_piece::cell_line_fits_hu(*content, avail_height, self.dpi)
                });
            while j < units.len() {
                let u = &units[j];
                let current_frame_cut = frame_cut_is_current(j);
                // 시작 유닛(j==start)은 항상 소비 — 진행 보장.
                if j < flow_range.start {
                    j += 1;
                    continue;
                }
                if j >= flow_range.end {
                    j = units.len();
                    break;
                }
                if h > 0.5
                    && self
                        .nested_terminal_pair_height(cell, &units, j, styles)
                        .is_some_and(|height| h + height > avail_height + 0.5)
                {
                    break;
                }
                // [hwpx-cowork] 2026-11-10: 들지 않는 어울림(Square·Tight·Through) 개체 띠는 개체만 다음 조각
                // 맨 위로 미루고, 앵커 뒤 글줄은 채움 유닛 없이(전폭) 이 조각을 계속 채운다
                // (`split_cell_wrap_band_start`, 한/글 2022 splitCell 재저장 줄: 앵커 55440·뒤 57420·59400 앞 쪽).
                // 다음 조각의 글은 개체 옆 자리가 있으면 맨 위부터(`split_cell_deferred_band_extent`).
                // 뒤에 들어가는 글줄이 없으면 아래 종전 경로(띠 앞에서 끊기)로 간다.
                if j > start && !deferred_band_here {
                    if let Some((band_end, object_bottom)) =
                        self.split_cell_wrap_band_start(cell, table, &units, j, h).or_else(|| {
                            self.split_cell_atomic_table_band_start(
                                cell, table, styles, &units, j, h, avail_height,
                            )
                        })
                    {
                        if !crate::renderer::typeset::table_piece::cell_line_fits_hu(object_bottom, avail_height, self.dpi) {
                            let mut k = band_end;
                            let mut hk = h;
                            while k < units.len()
                                && !units[k].hard_break_before
                                && !units[k].stored_frame_break_before
                                && units[k].vis_start < units[k].vis_end
                                && units[k].nested_row.is_none()
                                && !units[k].mixed_nested_fragment
                            {
                                let line_h = units[k].height;
                                if crate::renderer::typeset::table_piece::cell_line_fits_hu(hk + line_h, avail_height, self.dpi) {
                                    hk += line_h;
                                    k += 1;
                                    continue;
                                }
                                // 쪽 끝 줄은 줄 간격 없이 글 높이만 들어가면 된다(자리차지 미룸 경로와 같은 셈).
                                let spacing = cell
                                    .paragraphs
                                    .get(units[k].para_idx)
                                    .and_then(|para| {
                                        para.line_segs.get(units[k].vis_end.saturating_sub(1))
                                    })
                                    .map(|seg| hwpunit_to_px(seg.line_spacing.max(0), self.dpi))
                                    .unwrap_or_else(|| {
                                        self.stored_span_line_tail_spacing(&units[k])
                                    });
                                if crate::renderer::typeset::table_piece::cell_line_fits_hu(hk + line_h - spacing, avail_height, self.dpi) {
                                    hk += line_h - spacing;
                                    k += 1;
                                }
                                break;
                            }
                            if k > band_end && k < units.len() {
                                super::super::split_cell_deferred_bands_insert(
                                    *cell as *const crate::model::table::Cell as usize,
                                    k,
                                    j,
                                );
                                deferred_band_here = true;
                                h = hk;
                                j = k;
                                break;
                            }
                        }
                    }
                }
                // Square/Tight/Through control의 filler는 실제 개체의 점유 range다.
                // 이미 본문을 소비한 조각에는 전체 요구 높이가 fit할 때만 entry를
                // 둔다. Picture는 entry 조각만 소유하므로 clip으로 잘린 부분을
                // 되찾을 수 없고, Shape는 내부 내용을 이어 그리더라도 새 쪽에
                // 들어갈 개체의 첫 filler만 앞 쪽에 남겨서는 안 된다. 페이지보다
                // 큰 개체의 fresh fragment(start/h==0)는 기존 progress를 보존한다.
                // [hwpx-cowork] 2026-11-09 K1: 미룰 수 있는 자리차지 개체 띠(`split_cell_band_is_deferrable`)는 여기서
                // 조각을 끊지 않고 아래 미룸 경로가 띠를 통째로 다음 조각에 넘긴 뒤 뒤 글줄로 이 조각을 채운다
                // (fork 규칙 — 한/글 2022 재저장 splitCell pic/rect TOP_AND_BOTTOM: 앵커 줄·뒤 두 줄이 앞 쪽, 그림은
                // 다음 쪽 맨 위, 그 뒤 줄 vpos 6000). 개체를 앞 조각에 일부만 두지 않는다는 이 검사의 뜻은 같다.
                if rowbreak_atomic_non_inline_entry
                    && h > 0.5
                    && (deferred_band_here || !self.split_cell_band_is_deferrable(cell, table, u))
                {
                    if let Some(control_end) =
                        Self::entering_non_inline_control_range_end(&units, j)
                    {
                        let control_height: f64 =
                            units[j..control_end].iter().map(|unit| unit.height).sum();
                        if h + control_height > avail_height + 0.5 {
                            break;
                        }
                    }
                }
                if h > 0.0
                    && Self::block_following_host_needs_fresh_band(
                        cell,
                        &units,
                        j,
                        avail_height - h,
                    )
                {
                    break;
                }
                if self.should_defer_overflowing_top_and_bottom_entry(u, j, start, h, avail_height)
                {
                    break;
                }
                // [Task #1658] 미세 fragment 낭비 페이지 방지: 거대 셀이 페이지를 가로질러 분할될
                // 때 셀 내용 vpos reset(hard_break_before)이 촘촘하면, 잔여공간이 충분한데도 reset 마다
                // 페이지를 끊어 2줄 이하만 담은 낭비 페이지가 양산된다(법령 별표 거대 셀:
                // 별표1 5→4쪽, 산업통상부 별표4 33→27쪽). 흡수 임계: continuation(start>0, 셀 중간
                // 조각)은 ≤3 유닛, fresh(start==0)는 ≤2 유닛. continuation 의 reset 은 셀 내부
                //
                //
                // fresh 의 ≤2 는 #1488(가시 문단 사이 reset 3유닛 후 보존)을 깨지 않도록 유지한다.
                let waste_thresh = if start > 0 { 3 } else { 2 };
                let tiny_fragment_waste = j <= start + waste_thresh
                    && !u.empty_spacer
                    && h + u.height <= avail_height
                    && avail_height - h > HARD_BREAK_REMAINING_TOLERANCE_PX;
                // HWPX 저장 reset은 문단 내부에서 양수 vpos가 0으로 되감기고,
                // 그 행의 유일한 가시 source cell이 그 reset을 소유할 때만 물리
                // 조각 경계 권한을 갖는다. 여러 가시 셀 중 하나의 reset은 셀 로컬
                // cursor이므로 행 전체를 앞당겨 자르지 않고 일반 capacity cut에
                // 맡긴다. 한 셀에 저장 reset이 여러 개인 continuation stream은
                // 기존처럼 mid-page absorb 판정이 행과 잔여 공간을 함께 검증한다.
                let follows_single_cell_nested_host = u
                    .para_idx
                    .checked_sub(1)
                    .and_then(|para_idx| cell.paragraphs.get(para_idx))
                    .is_some_and(Self::paragraph_hosts_single_cell_nested_table);
                let hwpx_local_reset_stream = self.profile.get().hwpx_stored_layout()
                    && !table.common.treat_as_char
                    && matches!(
                        table.layout_page_break(),
                        crate::model::table::TablePageBreak::RowBreak
                    )
                    && table.row_count == 1
                    && table.col_count == 1
                    && row_cells.len() == 1
                    && start > 0
                    && units
                        .iter()
                        .filter(|unit| unit.stored_frame_break_before)
                        .nth(1)
                        .is_some();
                // 원시 저장 행들의 합으로 입증된 첫 표 frame은 ordinary-row
                // scanner도 block scanner와 같은 컷에서 멈춰야 한다.
                let declared_saved_frame_break = u.stored_frame_break_before
                    && j.checked_sub(1)
                        .and_then(|index| {
                            let previous = &units[index];
                            cell.paragraphs
                                .get(previous.para_idx)
                                .and_then(|p| p.line_segs.get(previous.vis_end.saturating_sub(1)))
                        })
                        .is_some_and(|previous| {
                            self.stored_row_reset_closes_declared_frame(cell, table, previous)
                        });
                let body_frame_reset = current_frame_cut
                    && u.page_frame_reset_before
                    && self.stored_cell_reset_closes_body(
                        cell,
                        table,
                        u.para_idx,
                        u.vis_start,
                        styles,
                    );
                let plain_zero_origin_boundary =
                    cell.paragraphs.get(u.para_idx).is_some_and(|para| {
                        self.stored_plain_zero_origin_line_boundary(cell, table, para, u.vis_start)
                    });
                // 부모에 투영된 행의 시작은 자식이 인증한 물리 프레임일 수 있다.
                // 표식만 믿지 않고 원래 자식 컷까지 같은 공통 조회로 추적한다.
                let nested_source_frame = u.stored_frame_break_before
                    && self.stored_nested_object_unit_frame_break(cell, table, j, styles);
                // 한 저장 줄이 자식 표 전체를 소유하면, 행으로 펼친 뒤에도 그
                // 줄의 쪽 시작을 유지한다. 현재 잔여에는 안 들어가지만 새 밴드에는
                // 전부 들어가는 원본 표에만 적용하며 큰 표의 행 분할은 보존한다.
                let stored_inline_row_frame_break = self
                    .stored_inline_row_frame_content_height(table, cell, &units, j, styles)
                    .is_some_and(|height| {
                        crate::renderer::typeset::table_piece::cell_line_fits_hu(height, avail_height, self.dpi)
                            && !crate::renderer::typeset::table_piece::cell_line_fits_hu(h + height, avail_height, self.dpi)
                    })
                    || self
                        .stored_native_inline_following_frame_height(table, cell, &units, j, styles)
                        .is_some_and(|height| {
                            !crate::renderer::typeset::table_piece::cell_line_fits_hu(
                                h + height,
                                avail_height,
                                self.dpi,
                            )
                        });
                // 표 전체가 여러 저장 프레임을 가진다는 사실만으로 각 문단의
                // 원점 되감김을 현재 쪽의 강제 끝으로 보지 않는다. 해당 경계의
                // 선언·본문·공유 셀 소유가 입증되지 않으면 실제 가용 높이로 나눈다.
                let strict_saved_frame_break = current_frame_cut
                    && u.stored_frame_break_before
                    && (plain_zero_origin_boundary
                        || body_frame_reset
                        || nested_source_frame
                        || self.stored_joint_zero_origin_boundary(cell, table)
                            == Some((u.para_idx, u.vis_start))
                        || declared_saved_frame_break
                        || self.cut_starts_saved_zero_origin_text_frame(table, cell, &units, j)
                        || (j == 1
                            && start == 0
                            && self.native_saved_two_line_row_frame(table, row, styles))
                        || u.mixed_nested_recursive
                        || follows_single_cell_nested_host
                        || (self.profile.get().hwpx_stored_layout()
                            && self.row_has_stored_vpos_frame_rewind(table, row)
                            && self.row_has_single_visible_source_cell(table, row, styles)
                            && !hwpx_local_reset_stream));
                // [#5880] 직접 HWPX RowBreak 칸의 문단 경계 vpos 리셋은
                // 한글이 저장한 쪽 프레임이다(2737927: p18 끝 70231HU ≈ 본문
                // 높이에서 p19 vpos=0 되감김). relaxed 규칙이 이것을 "공간이
                // 남은 로컬 재시작"으로 흡수하면 컷이 한글 경계를 몇 줄 지나쳐,
                // 후속 조각 전부가 사다리 스냅과 어긋나며 말미 줄·표가 clip
                // 소실된다. 판별자는 리셋까지 쌓인 높이 — 진짜 쪽 프레임은
                // 예산의 큰 몫(≥70%)을 채우고, 기계 문서의 촘촘한 로컬 리셋
                // (#1658 낭비쪽 회귀의 근거)은 h 가 작아 걸리지 않는다.
                let hwpx_page_scale_cross_para_reset = current_frame_cut && self.profile.get().hwpx_stored_layout()
                    && !table.common.treat_as_char
                    && matches!(
                        table.layout_page_break(),
                        crate::model::table::TablePageBreak::RowBreak
                    )
                    && row_cells.len() == 1
                    // 쪽 프레임은 표 전체의 행 수가 아니라, 이 행을 단독으로
                    // 차지하는 전폭 셀에 속한다. 여러 행 표의 전폭 본문도 같다.
                    && cell.row as usize == row
                    && cell.row_span == 1
                    && cell.col == 0
                    && cell.col_span == table.col_count
                    && !u.empty_spacer
                    && h >= avail_height * 0.7;
                let shared_empty_frame = current_frame_cut
                    && self.profile.get().hwp5_stored_pagination_layout()
                    && u.empty_spacer
                    && Self::cell_has_stored_line_segs(cell)
                    && Self::cut_has_shared_stored_frame(cell, table, &units, j);
                // [#6923] 같은 판별을 HWP5 저장 조판에도 준다. `148738070` 은 본문 전체를
                // 1칸 RowBreak 표로 감싼 보도자료이고, 한/글이 적어 둔 쪽 경계가 **빈 문단**
                // 의 vpos 되감김이다(p70 끝 68190HU → p71 vpos=0). 빈 문단의 되감김은
                // `reset_before`(hard break)로 올리지 않는 계약이라(#2430: 기계 문서의 촘촘한
                // 로컬 리셋이 쪽을 낭비했다) 컷이 그 경계를 지나쳐 다음 쪽 몫인 `4 기대효과`
                // 제목과 5줄을 같은 쪽에 실었다 — 본문 바닥을 넘어 용지 밖까지 나갔다.
                //
                // 판별자는 HWPX 쪽과 같다: **되감김까지 쌓인 높이**. 진짜 쪽 프레임은 예산의
                // 큰 몫(≥70%)을 채우고(이 문서 740.7/924.6 = 80%), 촘촘한 로컬 리셋은 h 가
                // 작아 걸리지 않는다. 빈 문단이라도 저장 프레임 되감김이면 경계다.
                // A physical frame belongs to the current source cell, not to
                // the topology of the enclosing table. A full-width cell in a
                // multi-row table has the same page-scale rewind contract as
                // the sole cell of a 1x1 table.
                let hwp5_page_scale_cross_para_reset = current_frame_cut && self
                    .profile
                    .get()
                    .hwp5_stored_pagination_layout()
                    && !table.common.treat_as_char
                    && matches!(
                        table.layout_page_break(),
                        crate::model::table::TablePageBreak::RowBreak
                    )
                    // 최소 선언 상자 또는 실제 저장 프레임의 일치하는 전진 끝이
                    // 물리 소유를 입증한다. 내용 합과 저장 끝이 다른 로컬 reset은 제외한다.
                    && ((table.row_count == 1 && table.col_count == 1)
                        || source_row_height.is_some_and(|height| height >= h)
                        || self.stored_empty_restart_closes_source_flow(
                            table, cell, &units, j, styles,
                        ))
                    && row_cells.len() == 1
                    // 저장 프레임 신호는 `stored_frame_break_before` 가 아니라 **되감김
                    // 기하**(`page_frame_reset_before`)로 읽는다. 전자는 겹치는 줄 상자
                    // 문단(이 문서 p46→p47: 64613+1400 → 65173)도 참이라 쪽 경계가 아닌
                    // 자리에서 컷이 끊긴다(쪽수 7→8 회귀 실측).
                    && u.page_frame_reset_before
                    && h >= avail_height * 0.7;
                let strict_saved_frame_break = strict_saved_frame_break
                    || stored_inline_row_frame_break
                    || hwpx_page_scale_cross_para_reset
                    || hwp5_page_scale_cross_para_reset
                    || shared_empty_frame
                    || (current_frame_cut
                        && u.page_frame_reset_before
                        && self.stored_shared_cell_frame(table, cell, j, styles));
                // [#7870] 저장 되감김이 relaxed 규칙으로 흡수되는지 볼 때도 아래 용량 컷과
                // 같은 점유 높이를 쓴다. 중첩 표 atom 의 상자 아래 이송 여백은 쪽
                // 바닥 예산에 들지 않는다 — 편람 289쪽 TAC 4×4 표는 이 여백 17px 때문에만
                // 남은 공간을 넘어, 한/글이 그 쪽에 앉힌 표를 저장 되감김 자리에서 넘겼다.
                let source_opening_height = self
                    .stored_mixed_opening_frame(table, cell, styles, start, j + 1)
                    .map(|frame| {
                        let (_, _, top, bottom) =
                            self.resolve_stored_nested_cell_padding(cell, table, styles);
                        frame.physical_height - top - bottom
                    });
                // 첫 원본 상자의 빈 띠도 내용 수용 전에 같은 예산에서 예약한다.
                if j > start
                    && source_opening_height.is_some_and(|height| {
                        !crate::renderer::typeset::table_piece::cell_line_fits_hu(height, avail_height, self.dpi)
                    })
                {
                    break;
                }
                let unit_fit_height = u.height - self.nested_atom_invisible_tail(cell, u, styles);
                unit_diagnostics::trace_reset_cut(
                    cell,
                    (start, j),
                    (h, avail_height),
                    u,
                    strict_saved_frame_break,
                    || self.stored_cut_has_zero_before_origin(cell, table, styles, j),
                );
                unit_diagnostics::trace_reset_owners(
                    cell,
                    (start, j),
                    u,
                    &[
                        ("source_current", current_frame_cut),
                        ("body", body_frame_reset),
                        ("declared", declared_saved_frame_break),
                        ("plain_zero", plain_zero_origin_boundary),
                        ("nested_source", nested_source_frame),
                        ("following_nested", follows_single_cell_nested_host),
                        ("hwp_scale", hwp5_page_scale_cross_para_reset),
                        ("hwpx_scale", hwpx_page_scale_cross_para_reset),
                        ("shared_empty", shared_empty_frame),
                        ("strict", strict_saved_frame_break),
                    ],
                );
                // [hwpx-cowork] 2026-11-26 Axis A: 한/글 2022 는 HWPX 표 칸을 열 때 모두 dirty=1 로
                // 다시 조판한다(실측 a0·a1 244/244건·a4 4999HU 3줄 수용).
                // 일반 글줄 칸의 낡은 저장 vpos=0 되감김은 다음 줄이 정확 HU 닫힌 상한 안에
                // 실제로 들어갈 때만 무시한다(1HU 초과 two-3361 이 0.03px 용량 관용에 삼켜지지 않게).
                let hwpx_plain_ignores_stale_reset = table.common.hwpx_size_rule
                    && !self.profile.get().hwp5_stored_pagination_layout()
                    && !table.common.treat_as_char
                    && !u.empty_spacer
                    && u.vis_start < u.vis_end
                    && u.nested_row.is_none()
                    && u.nested_table_fragment.is_none()
                    && !u.mixed_nested_fragment
                    && !u.top_and_bottom_flow
                    && u.non_inline_control_range.is_none()
                    && !nested_source_frame
                    && !stored_inline_row_frame_break
                    && {
                        // `u.following_line_advance` 는 `u.height` 안에 실제로 포함된 뒤 줄간격만
                        // 가진다(셀 마지막 줄은 0). raw `seg.line_spacing` 을 다시 빼면 마지막 줄에서
                        // 줄간격이 이중 차감되어 1HU 초과(two-3361)가 통과해 버린다.
                        let min_need = (u.height - u.following_line_advance).max(0.0);
                        crate::renderer::px_to_hwpunit(h + min_need, self.dpi)
                            <= crate::renderer::px_to_hwpunit(avail_height, self.dpi)
                    };
                if j > start
                    && !hwpx_plain_ignores_stale_reset
                    && ((current_frame_cut && u.hard_break_before)
                        || body_frame_reset
                        || hwp5_page_scale_cross_para_reset
                        || shared_empty_frame)
                    && (strict_saved_frame_break
                        || ((!relaxed_hard_break
                            || (!u.empty_spacer
                                && h + unit_fit_height > avail_height
                                && !declared_frame_content.is_some_and(|content| {
                                    !crate::renderer::typeset::table_piece::cell_line_fits_hu(content, h, self.dpi)
                                        && trimmed_capacity_fit(j, h, content).is_some()
                                })))
                            && !units[start..j].iter().all(|unit| unit.empty_spacer)
                            && !tiny_fragment_waste))
                {
                    if !strict_saved_frame_break
                        && self.should_absorb_midpage_saved_vpos_reset(
                            table,
                            u,
                            h,
                            avail_height,
                            allow_midpage_reset_absorb,
                        )
                    {
                        h += u.height;
                        j += 1;
                        continue;
                    }
                    if rewind_internal_hard_break_orphan
                        && !self
                            .stored_paragraph_allows_orphan_split(table, cell, &units, j, styles)
                    {
                        Self::rewind_rowbreak_orphan_before_hard_break(
                            table,
                            &units,
                            start,
                            avail_height,
                            rewind_internal_hard_break_orphan,
                            &mut j,
                            &mut h,
                        );
                    }
                    if std::env::var("RHWP_DIAG_6368").is_ok() {
                        let over = h + u.height - avail_height;
                        if over > 0.0 && over <= 2.0 {
                            eprintln!(
                                "DIAG_6368 hard-cut pi={} j={} start={} h={:.2} u_h={:.2} avail={:.2} over={:.2}",
                                u.para_idx, j, start, h, u.height, avail_height, over
                            );
                        }
                    }
                    hit_hard_break = true;
                    break;
                }
                // [#6368] 기본 용량 컷의 부동소수 끝자리 관용. hwpctl_API Example
                // 코드 상자의 마지막 줄은 유닛 합 vs 예산 차이가 0.0267px — 그
                // 끝자리 초과만으로 한글과 달리 다음 쪽으로 이월되어 9개 쪽 경계의
                // 줄 소유가 연쇄로 어긋났다. 관용 폭은 상수 문서 참조(0.5 는 실초과
                // 0.19·0.4px 까지 삼켜 겹침·고아 가드 회귀를 냈다).
                let candidate_height = source_opening_height.unwrap_or(h + u.height);
                // [hwpx-cowork] 2026-11-27 : 규칙 — 칸 줄 수용(HU 정수, 저장 줄 유무 무관).
                let candidate_fits = crate::renderer::typeset::table_piece::cell_line_fits_hu(
                    candidate_height,
                    avail_height,
                    self.dpi,
                );
                // [hwpx-cowork] 들어가지 않는 자리차지 개체 띠는 다음 조각으로 미루고 뒤 글줄로 이 조각을
                // 계속 채운다(`split_cell_band_is_deferrable`). 쪽 끝 줄은 줄 간격 없이 글 높이만 들어가면 된다.
                // 뒤에 들어가는 글줄이 없으면 종전대로 띠 앞에서 끊는다.
                if j > start
                    && !deferred_band_here
                    && !candidate_fits
                    && self.split_cell_band_is_deferrable(cell, table, u)
                {
                    let mut k = j + 1;
                    let mut hk = h;
                    while k < units.len()
                        && !units[k].hard_break_before
                        && !units[k].stored_frame_break_before
                        && units[k].vis_start < units[k].vis_end
                        && units[k].nested_row.is_none()
                        && !units[k].mixed_nested_fragment
                    {
                        let line_h = units[k].height;
                        if crate::renderer::typeset::table_piece::cell_line_fits_hu(hk + line_h, avail_height, self.dpi) {
                            hk += line_h;
                            k += 1;
                            continue;
                        }
                        let spacing = cell
                            .paragraphs
                            .get(units[k].para_idx)
                            .and_then(|para| para.line_segs.get(units[k].vis_end.saturating_sub(1)))
                            .map(|seg| hwpunit_to_px(seg.line_spacing.max(0), self.dpi))
                            // [hwpx-cowork] 2026-11-09 저장 줄 없는(NO_LS) 문단은 0.9.0 유닛 원장의 줄 뒤 전진을 쓴다
                            // (fork 는 합성 줄이 있어 위 값으로 같은 몫을 뺐다).
                            .unwrap_or_else(|| self.stored_span_line_tail_spacing(&units[k]));
                        if crate::renderer::typeset::table_piece::cell_line_fits_hu(hk + line_h - spacing, avail_height, self.dpi) {
                            hk += line_h - spacing;
                            k += 1;
                        }
                        break;
                    }
                    if k > j + 1 && k < units.len() {
                        super::super::split_cell_deferred_bands_insert(
                            *cell as *const crate::model::table::Cell as usize,
                            k,
                            j,
                        );
                        deferred_band_here = true;
                        h = hk;
                        j = k;
                        break;
                    }
                }
                if j > start && !candidate_fits {
                    if std::env::var("RHWP_DIAG_6368").is_ok() {
                        let over = h + u.height - avail_height;
                        if over <= 2.0 {
                            eprintln!(
                                "DIAG_6368 cap-cut pi={} j={} start={} h={:.2} u_h={:.2} avail={:.2} over={:.2}",
                                u.para_idx, j, start, h, u.height, avail_height, over
                            );
                        }
                    }
                    // [#5920] 마지막으로 놓이는 중첩 표 atom 유닛이 **상자 아래
                    // 보이지 않는 이송 여백** 때문에만 예산을 넘으면 현재 쪽에
                    // 앉힌다. 보이는 상자는 본문 안에 들어가므로 한글과 같은 쪽에
                    // 놓이고 여백만 쪽 경계 밖으로 흘린다. `h` 에는 가시 높이만
                    // 더해 조각 높이가 본문을 침범하지 않게 한다 —
                    // `native_multirow_saved_reset_trailing_trim` 과 같은 부기.
                    let nested_atom_tail = self.nested_atom_invisible_tail(cell, u, styles);
                    if nested_atom_tail > 0.0 && h + u.height - nested_atom_tail <= avail_height {
                        h += (u.height - nested_atom_tail).max(0.0);
                        j += 1;
                        break;
                    }
                    // [hwpx-cowork] 2026-12-22 ups093b: 안쪽 표의 온전한 행 유닛도 바깥 행과 같은 판단으로 받는다(행 하나 칸 조판 — 내용이 남은 높이에
                    // 다 들고 선언 꼬리가 1282HU 이하면 남은 높이에서 닫는다).
                    if self.nested_row_unit_closes_in_rest(cell, u, avail_height - h, styles) {
                        h = avail_height;
                        j += 1;
                        break;
                    }
                    // [#3931] 저장 reset 직전 마지막 가시 줄의 trailing 공백을
                    // 물리 쪽 경계에서 제외하면 예산에 들어가는 경우, 그 줄까지
                    // 현 조각에 넣고 다음 문단 hard break 직전에서 멈춘다. source
                    // frame tail 흡수보다 먼저 적용해 본문 하단 침범을 피한다.
                    if let Some(capacity_trim) = trimmed_capacity_fit(j, h, avail_height) {
                        applied_trailing_trim = capacity_trim.min(u.height);
                        h += u.height - applied_trailing_trim;
                        j += 1;
                        hit_hard_break = true;
                        break;
                    }

                    // source frame tail은 원본 LINE_SEG가 직접 소유한다. 셀 텍스트
                    // 편집 뒤에는 reflow suffix가 같은 tag/metrics를 계승할 수 있어
                    // line segment만으로는 원본과 구별되지 않는다. 편집 관문이 남긴
                    // provenance가 있을 때는 일반 capacity cut으로 새 줄을 분할한다.
                    if self.profile.get().hwp5_stored_pagination_layout()
                        && capacity.allows_stored_tail()
                        && !self
                            .render_normalization
                            .borrow()
                            .table_text_reflowed(table)
                    {
                        if let Some((absorbed_h, absorbed_j)) =
                            Self::absorb_tail_before_stored_frame_break(&units, j, h, avail_height)
                        {
                            h = absorbed_h;
                            j = absorbed_j;
                            hit_hard_break = true;
                            break;
                        }
                    }
                    if Self::rewind_rowbreak_mixed_nested_table_tail_for_fresh_page(
                        table,
                        &units,
                        start,
                        self.current_body_area.get().3.max(avail_height),
                        &mut j,
                        &mut h,
                    ) {
                        break;
                    }
                    // [#1921] sliver 흡수는 with_row_offsets 경로에만 적용한다. 이 walk 는
                    // relaxed_hard_break(hard-break 조건부 무시) 의미론이라 다음 break 로의
                    // 흡수가 비정상 경계를 강제한다(86712 공식PDF 65→66 회귀 실증).
                    break;
                }
                if j > start
                    && Self::would_orphan_non_inline_flow_before_spacer(&units, j, h, avail_height)
                {
                    // TopAndBottom 개체만 쪽 하단에 남기고 뒤 spacer 를 다음 쪽으로 보내면
                    // 기준 렌더러와 달리 그림이 한 쪽 앞당겨진다. 개체+spacer 묶음이 함께
                    // 들어가지 못할 때는 개체 유닛부터 다음 조각에서 시작하게 한다.
                    break;
                }
                h += u.height;
                j += 1;
            }
            if j < units.len()
                && Self::rewind_rowbreak_orphan_heading_before_recursive_block(
                    table,
                    &units,
                    start,
                    avail_height,
                    &mut j,
                    &mut h,
                )
            {
                // 짧은 제목만 현재 쪽에 남고 뒤의 page-scale 재귀 block이 다음 쪽으로
                // 넘어가는 경우, 제목도 같은 source block의 첫 unit으로 넘긴다.
            }
            if j < units.len()
                && Self::rewind_rowbreak_fragment_tail_before_topandbottom_flow(
                    table,
                    &units,
                    start,
                    avail_height,
                    &mut j,
                    &mut h,
                )
            {
                // 뒤 TopAndBottom 개체 앞의 텍스트박스 꼬리 fragment 를 다음 조각에
                // 남겨 continuation 에서 선행 설명 박스가 사라지지 않게 한다.
            }
            // [hwpx-cowork] 2026-11-10: 앵커 첫 줄을 미는 나눌 수 있는 중첩 표는 쪼개지 않고 문단째 다음 조각
            // (`rewind_split_cell_line_pushing_nested_table`, 한/글 2022 splitCell 중첩 표).
            if j < units.len() {
                let fresh_height = self.current_body_area.get().3.max(avail_height);
                self.rewind_split_cell_line_pushing_nested_table(
                    cell,
                    table,
                    styles,
                    &units,
                    start,
                    fresh_height,
                    &mut j,
                    &mut h,
                );
            }
            if j < units.len() {
                // [#8472] 자리차지 그림의 몫은 그 그림을 단 문단의 글줄과 한 덩어리다.
                // 문단 글줄만 이 조각에 두고 그림 몫을 다음 조각으로 넘기면 그림이 앵커 문단과
                // 떨어져 다음 쪽 첫머리로 흐른다. 한/글은 그 문단부터 다음 조각에서 시작한다.
                Self::rewind_topandbottom_anchor_lines(cell, &units, start, &mut j, &mut h);
            }
            if j < units.len()
                && units[j..].iter().enumerate().any(|(offset, unit)| {
                    unit.hard_break_before && frame_cut_is_current(j + offset)
                })
                && Self::rewind_rowbreak_tail_before_pending_hard_break(
                    table,
                    &units,
                    start,
                    avail_height,
                    &mut j,
                    &mut h,
                )
            {
                hit_hard_break = true;
            }
            // [hwpx-cowork]·. 첫 문단 보호/둘째 문단 보호에서
            // 한/글 뒤 문단은 16709/16988HU. 선택한 칸별 컷을 그리기와 이어받기에 전달한다.
            if let Some(kept) = self.plain_cell_keep_cut(table, cell, &units, start, j, styles)
                .filter(|&kept| kept < j)
            {
                h += applied_trailing_trim - units[kept..j].iter().map(|u| u.height).sum::<f64>();
                applied_trailing_trim = 0.0;
                j = kept;
            }
            let trailing_trim = match capacity {
                row_physical_band::RowCutCapacity::Content => {
                    self.native_saved_reset_cut_trailing_trim(table, cell, &units, start, j, styles)
                }
                row_physical_band::RowCutCapacity::Physical { .. } => {
                    self.physical_cut_trailing_trim(table, cell, &units, start, j, styles)
                }
            };
            // The capacity branch has already removed the selected tail.
            // Restore that amount before applying the final cut's shared trim:
            // a later orphan rewind may have changed its closing unit.
            h = (h + applied_trailing_trim - trailing_trim).max(0.0);
            if j > start {
                h += nested_header;
            }
            if j < units.len() {
                fully_consumed = false;
            }
            if h > consumed_height {
                consumed_height = h;
            }
            end_cut.push(j);
        }
        RowCutResult {
            end_cut,
            hit_hard_break,
            fully_consumed,
            consumed_height,
            physical_height: None,
        }
    }

    /// [Task #1025] 행블록 컷 — rowspan(rs>1) 셀로 묶인 연속 행 블록 `[b_start, b_end)`
    /// 의 셀을 `(row, col)` 안정 순서로 순회하며 CellUnit(줄/중첩 atom) 단위로 진행한다.
    /// `advance_row_cut` 의 블록 일반화: 블록을 걸친 rs>1 셀 + 블록 내 각 행의 셀을 모두
    /// 포함한다. rs>1 라벨 셀은 첫 조각(start_cut 비었을 때)에서 전량 소비되고, 연속
    /// 조각에선 시작 인덱스가 이미 끝이라 0 유닛 진행 → 렌더 공란(한컴 정답).
    /// 거대 `row_span==1` 셀은 줄 단위로 페이지 경계까지 채우고 잔여를 다음 조각으로 넘긴다.
    ///
    /// 셀 순서·인덱스는 `row_block_content_height` / 렌더러와 공유하는 단일 정의다.
    /// 단일 비-rowspan 행(`b_end==b_start+1`, 블록 내 rs>1 셀 없음)에서는
    /// `advance_row_cut` 과 동일 결과를 낸다(회귀 0).
    pub(crate) fn advance_row_block_cut(
        &self,
        table: &crate::model::table::Table,
        b_start: usize,
        b_end: usize,
        start_cut: &[usize],
        avail_height: f64,
        styles: &ResolvedStyleSet,
    ) -> RowCutResult {
        let mut cells = Self::row_block_cells(table, b_start, b_end);
        // 안정 순서: (row, col) 오름차순.
        cells.sort_by_key(|c| (c.row, c.col));

        let mut end_cut: RowCut = Vec::with_capacity(cells.len());
        let mut hit_hard_break = false;
        let mut fully_consumed = true;
        let mut consumed_height = 0.0f64;
        const HARD_BREAK_REMAINING_TOLERANCE_PX: f64 = 32.0;
        let block_has_top_and_bottom_flow = cells
            .iter()
            .any(|cell| self.cell_has_top_and_bottom_non_inline_flow(cell));
        let relaxed_hard_break = matches!(
            table.layout_page_break(),
            crate::model::table::TablePageBreak::RowBreak
        ) && (table.col_count <= 2 || table.row_count > 5)
            && !block_has_top_and_bottom_flow;
        let allow_midpage_reset_absorb =
            self.profile.get().hwpx_stored_layout() || block_has_top_and_bottom_flow;
        let cell_spacing_px = hwpunit_to_px(table.cell_spacing as i32, self.dpi);
        let mut row_y = 0.0;
        let mut prev_row: Option<u16> = None;
        let mut prev_row_h = 0.0;
        for (i, cell) in cells.iter().enumerate() {
            if prev_row.is_some_and(|row| row != cell.row) {
                row_y += prev_row_h + cell_spacing_px;
                prev_row_h = 0.0;
            }
            prev_row = Some(cell.row);
            let cell_avail = (avail_height - row_y).max(0.0);
            let units = self.cell_units(cell, table, styles);
            let start = start_cut.get(i).copied().unwrap_or(0).min(units.len());
            let nested_header = self.nested_continuation_header_height(cell, &units, start, styles);
            let cell_avail = (cell_avail - nested_header).max(0.0);
            let mut j = start;
            let mut h = 0.0f64;
            let flow_range =
                self.cell_cut_flow_range(cell, table, &units, start, units.len(), styles);
            while j < units.len() {
                let u = &units[j];
                // 시작 유닛(j==start)은 항상 소비 — 진행 보장.
                if j < flow_range.start {
                    j += 1;
                    continue;
                }
                if j >= flow_range.end {
                    j = units.len();
                    break;
                }
                if self.should_defer_overflowing_top_and_bottom_entry(u, j, start, h, cell_avail) {
                    break;
                }
                if h > 0.5
                    && self
                        .nested_terminal_pair_height(cell, &units, j, styles)
                        .is_some_and(|height| h + height > cell_avail + 0.5)
                {
                    break;
                }
                // 블록 스캔도 셀별 같은 원본 호스트 점유를 소비한다. 다른 행의
                // 높이를 차감한 cell_avail과 블록 전체 예산을 혼용하지 않는다.
                let inline_owner_break = self
                    .stored_inline_row_frame_content_height(table, cell, &units, j, styles)
                    .is_some_and(|height| {
                        crate::renderer::typeset::table_piece::cell_line_fits_hu(height, cell_avail, self.dpi)
                            && !crate::renderer::typeset::table_piece::cell_line_fits_hu(h + height, cell_avail, self.dpi)
                    });
                let strict_saved_frame_break = u.stored_frame_break_before || inline_owner_break;
                if j > start
                    && u.hard_break_before
                    && (strict_saved_frame_break
                        || ((!relaxed_hard_break
                            || (!u.empty_spacer
                                && (h + u.height > avail_height
                                    || avail_height - h <= HARD_BREAK_REMAINING_TOLERANCE_PX)))
                            && !units[start..j].iter().all(|unit| unit.empty_spacer)))
                {
                    if !strict_saved_frame_break
                        && self.should_absorb_midpage_saved_vpos_reset(
                            table,
                            u,
                            h,
                            avail_height,
                            allow_midpage_reset_absorb,
                        )
                    {
                        h += u.height;
                        j += 1;
                        continue;
                    }
                    if !self.stored_paragraph_allows_orphan_split(table, cell, &units, j, styles) {
                        Self::rewind_rowbreak_orphan_before_hard_break(
                            table,
                            &units,
                            start,
                            avail_height,
                            false,
                            &mut j,
                            &mut h,
                        );
                    }
                    hit_hard_break = true;
                    break;
                }
                // [#6368] `advance_row_cut_inner` 기본 컷과 같은 부동소수 끝자리
                // 관용(80168_regulatory 실측 0.0133px) — 끝자리 초과만으로 마지막
                // 줄이 다음 쪽으로 이월되지 않게 한다. 관용 폭은 상수 문서 참조.
                // [hwpx-cowork] 2026-11-27 : 규칙 — 칸 줄 수용(HU 정수, 저장 줄 유무 무관).
                if j > start
                    && !crate::renderer::typeset::table_piece::cell_line_fits_hu(
                        h + u.height,
                        avail_height,
                        self.dpi,
                    )
                {
                    if std::env::var("RHWP_DIAG_6368").is_ok() {
                        let over = h + u.height - avail_height;
                        if over <= 2.0 {
                            eprintln!(
                                "DIAG_6368 block-cut pi={} j={} start={} h={:.2} u_h={:.2} avail={:.2} over={:.2}",
                                u.para_idx, j, start, h, u.height, avail_height, over
                            );
                        }
                    }
                    if Self::rewind_rowbreak_mixed_nested_table_tail_for_fresh_page(
                        table,
                        &units,
                        start,
                        self.current_body_area.get().3.max(avail_height),
                        &mut j,
                        &mut h,
                    ) {
                        break;
                    }
                    // [#1921] sliver 흡수는 with_row_offsets 경로에만 적용한다. 이 walk 는
                    // relaxed_hard_break(hard-break 조건부 무시) 의미론이라 다음 break 로의
                    // 흡수가 비정상 경계를 강제한다(86712 공식PDF 65→66 회귀 실증).
                    break;
                }
                if j > start
                    && Self::would_orphan_non_inline_flow_before_spacer(&units, j, h, avail_height)
                {
                    // `advance_row_cut` 과 같은 CellUnit 구조 판정이다. 행블록 컷에서도
                    // TopAndBottom 개체 유닛이 뒤 spacer 와 분리되어 고립되지 않게 한다.
                    break;
                }
                h += u.height;
                j += 1;
            }
            if j < units.len()
                && Self::rewind_rowbreak_fragment_tail_before_topandbottom_flow(
                    table,
                    &units,
                    start,
                    avail_height,
                    &mut j,
                    &mut h,
                )
            {
                // `advance_row_cut` 과 같은 후처리다.
            }
            if j < units.len() {
                Self::rewind_topandbottom_anchor_lines(cell, &units, start, &mut j, &mut h);
            }
            if j < units.len()
                && units[j..].iter().any(|unit| unit.hard_break_before)
                && Self::rewind_rowbreak_tail_before_pending_hard_break(
                    table,
                    &units,
                    start,
                    avail_height,
                    &mut j,
                    &mut h,
                )
            {
                hit_hard_break = true;
            }
            if j > start {
                h += nested_header;
            }
            if self
                .native_first_line_restart_cut_trailing_trim(table, cell, &units, start, j, styles)
                > 0.0
                || self.shared_saved_reset_trailing_trim(table, cell, &units, j, styles).is_some()
                || self.shared_zero_origin_frame_trailing_trim(table, cell, &units, start, j).is_some()
            {
                // 줄 뒤 간격을 뺀 실제 컷 상자와 안 여백을 paint와 같은 결과로 예약한다.
                h = self.cell_cut_visible_height(cell, table, styles, start, j);
            }
            if j < units.len() {
                fully_consumed = false;
            }
            if h > consumed_height {
                consumed_height = h;
            }
            prev_row_h = prev_row_h.max(h);
            // [#2097 진단] 셀별 walk 결과 — 동작 불변.
            if std::env::var("RHWP_DIAG_BLKCUT").is_ok() {
                let stop = if j >= units.len() {
                    "end"
                } else if units[j].hard_break_before {
                    "hard"
                } else {
                    "budget"
                };
                eprintln!(
                    "DIAG_BLKCUT cell[{}] r={} c={} units={} start={} j={} h={:.1} stop={} next_h={:.1}",
                    i,
                    cell.row,
                    cell.col,
                    units.len(),
                    start,
                    j,
                    h,
                    stop,
                    units.get(j).map(|u| u.height).unwrap_or(0.0)
                );
            }
            end_cut.push(j);
        }
        RowCutResult {
            end_cut,
            hit_hard_break,
            fully_consumed,
            consumed_height,
            physical_height: None,
        }
    }

    /// 저장 병합 셀의 쪽 상자가 남긴 빈 높이를 다음 실제 내용 행에 넘긴다.
    /// 앞 행의 유닛을 모두 소비한 경우에만 블록 컷을 행 컷으로 정규화한다.
    pub(crate) fn stored_rowspan_page_frame(
        &self,
        table: &crate::model::table::Table,
        range: std::ops::Range<usize>,
        block_start: Option<usize>,
        end_cut: &[usize],
        styles: &ResolvedStyleSet,
        frame: (f64, Option<f64>),
        measured: &MeasuredTable,
    ) -> Option<(f64, usize, Vec<usize>, f64)> {
        let (frame_height, first_height) = frame;
        if !self.profile.get().hwp5_stored_pagination_layout()
            || self.profile.get().session_edited()
            || self
                .render_normalization
                .borrow()
                .table_text_reflowed(table)
            || table.common.treat_as_char
            || !matches!(table.layout_page_break(), TablePageBreak::RowBreak)
            || table.caption.is_some()
            || range.start == 0
            || range.end <= range.start
            || range.end >= table.row_count as usize
        {
            return None;
        }
        let last = range.end - 1;
        let source = table.cells.iter().find(|cell| {
            cell.row as usize >= range.start
                && cell.row_span > 1
                && cell.row as usize <= last
                && cell.row as usize + cell.row_span as usize
                    == range.end + usize::from(end_cut.is_empty())
                && cell.height > 0
                && cell.height <= i32::MAX as u32
        })?;
        if !(range.start..=last).all(|r| {
            table
                .cells
                .iter()
                .filter(|cell| cell.row as usize == r && cell.row_span == 1)
                .all(|cell| Self::cell_has_stored_line_segs(cell))
        }) {
            return None;
        }
        // 분할이 이미 수용한 측정 원장을 그대로 소비한다. 별도 폭으로 행 높이를
        // 다시 계산하면 scan과 다음 조각의 물리 높이가 달라질 수 있다.
        let heights = &measured.row_heights;
        let cs = measured.cell_spacing;
        let before_last = heights[range.start..last].iter().sum::<f64>()
            + cs * last.saturating_sub(range.start) as f64
            + if range.start < last {
                first_height.map_or(0.0, |height| height - heights[range.start])
            } else {
                0.0
            };
        let last_height = frame_height - before_last;
        if end_cut.is_empty() {
            if !self.whole_fragment_row_uses_measured_height(table, last)
                || !self.whole_fragment_row_uses_measured_height(table, range.end)
                || last_height < self.row_complete_cut_content_height(table, last, styles)
            {
                return None;
            }
            let bs = source.row as usize;
            let used = heights[bs..last].iter().sum::<f64>()
                + cs * last.saturating_sub(bs) as f64
                + last_height;
            let next_height = hwpunit_to_px(source.height as i32, self.dpi) - used;
            (next_height >= self.row_complete_cut_content_height(table, range.end, styles))
                .then_some((last_height, range.end, Vec::new(), next_height))
        } else {
            let bs = block_start?;
            let mut cells = Self::row_block_cells(table, bs, range.end);
            cells.sort_by_key(|cell| (cell.row, cell.col));
            let mut row_cut = Vec::new();
            let mut saved_split = false;
            for (i, cell) in cells.into_iter().enumerate() {
                let units = self.cell_units(cell, table, styles);
                let selected = end_cut.get(i).copied()?;
                if (cell.row as usize) < last {
                    if selected != units.len() {
                        return None;
                    }
                } else if cell.row as usize == last && cell.row_span == 1 {
                    saved_split |= self.stored_paragraph_allows_orphan_split(
                        table, cell, &units, selected, styles,
                    );
                    row_cut.push(selected);
                } else {
                    return None;
                }
            }
            if !saved_split
                || row_cut.is_empty()
                || last_height < self.row_cut_content_height(table, last, &[], &row_cut, styles)
            {
                return None;
            }
            let next_height = heights[last] - last_height;
            (next_height >= self.row_cut_content_height(table, last, &row_cut, &[], styles))
                .then_some((last_height, last, row_cut, next_height))
        }
    }

    /// 빈 앞 프레임 뒤에서 다시 시작한 원본 행의 마지막 내용 프레임.
    /// 빈 슬롯은 앞 프레임 소유이며, 마지막 프레임은 실제 문단 컷과
    /// 글줄/자리차지 표가 함께 닫는 물리 상자를 반환한다.
    pub(super) fn stored_empty_prefix_row_closing_frame(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        styles: &ResolvedStyleSet,
    ) -> Option<(RowCut, f64)> {
        if !(self.profile.get().hwpx_stored_layout()
            || self.profile.get().hwp5_stored_pagination_layout())
            || self.profile.get().session_edited()
            || self
                .render_normalization
                .borrow()
                .table_text_reflowed(table)
            || table.common.treat_as_char
            || table.caption.is_some()
            || table.layout_page_break() != TablePageBreak::RowBreak
        {
            return None;
        }
        let cells = self.indexed_row_cut_cell_order(table, row);
        if cells.is_empty() {
            return None;
        }
        let mut cut = Vec::with_capacity(cells.len());
        let mut height = 0.0f64;
        for index in cells {
            let cell = &table.cells[index];
            if cell.row_span != 1 || cell.text_direction != 0 || cell.dirty_flag {
                return None;
            }
            let groups = stored_cell_fragment_groups(cell);
            let &(start, end) = groups.last()?;
            if groups.len() < 2 || start == 0 || end != cell.paragraphs.len() {
                return None;
            }
            let previous = cell.paragraphs[start - 1].line_segs.last()?;
            let initial = cell.paragraphs[start].line_segs.first()?;
            if initial.vertical_pos != 0 || previous.vertical_pos <= initial.vertical_pos {
                return None;
            }
            let structural = |paragraph: &Paragraph| {
                paragraph.text.trim().is_empty()
                    && paragraph.controls.iter().all(|control| {
                        matches!(control, Control::ColumnDef(column) if column.column_count == 1)
                    })
            };
            if !cell.paragraphs[..start].iter().all(structural)
                || cell.paragraphs.iter().any(|paragraph| {
                    paragraph.stored_text_partition_is_dirty()
                        || paragraph.cell_format_vpos_dirty
                        || paragraph.line_segs.is_empty()
                        || paragraph.line_segs.iter().any(|line| {
                            line.vertical_pos < 0
                                || line.line_height <= 0
                                || line.tag
                                    & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
                                    != 0
                        })
                })
            {
                return None;
            }
            let mut before = None;
            let mut content_end = 0i64;
            for pi in start..end {
                let paragraph = &cell.paragraphs[pi];
                for line in &paragraph.line_segs {
                    if before.is_some_and(|position| line.vertical_pos < position) {
                        return None;
                    }
                    before = Some(line.vertical_pos);
                    content_end =
                        content_end.max(i64::from(line.vertical_pos) + i64::from(line.line_height));
                }
                for control in &paragraph.controls {
                    match control {
                        Control::ColumnDef(column) if column.column_count == 1 => {}
                        Control::Table(child) => {
                            let [anchor] = paragraph.line_segs.as_slice() else {
                                return None;
                            };
                            let next = cell.paragraphs.get(pi + 1)?.line_segs.first()?;
                            if !paragraph.text.trim().is_empty()
                                || paragraph
                                    .controls
                                    .iter()
                                    .filter(|control| matches!(control, Control::Table(_)))
                                    .count()
                                    != 1
                                || child.common.treat_as_char
                                || !child.common.flow_with_text
                                || child.common.text_wrap != TextWrap::TopAndBottom
                                || child.common.vert_rel_to != VertRelTo::Para
                                || child.common.layout_vert_align() != VertAlign::Top
                                || child.common.vertical_offset as i32 != 0
                                || child.caption.is_some()
                                || anchor.segment_width != 0
                            {
                                return None;
                            }
                            let measured = self.nested_table_body_height(child, styles);
                            let body_hu = crate::renderer::px_to_hwpunit(measured, self.dpi);
                            if body_hu != child.common.height as i32 {
                                return None;
                            }
                            let bottom = i64::from(anchor.vertical_pos)
                                + i64::from(child.outer_margin_top)
                                + i64::from(body_hu)
                                + i64::from(child.outer_margin_bottom);
                            if bottom != i64::from(next.vertical_pos) {
                                return None;
                            }
                            content_end = content_end.max(bottom);
                        }
                        _ => return None,
                    }
                }
            }
            let units = self.cell_units(cell, table, styles);
            let first = units.iter().position(|unit| unit.para_idx == start)?;
            if units[..first].iter().any(|unit| unit.para_idx >= start)
                || units[first..].iter().any(|unit| unit.para_idx < start)
            {
                return None;
            }
            let (_, _, top, bottom) = self.resolve_cell_padding(cell, table);
            let frame = content_end as f64 * self.dpi / 7200.0 + top + bottom;
            if frame <= 0.0 || frame > hwpunit_to_px(cell.height as i32, self.dpi) {
                return None;
            }
            cut.push(first);
            height = height.max(frame);
        }
        Some((cut, height))
    }

    /// 저장 호스트 줄과 float가 공유하는 중첩 표 원점 및 점유 끝점.
    /// 줄 배치 뒤 커서에 offset을 더하지 않고 제어 문자가 속한 줄을 기준으로 삼는다.
    pub(in crate::renderer::layout) fn stored_nested_float_placement(
        &self,
        parent: &crate::model::table::Table,
        cell: &crate::model::table::Cell,
        para_index: usize,
        child: &crate::model::table::Table,
        control: usize,
        origin: f64,
        styles: &ResolvedStyleSet,
    ) -> Option<crate::renderer::float_placement::ParagraphFloatPlacement> {
        let para = cell.paragraphs.get(para_index)?;
        if !(self.profile.get().hwp5_stored_pagination_layout()
            || self.profile.get().hwpx_stored_layout())
            || self.profile.get().session_edited()
            || para.cell_format_vpos_dirty
            || para
                .controls
                .iter()
                .filter(|c| matches!(c, Control::Table(_)))
                .count()
                != 1
        {
            return None;
        }
        let body_height = self.nested_table_body_height(child, styles);
        let parent_reflowed = self
            .render_normalization
            .borrow()
            .table_text_reflowed(parent);
        let child_reflowed = self
            .render_normalization
            .borrow()
            .table_text_reflowed(child);
        if parent_reflowed || child_reflowed {
            // 이전 절대 좌표가 아닌 닫힌 원본의 로컬 소유 관계를 인증한다.
            return child_reflowed.then(|| {
                crate::renderer::float_placement::ParagraphFloatPlacement::from_reflowed_empty_ladder_host(
                    para, cell.paragraphs.get(para_index + 1)?, child, origin,
                    styles.para_styles.get(para.para_shape_id as usize)
                        .map_or(0.0, |style| style.spacing_before),
                    body_height, self.dpi,
                )
            }).flatten();
        }
        crate::renderer::float_placement::ParagraphFloatPlacement::from_stored_host(
            para,
            child,
            control,
            origin,
            body_height,
            self.dpi,
        )
        .or_else(|| {
            crate::renderer::float_placement::ParagraphFloatPlacement::from_stored_head_host(
                para, child, control, origin, body_height, self.dpi,
            )
        })
        .or_else(|| {
            crate::renderer::float_placement::ParagraphFloatPlacement::from_stored_inner_host(
                para, child, control, origin, body_height, self.dpi,
            )
        })
        .or_else(|| {
            crate::renderer::float_placement::ParagraphFloatPlacement::from_empty_stored_offset_host(
                para, child, control, origin, body_height, self.dpi,
            )
        })
        .or_else(|| {
            // 앞의 세 경로는 현재 호스트 줄과 제어 슬롯만으로 앵커를 인증한다.
            // 다른 문단의 편집은 그 지역 근거를 무효화하지 않는다. 앞뒤 문단의
            // 저장 원점을 역산하는 아래 경로는 기존 프레임 수용 조건을 유지한다.
            if self.profile.get().session_edited()
                || self
                    .render_normalization
                    .borrow()
                    .table_text_reflowed(parent)
                || self
                    .render_normalization
                    .borrow()
                    .table_text_reflowed(child)
            {
                return None;
            }
            if let Some(frame) = crate::renderer::float_placement::stored_nested_before_host_placement(
                cell, para_index, child, control, origin, body_height, styles, self.dpi,
            ) {
                return Some(frame);
            }
            // The independently stored successor can close an empty block
            // host too. Reuse its before/body/after frame in units and paint,
            // instead of placing the body at the host line's outer origin.
            crate::renderer::float_placement::ParagraphFloatPlacement::from_empty_stored_ladder_host(
                para,
                cell.paragraphs.get(para_index + 1)?,
                child,
                origin,
                styles
                    .para_styles
                    .get(para.para_shape_id as usize)
                    .map_or(0.0, |style| style.spacing_before),
                body_height,
                false,
                self.dpi,
            )
        })
    }

    /// 같은 문단 안의 저장 쪽 경계를 현재 행 컷이 소유하는지 확인한다.
    pub(crate) fn row_cut_starts_intra_paragraph_stored_frame(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> bool {
        let mut cells: Vec<_> = self.cells_starting_on_row(table, row).filter(|cell| cell.row_span == 1)
            .collect();
        cells.sort_by_key(|cell| cell.col);
        cells.iter().enumerate().any(|(index, cell)| {
            cut.get(index).is_some_and(|&next| {
                let units = self.cell_units(cell, table, styles);
                self.stored_paragraph_allows_orphan_split(table, cell, &units, next, styles)
            })
        })
    }

    /// 행의 남은 내용이 한 저장 프레임에서 끝나는지 확인한다.
    /// 첫 재개 유닛은 자기 쪽 경계를 소유하지만 뒤의 경계는 별도 컷이 필요하다.
    pub(crate) fn row_cut_remaining_is_single_stored_frame(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        cut: &[usize],
        block_start: Option<usize>,
        styles: &ResolvedStyleSet,
    ) -> bool {
        // 블록 컷은 걸침 셀까지 포함한 (행, 열) 순서이고 일반 행 컷은
        // 해당 행의 비병합 셀 순서다. 실제 컷 생산 경로와 같은 공간을 읽는다.
        let mut cells = if let Some(start) = block_start {
            let (begin, end) = super::super::table_partial::rowspan_block_range(table, start);
            let mut cells = Self::row_block_cells(table, begin, end);
            cells.sort_by_key(|cell| (cell.row, cell.col));
            cells
        } else {
            self.indexed_row_cut_cell_order(table, row)
                .into_iter()
                .filter_map(|index| table.cells.get(index))
                .collect()
        };
        if cells.is_empty() || cells.len() != cut.len() {
            return false;
        }
        cells.iter_mut().zip(cut).all(|(cell, &start)| {
            // 뒤 행의 셀은 현재 행의 물리 잔여를 소비하지 않는다.
            if cell.row as usize > row || cell.row as usize + cell.row_span as usize <= row {
                return true;
            }
            let units = self.cell_units(cell, table, styles);
            start <= units.len()
                && units.iter().skip(start.saturating_add(1)).all(|unit| {
                    !unit.hard_break_before
                        && !unit.stored_frame_break_before
                        && !unit.page_frame_reset_before
                })
        })
    }

    /// 원본 문단 내부에서 재개하는 표 프레임의 위 여백. 예약과 paint가
    /// 같은 컷·앵커를 읽으며 첫 조각의 양수 개체 오프셋은 다시 적용하지 않는다.
    pub(crate) fn intra_paragraph_rowbreak_reopens_outer_top(
        &self,
        host: &Paragraph,
        table: &crate::model::table::Table,
        row: usize,
        cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> bool {
        !table.common.treat_as_char
            && table.row_count > 1
            && table.outer_margin_top > 0
            && table.common.vert_rel_to == crate::model::shape::VertRelTo::Para
            && table.common.text_wrap == crate::model::shape::TextWrap::TopAndBottom
            && table.layout_page_break() == crate::model::table::TablePageBreak::RowBreak
            && crate::renderer::float_placement::stored_rowbreak_outer_frame_host(host, table)
            && !host.stored_text_partition_is_dirty()
            && host.line_segs.first().is_some_and(|line| {
                (line.vertical_pos >= line.line_height
                    || (host.text.is_empty()
                        && matches!(host.controls.as_slice(), [Control::Table(_)])
                        && line.vertical_pos == 0
                        && self.row_cut_has_original_shared_frame(table, row, cut, styles)))
                    && line.line_height > 0
                    && line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
            })
            && self.row_cut_starts_intra_paragraph_stored_frame(table, row, cut, styles)
    }

    /// 고아 줄 방지가 꺼진 원본 문단의 새 프레임 첫 슬롯에서 쪽 경계를 유지한다.
    /// 두 줄을 함께 이월하면 한컴의 1+1줄 분할이 0+2줄로 바뀐다.
    /// 편집본과 수동 줄 사다리는 기존 보호 경로를 사용한다.
    pub(in crate::renderer::layout) fn stored_paragraph_allows_orphan_split(
        &self,
        table: &crate::model::table::Table,
        cell: &crate::model::table::Cell,
        units: &[CellUnit],
        next: usize,
        styles: &ResolvedStyleSet,
    ) -> bool {
        if !(self.profile.get().hwp5_stored_pagination_layout()
            || self.profile.get().hwpx_stored_layout())
            || self.profile.get().session_edited()
            || self
                .render_normalization
                .borrow()
                .cell_frame_reflowed(table, cell)
            || next == 0
        {
            return false;
        }
        let Some(following) = units.get(next) else {
            return false;
        };
        let previous = &units[next - 1];
        if previous.para_idx != following.para_idx
            || !following.hard_break_before
            || previous.mixed_nested_recursive
            || following.mixed_nested_recursive
        {
            return false;
        }
        let Some(para) = cell.paragraphs.get(previous.para_idx) else {
            return false;
        };
        if para.stored_text_partition_is_dirty() {
            return false;
        }
        // 컨테이너와 무관하게 온전한 원본 줄의 쪽 소속을 보존한다.
        // 다음 저장 줄이 새 프레임의 첫 슬롯에서 시작해야 한다. 양수 슬롯이면
        // 이월된 앞 줄의 자리도 다음 프레임에 남으므로 기존 문단 보호를 유지한다
        // (k-water: 다음 줄1652HU, 심사지표: 다음 줄0HU).
        para.line_segs
            .get(following.vis_start)
            .is_some_and(|line| line.vertical_pos == 0)
            && styles
                .para_styles
                .get(para.para_shape_id as usize)
                .is_some_and(|style| {
                    !style.widow_orphan && !style.keep_with_next && !style.keep_lines
                })
            && para.line_segs.len() >= 2
            && para.line_segs.iter().all(|line| {
                line.line_height > 0
                    && line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
            })
            && para
                .line_segs
                .windows(2)
                .all(|lines| lines[0].text_start < lines[1].text_start)
    }

    pub(super) fn rewind_rowbreak_orphan_before_hard_break(
        table: &crate::model::table::Table,
        units: &[CellUnit],
        start: usize,
        avail_height: f64,
        force_rewind: bool,
        j: &mut usize,
        h: &mut f64,
    ) {
        if !matches!(
            table.layout_page_break(),
            crate::model::table::TablePageBreak::RowBreak
        ) || *j <= start + 1
        {
            return;
        }

        let hard_break_unit = &units[*j];
        let prev = &units[*j - 1];
        // 중첩 표 행 경계는 글줄이 아니므로 고아 줄 보호의 대상이 아니다. 같은 호스트
        // 문단을 공유한다고 앞 행을 되감으면 저장 조각 경계보다 한 행 일찍 자른다.
        if hard_break_unit.nested_row.is_some() && prev.nested_row.is_some() {
            return;
        }
        if prev.para_idx == hard_break_unit.para_idx {
            // 이미 같은 문단의 두 줄 이상을 이 조각에 배치했다면 고아 줄이 아니다.
            // 저장 reset 직전 한 줄을 무조건 되감으면 정상 86712의 2+2줄을
            // 1+3줄로 바꿔 다음 쪽의 표 머리 행까지 밀어낸다. 한 줄만 남는
            // synam-001의 문단 시작은 기존 orphan 보호를 유지한다.
            let preceding_lines = units[start..*j]
                .iter()
                .filter(|unit| unit.para_idx == prev.para_idx)
                .map(|unit| unit.vis_end.saturating_sub(unit.vis_start))
                .sum::<usize>();
            let following_lines = units[*j..]
                .iter()
                .enumerate()
                .take_while(|(offset, unit)| {
                    unit.para_idx == prev.para_idx && (*offset == 0 || !unit.hard_break_before)
                })
                .map(|(_, unit)| unit.vis_end.saturating_sub(unit.vis_start))
                .sum::<usize>();
            // 앞 조각뿐 아니라 다음 조각에도 두 줄이 있어야 한다. 2+1을
            // 허용하면 마지막 외톨이 줄을 보호하던 기존 다쪽 표 계약을 깨뜨린다.
            if preceding_lines >= 2 && following_lines >= 2 {
                return;
            }
            *h -= prev.height;
            *j -= 1;
            return;
        }

        if table.common.treat_as_char {
            return;
        }

        if let Some(rewind_to) = units[start..*j]
            .iter()
            .rposition(|unit| unit.vpos_gap_before)
            .map(|idx| start + idx)
        {
            if rewind_to > start {
                let rewind_h: f64 = units[rewind_to..*j].iter().map(|unit| unit.height).sum();
                let rewound_h = *h - rewind_h;
                const MAX_REWIND_BLANK_PX: f64 = 80.0;
                if !force_rewind && avail_height - rewound_h > MAX_REWIND_BLANK_PX {
                    return;
                }
                *h -= rewind_h;
                *j = rewind_to;
            }
        }
    }

    /// 재귀 1×1 표를 부모 `RowCut` 원장으로 투영할 때, source에서 한 묶음으로 표시한
    /// 빈 separator와 한 줄 제목만 현재 쪽에 들어가고 바로 다음 block이 넘치면 한컴은
    /// prelude 전체를 그 block과 함께 다음 쪽에 둔다. 제목 뒤 재귀 block의 작은
    /// 선행 fragment가 이미 들어간 경우에도, 그 연속 prefix까지 같은 묶음으로 되감는다.
    pub(super) fn rewind_rowbreak_orphan_heading_before_recursive_block(
        table: &crate::model::table::Table,
        units: &[CellUnit],
        start: usize,
        avail_height: f64,
        j: &mut usize,
        h: &mut f64,
    ) -> bool {
        if !matches!(
            table.layout_page_break(),
            crate::model::table::TablePageBreak::RowBreak
        ) || table.common.treat_as_char
            || *j >= units.len()
            || *j <= start + 1
            || !avail_height.is_finite()
            || avail_height <= 0.0
        {
            return false;
        }

        let next = &units[*j];
        if !next.mixed_nested_fragment
            || !next.mixed_nested_recursive
            || next.mixed_nested_trailing
            || next.hard_break_before
            || *h + next.height <= avail_height + 0.5
        {
            return false;
        }

        // 직전 block은 모두 들어갔지만 다음 prelude의 빈 separator만 현재 조각에
        // 들어가고 제목이 예산을 넘는 형상도 같은 orphan이다. separator를 그대로
        // 소비하면 다음 조각은 제목부터 시작해 아래의 separator+heading 탐색을
        // 다시 수행할 수 없고, 제목과 작은 recursive prefix만 가진 sliver 쪽이
        // 생긴다. role은 source에서 정확히 `빈 문단 + 한 줄 제목 + 1×1 표`일 때만
        // 부여되므로 pending 제목 앞의 separator 하나만 되감는다.
        if next.recursive_block_prelude_role
            == RecursiveBlockPreludeRole::OneLineHeadingBeforeSingleCellTable
        {
            let separator_idx = *j - 1;
            let separator = &units[separator_idx];
            if !separator.hard_break_before
                && separator.mixed_nested_fragment
                && separator.mixed_nested_recursive
                && matches!(
                    separator.recursive_block_prelude_role,
                    RecursiveBlockPreludeRole::EmptySeparator
                        | RecursiveBlockPreludeRole::ExplicitPageBreakSeparator
                )
            {
                *h = (*h - separator.height).max(0.0);
                *j = separator_idx;
                return true;
            }
        }

        // `j-1`이 바로 제목인 기존 형상은 loop를 한 번도 돌지 않는다. 제목 뒤
        // recursive block의 작은 조각이 먼저 fit한 형상에서는 role=None인 연속
        // nontrailing prefix만 거슬러 올라가 가장 가까운 prelude 제목을 찾는다.
        let mut block_prefix_start = *j;
        while block_prefix_start > start {
            let unit = &units[block_prefix_start - 1];
            if unit.mixed_nested_fragment
                && unit.mixed_nested_recursive
                && !unit.mixed_nested_trailing
                && !unit.hard_break_before
                && !unit.stored_frame_break_before
                && !unit.vpos_gap_before
                && unit.recursive_block_prelude_role == RecursiveBlockPreludeRole::None
            {
                block_prefix_start -= 1;
            } else {
                break;
            }
        }
        if block_prefix_start <= start + 1 {
            return false;
        }

        let heading_idx = block_prefix_start - 1;
        let separator_idx = heading_idx - 1;
        // 현재 fragment가 separator부터 시작했다면 되감기는 `j == start`가 되어
        // pagination progress를 잃는다. 새 viewport는 separator를 예약값으로
        // 소비한 뒤 반드시 제목/자식 block 쪽으로 전진시킨다.
        if separator_idx <= start {
            return false;
        }
        let heading = &units[heading_idx];
        let separator = &units[separator_idx];
        let already_fit_recursive_prefix = block_prefix_start < *j;
        if !heading.mixed_nested_fragment
            || !heading.mixed_nested_recursive
            || heading.recursive_block_prelude_role
                != RecursiveBlockPreludeRole::OneLineHeadingBeforeSingleCellTable
            || separator.hard_break_before
            || !separator.mixed_nested_fragment
            || !separator.mixed_nested_recursive
            || !matches!(
                separator.recursive_block_prelude_role,
                RecursiveBlockPreludeRole::EmptySeparator
                    | RecursiveBlockPreludeRole::ExplicitPageBreakSeparator
            )
            // 일반 prelude는 제목 바로 뒤 block이 아직 시작되지 않았을 때만 기존
            // direct-next orphan 보정을 적용한다. 이미 recursive prefix가 들어간
            // source block까지 되감는 것은 명시적 Page/Section separator에 한정해,
            // 저장 프레임 경계에서 끝나야 할 정상 continuation을 앞당기지 않는다.
            || (already_fit_recursive_prefix
                && separator.recursive_block_prelude_role
                    != RecursiveBlockPreludeRole::ExplicitPageBreakSeparator)
        {
            return false;
        }

        let rewind_height: f64 = units[separator_idx..*j]
            .iter()
            .map(|unit| unit.height)
            .sum();
        *h = (*h - rewind_height).max(0.0);
        *j = separator_idx;
        true
    }

    pub(super) fn rewind_rowbreak_tail_before_pending_hard_break(
        table: &crate::model::table::Table,
        units: &[CellUnit],
        start: usize,
        avail_height: f64,
        j: &mut usize,
        h: &mut f64,
    ) -> bool {
        if !matches!(
            table.layout_page_break(),
            crate::model::table::TablePageBreak::RowBreak
        ) || table.common.treat_as_char
            || *j <= start + 1
            || units[start..*j].iter().all(|unit| unit.empty_spacer)
        {
            return false;
        }

        let Some(rewind_to) = units[start..*j]
            .iter()
            .rposition(|unit| unit.vpos_gap_before)
            .map(|idx| start + idx)
        else {
            return false;
        };
        if units.get(*j).is_some_and(|unit| unit.hard_break_before) || rewind_to <= start {
            return false;
        }

        let rewind_h: f64 = units[rewind_to..*j].iter().map(|unit| unit.height).sum();
        let rewound_h = *h - rewind_h;
        const MAX_REWIND_BLANK_PX: f64 = 80.0;
        if avail_height - rewound_h > MAX_REWIND_BLANK_PX {
            return false;
        }
        *h -= rewind_h;
        *j = rewind_to;
        true
    }

    // [hwpx-cowork] 2026-11-27 행마다 불린다 — 조건이 row_span > 1 을 요구하므로 걸침 칸만 본다(행 색인, 같은 값).
    pub(super) fn row_has_prior_rowspan_cover(&self, table: &crate::model::table::Table, row: usize) -> bool {
        self.spanning_cells(table).any(|cell| {
            let start = cell.row as usize;
            let end = start + (cell.row_span as usize).max(1);
            cell.row_span > 1 && start < row && row < end
        })
    }

    /// RowBreak 표의 rowspan 블록 중 셀 내부 HWP page reset 이 처음 나타나는 셀의
    /// 시작 행을 찾는다. 단순 rowspan 라벨 표는 기존 행 경계 분할을 유지한다.
    pub(crate) fn row_block_first_internal_hard_break_row(
        &self,
        table: &crate::model::table::Table,
        b_start: usize,
        b_end: usize,
        styles: &ResolvedStyleSet,
    ) -> Option<usize> {
        Self::row_block_cells(table, b_start, b_end)
            .iter()
            .filter_map(|cell| {
                let has_hard_break = self
                    .cell_units(cell, table, styles)
                    .iter()
                    .enumerate()
                    .any(|(i, unit)| i > 0 && unit.hard_break_before);
                has_hard_break.then_some(cell.row as usize)
            })
            .min()
    }

    /// RowBreak 표의 rowspan 블록 중 셀 내부 HWP page reset 이 있는 블록만
    /// 블록 컷 대상으로 삼기 위한 가드.
    pub(crate) fn row_block_has_internal_hard_break(
        &self,
        table: &crate::model::table::Table,
        b_start: usize,
        b_end: usize,
        styles: &ResolvedStyleSet,
    ) -> bool {
        self.row_block_first_internal_hard_break_row(table, b_start, b_end, styles)
            .is_some()
    }

    /// Return whether an ordinary row cut stops immediately before a saved
    /// cross-paragraph reset whose two owners are plain text paragraphs.
    ///
    /// A paragraph-local `vpos=0` also appears when a control-only paragraph
    /// starts (for example, an inline diagram table).  That transition is not
    /// by itself a physical page boundary, so callers must not treat the much
    /// broader `row_block_has_internal_hard_break` predicate as equivalent to
    /// this cut-local source contract.
    pub(crate) fn row_cut_ends_at_plain_text_saved_reset(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        start_cut: &[usize],
        end_cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> bool {
        self.row_cut_ends_at_plain_text_reset(table, row, start_cut, end_cut, styles, false)
    }

    /// Original within-paragraph rewinds identify a cut in a separately owned
    /// opening frame, but do not close an ordinary row tail or waive sliver
    /// deferral. Keep those consumers on the cross-paragraph contract above.
    pub(crate) fn row_cut_ends_at_original_plain_text_reset(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        start_cut: &[usize],
        end_cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> bool {
        self.row_cut_ends_at_plain_text_reset(table, row, start_cut, end_cut, styles, true)
    }

    /// 다음 개체 문단이 실제 저장 쪽을 여는 경계. 개체의 로컬0은 제외하며,
    /// 줄간격 측정과 같은 원본 줄·프레임 소유 판정을 사용한다.
    pub(crate) fn row_cut_ends_at_native_saved_page_frame(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        start_cut: &[usize],
        end_cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> bool {
        self.indexed_row_cut_cell_order(table, row)
            .into_iter()
            .enumerate()
            .filter_map(|(index, cell_index)| table.cells.get(cell_index).map(|cell| (index, cell)))
            .any(|(index, cell)| {
                if cell.row as usize != row || cell.row_span != 1 {
                    return false;
                }
                let units = self.cell_units(cell, table, styles);
                let end = end_cut.get(index).copied().unwrap_or(units.len());
                let start = start_cut.get(index).copied().unwrap_or(0);
                end > start
                    && units
                        .get(end)
                        .is_some_and(|unit| unit.page_frame_reset_before)
                    && self
                        .native_multirow_saved_reset_frame_cut(table, cell, &units, end, styles)
                        .is_some()
            })
    }

    pub(super) fn row_cut_ends_at_plain_text_reset(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        start_cut: &[usize],
        end_cut: &[usize],
        styles: &ResolvedStyleSet,
        allow_within_paragraph: bool,
    ) -> bool {
        let mut row_cells: Vec<&crate::model::table::Cell> = self.cells_starting_on_row(table, row).filter(|cell| cell.row_span == 1)
            .collect();
        row_cells.sort_by_key(|cell| cell.col);

        row_cells.iter().enumerate().any(|(cell_idx, cell)| {
            let units = self.cell_units(cell, table, styles);
            let start = start_cut
                .get(cell_idx)
                .copied()
                .unwrap_or(0)
                .min(units.len());
            let end = end_cut
                .get(cell_idx)
                .copied()
                .unwrap_or(start)
                .clamp(start, units.len());
            if end <= start || end >= units.len() {
                return false;
            }

            let previous = &units[end - 1];
            let next = &units[end];
            if previous.vis_start >= previous.vis_end || next.vis_start >= next.vis_end {
                return false;
            }

            // A saved physical frame can end inside a paragraph as well as
            // between paragraphs. Check the original line coordinates; a
            // projected/local reset alone is not evidence of that boundary.
            // A reset inside one paragraph does not determine the remaining
            // physical bands of a competing rowspan owner. Those fragments
            // retain the base's merged-cell frame contract instead.
            let original_zero_origin_frame = allow_within_paragraph
                && self.cut_starts_saved_zero_origin_text_frame(table, cell, &units, end);
            let same_paragraph_original_reset = original_zero_origin_frame
                || (allow_within_paragraph
                    && !table.cells.iter().any(|owner| {
                        owner.row_span > 1
                            && owner.row as usize <= row
                            && row < owner.row as usize + owner.row_span as usize
                    })
                    && next.para_idx == previous.para_idx
                    && cell.paragraphs.get(next.para_idx).is_some_and(|para| {
                        para.line_segs
                            .get(previous.vis_end - 1)
                            .zip(para.line_segs.get(next.vis_start))
                            .is_some_and(|(before, after)| {
                                before.vertical_pos > 0
                                && after.vertical_pos == 0
                                && before.tag
                                    & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
                                    == 0
                                && after.tag
                                    & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
                                    == 0
                            })
                    }));
            if !((next.hard_break_before && next.para_idx > previous.para_idx)
                || same_paragraph_original_reset)
            {
                return false;
            }

            cell.paragraphs
                .get(previous.para_idx)
                .zip(cell.paragraphs.get(next.para_idx))
                .is_some_and(|(previous_para, next_para)| {
                    previous_para.controls.is_empty() && next_para.controls.is_empty()
                })
        })
    }

    /// [Task #1025] 행블록 `[b_start, b_end)` 와 교차하는 셀(rs>1 포함)을 모은다.
    /// `advance_row_block_cut` / `row_block_content_height` / 렌더러 공유 — 순서는
    /// 호출부에서 `(row, col)` 로 정렬한다.
    pub(crate) fn row_block_cells<'a>(
        table: &'a crate::model::table::Table,
        b_start: usize,
        b_end: usize,
    ) -> Vec<&'a crate::model::table::Cell> {
        table
            .cells
            .iter()
            .filter(|c| {
                let cr = c.row as usize;
                let ce = cr + (c.row_span as usize).max(1);
                cr < b_end && ce > b_start
            })
            .collect()
    }

    /// [hwpx-cowork] 2026-11-27 R8T10: 행 `row` 의 한 행 칸(row_span 1) 선언 높이가 모두 그 행 내용(`row_content`, px)을 덮는가 —
    /// 쪼개진 행 몫 규칙의 '선언 > 내용' 갈래(첫 몫 = 쪽 남은 자리, 둘째 = H − 첫 몫). 한 행 칸이 없으면 거짓.
    pub(crate) fn row_single_cells_declared_cover_content(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        row_content: f64,
    ) -> bool {
        let mut any = false;
        for cell in table
            .cells
            .iter()
            .filter(|cell| usize::from(cell.row) == row && cell.row_span == 1)
        {
            any = true;
            if hwpunit_to_px(cell.height.min(i32::MAX as u32) as i32, self.dpi) + 0.5 < row_content {
                return false;
            }
        }
        any
    }

    /// [Task #1025] 행블록 컷 범위 `[start_cut, end_cut)` 의 블록 표시 높이(패딩 포함).
    /// 블록 셀별 `content_in_cut + pad`, 블록 max. `advance_row_block_cut` 과 동일한
    /// `(row, col)` 셀 순서를 사용한다.
    pub(crate) fn row_block_content_height(
        &self,
        table: &crate::model::table::Table,
        b_start: usize,
        b_end: usize,
        start_cut: &[usize],
        end_cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> f64 {
        let mut cells = Self::row_block_cells(table, b_start, b_end);
        cells.sort_by_key(|c| (c.row, c.col));
        let mut max_h = 0.0f64;
        for (i, cell) in cells.iter().enumerate() {
            let units = self.cell_units(cell, table, styles);
            let su = start_cut.get(i).copied().unwrap_or(0).min(units.len());
            let eu = end_cut
                .get(i)
                .copied()
                .unwrap_or(units.len())
                .clamp(su, units.len());
            let trailing_trim = if end_cut.is_empty() {
                0.0
            } else {
                self.native_saved_reset_cut_trailing_trim(table, cell, &units, su, eu, styles)
            };
            let content: f64 =
                (units[su..eu].iter().map(|u| u.height).sum::<f64>() - trailing_trim).max(0.0);
            let (_, _, pad_top, pad_bottom) =
                self.resolve_stored_nested_cell_padding(cell, table, styles);
            let h = content + pad_top + pad_bottom;
            // [#2287 진단] start_cut 적용 잔여 평가 분해 — 동작 불변.
            if std::env::var("RHWP_DIAG_BLKH").is_ok() && !start_cut.is_empty() {
                eprintln!(
                    "DIAG_BLKH cell[{}] r={} c={} units={} su={} eu={} content={:.1} h={:.1}",
                    i,
                    cell.row,
                    cell.col,
                    units.len(),
                    su,
                    eu,
                    content,
                    h
                );
            }
            if h > max_h {
                max_h = h;
            }
        }
        max_h
    }

    /// 저장 첫 조각 상자 안에 블록 컷의 가시 내용이 들어가는지 확인한다.
    /// 저장 물리 상자를 닫는 마지막 줄 뒤 간격은 다음 물리 쪽의 공간이다.
    pub(crate) fn saved_first_frame_block_cut_fits(
        &self,
        table: &crate::model::table::Table,
        block_start: usize,
        block_end: usize,
        end_cut: &[usize],
        row_heights: &[f64],
        cell_spacing: f64,
        frame_height: f64,
        styles: &ResolvedStyleSet,
    ) -> bool {
        let mut cells = Self::row_block_cells(table, block_start, block_end);
        cells.sort_by_key(|cell| (cell.row, cell.col));
        if cells.len() != end_cut.len() {
            return false;
        }
        let mut trimmed = false;
        let mut frame_boundary_witness = false;
        for (cell, &requested_end) in cells.iter().zip(end_cut) {
            let units = self.cell_units(cell, table, styles);
            let end = requested_end.min(units.len());
            let mut demand = self.cell_cut_visible_height(cell, table, styles, 0, end);
            if end > 0 && end < units.len() {
                let closing = &units[end - 1];
                let next = &units[end];
                if closing.para_idx <= next.para_idx
                    && closing.vis_start < closing.vis_end
                    && next.vis_start < next.vis_end
                {
                    if let (Some(para), Some(next_para)) = (
                        cell.paragraphs.get(closing.para_idx),
                        cell.paragraphs.get(next.para_idx),
                    ) {
                        if para.controls.is_empty() && next_para.controls.is_empty() {
                            if let (Some(before), Some(after)) = (
                                para.line_segs.get(closing.vis_end - 1),
                                next_para.line_segs.get(next.vis_start),
                            ) {
                                if before.tag
                                    & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
                                    == 0
                                    && after.tag
                                        & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
                                        == 0
                                    && (after.vertical_pos < before.vertical_pos
                                        || after.vertical_pos
                                            == before.vertical_pos
                                                .saturating_add(before.line_height)
                                                .saturating_add(before.line_spacing))
                                    && before.line_spacing > 0
                                {
                                    let already_trimmed = self.native_saved_reset_cut_trailing_trim(
                                        table, cell, &units, 0, end, styles,
                                    );
                                    let extra_trim = (hwpunit_to_px(before.line_spacing, self.dpi)
                                        - already_trimmed)
                                        .max(0.0);
                                    demand = (demand - extra_trim).max(0.0);
                                    trimmed |= extra_trim > 0.0;
                                }
                            }
                        }
                    }
                }
            }
            let row = cell.row as usize;
            let before_cell = row_heights.iter().take(row).sum::<f64>() + cell_spacing * row as f64;
            if trimmed && (demand - (frame_height - before_cell)).abs() <= 0.5 {
                frame_boundary_witness = true;
            }
            if demand > frame_height - before_cell + 0.5 {
                return false;
            }
        }
        trimmed && frame_boundary_witness
    }

    /// [#2287] start_cut 이후 블록 잔여 콘텐츠 높이 — `advance_row_block_cut` 의
    /// spacer 소비 의미론(컷 재개 지점의 선두/후미 empty-spacer run 은 무높이
    /// 소비)을 미러한 잔여 평가. `row_block_content_height` 는 spacer 꼬리를
    /// 전량 합산해 잔여를 과대평가한다 (59043 규제영향분석서 41→44쪽 회귀 실측).
    /// [#2287/PR #2290] 셀의 컷 범위(su..eu) 유닛 가시 높이 + 상하 패딩.
    /// 블록-합 보정(table_partial)에서 rowspan 셀 bbox 를 컷과 정합시키는 데 쓴다.
    pub(crate) fn cell_cut_visible_height(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        start_unit: usize,
        end_unit: usize,
    ) -> f64 {
        let units = self.cell_units(cell, table, styles);
        let su = start_unit.min(units.len());
        let eu = end_unit.clamp(su, units.len());
        if let Some(content) = self.reflow_cut_content_height(
            cell,
            table,
            &units,
            su,
            eu,
            styles,
            row_physical_band::CutHeight::Occupied,
        ) {
            let (_, _, top, bottom) = self.resolve_stored_nested_cell_padding(cell, table, styles);
            return content + self.deferred_cell_band_adjustment(cell, table, styles, &units, su, eu)
                + if eu > su { top + bottom } else { 0.0 };
        }
        let advance = units[su..eu].iter().map(|u| u.height).sum::<f64>();
        row_block_cut::CellCutFrame::new(self, cell, table, styles, &units, su).height(eu, advance)
    }

    pub(crate) fn row_block_cut_remaining_height(
        &self,
        table: &crate::model::table::Table,
        b_start: usize,
        b_end: usize,
        start_cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> f64 {
        let mut cells = Self::row_block_cells(table, b_start, b_end);
        cells.sort_by_key(|c| (c.row, c.col));
        let mut max_h = 0.0f64;
        for (i, cell) in cells.iter().enumerate() {
            let h = self.cell_cut_remaining_height(
                cell, table, styles, start_cut.get(i).copied().unwrap_or(0),
            );
            if h > max_h {
                max_h = h;
            }
        }
        max_h
    }

    // [hwpx-cowork] Shared remaining-demand query. Preserve #2287's scanner
    // semantics for empty spacer runs, including hard-break ownership.
    pub(super) fn cell_cut_remaining_height(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        start_unit: usize,
    ) -> f64 {
        let units = self.cell_units(cell, table, styles);
        let su = start_unit.min(units.len());
        if su >= units.len() { return 0.0; }
        let (mut lo, mut hi) = (su, units.len());
        if su > 0 {
            while lo < hi && units[lo].empty_spacer && !units[lo].hard_break_before { lo += 1; }
            while hi > lo && units[hi - 1].empty_spacer && !units[hi - 1].hard_break_before { hi -= 1; }
        }
        let content: f64 = units[lo..hi].iter().map(|unit| unit.height).sum::<f64>()
            + self.nested_continuation_header_height(cell, &units, lo, styles)
            + self.deferred_cell_band_adjustment(cell, table, styles, &units, su, units.len());
        if content <= 0.0 { return 0.0; }
        let (_, _, pad_top, pad_bottom) = self.resolve_stored_nested_cell_padding(cell, table, styles);
        content + pad_top + pad_bottom
    }

    /// [hwpx-cowork] One source ledger determines the band removed from the closing
    /// fragment and restored at the next fragment's opening (Hancom 2022 object sweep).
    /// [hwpx-cowork] 2026-11-10: 닫는·여는 높이는 `split_cell_deferred_band_extent`(어울림 띠는 채움 유닛 묶음을
    /// 빼고, 여는 조각은 옆 자리가 없을 때만 개체 높이). 자리차지 띠는 종전과 같은 유닛 높이.
    pub(super) fn deferred_cell_band_adjustment(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        units: &[CellUnit],
        start: usize,
        end: usize,
    ) -> f64 {
        - self.split_cell_deferred_band(cell, end)
            .filter(|band| *band >= start)
            .and_then(|band| self.split_cell_deferred_band_extent(cell, table, styles, units, band))
            .map_or(0.0, |(_, closing, _)| closing)
        + if start == 0 { 0.0 } else {
            self.split_cell_deferred_band(cell, start)
                .and_then(|band| self.split_cell_deferred_band_extent(cell, table, styles, units, band))
                .map_or(0.0, |(_, _, opening)| opening)
        }
    }

    /// [hwpx-cowork] A continuation minimum must use the same remaining-unit
    /// contract as the block scanner , including its zero-height
    /// consumption of leading/trailing empty spacer runs. Project the block
    /// ledger before measuring: row-local indexing loses taller siblings;
    /// summing the ordinary row content resurrects consumed blank bands.
    pub(crate) fn row_block_cut_row_remaining_height(
        &self,
        table: &crate::model::table::Table,
        b_start: usize,
        b_end: usize,
        row: usize,
        start_cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> f64 {
        let mut block_cells = Self::row_block_cells(table, b_start, b_end);
        block_cells.sort_by_key(|cell| (cell.row, cell.col));
        // The row's own physical minimum excludes labels spanning several
        // rows. Their remaining units belong to the surrounding block, not
        // to this one row. Resolve each owner before reading its block index.
        // [hwpx-cowork] 같은 표 조각에서 인증된 행 색인의 칸 차례를 재사용한다.
        self.indexed_row_cut_cell_order(table, row)
            .into_iter()
            .filter_map(|index| table.cells.get(index))
            .map(|cell| {
                let start = block_cells
                    .iter()
                    .position(|owner| owner.row == cell.row && owner.col == cell.col)
                    .and_then(|index| start_cut.get(index).copied())
                    .unwrap_or(0);
                self.cell_cut_remaining_height(cell, table, styles, start)
            })
            .fold(0.0, f64::max)
    }

    /// 블록 컷 벡터를 특정 행의 per-row 컷으로 변환해 해당 행 표시 높이를 계산한다.
    pub(crate) fn row_block_cut_row_content_height(
        &self,
        table: &crate::model::table::Table,
        b_start: usize,
        b_end: usize,
        row: usize,
        start_cut: &[usize],
        end_cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> f64 {
        let mut block_cells = Self::row_block_cells(table, b_start, b_end);
        block_cells.sort_by_key(|c| (c.row, c.col));

        let row_cells: Vec<&crate::model::table::Cell> = self
            .indexed_row_cut_cell_order(table, row)
            .into_iter()
            .filter_map(|idx| table.cells.get(idx))
            .collect();

        if row_cells.is_empty() {
            return 0.0;
        }

        let mut per_start = Vec::with_capacity(row_cells.len());
        let mut per_end = Vec::with_capacity(row_cells.len());
        let mut has_visible_range = false;
        let mut has_row_cut = false;
        for cell in row_cells {
            let block_idx = block_cells
                .iter()
                .position(|c| c.row == cell.row && c.col == cell.col);
            let units = self.cell_units(cell, table, styles);
            let su = block_idx
                .and_then(|idx| start_cut.get(idx).copied())
                .unwrap_or(0)
                .min(units.len());
            let eu = block_idx
                .and_then(|idx| end_cut.get(idx).copied())
                .unwrap_or(units.len())
                .clamp(su, units.len());
            if eu > su {
                has_visible_range = true;
            }
            if su > 0 || eu < units.len() {
                has_row_cut = true;
            }
            per_start.push(su);
            per_end.push(eu);
        }

        if !has_visible_range {
            return 0.0;
        }

        if has_row_cut {
            self.row_cut_content_height(table, row, &per_start, &per_end, styles)
        } else {
            self.row_cut_content_height(table, row, &[], &[], styles)
        }
    }

    /// [Task #1748] 셀 유닛 누적높이가 `budget`(패딩 제외 콘텐츠 예산) 안에
    /// 들어가는 선두 유닛 수를 반환한다. 컷 행에 걸친(straddling) rowspan 셀의
    /// 높이 기반 가시 유닛 컷 산출용 — 컷 페이지의 eu 와 연속 페이지의 su 가
    /// 같은 예산 식으로 계산되어 경계 줄 인덱스가 산술적으로 일치한다.
    pub(crate) fn cell_units_fitting_height(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        budget: f64,
    ) -> usize {
        const EPS: f64 = 0.1;
        let units = self.cell_units(cell, table, styles);
        let stored_text_span = self.stored_plain_text_span_frame(table, cell);
        let mut n = 0usize;
        let mut h = 0.0f64;
        while n < units.len() {
            let next_height = h + units[n].height;
            let closing_advance =
                self.native_saved_reset_cut_trailing_trim(table, cell, &units, 0, n + 1, styles);
            // 조각 끝은 실제 글줄 상자를 소유한다. 다음 줄로 가는 간격은
            // 합성 줄을 만든 생산자의 값으로 구분하며 저장 줄 인덱스로 재추측하지 않는다.
            let line_tail = if stored_text_span && n + 1 < units.len() {
                self.stored_span_cut_closing_advance(table, cell, &units, 0, n + 1, styles)
            } else {
                0.0
            };
            let source_tail = if self.stored_span_cut_preserves_line_slots(table, cell) {
                line_tail
            } else {
                closing_advance.max(line_tail)
            };
            if next_height - source_tail > budget + EPS {
                break;
            }
            h = next_height;
            n += 1;
        }
        n
    }

    pub(super) fn stored_plain_cut_closing_advance(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        units: &[CellUnit],
        start: usize,
        end: usize,
    ) -> f64 {
        let profile = self.profile.get();
        if !(profile.hwp5_stored_pagination_layout() || profile.hwpx_stored_layout())
            || profile.session_edited()
            || cell.dirty_flag
            // Opening a freshly split row still owns its full flow advance:
            // progressing serialized lines do not authenticate that opening
            // frame's page tail. Once the row is a physical continuation,
            // its closing ink owns this band and the following line advance
            // belongs to the next band. Explicit saved frames above retain
            // their independent closing evidence in both cases.
            || (start == 0
                && profile.hwp5_stored_pagination_layout()
                && crate::renderer::typeset::is_reparsed_single_column_cell_split_row(
                    table,
                    usize::from(cell.row),
                ))
            || end == 0
            || end >= units.len()
        {
            return 0.0;
        }
        // 현재 유닛과 실제 연속 LineSeg가 잉크와 후속 전진을 함께 인증한다.
        // 같은 셀의 다른 문단을 재조판했다는 이유로 이 현재 줄의 간격을 지우지 않는다.
        let unit = &units[end - 1];
        let Some(para) = cell.paragraphs.get(unit.para_idx) else {
            return 0.0;
        };
        if !crate::renderer::cell_paragraph_has_only_text_metadata(para)
            || para.stored_text_partition_is_dirty()
            || para.cell_format_vpos_dirty
            || unit.vis_end != unit.vis_start + 1
        {
            return 0.0;
        }
        let Some(line) = para.line_segs.get(unit.vis_start) else {
            return 0.0;
        };
        if cell.row_span <= 1 {
            // An ordinary cell's paragraph-local reset is not proof of a
            // shared line frame. Authenticate consecutive lines of the same
            // unchanged paragraph before removing their inter-line advance.
            let next = &units[end];
            let Some(next_para) = cell.paragraphs.get(next.para_idx) else {
                return 0.0;
            };
            let Some(next_line) = next_para.line_segs.get(next.vis_start) else {
                return 0.0;
            };
            let same_paragraph = next.para_idx == unit.para_idx && next.vis_start == unit.vis_end;
            let serialized_paragraph_successor = next.para_idx == unit.para_idx + 1
                && unit.vis_end == para.line_segs.len()
                && next.vis_start == 0
                && next_para.controls.is_empty()
                && !next_para.stored_text_partition_is_dirty()
                && !next_para.cell_format_vpos_dirty
                && crate::renderer::typeset::is_reparsed_single_column_cell_split_row(
                    table,
                    usize::from(cell.row),
                );
            // [hwpx-cowork] 2026-12-22 ups093: 0.9.3 d7b5286cbf에서 옮김 — 첫 문단의 여러 저장 글줄 뒤에 새 셀 좌표가
            // 이어지면 이미 고른 컷은 마지막 줄 상자에서 닫힌다(끝 줄간격을 두 조각에 예약하지 않는다).
            let first_paragraph_frame_restart = unit.para_idx == 0
                && unit.vis_start > 0
                && unit.vis_end == para.line_segs.len()
                && next.para_idx == 1
                && next.vis_start == 0
                && next_para.text.trim().is_empty()
                && self.stored_plain_paragraph_restart(cell, table, para, next_para);
            let progressing_line = (same_paragraph || serialized_paragraph_successor)
                && next_line.vertical_pos >= line.vertical_pos.saturating_add(line.line_height);
            if !(progressing_line || first_paragraph_frame_restart)
                || next_line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
                    != 0
            {
                return 0.0;
            }
        }
        if line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
            || line.line_height <= 0
            || line.line_spacing < 0
        {
            return 0.0;
        }
        hwpunit_to_px(line.line_spacing, self.dpi)
            .min((unit.height - hwpunit_to_px(line.line_height, self.dpi)).max(0.0))
    }

    pub(in crate::renderer::layout) fn stored_plain_spanning_frame_owns_alignment(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        start: usize,
        end: usize,
        boundary_row: usize,
        styles: &ResolvedStyleSet,
    ) -> bool {
        if cell.row_span <= 1 {
            return false;
        }
        if start == 0
            && self.stored_span_closed_grid_frame_owner(table, cell, boundary_row, styles)
                == Some(end)
        {
            return true;
        }
        let units = self.cell_units(cell, table, styles);
        if start == 0
            && self.stored_spanning_frame_cut_trailing_spacing(table, cell, &units, end) > 0.0
        {
            return true;
        }
        if start == 0 || start >= units.len() || end < units.len() {
            return false;
        }
        let unit = &units[start];
        cell.paragraphs.get(unit.para_idx).is_some_and(|para| {
            self.stored_plain_zero_origin_line_boundary(cell, table, para, unit.vis_start)
        }) && units[start + 1..]
            .iter()
            .all(|unit| !unit.stored_frame_break_before && !unit.hard_break_before)
    }

    /// [#7552] 높이로 구한 병합 칸 유닛 경계를 칸 자신의 저장 쪽 되감김에 맞춘다.
    ///
    /// 쪽을 넘는 병합 칸은 끝 컷 부기를 받지 못해 조각 높이에 드는 만큼 유닛을 채운다.
    /// 그런데 저장 사다리는 그 칸의 문단 줄이 `vpos` 를 되감는 자리에서 한/글이 쪽을
    /// 넘겼다고 증언한다(1376496 3쪽 r=8 칸: p2..p35, p36 앞 되감김). 높이 채움이
    /// 그 되감김 경계를 한 유닛 넘으면 경계로 맞춘다. 이 조각의 끝과 다음
    /// 조각의 시작이 같은 함수를 거치므로 `eu == 다음 su` 계약은 유지된다.
    /// 편집·재조판한 칸이나 합성 줄은 증거로 쓰지 않는다.
    pub(crate) fn snap_units_to_stored_cell_reset(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        lower: usize,
        fit: usize,
    ) -> usize {
        let profile = self.profile.get();
        if !(profile.hwp5_stored_pagination_layout() || profile.hwpx_stored_layout())
            || profile.session_edited()
            || cell.dirty_flag
            || self
                .render_normalization
                .borrow()
                .cell_frame_reflowed(table, cell)
        {
            return fit;
        }
        let units = self.cell_units(cell, table, styles);
        let stored_line = |unit: &CellUnit, first: bool| {
            let para = cell.paragraphs.get(unit.para_idx)?;
            if para.stored_text_partition_is_dirty() || para.cell_format_vpos_dirty {
                return None;
            }
            let index = if first {
                unit.vis_start
            } else {
                unit.vis_end.checked_sub(1)?
            };
            let seg = para.line_segs.get(index)?;
            (seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0)
                .then_some(seg.vertical_pos)
        };
        // 높이 추정은 선언 행높이와 실제 조판의 차이로 경계에서 한 유닛 넘친다(#6803:
        // 3쪽 끝 37 vs 되감김 36). 한 유닛 **아래**의 되감김만 경계로 채택한다. 위로 맞추면
        // 이 조각의 상자에 들지 않는 줄을 그리게 되고(4쪽 69 → 70 시험에서 두 줄이 칸 밖),
        // 더 먼 되감김은 이 조각의 경계가 아니다.
        let is_reset = |k: usize| {
            k > lower
                && k < units.len()
                && (cell.paragraphs.get(units[k].para_idx).is_some_and(|para| {
                    units[k - 1].para_idx == units[k].para_idx
                        && self.stored_plain_zero_origin_line_boundary(
                            cell,
                            table,
                            para,
                            units[k].vis_start,
                        )
                }) || matches!(
                    (stored_line(&units[k - 1], false), stored_line(&units[k], true)),
                    (Some(before), Some(after)) if after < before
                ))
        };
        if is_reset(fit) {
            fit
        } else if fit > 0 && is_reset(fit - 1) {
            fit - 1
        } else {
            fit
        }
    }

    /// [Task #993] 한 셀의 유닛 범위 `[start_unit, end_unit)`를 문단별 줄 범위로
    /// 변환한다. `layout_partial_table`이 `RowCut`으로 가시 범위를 렌더할 때
    /// 사용 — 결과는 종전 `compute_cell_line_ranges`와 같은
    /// `Vec<(start_line, end_line)>` 형식(문단마다 1개, 미가시 문단은 `(0,0)`).
    pub(crate) fn cell_line_ranges_from_cut(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        start_unit: usize,
        end_unit: usize,
    ) -> Vec<(usize, usize)> {
        let units = self.cell_units(cell, table, styles);
        let mut ranges = vec![(0usize, 0usize); cell.paragraphs.len()];
        let mut seen = vec![false; cell.paragraphs.len()];
        let lo = start_unit.min(units.len());
        let hi = end_unit.min(units.len());
        for u in units.iter().take(hi).skip(lo) {
            if u.para_idx >= ranges.len() {
                continue;
            }
            if !seen[u.para_idx] {
                ranges[u.para_idx] = (u.vis_start, u.vis_end);
                seen[u.para_idx] = true;
            } else {
                let r = &mut ranges[u.para_idx];
                r.0 = r.0.min(u.vis_start);
                r.1 = r.1.max(u.vis_end);
            }
        }
        ranges
    }

    /// Runtime-projected lines describe content atoms, not a stored page frame.
    /// Their cut height must not be stretched merely because it starts a page.
    pub(in crate::renderer::layout) fn cell_cut_has_projected_lines(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        start_unit: usize,
        end_unit: usize,
    ) -> bool {
        self.cell_units(cell, table, styles)
            .iter()
            .take(end_unit)
            .skip(start_unit)
            .any(|unit| {
                cell.paragraphs.get(unit.para_idx).is_some_and(|para| {
                    para.line_segs
                        .iter()
                        .take(unit.vis_end)
                        .skip(unit.vis_start)
                        .any(|line| {
                            line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
                                != 0
                        })
                })
            })
    }

    /// Empty paragraphs own content atoms, not physical ComposedLines. Gap-only
    /// units and nested/control units must not grant an empty paragraph owner.
    pub(in crate::renderer::layout) fn cell_cut_empty_paragraph_owners(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        start_unit: usize,
        end_unit: usize,
    ) -> Vec<bool> {
        let units = self.cell_units(cell, table, styles);
        let mut owners = vec![false; cell.paragraphs.len()];
        for unit in units.iter().take(end_unit).skip(start_unit) {
            // [hwpx-cowork] 2026-12-22 ups093b: 칸을 키우는 글 앞/뒤 표만 든 문단은 앵커 줄을 가진 조각과 남은 행을 가진 조각이 모두
            // 소유한다 — 빼면 그 조각에서 안쪽 표가 그려지지 않는다.
            if cell.paragraphs.get(unit.para_idx).is_some_and(|para| {
                para.controls.iter().any(|control| {
                    matches!(control, Control::Table(child)
                        if crate::renderer::float_placement::overlay_table_grows_cell(para, child))
                })
            }) {
                owners[unit.para_idx] = true;
                continue;
            }
            if unit.empty_spacer
                && unit.vis_start == 0
                && unit.vis_end == 1
                && unit.nested_row.is_none()
                && unit.nested_table_fragment.is_none()
                && unit.non_inline_control_range.is_none()
            {
                if let Some(owner) = owners.get_mut(unit.para_idx) {
                    *owner = true;
                }
            }
        }
        owners
    }

    /// 원본 프레임의 현재 컷에 속한 빈 줄의 물리 높이. private 소유 필드의
    /// 해석은 CellUnit 생산자가 담당하고, paint에는 확정 전진량만 전달한다.
    pub(in crate::renderer::layout) fn stored_empty_line_advances_for_cut(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        cut: Option<(usize, usize)>,
    ) -> Vec<Option<f64>> {
        let units = self.cell_units(cell, table, styles);
        let (start, end) = cut.unwrap_or((0, units.len()));
        cell.paragraphs
            .iter()
            .enumerate()
            .map(|(index, _)| {
                self.stored_empty_line_advance_hu(cell, index)?;
                units.iter().take(end).skip(start).find_map(|unit| {
                    (unit.para_idx == index
                        && unit.empty_spacer
                        && unit.vis_start == 0
                        && unit.vis_end == 1
                        && unit.height > 0.0)
                        .then_some(unit.height)
                })
            })
            .collect()
    }

    pub(crate) fn cell_cut_contains_non_inline_control_units(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        start_unit: usize,
        end_unit: usize,
        para_idx: usize,
    ) -> bool {
        let units = self.cell_units(cell, table, styles);
        let lo = start_unit.min(units.len());
        let hi = end_unit.min(units.len()).max(lo);
        let has_non_inline_control = cell.paragraphs.get(para_idx).is_some_and(|para| {
            para.controls.iter().any(|control| match control {
                Control::Picture(picture) => !picture.common.treat_as_char,
                Control::Shape(shape) => !shape.common().treat_as_char,
                _ => false,
            })
        });
        if !has_non_inline_control {
            return false;
        }

        // 현재 컷 안에 non-inline 개체가 차지하는 명시 유닛이 실제로 포함될 때만
        // 셀 안 non-inline 개체를 그린다. 같은 문단의 텍스트 줄만 continuation 에
        // 남아 있는 경우까지 허용하면 이전 쪽 그림이 모든 페이지에 반복된다.
        units.iter().take(hi).skip(lo).any(|unit| {
            unit.para_idx == para_idx
                && unit.vis_start == unit.vis_end
                && !unit.empty_spacer
                && unit.nested_row.is_none()
                && !unit.mixed_nested_fragment
        })
    }

    pub(crate) fn cell_cut_owns_deferred_picture_band(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        cut: Option<(usize, usize)>,
        para_idx: usize,
    ) -> bool {
        let Some((start, end)) = cut else {
            return false;
        };
        let Some(para) = cell.paragraphs.get(para_idx) else {
            return false;
        };
        if crate::renderer::float_placement::deferred_picture_band_height(para, self.dpi).is_none()
        {
            return false;
        }
        let units = self.cell_units(cell, table, styles);
        let Some(host) = units
            .iter()
            .position(|unit| unit.para_idx == para_idx && unit.vis_start < unit.vis_end)
        else {
            return false;
        };
        let Some(owner) = units.iter().position(|unit| {
            unit.para_idx == para_idx
                && unit.non_inline_control_range == Some((0, para.controls.len() - 1))
        }) else {
            return false;
        };
        host < start
            && start <= owner
            && owner < end
            && host + 1 < owner
            && units[host + 1..owner]
                .iter()
                .any(|unit| unit.para_idx != para_idx)
    }

    /// `cell_cut_contains_non_inline_control_units`의 control-identity 버전.
    ///
    /// Square/Tight/Through flow fragment와 TopAndBottom atomic unit 은 control
    /// range의 **첫** unit을 포함한 cut만 picture/shape를 emit한다. 같은 control의
    /// 뒷 unit은 다음 physical fragment에서 다시 image를 paint하지 않는다 .
    /// range가 없는 레거시 unit만 paragraph-level 판정을 유지한다.
    pub(crate) fn stored_partitioned_picture_cell_is_fragmentable(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> bool {
        !self.profile.get().session_edited()
            && (self.profile.get().hwp5_stored_pagination_layout()
                || self.profile.get().hwpx_stored_layout())
            && !self
                .render_normalization
                .borrow()
                .cell_frame_reflowed(table, cell)
            && crate::renderer::float_placement::stored_partitioned_picture_cell_flow(cell, table)
                .is_some()
            && self.cell_units(cell, table, styles).len() > 1
    }

    pub(in crate::renderer::layout) fn stored_partitioned_picture_fragment_height(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        cut: Option<(usize, usize)>,
    ) -> Option<f64> {
        if !self.stored_partitioned_picture_cell_is_fragmentable(cell, table, styles) {
            return None;
        }
        let units = self.cell_units(cell, table, styles);
        let (start, end) = cut.unwrap_or((0, units.len()));
        // Partial-table cuts use usize::MAX for an open terminal end.
        // Resolve that owner boundary against this cell's accepted unit list.
        let end = if end == usize::MAX { units.len() } else { end };
        let selected = units.get(start..end)?;
        (!selected.is_empty()).then(|| selected.iter().map(|unit| unit.height).sum())
    }

    pub(in crate::renderer::layout) fn stored_partitioned_picture_closing_line(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        cut: Option<(usize, usize)>,
    ) -> Option<(f64, f64)> {
        let flow =
            crate::renderer::float_placement::stored_partitioned_picture_cell_flow(cell, table)?;
        let &(last, _) = flow.controls.last()?;
        self.stored_partitioned_picture_origin(cell, table, styles, cut, last)?;
        let height = hwpunit_to_px(flow.closing_line_height_hu, self.dpi);
        let end = self.stored_partitioned_picture_fragment_height(cell, table, styles, cut)?;
        Some((end - height, height))
    }

    pub(in crate::renderer::layout) fn stored_partitioned_picture_origin(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        cut: Option<(usize, usize)>,
        control_index: usize,
    ) -> Option<f64> {
        if self.profile.get().session_edited()
            || !(self.profile.get().hwp5_stored_pagination_layout()
                || self.profile.get().hwpx_stored_layout())
            || self
                .render_normalization
                .borrow()
                .cell_frame_reflowed(table, cell)
        {
            return None;
        }
        let flow =
            crate::renderer::float_placement::stored_partitioned_picture_cell_flow(cell, table)?;
        let mut origin = 0_i32;
        let mut first = true;
        for (index, &(owner, height)) in flow.controls.iter().enumerate() {
            if cut.is_some_and(|(start, end)| {
                !self.cell_cut_starts_non_inline_control(cell, table, styles, start, end, 0, owner)
            }) {
                continue;
            }
            if first && index < flow.opening_count {
                origin = flow.opening_slack_hu / 2;
            }
            first = false;
            if owner == control_index {
                return Some(hwpunit_to_px(origin, self.dpi));
            }
            origin += height;
        }
        None
    }

    pub(crate) fn cell_cut_starts_non_inline_control(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        start_unit: usize,
        end_unit: usize,
        para_idx: usize,
        control_idx: usize,
    ) -> bool {
        let Some(para) = cell.paragraphs.get(para_idx) else {
            return false;
        };
        // [hwpx-cowork] 2026-11-10: 자리차지 수식도 띠 유닛을 품은 조각만 그린다(`cell_flow_object_common`).
        let has_non_inline_control = para
            .controls
            .get(control_idx)
            .and_then(crate::renderer::float_placement::cell_flow_object_common)
            .is_some_and(|common| !common.treat_as_char);
        if !has_non_inline_control {
            return false;
        }

        let units = self.cell_units(cell, table, styles);
        let lo = start_unit.min(units.len());
        let hi = end_unit.min(units.len()).max(lo);
        let control_start = units.iter().position(|unit| {
            unit.para_idx == para_idx
                && unit
                    .non_inline_control_range
                    .is_some_and(|(first, last)| first <= control_idx && control_idx <= last)
        });
        if let Some(start) = control_start {
            return lo <= start && start < hi;
        }

        let mut saw_legacy_candidate = false;
        for unit in units.iter().take(hi).skip(lo) {
            let candidate = unit.para_idx == para_idx
                && unit.vis_start == unit.vis_end
                && !unit.empty_spacer
                && unit.nested_row.is_none()
                && !unit.mixed_nested_fragment;
            if !candidate {
                continue;
            }
            if unit.non_inline_control_range.is_none() {
                saw_legacy_candidate = true;
            }
        }
        saw_legacy_candidate
    }

    pub(crate) fn mixed_nested_split_from_cut(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        start_unit: usize,
        end_unit: usize,
        para_idx: usize,
    ) -> Option<NestedTableSplit> {
        let units = self.cell_units(cell, table, styles);
        let lo = start_unit.min(units.len());
        let hi = end_unit.min(units.len()).max(lo);
        let mut total = 0.0;
        let mut offset = 0.0;
        let mut visible_units: Vec<(f64, bool, bool, f64)> = Vec::new();
        let mut recursive_total = 0usize;
        let mut recursive_start = 0usize;
        let mut has_non_recursive_fragment = false;
        for (idx, unit) in units.iter().enumerate() {
            if unit.para_idx != para_idx || !unit.mixed_nested_fragment {
                continue;
            }
            if unit.mixed_nested_recursive {
                recursive_total += 1;
                if idx < lo {
                    recursive_start += 1;
                }
            } else {
                has_non_recursive_fragment = true;
            }
            total += unit.height;
            if idx < lo {
                offset += unit.height;
            }
            if idx >= lo && idx < hi {
                visible_units.push((
                    unit.height,
                    unit.mixed_nested_trailing,
                    unit.mixed_nested_recursive,
                    unit.mixed_nested_content_height,
                ));
            }
        }
        // `terminal` is scoped to this mixed nested stream, not the host
        // cell's entire unit list.  A completed inner table can be followed
        // by another paragraph/table in the same outer cell; treating it as
        // non-terminal drops its final reservation and shortens the current
        // frame (42065 p13→p15).
        let terminal = !units
            .iter()
            .skip(hi)
            .any(|unit| unit.para_idx == para_idx && unit.mixed_nested_fragment);
        let successor_trailing_reservation = trailing_reservation_after_final_source_owner(
            para_idx,
            units.get(hi).map(MixedNestedOwnerMarker::from),
            units
                .iter()
                .skip(hi.saturating_add(1))
                .map(MixedNestedOwnerMarker::from),
        );
        // Scalar fallback can carry a synthetic trailing window owned by its
        // successor. A recursive unit instead identifies an actual child
        // cursor: even an inkless closing band belongs to that selected cut.
        // Dropping it shortens the child's physical cell and changes Center
        // alignment before the next source page (42065 p12).
        if offset > 0.5 && !terminal {
            while visible_units
                .last()
                .is_some_and(|(_, trailing, recursive, _)| *trailing && !*recursive)
            {
                visible_units.pop();
            }
        }
        let flow_visible: f64 = visible_units.iter().map(|(h, _, _, _)| *h).sum();
        let recursive_visible = visible_units
            .iter()
            .filter(|(_, _, recursive, _)| *recursive)
            .count();
        let recursive_cut = if recursive_total > 0 && !has_non_recursive_fragment {
            // The terminal page can begin with a synthetic trailing unit that
            // only reserved physical flow on the preceding viewport.  It has
            // no visible child content and must not become the recursive
            // child's first source owner (42065 p17: 32px blank before the
            // heading).  Keep the unit in outer flow accounting and advance
            // only the authoritative child cursor past it.
            let leading_trailing = if terminal && offset > 0.5 {
                visible_units
                    .iter()
                    .take_while(|(_, trailing, recursive, content_height)| {
                        *trailing && *recursive && *content_height <= 0.5
                    })
                    .count()
            } else {
                0
            };
            let recursive_start = recursive_start + leading_trailing;
            let recursive_end =
                recursive_start + recursive_visible.saturating_sub(leading_trailing);
            Some(NestedTableCut {
                start_row: 0,
                end_row: 1,
                start_cut: if recursive_start == 0 {
                    Vec::new()
                } else {
                    vec![recursive_start]
                },
                end_cut: if recursive_end >= recursive_total {
                    Vec::new()
                } else {
                    vec![recursive_end]
                },
                is_block_split: false,
                start_cut_is_block: false,
            })
        } else {
            None
        };
        // Continuation pages still need the whole visible slice clipped in, even
        // when the same host cell has following paragraphs in the current cut.
        // Shrinking the clip to the first non-trailing unit keeps the flow
        // advance but clips the nested table content above the cell on page 8.
        let visible: f64 = flow_visible;
        let first_visible_content_height = visible_units
            .iter()
            .find_map(|(height, trailing, _, _)| (!*trailing).then_some(*height))
            .unwrap_or(0.0);
        let first_visible_paint_height = visible_units
            .iter()
            .find_map(|(_, trailing, _, content_height)| (!*trailing).then_some(*content_height))
            .unwrap_or(0.0);
        let last_visible_content_height = visible_units
            .iter()
            .rev()
            .find_map(|(height, trailing, _, _)| (!*trailing).then_some(*height))
            .unwrap_or(0.0);
        let first_visible_starts_after_table = units
            .iter()
            .skip(lo)
            .take(hi.saturating_sub(lo))
            .find(|unit| {
                unit.para_idx == para_idx
                    && unit.mixed_nested_fragment
                    && !unit.mixed_nested_trailing
            })
            .is_some_and(|unit| unit.mixed_nested_starts_after_table);
        let nested = cell.paragraphs.get(para_idx).and_then(|p| {
            p.controls.iter().find_map(|ctrl| match ctrl {
                Control::Table(t) => Some(&**t),
                _ => None,
            })
        });
        // `terminal` 자체는 마지막 tail의 source cut을 끄는 기존 안전장치다.
        // 그러나 마지막 RowBreak 행의 1×1 block child는 앞 fragment가 child 첫
        // source unit을 이미 소비했어도 terminal이 될 수 있다. 이 경우 물리 clip만
        // 쓰면 p33의 마지막 줄을 p34 top에 다시 paint한다(76076 p33→p34).
        // `native_short_parent_child_fragment_eligible`는 짧은 child를 paginator
        // unit으로 승격하는 별도 계약이고, 여기서는 이미 mixed source cut으로
        // 도달한 terminal child의 시작 cursor만 보존한다.
        let native_short_terminal_child = nested.is_some_and(|child| {
            self.native_short_parent_child_fragment_eligible(
                table,
                cell,
                child,
                self.nested_table_mixed_fragment_heights(child, styles)
                    .iter()
                    .map(|fragment| fragment.height)
                    .sum(),
            )
        });
        let terminal_rowbreak_source_cursor = nested.is_some_and(|child| {
            self.native_terminal_rowbreak_child_source_cursor_eligible(table, cell, child)
        });
        // 1×1 host 안의 1×1 표 continuation은 이전 조각의 첫 unit을 물리
        // reservation으로 이미 전진시킨다. 다음 조각의 content origin까지 원래
        // `offset`만 쓰면 그 unit이 다시 페이지 상단에 그려져 이후 제목/표가 한 줄씩
        // 아래로 drift한다. 이 중복은 종료 조각에도 남는다. terminal tail의 물리
        // clip 높이는 아래 `terminal_single_cell_tail` 분기가 별도로 보존하므로,
        // 여기서는 종료 여부와 관계없이 content origin을 같은 기준으로 전진시킨다
        // (42065 p12–p17).
        let single_cell_nested_continuation = table.row_count == 1
                && table.col_count == 1
                && cell.paragraphs.get(para_idx).is_some_and(|paragraph| {
                    paragraph.controls.iter().any(|control| {
                        matches!(control, Control::Table(nested) if nested.row_count == 1 && nested.col_count == 1)
                    })
                });
        // PR #4122가 만든 재귀 child cursor가 있으면 그 cursor가 소유권의
        // 권위다. scalar offset 보정은 재귀 투영이 없는 기존 fallback에만 쓴다.
        // [#4889] 보정이 이 조각의 가시 내용을 **통째로** 먹으면 안 된다.
        //
        // 이 보정은 앞 조각이 물리 reservation 으로 이미 전진시킨 첫 unit 을 다시 그리지
        // 않으려고 content origin 을 한 unit 앞으로 민다(42065 p12–p17). 그 전제는 "첫
        // unit 은 줄 하나 크기" 다. 그런데 블록 중첩 표는 **표 전체가 unit 하나**라, 가시
        // unit 이 그 표뿐인 조각에서는 표 높이만큼 밀려 조각에 남는 게 없어진다.
        //
        // 실측(18098267 2쪽): offset 36.4 + first_visible 2095.6 = 2132.0 으로 원점이
        // 내려가, 높이 2091.9 인 55×3 표가 -2049.9..42.0 에 놓여 가시 창(79.3..1084.7)에
        // 하나도 안 걸린다. 쪽수는 한/글과 같아(3/3) 어떤 게이트도 침묵한다.
        //
        // 조각에 남는 게 있을 때만 민다 — 42065 처럼 뒤따르는 unit 이 있는 조각은 그대로다.
        let compensation_would_consume_fragment =
            first_visible_content_height >= flow_visible - 0.5;
        let compensate_first_visible = recursive_cut.is_none()
            && offset > 0.5
            && single_cell_nested_continuation
            && !terminal
            && !first_visible_starts_after_table
            && !compensation_would_consume_fragment;
        let offset_within_start = if recursive_cut.is_some() {
            (offset - first_visible_content_height).max(0.0)
        } else if compensate_first_visible {
            offset + first_visible_content_height
        } else if self.profile.get().hwpx_stored_layout()
            && terminal
            && offset > 0.5
            && !first_visible_starts_after_table
            && cell.paragraphs.get(para_idx).is_some_and(|paragraph| {
                paragraph.controls.iter().any(|control| {
                    matches!(control, Control::Table(nested) if nested.row_count == 1 && nested.col_count == 1)
                })
            })
            // [hwpx-cowork] 2026-12-22: 아래 보정은 '첫 유닛이 글줄 하나'일 때의 것이다. 첫 유닛이 안쪽 표처럼 어느 글줄보다 크면 그 높이만큼 건너뛰어
            // 표의 글이 통째로 사라진다(86712 28쪽: 첫 유닛 143.7px = 3행 표, 34줄이 어디에도 안 보임).
            && nested.is_some_and(|child| {
                let tallest_text_line = child
                    .cells
                    .iter()
                    .flat_map(|child_cell| child_cell.paragraphs.iter())
                    .filter(|paragraph| {
                        !paragraph.controls.iter().any(|control| {
                            matches!(control, Control::Table(_) | Control::Picture(_) | Control::Shape(_))
                        })
                    })
                    .flat_map(|paragraph| paragraph.line_segs.iter())
                    .map(|line| line.line_height.saturating_add(line.line_spacing.max(0)))
                    .max()
                    .unwrap_or(0);
                first_visible_content_height
                    <= hwpunit_to_px(tallest_text_line, self.dpi).max(1.0) + 0.5
            })
        {
            // The HWPX outer RowBreak cell's last source unit is already
            // painted by the preceding fragment. Its terminal 1×1 child uses
            // a fresh viewport, so the raw source offset would paint that same
            // unit at the new page top. Advance by precisely one visible child
            // line; this preserves the terminal tail while starting from the
            // next physical source owner (#3637 HWP 2020 p26→p27).
            offset + first_visible_content_height
        } else {
            offset
        };
        let is_offset_continuation = offset_within_start > 0.5;
        let has_later_host_source_owner = units
            .iter()
            .skip(hi)
            .any(|unit| Self::cell_unit_has_visible_content(cell, unit));
        let terminal_table_before_host_successor = recursive_cut.is_none()
            && terminal
            && is_offset_continuation
            && self.profile.get().hwp5_stored_pagination_layout()
            && single_cell_nested_continuation
            && has_later_host_source_owner
            && cell
                .paragraphs
                .get(para_idx)
                .is_some_and(|paragraph| paragraph.text.trim().is_empty());
        let terminal_host_line_spacing = if terminal_table_before_host_successor {
            cell.paragraphs
                .get(para_idx)
                .and_then(|paragraph| paragraph.line_segs.first())
                .map(|segment| hwpunit_to_px(segment.line_spacing, self.dpi))
                .unwrap_or(0.0)
        } else {
            0.0
        };
        let terminal_continuation_inset = if terminal_table_before_host_successor {
            let nested_top_padding = cell
                .paragraphs
                .get(para_idx)
                .and_then(|paragraph| {
                    paragraph.controls.iter().find_map(|control| match control {
                        Control::Table(table) => Some(table),
                        _ => None,
                    })
                })
                .and_then(|table| {
                    table
                        .cells
                        .first()
                        .map(|nested_cell| self.resolve_cell_padding(nested_cell, table).2)
                })
                .unwrap_or(0.0);
            (first_visible_content_height - first_visible_paint_height).max(0.0)
                + nested_top_padding
        } else {
            0.0
        };
        let terminal_single_cell_tail = recursive_cut.is_none()
            && terminal
            && is_offset_continuation
            && single_cell_nested_continuation
            && !has_later_host_source_owner;
        let saved_nested_frame = recursive_cut
            .as_ref()
            .filter(|cut| {
                cut.start_row == 0
                    && cut.end_row == 1
                    && !cut.is_block_split
                    && !cut.start_cut_is_block
            })
            .and_then(|cut| {
                self.saved_nested_single_cell_frame_height(
                    nested?,
                    &cut.start_cut,
                    &cut.end_cut,
                    styles,
                )
            });
        let stored_block_frame = saved_nested_frame.or_else(|| {
            recursive_cut.as_ref().and_then(|cut| {
                crate::renderer::float_placement::stored_block_cell_flow(
                    &cell.paragraphs,
                    styles,
                    self.dpi,
                    |child| self.calc_nested_table_height(child, styles),
                )?;
                nested.map(|child| self.nested_cut_physical_height(child, cut, styles))
            })
        });
        let stored_text_frame = nested.zip(recursive_cut.as_ref()).and_then(|(child, cut)| {
            self.stored_nested_text_frame_for_cut(
                child,
                &cut.start_cut,
                &cut.end_cut,
                cut.start_cut_is_block,
                cut.is_block_split,
            )
        });
        let stored_text_physical_height = stored_text_frame.zip(nested).map(|(frame, child)| {
            hwpunit_to_px(
                frame.body_height_hu
                    + i32::from(child.outer_margin_top)
                    + i32::from(child.outer_margin_bottom),
                self.dpi,
            )
        });
        let visible_height = if let Some(physical) = stored_text_physical_height {
            physical
        } else if let Some(physical) = stored_block_frame {
            physical
        } else if terminal_table_before_host_successor {
            // 이 mixed stream은 끝났지만 같은 host cell에는 다음 source 문단이 있다.
            // 자식 표의 실제 마지막 unit까지만 frame을 닫고, host 문단의 후행
            // line-spacing은 아래 flow에만 더한다. terminal tail 보정까지 frame에
            // 넣으면 다음 separator 앞에 빈 표 영역이 생긴다(issue2007 p14).
            flow_visible + terminal_continuation_inset
        } else if recursive_cut.is_some() && is_offset_continuation && !terminal {
            // 재귀 child cursor는 이전 viewport가 예약한 첫 가시 unit을 source offset에서
            // 되감아 정확한 시작 owner를 복원한다. paint viewport도 같은 unit만큼
            // 늘려야 end_cut 안의 마지막 줄이 셀 clip 밖으로 잘리지 않는다. child cut이
            // source 끝을 제한하므로 다음 owner를 다시 그리지는 않는다(42065 p14/p15).
            flow_visible + first_visible_content_height
        } else if recursive_cut.is_none()
            && !terminal
            && offset <= 0.5
            && single_cell_nested_continuation
            && successor_trailing_reservation > 0.5
        {
            // 현재 cut이 자식 1×1 표의 모든 실제 source unit을 포함하고, 바로 다음
            // unit이 content 없는 trailing reservation이며 그 뒤에 실제 source owner가
            // 없을 때 그 reservation은 다음 쪽의 text owner가 아니다. scalar child
            // renderer는 물리 cell 높이로 같은 cut을 다시 계산하므로, 이 작은 예약
            // 높이를 clip에 보존하지 않으면 셀 padding 때문에 마지막 실제 줄 하나가
            // fitting budget 밖으로 밀린다(42065 p15).
            // flow 높이는 아래에서 `flow_visible`을 유지해 다음 sibling 위치는 바꾸지 않는다.
            flow_visible + successor_trailing_reservation
        } else if terminal_single_cell_tail {
            // The terminal 1×1 fragment has no successor to reserve space
            // for. Its final ordinary paragraphs are still laid out one
            // first-unit below the fragment origin, however, so both the
            // nested cell clip and its host RowBreak cell must retain that
            // physical tail. Otherwise the source remains in export-text but
            // SVG/Canvas clips it (42065 p17 section 4).
            flow_visible + first_visible_content_height * 2.0 + 4.0
        } else if self.profile.get().hwp5_stored_pagination_layout()
            && compensate_first_visible
            && !terminal
        {
            // `compensate_first_visible` advances the child content origin by
            // one unit because the preceding viewport already reserved it.
            // Native HWP5 must shorten the child paint viewport by the same
            // unit; otherwise its end advances one line past the RowCut and
            // both adjacent pages paint that line (42065 p10/p11).  Keep the
            // parent flow height unchanged so pagination/sibling placement
            // continues to use the authoritative RowCut geometry.
            (flow_visible - first_visible_content_height).max(0.0)
        } else if self.profile.get().hwp5_stored_pagination_layout()
            && is_offset_continuation
            && first_visible_starts_after_table
            && !terminal
        {
            // A new physical block can begin inside a continuation cut.  Its
            // first unit is not a preceding-page reservation, but the cut's
            // final unit is the successor viewport reservation.  Do not let
            // that final line extend the nested paint window past the RowCut
            // owner boundary (42065 p10/p11).
            (flow_visible + first_visible_content_height - 4.0 - last_visible_content_height)
                .max(visible)
        } else if terminal
            && is_offset_continuation
            && !compensate_first_visible
            && terminal_rowbreak_source_cursor
            && !native_short_terminal_child
        {
            // The long native terminal child starts from an exact source cursor, so the
            // leading source advance is restored as for other offset continuations. Its
            // terminal paint core is independently outside that flow slice: retain it in
            // the child viewport while excluding the same 4px mixed-flow allowance at
            // each exposed edge. 76076 p34: 354.68 + 24.2667 - 4 + 17.3333 - 4
            // = 388.28px, matching the PDF's 388.3px child frame without changing flow.
            (flow_visible + first_visible_content_height + last_visible_content_height - 8.0)
                .max(visible)
        } else if is_offset_continuation && !compensate_first_visible {
            // Mixed text+nested-table units include a small layout allowance
            // (`nested_h + 4.0`) so pagination has enough flow room. That
            // allowance must not expand the visible nested border, otherwise
            // the continuation box encloses the following host paragraph.
            (flow_visible + first_visible_content_height - 4.0).max(visible)
        } else {
            visible
        };
        if total <= 0.5 || visible <= 0.5 {
            return None;
        }
        let remaining = (total - offset).max(0.0);
        let flow_height = (if let Some(physical) = stored_text_physical_height {
            physical
        } else if let Some(physical) = saved_nested_frame {
            let child = nested.expect("saved nested frame owner");
            physical
                + hwpunit_to_px(
                    i32::from(child.outer_margin_top) + i32::from(child.outer_margin_bottom),
                    self.dpi,
                )
        } else if let Some(physical) = stored_block_frame {
            physical
        } else if terminal_table_before_host_successor {
            flow_visible + terminal_host_line_spacing
        } else if recursive_cut.is_some() {
            nested
                .filter(|_| offset > 0.0)
                .and_then(|child| {
                    self.plain_nested_continuation_frame_height(
                        child,
                        recursive_cut.as_ref().expect("recursive cut"),
                        styles,
                    )
                })
                .unwrap_or(flow_visible)
        } else if terminal_single_cell_tail {
            visible_height
        } else if is_offset_continuation && !compensate_first_visible {
            flow_visible + first_visible_content_height
        } else {
            flow_visible.min(remaining)
        }) + self
            .mixed_plain_child_boundary_spacing(cell, &units, lo, hi, para_idx);
        // 행 범위는 픽셀 오프셋에서 유도한다. 종전에는 `0..1` 로 고정해, 2행 이상
        // 중첩 표가 텍스트와 문단을 공유하면 연속 페이지가 **행 0 만** 다시 그리고
        // 뒤 행의 내용이 어느 페이지에도 나오지 않았다 (75544 pi=527: 2행 표,
        // off 672 + vis 747 = 전체 1419 로 높이 회계는 완전한데 end_row=1 이라
        // 행 1 의 25문단이 통째로 탈락). #1073 이 per-중첩행 컷 경로에서 고친
        // "row0 재렌더" 와 같은 결함이 혼재 문단 경로에 남아 있던 것이다.
        //
        // 높이 필드는 유닛 회계에서 온 값을 그대로 쓴다 — 조각 경계는 이미 컷이
        // 정했고, 행 변환은 "그 조각이 어느 행들을 담는가" 만 정한다.
        let force_source_start_cut = offset > 0.5
            && terminal
            && (native_short_terminal_child || terminal_rowbreak_source_cursor);
        let (start_row, end_row, mut row_offset_within_start, visible_height) = match nested {
            Some(_) if recursive_cut.is_some() => (0, 1, 0.0, visible_height),
            Some(nt) if nt.row_count > 1 => {
                let ncol = nt.col_count as usize;
                let nrow = nt.row_count as usize;
                let row_heights = self.resolve_row_heights(nt, ncol, nrow, None, styles, true);
                let cs = hwpunit_to_px(nt.cell_spacing as i32, self.dpi);
                let mut rows = calc_nested_split_rows(&row_heights, cs, offset, visible);
                // [#5846] 비종료 조각의 꼬리 행이 가시 창에 **일부만** 걸치면 이 조각에서
                // 뺀다.
                //
                // `calc_nested_split_rows` 는 연속 조각(offset>0)의 start_row 를 **행
                // 처음부터** 다시 그린다(`offset_within_start = 0`). 따라서 컷 조각이
                // 남긴 부분 행은 다음 쪽이 반드시 통째로 재렌더한다 — 컷 조각에 남겨 두면
                // 같은 내용이 두 쪽에 나온다. 기존 탈락 규칙은 `min(last_h*0.5, 10.0)` 라
                // 슬라이버가 10px 을 넘으면 부분 행을 그대로 뒀다.
                //
                // 실측(75544 pi=527, 59쪽): 2행 중첩 표(행높이 650.9 / 767.6)에 가시
                // 688.0 → end_row=2 로 행 1 이 35.3px 스텁으로 붙었고, 그 안의 25문단이
                // 전부 그 스텁에 그려져 본문 하한 1,046.9px 을 넘는 <text> 549개
                // (최하단 y=1,725.6px)가 셀 클립 밖으로 나갔다. 같은 내용은 60쪽이 행 1 을
                // 처음부터 다시 그려 이미 온전히 나온다.
                //
                // 온전한 행이 최소 하나 남을 때만 뺀다 — 조각이 통째로 비면 행 이월이
                // 무한히 미뤄질 수 있다. 높이 필드(visible_height/flow_height)는 유닛
                // 회계 값을 그대로 두어 부모 flow 소비와 조각 경계는 바뀌지 않는다.
                if !terminal && rows.end_row > rows.start_row + 1 {
                    let last = rows.end_row - 1;
                    let mut last_top = 0.0f64;
                    for (r, rh) in row_heights.iter().enumerate().take(last) {
                        last_top += rh;
                        if r + 1 < nrow {
                            last_top += cs;
                        }
                    }
                    let available_for_last = offset + visible - last_top;
                    if available_for_last + 0.5 < row_heights[last] {
                        rows.end_row = last;
                    }
                }
                let rows = rows;
                if terminal
                    && rows.start_row > 0
                    && rows.end_row == rows.start_row + 1
                    && cell.paragraphs[para_idx]
                        .controls
                        .iter()
                        .filter(|control| matches!(control, Control::Table(_)))
                        .count()
                        == 1
                {
                    if let Some((start_cut, height)) =
                        self.stored_empty_prefix_row_closing_frame(nt, rows.start_row, styles)
                    {
                        return Some(NestedTableSplit {
                            start_row: rows.start_row,
                            end_row: rows.end_row,
                            visible_height: height,
                            flow_height: height,
                            offset_within_start: 0.0,
                            content_offset: offset,
                            force_source_start_cut: false,
                            replay_terminal_boundary_unit: false,
                            terminal: true,
                            recursive_cut: Some(NestedTableCut {
                                start_row: rows.start_row,
                                end_row: rows.end_row,
                                start_cut,
                                end_cut: Vec::new(),
                                is_block_split: false,
                                start_cut_is_block: false,
                            }),
                        });
                    }
                }
                // [#3658] 종료 조각: start_row 상단 중 이전 쪽에 이미 보인 밴드만큼
                // 내부 오프셋을 부여한다. 종전(0.0 고정)에는 종료 조각이 start_row 를
                // 처음부터 재적층해 행 그리드보다 커지고, 초과한 꼬리 문단이 셀 하단
                // 드롭에 걸려 어느 쪽에도 렌더되지 않았다 (75544 pi=527: 재적층 766px
                // vs 행높이 747px → 마지막 2문단 유실). 이미 보인 밴드를 건너뛰면
                // 잔여 콘텐츠가 행 그리드 안에 들어가고 중복 렌더도 없다.
                let shown_band = if terminal && rows.start_row > 0 && rows.end_row >= nrow {
                    let mut prefix = 0.0f64;
                    for (r, rh) in row_heights.iter().enumerate().take(rows.start_row) {
                        prefix += rh;
                        if r + 1 < nrow {
                            prefix += cs;
                        }
                    }
                    let band = offset - prefix;
                    if band > 0.5 {
                        band
                    } else {
                        0.0
                    }
                } else {
                    0.0
                };
                let vis_h = if terminal && shown_band > 0.0 {
                    // 종료 조각의 표시 상자는 포함 행 전체(그리드) 높이를 유지한다 —
                    // 유닛 회계 기반 상자가 행 그리드보다 작으면 셀 클립이 꼬리를 자른다.
                    visible_height.max(rows.visible_height)
                } else {
                    visible_height
                };
                (rows.start_row, rows.end_row, shown_band, vis_h)
            }
            // 1행 표는 종전 규약 유지 — 행 경계가 없어 오프셋만으로 이어진다.
            _ => (0, 1, offset_within_start, visible_height),
        };
        if terminal_table_before_host_successor {
            // continuation 첫 line box의 leading과 셀 top padding을 source offset에서
            // 되돌려 현재 fragment 안에 다시 보인다. paint만 아래로 옮기며 위에서
            // 계산한 flow_height에는 더하지 않아 다음 host 문단 위치는 유지한다.
            row_offset_within_start =
                (row_offset_within_start - terminal_continuation_inset).max(0.0);
        }
        Some(NestedTableSplit {
            start_row,
            end_row,
            visible_height,
            flow_height,
            // Keep one visible content unit reserved in bbox/flow so the
            // border wraps only that tail line and the following paragraph in
            // the host cell starts below it. This reservation is physical
            // space only; `offset_within_start` above remains the full
            // consumed content origin.
            // 긴 terminal child는 source cursor가 p33까지의 단위를 이미 버린다.
            // 같은 offset으로 물리 원점까지 올리면 p34의 새 첫 줄도 clip 위로
            // 이중 소비된다. 이 예외는 실제 terminal fragment에만 속한다.
            // #5705의 nonterminal 19..68 조각은 terminal cursor eligibility도 true였지만
            // `terminal=false`; 여기서 327.213px source offset을 0으로 지우자 앞 조각을
            // 재생해 셀 줄 26개가 쪽 밖으로 밀렸다. nonterminal은 계산한 offset을 보존한다.
            // short-parent 계약은 기존 물리 inset을 유지한다.
            offset_within_start: if terminal
                && terminal_rowbreak_source_cursor
                && !native_short_terminal_child
            {
                0.0
            } else {
                row_offset_within_start
            },
            content_offset: offset,
            force_source_start_cut,
            // p33→34류(terminal_rowbreak_source_cursor만 true)는 이미 소유가 끝난 마지막
            // unit을 재생하면 안 되므로, native short-parent 형상에서만 켠다.
            replay_terminal_boundary_unit: native_short_terminal_child,
            terminal,
            recursive_cut,
        })
    }

    /// Physical header band preceding a nested-row continuation.
    /// These repetitions occupy space without consuming additional body units.
    /// Child paint prepends the same leading rows before its starting row.
    pub(in crate::renderer::layout) fn nested_continuation_header_height(
        &self,
        cell: &crate::model::table::Cell,
        units: &[CellUnit],
        start: usize,
        styles: &ResolvedStyleSet,
    ) -> f64 {
        let Some(unit) = units.get(start) else {
            return 0.0;
        };
        let Some(row) = unit.nested_row.filter(|row| *row > 0) else {
            return 0.0;
        };
        // The child repeats its header even when its first body row starts at
        // an intra-row cut. The header is physical space, independent of the
        // body's unit cursor and of whether the selected row is terminal.
        if unit.nested_table_fragment.is_none() {
            return 0.0;
        }
        let Some(para) = cell.paragraphs.get(unit.para_idx) else {
            return 0.0;
        };
        let mut children = para.controls.iter().filter_map(|control| match control {
            Control::Table(child) => Some(child.as_ref()),
            _ => None,
        });
        let Some(child) = children.next() else {
            return 0.0;
        };
        if children.next().is_some() {
            return 0.0;
        }
        // 앞쪽 바깥여백은 제목행 반복 여부와 별개인 이어받기 상자의 공간이다.
        let headers = if child.repeat_header {
            child.leading_header_rows()
        } else {
            Vec::new()
        };
        let heights = self.resolve_row_heights(
            child,
            child.col_count as usize,
            child.row_count as usize,
            None,
            styles,
            true,
        );
        let spacing = hwpunit_to_px(child.cell_spacing as i32, self.dpi);
        let outer_margin = if child.common.treat_as_char {
            0.0
        } else {
            // 마지막 유닛은 생산자의 terminal_band로 아래 여백을 이미 소유한다.
            // 시작 띠에서 다시 더하면 뒤 문단이 같은 여백만큼 한 번 더 밀린다.
            hwpunit_to_px(child.outer_margin_top as i32, self.dpi)
        };
        outer_margin
            + headers
                .into_iter()
                .filter(|header| *header < row)
                .map(|header| heights.get(header).copied().unwrap_or(0.0) + spacing)
                .sum::<f64>()
    }

    /// [#4069] 바깥 셀 컷에 선택된 `CELL` 분할 중첩 표 조각을 자식 표의
    /// `(row, RowCut)` 범위로 되돌린다. 측정 원장에 기록한 시작/끝 cursor를
    /// 그대로 사용하므로 페이지마다 전체 행을 다시 그리는 scalar clip이 없다.
    pub(crate) fn nested_table_split_from_cut_units(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        start_unit: usize,
        end_unit: usize,
        para_idx: usize,
    ) -> Option<NestedTableSplit> {
        let units = self.cell_units(cell, table, styles);
        let lo = start_unit.min(units.len());
        let hi = end_unit.min(units.len()).max(lo);
        let mut first_unit: Option<&CellUnit> = None;
        let mut last_unit: Option<&CellUnit> = None;
        let run_start = units
            .iter()
            .position(|unit| unit.para_idx == para_idx && unit.nested_row.is_some())?;
        let run_end = units
            .iter()
            .rposition(|unit| unit.para_idx == para_idx && unit.nested_row.is_some())?
            + 1;
        // 저장 호스트의 원자 행은 기존 첫 프레임/문단 범위를 보존한다.
        // 저장 줄 없는 재조판 호스트의 행과 실제 내부 컷은 같은 재귀 원장을 쓴다.
        if !Self::nested_row_run_uses_recursive_frame(
            cell.paragraphs.get(para_idx)?,
            &units[run_start..run_end],
        ) {
            return None;
        }
        let mut visible_height = 0.0;
        let mut flow_height = 0.0;
        for unit in units.iter().take(hi).skip(lo) {
            if unit.para_idx != para_idx || unit.nested_row.is_none() {
                continue;
            }
            first_unit.get_or_insert(unit);
            last_unit = Some(unit);
            flow_height += unit.height;
            visible_height += unit.height - unit.nested_host_closing_line_height;
        }
        let (first_unit, last_unit) = (first_unit?, last_unit?);
        let first_index = units
            .iter()
            .position(|unit| std::ptr::eq(unit, first_unit))?;
        let last_index = units
            .iter()
            .rposition(|unit| std::ptr::eq(unit, last_unit))?;
        let header = self.nested_continuation_header_height(cell, &units, first_index, styles);
        visible_height += header;
        flow_height += header;
        if first_index == lo {
            let carried_lead = Self::carried_float_lead_at(&units, first_index);
            visible_height -= carried_lead;
            flow_height -= carried_lead;
        }
        let cut = Self::nested_row_projection_cut(&units[first_index..=last_index])?;
        let terminal = last_unit
            .nested_table_fragment
            .as_ref()
            .is_none_or(|fragment| fragment.terminal);
        if let Some(adjustment) = self.reflow_recursive_run_extra(
            cell,
            styles,
            &units,
            run_start,
            run_end,
            first_index,
            last_index + 1,
            row_physical_band::CutHeight::Occupied,
        ) {
            visible_height += adjustment;
        }
        if let Some(advance) = self.reflow_recursive_run_extra(
            cell,
            styles,
            &units,
            run_start,
            run_end,
            first_index,
            last_index + 1,
            row_physical_band::CutHeight::Capacity,
        ) {
            // 다음 내용으로의 전진은 마지막 잉크 상자보다 클 수 있다.
            // viewport 끝의 줄간격을 없애도 다음 원점의 예약까지 없애지 않는다.
            flow_height += advance;
        }
        Some(NestedTableSplit {
            start_row: cut.start_row,
            end_row: cut.end_row,
            visible_height,
            flow_height,
            offset_within_start: 0.0,
            content_offset: 0.0,
            force_source_start_cut: false,
            replay_terminal_boundary_unit: false,
            terminal,
            recursive_cut: Some(cut),
        })
    }

    /// 컷 유닛 범위를 **중첩 표 행 범위**로 옮긴다 (per-중첩행 유닛 경로).
    ///
    /// per-중첩행 분해가 붙은 문단은 유닛이 `nested_row` 를 들고 있으므로, 컷에 들어온
    /// 유닛들의 행 번호에서 곧바로 범위를 얻는다.
    ///
    /// 종전에는 호출부가 "컷 유닛 인덱스 == 중첩행 번호" 라고 가정해 셀이 **문단 1개**
    /// 일 때만 이 경로를 썼다. 문단이 여럿인 셀에서는 유닛에 텍스트 줄이 섞여 인덱스가
    /// 행 번호가 아니게 되고, 그러면 렌더가 `available_h` 휴리스틱으로 폴백해 연속
    /// 페이지가 행 0 부터 다시 그린다(뒤 행 유실). 유닛이 이미 행 번호를 들고 있으니
    /// 인덱스 가정을 버리고 그 필드를 읽는다.
    pub(crate) fn nested_row_range_from_cut_units(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        start_unit: usize,
        end_unit: usize,
        para_idx: usize,
    ) -> Option<(usize, usize)> {
        let units = self.cell_units(cell, table, styles);
        let lo = start_unit.min(units.len());
        let hi = end_unit.min(units.len()).max(lo);
        let mut first: Option<usize> = None;
        let mut last: Option<usize> = None;
        for unit in units.iter().take(hi).skip(lo) {
            if unit.para_idx != para_idx {
                continue;
            }
            let Some(row) = unit.nested_row else {
                continue;
            };
            first = Some(first.map_or(row, |f: usize| f.min(row)));
            last = Some(last.map_or(row, |l: usize| l.max(row)));
        }
        match (first, last) {
            (Some(f), Some(l)) => Some((f, l + 1)),
            _ => None,
        }
    }

    /// RowBreak 분할의 컷 범위에 실제 보이는 내용이 남아 있는지 확인한다.
    ///
    /// 마지막 continuation 에 빈 문단/패딩만 남은 조각은 한컴 PDF에서 별도 페이지를
    /// 만들지 않는 경우가 있어, 페이지네이터가 terminal sliver 를 걸러낼 때 사용한다.
    pub(crate) fn row_cut_range_has_visible_content(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        start_cut: &[usize],
        end_cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> bool {
        let row_cells: Vec<&crate::model::table::Cell> = self
            .indexed_row_cut_cell_order(table, row)
            .into_iter()
            .filter_map(|idx| table.cells.get(idx))
            .collect();

        for (i, cell) in row_cells.iter().enumerate() {
            let units = self.cell_units(cell, table, styles);
            let su = start_cut.get(i).copied().unwrap_or(0).min(units.len());
            let eu = end_cut
                .get(i)
                .copied()
                .unwrap_or(units.len())
                .clamp(su, units.len());
            if units[su..eu]
                .iter()
                .any(|unit| Self::cell_unit_has_visible_content(cell, unit))
            {
                return true;
            }
        }

        false
    }

    pub(super) fn cell_unit_has_visible_content(cell: &crate::model::table::Cell, unit: &CellUnit) -> bool {
        if unit.is_stored_blank_frame_tail() {
            return false;
        }
        if unit.nested_row.is_some() {
            return true;
        }

        let Some(para) = cell.paragraphs.get(unit.para_idx) else {
            return false;
        };
        !para.text.trim().is_empty() || !para.controls.is_empty()
    }

    /// A projected mixed child normally folds each line's `line_height + line_spacing`
    /// into one [`CellUnit`]. The child-local final line is the exception: its spacing is
    /// removed because it is terminal *inside the child*. When an outer RowBreak cut later
    /// proves that this is only the child's terminal line, not the outer flow's terminal
    /// owner, recover that spacing from the immediately preceding line of the same source
    /// paragraph. Requiring equal content heights keeps this a lossless ledger recovery;
    /// mixed-metric and one-line terminal paragraphs decline instead of guessing.
    pub(super) fn projected_terminal_line_spacing(
        units: &[CellUnit],
        lo: usize,
        hi: usize,
        outer_para_idx: usize,
    ) -> f64 {
        let Some((terminal_idx, terminal)) =
            units
                .iter()
                .enumerate()
                .take(hi)
                .skip(lo)
                .rev()
                .find(|(_, unit)| {
                    unit.para_idx == outer_para_idx
                        && unit.mixed_nested_fragment
                        && !unit.mixed_nested_trailing
                        && unit.mixed_nested_content_height > 0.5
                })
        else {
            return 0.0;
        };
        let Some(source_para_idx) = terminal.mixed_nested_source_para_idx else {
            return 0.0;
        };
        units
            .iter()
            .take(terminal_idx)
            .skip(lo)
            .rev()
            .find(|unit| {
                unit.para_idx == outer_para_idx
                    && unit.mixed_nested_fragment
                    && !unit.mixed_nested_trailing
                    && unit.mixed_nested_source_para_idx == Some(source_para_idx)
                    && (unit.mixed_nested_content_height - terminal.mixed_nested_content_height)
                        .abs()
                        <= 0.5
            })
            .map(|unit| (unit.height - unit.mixed_nested_content_height).max(0.0))
            .unwrap_or(0.0)
    }

    /// Physical child frame for an authoritative source cut, shared by the
    /// parent's reservation and the child's viewport/flow advance.
    pub(in crate::renderer::layout) fn nested_cut_physical_height(
        &self,
        child: &crate::model::table::Table,
        cut: &NestedTableCut,
        styles: &ResolvedStyleSet,
    ) -> f64 {
        self.nested_cut_height(child, cut, styles, row_physical_band::CutHeight::Occupied)
    }

    pub(super) fn nested_cut_height(
        &self,
        child: &crate::model::table::Table,
        cut: &NestedTableCut,
        styles: &ResolvedStyleSet,
        purpose: row_physical_band::CutHeight,
    ) -> f64 {
        // [hwpx-cowork] 2026-12-22 같은 컷의 높이는 한 번만 잰다(겹겹 중첩 표의 곱셈 계산 — `nested_cut_height_cache`).
        let key = NestedCutHeightKey {
            table: child as *const crate::model::table::Table as usize,
            styles: styles as *const ResolvedStyleSet as usize,
            body_height: self.current_body_area.get().3.to_bits(),
            declared_trust: self.declared_trust_allowed.get(),
            rows: (cut.start_row, cut.end_row),
            cuts: (cut.start_cut.clone(), cut.end_cut.clone()),
            block: (cut.is_block_split, cut.start_cut_is_block),
            purpose,
        };
        if let Some(&height) = self.nested_cut_height_cache.borrow().get(&key) {
            return height;
        }
        let height = self.nested_cut_height_uncached(child, cut, styles, purpose);
        self.nested_cut_height_cache.borrow_mut().insert(key, height);
        height
    }

    fn nested_cut_height_uncached(
        &self,
        child: &crate::model::table::Table,
        cut: &NestedTableCut,
        styles: &ResolvedStyleSet,
        purpose: row_physical_band::CutHeight,
    ) -> f64 {
        if let Some(frame) = self.stored_nested_opening_cut_frame(child, cut, styles) {
            return frame.height;
        }
        if cut.start_row == 0 && cut.end_row == 1 && !cut.is_block_split && !cut.start_cut_is_block
        {
            if let Some(height) = self.saved_nested_single_cell_frame_height(
                child,
                &cut.start_cut,
                &cut.end_cut,
                styles,
            ) {
                return height;
            }
        }
        // [hwpx-cowork] 2026-12-02 온전한 자식 행은 그리기와 같은 측정 행 높이(`nested_table_painted_row_heights`)를 쓴다 —
        // 측정 없는 대체 셈(`resolve_row_heights(…, None, …)`)은 저장 줄 없는 합친 칸의 [표 + 글] 글줄을 빠뜨린 옛 행이라
        // 바깥 칸 내용이 그린 자식보다 짧게 잡혀 세로 가운데·아래 정렬이 내용을 아래로 밀었다(cellvalign c-span·b-span).
        let mut painted_rows: Option<Vec<f64>> = None;
        let mut physical = if cut.start_row > 0 && child.repeat_header {
            let rows = painted_rows
                .get_or_insert_with(|| self.nested_table_painted_row_heights(child, styles))
                .clone();
            let spacing = hwpunit_to_px(child.cell_spacing as i32, self.dpi);
            child
                .leading_header_rows()
                .into_iter()
                .filter(|&row| row < cut.start_row)
                .map(|row| rows[row] + spacing)
                .sum()
        } else {
            0.0
        };
        let complete_frame = cut.start_row == 0
            && cut.end_row == usize::from(child.row_count)
            && cut.start_cut.is_empty()
            && cut.end_cut.is_empty()
            && !cut.is_block_split
            && !cut.start_cut_is_block;
        let mut complete_rows = complete_frame.then(|| Vec::with_capacity(cut.end_row));
        for row in cut.start_row..cut.end_row {
            let start_cut = if row == cut.start_row {
                cut.start_cut.as_slice()
            } else {
                &[]
            };
            let end_cut = if row + 1 == cut.end_row {
                cut.end_cut.as_slice()
            } else {
                &[]
            };
            let content = self.row_cut_height(child, row, start_cut, end_cut, styles, purpose);
            let row_height = if start_cut.is_empty()
                && end_cut.is_empty()
                && (self.reflowed_fragment_row_uses_measured_height(child, row)
                    || (self.whole_fragment_row_uses_measured_height(child, row)
                        && child.cells.iter().any(|cell| {
                            cell.row_span > 1
                                && usize::from(cell.row) <= row
                                && row < usize::from(cell.row) + usize::from(cell.row_span)
                        }))) {
                // A complete child row paints the same resolved frame as an
                // ordinary table. Its source units alone omit physical space.
                let rows = painted_rows
                    .get_or_insert_with(|| self.nested_table_painted_row_heights(child, styles));
                content.max(rows.get(row).copied().unwrap_or(0.0))
            } else {
                content
            };
            physical += row_height;
            if let Some(rows) = complete_rows.as_mut() {
                rows.push(row_height);
            }
            if row + 1 < cut.end_row {
                physical += hwpunit_to_px(child.cell_spacing as i32, self.dpi);
            }
        }
        if let Some(rows) = complete_rows.as_mut() {
            physical += self
                .fit_complete_stored_row_frame(child, rows)
                .unwrap_or(0.0);
        }
        physical
    }

    /// Reflow's projected units own source content and the first/last host margins.
    /// Every actual child RowCut also owns its cell padding. Reserve that physical
    /// box before accepting the parent cut; paint consumes the same child cursor.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn reflow_recursive_run_extra(
        &self,
        cell: &crate::model::table::Cell,
        styles: &ResolvedStyleSet,
        units: &[CellUnit],
        run_start: usize,
        run_end: usize,
        lo: usize,
        hi: usize,
        purpose: row_physical_band::CutHeight,
    ) -> Option<f64> {
        let pi = units[run_start].para_idx;
        let para = cell.paragraphs.get(pi)?;
        let has_row_cuts =
            Self::nested_row_run_uses_recursive_frame(para, &units[run_start..run_end]);
        let child = para.controls.iter().find_map(|control| match control {
            Control::Table(child) => Some(child.as_ref()),
            _ => None,
        })?;
        let start = lo.max(run_start);
        let end = hi.min(run_end);
        if start >= end {
            return Some(0.0);
        }
        let selected = &units[start..end];
        // 호스트의 저장 글줄은 자식 표 안에서 선택한 행 컷의 물리 여백을
        // 대신하지 않는다. 실제 자식 커서와 앞뒤 띠를 함께 보존한 부분 투영은
        // 아래의 공통 자식 프레임 질의로 예약한다. 스칼라 저장 띠는 기존대로 둔다.
        let projects_partial_child_rows = has_row_cuts
            && (start > run_start || end < run_end)
            && selected
                .iter()
                .all(|unit| unit.nested_row_flow_edges.is_some());
        if !crate::renderer::para_has_no_stored_line_segs(para) && !projects_partial_child_rows {
            // 저장한 물리 띠의 부분 컷은 재해석하지 않는다. 전체 원본 표가
            // 선택됐고 저장 줄이 남은 빈 띠를 입증할 때만 공통 전체 상자를 쓴다.
            if start != run_start
                || end != run_end
                || !selected
                    .iter()
                    .all(|unit| unit.nested_row_flow_edges.is_some())
            {
                return None;
            }
            let cut = Self::nested_row_projection_cut(selected)?;
            if cut.start_row != 0
                || cut.end_row != usize::from(child.row_count)
                || !cut.start_cut.is_empty()
                || !cut.end_cut.is_empty()
            {
                return None;
            }
            let mut rows = self.resolve_row_heights(
                child,
                usize::from(child.col_count),
                usize::from(child.row_count),
                None,
                styles,
                true,
            );
            self.fit_complete_stored_row_frame(child, &mut rows)?;
            let physical = rows.iter().sum::<f64>()
                + hwpunit_to_px(i32::from(child.cell_spacing), self.dpi)
                    * rows.len().saturating_sub(1) as f64
                + selected
                    .iter()
                    .filter_map(|unit| unit.nested_row_flow_edges)
                    .map(|edge| edge.before + edge.after)
                    .sum::<f64>();
            return Some(physical - selected.iter().map(|unit| unit.height).sum::<f64>());
        }
        let cut = if units[run_start..run_end]
            .iter()
            .all(|unit| unit.mixed_nested_fragment && unit.mixed_nested_recursive)
        {
            NestedTableCut {
                start_row: 0,
                end_row: 1,
                start_cut: if start == run_start {
                    Vec::new()
                } else {
                    vec![start - run_start]
                },
                end_cut: if end == run_end {
                    Vec::new()
                } else {
                    vec![end - run_start]
                },
                is_block_split: false,
                start_cut_is_block: false,
            }
        } else if has_row_cuts {
            Self::nested_row_projection_cut(selected)?
        } else if start == run_start
            && end == run_end
            && selected.iter().all(|unit| unit.mixed_nested_fragment)
        {
            // A complete scalar projection owns the whole child frame. Partial
            // scalar cuts keep their existing viewport contract; they cannot
            // be reinterpreted as source-unit RowCuts.
            NestedTableCut {
                start_row: 0,
                end_row: usize::from(child.row_count),
                start_cut: Vec::new(),
                end_cut: Vec::new(),
                is_block_split: false,
                start_cut_is_block: false,
            }
        } else {
            return None;
        };
        let mut physical = self.nested_cut_height(child, &cut, styles, purpose);
        let repeats_outer_frame = reflow_nested_table_has_outer_frame(para, child)
            && Self::reflow_units_open_outer_frame(selected, Some(&cut));
        if selected
            .iter()
            .all(|unit| unit.nested_row_flow_edges.is_some())
        {
            physical += selected
                .iter()
                .filter_map(|unit| unit.nested_row_flow_edges)
                .map(|edges| edges.before + edges.after)
                .sum::<f64>();
            // 첫·끝 소유 유닛의 edges가 바깥여백도 이미 예약했다.
            // 중간 조각에 끝 여백을 반복하면 실제로 들어가는 다음 행을 밀어낸다.
            // 셀 내부에서 자른 재귀 viewport는 매 쪽의 물리 바깥 상자를 별도로 연다.
            if start > run_start {
                physical += self
                    .nested_row_continuation_outer_top(child, &cut)
                    .unwrap_or_else(|| {
                        if repeats_outer_frame {
                            hwpunit_to_px(child.outer_margin_top as i32, self.dpi)
                        } else {
                            0.0
                        }
                    });
            }
            if repeats_outer_frame && end < run_end {
                physical += hwpunit_to_px(child.outer_margin_bottom as i32, self.dpi);
            }
            // 반복 머리행은 상위 컷과 viewport가 이미 한 번 더한다.
            physical -= self.nested_continuation_header_height(cell, units, start, styles);
            // 내용 커서가 끝나도 생산자가 예약한 물리 띠는 남을 수 있다.
            // 실제 자식 상자가 더 요구하는 몫만 보완하고, 내용 높이만으로
            // 이미 소유한 프레임을 줄여 다음 문단의 원점을 앞당기지 않는다.
            return Some(
                (physical - selected.iter().map(|unit| unit.height).sum::<f64>()).max(0.0),
            );
        }
        let style = styles.para_styles.get(para.para_shape_id as usize);
        let ownership =
            reflow_fragment_content::ReflowHostCutOwnership::new(run_start, run_end, start, end)?;
        if ownership.owns_start || repeats_outer_frame {
            physical += hwpunit_to_px(child.outer_margin_top as i32, self.dpi);
        }
        if ownership.owns_end || repeats_outer_frame {
            physical += hwpunit_to_px(child.outer_margin_bottom as i32, self.dpi);
        }
        if start == run_start {
            if pi > 0 {
                physical += style.map(|style| style.spacing_before).unwrap_or(0.0);
            }
            if pi + 1 == cell.paragraphs.len() {
                physical += para_relative_float_table_lead(child, self.dpi);
            }
        }
        if end == run_end {
            if pi + 1 < cell.paragraphs.len() {
                physical += style.map(|style| style.spacing_after).unwrap_or(0.0);
            }
        }
        // The auto-row producer includes captions in its edge units. Keep those
        // source-owned reservations while comparing the actual child row boxes.
        if child.caption.is_some() {
            let height = self.calculate_caption_height(&child.caption, styles);
            let spacing = child
                .caption
                .as_ref()
                .map(|caption| hwpunit_to_px(caption.spacing as i32, self.dpi))
                .unwrap_or(0.0);
            match child.caption.as_ref().map(|caption| caption.direction) {
                Some(CaptionDirection::Top) if start == run_start => physical += height + spacing,
                Some(CaptionDirection::Bottom) if end == run_end => physical += height + spacing,
                _ => {}
            }
        }
        // 투영 유닛은 원래 행 안에서 다음 줄까지의 전진을 소유하지만,
        // 이어받은 자식의 실제 컷은 마지막 줄 상자에서 닫힐 수 있다.
        // 양의 추가분만 허용하면 이미 예약한 전진을 실제 상자에 남기므로
        // 같은 자식 컷의 물리 높이와 예약 합의 부호 있는 차이를 공유한다.
        // 부모가 별도로 합산하는 시작 띠도 이 예약 합에 한 번 포함한다.
        let reserved = selected.iter().map(|unit| unit.height).sum::<f64>()
            + self.nested_continuation_header_height(cell, units, start, styles);
        Some(physical - reserved)
    }

    /// [Task #1809] 종전 is_hwpx_source 조기 0 반환 제거 — 컷 이월 조각의 flow
    /// extra 는 소스 무관 기하다. 한글 편집기 대조(admrul_0072 서명 셀: 텍스트→
    /// 하단 경계 한글 25.5pt = extra 적용 25.9pt, 미적용 13.9pt)로 적용이 정답.
    ///
    /// [#4129] per-para O(P×U) 재스캔을 units 1-pass run-walk 로 재작성 (O(U)).
    /// mixed 유닛은 `cell_units_uncached` 의 단일 문단 루프(ascending `pi`)에서만
    /// 생성되므로 `para_idx` 가 유닛 순서상 단조 비감소 — 문단별 mixed run 이
    /// 연속 구간이다 (단조성은 아래 debug_assert 가 지킨다). 종전 구현과의 비트
    /// 동일성은 corpus 355개 전수 RHWP_2424_SHADOW A/B 대조로 검증했고, 게이트와
    /// reference 구현은 검증 완료 후 같은 PR 체인의 후속 레이어에서 제거했다.
    pub(super) fn mixed_nested_flow_extra_from_cut(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        start_unit: usize,
        end_unit: usize,
    ) -> f64 {
        self.mixed_nested_flow_extra_for_height(
            cell,
            table,
            styles,
            start_unit,
            end_unit,
            row_physical_band::CutHeight::Occupied,
        )
    }

    pub(super) fn mixed_nested_flow_extra_for_height(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        start_unit: usize,
        end_unit: usize,
        purpose: row_physical_band::CutHeight,
    ) -> f64 {
        let units = self.cell_units(cell, table, styles);
        let lo = start_unit.min(units.len());
        let hi = end_unit.min(units.len()).max(lo);
        let mut extra = 0.0;
        let mut recursive_parent_padding = 0.0f64;
        // [#4129 회귀 가드] 실제 유닛 방문 횟수 집계 — run-walk 는 호출당 ≤2×U.
        // per-para 재스캔(O(P×U))류가 되살아나면 통합 테스트의 스캔 총량 상한이
        // 폭발한다. 반환 직전 한 번에 프로세스 카운터로 누적한다.
        let mut issue4129_visited: u64 = 0;

        let mut u = 0;
        while u < units.len() {
            // Reflow recursive runs use their actual child RowCut even on the
            // first fragment. Group once so the parent scan remains O(U).
            if (cell
                .paragraphs
                .get(units[u].para_idx)
                .is_some_and(crate::renderer::para_has_no_stored_line_segs)
                || units[u].nested_row_flow_edges.is_some())
                && (units[u].mixed_nested_fragment || units[u].nested_row.is_some())
            {
                let run_start = u;
                let pi = units[u].para_idx;
                while u < units.len() && units[u].para_idx == pi {
                    issue4129_visited += 1;
                    u += 1;
                }
                // 같은 부모 컷 안에 뒤 유닛이 있으면 자식은 점유 끝이 아니라
                // 다음 내용으로의 전진을 소유한다. 빈 뒤 문단도 순서에서 제외하지 않는다.
                let run_purpose = if hi > u {
                    row_physical_band::CutHeight::Capacity
                } else {
                    purpose
                };
                if let Some(reserve) = self.reflow_recursive_run_extra(
                    cell,
                    styles,
                    &units,
                    run_start,
                    u,
                    lo,
                    hi,
                    run_purpose,
                ) {
                    extra += reserve;
                    continue;
                }
                // Atomic nested rows already carry their full physical height.
                // Skip the whole run rather than rescanning each row's suffix.
                if units[run_start..u]
                    .iter()
                    .all(|unit| unit.nested_row.is_some())
                {
                    continue;
                }
                u = run_start;
            }
            // 종전 per-para 루프는 0..paragraphs.len() 이라 범위 밖 para_idx
            // 유닛은 방문 자체가 없었다 — 동일하게 무시한다.
            if !units[u].mixed_nested_fragment || units[u].para_idx >= cell.paragraphs.len() {
                issue4129_visited += 1;
                u += 1;
                continue;
            }
            let para_idx = units[u].para_idx;
            let mut offset = 0.0;
            let mut total = 0.0;
            let mut visible_units: Vec<(f64, bool)> = Vec::new();
            let mut has_recursive_fragment = false;
            let mut has_non_recursive_fragment = false;
            let mut idx = u;
            while idx < units.len() {
                issue4129_visited += 1;
                let unit = &units[idx];
                if unit.mixed_nested_fragment {
                    if unit.para_idx != para_idx {
                        break;
                    }
                    if unit.mixed_nested_recursive {
                        has_recursive_fragment = true;
                    } else {
                        has_non_recursive_fragment = true;
                    }
                    total += unit.height;
                    if idx < lo {
                        offset += unit.height;
                    }
                    if idx >= lo && idx < hi {
                        visible_units.push((unit.height, unit.mixed_nested_trailing));
                    }
                }
                idx += 1;
            }
            debug_assert!(
                idx >= units.len() || units[idx].para_idx > para_idx,
                "cell_units mixed para_idx 단조성 위반: {} 뒤에 {}",
                para_idx,
                units[idx].para_idx,
            );
            u = idx;

            // A fragment ending exactly after a complete text child still has
            // a following source owner in the parent. Its closing line's
            // inter-line spacing belongs to that boundary; excluding it as a
            // child-local terminal line can accept one line whose full slot
            // does not fit. If the following owner is already in this cut,
            // its existing source advance accounts for the separation.
            extra += self.mixed_plain_child_boundary_spacing(cell, &units, lo, hi, para_idx);
            if total <= 0.5 || offset <= 0.5 {
                continue;
            }
            // 비가시 tail도 부모가 이미 예약한 공간이다. paint 대상에서 제거하기
            // 전의 합을 자식 물리 상자와 대조해야 같은 빈 줄을 두 번 더하지 않는다.
            let reserved_flow: f64 = visible_units.iter().map(|(height, _)| *height).sum();
            while visible_units.last().is_some_and(|(_, trailing)| *trailing) {
                visible_units.pop();
            }
            let flow_visible: f64 = visible_units.iter().map(|(height, _)| *height).sum();
            if flow_visible <= 0.5 {
                continue;
            }
            let first_visible_content_height = visible_units
                .iter()
                .find_map(|(height, trailing)| (!*trailing).then_some(*height))
                .unwrap_or(0.0);
            let offset_within_start = (offset - first_visible_content_height).max(0.0);
            let terminal = end_unit >= units.len();
            // 실제 자식 컷을 공유하는 재귀 원장은 입력 형식과 무관하게 선택한 유닛을 소유한다.
            // 바깥 HWPX 셀에 다른 표가 있어도 헤더·안여백 예약을 보존한다.
            // 재귀 커서가 없는 기존 scalar 스트림은 제외한다.
            let authoritative_recursive_run = has_recursive_fragment && !has_non_recursive_fragment;
            let single_cell_nested_continuation = table.row_count == 1
                && table.col_count == 1
                && cell.paragraphs.get(para_idx).is_some_and(|paragraph| {
                    paragraph.controls.iter().any(|control| {
                        matches!(control, Control::Table(nested) if nested.row_count == 1 && nested.col_count == 1)
                    })
                });
            let native_short_parent_child = cell
                .paragraphs
                .get(para_idx)
                .and_then(|paragraph| {
                    paragraph.controls.iter().find_map(|control| match control {
                        Control::Table(child) => Some(child.as_ref()),
                        _ => None,
                    })
                })
                .is_some_and(|child| {
                    self.native_short_parent_child_fragment_eligible(
                        table,
                        cell,
                        child,
                        self.nested_table_mixed_fragment_heights(child, styles)
                            .iter()
                            .map(|fragment| fragment.height)
                            .sum(),
                    )
                });
            let native_terminal_rowbreak_child = cell
                .paragraphs
                .get(para_idx)
                .and_then(|paragraph| {
                    paragraph.controls.iter().find_map(|control| match control {
                        Control::Table(child) => Some(child.as_ref()),
                        _ => None,
                    })
                })
                .is_some_and(|child| {
                    self.native_terminal_rowbreak_child_source_cursor_eligible(table, cell, child)
                });
            // 재귀 유닛은 자식 내용만 투영한다. 실제 자식 RowCut 상자에는 안 여백도
            // 있으므로 같은 컷으로 측정한 물리 높이와 내용 합의 차이를 부모 예약에
            // 포함한다. 첫 가시 줄을 다시 더하는 scalar 보정과는 별개다.
            if authoritative_recursive_run {
                if let Some(child) = cell.paragraphs[para_idx]
                    .controls
                    .iter()
                    .find_map(|control| {
                        if let Control::Table(child) = control {
                            Some(child.as_ref())
                        } else {
                            None
                        }
                    })
                {
                    if let Some(cut) = self
                        .mixed_nested_split_from_cut(cell, table, styles, lo, hi, para_idx)
                        .and_then(|split| split.recursive_cut)
                    {
                        let child_height = self
                            .plain_nested_continuation_frame_height(child, &cut, styles)
                            .unwrap_or_else(|| {
                                self.nested_cut_height(child, &cut, styles, purpose)
                            });
                        // 자식 컷이 경계 밖으로 넘긴 줄 뒤 전진은 투영된 부모
                        // 유닛에도 남아 있다. 같은 컷의 확인된 전진만 감소 한도로
                        // 사용해, 내용 종료와 별개인 빈 물리 예약은 유지한다.
                        let trailing =
                            self.projected_cut_trailing_advance(child, &cut, styles, purpose);
                        extra += (child_height - reserved_flow).max(-trailing);
                        // 자식의 실제 상자가 셀 최소 높이를 늘린 경우 부모 행도
                        // 측정 단계와 같은 원래 안 여백을 예약한다. 선언 높이에
                        // 종속된 paint padding guard를 전역 변경하지 않는다.
                        let raw = cell.effective_padding(&table.padding);
                        let (_, _, top, bottom) =
                            self.resolve_stored_nested_cell_padding(cell, table, styles);
                        recursive_parent_padding = recursive_parent_padding.max(
                            hwpunit_to_px(i32::from(raw.top) + i32::from(raw.bottom), self.dpi)
                                - top
                                - bottom,
                        );
                    }
                }
            }
            // 재귀 투영 run은 `mixed_nested_split_from_cut`의 child RowCut이
            // source cursor와 viewport를 이미 함께 소유한다. 여기에 scalar
            // continuation 보정을 다시 더하면 부모 행만 첫 가시 유닛만큼 커져
            // 뒤 sibling을 다음 쪽으로 민다(59043 p36의 27.7px 중복). legacy
            // mixed fallback의 42065 p17 terminal 보정과 HWPX 저장 viewport
            // 보정은 유지한다.
            if offset_within_start > 0.5 && !authoritative_recursive_run {
                if terminal && native_short_parent_child {
                    // The native short-parent continuation replays its boundary
                    // source unit in the current fragment.  The generic parent
                    // extra would reserve that whole unit a second time and leave
                    // an empty row tail (76076 p82); retain only the mixed-flow
                    // clip guard.
                    extra += 4.0;
                } else if terminal && native_terminal_rowbreak_child {
                    // The long native-HWP5 terminal child already carries the
                    // exact source cursor selected by the parent RowCut.  Its
                    // saved empty host Enter is not a visible successor, so the
                    // generic first-unit reservation would enlarge the final
                    // frame and push following flow down (#3128 p34). The exact
                    // cursor does not, however, make the child-local final line
                    // outer-flow-terminal: restore its folded line spacing and
                    // retain only the mixed-flow clip guard, as the short-child
                    // arm does. This keeps paint wrapping under LayoutFrame while
                    // preserving the independent vertical advance ledger.
                    extra += Self::projected_terminal_line_spacing(&units, lo, hi, para_idx) + 4.0;
                } else if terminal && single_cell_nested_continuation {
                    // Keep the parent RowBreak cell in lockstep with the
                    // terminal nested-cell viewport.  Reserving only one
                    // unit leaves the parent clip above the nested tail, so
                    // the last ordinary paragraphs exist in the tree but
                    // disappear in SVG/Canvas (42065 p17 section 4).
                    extra += first_visible_content_height * 2.0 + 4.0;
                } else if !single_cell_nested_continuation {
                    extra += first_visible_content_height;
                }
            }
        }

        crate::diagnostics::perf_counters::MIXED_NESTED_UNITS_SCANNED
            .fetch_add(issue4129_visited, std::sync::atomic::Ordering::Relaxed);
        extra
            + recursive_parent_padding.max(0.0)
            + self.atomic_nested_header_reservation(cell, table, styles, lo, hi)
            + self.stored_nested_cut_outer_margin_extra(cell, table, styles, &units, lo, hi)
    }

    /// Physical rows for an ordinary row-cut fragment. Acceptance and paint
    /// share the same per-row cut, padding, carried band and closing override.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn ordinary_rowbreak_fragment_heights(
        &self,
        table: &crate::model::table::Table,
        resolved_row_heights: &[f64],
        start_row: usize,
        end_row: usize,
        start_cut: &[usize],
        end_cut: &[usize],
        is_continuation: bool,
        start_row_height_override: Option<f64>,
        end_row_height_override: Option<f64>,
        straddle_row_relief: &[(usize, f64)],
        straddle_page_bands: &[crate::renderer::pagination::StraddleCellCarry],
        has_measurement: bool,
        styles: &ResolvedStyleSet,
    ) -> Vec<f64> {
        let row_count = resolved_row_heights.len();
        let cell_spacing = hwpunit_to_px(table.cell_spacing as i32, self.dpi);
        let split_last_row = end_row.saturating_sub(1);
        let mut row_heights = resolved_row_heights.to_vec();
        let mut rows: std::collections::BTreeSet<_> = (start_row..end_row).collect();
        if is_continuation && table.repeat_header && start_row > 0 {
            rows.extend(
                table
                    .leading_header_rows()
                    .into_iter()
                    .filter(|r| *r < start_row),
            );
        }
        for r in rows {
            if r >= row_count {
                continue;
            }
            // [hwpx-cowork] 2026-11-27 조각의 행마다 불린다 — 걸침 칸·그 행 칸만(행 색인, any 라 같은 값).
            let rowspan_touched = self.spanning_cells(table).any(|cell| {
                cell.row_span > 1
                    && usize::from(cell.row) <= r
                    && r < usize::from(cell.row) + usize::from(cell.row_span)
            });
            let su: &[usize] = if r == start_row { start_cut } else { &[] };
            let eu: &[usize] = if r == split_last_row { end_cut } else { &[] };
            // 기존 per-row 경로에서 rowspan 행은 기본적으로 atomic
            // (resolve_row_heights) 유지. 단 RowBreak 의 큰 rowspan 블록 내부
            // 행을 typeset 이 per-row cut 으로 분할한 split boundary 에서는
            // 렌더러도 같은 cut 높이를 적용해야 한다.
            let has_single_row_cells = self
                .cells_starting_on_row(table, r)
                .any(|c| c.row_span == 1);
            if rowspan_touched && su.is_empty() && eu.is_empty() && !has_single_row_cells {
                continue;
            }
            // [#2287 후속/1.hwpx p14] 컷 없는(whole-row) **순수 텍스트**
            // 행은 재계산하지 않는다 — resolve_row_heights 가
            // mt.row_heights(= typeset 조각 소비와 동일 측정 공간)를 이미
            // 반영했는데, row_cut_content_height(whole-row)로 덮으면
            // content(ls 계상 규칙 상이)가 선언 셀높이보다 커지는 행에서
            // 렌더만 부풀어(85×3 표 41행 × +4.0px = +152px) typeset 소비
            // 밖으로 조각 꼬리가 밀린다 — p14 QUR-001~005 행이 page frame
            // 밖(y 1058~1164)으로 사라진 결함. 중첩 표 포함 행은 반대로
            // mt 가 중첩 높이를 과소 계상해 재계산이 행 겹침을 막고
            // 있으므로(rowbreak-problem-pages p7 pi=21 r2, 기존 회귀
            // 테스트) 종전 재계산을 유지한다.
            // A complete row intersecting a rowspan owns its resolved physical
            // band even in a recursively projected table without MeasuredTable.
            // The starting single-row cells alone cannot close a merged cell.
            if su.is_empty() && eu.is_empty() && (has_measurement || rowspan_touched) {
                if self.whole_fragment_row_uses_measured_height(table, r) {
                    continue;
                }
            }
            // 저장 첫 프레임은 표의 남은 문단보다 앞선 문단 경계에서 끝날 수 있다.
            // 그 선언된 물리 상자의 높이는
            // 스캐너가 예약한 높이와 같다.
            let h = if r == start_row && r == split_last_row && !is_continuation {
                self.saved_single_cell_opening_frame_height(table, r, su, eu, styles)
                    .unwrap_or_else(|| self.row_cut_content_height(table, r, su, eu, styles))
            } else {
                self.row_cut_content_height(table, r, su, eu, styles)
            };
            // 명시적 컷이 내용을 모두 소비했으면 현재 내용 높이는 0이다.
            // 원래 행 높이를 남기면 아래의 이어받기 최소 높이 비교가
            // 이미 소비한 행 전체를 빈 밴드에 다시 예약한다.
            if h > 0.0 || !su.is_empty() || !eu.is_empty() {
                row_heights[r] = h;
            }
        }
        // [#7531] 쪽을 넘어온 걸침 칸의 끝 행은 앞 쪽 빈 띠만큼 덜어 낸다. 값은
        // 조판 scan 이 같은 helper(`straddle_page_band_relief`)로 쟀던 그대로다.
        // 끝 컷으로 잘린 행은 컷 높이가 이미 이 조각의 물리 높이다. 덜기는 온전한 행에만 쓴다
        // (scan 도 잘린 행은 컷 내용 높이로 잰다).
        for &(row, amount) in straddle_row_relief {
            let cut_end_row = !end_cut.is_empty() && row + 1 == end_row;
            let cut_start_row = !start_cut.is_empty() && row == start_row;
            if (start_row..end_row).contains(&row) && !cut_end_row && !cut_start_row {
                if let Some(height) = row_heights.get_mut(row) {
                    *height = (*height - amount).max(0.0);
                }
            }
        }

        // 빈 꼬리 밴드도 이 조각의 실제 행 높이다. 걸침 셀 요구와 비교하기
        // 전에 적용해 typeset의 누적 예약과 같은 높이 공간을 사용한다.
        if let Some(limit) = start_row_height_override {
            if start_row < row_count {
                // 일반 셀의 내용 컷은 남은 내용 최소를 유지한다. 일반 컷을 적을
                // 슬롯이 없는 병합 행은 전달된 실제 잔여 행 상자를 소비한다.
                // 이 조각을 다시 자르면 아래 끝 override가 수용한 상자를 소유한다.
                row_heights[start_row] = Self::carried_span_row_physical_height(
                    table,
                    start_row,
                    start_cut,
                    false,
                    Some(limit),
                )
                .unwrap_or(row_heights[start_row].max(limit.max(0.0)));
            }
        }

        // [#6981] per-row 경로의 **이어받는 걸침 셀** 보정.
        //
        // 위 블록-합 보정은 `is_block_split` 조각만 돈다. 행별 경로에서 조각 경계가
        // rowspan 블록 안쪽에 떨어지면, 이어받는 조각의 걸친 셀은 `#1748` 의
        // 높이-컷으로 **남은 유닛 전부**를 받는데 그 셀이 덮는 행들의 높이는 같은
        // 행의 `row_span==1` 셀만 보고 정해진다. 어긋난 만큼 clip 이 글자를 지운다.
        //
        // 실측(`samples/task2287/1342000_edu_curriculum_map.hwp` 377쪽): 셀
        // `(62,8) row_span=2` 는 선언 51.76px 에 문단 3개(저장 사다리 vpos
        // 0·1300·2600 HU → 내용 바닥 48.00px, 여백 1.88×2 를 더하면 51.76 — 온전하면
        // 딱 맞는다). 그리드 행 62(30.65px)/63(21.11px) 사이에 쪽이 갈리면 앞 조각이
        // 문단 1개를, 이어받는 조각이 문단 2개(32.55px)를 21.11px 행에 받아
        // `선언문 작성` 이 11.4px 밖으로 나가 사라졌다.
        //
        // 요구 높이는 조판과 **같은 출처**(`straddle_continuation_demand`)에서 낸다.
        {
            for r in start_row..end_row.min(row_count) {
                let Some(need) = self.straddle_continuation_demand(
                    table,
                    r,
                    start_row,
                    start_cut,
                    false,
                    start_row_height_override,
                    resolved_row_heights,
                    straddle_page_bands,
                    styles,
                    (end_row, end_cut.is_empty()),
                ) else {
                    continue;
                };
                let need = need.required();
                let have: f64 = (start_row..=r)
                    .map(|rr| row_heights.get(rr).copied().unwrap_or(0.0))
                    .sum::<f64>()
                    + cell_spacing * (r - start_row) as f64;
                if std::env::var("RHWP_DIAG_6981").is_ok() {
                    eprintln!(
                            "D6981R r={r} start_row={start_row} end_row={end_row} need={need:.1} have={have:.1}"
                        );
                }
                if need > have + 0.5 {
                    row_heights[r] += need - have;
                }
            }
        }
        if let Some(limit) = end_row_height_override {
            if let Some(last) = end_row.checked_sub(1).filter(|r| *r < row_count) {
                row_heights[last] = limit.max(0.0);
            }
        }
        if !has_measurement
            && start_row == 0
            && end_row == row_count
            && start_cut.is_empty()
            && end_cut.is_empty()
            && !is_continuation
            && start_row_height_override.is_none()
            && end_row_height_override.is_none()
            && straddle_row_relief.is_empty()
            && straddle_page_bands.is_empty()
        {
            self.fit_complete_stored_row_frame(table, &mut row_heights);
        }
        row_heights
    }

    /// Select content from the exact accepted physical row boxes. The outgoing
    /// unit is carried explicitly rather than inferred again from original rows.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn accepted_straddle_fragment_units(
        &self,
        table: &crate::model::table::Table,
        resolved_row_heights: &[f64],
        start_row: usize,
        end_row: usize,
        start_cut: &[usize],
        end_cut: &[usize],
        is_continuation: bool,
        start_row_height_override: Option<f64>,
        end_row_height_override: Option<f64>,
        straddle_row_relief: &[(usize, f64)],
        carried: &[crate::renderer::pagination::StraddleCellCarry],
        styles: &ResolvedStyleSet,
    ) -> Vec<crate::renderer::pagination::StraddleCellCarry> {
        if !matches!(
            table.layout_page_break(),
            TablePageBreak::RowBreak | TablePageBreak::CellBreak
        ) {
            return carried.to_vec();
        }
        let heights = self.ordinary_rowbreak_fragment_heights(
            table,
            resolved_row_heights,
            start_row,
            end_row,
            start_cut,
            end_cut,
            is_continuation,
            start_row_height_override,
            end_row_height_override,
            straddle_row_relief,
            carried,
            true,
            styles,
        );
        let spacing = hwpunit_to_px(table.cell_spacing as i32, self.dpi);
        table
            .cells
            .iter()
            .enumerate()
            .filter_map(|(index, cell)| {
                let cell_row = usize::from(cell.row);
                let cell_end = cell_row + usize::from(cell.row_span);
                if cell.row_span <= 1 || cell_row >= end_row || cell_end <= start_row {
                    return None;
                }
                let lo = cell_row.max(start_row);
                let hi = cell_end.min(end_row).min(heights.len());
                let painted: Vec<_> = (lo..hi).filter(|r| heights[*r] > 0.0).collect();
                let height = painted.iter().map(|r| heights[*r]).sum::<f64>()
                    + spacing * painted.len().saturating_sub(1) as f64;
                let (su, eu) = self.rowbreak_straddle_cut_units(
                    table,
                    cell,
                    start_row,
                    end_row,
                    start_cut,
                    false,
                    start_row_height_override,
                    end_cut,
                    false,
                    end_row_height_override,
                    height,
                    resolved_row_heights,
                    carried,
                    styles,
                );
                let previous = carried.iter().find(|carry| carry.cell_index == index);
                Some(crate::renderer::pagination::StraddleCellCarry {
                    cell_index: index,
                    physical_height: previous.map_or(0.0, |carry| carry.physical_height),
                    owns_blank_band: previous.is_some_and(|carry| carry.owns_blank_band),
                    accepted_physical_height: match previous {
                        Some(carry) => carry.accepted_physical_height.map(|before| before + height),
                        None if cell_row >= start_row => Some(height),
                        None => None,
                    },
                    accepted_before_fragment: match previous {
                        Some(carry) => carry.accepted_physical_height,
                        None if cell_row >= start_row => Some(0.0),
                        None => None,
                    },
                    next_unit: previous.and_then(|carry| carry.next_unit),
                    fragment_cut: Some((su, eu.min(self.cell_units(cell, table, styles).len()))),
                })
            })
            .collect()
    }

    /// Reflow has no saved page frames to replace the declared row minimum.
    /// The row cut's ordinary cells own that minimum. Other columns' spanning
    /// cells retain their block ledger without erasing the ordinary-cell box.
    pub(crate) fn row_uses_reflow_physical_frame(
        &self,
        table: &crate::model::table::Table,
        row: usize,
    ) -> bool {
        let mut cells = self
            .cells_starting_on_row(table, row)
            .filter(|cell| cell.row_span == 1)
            .peekable();
        cells.peek().is_some()
            && cells.all(|cell| {
                self.render_normalization
                    .borrow()
                    .cell_frame_reflowed(table, cell)
                    || cell
                        .paragraphs
                        .iter()
                        .all(crate::renderer::para_has_no_stored_line_segs)
            })
    }

    /// 재조판 글줄 여부와 물리 본문 상자를 쓰는지 여부는 별도 계약이다.
    pub(crate) fn row_has_plain_reflow_line_units(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        styles: &ResolvedStyleSet,
    ) -> bool {
        self.row_has_plain_line_units(table, row, styles)
            && self
                .indexed_row_cut_cell_order(table, row)
                .iter()
                .any(|&index| {
                    table.cells[index]
                        .paragraphs
                        .iter()
                        .any(crate::renderer::para_has_no_stored_line_segs)
                })
    }

    /// 일반 글줄은 저장 여부와 무관하게 같은 물리 본문 하단을 쓴다.
    /// 중첩 투영·개체 viewport는 별도 원장을 가지므로 이 예산을 빌리지 않는다.
    pub(crate) fn row_has_plain_line_units(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        styles: &ResolvedStyleSet,
    ) -> bool {
        if self
            .nested_table_ptrs
            .borrow()
            .contains(&(table as *const crate::model::table::Table as usize))
        {
            return false;
        }
        let owners = self.indexed_row_cut_cell_order(table, row);
        !owners.is_empty()
            && owners
                .iter()
                .all(|&index| self.cell_has_plain_line_units(&table.cells[index], table, styles))
    }

    /// [hwpx-cowork] 2026-12-20 E-float: `row_has_plain_line_units` 에 칸 안 글자처럼 취급 표(통째 유닛)만 더 든 칸을 받아 주는 판정 —
    /// 행 컷의 물리 본문 하단(`plain_row_available_height` 의 plain_body_band: 비끝 조각 상자 = 본문 끝 − 바깥 아래 여백 − 101)만 쓴다.
    /// 한/글 2022 실측(E-float 시험지 efsplit nt-*: 1×1 칸 첫 문단 = 글자처럼 안쪽 표 8000, 뒤 칸 문단 40): 칸 글 한도 = 본문 끝 − 141 − 101 − 141
    /// = 65379 HU(상자 1500 → 28줄째 아래끝 65222 이 이 쪽, 1700 → 65422 는 다음 쪽 — 일반 글줄 칸 pe-* 의 한도 창과 같다). 엔진은 이 칸을
    /// 일반 글줄 칸으로 보지 않아 101 을 빼지 않은 한도(65476)로 받았다.
    pub(crate) fn row_has_inline_table_line_units(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        styles: &ResolvedStyleSet,
    ) -> bool {
        if self
            .nested_table_ptrs
            .borrow()
            .contains(&(table as *const crate::model::table::Table as usize))
        {
            return false;
        }
        let owners = self.indexed_row_cut_cell_order(table, row);
        !owners.is_empty()
            && owners.iter().all(|&index| {
                let cell = &table.cells[index];
                self.cell_has_plain_line_units(cell, table, styles)
                    || self.cell_text_lines_beside_inline_table_atoms(cell, table, styles)
            })
    }

    /// [hwpx-cowork] X2 flow0: 셀의 선언 높이와 일반 글줄 검사가 같은 본문 소유자를 본다.
    pub(super) fn fixed_cell_rowbreak_paragraph(
        &self,
        table: &crate::model::table::Table,
        cell: &crate::model::table::Cell,
    ) -> Option<usize> {
        if !table.cells.first().is_some_and(|first| std::ptr::eq(first, cell)) {
            return None;
        }
        let (x, y, width, height) = self.current_body_area.get();
        let body = LayoutRect { x, y, width, height };
        crate::renderer::float_placement::fixed_cell_rowbreak_child(table, &body, self.dpi)
            .map(|(para, _, _)| para)
    }

    /// [hwpx-cowork] 2026-11-09 `cell_has_plain_line_units` 에서 떠 있는 개체 띠 유닛(자리차지·어울림 몫)을 허용한
    /// 판정 — 글줄의 줄 뒤 간격 회계(`reflow_cut_trailing_spacing`)만 쓴다. 중첩 표·혼합 조각은 종전처럼 제외한다.
    pub(super) fn cell_has_plain_text_line_units(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> bool {
        let fixed = self.fixed_cell_rowbreak_paragraph(table, cell);
        // [hwpx-cowork] n29 병합: X2 flow0(본문 소유 개체 문단 제외) + R8C-17(칸 안쪽 폭으로 흐름 몫 없는 개체 허용).
        cell.paragraphs.iter().enumerate().all(|(pi, para)| {
            fixed == Some(pi) || plain_cell_flow::paragraph_has_plain_line_flow_in_cell(para, cell)
        }) && self.cell_units(cell, table, styles).iter().all(|unit| {
                unit.nested_row.is_none()
                    && unit.nested_table_fragment.is_none()
                    && !unit.mixed_nested_fragment
            })
    }

    /// [hwpx-cowork] 2026-12-20 E-float: 칸 안 표가 글자처럼 취급 표이고 그 표가 든 줄이 통째 유닛으로만 놓이는 칸은 —
    /// 표가 든 줄도 칸 글줄이므로 — 쪽 끝 글줄의 뒤 줄간격을 일반 글줄 칸처럼 회수한다(`reflow_cut_trailing_spacing`).
    /// 표를 행으로 나누는 유닛(`nested_row`·`nested_table_fragment`·혼합 조각)이 하나라도 있으면 종전처럼 제외한다.
    /// 한/글 2022 실측: 30-2(처음부터 조판) 구역 1 문단 148 표 6행 c2(문단 6·12 = 글자처럼 안쪽 표) 쪽 14 조각 —
    /// 끝 줄(문단 16 셋째 줄, 아래끝 70526 HU)이 쪽 끝 한도 70768 안이면 뒤 간격 720 이 넘쳐도 앞 쪽(한/글 칸 줄 vpos 69044,
    /// 다음 문단 17 은 다음 쪽 vpos 0). 엔진은 이 칸을 일반 글줄 칸으로 보지 않아 그 줄을 다음 쪽으로 보냈다(쪽 하나 밀림).
    pub(super) fn cell_text_lines_beside_inline_table_atoms(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> bool {
        let mut has_inline_table = false;
        cell.paragraphs.iter().all(|para| {
            plain_cell_flow::paragraph_has_plain_line_flow_in_cell(para, cell)
                || plain_cell_flow::paragraph_has_inline_table_line_flow_in_cell(
                    para,
                    cell,
                    &mut has_inline_table,
                )
        }) && has_inline_table
            && self.cell_units(cell, table, styles).iter().all(|unit| {
                unit.nested_row.is_none()
                    && unit.nested_table_fragment.is_none()
                    && !unit.mixed_nested_fragment
            })
    }

    /// [hwpx-cowork] 2026-11-10: 이 컷이 나누지 못하는 중첩 표 띠를 다음 조각으로 미뤘고(`split_cell_deferred_band`),
    /// 그 표 문단 밖의 칸 내용은 일반 글줄뿐이면 — 닫는 조각에는 중첩 표 몫이 없으니 쪽 끝 글줄의 뒤 줄간격도 일반
    /// 글줄 칸처럼 회수한다(`reflow_cut_trailing_spacing`; K1 의 자리차지 그림 띠 미룸과 같은 셈). 한/글 2022 splitCell
    /// 래퍼 생성본: 앵커 55440·뒤 57420·59400 이 앞 쪽(쪽 끝 줄은 뒤 줄간격 없이), 다음 문단 31426.
    pub(super) fn cell_plain_text_lines_beside_deferred_table(
        &self,
        cell: &crate::model::table::Cell,
        _table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        units: &[CellUnit],
        end_cut: usize,
    ) -> bool {
        let Some(band) = self.split_cell_deferred_band(cell, end_cut) else {
            return false;
        };
        let Some(band_unit) = units.get(band) else {
            return false;
        };
        if self.split_cell_atomic_table_band(cell, styles, units, band).is_none() {
            return false;
        }
        let deferred_para = band_unit.para_idx;
        cell.paragraphs.iter().enumerate().all(|(pi, para)| {
            pi == deferred_para || plain_cell_flow::paragraph_has_plain_line_flow_in_cell(para, cell)
        }) && units.iter().all(|unit| {
            unit.para_idx == deferred_para
                || (unit.nested_row.is_none()
                    && unit.nested_table_fragment.is_none()
                    && !unit.mixed_nested_fragment)
        })
    }

    /// 셀의 원본 유닛 분류는 그 셀이 소유한 내용만으로 판정한다.
    pub(super) fn cell_has_plain_line_units(
        &self,
        cell: &crate::model::table::Cell,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> bool {
        // [hwpx-cowork] 2026-11-09 K1: 떠 있는(글자처럼 아닌) 그림·도형·수식을 단 문단도 글줄 자체는 일반 글줄이다.
        // 그 개체가 칸 흐름을 차지하면 아래 유닛 분류(top_and_bottom_flow·non_inline_control_range)가 따로 막는다.
        // 한/글 2022(회귀 regression-20261103 splitCell, 글 앞·뒤·쪽 기준 개체): 개체가 있어도 쪽 끝 줄은 뒤 줄간격 없이
        // 담고 비끝 조각 상자는 본문 끝 − 100HU 다(다음 문단 28299 = fork). 문단 단위 판정이 개체 칸 전체를 비일반으로 몰았다.
        let fixed = self.fixed_cell_rowbreak_paragraph(table, cell);
        // [hwpx-cowork] n29 병합: X2 flow0(본문 소유 개체 문단 제외) + R8C-17(칸 안쪽 폭으로 흐름 몫 없는 개체 허용).
        cell.paragraphs.iter().enumerate().all(|(pi, para)| {
            fixed == Some(pi) || plain_cell_flow::paragraph_has_plain_line_flow_in_cell(para, cell)
        }) && self.cell_units(cell, table, styles).iter().all(|unit| {
                unit.nested_row.is_none()
                    && unit.nested_table_fragment.is_none()
                    && !unit.mixed_nested_fragment
                    && !unit.top_and_bottom_flow
                    && unit.non_inline_control_range.is_none()
            })
    }

    /// 단일 행 셀의 선언 최소 높이 중 전체 내용 점유 밖의 공간만 물리 잔여를 갖는다.
    /// 앞 행의 rowspan 존재만으로 독립 최소 높이를 없애지 않는다. 다만 병합 행의
    /// 공통 높이 배분에서 앞 행이 이미 차지한 공간을 원본 선언값으로 다시 예약하지 않는다.
    pub(crate) fn reflow_row_physical_minimum(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        row_frame_height: f64,
        accepted_cut: Option<&[usize]>,
        styles: &ResolvedStyleSet,
    ) -> Option<f64> {
        // 병합 밴드의 일반 셀 내용이 모두 끝났으면 기존 밴드가 행을 닫는다.
        // 미소비 유닛이 있는 실제 분할만 독립 셀의 최소 높이를 이어받는다.
        if self.row_has_prior_rowspan_cover(table, row)
            && accepted_cut.is_some_and(|cut| {
                cut.is_empty()
                    || self
                        .indexed_row_cut_cell_order(table, row)
                        .iter()
                        .enumerate()
                        .all(|(slot, &index)| {
                            cut.get(slot).is_none_or(|&end| {
                                end >= self.cell_units(&table.cells[index], table, styles).len()
                            })
                        })
            })
        {
            return None;
        }
        self.cells_starting_on_row(table, row).filter(|cell| cell.row_span == 1)
            .filter(|cell| {
                // [hwpx-cowork] 2026-11-09 K1: 칸 선언 최소 높이는 칸의 물리 속성이다 — 떠 있는 개체 앵커 문단이 있어도
                // 이어받는다(fork `reflow_row_physical_minimum` 는 개체 유무를 보지 않았다; 한/글 2022 splitCell
                // 글 앞·쪽 기준 개체: 끝 조각 = 칸 90000HU − 앞 조각 상자, 다음 문단 28299).
                cell.height < 0x8000_0000
                    && Self::cell_has_plain_reflow_line_paragraphs(
                        cell,
                        self.render_normalization
                            .borrow()
                            .cell_frame_reflowed(table, cell),
                        self.fixed_cell_rowbreak_paragraph(table, cell),
                    )
            })
            .filter_map(|cell| {
                let minimum = hwpunit_to_px(cell.height as i32, self.dpi).min(row_frame_height);
                let units = self.cell_units(cell, table, styles);
                let end = units.len();
                // [hwpx-cowork] 2026-11-10: 조각 높이와 같은 원장 — 다음 조각으로 미룬 띠는 닫는 조각에서 뺀 몫 대신
                // 여는 조각 높이만 칸 내용이다(`split_cell_deferred_band_extent`; 옆 자리 있는 어울림 띠는 0).
                // 한/글 2022 splitCell 어울림 BOTH·LARGEST·RIGHT 생성본: 내용이 칸 90000HU 보다 작아 끝 조각 = 칸 − 앞 조각(28299).
                let deferred_delta: f64 = super::super::split_cell_deferred_bands_of_cell(
                    cell as *const crate::model::table::Cell as usize,
                )
                .into_iter()
                .filter_map(|band| {
                    self.split_cell_deferred_band_extent(cell, table, styles, &units, band)
                })
                .map(|(_, closing, opening)| opening - closing)
                .sum();
                let content =
                    self.cell_cut_visible_height(cell, table, styles, 0, end) + deferred_delta;
                // 다른 칸의 긴 내용이 이 칸의 독립 최소를 지우지 않는다.
                (minimum > content + 0.5).then_some(minimum)
            })
            .reduce(f64::max)
    }

    /// 분할 행의 컷 범위에 속하는 내용과 셀 패딩의 높이. 온전한 행은 선언 높이도 보존한다.
    pub(crate) fn row_cut_content_height(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        start_cut: &[usize],
        end_cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> f64 {
        self.row_cut_height(
            table,
            row,
            start_cut,
            end_cut,
            styles,
            row_physical_band::CutHeight::Occupied,
        )
    }

    pub(super) fn row_cut_height(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        start_cut: &[usize],
        end_cut: &[usize],
        styles: &ResolvedStyleSet,
        purpose: row_physical_band::CutHeight,
    ) -> f64 {
        if row == 0 {
            if let Some(frame) =
                self.reflow_external_cut_frame(table, start_cut, end_cut, styles, purpose)
            {
                return frame.occupied_height;
            }
        }
        if start_cut.is_empty()
            && end_cut.is_empty()
            && !self.profile.get().session_edited()
            && (self.profile.get().hwp5_stored_pagination_layout()
                || self.profile.get().hwpx_stored_layout())
            && !self
                .render_normalization
                .borrow()
                .table_text_reflowed(table)
        {
            if let Some(height) = self
                .indexed_stored_plain_object_row_frame_heights(table)
                .and_then(|rows| rows.get(row).copied())
                .or_else(|| {
                    // [hwpx-cowork] 2026-11-27 행마다 표 전체 판정을 다시 하지 않는다(같은 값).
                    self.indexed_stored_opening_row_frame(table)
                        .and_then(|frame| frame.row_heights.get(row).copied())
                })
            {
                return hwpunit_to_px(height, self.dpi);
            }
        }
        if row == 0 {
            if let Some(height) =
                self.declared_nested_opening_cut_height(table, start_cut, end_cut, styles)
            {
                return height;
            }
            if let Some(frame) =
                self.stored_wrapper_opening_frame(table, start_cut, end_cut, styles)
            {
                return frame.height;
            }
        }
        if !start_cut.is_empty() && end_cut.is_empty() {
            if let Some((source_cut, height)) =
                self.stored_empty_prefix_row_closing_frame(table, row, styles)
            {
                if source_cut == start_cut {
                    return height;
                }
            }
        }
        let row_cells: Vec<&crate::model::table::Cell> = self
            .indexed_row_cut_cell_order(table, row)
            .into_iter()
            .filter_map(|idx| table.cells.get(idx))
            .collect();
        let is_whole_row = start_cut.is_empty() && end_cut.is_empty();
        // [#5910] 병합 선언이 걸친 행합보다 작으면 마지막 걸침 행의 **선언** 높이를
        // 그만큼 낮춘 값이 한글 실측 행 높이다. 컷 회계가 원 선언을 그대로 쓰면
        // HeightMeasurer 가 이미 줄여 둔 행을 다시 부풀려(row_cut_h > mt.row_heights)
        // 걸침 묶음이 쪽에 못 들어간다.
        let declared_shrink = hwpunit_to_px(
            self.indexed_rowspan_declared_overflow_shrink(table)
                .get(row)
                .copied()
                .unwrap_or(0) as i32,
            self.dpi,
        );
        let mut max_h = 0.0f64;
        for (i, cell) in row_cells.iter().enumerate() {
            let units = self.cell_units(cell, table, styles);
            let su = start_cut.get(i).copied().unwrap_or(0).min(units.len());
            let eu = end_cut
                .get(i)
                .copied()
                .unwrap_or(units.len())
                .clamp(su, units.len());
            let mixed_nested_extra =
                self.mixed_nested_flow_extra_for_height(cell, table, styles, su, eu, purpose);
            let mut flow_range = self.cell_cut_flow_range(cell, table, &units, su, eu, styles);
            // [#8105] 행을 닫는 조각(끝 컷 없음)의 칸 끝 빈 문단은 그리기처럼 줄 상자를 차지한다.
            // 끝까지 소비한 무소유 빈 꼬리를 물리 범위에서 빼는 것은 행이 다음 쪽으로 이어질 때
            // (다른 칸이 아직 끝나지 않은 컷)뿐이다. 86712 21쪽 1×1 표 끝 조각: 칸 끝 빈 문단
            // 16px 를 빼면 조각 높이 330.2 < 그린 상자 344.3 이라 뒤 문단 «3» 이 표 안에 겹쳤다
            // (정본 한/글 2024 는 빈 줄까지 상자에 담고 «3» 을 그 아래에 둔다).
            if end_cut.is_empty() && !start_cut.is_empty() {
                flow_range.end = eu;
            }
            let trailing_trim = if is_whole_row {
                0.0
            } else {
                match purpose {
                    row_physical_band::CutHeight::Capacity => {
                        self.row_cut_capacity_trailing_trim(table, cell, &units, su, eu, styles)
                    }
                    row_physical_band::CutHeight::Occupied => {
                        self.physical_cut_trailing_trim(table, cell, &units, su, eu, styles)
                    }
                }
            };
            // [#7870] 여백을 다시 세면 물리 밴드 재맞춤이 그 몫만큼 예산을 줄여 용량 컷이
            // 방금 앉힌 atom 을 다음 쪽으로 밀어낸다.
            let nested_atom_tail =
                self.continued_cut_nested_atom_tail(cell, &units, su, eu, styles);
            let carried_lead = Self::carried_float_lead_at(&units, flow_range.start);
            let content: f64 = (units[flow_range].iter().map(|u| u.height).sum::<f64>()
                - trailing_trim
                - nested_atom_tail
                - carried_lead)
                .max(0.0)
                + mixed_nested_extra
                + if eu > su {
                    self.nested_continuation_header_height(cell, &units, su, styles)
                } else {
                    0.0
                };
            // 온전한 닫힌 저장 프레임의 빈 꼬리는 내용 유닛과 별개의 물리 공간이다.
            // 측정·중첩 배치가 이미 소비한 같은 결과를 전체 행 높이에도 쓴다.
            // 부분 컷은 선택된 CellUnit의 소유 높이를 그대로 유지한다.
            let content = if let Some(height) =
                self.reflow_cut_content_height(cell, table, &units, su, eu, styles, purpose)
            {
                height
            } else if is_whole_row
                && cell.paragraphs.iter().any(|para| {
                    para.controls
                        .iter()
                        .any(|control| matches!(control, Control::Table(_)))
                })
            {
                crate::renderer::float_placement::stored_block_cell_flow(
                    &cell.paragraphs,
                    styles,
                    self.dpi,
                    |child| self.calc_nested_table_height(child, styles),
                )
                .filter(|flow| flow.closed_before_host)
                .map_or(content, |flow| flow.bottom)
            } else {
                content
            };
            // [hwpx-cowork] A deferred object band belongs to the next fragment only.
            let content = content + if is_whole_row { 0.0 } else {
                self.deferred_cell_band_adjustment(cell, table, styles, &units, su, eu)
            };
            let (_, _, pad_top, pad_bottom) =
                self.resolve_stored_nested_cell_padding(cell, table, styles);
            let has_visible_cut = units[su..eu]
                .iter()
                .any(|unit| Self::cell_unit_has_visible_content(cell, unit));
            let owns_line_box = units[su..eu]
                .iter()
                .any(|unit| self.empty_unit_owns_flow_line_box(cell, table, unit, styles));
            let pad_cell = if is_whole_row || has_visible_cut || owns_line_box {
                // 각 물리 조각이 실제 paint에서 쓰는 안 여백이다.
                // 같은 행의 다른 조각이 그림을 소유한다는 이유로 지우지 않는다.
                pad_top + pad_bottom
            } else {
                0.0
            };
            let cell_h_px = if cell.height < 0x8000_0000 {
                (hwpunit_to_px(cell.height as i32, self.dpi) - declared_shrink).max(0.0)
            } else {
                0.0
            };
            // [#2146] 저장 LINE_SEG 이 전혀 없고 모든 문단이 1줄(폭 여유 포함)인
            // 라벨 셀(사선 헤더 등)은 재합성 초과가 순수 줄높이 인플레이션 —
            // 선언 셀높이 신뢰. (21761835 r0: 선언 3928HU=52.4px = 한글 실측,
            // 재합성 79.3px) 판정 기준은 composer::no_ls_short_label_cell 주석 참조.
            let no_ls_label_cell = cell_h_px > 0.0 && {
                let (pad_left, pad_right, _, _) =
                    self.resolve_stored_nested_cell_padding(cell, table, styles);
                let cell_w_px = if cell.width < 0x8000_0000 {
                    hwpunit_to_px(cell.width as i32, self.dpi)
                        * self.render_table_width_scale(table)
                } else {
                    0.0
                };
                crate::renderer::composer::no_ls_short_label_cell(
                    cell,
                    table,
                    crate::renderer::composer::cell_inner_text_width(
                        cell_w_px, pad_left, pad_right, self.dpi,
                    ),
                    cell_h_px - pad_top - pad_bottom,
                    styles,
                    self.dpi,
                )
            };
            let h = if is_whole_row {
                if no_ls_label_cell {
                    cell_h_px
                } else {
                    // HeightMeasurer required_height + row 단계 1 cell.height max 정합.
                    (content + pad_cell).max(cell_h_px)
                }
            } else {
                // 분할 행 — cell.height 강제 없음.
                content + pad_cell
            };
            let h = if matches!(purpose, row_physical_band::CutHeight::Capacity) {
                h.max(
                    self.stored_complete_cell_slot_capacity(cell, table, &units, su, eu)
                        .unwrap_or(0.0),
                )
            } else {
                h
            };
            let h = self
                .stored_mixed_opening_frame(table, cell, styles, su, eu)
                .map_or(h, |frame| frame.physical_height);
            if h > max_h {
                max_h = h;
            }
        }
        self.row_cut_first_source_frame_height(table, row, start_cut, end_cut, styles)
            .map_or(max_h, |height| max_h.max(height))
    }

    /// 새 physical page에 온전히 들어갈 1×1 중첩 표 래퍼의 선행 문단 묶음을
    /// 현재 쪽 끝에 고립시키지 않아야 하는지 판정한다.
    ///
    /// Native HWP5 `RowBreak` 표에는 비어 있는 outer host → 1×1 child table →
    /// child 본문/내부 표라는 저장 형상이 있다. outer 행의 잔여 공간에 child 본문의
    /// 앞 몇 줄만 소비하면, scalar child renderer는 그 줄을 현재 쪽에 칠하지만 한컴은
    /// 그 다음 내부 표 앞의 묶음을 새 쪽에서 함께 시작한다. 86712의 r27이 그 사례다.
    ///
    /// 이 규칙은 일반 문단/중첩 표에 적용하지 않는다. 다음 내부 표 source paragraph
    /// 직전의 mixed-unit 경계를 provenance로 식별하고, 그 전 묶음이 새 본문의 대부분을
    /// 채울 때만 true다. 단순히 새 쪽에 들어간다는 이유로 중간 길이의 도입부까지
    /// 이월하면 59043 p35처럼 PDF가 허용한 분할을 망가뜨린다. 따라서 실제로 한
    /// 페이지보다 긴 child나 이미 continuation인 행, 새 본문의 일부만 쓰는 prefix는
    /// 종전 CellUnit 분할을 유지한다.
    pub(crate) fn should_defer_fresh_rowbreak_wrapper_prefix(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        start_cut: &[usize],
        end_cut: &[usize],
        fresh_body_height: f64,
        styles: &ResolvedStyleSet,
    ) -> bool {
        if !start_cut.is_empty()
            || !self.profile.get().hwp5_stored_pagination_layout()
            || table.common.treat_as_char
            || !matches!(table.layout_page_break(), TablePageBreak::RowBreak)
        {
            return false;
        }

        let mut row_cells: Vec<&crate::model::table::Cell> = self.cells_starting_on_row(table, row).filter(|cell| cell.row_span == 1)
            .collect();
        row_cells.sort_by_key(|cell| cell.col);

        for (wrapper_index, wrapper_cell) in row_cells.iter().enumerate() {
            let Some(host) = wrapper_cell
                .paragraphs
                .iter()
                .find(|paragraph| Self::paragraph_hosts_single_cell_nested_table(paragraph))
            else {
                continue;
            };
            let Some(child) = host.controls.iter().find_map(|control| match control {
                Control::Table(table) if table.row_count == 1 && table.col_count == 1 => {
                    Some(table.as_ref())
                }
                _ => None,
            }) else {
                continue;
            };
            let Some(child_cell) = child.cells.first() else {
                continue;
            };
            let Some(first_inner_table_para) = child_cell.paragraphs.iter().position(|paragraph| {
                paragraph
                    .controls
                    .iter()
                    .any(|control| matches!(control, Control::Table(_)))
            }) else {
                if std::env::var("RHWP_DIAG_SCAN").is_ok() {
                    eprintln!(
                        "DIAG_SCAN DEFER_WRAPPER_PREFIX? r={} c={} child_paras={} inner_table_para=none",
                        row,
                        wrapper_cell.col,
                        child_cell.paragraphs.len(),
                    );
                }
                continue;
            };

            let wrapper_units = self.cell_units(wrapper_cell, table, styles);
            let Some(inner_table_start) = wrapper_units.iter().position(|unit| {
                unit.mixed_nested_fragment
                    && !unit.mixed_nested_trailing
                    && unit.mixed_nested_source_para_idx == Some(first_inner_table_para)
            }) else {
                if std::env::var("RHWP_DIAG_SCAN").is_ok() {
                    eprintln!(
                        "DIAG_SCAN DEFER_WRAPPER_PREFIX? r={} c={} child_inner_para={} units={} mixed_sources={:?}",
                        row,
                        wrapper_cell.col,
                        first_inner_table_para,
                        wrapper_units.len(),
                        wrapper_units
                            .iter()
                            .filter(|unit| unit.mixed_nested_fragment && !unit.mixed_nested_trailing)
                            .filter_map(|unit| unit.mixed_nested_source_para_idx)
                            .collect::<Vec<_>>(),
                    );
                }
                continue;
            };
            if inner_table_start == 0 {
                continue;
            }

            let partial_end = end_cut
                .get(wrapper_index)
                .copied()
                .unwrap_or(wrapper_units.len())
                .min(wrapper_units.len());
            if std::env::var("RHWP_DIAG_SCAN").is_ok() {
                eprintln!(
                    "DIAG_SCAN DEFER_WRAPPER_PREFIX? r={} c={} inner_start={} partial_end={} start_cut={:?} end_cut={:?}",
                    row, wrapper_cell.col, inner_table_start, partial_end, start_cut, end_cut,
                );
            }
            if partial_end == 0 || partial_end >= inner_table_start {
                continue;
            }

            // 형제 라벨 셀도 선행 묶음에 포함돼야 한다. 현재 조각에서 아직 남은
            // 형제 content가 있으면 이월이 행 구조를 바꾸므로 적용하지 않는다.
            if row_cells.iter().enumerate().any(|(index, cell)| {
                if index == wrapper_index {
                    return false;
                }
                let units = self.cell_units(cell, table, styles);
                end_cut.get(index).copied().unwrap_or(units.len()) < units.len()
            }) {
                continue;
            }

            let mut prefix_end = Vec::with_capacity(row_cells.len());
            for (index, cell) in row_cells.iter().enumerate() {
                if index == wrapper_index {
                    prefix_end.push(inner_table_start);
                } else {
                    prefix_end.push(self.cell_units(cell, table, styles).len());
                }
            }
            let prefix_height = self.row_cut_content_height(table, row, &[], &prefix_end, styles);
            // 이 helper는 scan 중 호출돼 `LayoutEngine::current_body_area`가 아직
            // 갱신되지 않은 경로가 있다. 현재 `TypesetState`가 보유한 fresh 본문
            // 높이를 호출자가 넘겨야 실제 다음 페이지 수용성을 판정할 수 있다.
            let body_height = fresh_body_height;
            if std::env::var("RHWP_DIAG_SCAN").is_ok() {
                eprintln!(
                    "DIAG_SCAN DEFER_WRAPPER_PREFIX_FIT r={} prefix={:.1} body={:.1} prefix_end={:?}",
                    row, prefix_height, body_height, prefix_end,
                );
            }
            // 86712 r27의 926.2 / 971.3px처럼 사실상 한 page를 이루는 prefix만
            // atomic start로 다룬다. 59043 r5의 569.1 / 971.3px 도입부는 PDF에서
            // 앞 page에 남아야 하므로 이 임계값 아래에서는 기존 분할을 보존한다.
            const NEAR_FULL_FRESH_BODY_RATIO: f64 = 0.80;
            if body_height > 0.0
                && prefix_height <= body_height + 0.5
                && prefix_height >= body_height * NEAR_FULL_FRESH_BODY_RATIO
            {
                return true;
            }
        }

        false
    }

    /// Fresh 1×1 wrapper fragment가 첫 내부 표를 paint하지 않는 마지막 RowCut을
    /// 반환한다.
    ///
    /// mixed projection에서 `end_cut`은 scalar child renderer에 inclusive owner로
    /// 전달된다. 따라서 첫 inner-table atom(예: unit 59) 바로 전 spacer(unit 58)를
    /// end로 넘겨도 표가 현재 fragment에 그려질 수 있다. 표 source와 그 선행 spacer
    /// 둘 다 다음 page로 넘기는 `table_atom - 2`가 안전한 경계다. 이 값은 source
    /// paragraph provenance로만 구하며 native HWP5 non-TAC RowBreak wrapper에만 적용한다.
    pub(crate) fn fresh_rowbreak_wrapper_safe_prefix_end_cut(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        start_cut: &[usize],
        end_cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> Option<RowCut> {
        if !start_cut.is_empty()
            || !self.profile.get().hwp5_stored_pagination_layout()
            || table.common.treat_as_char
            || !matches!(table.layout_page_break(), TablePageBreak::RowBreak)
        {
            return None;
        }
        let mut row_cells: Vec<&crate::model::table::Cell> = self.cells_starting_on_row(table, row).filter(|cell| cell.row_span == 1)
            .collect();
        row_cells.sort_by_key(|cell| cell.col);

        for (wrapper_index, wrapper_cell) in row_cells.iter().enumerate() {
            let Some(child) = wrapper_cell.paragraphs.iter().find_map(|paragraph| {
                if !Self::paragraph_hosts_single_cell_nested_table(paragraph) {
                    return None;
                }
                paragraph.controls.iter().find_map(|control| match control {
                    Control::Table(table) if table.row_count == 1 && table.col_count == 1 => {
                        Some(table.as_ref())
                    }
                    _ => None,
                })
            }) else {
                continue;
            };
            let Some(first_inner_table_para) = child.cells.first().and_then(|cell| {
                cell.paragraphs.iter().position(|paragraph| {
                    paragraph
                        .controls
                        .iter()
                        .any(|control| matches!(control, Control::Table(_)))
                })
            }) else {
                continue;
            };
            let units = self.cell_units(wrapper_cell, table, styles);
            let Some(first_table_atom) = units.iter().position(|unit| {
                unit.mixed_nested_fragment
                    && !unit.mixed_nested_trailing
                    && unit.mixed_nested_source_para_idx == Some(first_inner_table_para)
            }) else {
                continue;
            };
            let current_end = end_cut
                .get(wrapper_index)
                .copied()
                .unwrap_or(units.len())
                .min(units.len());
            if current_end != first_table_atom || first_table_atom < 2 {
                continue;
            }
            if row_cells.iter().enumerate().any(|(index, cell)| {
                index != wrapper_index
                    && end_cut
                        .get(index)
                        .copied()
                        .unwrap_or_else(|| self.cell_units(cell, table, styles).len())
                        < self.cell_units(cell, table, styles).len()
            }) {
                continue;
            }

            let mut safe_end_cut = end_cut.to_vec();
            safe_end_cut[wrapper_index] = first_table_atom - 2;
            return Some(safe_end_cut);
        }
        None
    }

    /// RowBreak 분할 예산에서 실제 남은 가시 내용이 있는 셀의 패딩만 예약한다.
    ///
    /// Q&A 표처럼 왼쪽 gutter 빈 셀에 큰 padding 이 들어간 행은 그 padding 때문에
    /// 오른쪽 답변 셀의 첫 줄까지 다음 쪽으로 밀릴 수 있다. 분할 행에서는 보이는
    /// cut 이 남은 셀의 padding 만 행 예산에 반영해 렌더러의 split 높이와 맞춘다.
    pub(crate) fn row_remaining_visible_padding_height(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        start_cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> f64 {
        self.row_remaining_visible_cell_padding(table, row, start_cut, styles)
            .into_iter()
            .fold(0.0, f64::max)
    }

    pub(super) fn row_remaining_visible_cell_padding(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        start_cut: &[usize],
        styles: &ResolvedStyleSet,
    ) -> Vec<f64> {
        let row_cells: Vec<&crate::model::table::Cell> = self
            .indexed_row_cut_cell_order(table, row)
            .into_iter()
            .filter_map(|idx| table.cells.get(idx))
            .collect();

        let mut padding = Vec::with_capacity(row_cells.len());
        for (i, cell) in row_cells.iter().enumerate() {
            let units = self.cell_units(cell, table, styles);
            let su = start_cut.get(i).copied().unwrap_or(0).min(units.len());
            if !units[su..].iter().any(|unit| {
                Self::cell_unit_has_visible_content(cell, unit)
                    || self.empty_unit_owns_flow_line_box(cell, table, unit, styles)
            }) {
                padding.push(0.0);
                continue;
            }
            let (_, _, pad_top, pad_bottom) =
                self.resolve_stored_nested_cell_padding(cell, table, styles);
            padding.push(pad_top + pad_bottom);
        }
        padding
    }

    /// [#5585] 행을 처음부터 그리는 조각의 위 안 여백 — 보이는 내용이 있는 `row_span == 1`
    /// 칸 중 최댓값. 행을 쪽 경계에서 자르면 위 안 여백과 자른 지점까지의 내용 영역만
    /// 이 쪽에 남고, 아래 안 여백은 행의 나머지와 함께 다음 쪽으로 간다.
    pub(crate) fn row_visible_top_padding_height(
        &self,
        table: &crate::model::table::Table,
        row: usize,
        styles: &ResolvedStyleSet,
    ) -> f64 {
        table
            .cells
            .iter()
            .filter(|c| c.row as usize == row && c.row_span == 1)
            .filter(|cell| {
                self.cell_units(cell, table, styles)
                    .iter()
                    .any(|unit| Self::cell_unit_has_visible_content(cell, unit))
            })
            .map(|cell| {
                self.resolve_stored_nested_cell_padding(cell, table, styles)
                    .2
            })
            .fold(0.0f64, f64::max)
    }
}

/// [hwpx-cowork] 2026-11-28 칸 K10b2: 칸 유닛의 '뒤 줄 간격'(`following_line_advance` — 조각 끝 줄 아래 간격은 내용이 아니다,
/// 조각에서 쓴 높이)을 그 줄 간격으로 적어도 되는 문단인가. 줄 밖 자리를 차지하는 개체가 없으면 그렇다 — 개체가 아닌 조판 부호
/// (누름틀·하이퍼링크 같은 글 속 부호)와 글자처럼 취급하는 수식은 그 줄 안에 있으므로 뒤 간격은 줄 간격 그대로다.
/// 그림·도형·표·양식과 글자처럼 아닌 수식은 종전대로 0(그 점유는 줄 간격으로 추측하지 않는다).
/// 한/글 2022 실측: ① n13 — 하이퍼링크 문단이 끝인 쪽 끝 칸 조각의 쓴 높이 1100 = 줄 하나(간격 220 뺌),
/// ② issue1949 26쪽 — 끝 문단에 글자처럼 수식이 든 조각의 내용 높이 72980 = 저장 줄 첫 위끝~끝 줄 아래끝(간격 720 뺌),
/// 그 조각 상자 ≈ 내용 + 위아래 여백(세로 정렬 옮김 0). 종전에는 이 두 문단이 0 이라 조각 높이(행 조각)가 끝 간격 720 을 품어
/// 가운데 정렬 칸이 360 내려갔다(sk14c 판정 `check-sk14c-fast/VERDICT.md` §1).
/// 글자처럼 그림·도형은 실측이 없어 넓히지 않는다(AGENTS — 실측이 덮는 조건까지만).
fn trailing_spacing_follows_line(controls: &[Control]) -> bool {
    controls.iter().all(|control| match control {
        Control::Equation(equation) => equation.common.treat_as_char,
        other => crate::renderer::page_placement_list::control_common(other).is_none(),
    })
}
