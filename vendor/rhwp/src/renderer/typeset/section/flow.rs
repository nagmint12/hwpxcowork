//! 구역 문단 처리의 place_paragraph_flow 단계. 조건·예약·발행 순서를 유지한다.
use crate::renderer::typeset::{
    hwpunit_to_px, ComposedParagraph,
    Control, Issue2424TypesetProfile, MeasuredTable, PageBandRecord, PageBandVerdict, PageDef,
    Paragraph, ResolvedStyleSet, TypesetEngine, TypesetState,
};
impl TypesetEngine {
    #[allow(clippy::too_many_arguments)]
    pub(super) fn place_paragraph_flow_with_storage<S: crate::storage::Storage>(
        &self,
        st: &mut TypesetState,
        para_idx: usize,
        para: &Paragraph,
        paragraphs: &[Paragraph],
        composed: &[ComposedParagraph],
        styles: &ResolvedStyleSet,
        measured_tables: &[MeasuredTable],
        page_def: &PageDef,
        has_table: bool,
        note_marker: bool,
        issue2424_ts_enabled: bool,
        issue2424_prof: &mut Issue2424TypesetProfile,
        storage: &S,
    ) -> Result<(), S::Error> {
        let issue2424_branch_started = issue2424_ts_enabled.then(std::time::Instant::now);
        // [hwpx-cowork] 2026-12-26 새 길 글자처럼 표가 글·다른 개체와 섞인 문단은 줄 고리가 문단째 놓는다. 저장 줄이나 구성된 줄로 높이를 어림하는 아래 두 갈래를 타지 않는다.
        if crate::renderer::list_layout::rows_hold_tables(para) {
            let input = crate::renderer::typeset::controls::paragraph_flow::TableParagraphInput {
                para_idx, para, composed: composed.get(para_idx), styles, measured_tables,
                paragraphs_all: paragraphs, composed_all: composed,
            };
            // [hwpx-cowork] 2026-12-27 칸 안에 든 본문이 놓는 개체는 표의 줄보다 먼저 이 단에 선다(목록 재진입) — 표만 든 문단을 줄 고리로 옮기며 빠졌던 걸음(조판 회귀 `A-0e2d160a9aaa`: 뒤 문단
            // 30,840 ↔ 24,843).
            self.judge_page_bands_with_storage(st, para_idx, para, None, true, paragraphs, storage)?;
            self.place_fixed_cell_child(st, para_idx, para, measured_tables);
            // [hwpx-cowork] 2026-12-27 글 앞·글 뒤 표가 함께 들면 떠 있는 표가 든 문단이다.
            if crate::renderer::typeset::table::record_place::has_record_floats(para_idx, para, measured_tables) {
                self.place_record_paragraph(st, input, storage)?;
                return Ok(());
            }
            // 6종 표 옆이나 위에 서면 줄마다 그 표를 묻는 고리가 놓는다(글만 든 문단·옛 길 표가 섞인 문단과 같다).
            // [hwpx-cowork] 2026-12-27 줄을 미는 자리차지 그림·도형이 함께 들면 개체와 줄을 번갈아 놓는 고리가 놓는다(`record_place/stacked.rs`).
            if !self.place_text_beside_records(st, (para_idx, para), styles, measured_tables, paragraphs, storage)?
                && !self.place_rows_with_stacked(st, input, storage)?
            {
                self.place_shared_paragraph(st, input, has_table, storage)?;
            }
            return Ok(());
        }
        if !has_table {
            // --- 핵심: format → fits → place/split ---
            let col_w = st
                .layout
                .column_areas
                .get(st.current_column as usize)
                .map(|a| a.width)
                .unwrap_or(st.layout.body_area.width);
            // [hwpx-cowork] 2026-11-27 줄 조각/: HWP5 저장 쪽 나눔 NO_LS 문단의 합성 어울림 앵커(그림 오프셋·폭으로 왼쪽
            // 조각을 따로 추정하고 남는 폭이 단 폭 25% 이상일 때만 등록)는 지웠다 — 줄 조각은 놓인 개체의 차지 상자를 쪽 배치 목록
            //
            // `line.wrap.synthetic_column` 넘김 0건(31,002문서).
            // [#6175] devel 의 known-square-band 인자를 그대로 전달한다.
            let formatted = self.format_paragraph_with_known_square_band_with_storage(
                para,
                composed.get(para_idx),
                styles,
                Some(col_w),
                st.wrap_around_derived_band
                    || st.current_column_wrap_anchors.contains_key(&para_idx),
                storage,
            );
            let formatted = formatted?;
            // [hwpx-cowork] 2026-11-26: 차수 0 개체를 앵커 첫 줄보다 먼저 — 한/글 줄 고리의 흐름 관계 판정
            // (실측). 문단 차례대로 판정해
            //   0     → 띠를 이 단에 먼저 넣는다(앵커 줄부터 띠를 피함). 종전에는 문단을 다 놓은 뒤 앞 문단 시작을 밀었다.
            //   0x81  → 구역 고리가 이 문단을 마친 뒤 그 쪽 처음 사본으로 되돌려 다시 조판한다. 되돌아갈 사본이 없는
            //           쪽이면 종전 길(개체를 놓을 때 앞 문단 시작을 미는 근사)로 남는다.
            //
            //   넘김 → 개체만 다음 쪽 — 개체를 놓는 자리(`late_page_band_next_page_placement`)가 넘긴다.
            // 앵커 줄 아래끝 B 는 이 문단의 첫 줄(앞 간격 + 줄 높이 + 줄 뒤 간격). 판정 갈래·실측은 `page_band_verdict` 주석.
            if formatted.line_count() > 0 {
                let first_line_lead = formatted.spacing_before + formatted.line_advances_sum(0..1);
                // [hwpx-cowork] 2026-12-22 ups093: 앵커 줄이 이 쪽에 들지 않으면 문단째 다음 쪽으로 가고, 쪽·종이 기준 자리차지 그림의 띠도 그 쪽에서
                // 정해진다. 넘기기 전 쪽에서 판정하면 새 쪽에 띠가 없어 앵커 줄과 뒤 글이 그림 위에 겹쳤다. 한/글 2022 실측 제주
                // 관광교육 계획 문단 3244: 앞 쪽 끝 64172 에서 넘어가 그림 764..57964, 앵커 줄 57964, 다음 줄 59884.
                let anchors_page_band = para.controls.iter().any(|control| {
                    let common = match control {
                        Control::Picture(picture) => &picture.common,
                        Control::Shape(shape) => shape.common(),
                        Control::Equation(equation) => &equation.common,
                        _ => return false,
                    };
                    !common.treat_as_char
                        && common.text_wrap == crate::model::shape::TextWrap::TopAndBottom
                        && matches!(
                            common.vert_rel_to,
                            crate::model::shape::VertRelTo::Page | crate::model::shape::VertRelTo::Paper
                        )
                });
                let first_line_bottom = st.current_height
                    + formatted.spacing_before
                    + formatted.line_heights.first().copied().unwrap_or(0.0);
                if anchors_page_band
                    && st.col_count == 1
                    && !st.current_items.is_empty()
                    && first_line_bottom > st.available_height() + 4.0
                {
                    st.advance_column_or_new_page_with_storage(storage)?;
                }
                self.judge_page_bands_with_storage(
                    st,
                    para_idx,
                    para,
                    Some(first_line_lead),
                    false,
                    paragraphs,
                    storage,
                )?;
                self.judge_para_object_anchor_break_with_storage(
                    st,
                    para_idx,
                    para,
                    paragraphs.get(para_idx + 1),
                    &formatted,
                    styles,
                    storage,
                )?;
            }
            // [hwpx-cowork] 2026-11-27 G2: 다음 쪽(단) 표 대기열이 있을 때 이 문단 첫 줄이
            // 현재 단/쪽에 안 들어가면 먼저 단/쪽을 넘기고 대기열 표 조각을 첫 줄보다 먼저
            // 놓는다(한/글 2022 실측 C1 자연 넘침: 조각 1 옆에 뒤문단 이어짐).
            if st.has_queued_table_continuations() && !st.current_items.is_empty() {
                let first_line_need = formatted.spacing_before
                    + formatted
                        .line_heights
                        .first()
                        .copied()
                        .unwrap_or(formatted.height_for_fit);
                let mut overflow_drain_guard = 0usize;
                while st.may_drain_table_queue(overflow_drain_guard)
                    && !st.current_items.is_empty()
                    && st.current_height + first_line_need > st.available_height() + 0.5
                {
                    overflow_drain_guard += 1;
                    st.advance_column_or_new_page_with_storage(storage)?;
                    self.drain_fill_column_entry_queue_parts(
                        st,
                        paragraphs,
                        composed,
                        styles,
                        measured_tables,
                    );
                }
            }
            if !self.typeset_inline_flow_with_storage(
                st,
                para_idx,
                para,
                styles,
                measured_tables,
                paragraphs, // [hwpx-cowork] 2026-11-28 줄 조각 K9d sk20: 수용한 문단의 흐름 전진이 읽음
                // [hwpx-cowork] 2026-11-26 R6C: 구역 줄 격자(구역 줄 격자 공급 입력) — 인라인 흐름 줄도 줄 간격·격자 셈 칸으로.
                super::super::paragraph::grid::paragraphs_line_grid(paragraphs),
                storage,
            )? {
                // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — column.section.paragraph_flow
                st.trace_fallback(para_idx, "column.section.paragraph_flow");
                use crate::renderer::typeset::paragraph::flow::{self, ParagraphFlowInput};
                flow::place_with_note_marker(
                    st,
                    ParagraphFlowInput { para_idx, para, fmt: &formatted, paragraphs, styles },
                    self,
                    note_marker,
                    storage,
                )?;
            }
        } else {
            // [hwpx-cowork] 2026-11-26: 표 칸 안 그릇 밖 쪽·종이 기준 자리차지 개체도 표를 놓기 전에 흐름 관계 판정 — 표 칸 목록도
            // 같은 고리 재진입이라 본문 글상자 안 개체와 같은 길(한/글 2022 기록 regression-20261103 A-149b4b3521b2
            // 칸 안 쪽 위 그림: 다시 조판 한 번). 표 조판 부호 자신은 종전 표 길이 맡는다(그릇 안 개체만).
            self.judge_page_bands_with_storage(st, para_idx, para, None, true, paragraphs, storage)?;
            self.place_fixed_cell_child(st, para_idx, para, measured_tables);
            // 표 문단: Phase 2에서 전환 예정. 현재는 기존 방식 호환용 stub.
            self.typeset_table_paragraph_with_storage(
                st,
                para_idx,
                para,
                composed.get(para_idx),
                paragraphs.get(para_idx + 1),
                styles,
                measured_tables,
                page_def,
                paragraphs,
                composed,
                storage,
            )?;
        }
        Issue2424TypesetProfile::add(
            if has_table {
                &mut issue2424_prof.table_para
            } else {
                &mut issue2424_prof.text_para
            },
            issue2424_branch_started,
        );

        Ok(())
    }

    /// [hwpx-cowork] X2 flow0: 개체 크기·자리는 밀리기 전 본문 위끝에 칸 그림을 놓고,
    /// 기록과 줄 상자 겹침은 그 차지 상자와 겹치는 글자처럼 바깥 표 줄을 아래로 보낸다.
    fn place_fixed_cell_child(
        &self,
        st: &mut TypesetState,
        para_index: usize,
        para: &Paragraph,
        measured_tables: &[MeasuredTable],
    ) {
        use crate::renderer::float_placement::{
            fixed_cell_body_band, fixed_cell_rowbreak_child, fixed_cell_tac_object, nested_escaped_page_objects,
        };

        let [control @ Control::Table(table)] = para.controls.as_slice() else {
            return;
        };
        if para.text.chars().any(|ch| !ch.is_whitespace() && !ch.is_control() && ch != '\u{FFFC}') {
            return;
        }
        let common = if table.common.treat_as_char {
            fixed_cell_tac_object(table).map(|(_, _, _, common)| common)
        } else {
            fixed_cell_rowbreak_child(table, &st.layout.body_area, self.dpi)
                .map(|(_, _, common)| common)
        };
        let Some(common) = common else { return; };
        let Some(measured) = measured_tables.iter().find(|m| m.para_index == para_index && m.control_index == 0) else {
            return;
        };
        let column = st.inline_flow_column();
        let anchor = st.current_height;
        let Some(band) = fixed_cell_body_band(common, &column, anchor, self.dpi) else {
            return;
        };
        let bottom = band.y + band.height;
        let spacing = para.line_segs.first().map_or(0, |seg| seg.line_spacing.max(0));
        let outer_margin = i32::from(table.outer_margin_top) + i32::from(table.outer_margin_bottom);
        let host_height = measured.total_height + hwpunit_to_px(spacing + outer_margin, self.dpi);
        if table.common.treat_as_char {
            if band.y >= anchor + measured.total_height || bottom + host_height > st.base_available_height() {
                return;
            }
        } else if bottom >= st.base_available_height() {
            return;
        }
        st.preplace_page_band(PageBandRecord {
            page: st.pages.len(),
            para_index,
            control_index: 0,
            nested: nested_escaped_page_objects(control).len() + 1,
            top: band.y,
            bottom,
            zone_offset: st.current_zone_y_offset,
            square: None,
            kept: Default::default(),
        });
        // [hwpx-cowork] X2 flow0: 부동 바깥 표는 첫 조각을 원래 본문 위끝에서 연다.
        if table.common.treat_as_char {
            st.apply_visible_float_exclusions(measured.total_height, Some(para_index));
        }
    }

    /// [hwpx-cowork] 2026-11-26 R4P3 → R6A: 앵커 첫 줄보다 먼저 이 문단의 차수 0 개체를 글 침범·붙들기 판정으로 판정한다(문단 차례 · 조판 부호
    /// 차례). 조판 부호 자신(`nested` 0) 다음에 그 안(글상자 글·표 칸)의 그릇 밖 쪽·종이 기준 자리차지 개체(1..)도 같은 판정 — 한/글
    ///
    /// 앵커와 함께)은 실측이 없어 종전대로(아무것도 안 함) 둔다. `first_line_lead` = 앵커 첫 줄 아래끝까지(앞 간격 + 첫 줄 전진) —
    /// 없으면 붙들기 갈래가 '앵커 줄에 걸림'을 보지 않는다. `nested_only` 면 조판 부호 자신은 판정하지 않는다(표 문단).
    #[allow(clippy::too_many_arguments)]
    pub(super) fn judge_page_bands_with_storage<S: crate::storage::Storage>(
        &self,
        st: &mut TypesetState,
        para_idx: usize,
        para: &Paragraph,
        first_line_lead: Option<f64>,
        nested_only: bool,
        paragraphs: &[Paragraph],
        storage: &S,
    ) -> Result<(), S::Error> {
        for _ in 0..2 {
            let anchor_flow_y = st.current_height;
            let anchor_line_bottom = first_line_lead.map(|lead| anchor_flow_y + lead);
            let mut advanced = false;
            let mut reflow = false;
            'controls: for control_index in 0..para.controls.len() {
                let nested_count = para
                    .controls
                    .get(control_index)
                    .map_or(0, |c| crate::renderer::float_placement::nested_escaped_page_objects(c).len());
                let first = usize::from(nested_only);
                for nested in first..=nested_count {
                    let Some(judged) = st.page_band_verdict_at(
                        para_idx,
                        para,
                        control_index,
                        nested,
                        anchor_flow_y,
                        anchor_line_bottom,
                    ) else {
                        continue;
                    };
                    match judged.verdict {
                        PageBandVerdict::Place => {
                            st.preplace_page_band(judged.record)
                        }
                        PageBandVerdict::Reflow
                            if nested == 0
                                && st.col_count == 1
                                && !true =>
                        {
                            st.trace_fallback(para_idx, "object.band.stored_page_top");
                        }
                        PageBandVerdict::Reflow if st.reflow_ready() => {
                            st.request_reflow(judged.record);
                            reflow = true;
                            break 'controls;
                        }
                        PageBandVerdict::NextPageWithAnchor if nested == 0 => {
                            st.advance_column_or_new_page_with_storage(storage)?;
                            advanced = true;
                            break 'controls;
                        }
                        // 다시 조판할 사본이 없는 쪽의 다시 조판과 개체만 넘기는 넘김은 개체를 놓는 자리의 종전 길.
                        PageBandVerdict::Reflow
                        | PageBandVerdict::NextPage
                        | PageBandVerdict::NextPageWithAnchor => {
                            // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — object.band.defer_to_object_path
                            st.trace_fallback(para_idx, "object.band.defer_to_object_path");
                        }
                    }
                }
            }
            if !advanced || reflow {
                break;
            }
        }
        Ok(())
    }

    /// [hwpx-cowork] 2026-11-27 R8T compatlimit 원인 2·3: 문단 기준 + 본문 제한 자리차지 그림·도형이 앵커 줄과 함께 다음 쪽으로
    /// 가야 하는 두 갈래를 앵커 첫 줄보다 먼저 판정한다(쪽 기준 개체의 `NextPageWithAnchor` 와 같은 길 — 앵커 줄에서 쪽 넘김).
    ///
    ///     . 다음 쪽에서는 보통 첫 배치라 세로 오프셋이 그대로다. 한/글 2022 값 compatlimits(HWP201X)
    ///      picture-edge-1-0: 다음 쪽 그림 0..8000·뒤 글 8000, picture-edge-1-2000: 그림 2000..10000·뒤 글 10000.
    ///   ② 개체는 들어가지만(늘린 한계 포함) doNotAdjustEmptyAnchorLine 로 개체 아래로 내려간 빈 앵커 줄이 쪽 끝을
    ///      넘으면 한/글은 문단과 그 개체를 함께 다음 쪽으로 넘긴다. 한/글 2022 값 compatlimith(Hunmin) picture-edge-*-0:
    ///      그림 59400..67400 이 늘린 한계 안 → 앵커 줄 67400 + 1100 > 65762 → 다음 쪽 그림 0..8000·앵커 줄 8000·뒤 글 9980.
    /// 단 하나만, 쪽 맨 위 앵커는 넘기지 않는다(진행 보장).
    #[allow(clippy::too_many_arguments)]
    pub(super) fn judge_para_object_anchor_break_with_storage<S: crate::storage::Storage>(
        &self,
        st: &mut TypesetState,
        para_idx: usize,
        para: &Paragraph,
        next: Option<&Paragraph>,
        formatted: &crate::renderer::typeset::paragraph::metrics::FormattedParagraph,
        styles: &crate::renderer::style_resolver::ResolvedStyleSet,
        storage: &S,
    ) -> Result<(), S::Error> {
        if st.col_count != 1 || st.current_items.is_empty() {
            return Ok(());
        }
        let host_top = st.current_height;
        if host_top <= 0.5 {
            return Ok(());
        }
        let available = st.available_height();
        let room = st.object_room(styles);
        let mut anchor_break = false;
        let mut any_overflow = false;
        for control in &para.controls {
            let Some((common, overflows)) = crate::renderer::float_placement::restricted_para_object_overflows(
                control, host_top, room, self.dpi,
            ) else {
                continue;
            };
            if common.text_wrap != crate::model::shape::TextWrap::TopAndBottom || !overflows {
                continue;
            }
            any_overflow = true;
            if common.prevent_page_break != 0 {
                anchor_break = true;
            }
        }
        if !anchor_break && !any_overflow && styles.flow_options.keep_empty_anchor_line {
            if let Some((_, band)) = crate::renderer::compatible_picture_successor(para, next, styles, self.dpi) {
                let line_height = formatted.line_heights.first().copied().unwrap_or(0.0);
                let y = if styles.flow_options.prev_spacing_beneath { 0.0 } else { formatted.spacing_before };
                let top = if y < band.end && y + line_height > band.start { band.end } else { y };
                anchor_break = host_top + top + line_height > available + 0.5;
            }
        }
        if anchor_break {
            st.advance_column_or_new_page_with_storage(storage)?;
        }
        Ok(())
    }
}
