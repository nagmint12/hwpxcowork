//! 각주 예약의 Query와 현재/완료 쪽 반영 Command. 전역 state 캡슐화는 R5에서 연결한다.

use std::sync::Arc;

use crate::model::{control::Control, paragraph::Paragraph};
use crate::renderer::{pagination::SizedFootnoteFragment, px_to_hwpunit};
use crate::renderer::style_resolver::ResolvedStyleSet;
use crate::renderer::typeset::notes::footnotes::measure::BodyFootnoteMeasure;
use crate::renderer::typeset::{
    FootnoteFragment, FootnoteRef, FootnoteSource, TypesetEngine, TypesetState,
};

#[derive(Clone)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub(in crate::renderer::typeset) struct DeferredBodyFootnote {
    note: FootnoteRef,
    height: f64,
    continuation: Option<ColumnNoteContinuation>,
}

#[derive(Clone)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
enum ColumnNoteContinuation {
    Whole(f64),
    TextTail {
        remaining: Arc<[SizedFootnoteFragment]>,
        index: usize,
    },
    EqualWidth(Arc<[(f64, f64)]>),
}

#[derive(Clone)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub(in crate::renderer::typeset) struct ColumnNoteFit {
    pub para_index: usize,
    pub control_index: usize,
    pub whole_height: f64,
    pub same_width: bool,
    pub allow_partial: bool,
    pub text_tail: Option<Arc<[SizedFootnoteFragment]>>,
}

#[derive(Clone, Default)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub(in crate::renderer::typeset) struct ColumnBodyNotes {
    pub enabled: bool,
    fit: Option<ColumnNoteFit>,
    minimum_body_line: Option<f64>,
}

/// [hwpx-cowork] 2026-11-28 주석(G2 가벼운 지적 — 받기 규칙 한 곳): 각주 목록 받기는
/// '받은 높이 < 예산' 2차 edge — 예산 1100 에 1100 줄 거절, 1101 이면 받음).
/// 빠른 길(쪼개지지 않은 한 문단 목록·시작 0·폭 = 마지막 잰 폭 등의 조건이면
///
/// 엔진에는 '마지막 잰 폭' 기억이 없어 조건을 다 셀 수 없으므로 옮기지 않는다[unmodeled — 높이 = 예산일 때만 갈림].
pub(in crate::renderer::typeset) fn note_list_accepts(height_hu: i32, budget_hu: i32) -> bool {
    height_hu < budget_hu
}

impl TypesetState {
    pub(in crate::renderer::typeset) fn enable_each_column_body_notes(&mut self, enabled: bool) {
        self.data.column_body_notes.enabled = enabled;
    }

    pub(in crate::renderer::typeset) fn next_body_note_column_width(&self) -> Option<f64> {
        if !self.data.column_body_notes.enabled || self.data.current_column != 0 {
            return None;
        }
        let layout = self.data.current_zone_layout.as_ref().unwrap_or(&self.data.layout);
        layout.column_areas.get(1).map(|area| area.width)
    }

    pub(in crate::renderer::typeset) fn set_note_column_body_line(&mut self, height: Option<f64>) {
        if self.data.column_body_notes.enabled {
            self.data.column_body_notes.minimum_body_line = height;
        }
    }

    /// [hwpx-cowork] Hangul checks the reservation before placing a body
    /// row. A note may leave no room even after all its text was accepted.
    pub(in crate::renderer::typeset) fn body_cannot_enter_note_column(&self) -> bool {
        self.data.column_body_notes.enabled
            && self.data.current_footnote_height > 0.0
            && self.data.column_body_notes.minimum_body_line.is_some_and(|height| {
                let dpi = self.data.layout.dpi;
                px_to_hwpunit(self.data.current_height + height, dpi)
                    > px_to_hwpunit(self.available_height(), dpi)
            })
    }

    /// [hwpx-cowork] note list layout continues from the source cut, at the new
    /// lane's width. Resolve that cut once the marker line has been placed.
    pub(in crate::renderer::typeset) fn prepare_unequal_body_note_tail(
        &mut self,
        engine: &TypesetEngine,
        para_idx: usize,
        para: &Paragraph,
        styles: &ResolvedStyleSet,
        trailing_slack: f64,
    ) {
        let Some(mut fit) = self
            .data
            .column_body_notes
            .fit
            .as_ref()
            .filter(|f| f.para_index == para_idx && !f.same_width)
            .cloned()
        else {
            return;
        };
        let Some(width) = self.next_body_note_column_width() else {
            return;
        };
        if self.has_deferred_body_footnotes() {
            return;
        }
        let Some(note) = self
            .data
            .own_line_notes
            .iter()
            .find(|n| n.control_index == fit.control_index)
        else {
            return;
        };
        let guard = -trailing_slack.max(0.0);
        if self.footnote_fragment_fits_current_page(note.content_height, true, guard) {
            return;
        }
        let Some(split) = self.own_line_note_split(note, guard) else {
            return;
        };
        let Some(Control::Footnote(source)) = para.controls.get(fit.control_index) else {
            return;
        };
        let measure = BodyFootnoteMeasure { engine, styles };
        fit.text_tail = measure.configured_layout(self).measure_unequal_width_footnote_tail(
            &source.paragraphs,
            styles,
            self.footnote_area_width(),
            width,
            split.prefix.end_line,
            self.base_available_height() - self.data.footnote_separator_overhead,
        ).filter(|fragments| {
            fragments.len() == 1 || self.data.current_zone_layout.as_ref().is_none_or(|zone| {
                zone.column_areas.iter().zip(&self.data.layout.column_areas)
                    .all(|(local, page)| px_to_hwpunit(local.width - page.width, self.data.layout.dpi) == 0)
            })
        }).map(Arc::from);
        self.data.column_body_notes.fit = Some(fit);
    }

    // [hwpx-cowork] footnote check: the page driver registered this last-line marker.
    pub(in crate::renderer::typeset) fn finish_merged_note_marker(&mut self, para_idx: usize, control_index: usize) {
        self.data.line_registered_notes.insert((para_idx, control_index));
    }

    pub(in crate::renderer::typeset) fn has_deferred_body_footnotes(&self) -> bool {
        !self.data.deferred_body_footnotes.is_empty()
    }

    pub(in crate::renderer::typeset) fn defer_body_footnote_for_next_page(
        &mut self,
        note: FootnoteRef,
        height: f64,
    ) {
        self.data.deferred_body_footnotes.push_back(DeferredBodyFootnote {
            note,
            height,
            continuation: None,
        });
    }

    fn defer_own_line_body_note(
        &mut self,
        note: FootnoteRef,
        height: f64,
        lines: &[(f64, f64)],
    ) {
        let continuation = self.data.column_body_notes.fit.as_ref().and_then(|fit| {
            if self.data.current_column != 0 || !matches!(note.source,
                FootnoteSource::Body { para_index, control_index }
                    if (para_index, control_index) == (fit.para_index, fit.control_index))
            {
                return None;
            }
            if fit.same_width {
                let start = note.fragment.map_or(0, |f| f.start_line);
                let end = note.fragment.map_or(lines.len(), |f| f.end_line);
                if fit.allow_partial && lines.get(start..end).is_some_and(|rows| {
                    !rows.is_empty()
                        && rows.iter().all(|&(height, spacing)| height > 0.0 && height + spacing > 0.0)
                }) {
                    return Some(ColumnNoteContinuation::EqualWidth(lines.into()));
                }
                return Some(ColumnNoteContinuation::Whole(height));
            }
            if note.fragment.is_none() {
                Some(ColumnNoteContinuation::Whole(fit.whole_height))
            } else {
                fit.text_tail.as_ref().map(|fragments| ColumnNoteContinuation::TextTail {
                    remaining: Arc::clone(fragments),
                    index: 0,
                })
            }
        });
        // [hwpx-cowork] 2026-12-22 ups093b: 단 하나인 쪽도 이어받은 각주가 그 쪽 각주 자리보다 길면 드는 줄까지만 싣고 남은 줄을 또 다음 쪽으로
        // 넘긴다(rhwp 0.9.3 e514153e54 #9014 와 같은 규칙). 통째로 두면 글이 쪽 위 밖(음수 자리)에 그려지고 쪽이 모자란다 — 한/글 2022
        // issue9014 footnote-100-lines: 각주 100줄이 네 쪽에 걸침.
        let continuation = continuation.or_else(|| {
            (self.data.col_count == 1
                && self.data.column_body_notes.fit.is_none()
                && height > self.base_available_height()
                && !lines.is_empty()
                && lines.iter().all(|&(height, spacing)| height > 0.0 && height + spacing > 0.0))
            .then(|| ColumnNoteContinuation::EqualWidth(lines.into()))
        });
        self.data.deferred_body_footnotes.push_back(DeferredBodyFootnote {
            note,
            height,
            continuation,
        });
    }

    fn note_content_fits_lane(&self, height: f64, separator: bool) -> bool {
        let end = self.data.current_height + self.projected_footnote_fragment_height(height, separator);
        let limit = self.base_available_height() - self.data.current_zone_y_offset
            - self.data.current_bottom_fixed_exclusion;
        let dpi = self.data.layout.dpi;
        crate::renderer::px_to_hwpunit(end, dpi) <= crate::renderer::px_to_hwpunit(limit, dpi)
    }

    // True when the head has been consumed, false when it retains a tail.
    fn drain_equal_width_note_with_storage<S: crate::storage::Storage>(
        &mut self,
        storage: &S,
    ) -> Result<bool, S::Error> {
        let Some(entry) = self.data.deferred_body_footnotes.front() else {
            return Ok(false);
        };
        let Some(ColumnNoteContinuation::EqualWidth(lines)) = entry.continuation.as_ref() else {
            return Ok(false);
        };
        let separator = entry.note.fragment.map_or(true, |f| f.draw_separator);
        if self.note_content_fits_lane(entry.height, separator) {
            self.register_queued_note_with_storage(entry.note.clone(), entry.height, storage)?;
            return Ok(true);
        }
        let start = entry.note.fragment.map_or(0, |f| f.start_line);
        let end = entry.note.fragment.map_or(lines.len(), |f| f.end_line);
        let draw_number = entry.note.fragment.is_none_or(|f| f.draw_number);
        let mut height = 0.0;
        let mut advance = 0.0;
        let mut cut = start;
        for &(line, after) in &lines[start..end] {
            let candidate = advance + line;
            if !self.note_content_fits_lane(candidate, separator) {
                break;
            }
            height = candidate;
            advance = candidate + after;
            cut += 1;
        }
        if cut == start {
            // [hwpx-cowork] Hangul drops the note fit guard when both
            // the body and the note reservation are empty. The first row
            // advances the source even if it exceeds that lane's budget.
            let dpi = self.data.layout.dpi;
            if px_to_hwpunit(self.data.current_height, dpi) != 0
                || self.data.current_footnote_height != 0.0
            {
                return Ok(false);
            }
            height = lines[start].0;
            cut += 1;
        }
        let mut prefix = entry.note.clone();
        prefix.fragment = Some(plain_note_lines(start, cut, draw_number));
        let remaining_height = line_range_height(&lines[cut..end]);
        self.record_current_footnote_with_storage(prefix, storage)?;
        self.add_footnote_fragment_height(height, separator);
        if cut == end {
            self.data.deferred_body_footnotes.pop_front();
            return Ok(true);
        }
        let pending = self.data.deferred_body_footnotes.front_mut().expect("queued note");
        pending.note.fragment = Some(plain_note_lines(cut, end, false));
        pending.height = remaining_height;
        Ok(false)
    }

    fn register_queued_note_with_storage<S: crate::storage::Storage>(
        &mut self,
        note: FootnoteRef,
        height: f64,
        storage: &S,
    ) -> Result<(), S::Error> {
        let separator = note.fragment.map_or(true, |f| f.draw_separator);
        self.record_current_footnote_with_storage(note, storage)?;
        self.add_footnote_fragment_height(height, separator);
        self.data.deferred_body_footnotes.pop_front();
        Ok(())
    }

    fn drain_text_tail_with_storage<S: crate::storage::Storage>(
        &mut self,
        storage: &S,
    ) -> Result<bool, S::Error> {
        let Some(entry) = self.data.deferred_body_footnotes.front() else {
            return Ok(false);
        };
        let Some(ColumnNoteContinuation::TextTail { remaining, index }) = &entry.continuation else {
            return Ok(false);
        };
        let chunk = remaining[*index];
        let dpi = self.data.layout.dpi;
        if px_to_hwpunit(chunk.width, dpi) != px_to_hwpunit(self.footnote_area_width(), dpi)
            || !self.note_content_fits_lane(chunk.height, true)
        {
            return Ok(false);
        }
        let mut note = entry.note.clone();
        note.fragment = Some(chunk.fragment);
        let last = *index + 1 == remaining.len();
        if last {
            self.register_queued_note_with_storage(note, chunk.height, storage)?;
        } else {
            self.record_current_footnote_with_storage(note, storage)?;
            self.add_footnote_fragment_height(chunk.height, true);
            let entry = self.data.deferred_body_footnotes.front_mut().expect("queued note");
            if let Some(ColumnNoteContinuation::TextTail { index, .. }) = &mut entry.continuation {
                *index += 1;
            }
        }
        Ok(last)
    }

    /// Count unfinished fragments or equal-width rows for bounded advancement.
    pub(in crate::renderer::typeset) fn pending_column_note_steps(&self) -> Option<usize> {
        let mut queued = self.data.deferred_body_footnotes.iter().map_while(|entry| {
            match entry.continuation.as_ref()? {
                ColumnNoteContinuation::EqualWidth(lines) => {
                    Some(entry.note.fragment.map_or(lines.len(), |f| f.end_line - f.start_line))
                }
                ColumnNoteContinuation::TextTail { remaining, index } => Some(remaining.len() - index),
                ColumnNoteContinuation::Whole(_) => None,
            }
        });
        Some(queued.next()?.saturating_add(queued.fold(0usize, usize::saturating_add)))
    }

    ///
    /// takes queued body notes before its first body line. The legacy page
    /// drain still owns entries that cannot be accepted at this boundary.
    pub(in crate::renderer::typeset) fn drain_next_column_body_notes_with_storage<
        S: crate::storage::Storage,
    >(
        &mut self,
        storage: &S,
    ) -> Result<(), S::Error> {
        while let Some(entry) = self.data.deferred_body_footnotes.front() {
            let (fragment, height) = match entry.continuation.as_ref() {
                Some(ColumnNoteContinuation::EqualWidth(_)) => {
                    if self.drain_equal_width_note_with_storage(storage)? {
                        continue;
                    }
                    break;
                }
                Some(ColumnNoteContinuation::Whole(height)) => (entry.note.fragment, *height),
                Some(ColumnNoteContinuation::TextTail { .. }) => {
                    if self.drain_text_tail_with_storage(storage)? {
                        continue;
                    }
                    break;
                }
                None => break,
            };
            let separator = fragment.map_or(true, |f| f.draw_separator);
            if !self.note_content_fits_lane(height, separator) {
                break;
            }
            let mut note = entry.note.clone();
            note.fragment = fragment;
            self.register_queued_note_with_storage(note, height, storage)?;
        }
        Ok(())
    }

    /// 쪽 전환을 확정한 뒤 다음 각주 lane의 같은 조각 높이를 fit과 paint에 예약한다.
    /// 앞 쪽에 남은 본문을 각주 suffix의 쪽으로 먼저 옮기지 않는다.
    /// [hwpx-cowork] 2026-11-28 주석 K5o: 쪽 들머리의 `deferred_next_page_footnotes`(둘째 대기열) 꺼내기 — 지금
    /// `state/transition.rs:1486–1490`(`push_new_page` 안) 고리와 같은 글. `notes/queue.rs drain_note_queue` 가 부르고,
    /// transition.rs 가 이리로 바꾸는 것은 K5p(단). 그 전까지 부르는 자리 없음.
    #[allow(dead_code)]
    pub(in crate::renderer::typeset) fn drain_next_page_footnote_fragments_with_storage<
        S: crate::storage::Storage,
    >(
        &mut self,
        storage: &S,
    ) -> Result<(), S::Error> {
        for (note, height) in std::mem::take(&mut self.data.deferred_next_page_footnotes) {
            let draw_separator = note.fragment.map_or(true, |f| f.draw_separator);
            self.record_current_footnote_with_storage(note, storage)?;
            self.add_footnote_fragment_height(height, draw_separator);
        }
        Ok(())
    }

    pub(in crate::renderer::typeset) fn drain_deferred_body_footnotes(&mut self) {
        match self.drain_deferred_body_footnotes_with_storage(&crate::storage::Unbounded) {
            Ok(value) => value,
            Err(never) => match never {},
        }
    }

    pub(in crate::renderer::typeset) fn drain_deferred_body_footnotes_with_storage<
        S: crate::storage::Storage,
    >(
        &mut self,
        storage: &S,
    ) -> Result<(), S::Error> {
        while let Some(entry) = self.data.deferred_body_footnotes.front() {
            let consumed = match entry.continuation.as_ref() {
                Some(ColumnNoteContinuation::EqualWidth(_)) => {
                    self.drain_equal_width_note_with_storage(storage)?
                }
                Some(ColumnNoteContinuation::TextTail { .. }) => {
                    self.drain_text_tail_with_storage(storage)?
                }
                _ => {
                    self.register_queued_note_with_storage(entry.note.clone(), entry.height, storage)?;
                    true
                }
            };
            if !consumed {
                break;
            }
        }
        Ok(())
    }

    /// 각주 높이 추가
    pub(in crate::renderer::typeset) fn add_footnote_height(&mut self, height: f64) {
        self.add_footnote_fragment_height(height, true);
    }

    /// 각주 조각 높이 추가. 물리 쪽의 구분선은 표시 플래그에 따라 한 번만 예약한다.
    pub(in crate::renderer::typeset) fn add_footnote_fragment_height(
        &mut self,
        height: f64,
        draw_separator: bool,
    ) {
        if self.add_scoped_footnote_height(height, draw_separator) {
            return;
        }
        // [#2097 진단] 각주 예약 시점 — 동작 불변.
        if std::env::var("RHWP_DIAG_FN").is_ok() {
            eprintln!(
                "DIAG_FN add h={:.1} cur_total={:.1} page={} cur_h={:.1} first={}",
                height,
                self.data.current_footnote_height,
                self.data.pages.len() + 1,
                self.data.current_height,
                self.data.is_first_footnote_on_page
            );
        }
        if self.data.is_first_footnote_on_page {
            if draw_separator {
                self.data.current_footnote_height += self.data.footnote_separator_overhead;
                self.data.current_page_has_footnote_separator = true;
            }
            self.data.is_first_footnote_on_page = false;
        } else {
            // 번호 없는 tail이 page의 첫 각주였고, 뒤의 일반 note가 처음으로
            // separator를 요구하는 경우다. layout은 footnote 전체 중 하나라도
            // draw_separator이면 선을 그리므로, reservation도 같은 시점에 한 번
            // 보충해야 본문/FootnoteArea 충돌이 생기지 않는다.
            if draw_separator && !self.data.current_page_has_footnote_separator {
                self.data.current_footnote_height += self.data.footnote_separator_overhead;
                self.data.current_page_has_footnote_separator = true;
            }
            self.data.current_footnote_height += self.data.footnote_between_notes_margin;
        }
        self.data.current_footnote_height += height;
        self.sync_current_page_footnote_area();
    }

    /// 하나의 각주 fragment를 현재 page에 더했을 때의 높이.
    ///
    /// 일반 note와 달리 continuation tail은 separator 없이 시작할 수 있으므로,
    /// queue fit 판정은 `projected_footnote_height`의 "첫 note면 separator" 가정이
    /// 아니라 실제 fragment flag를 사용해야 한다.
    pub(in crate::renderer::typeset) fn projected_footnote_fragment_height(
        &self,
        content_height: f64,
        draw_separator: bool,
    ) -> f64 {
        self.data.current_footnote_height
            + if self.data.is_first_footnote_on_page {
                0.0
            } else {
                self.data.footnote_between_notes_margin
            }
            + if draw_separator && !self.data.current_page_has_footnote_separator {
                self.data.footnote_separator_overhead
            } else {
                0.0
            }
            + content_height
    }

    /// 현재 page의 body/각주 lane에 새 각주 fragment가 들어가는지 판정한다.
    ///
    /// `overlap_guard`는 table fragment처럼 pagination의 flow origin과 실제 paint
    /// 하단이 어긋날 수 있는 경로에서만 사용한다. 후보 식별과 fit을 분리해 caller가
    /// 현재 page에 각주를 추가해도 되는지를 같은 식으로 판정하게 한다.
    pub(in crate::renderer::typeset) fn footnote_fragment_fits_current_page(
        &self,
        content_height: f64,
        draw_separator: bool,
        overlap_guard: f64,
    ) -> bool {
        self.footnote_fragment_fits_body_bottom(
            content_height,
            draw_separator,
            false,
            self.data.current_height + overlap_guard,
            true,
        )
    }

    /// [hwpx-cowork] 본문이 `body_bottom`(쪽 본문 위에서 잰 높이)까지 찼을 때 새 각주 조각이 들어가는가 —
    /// 문단 줄을 놓기 전에 표시 줄 아래 각주 자리를 미리 재는 데 쓴다(판정식은 위와 같다).
    /// `reclaim_footer_band` 가 거짓이면 빈 꼬리말 밴드 회수를 빼고 그리는 자리 그대로 잰다 —
    /// 각주 영역은 본문 영역 바닥에서 위로 그려지므로(`update_footnote_area`) 각주를 몇 줄 이 쪽에
    /// 둘지는 이 값으로 정한다(한/글 2022 회귀 F: 꼬리말 없는 쪽도 각주 끝 줄이 본문 바닥에 닿는다).
    pub(in crate::renderer::typeset) fn footnote_fragment_fits_body_bottom(
        &self,
        content_height: f64,
        draw_separator: bool,
        _reserve_safety_margin: bool,
        body_bottom: f64,
        _reclaim_footer_band: bool,
    ) -> bool {
        let projected = self.projected_footnote_fragment_height(content_height, draw_separator);
        // [hwpx-cowork] 2026-11-28 주석: 각주 목록 받기는 '받은 높이 < 예산'(예산 = 본문 높이 −
        // 쓴 높이 − (사이 몫 + 영역)) — HU 정수 엄격 비교(, 2차 edge: 예산 1100 에
        // 1100 줄 거절). 옛 `≤ + 0.5px` 여유는 조각 1 전에는 구분선 굵기 0.5px 예약과 서로 지워져 '≤'로
        // 돌았고, 굵기를 지운 뒤 37.5HU 넘게 받게 됐다(note_refill2 13516 — 각주 1 이 2·3쪽으로 쪼개짐).
        let dpi = self.data.layout.dpi;
        let base_hu = px_to_hwpunit(
            (self.base_available_height() - self.data.current_zone_y_offset - self.data.current_bottom_fixed_exclusion)
                .max(0.0),
            dpi,
        );
        let projected_hu = px_to_hwpunit(projected.max(0.0), dpi);
        projected_hu <= base_hu && note_list_accepts(px_to_hwpunit(body_bottom, dpi) + projected_hu, base_hu)
    }

    /// [hwpx-cowork] 지금 쪽에 각주가 자리를 잡았는가(미주 시작 쪽 판정용).
    pub(in crate::renderer::typeset) fn current_page_has_footnotes(&self) -> bool {
        self.data.current_footnote_height > 0.0
    }

    pub(in crate::renderer::typeset) fn reserve_painted_footnote_area(&mut self, height: f64) {
        self.data.current_footnote_height = height;
        self.data.current_footnote_body_bottom_reserved = true;
        self.sync_current_page_footnote_area();
    }

    /// 조회와 확정이 같은 구분선·각주 사이 간격을 예약한다.
    fn completed_page_note_added_height(
        &self,
        page_idx: usize,
        content_height: f64,
    ) -> Option<f64> {
        let page = self.data.pages.get(page_idx)?;
        let has_separator = page.footnotes.iter().any(|note| {
            note.fragment
                .map(|fragment| fragment.draw_separator)
                .unwrap_or(true)
        });
        Some(
            content_height
                + if has_separator {
                    0.0
                } else {
                    self.data.footnote_separator_overhead
                }
                + if page.footnotes.is_empty() {
                    0.0
                } else {
                    self.data.footnote_between_notes_margin
                },
        )
    }

    /// 완료된 표시 쪽의 마지막 본문 조각과 새 각주가 같은 물리 예산에 들어야 한다.
    /// 저장 좌표나 줄간격을 다시 추측하지 않고 수용한 조각의 확정 점유 끝을 쓴다.
    pub(in crate::renderer::typeset) fn completed_body_fragment_note_fits(
        &self,
        page_idx: usize,
        col_idx: usize,
        para_idx: usize,
        content_height: f64,
    ) -> bool {
        let Some(page) = self.data.pages.get(page_idx) else {
            return false;
        };
        let Some(column) = page.column_contents.get(col_idx) else {
            return false;
        };
        let Some(crate::renderer::pagination::PageItem::PartialParagraph {
            para_index,
            end_line,
            ..
        }) = column.items.last()
        else {
            return false;
        };
        if *para_index != para_idx {
            return false;
        }
        let Some(bottom) = self
            .data
            .paragraph_fragment_content_bottoms
            .get(&(*para_index, *end_line))
        else {
            return false;
        };
        let Some(added) = self.completed_page_note_added_height(page_idx, content_height) else {
            return false;
        };
        let projected = page.layout.footnote_area.height.max(0.0) + added;
        // [hwpx-cowork] 2026-11-28 주석: 위 `footnote_fragment_fits_body_bottom` 과 같은 HU 엄격 비교.
        let dpi = self.data.layout.dpi;
        note_list_accepts(
            px_to_hwpunit(bottom.content_bottom + column.zone_y_offset, dpi) + px_to_hwpunit(projected, dpi),
            px_to_hwpunit(page.layout.body_area.height, dpi),
        )
    }

    /// 분할 문단의 표시가 든 완료 쪽에 통째 각주를 소급 등록한다.
    /// 소유·공존 가능 여부는 호출자가 입증하고 이 명령은 같은 예약량을 확정한다.
    pub(in crate::renderer::typeset) fn add_footnote_to_completed_page(
        &mut self,
        page_idx: usize,
        number: u16,
        source: FootnoteSource,
        content_height: f64,
    ) -> bool {
        let Some(added_height) = self.completed_page_note_added_height(page_idx, content_height)
        else {
            return false;
        };
        let Some(page) = self.data.pages.get_mut(page_idx) else {
            return false;
        };
        let existing_height = page.layout.footnote_area.height.max(0.0);
        page.footnotes.push(FootnoteRef {
            column_index: 0,
            number,
            source,
            fragment: None,
        });
        page.layout
            .update_footnote_area(existing_height + added_height);
        true
    }

    /// 이미 완료된 page에 두 줄 native HWP5 각주의 첫 fragment를 소급 등록한다.
    pub(in crate::renderer::typeset) fn add_footnote_fragment_to_completed_page(
        &mut self,
        page_idx: usize,
        number: u16,
        source: FootnoteSource,
        fragment: FootnoteFragment,
        content_height: f64,
    ) -> bool {
        let data = &mut *self.data;
        let Some(page) = data.pages.get_mut(page_idx) else {
            return false;
        };
        let first = page.footnotes.is_empty();
        let has_separator = page.footnotes.iter().any(|footnote| {
            footnote
                .fragment
                .map(|existing| existing.draw_separator)
                .unwrap_or(true)
        });
        let existing_height = page.layout.footnote_area.height.max(0.0);
        page.footnotes.push(FootnoteRef {
            column_index: 0,
            number,
            source,
            fragment: Some(fragment),
        });
        let added_height = content_height
            + if fragment.draw_separator && !has_separator {
                data.footnote_separator_overhead
            } else {
                0.0
            }
            + if !first {
                data.footnote_between_notes_margin
            } else {
                0.0
            };
        page.layout
            .update_footnote_area(existing_height + added_height);
        true
    }

    pub(in crate::renderer::typeset) fn projected_footnote_height(
        &self,
        note_content_height: f64,
        note_count: usize,
    ) -> f64 {
        self.projected_footnote_height_in_frame(note_content_height, note_count, false)
    }

    /// [hwpx-cowork] 2026-12-08 표 자리·나눔 예산이 빼는 각주 몫.
    /// 개체 크기·자리는 문단 기준 본문 제한 1(fW=1) 개체만 들어감을 재고, 본문 제한 0 개체는 재지 않는다 — 이 쪽에
    /// 이미 잡힌 본문 각주 영역은 fW=0 표의 예산에 들지 않는다. 표 안 각주(그 표가 새로 더하는 몫)는 그대로 센다.
    /// 한/글 2022 실측(fl_note · fl_geom g10): 앞 문단 6줄 각주 뒤 나뉘는 표 — fW=0 첫 조각 61454 HU(본문 바닥 65520 까지,
    /// 각주 영역과 겹침), fW=1 첫 조각 50000 HU(각주 위). 들어가는 표 4000 이 각주 영역에 걸리면 fW=0 은 통째(4000),
    /// fW=1 은 각주 경계에서 나뉨(3497). host 첫 줄의 각주는 표 첫 조각 뒤에 등록되므로 두 경우 모두 예산에 없다.
    pub(in crate::renderer::typeset) fn projected_object_footnote_height(
        &self,
        common: &crate::model::shape::CommonObjAttr,
        note_content_height: f64,
        note_count: usize,
    ) -> f64 {
        if crate::renderer::float_placement::is_para_topbottom_float(common) && !common.flow_with_text {
            self.projected_fresh_footnote_height(note_content_height, note_count)
        } else {
            self.projected_footnote_height(note_content_height, note_count)
        }
    }

    /// 새 쪽의 각주 영역에는 앞 쪽의 본문 각주와 구분선을 이어 붙이지 않는다.
    pub(in crate::renderer::typeset) fn projected_fresh_footnote_height(
        &self,
        note_content_height: f64,
        note_count: usize,
    ) -> f64 {
        self.projected_footnote_height_in_frame(note_content_height, note_count, true)
    }

    fn projected_footnote_height_in_frame(
        &self,
        note_content_height: f64,
        note_count: usize,
        fresh: bool,
    ) -> f64 {
        if let Some(height) =
            self.projected_scoped_footnote_height(note_content_height, note_count, fresh)
        {
            return height;
        }
        let current_height = if fresh {
            0.0
        } else {
            self.data.current_footnote_height
        };
        if note_count == 0 {
            return current_height;
        }
        let separator = if !fresh && self.data.current_page_has_footnote_separator {
            0.0
        } else {
            self.data.footnote_separator_overhead
        };
        let between_count = if fresh || self.data.is_first_footnote_on_page {
            note_count.saturating_sub(1)
        } else {
            note_count
        };
        current_height
            + separator
            + self.data.footnote_between_notes_margin * between_count as f64
            + note_content_height
    }

    pub(in crate::renderer::typeset) fn sync_current_page_footnote_area(&mut self) {
        let data = &mut *self.data;
        if data.current_footnote_height <= 0.0 {
            return;
        }
        if let Some(page) = data.pages.last_mut() {
            page.layout
                .update_footnote_area(data.current_footnote_height);
        }
    }

    pub(in crate::renderer::typeset) fn replace_own_line_notes(
        &mut self,
        notes: Vec<crate::renderer::typeset::OwnLineNote>,
        column_fit: Option<ColumnNoteFit>,
    ) {
        self.data.own_line_notes = notes;
        self.data.column_body_notes.fit = column_fit;
    }

    /// 이미 등록한 각주 위에 `notes` 를 차례로 더했을 때 본문 가용 높이가 줄어드는 양.
    /// 실제 예약(`add_footnote_fragment_height`)과 같은 구분선·각주 사이 간격을 쓴다.
    pub(in crate::renderer::typeset) fn own_line_note_cost<'a>(
        &self,
        notes: impl Iterator<Item = &'a crate::renderer::typeset::OwnLineNote>,
    ) -> f64 {
        let (sum, count) = notes.fold((0.0, 0usize), |(sum, count), note| {
            (sum + note.content_height, count + 1)
        });
        if count == 0 {
            return 0.0;
        }
        let current = self.data.current_footnote_height;
        let projected = self.projected_footnote_height(sum, count);
        let penalty = |height: f64| height.max(0.0);
        (penalty(projected) - penalty(current)).max(0.0)
    }

    /// 참조 줄 순서대로 본문 각주가 이 쪽에 어떻게 놓일지 정하고, 참조 줄마다 그 줄까지의
    /// 각주가 본문에서 빼는 높이를 돌려준다(`notes` 는 줄 순서, `space_after_line` 은 그 줄
    /// 아래끝 뒤에 남는 본문 공간).
    ///
    /// 한/글은 줄을 놓을 때마다 그 줄의 각주를 등록한다. 각주가 다 들어가면 뒤 줄은 그 위에
    /// 들어가야 한다. 다 들어가지 않으면 그 줄 뒤 공간에 들어가는 가장 긴 앞 조각(저장 각주
    /// 사다리의 나눔 또는 줄 단위)만 이 쪽에 남고, 뒤 줄은 그 앞 조각 위에 남는 공간을 쓴다
    /// — 글자 줄만 있는 각주는 앞 조각이 남은 공간을 거의 다 채우지만, 나눌 수 없는 표 줄이
    /// 걸리면 앞 조각이 짧아 뒤 본문이 이어진다(i838 90쪽 각주 273). 한 줄도 들어가지 않으면
    /// 각주는 통째로 다음 쪽에서 시작한다. 어느 쪽이든 뒤 번호 각주는 다음 쪽으로 따라간다.
    pub(in crate::renderer::typeset) fn own_line_note_levels(
        &self,
        notes: &[crate::renderer::typeset::OwnLineNote],
        space_after_line: impl Fn(usize) -> f64,
    ) -> Vec<OwnLineNoteLevel> {
        let mut levels: Vec<OwnLineNoteLevel> = Vec::new();
        let mut placed: Vec<crate::renderer::typeset::OwnLineNote> = Vec::new();
        let mut deferred = self.has_deferred_body_footnotes();
        for note in notes {
            if !deferred {
                let space = space_after_line(note.line) + 0.5;
                let with = |content_height: f64| {
                    let mut probe = note.clone();
                    probe.content_height = content_height;
                    self.own_line_note_cost(placed.iter().chain(std::iter::once(&probe)))
                };
                if with(note.content_height) <= space {
                    placed.push(note.clone());
                } else {
                    let prefix = note
                        .stored_split
                        .map(|split| split.prefix_height)
                        .filter(|&height| with(height) <= space)
                        .or_else(|| {
                            (1..note.lines.len())
                                .rev()
                                .map(|end| own_line_note_fragment_height(note, 0, end))
                                .find(|&height| with(height) <= space)
                        });
                    if let Some(height) = prefix {
                        let mut probe = note.clone();
                        probe.content_height = height;
                        placed.push(probe);
                    }
                    deferred = true;
                }
            }
            let cost = self.own_line_note_cost(placed.iter());
            match levels.last_mut() {
                Some(level) if level.line == note.line => level.cost = cost,
                _ => levels.push(OwnLineNoteLevel {
                    line: note.line,
                    cost,
                }),
            }
        }
        levels
    }

    /// 확정한 본문 조각의 줄이 참조한 각주를 그 조각의 쪽에 등록한다.
    /// 남은 본문 아래에 각주가 들어가지 않으면 다음 쪽 각주 영역으로 넘긴다
    /// (한/글은 넘친 각주를 다음 쪽에 이어 싣는다).
    pub(in crate::renderer::typeset) fn register_own_line_notes_with_storage<
        S: crate::storage::Storage,
    >(
        &mut self,
        para_idx: usize,
        lines: std::ops::Range<usize>,
        trailing_slack: f64,
        storage: &S,
    ) -> Result<(), S::Error> {
        // 각주 영역은 본문 마지막 줄의 아래끝까지 올라올 수 있다. 그 줄 뒤
        // 줄간격·문단 뒤 간격은 본문과 각주가 함께 쓰는 빈 공간이다.
        let guard = -trailing_slack.max(0.0);
        let notes: Vec<_> = self
            .data
            .own_line_notes
            .iter()
            .filter(|note| {
                note.para_index == para_idx
                    && lines.contains(&note.line)
                    && !self
                        .data
                        .line_registered_notes
                        .contains(&(para_idx, note.control_index))
            })
            .cloned()
            .collect();
        for note in notes {
            if std::env::var_os("RHWP_DIAG_OWN_NOTES").is_some() {
                eprintln!(
                    "DIAG_OWN_NOTE_REG pi={para_idx} lines={lines:?} note_line={} number={} h={:.1} page={} cur_h={:.1} nlines={} stored={:?} deferred={}",
                    note.line, note.number, note.content_height, self.data.pages.len(), self.data.current_height,
                    note.lines.len(), note.stored_split.map(|s| (s.prefix.end_line, s.prefix_height)), self.has_deferred_body_footnotes()
                );
            }
            let source = FootnoteSource::Body {
                para_index: para_idx,
                control_index: note.control_index,
            };
            let whole = FootnoteRef {
                column_index: 0,
                number: note.number,
                source: source.clone(),
                fragment: None,
            };
            if self.has_deferred_body_footnotes() {
                // 앞 번호가 이월되면 뒤 번호도 그 뒤를 잇는다.
                self.defer_own_line_body_note(whole, note.content_height, &note.lines);
            } else if self.footnote_fragment_fits_current_page(note.content_height, true, guard) {
                self.record_current_footnote_with_storage(whole, storage)?;
                self.add_footnote_fragment_height(note.content_height, true);
            } else if let Some(split) = self.own_line_note_split(&note, guard) {
                self.record_current_footnote_with_storage(
                    FootnoteRef {
                        column_index: 0,
                        number: note.number,
                        source: source.clone(),
                        fragment: Some(split.prefix),
                    },
                    storage,
                )?;
                self.add_footnote_fragment_height(split.prefix_height, split.prefix.draw_separator);
                self.defer_own_line_body_note(
                    FootnoteRef {
                        column_index: 0,
                        number: note.number,
                        source,
                        fragment: Some(split.suffix),
                    },
                    split.suffix_height,
                    &note.lines,
                );
            } else {
                self.defer_own_line_body_note(whole, note.content_height, &note.lines);
            }
            self.data
                .line_registered_notes
                .insert((para_idx, note.control_index));
        }
        Ok(())
    }

    /// 현재 쪽에 다 들어가지 않는 각주의 앞 조각. 저장 각주 사다리의 나눔이 들어가면
    /// 그것을, 아니면 남은 공간에 들어가는 가장 많은 줄을 앞 조각으로 쓴다.
    fn own_line_note_split(
        &self,
        note: &crate::renderer::typeset::OwnLineNote,
        guard: f64,
    ) -> Option<crate::renderer::typeset::notes::footnotes::boundary::NativeHwp5FootnoteFragmentSplit>
    {
        let fits = |height: f64| self.footnote_fragment_fits_current_page(height, true, guard);
        if let Some(split) = note.stored_split.filter(|split| fits(split.prefix_height)) {
            return Some(split);
        }
        let line_count = note.lines.len();
        let fragment_height =
            |start: usize, end: usize| own_line_note_fragment_height(note, start, end);
        let split_line = (1..line_count)
            .rev()
            .find(|&end| fits(fragment_height(0, end)))?;
        Some(
            crate::renderer::typeset::notes::footnotes::boundary::NativeHwp5FootnoteFragmentSplit {
                prefix: crate::renderer::pagination::FootnoteFragment {
                    start_line: 0,
                    end_line: split_line,
                    draw_separator: true,
                    draw_number: true,
                    // [hwpx-cowork] This line-only split does not move or cut floats.
                    defer_floats_from: None,
                    carry_floats_from: None,
                    float_cut: None,
                },
                prefix_height: fragment_height(0, split_line),
                suffix: crate::renderer::pagination::FootnoteFragment {
                    start_line: split_line,
                    end_line: line_count,
                    draw_separator: true,
                    draw_number: false,
                    // [hwpx-cowork] This line-only split does not move or cut floats.
                    defer_floats_from: None,
                    carry_floats_from: None,
                    float_cut: None,
                },
                suffix_height: fragment_height(split_line, line_count),
                force_next_page: false,
            },
        )
    }
}

fn plain_note_lines(start_line: usize, end_line: usize, draw_number: bool) -> FootnoteFragment {
    FootnoteFragment {
        start_line,
        end_line,
        draw_separator: true,
        draw_number,
        defer_floats_from: None,
        carry_floats_from: None,
        float_cut: None,
    }
}

fn line_range_height(lines: &[(f64, f64)]) -> f64 {
    let Some(((last, _), before)) = lines.split_last() else {
        return 0.0;
    };
    before.iter().map(|(height, spacing)| height + spacing).sum::<f64>() + last
}

/// 참조 줄 하나까지의 본문 각주가 이 쪽 본문에서 빼는 높이.
#[derive(Debug, Clone, Copy)]
pub(in crate::renderer::typeset) struct OwnLineNoteLevel {
    pub line: usize,
    /// 이 줄까지 이 쪽에 놓이는 각주(다 들어가지 않는 각주는 앞 조각)가 본문에서 빼는 높이.
    pub cost: f64,
}

/// 각주 줄 `start..end` 조각의 높이 — 마지막 줄 뒤 줄간격은 넣지 않는다.
fn own_line_note_fragment_height(
    note: &crate::renderer::typeset::OwnLineNote,
    start: usize,
    end: usize,
) -> f64 {
    note.lines[start..end]
        .iter()
        .enumerate()
        .map(|(index, (height, spacing))| {
            height
                + if start + index + 1 < end {
                    *spacing
                } else {
                    0.0
                }
        })
        .sum()
}
