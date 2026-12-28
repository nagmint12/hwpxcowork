//! [hwpx-cowork] 2026-12-24 새 길 표의 칸 안 각주가 자리를 기다리는 대기열(9b).
//!
//! 한/글 2022 는 칸 안 각주를 '표가 달린 본문 줄'의 것으로 한꺼번에 모아, 그 줄이 놓인 쪽부터 자리가 되는 대로 놓는다(실측
//! `n02_anchor`). 빈 앵커 줄은 표 첫 조각의 쪽에 있고, 글이 든 줄은 나뉜 표에 밀려 마지막 조각의 쪽으로, 표만 넘긴 줄은 앞 쪽에 있다.
//! 차례는 이렇다: 쪽마다 **이어지는 표 조각이 먼저** 단 전체를 받고(`q17` a: 둘째·셋째 쪽도 A 65,761), 각주는 그 아래 남은 자리를 줄 단위로 채우고,
//! 남은 줄은 또 다음 쪽으로 간다. 그래서 다음 쪽 각주의 다른 두 대기열(쪽을 열자마자 통째로 예약한다)과 따로 둔다.
use super::TypesetState;
use crate::renderer::pagination::FootnoteRef;
use crate::renderer::typeset::notes::record_cells::{place_note, NoteText};
use std::sync::Arc;

/// 아직 다 놓이지 않은 각주 하나.
#[derive(Debug, Clone)]
pub(in crate::renderer::typeset) struct RecordNote {
    /// `fragment` = 남은 줄. `None` 이면 한 줄도 놓이지 않았다.
    pub full: FootnoteRef,
    /// 남은 줄의 높이(px, 구분선 뺌).
    pub height: f64,
    pub text: Arc<NoteText>,
}

/// 문단을 물릴 때 함께 거둘 각주의 자리(`record_queue::RecordMark`). 문단의 표를 놓기 바로 앞에 적는다.
#[derive(Clone)]
pub(in crate::renderer::typeset) struct NoteMark {
    waiting: Vec<RecordNote>,
    /// 이 쪽에 놓인 각주 수와 각주 영역.
    placed: usize,
    area: Option<crate::renderer::page_layout::LayoutRect>,
    reserved: (f64, bool, bool),
    frames: Vec<crate::renderer::footnote_frames::Reservation>,
    /// 이미 등록된 이 문단의 각주 부호.
    registered: Vec<usize>,
}

impl TypesetState {
    /// [hwpx-cowork] 2026-12-25 문단을 물리면 그 문단이 이 쪽에 놓거나 기다리게 한 각주도 거둔다. 남기면 문단은 다음 쪽인데 각주만 앞 쪽에 있거나, 다음
    /// 쪽에서 다시 모을 때 '이미 등록됨'으로 보여 사라진다.
    pub(in crate::renderer::typeset) fn note_mark(&self, para_index: usize, controls: usize) -> NoteMark {
        let data = &*self.data;
        let page = data.pages.last();
        NoteMark {
            waiting: data.record_notes.clone(),
            placed: page.map_or(0, |page| page.footnotes.len()),
            area: page.map(|page| page.layout.footnote_area),
            reserved: (data.current_footnote_height, data.is_first_footnote_on_page, data.current_page_has_footnote_separator),
            frames: data.footnote_frames.clone(),
            registered: (0..controls).filter(|control| data.line_registered_notes.contains(&(para_index, *control))).collect(),
        }
    }

    pub(in crate::renderer::typeset) fn recover_notes(&mut self, para_index: usize, mark: NoteMark) {
        let data = &mut *self.data;
        data.record_notes = mark.waiting;
        if let (Some(page), Some(area)) = (data.pages.last_mut(), mark.area) {
            page.footnotes.truncate(mark.placed);
            page.layout.footnote_area = area;
        }
        (data.current_footnote_height, data.is_first_footnote_on_page, data.current_page_has_footnote_separator) = mark.reserved;
        data.footnote_frames = mark.frames;
        data.line_registered_notes.retain(|(para, control)| *para != para_index || mark.registered.contains(control));
    }

    pub(in crate::renderer::typeset) fn has_record_notes(&self) -> bool {
        !self.data.record_notes.is_empty()
    }

    /// 기다리는 각주의 수와 첫 각주의 남은 조각 — 쪽을 넘겨 줄었는지 견준다.
    pub(in crate::renderer::typeset) fn record_notes_left(&self) -> Option<(usize, Option<crate::renderer::pagination::FootnoteFragment>)> {
        self.data.record_notes.first().map(|note| (self.data.record_notes.len(), note.full.fragment))
    }

    pub(in crate::renderer::typeset) fn queue_record_notes(&mut self, notes: impl IntoIterator<Item = RecordNote>) {
        self.data.record_notes.extend(notes);
    }

    /// 본문 (문단, 부호) 표·글상자 안의 각주가 이미 어느 쪽에 있거나 기다리고 있는가.
    pub(in crate::renderer::typeset) fn knows_cell_notes(&self, at: (usize, usize)) -> bool {
        use crate::renderer::pagination::FootnoteSource::{NestedTableCell, ShapeTextBox, TableCell};
        let own = |note: &FootnoteRef| match &note.source {
            TableCell { para_index, table_control_index, .. } | NestedTableCell { para_index, table_control_index, .. } => {
                (*para_index, *table_control_index) == at
            }
            ShapeTextBox { para_index, shape_control_index, .. } => (*para_index, *shape_control_index) == at,
            _ => false,
        };
        self.data.record_notes.iter().any(|note| own(&note.full)) || self.data.pages.iter().rev().any(|page| page.footnotes.iter().any(own))
    }

    /// 이 단에 놓은 것 아래로 기다리는 각주를 놓는다. 표를 다 놓은 뒤(또는 표가 남은 채 쪽을 닫기 직전)에 부른다.
    pub(in crate::renderer::typeset) fn step_record_notes(&mut self) {
        self.step_record_notes_below_line(self.data.current_height);
    }

    /// 줄 아래끝(`line`)과 이 단에 놓인 표 조각 아래로.
    pub(in crate::renderer::typeset) fn step_record_notes_below_line(&mut self, line: f64) {
        let body_notes = self.data.body_notes_below_tables == Some(self.data.pages.len());
        if self.data.record_notes.is_empty() && !body_notes || self.data.record_piece_first {
            return;
        }
        let pieces = self.data.table_pieces.values().map(|piece| {
            crate::renderer::hwpunit_to_px(piece.note_floor.map_or(piece.flow_after, |floor| floor.max(piece.flow_after)), self.data.layout.dpi)
        });
        let bottom = pieces.fold(line, f64::max);
        self.step_record_notes_below(bottom);
        if body_notes && self.data.record_notes.is_empty() {
            self.place_body_notes_below_tables(bottom);
        }
    }

    /// [hwpx-cowork] 2026-12-26 앞 쪽에서 이어진 각주가 이 단을 다 채웠을 수 있는가 — 그런 단에는 본문 줄이 없다(시험지 `f04_cell150`). 글자처럼 표만 켠 판의 쪽 나눔은 그대로 둔다.
    pub(in crate::renderer::typeset) fn notes_may_fill_the_column(&self) -> bool {
        self.data.current_footnote_height > 0.0
    }

    /// [hwpx-cowork] 2026-12-25 쪽을 열 때 넘어온 본문 각주를 미루는가. 다음 단 맨 위를 기다리는 새 길 표가 있으면 그 표가 먼저 단을 받고, 각주는 그 아래 남은 자리를 줄 단위로 채운다 —
    /// 칸 안 각주와 같은 차례다(한/글 2022 시험지 `e09_note`: 넘어온 표 아래 넉 줄, 나머지 다섯 줄은 그다음 쪽). 각주가 자리를 먼저 잡으면 표를 덮는다. 앞 번호인 칸 안 각주가 이 쪽에도 다
    /// 실리지 않았으면 그 뒤다.
    pub(super) fn body_notes_wait_for_tables(&mut self) -> bool {
        let wait = self.data.col_count == 1 && (self.data.record_piece_first || self.has_queued_table_continuations() || self.has_record_notes());
        if wait && (self.has_deferred_body_footnotes() || !self.data.deferred_next_page_footnotes.is_empty()) {
            self.data.body_notes_below_tables = Some(self.data.pages.len());
        }
        wait
    }

    /// `bottom`(단 위끝 기준 px) 아래 남은 자리에 들어가는 줄까지 차례대로 놓는다. 앞 각주가 남으면 뒤 번호는 그 뒤에 선다.
    pub(in crate::renderer::typeset) fn step_record_notes_below(&mut self, bottom: f64) {
        while !self.data.record_notes.is_empty() {
            let note = self.data.record_notes.remove(0);
            if let Some(rest) = place_note(self, note, bottom) {
                self.data.record_notes.insert(0, rest);
                break;
            }
        }
    }

    /// 새 쪽에 들어선 때. 이어질 조각이 있으면 조각이 먼저다 — 그 조각을 놓은 자리가 [`Self::step_record_notes`] 를 부른다.
    pub(super) fn enter_page_with_record_notes(&mut self) {
        if !self.data.record_piece_first && !self.has_queued_table_continuations() {
            self.step_record_notes_below(self.data.current_height);
            // [hwpx-cowork] 2026-12-25 칸 안 각주가 이 쪽에서 끝났으면 그 뒤를 기다리던 본문 각주를 잇는다.
            if self.data.record_notes.is_empty() && self.data.body_notes_below_tables == Some(self.data.pages.len()) {
                self.place_body_notes_below_tables(self.data.current_height);
            }
        }
    }

    /// 남은 조각이 있는 표가 쪽을 닫고 다음 단으로 간다. 조각은 대기열이 아니라 부르는 쪽이 들고 있다.
    #[track_caller]
    pub(in crate::renderer::typeset) fn advance_past_record_piece<S: crate::storage::Storage>(&mut self, storage: &S) -> Result<(), S::Error> {
        self.step_record_notes();
        let outer = std::mem::replace(&mut self.data.record_piece_first, true);
        let done = self.advance_column_or_new_page_with_storage(storage);
        self.data.record_piece_first = outer;
        done
    }

    /// 본문이 끝났는데 남은 각주는 쪽을 더 열어 모두 놓는다(쪽마다 적어도 한 줄).
    pub(in crate::renderer::typeset) fn finish_record_notes<S: crate::storage::Storage>(&mut self, storage: &S) -> Result<(), S::Error> {
        while let Some(before) = self.record_notes_left() {
            self.next_page_with_storage(storage)?;
            if self.record_notes_left() == Some(before) {
                // 쪽 맨 위를 다른 것이 다 차지했다. 글을 잃지 않게 자리를 보지 않고 둔다.
                let note = self.data.record_notes.remove(0);
                let separator = note.full.fragment.is_none_or(|part| part.draw_separator);
                self.record_current_footnote(note.full);
                self.add_footnote_fragment_height(note.height, separator);
            }
        }
        Ok(())
    }
}
