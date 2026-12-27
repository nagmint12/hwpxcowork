//! [hwpx-cowork] 2026-12-25 새 길로 놓은 표가 달린 문단의 글줄을 줄 고리처럼 한 줄씩 받는다.
//!
//! 앞서는 계획 전체를 한 번에 확정하는 함수(`commit_host_plan_with_storage`)를 빌려 썼는데, 그 함수는 각주가 든 문단·외톨이줄 보호·문단 보호를 나누지 않고 통째로
//! 놓는다. 새 길에서는 표를 놓는 일과 글줄을 놓는 일이 갈라져 있어 넘친 줄이 쪽 아래 밖에 남았다(옛 길은 문단 나눔이 다시 받는다).
//!
//! 규칙은 한/글 2022 실측이다(시험지 `n03_rewind`·`n04_lines`·`n05_keep`·`n06_keep2`·`n07_keep3`):
//! - 줄을 받으면 그 줄의 각주를 줄 아래에 놓고(드는 줄까지, 나머지는 다음 쪽) 뒤 줄은 줄어든 한도로 견준다.
//! - 외톨이줄 보호: 끝 줄만 넘치면 앞줄도 함께 넘긴다. 첫 줄만 남으면 문단째 넘긴다. 문단 보호: 한 줄이라도 넘치면 문단째 넘긴다.
//! - 문단째 넘길 때 통째로 놓인 표와 대기열의 표도 함께 거둔다. 본문 제한을 끈 표는 그 자리에 남고 글만 간다.
//! - 단의 첫 문단이거나 이 문단의 표가 나뉘어 이어지면 문단째 넘길 수 없고, 그때는 보호를 걸지 않는다(한 줄만 남아도 그대로다). 마지막 조각 아래에서도 '끝 줄만
//!   넘침'은 앞줄과 함께 넘긴다.
use super::line_of_control;
use crate::model::control::Control;
use crate::model::paragraph::Paragraph;
use crate::renderer::composer::ComposedParagraph;
use crate::renderer::height_measurer::MeasuredTable;
use crate::renderer::inline_flow::InlineFlowPlan;
use crate::renderer::style_resolver::ResolvedStyleSet;
use crate::renderer::typeset::inline_flow::row_bottom;
use crate::renderer::typeset::state::record_notes::RecordNote;
use crate::renderer::typeset::{TypesetEngine, TypesetState};
use crate::storage::Storage;

/// 줄에 기대는 개체를 놓을 문단([`TypesetEngine::place_row_objects`]).
#[derive(Clone, Copy)]
pub(super) struct RowHost<'a> {
    pub para_idx: usize,
    pub para: &'a Paragraph,
    pub styles: &'a ResolvedStyleSet,
    /// 떠 있는 표가 달린 문단인가.
    pub beside_floats: bool,
}

/// 줄을 놓을 문단과 그 자리.
pub(super) struct HostLines<'a> {
    pub para_idx: usize,
    pub para: &'a Paragraph,
    pub styles: &'a ResolvedStyleSet,
    pub paragraphs: &'a [Paragraph],
    pub composed: &'a [ComposedParagraph],
    pub tables: &'a [MeasuredTable],
    /// 아직 안 놓은 각주와 그 줄 번호, 줄 차례대로.
    pub notes: Vec<(usize, RecordNote)>,
    /// 이 단에서 이 문단의 표가 나뉘어 다음 단으로 이어진다.
    pub split: bool,
    /// 문단째 다음 단으로 물릴 수 있다(단의 첫 문단이 아니고 아직 물리지 않았다).
    pub rewindable: bool,
    /// 표가 모두 본문 제한이라 물릴 때 함께 거둔다.
    pub limited: bool,
    /// [hwpx-cowork] 2026-12-26 줄이 놓인 단에 함께 항목을 남길 개체 — (줄, 부호). 줄을 막지 않는 글 앞·글 뒤 개체와, 그리기가 항목으로 아는 글자처럼 도형이다
    /// (`shared.rs`). 떠 있는 표가 달린 문단에서는 본문 제한을 끈 것만이다 — 제한한 것은 표처럼 줄이 밀리기 전에 놓인다.
    pub objects: Vec<(usize, usize)>,
    /// 떠 있는 표가 달린 문단인가.
    pub beside_floats: bool,
}

impl<'a> HostLines<'a> {
    fn at(&self) -> RowHost<'a> {
        RowHost { para_idx: self.para_idx, para: self.para, styles: self.styles, beside_floats: self.beside_floats }
    }
}

/// 줄을 막지 않는 개체(글 앞·글 뒤의 그림·도형과 표).
fn layer_object_of(object: &Control) -> bool {
    use crate::model::shape::TextWrap;
    crate::renderer::list_layout::layer_object(object)
        || matches!(object, Control::Table(table) if !table.common.treat_as_char && matches!(table.layout_text_wrap(), TextWrap::BehindText | TextWrap::InFrontOfText))
}

pub(super) enum HostEnd {
    /// 마지막 줄 뒤의 흐름(단 위끝 기준 px).
    Placed(f64),
    /// 문단째 다음 단에서 다시 놓는다. 부르는 쪽이 놓은 것을 거둔다.
    Rewind,
}

impl TypesetEngine {
    /// 문단의 본문 각주 가운데 아직 아무 데도 등록하지 않은 것과 그 줄 번호. 돌려준 각주는 등록한 것으로 적는다 — 문단 뒤 등록이 건너뛴다.
    pub(super) fn unplaced_line_notes<S: Storage>(
        &self,
        st: &mut TypesetState,
        (para_idx, para): (usize, &Paragraph),
        plan: &InlineFlowPlan,
        styles: &ResolvedStyleSet,
        line_grid: i32,
        storage: &S,
    ) -> Result<Vec<(usize, RecordNote)>, S::Error> {
        let mut notes = Vec::new();
        let Some(rows) = plan.text_rows.as_deref().filter(|_| st.col_count == 1) else { return Ok(notes) };
        for (index, control) in para.controls.iter().enumerate() {
            let Control::Footnote(note) = control else { continue };
            if st.line_registered_notes.contains(&(para_idx, index)) {
                continue;
            }
            let line = line_of_control(para, index, rows, storage)?.min(rows.len().saturating_sub(1));
            notes.push((line, self.record_line_note(st, note, (para_idx, index), styles, line_grid)));
            st.mark_line_note_registered(para_idx, index);
        }
        Ok(notes)
    }

    /// 지은 글줄을 이 단부터 놓는다.
    pub(super) fn place_host_lines<S: Storage>(
        &self,
        st: &mut TypesetState,
        plan: InlineFlowPlan,
        mut host: HostLines<'_>,
        storage: &S,
    ) -> Result<HostEnd, S::Error> {
        let (para_idx, para) = (host.para_idx, host.para);
        let style = host.styles.para_styles.get(usize::from(para.para_shape_id));
        let spacing_before = style.map_or(0.0, |style| style.spacing_before);
        let before = plan.text_spacing_before.unwrap_or(spacing_before);
        let total = plan.text_rows.as_ref().map_or(0, Vec::len);
        // 줄 기록이 아닌 것까지 든 계획은 나누지 못한다(표 문단의 글줄 계획에는 없다).
        let plain = plan.rows.is_empty()
            && plan.floating_shapes.is_empty()
            && !plan.own_floats.iter().any(|own| own.deferred);
        if total == 0 || !plain {
            let objects = self.row_objects(&host, &plan, (0, usize::MAX), before);
            let end = self.commit_host_plan_with_storage(
                st, para_idx, para, plan, host.styles, host.tables, host.paragraphs, false, storage,
            )?;
            self.place_row_objects(st, host.at(), objects, storage)?;
            st.queue_record_notes(host.notes.into_iter().map(|(_, note)| note));
            st.step_record_notes_below_line(end);
            return Ok(HostEnd::Placed(end));
        }
        let (keep_lines, orphan) = style.map_or((false, false), |style| (style.keep_lines, style.widow_orphan));
        let mut current = plan;
        let (mut start, mut next, mut opened) = (0usize, 0usize, true);
        // 한 줄도 못 놓고 단만 넘긴 수. 대기열의 표가 단을 채운 것은 세지 않는다(그 표들은 끝이 있다). 한도에 닿으면 줄을 그 자리에 둔다 — 글을 버리지 않는다.
        let mut stuck = 0usize;
        loop {
            let undo = (!host.notes.is_empty()).then(|| (st.note_mark(para_idx, para.controls.len()), next));
            let mut end = self.accept_rows(st, &current, (start, total), before, &host.notes, &mut next);
            // 이 단에 표가 남은 조각을 두고 있으면 뒤 줄은 넘친 것이 아니라 그 띠에 밀린 것이다.
            if end < total && !(opened && host.split) {
                let mut target = end;
                if orphan && end + 1 == total && end > start + 1 {
                    target = end - 1;
                }
                if start == 0 && (keep_lines || orphan && target <= 1) {
                    target = 0;
                }
                if start == 0 && target == 0 {
                    match opened && host.rewindable {
                        true if host.limited => return Ok(HostEnd::Rewind),
                        true => {}
                        false => target = end,
                    }
                }
                if target < end {
                    if let Some((mark, at)) = undo {
                        st.recover_notes(para_idx, mark);
                        next = at;
                    }
                    end = self.accept_rows(st, &current, (start, target), before, &host.notes, &mut next);
                }
            }
            // 빈 단의 맨 위에서도 안 드는 줄은 둔다. 단에 무엇이든 있으면(마지막 조각 아래에 자리가 없음) 다음 단으로 간다.
            // [hwpx-cowork] 2026-12-26 물릴 수 없는 단의 첫 줄이 안 들면 그 줄에 기댄 본문 제한 글 앞·글 뒤 개체는 이 단에 남고 줄만 간다 — 개체는 줄이 드는지 묻기 앞에 놓인다(떠 있는 표와 같다. 한/글 2022 시험지
            // `y3_lost` e3: 넘어온 그림 아래의 글 앞 표 2쪽 550px, 글자처럼 표 3쪽 132px).
            if end == start && !st.column_is_bare() && stuck == 0 && !(opened && host.rewindable) {
                let stays = |&(row, control): &(usize, usize)| row == start && layer_object_of(&para.controls[control]) && !super::free::is_free(&para.controls[control]);
                let (left, rest): (Vec<_>, Vec<_>) = std::mem::take(&mut host.objects).into_iter().partition(stays);
                host.objects = rest;
                let left = left.into_iter().map(|(row, control)| (control, self.row_anchor(&current, row, before))).collect();
                self.place_row_objects(st, host.at(), left, storage)?;
            }
            if end == start && (st.column_is_bare() || stuck > 256) {
                let bottom = row_bottom(&current, start, before, self.dpi);
                self.place_row_notes(st, start, bottom, &host.notes, &mut next);
                end = start + 1;
            }
            if start == 0 && end == total {
                let end = current.end;
                let objects = self.row_objects(&host, &current, (0, total), before);
                st.commit_inline_flow_with_storage(para_idx, para, current, storage)?;
                self.place_row_objects(st, host.at(), objects, storage)?;
                return Ok(HostEnd::Placed(end));
            }
            if end > start {
                let mut piece = crate::storage::try_clone(&current, storage)?;
                piece.line_range = Some((start, end));
                if end < total {
                    // 이 단의 흐름 끝 = 마지막 든 줄 본체 아래끝(단을 넘김).
                    piece.end = row_bottom(&current, end - 1, before, self.dpi);
                }
                st.commit_inline_flow_rows_with_storage(para_idx, para, piece, start, end, storage)?;
                self.place_row_objects(st, host.at(), self.row_objects(&host, &current, (start, end), before), storage)?;
            }
            if end == total {
                break;
            }
            stuck = if end > start { 0 } else { stuck + usize::from(st.queued_record_tables.is_empty()) };
            start = end;
            opened = false;
            current.boxes.clear();
            current.own_floats.clear();
            st.owe_lines(Some(para_idx));
            st.advance_column_or_new_page_with_storage(storage)?;
            self.drain_fill_column_entry_queue_parts(st, host.paragraphs, host.composed, host.styles, host.tables);
            st.owe_lines(None);
            self.seat_rows_in_column(st, &mut current, start, before);
        }
        Ok(HostEnd::Placed(st.current_height))
    }

    /// 줄 `from` 부터 이 단에 드는 줄을 `cap` 앞까지 받는다. 받은 줄의 각주는 그 줄 아래에 놓는다. 답은 받은 끝(배타).
    fn accept_rows(
        &self,
        st: &mut TypesetState,
        plan: &InlineFlowPlan,
        (from, cap): (usize, usize),
        before: f64,
        notes: &[(usize, RecordNote)],
        next: &mut usize,
    ) -> usize {
        let mut end = from;
        while end < cap {
            let bottom = row_bottom(plan, end, before, self.dpi);
            if plan.exceeds_row_budget(bottom, st.available_height(), self.dpi) {
                break;
            }
            self.place_row_notes(st, end, bottom, notes, next);
            end += 1;
        }
        end
    }

    fn place_row_notes(&self, st: &mut TypesetState, row: usize, bottom: f64, notes: &[(usize, RecordNote)], next: &mut usize) {
        let own = notes[*next..].iter().take_while(|note| note.0 <= row).count();
        if own > 0 {
            st.queue_record_notes(notes[*next..*next + own].iter().map(|note| note.1.clone()));
            *next += own;
            st.step_record_notes_below_line(bottom);
        }
    }
}
