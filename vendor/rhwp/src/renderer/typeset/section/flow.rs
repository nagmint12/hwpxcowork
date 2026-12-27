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
        let input = crate::renderer::typeset::controls::paragraph_flow::TableParagraphInput {
            para_idx, para, composed: composed.get(para_idx), styles, measured_tables,
            paragraphs_all: paragraphs, composed_all: composed, note_marker,
        };
        // [hwpx-cowork] 2026-12-27 본문 문단은 모두 줄 고리 하나로 놓는다 — 표가 들었든 그림이 들었든 글만 들었든 길이 같다.
        // 칸과 글상자 안에 든 본문이 놓는 개체는 이 문단의 줄보다 먼저 이 단에 선다(목록 재진입).
        self.judge_page_bands_with_storage(st, para_idx, para, None, true, paragraphs, storage)?;
        self.place_fixed_cell_child(st, para_idx, para, measured_tables);
        self.place_body_paragraph(st, input, storage)?;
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

    /// [hwpx-cowork] 한/글은 밀리기 전 본문 위끝에 칸 그림을 놓고,
    /// 그 차지 상자와 겹치는 글자처럼 바깥 표 줄을 아래로 보낸다.
    /// 떠 있는 바깥 표는 제 안의 개체보다 먼저 자리를 얻으므로 밀리지 않는다(회귀 묶음 splitCell `flowWithText=0`).
    fn place_fixed_cell_child(
        &self,
        st: &mut TypesetState,
        para_index: usize,
        para: &Paragraph,
        measured_tables: &[MeasuredTable],
    ) {
        use crate::renderer::float_placement::{fixed_cell_body_band, fixed_cell_tac_object, nested_escaped_page_objects};

        let [control @ Control::Table(table)] = para.controls.as_slice() else {
            return;
        };
        if para.text.chars().any(|ch| !ch.is_whitespace() && !ch.is_control() && ch != '\u{FFFC}') {
            return;
        }
        let Some((_, _, _, common)) = fixed_cell_tac_object(table) else { return };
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
        if band.y >= anchor + measured.total_height || bottom + host_height > st.base_available_height() {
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
        st.apply_visible_float_exclusions(measured.total_height, Some(para_index));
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
}
