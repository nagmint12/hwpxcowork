//! [hwpx-cowork] 2026-12-26 글·줄바꿈·필드·다른 글자처럼 개체와 한 문단인 새 길 글자처럼 표(11단계 `lane::SHARED`, `list_layout::rows_hold_tables`).
//!
//! 한/글에는 이런 표를 놓는 규칙이 따로 없다. 표는 줄의 글자 하나이고, 줄 고리가 줄마다 이 단에 받을지 정한다. 그래서 여기서
//! 하는 일은 문단의 줄을 지금 단의 틀로 지어 `place_host_lines` 에 넘기는 것뿐이다. 한 줄에 드는 표가 쪽을 넘치면 그 줄부터 다음 쪽이고, 쪽보다 큰 표는 새 쪽 맨 위에
//! 넘친 채 놓인다. 글 앞·글 뒤 개체는 줄을 막지 않으므로 제 줄이 놓인 단에 항목만 남긴다.
//!
//! 옛 길은 문단의 꼴마다 갈라져 있었다(저장 줄 셈, 한 줄짜리 계획, 표를 하나씩 쌓는 고리). 갈래마다 줄의 높이를 다르게 어림해 뒤 글이 어긋나고, 표가 자라면 옆 표와 겹쳤다.
use super::free::LoopHost;
use super::lines::{HostEnd, HostLines, RowHost};
use super::line_of_control;
use crate::model::control::Control;
use crate::model::paragraph::Paragraph;
use crate::renderer::float_placement::overflow_para_object_next_page_placement;
use crate::renderer::inline_flow::InlineFlowPlan;
use crate::renderer::list_layout::{layer_object, stacked_object};
use crate::renderer::pagination::{FootnoteSource, PageItem};
use crate::renderer::style_resolver::ResolvedStyleSet;
use crate::renderer::typeset::controls::paragraph_flow::TableParagraphInput;
use crate::renderer::typeset::paragraph::grid::paragraphs_line_grid;
use crate::renderer::typeset::state::record_notes::RecordNote;
use crate::renderer::typeset::inline_flow::row_top;
use crate::renderer::typeset::{controls, line_advance, notes, DeferredStoredFrameControl, DeferredStoredFrameKind, TypesetEngine, TypesetState};
use crate::storage::Storage;

/// 떠 있는 표와 한 문단인 개체 가운데 쪽 항목이 있어야 그려지는 것: 글 앞·글 뒤 개체, 자리차지 그림·도형과 글자처럼 도형. 글자처럼 그림·수식·양식은 줄 그리기가 그린다.
pub(super) fn shown_by_an_item(object: &Control) -> bool {
    layer_object(object) || stacked_object(object) || matches!(object, Control::Shape(shape) if shape.common().treat_as_char)
}

impl TypesetEngine {
    /// `objects` = 줄 안 도형과 글 앞·글 뒤 표의 쪽 항목도 여기서 남긴다. 거짓이면 문단 뒤의 조판 부호 차례(`section/controls.rs`)가 남긴다. 글 앞·글 뒤 그림·도형은 늘 여기서 남긴다.
    pub(in crate::renderer::typeset) fn place_shared_paragraph<S: Storage>(
        &self,
        st: &mut TypesetState,
        input: TableParagraphInput<'_>,
        objects: bool,
        storage: &S,
    ) -> Result<(), S::Error> {
        let TableParagraphInput { para_idx, para, styles, measured_tables, paragraphs_all, composed_all, .. } = input;
        let before = styles.para_styles.get(usize::from(para.para_shape_id)).map_or(0.0, |style| style.spacing_before);
        self.leave_blocked_column(st, &input, storage)?;
        let host = LoopHost {
            para_idx,
            para,
            styles,
            paragraphs: paragraphs_all,
            composed: composed_all,
            tables: measured_tables,
            line_grid: paragraphs_line_grid(paragraphs_all),
            stored: true,
            floats: Vec::new(),
            seated: crate::renderer::inline_flow::object_rows::table_boxes((para_idx, para), styles, measured_tables, self.dpi),
        };
        let mut rewound = false;
        let end = loop {
            let mark = (!rewound && !st.current_items.is_empty()).then(|| st.record_mark(para_idx, para.controls.len()));
            // 다음 조각이 남은 표에 밀려 줄이 중간에서 멈추는 단은 줄마다 묻는 고리의 몫이다(`free.rs`, `section/flow.rs` 가 먼저 부른다).
            let Some(mut plan) = self.loop_plan(st, &host, storage)?.filter(|plan| plan.stopped_at.is_none()) else {
                // 줄을 채울 폭이 없는 단. 줄은 저장된 값대로 쌓고 옛 그리기에 맡긴다.
                st.trace_fallback(para_idx, "line.shared.no_rows");
                st.append_item_with_storage(PageItem::FullParagraph { para_index: para_idx }, storage)?;
                break st.current_height + before + line_advance::rows_advance_px(&para.line_segs, self.dpi);
            };
            // 이 문단의 표와 글은 `layout/host_rows.rs` 가 그린다.
            plan.seats_objects = false;
            let rows = plan.text_rows.clone().unwrap_or_default();
            // 줄이 단에 드는지는 글 높이로 본다. 줄 상자의 높이는 줄을 짓기 전에 훑은 값이라 다음 줄로 넘어간 표까지 든다: 공개 문서 `issue9833` 구역 7 문단 2920 의 둘째
            // 줄은 글 1,170 · 상자 12,686 이고 45,032 에 남는다.
            if plan.text_line_body.is_empty() {
                plan.text_line_body = rows.iter().map(|row| row.text_height).collect();
            }
            let row_of = |control: usize| line_of_control(para, control, &rows, storage);
            let mut notes = self.shared_notes(st, &host, storage, &plan)?;
            notes.sort_by_key(|(row, _)| *row);
            let mut items = Vec::new();
            for (control, object) in para.controls.iter().enumerate() {
                let own = match object {
                    Control::Shape(_) | Control::Picture(_) | Control::Equation(_) => objects || layer_object(object) || stacked_object(object),
                    _ => false,
                };
                if own {
                    items.push((row_of(control)?, control));
                }
            }
            let lines = HostLines {
                para_idx,
                para,
                styles,
                paragraphs: paragraphs_all,
                composed: composed_all,
                tables: measured_tables,
                notes,
                split: false,
                rewindable: mark.is_some(),
                limited: true,
                objects: items,
                beside_floats: false,
            };
            match (self.place_host_lines(st, plan, lines, storage)?, mark) {
                (HostEnd::Placed(end), _) => break end,
                (HostEnd::Rewind, mark) => {
                    if let Some(mark) = mark {
                        st.recover_record_tables(para_idx, mark);
                    }
                    rewound = true;
                    st.advance_column_or_new_page_with_storage(storage)?;
                    self.drain_fill_column_entry_queue_parts(st, paragraphs_all, composed_all, styles, measured_tables);
                }
            }
        };
        st.align_flow_to(end);
        if st.col_count > 1 {
            self.register_shared_cell_notes(st, &host);
        }
        st.record_stored_paragraph_flow_end_with_storage(para_idx, end, storage)
    }

    /// 줄마다 그 줄 아래에 놓을 각주 — 글의 각주와 표 칸의 각주가 부호 차례로 선다(한/글 2022 `n02_anchor` h). 단이 여럿이면 문단 뒤에 등록한다.
    fn shared_notes<S: Storage>(
        &self,
        st: &mut TypesetState,
        host: &LoopHost<'_>,
        storage: &S,
        plan: &InlineFlowPlan,
    ) -> Result<Vec<(usize, RecordNote)>, S::Error> {
        let rows = plan.text_rows.as_deref().unwrap_or_default();
        if st.col_count > 1 {
            return Ok(Vec::new());
        }
        let text = self.unplaced_line_notes(st, (host.para_idx, host.para), plan, host.styles, host.line_grid, storage)?;
        let mut out: Vec<(usize, usize, RecordNote)> = text
            .into_iter()
            .map(|(row, note)| {
                let control = match note.full.source {
                    FootnoteSource::Body { control_index, .. } => control_index,
                    _ => 0,
                };
                (row, control, note)
            })
            .collect();
        for (control, object) in host.para.controls.iter().enumerate() {
            let Control::Table(table) = object else { continue };
            if !table.common.treat_as_char {
                continue;
            }
            let row = line_of_control(host.para, control, rows, storage)?;
            out.extend(self.record_cell_notes(st, table, (host.para_idx, control), host.styles).into_iter().map(|note| (row, control, note)));
        }
        out.sort_by_key(|(row, control, _)| (*row, *control));
        Ok(out.into_iter().map(|(row, _, note)| (row, note)).collect())
    }

    fn register_shared_cell_notes(&self, st: &mut TypesetState, host: &LoopHost<'_>) {
        for (control, object) in host.para.controls.iter().enumerate() {
            let Control::Table(table) = object else { continue };
            if table.common.treat_as_char {
                notes::register_unqueued_table_cells(st, table, host.para_idx, control, |st, footnote, source| {
                    self.register_unqueued_table_footnote(st, footnote, source);
                });
            }
        }
    }

    /// 이 단에 놓을 줄 `rows` 의 개체와 그것이 기대는 자리(단 위끝 기준 px). 줄이 단에 놓인 뒤 [`Self::place_row_objects`] 에 넘긴다.
    pub(super) fn row_objects(&self, host: &HostLines<'_>, plan: &InlineFlowPlan, rows: (usize, usize), before: f64) -> Vec<(usize, f64)> {
        let own = host.objects.iter().filter(|(row, _)| (rows.0..rows.1).contains(row));
        own.map(|&(row, control)| (control, self.row_anchor(plan, row, before))).collect()
    }

    /// 줄 `row` 에 기대는 개체의 원점(단 위끝 기준 px): 줄의 위끝. 첫 줄이면 거기서 앞 간격을 뺀 자리다 — 그 줄이 표에 밀려 내려갔어도 그렇다(한/글 2022 시험지 `m4_gap` sb-fp: 앞 간격
    /// 1,000 · 밀린 줄 9,940 → 원점 8,940).
    pub(super) fn row_anchor(&self, plan: &InlineFlowPlan, row: usize, before: f64) -> f64 {
        row_top(plan, row, before, self.dpi) - if row == 0 { before } else { 0.0 }
    }

    /// 줄도 흐름도 막지 않는 글 앞·글 뒤 그림·도형 하나를 `anchor`(단 위끝 기준 px)에 기대어 이 단에 놓는다. 본문 제한 개체가 쪽 아래를 넘으면 다음 쪽 맨 위다(
    /// 한/글 2022 시험지 `m2_layer` low).
    pub(super) fn place_layer_object<S: Storage>(
        &self,
        st: &mut TypesetState,
        (para_index, para): (usize, &Paragraph),
        control_index: usize,
        anchor: f64,
        styles: &ResolvedStyleSet,
        storage: &S,
    ) -> Result<(), S::Error> {
        let object = &para.controls[control_index];
        let next_page = overflow_para_object_next_page_placement(object, anchor, st.object_room(styles), self.dpi).filter(|_| st.col_count == 1);
        if let Some(placement) = next_page {
            let kind = DeferredStoredFrameKind::Picture;
            st.defer_stored_frame(DeferredStoredFrameControl { kind, para_index, control_index, placement, following_body_para_index: None, side: None });
            return Ok(());
        }
        st.seat_layer_object((para_index, control_index), anchor);
        st.append_item_with_storage(PageItem::Shape { para_index, control_index }, storage)
    }

    /// 이 단에 놓인 줄의 개체 항목(`objects` = 부호와 기대는 자리). 줄을 막지 않으므로 흐름은 그대로다. 글자처럼 도형의 자리는 그리기가 줄에서 읽는다.
    pub(super) fn place_row_objects<S: Storage>(&self, st: &mut TypesetState, host: RowHost<'_>, objects: Vec<(usize, f64)>, storage: &S) -> Result<(), S::Error> {
        let here = (st.pages.len(), st.current_column);
        for (control, top) in objects {
            let object = &host.para.controls[control];
            if layer_object(object) {
                self.place_layer_object(st, (host.para_idx, host.para), control, top, host.styles, storage)?;
                continue;
            }
            // [hwpx-cowork] 2026-12-26 떠 있는 표와 한 문단인 글자처럼 도형: 줄은 계획이 이미 놓았으므로 항목만 남긴다. 가로·세로 자리는 줄 그리기가 적고, 흐름은 움직이지 않는다.
            if host.beside_floats && matches!(object, Control::Shape(_)) {
                st.seat_layer_object((host.para_idx, control), top);
                st.append_item_with_storage(PageItem::Shape { para_index: host.para_idx, control_index: control }, storage)?;
                continue;
            }
            let flow = st.current_height;
            controls::place_table_host_shape_with_storage(st, host.para_idx, control, object, host.para, top, host.styles, self.dpi, storage)?;
            if (st.pages.len(), st.current_column) == here {
                st.align_flow_to(flow);
            }
        }
        Ok(())
    }
}
