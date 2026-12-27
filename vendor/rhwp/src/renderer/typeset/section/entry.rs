//! 구역 문단 처리의 prepare_paragraph_boundary 단계. 조건·예약·발행 순서를 유지한다.
use super::SectionTypesetInput;
use crate::renderer::typeset::{
    para_is_post_paper_page_square_table_scaffold, para_is_pre_paper_page_square_table_scaffold,
    ColumnBreakType, PageLayoutInfo, Paragraph,
    TypesetEngine, TypesetState,
};
pub(super) struct ParagraphBoundary {
    pub para_style_break: bool,
    pub force_page_break: bool,
}
impl TypesetEngine {
    /// 쪽 나누기 문단 앞에서 이어 실을 각주를 제 쪽에 모두 싣는다.
    fn finish_notes_before_page_break<S: crate::storage::Storage>(st: &mut TypesetState, storage: &S) -> Result<(), S::Error> {
        let mut note_guard = 0usize;
        while (st.has_deferred_body_footnotes() || st.has_record_notes()) && note_guard < 128 {
            let before = st.pending_column_note_steps();
            let waiting = st.record_notes_left();
            st.force_new_page_with_storage(storage)?;
            Self::fill_remaining_note_column_with_storage(st, storage)?;
            // [hwpx-cowork] 2026-12-25 본문 각주가 앞 번호인 칸 각주를 기다리는 동안은 그대로여도 나아가는 중이다.
            if before.is_some() && st.pending_column_note_steps() == before && st.record_notes_left() == waiting {
                break;
            }
            // 칸 각주가 줄어드는 동안은 세지 않는다 — 128 쪽 넘는 각주를 버리지 않는다. 한 줄도 못 놓은 쪽이 거듭되면 그만두고 뒤 쪽이 잇는다.
            let left = st.record_notes_left();
            note_guard += if waiting.is_some() && left == waiting { 64 } else { usize::from(waiting.is_none()) };
        }
        Ok(())
    }

    pub(super) fn prepare_paragraph_boundary_with_storage<'a, S: crate::storage::Storage>(
        &self,
        st: &mut TypesetState,
        para_idx: usize,
        para: &Paragraph,
        input: &SectionTypesetInput<'a>,
        has_table: bool,
        storage: &S,
    ) -> Result<Option<ParagraphBoundary>, S::Error> {
        let SectionTypesetInput {
            paragraphs, composed, styles, measured_tables, page_def, column_def, profile, force_break_before, ..
        } = *input;
        // 구역 첫 문단의 단 정의는 구역을 열 때 이미 섰다.
        let definition = para.band_definition().filter(|_| para_idx > 0);

        // 쪽 나누기
        let reconsider_synthetic_break = st.col_count == 1
            && crate::renderer::pagination::reconsider_synthetic_text_page_break(
                para,
                &st.current_items,
                &st.hidden_empty_paras,
                st.hide_empty_line,
                st.hidden_line_reflow_active,
                st.available_height() - st.current_height,
                self.dpi,
            );
        if matches!(
            para.column_type,
            ColumnBreakType::Page | ColumnBreakType::Section
        ) {
            st.set_hidden_line_reflow_active(reconsider_synthetic_break);
        }
        let force_page_break = (para.column_type == ColumnBreakType::Page
            || para.column_type == ColumnBreakType::Section)
            && !reconsider_synthetic_break;
        let para_style = styles.para_styles.get(para.para_shape_id as usize);
        let para_style_break = para_style.map(|s| s.page_break_before).unwrap_or(false);

        // 단·띠 나누기(규칙은 `columns.rs` 머리). 쪽 나누기가 함께 있으면 새 쪽에서 띠를 연다.
        if !force_page_break && !para_style_break {
            if definition.is_some() || para.column_type == ColumnBreakType::MultiColumn {
                self.open_band_with_storage(st, input, para_idx, definition, storage)?;
            } else if para.column_type == ColumnBreakType::Column {
                self.break_column_with_storage(st, input, para_idx, storage)?;
            }
        }

        // [#1956] 명시적 쪽나누기 문단부터는 wrap 밴드 무효 — 새 쪽에는 anchor
        // 개체가 없으므로 후속 문단을 옆에 흡수하면 안 된다. current_items 가 비어
        // 있어 force_new_page 를 생략하는 경우에도 사용자 의도(새 쪽)는 동일하므로
        // 밴드는 해제한다. (법령안 신구조문대비표: 쪽나누기 표제가 흡수되어 pi 6쪽 이탈)
        if (force_page_break || para_style_break) && st.wrap_around_cs >= 0 {
            st.finish_stored_wrap_matching();
            st.close_square_band();
        }
        // [#1955] 명시적 쪽나누기부터는 글뒤로 표 후행 흡수도 해제 (사용자 의도 새 쪽).
        if force_page_break || para_style_break {
            st.finish_behind_float_absorption();
        }

        // [hwpx-cowork] 앞 쪽에서 이월해 이 쪽 맨 위에 둔 그림(page_start_stored_frames)도 이 쪽의 내용이다 — 쪽나누기를
        // 생략하면 그림만 있는 쪽에 다음 글이 올라붙는다(probe_objects `topbottom-near-end-empty-host` 뒤 쪽).
        if (force_page_break || para_style_break)
            && (!st.current_items.is_empty()
                || !st.page_start_stored_frames.is_empty()
                || st.has_queued_table_continuations())
        {
            st.settle_tables_in_later_columns(storage)?; // [hwpx-cowork] 2026-12-26
            // [hwpx-cowork] 2026-12-26 다음 단을 기다리는 새 길 표는 이 쪽의 남은 단에 먼저 놓는다(단마다 대기열부터). 쪽 나누기가 남은 단을 건너뛰면 표가 다음 쪽 첫 단으로 가 둘째 단이 비고 한 쪽이 늘었다
            // (한/글 2022 시험지 `y5_c3`: 두 단, 둘째 단 136~547px ↔ 다음 쪽).
            while (force_page_break || para_style_break) && st.waits_for_the_next_column() && st.current_column + 1 < st.col_count {
                st.advance_column_or_new_page_with_storage(storage)?;
                self.drain_fill_column_entry_queue_parts(st, paragraphs, composed, styles, measured_tables);
            }
            let pieces_first = !st.queued_record_tables.is_empty();
            // 배분 단의 띠는 쪽 나누기에서 끝나도 고르게 맞춘다. 다시 채울 것이면 부르는 쪽이 띠의 처음으로 되돌린다.
            if !pieces_first && self.close_band_with_storage(st, input, storage)? {
                return Ok(Some(ParagraphBoundary { para_style_break, force_page_break }));
            }
            if force_page_break || para_style_break {
                Self::fill_remaining_note_column_with_storage(st, storage)?;
                // [hwpx-cowork] 2026-12-22 ups093b: 이어 실을 각주가 남았으면 쪽 나누기 문단보다 먼저 제 쪽에 모두 싣는다. 쪽 나누기 뒤 본문과
                // 한 쪽에 두지 않는다 — 한/글 2022 쪽 그림 probe_objects_n1_s2_variants `n1-notes-footnote-45`: 9줄 · 본문 1줄+32줄 · 6줄만의 쪽, 다음 문단은 그다음 쪽.
                // [hwpx-cowork] 2026-12-25 새 길 표의 남은 조각이 기다리면 그 표의 칸 각주는 조각 아래에 선다 — 조각을 먼저 놓고(아래 고리) 남은 각주를 싣는다. 여기서 쪽을 열면
                // 조각도 각주도 안 놓인 빈 쪽만 한도까지 생긴다(세 쪽 문서가 131쪽).
                if !pieces_first {
                    Self::finish_notes_before_page_break(st, storage)?;
                }
            }
            st.force_new_page_with_storage(storage)?;
            // [hwpx-cowork] 2026-12-26 옛 대기열의 개체가 연 쪽에는 새 길 대기열의 표도 함께 선다(한/글의 대기열은 하나다). 비우지 않고 쪽을 넘기면 그 표만 든 쪽이 하나 더 생긴다
            // (한/글 2022 시험지 `p5_more` 옛+통표+쪽나누기: 두 표가 같은 쪽 0·20,166).
            let settle = |st: &mut TypesetState| -> Result<(), S::Error> {
                if !st.queued_record_tables.is_empty() {
                    self.step_record_queue(st);
                    if pieces_first && st.queued_record_tables.is_empty() && (force_page_break || para_style_break) {
                        Self::finish_notes_before_page_break(st, storage)?;
                    }
                }
                Ok(())
            };
            // [hwpx-cowork] Deferred picture-only page precedes the explicit break.
            if !st.page_start_stored_frames.is_empty() {
                settle(&mut *st)?;
                st.force_new_page_with_storage(storage)?;
            }
            // [#8471] 앞 문단의 넘긴 표가 이 쪽을 차지했으면 쪽 나누기는 그다음 쪽에서 시작한다.
            if (force_page_break || para_style_break)
                && st.page_start_owns_deferred_table_before(para_idx)
            {
                settle(&mut *st)?;
                st.force_new_page_with_storage(storage)?;
            }
            // [hwpx-cowork] 2026-11-27 G2: 명시적 쪽나누기 전에 다음 쪽 대기열 표 조각을
            // 각자의 쪽으로 먼저 배출한 뒤, 쪽나누기 문단이 시작할 새 쪽을 연다
            // (한/글 2022 실측 C2 g2-sq-pagebreak-after · floats2 fl2-bigrow-table-2rows).
            let mut drain_guard = 0usize;
            // [hwpx-cowork] 2026-12-25 이 쪽에서 놓을 것만 센다: 다시 조판이 이 쪽에 남긴 새 길 표의 다음 조각은 다음 쪽 것이다.
            while st.has_table_queue_due() && st.may_drain_table_queue(drain_guard) {
                drain_guard += 1;
                self.drain_fill_column_entry_queue_parts(
                    st,
                    paragraphs,
                    composed,
                    styles,
                    measured_tables,
                );
                if force_page_break || para_style_break {
                    if pieces_first && st.queued_record_tables.is_empty() {
                        Self::finish_notes_before_page_break(st, storage)?;
                    }
                    st.force_new_page_with_storage(storage)?;
                } else {
                    break;
                }
            }
        }
        // 구역 첫 문단의 띠는 구역을 열 때 이미 들어갔다(`fill_column_step`).
        if para_idx > 0 && (force_page_break || para_style_break) {
            // 새 쪽 맨 위에서 새 단 정의가 선다. 단 수·종류가 같아도 단 너비·방향·구분선이 바뀐 정의는 새 쪽부터 그 배치를 쓴다.
            if let Some(definition) = definition {
                let layout = PageLayoutInfo::from_page_def_for_page(page_def, definition, self.dpi, st.pages.len() as u32);
                st.enter_column_definition(definition.column_count.max(1));
                st.install_page_start_layout(layout, definition.column_type);
            }
            st.enter_band(para_idx);
        }

        // [Task #1046] 사후 reflow 이월: layout 에서 본문 하단 overflow 로 판정된 항목은
        // 현재 페이지에 렌더링하지 않고 다음 페이지로 넘긴다. force_break_before 에 등록된
        // para_idx 가 현재 페이지에 이미 항목이 있으면 새 페이지를 강제 (force_page_break 등가).
        // 빈 셋(reflow hint 없음)이면 무동작 → 기존 출력 불변.
        if force_break_before.contains(&para_idx) && !st.current_items.is_empty() {
            st.force_new_page_with_storage(storage)?;
        }

        if para_is_pre_paper_page_square_table_scaffold(para_idx, paragraphs)
            || para_is_post_paper_page_square_table_scaffold(para_idx, paragraphs)
        {
            // [#2019 v3] Paper/Page 기준 Square 표를 둘러싼 빈 스캐폴드 문단.
            // 쪽나누기/ColumnDef 효과는 위에서 적용하되, PDF 기준으로는 별도 빈 줄을
            // 렌더하거나 본문 흐름 높이를 소비하지 않는다.
            st.hide_empty_paragraph_with_storage(para_idx, storage)?;
            return Ok(None);
        }

        Ok(Some(ParagraphBoundary {
            para_style_break,
            force_page_break,
        }))
    }
}

