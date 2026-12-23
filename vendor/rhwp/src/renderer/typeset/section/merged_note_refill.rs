//!
//! 규칙과 근거는. 판단은 HU 정수.
use std::sync::Arc;

use crate::model::{control::Control, footnote::FootnotePlacement};
use crate::renderer::{
    layout_trace_log as trace,
    pagination::{FootnoteFragment, FootnoteRef, FootnoteSource, PageItem},
    px_to_hwpunit,
    typeset::notes::footnotes::measure::BodyFootnoteMeasure,
};

use super::{hwpunit_to_px, ReflowSnapshot, SectionTypesetInput, TypesetEngine, TypesetState};

/// [hwpx-cowork] 2026-11-27 주석·: 남은 높이·줄인 예산의 문턱(주석 높이 다시 재기).
const MIN_SPARE_HU: i32 = 1000;
/// [hwpx-cowork] 2026-11-27 주석: 다시 채울 때마다 줄이는 몫.
const REFILL_STEP_HU: i32 = 1000;

#[derive(Clone, Default)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub(super) struct MergedNoteRefill {
    pub(super) enabled: bool,
    start: Option<(usize, Arc<ReflowSnapshot>)>,
    retry: Option<Retry>,
    deferred_from_page: Option<usize>,
    /// [hwpx-cowork] 2026-11-27 주석 경계 에서 지움): 사본 쪽을 떠난 표지(쪽, 문단) — 줄 단위 등록 길로 한 번.
    line_path: Option<(usize, usize)>,
}

/// [hwpx-cowork] 2026-11-27 주석: 다시 채우기 하나의 상태(주석 높이 다시 재기의 ·비교값).
#[derive(Clone)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
struct Retry {
    page: usize,
    para: usize,
    /// 표지 문단 안 각주 조판 부호 차례.
    control: usize,
    /// 이 각주 앞 쪽 영역에 따른 사이 몫(영역 0 = 위 + 아래 여백, 아니면 각주 사이) — 다시 조판해도 그대로.
    spacing_hu: i32,
    /// 이번 다시 조판에서 쪽 영역에 미리 넣은 몫. None = 각주를 넣지 않고 다음 쪽으로.
    accepted: Option<NoteFit>,
    /// 의 비교값(첫 바퀴 = 앞 받은 높이, 뒤 = 앞 s).
    compare_hu: i32,
    /// [hwpx-cowork] 2026-11-28 주석: 남은 높이 — 판단 기록의 앞 값.
    spare_hu: i32,
    /// [hwpx-cowork] 2026-11-28 주석: 같은 쪽 다시 조판마다 쪽 영역에 넣은 몫(사이 몫 포함, 포기 = 0).
    /// 받은 높이가 0 인 시도도 0 으로 남긴다.
    attempts: Vec<i32>,
}

impl Retry {
    fn reserve_hu(fit: Option<NoteFit>, spacing_hu: i32, dpi: f64) -> i32 {
        fit.map_or(0, |fit| fit.hu(dpi) + spacing_hu)
    }

    /// 표지 문단에서 다시 채우기를 끝낼 때 같은 쪽 다시 조판마다 판단 기록 한 줄(옛 X2 기록 꼴 그대로).
    fn record_attempts(&self, page: usize, dpi: f64) {
        if !trace::enabled() {
            return;
        }
        for &reserved in &self.attempts {
            trace::record(
                page - 1,
                "reflow84",
                hwpunit_to_px(self.spare_hu, dpi),
                hwpunit_to_px(reserved, dpi),
                format!("compare {} HU", self.compare_hu),
                std::panic::Location::caller(),
            );
        }
    }
}

#[derive(Clone, Copy)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
enum NoteFit {
    Whole { hu: i32, px: f64 },
    Part { prefix: FootnoteFragment, prefix_px: f64, suffix: FootnoteFragment, suffix_px: f64 },
}

impl NoteFit {
    fn hu(&self, dpi: f64) -> i32 {
        match *self {
            NoteFit::Whole { hu, .. } => hu,
            NoteFit::Part { prefix_px, .. } => px_to_hwpunit(prefix_px, dpi),
        }
    }
}

/// [hwpx-cowork] 2026-11-27 주석: mul_div(a, 1, b) — 0 에서 먼 쪽 반올림.
fn mul_div_round(a: i64, b: i64) -> i64 {
    if b == 0 {
        return 0;
    }
    (a as f64 / b as f64).round() as i64
}

/// [hwpx-cowork] 2026-11-27 주석: 각주 남은 높이·단 남은 높이 남은 높이(평행 단 아님).
/// `height` = 쪽 본문 높이 − 쓴 높이 − 쪽 각주 영역, `used` = 단마다 쓴 높이(지금 단까지, 뒤 단은 0),
/// `columns` = (단 너비, 그 단 뒤 간격) — 단 폭·간격 나누기 값(= 전체 폭 × 저장값 / 32768), `width` = 전체 폭.
/// 너비 같음이면 단마다 (height − 쓴)의 정수 평균, 다르면 너비 가중 평균을 100HU 단위로.
fn spare_column_height(width: i32, height: i32, columns: &[(i32, i32)], used: &[i32], same_width: bool) -> i32 {
    let used_at = |i: usize| used.get(i).copied().unwrap_or(0) as i64;
    let n = columns.len().max(1);
    if same_width {
        let sum = (0..n).map(|i| height as i64 - used_at(i)).sum::<i64>();
        return mul_div_round(sum, n as i64) as i32;
    }
    let mut weighted = 0i64;
    let mut gaps = 0i64;
    for (i, &(w, gap)) in columns.iter().enumerate() {
        gaps += gap as i64;
        weighted += mul_div_round(w as i64, 100) * mul_div_round(height as i64 - used_at(i), 100);
    }
    let denom = mul_div_round(width as i64 - gaps, 100);
    (mul_div_round(weighted, denom) * 100) as i32
}


impl MergedNoteRefill {
    pub(super) fn for_section(input: &SectionTypesetInput<'_>) -> Self {
        //
        // X2 의 문서 지문 조건(HWPX·HWP5 원본 아님·한/글 2024 아님·2단·같은 폭·보통 단·왼→오·격자 0·
        // 줄 격자 호환 비트·각주만 든 문단·글 바로 아래 아님)은 지웠다.
        let enabled = input
            .footnote_shape
            .is_some_and(|shape| shape.placement == FootnotePlacement::BelowText)
            && input
                .paragraphs
                .iter()
                .any(|para| para.controls.iter().any(|c| matches!(c, Control::Footnote(_))));
        Self {
            enabled,
            ..Self::default()
        }
    }

    pub(super) fn is_quiet(&self) -> bool {
        self.retry.is_none()
    }

    pub(super) fn needs_entry_snapshot(&self, st: &TypesetState, explicit_break: bool) -> bool {
        self.enabled
            && self.retry.is_none()
            && (explicit_break || self.is_new_page(st))
    }

    /// [hwpx-cowork] 2026-11-28 주석-2: 다시 채우기가 되돌아갈 사본 = 그 쪽에서 시작하는 첫 문단 앞.
    /// 넘어온 각주·앞 문단 꼬리가 있는 쪽도 잡는다(옛 '각주 없는 빈 쪽 첫머리만' 조건 지움).
    /// 앞 문단 꼬리는 다시 조판하지 않는다 — 다시 조판은 쪽 처음부터(그 꼬리가 예약에 밀리는 경우만 갈림, [예측]).
    fn is_new_page(&self, st: &TypesetState) -> bool {
        self.start.as_ref().is_none_or(|(page, _)| *page != st.pages.len())
    }

    pub(super) fn enter_page<S: crate::storage::Storage>(
        &mut self,
        st: &mut TypesetState,
        para_idx: usize,
        explicit_break: bool,
        entry: Option<Arc<ReflowSnapshot>>,
        storage: &S,
    ) -> Result<(), S::Error> {
        if !self.enabled {
            return Ok(());
        }
        // Replaying this body break opens the same note-only page again.
        // Keep its source page until the next deferred marker replaces it.
        if explicit_break
            && self.deferred_from_page.is_some_and(|page| {
                st.pages.len() == page + 1
                    && st.current_items.is_empty()
                    && st.pages.last().is_some_and(|page| {
                        page.column_contents.is_empty() && !page.footnotes.is_empty()
                    })
            })
        {
            // note queue carry: a carried list can occupy a page of its own before an explicit body break.
            st.force_new_page_with_storage(storage)?;
        }
        if let Some((retry, (_, snap))) = self.retry.as_ref().zip(self.start.as_ref()) {
            if para_idx == snap.next_para_idx && retry.page == st.pages.len() {
                // [hwpx-cowork] 2026-11-27 주석·: 본문 폭 주석 넣기가 쪽 영역에 넣은 몫으로 그 쪽을 처음부터 다시.
                match retry.accepted {
                    Some(NoteFit::Whole { px, .. }) => st.add_footnote_height(px),
                    Some(NoteFit::Part { prefix, prefix_px, .. }) => {
                        st.add_footnote_fragment_height(prefix_px, prefix.draw_separator)
                    }
                    None => {}
                }
            }
        } else if let Some(entry) = entry.filter(|_| self.is_new_page(st)) {
            self.start = Some((st.pages.len(), entry));
        }
        Ok(())
    }

    pub(super) fn marker(
        &self,
        st: &TypesetState,
        input: &SectionTypesetInput<'_>,
        para_idx: usize,
    ) -> bool {
        if let Some(retry) = &self.retry {
            return retry.para == para_idx;
        }
        if !self.enabled {
            return false;
        }
        let para = &input.paragraphs[para_idx];
        if !para.controls.iter().any(|c| matches!(c, Control::Footnote(_))) {
            return false;
        }
        // [hwpx-cowork] 2026-11-28 주석 경계 에서 지움 — 한/글은 줄마다 각주를 넣는다):
        // 문단 단위 다시 채우기는 표지 줄의 쪽·높이를 문단 끝에서만 알아, 각주가 둘 이상인 문단·표지가 마지막
        // 줄이 아닌 문단은 줄 단위 각주 등록 길로 간다 — 넘김 기록.
        let gated = self.line_path == Some((st.pages.len(), para_idx))
            || !self
            .start
            .as_ref()
            .is_some_and(|(page, _)| *page == st.pages.len())
            || Self::single_note(para).is_none();
        if gated {
            st.trace_fallback(para_idx, "note.refill.marker_gate");
            return false;
        }
        true
    }

    /// 문단의 각주 조판 부호가 하나뿐이고(다른 조판 부호는 있어도 됨) 표지가 마지막 줄에 있는 각주와 그 차례.
    /// [hwpx-cowork] 2026-11-28 주석-2: 옛 '조판 부호가 각주 하나뿐·각주 글은 자동 번호만' 조건 지움(한/글에 없음).
    fn single_note(para: &crate::model::paragraph::Paragraph) -> Option<(usize, &crate::model::footnote::Footnote)> {
        let mut notes = para.controls.iter().enumerate().filter_map(|(i, c)| match c {
            Control::Footnote(note) => Some((i, note.as_ref())),
            _ => None,
        });
        let (ci, note) = notes.next()?;
        if notes.next().is_some() || crate::renderer::stored_footnote_is_bodyless(note) {
            return None;
        }
        let marker_is_on_last_line = if para.line_segs.is_empty() {
            para.control_text_positions().get(ci).is_some_and(|&pos| {
                !para
                    .text
                    .chars()
                    .skip(pos)
                    .any(|ch| matches!(ch, '\n' | '\r'))
            })
        } else {
            crate::renderer::layout::control_line_seg_index(para, ci)
                == Some(para.line_segs.len() - 1)
        };
        marker_is_on_last_line.then_some((ci, note))
    }

    /// [hwpx-cowork] 2026-11-27 주석·: 각주 예산 `budget_hu` 에서 주석 목록 조판이 받는 몫.
    fn fit(
        engine: &TypesetEngine,
        st: &TypesetState,
        input: &SectionTypesetInput<'_>,
        para_idx: usize,
        control: usize,
        note: &crate::model::footnote::Footnote,
        budget_hu: i32,
    ) -> Option<NoteFit> {
        let dpi = engine.dpi;
        let measure = BodyFootnoteMeasure { engine, styles: input.styles };
        let content = measure.content_height_in_section(st, note, input.paragraphs);
        let content_hu = px_to_hwpunit(content, dpi);
        // [hwpx-cowork] 2026-11-28 주석: 받기 규칙은 한 곳(`state::notes::note_list_accepts`).
        if crate::renderer::typeset::state::note_list_accepts(content_hu, budget_hu) {
            return Some(NoteFit::Whole { hu: content_hu, px: content });
        }
        let full = FootnoteRef {
            column_index: 0,
            number: note.number,
            source: FootnoteSource::Body { para_index: para_idx, control_index: control },
            fragment: None,
        };
        let layout = measure.configured_layout_for_section(st, input.paragraphs);
        let fits = |h: f64| crate::renderer::typeset::state::note_list_accepts(px_to_hwpunit(h, dpi), budget_hu);
        layout
            .split_footnote_for_capacity(&full, input.paragraphs, input.styles, st.footnote_area_width(), &fits)
            .map(|(prefix, prefix_px, suffix, suffix_px)| NoteFit::Part { prefix, prefix_px, suffix, suffix_px })
    }

    /// [hwpx-cowork] 2026-11-27 주석: 각주 남은 높이 — 지금 단까지 쓴 높이로 남은 높이(HU).
    fn spare_hu(st: &TypesetState, input: &SectionTypesetInput<'_>, para_idx: usize, dpi: f64) -> i32 {
        let zone = st.current_zone_layout.as_ref().unwrap_or(&st.layout);
        let areas = &zone.column_areas;
        // [hwpx-cowork] 2026-11-28 주석 G2 조건 2-①: 단 폭·간격 나누기의 간격 = 단 정의 차례로 '이 단 뒤 간격'. 단 상자가
        // 비춰진 쪽(오른쪽부터·맞쪽 짝수 쪽 — 단 0 이 오른쪽)도 같은 값이 나오게 상자 차례와 무관하게 두 상자 사이를 잰다.
        let columns = areas
            .iter()
            .enumerate()
            .map(|(i, area)| {
                let gap = areas.get(i + 1).map_or(0.0, |next| {
                    if next.x >= area.x { next.x - (area.x + area.width) } else { area.x - (next.x + next.width) }
                });
                (px_to_hwpunit(area.width, dpi), px_to_hwpunit(gap.max(0.0), dpi))
            })
            .collect::<Vec<_>>();
        // [hwpx-cowork] 2026-11-28 주석 G2 조건 2-②: 단 남은 높이는 마지막 단 묶음(지금 구역)의 단만 본다
        //. 쪽 중간에 단 정의가 바뀐 쪽은 지금 구역(zone_y_offset 같음)의 단만 단 차례로 고른다.
        let zone_offset = st.current_zone_y_offset;
        let mut used = vec![0; usize::from(st.current_column)];
        for column in st.pages.last().into_iter().flat_map(|p| &p.column_contents) {
            let index = usize::from(column.column_index);
            if (column.zone_y_offset - zone_offset).abs() < 0.01 && index < used.len() {
                used[index] = px_to_hwpunit(column.used_height, dpi);
            }
        }
        used.push(px_to_hwpunit(st.current_height, dpi));
        // 각주 남은 높이 — 높이 = 쪽 본문 높이 − 문맥 − 쪽 각주 영역. 단일 구역에서는 = 0
        //
        // 높이 셈은 그대로 두고 넘김 기록만(G2 조건 2-②).
        if zone_offset > 0.0 {
            st.trace_fallback(para_idx, "note.refill.spare_mixed_zone");
        }
        let height = px_to_hwpunit(st.base_available_height(), dpi)
            // [hwpx-cowork] 2026-11-30 주석 K13b: 각주 몫은 각주 영역 기록(`NoteArea::share_hu`)을 읽는다(`note_share_px`·`note_share_hu`) — 이 파일의 다른 자리도 같다.
            - st.note_share_hu();
        let width = px_to_hwpunit(zone.body_area.width, dpi);
        spare_column_height(width, height, &columns, &used, input.column_def.same_width || columns.len() <= 1)
    }

    /// Runs after body flow, before controls. The marker's row owns the note.
    /// A tentative reserve survives only when that same marker returns on this page.
    pub(super) fn after_body<S: crate::storage::Storage>(
        &mut self,
        engine: &TypesetEngine,
        st: &mut TypesetState,
        input: &SectionTypesetInput<'_>,
        para_idx: usize,
        marker: bool,
        storage: &S,
    ) -> Result<Option<Arc<ReflowSnapshot>>, S::Error> {
        if !marker && self.retry.is_none() {
            return Ok(None);
        }
        let Some((page, snapshot)) = self.start.clone() else {
            return Ok(None);
        };
        let dpi = engine.dpi;
        let marker_is_here = marker
            && st.current_items.iter().any(|item| match item {
                PageItem::FullParagraph { para_index }
                | PageItem::PartialParagraph { para_index, .. } => *para_index == para_idx,
                _ => false,
            });
        if let Some(mut retry) = self.retry.take() {
            let target = retry.para;
            let control = retry.control;
            let Some(Control::Footnote(note)) = input.paragraphs[target].controls.get(control) else {
                unreachable!()
            };
            let Some(accepted) = retry.accepted else {
                // [hwpx-cowork] 2026-11-27 주석: 포기한 뒤 넣은 몫 없이 다시 조판한 쪽 — 표지 줄에서
                // 각주를 통째로 다음 쪽 대기로. 표지 문단 전이면 기다린다.
                if target == para_idx {
                    retry.record_attempts(page, dpi);
                    let measure = BodyFootnoteMeasure { engine, styles: input.styles };
                    let content = measure.content_height_in_section(st, note, input.paragraphs);
                    self.defer_whole(st, page, para_idx, control, note.number, content);
                } else {
                    self.retry = Some(retry);
                }
                return Ok(None);
            };
            if retry.page != st.pages.len() || (target == para_idx && marker && !marker_is_here) {
                // [hwpx-cowork] 2026-11-27 주석: 표지 줄이 밀렸다 — 그 각주를 빼고 s = 앞 받은 높이 − 1000.
                let mut s = accepted.hu(dpi) - REFILL_STEP_HU;
                let spacing_hu = retry.spacing_hu;
                retry.accepted = loop {
                    if s < MIN_SPARE_HU {
                        //: 포기 — 각주는 통째로 다음 쪽, 쪽은 넣은 몫 없이 처음부터.
                        break None;
                    }
                    match Self::fit(engine, st, input, target, control, note, s - spacing_hu) {
                        // 받은 높이 0 이면 다음 바퀴로.
                        None => s = 0 - REFILL_STEP_HU,
                        //: 새 받은 높이 < 비교값 → 그 몫으로 다시 조판.
                        Some(fit) if fit.hu(dpi) < retry.compare_hu => {
                            retry.compare_hu = fit.hu(dpi);
                            break Some(fit);
                        }
                        //: 비교값 ← s, s 를 1000 더 줄인다(상한 없음 — 끝은).
                        Some(_) => {
                            retry.compare_hu = s;
                            s -= REFILL_STEP_HU;
                        }
                    }
                };
                retry.attempts.push(Retry::reserve_hu(retry.accepted, spacing_hu, dpi));
                self.retry = Some(retry);
                return Ok(Some(snapshot));
            }
            if target != para_idx {
                self.retry = Some(retry);
                return Ok(None);
            }
            // [hwpx-cowork] 2026-11-27 주석: 표지 줄이 이 쪽에 남았다 — 넣은 몫을 확정.
            retry.record_attempts(page, dpi);
            self.commit(st, para_idx, control, note.number, accepted, storage)?;
            return Ok(None);
        }
        let Some((control, note)) = Self::single_note(&input.paragraphs[para_idx]) else {
            return Ok(None);
        };
        if page != st.pages.len() || !marker_is_here {
            // [hwpx-cowork] 2026-11-28 주석 경계 에서 지움 — 줄마다 각주를 넣는 것과 같은 묶음): 표지 문단이 쪽을
            // 넘어가 표지 줄이 사본 쪽을 떠났다 — 그 쪽 들머리가 문단 한가운데라 사본이 없어, 줄 단위 등록 길로
            // 한 번 되돌려 조판한다(넘김 기록).
            st.trace_fallback(para_idx, "note.refill.marker_left_snapshot_page");
            self.line_path = Some((page, para_idx));
            return Ok(Some(snapshot));
        }
        let measure = BodyFootnoteMeasure { engine, styles: input.styles };
        let content = measure.content_height_in_section(st, note, input.paragraphs);
        // [hwpx-cowork] 2026-11-28 주석-: 영역이 비었으면 위 + 아래 여백, 아니면 각주 사이.
        let spacing_hu = if st.note_share_hu() > 0 {
            px_to_hwpunit(st.footnote_between_notes_margin, dpi)
        } else {
            px_to_hwpunit(st.footnote_separator_overhead, dpi)
        };
        // [hwpx-cowork] 2026-11-28 주석: 이 쪽에서 앞 각주가 쪼개져 나머지가 다음 쪽을 기다리면
        // 이 각주도 넣지 않고 다음 쪽 대기.
        if st.has_deferred_body_footnotes() || !st.deferred_next_page_footnotes.is_empty() {
            self.defer_whole(st, page, para_idx, control, note.number, content);
            return Ok(None);
        }
        let area_hu = st.note_share_hu();
        let depth_hu = px_to_hwpunit(st.base_available_height(), dpi);
        let used_hu = px_to_hwpunit(st.current_height, dpi);
        // [hwpx-cowork] 2026-11-27 주석: 첫 단이면 본문 폭 주석 넣기 미리 재기 — 통째로 받으면 그대로 넣는다.
        if st.current_column == 0 {
            let budget = depth_hu - used_hu - (spacing_hu + area_hu);
            if let Some(fit @ NoteFit::Whole { px, .. }) = Self::fit(engine, st, input, para_idx, control, note, budget) {
                st.add_footnote_height(px);
                self.commit(st, para_idx, control, note.number, fit, storage)?;
                return Ok(None);
            }
        }
        // [hwpx-cowork] 2026-11-27 주석: 남은 높이 < 1000 → 각주 통째로 다음 쪽.
        let spare = Self::spare_hu(st, input, para_idx, dpi);
        if spare < MIN_SPARE_HU {
            if trace::enabled() {
                trace::record(
                    page - 1,
                    "note84Direct",
                    hwpunit_to_px(spare, dpi),
                    0.0,
                    String::new(),
                    std::panic::Location::caller(),
                );
            }
            self.defer_whole(st, page, para_idx, control, note.number, content);
            return Ok(None);
        }
        // [hwpx-cowork] 2026-11-27 주석: 다시 채우기 — 각주 예산 = 남은 높이 − 사이 몫.
        match Self::fit(engine, st, input, para_idx, control, note, spare - spacing_hu) {
            // [hwpx-cowork] 2026-11-28 주석: 받은 높이가 0 이면 넣은 몫 0 을 시도로 남기고
            // 각주를 통째로 다음 쪽 대기로 보낸다(결과는 다시 조판 없을 때와 같다).
            None => {
                self.retry = Some(Retry {
                    page, para: para_idx, control, spacing_hu, compare_hu: 0, accepted: None,
                    spare_hu: spare, attempts: vec![0],
                });
                Ok(Some(snapshot))
            }
            Some(fit) => {
                self.retry = Some(Retry {
                    page, para: para_idx, control, spacing_hu, compare_hu: fit.hu(dpi), accepted: Some(fit),
                    spare_hu: spare, attempts: vec![fit.hu(dpi) + spacing_hu],
                });
                Ok(Some(snapshot))
            }
        }
    }

    fn defer_whole(&mut self, st: &mut TypesetState, page: usize, para: usize, control: usize, number: u16, content: f64) {
        let note = FootnoteRef {
            column_index: 0,
            number,
            source: FootnoteSource::Body {
                para_index: para,
                control_index: control,
            },
            fragment: None,
        };
        st.defer_body_footnote_for_next_page(note, content);
        self.deferred_from_page = Some(page);
        st.finish_merged_note_marker(para, control);
    }

    /// 쪽 영역에 이미 높이를 넣은 각주( 는 방금, 는 다시 조판의 쪽 들머리에서)를 확정한다.
    /// 쪼갠 몫이면 앞 조각을 이 쪽에, 나머지를 다음 쪽 대기로.
    fn commit<S: crate::storage::Storage>(
        &mut self,
        st: &mut TypesetState,
        para: usize,
        control: usize,
        number: u16,
        accepted: NoteFit,
        storage: &S,
    ) -> Result<(), S::Error> {
        let base = FootnoteRef {
            column_index: 0,
            number,
            source: FootnoteSource::Body {
                para_index: para,
                control_index: control,
            },
            fragment: None,
        };
        match accepted {
            NoteFit::Whole { .. } => st.record_current_footnote_with_storage(base, storage)?,
            NoteFit::Part { prefix, suffix, suffix_px, .. } => {
                st.record_current_footnote_with_storage(FootnoteRef { fragment: Some(prefix), ..base.clone() }, storage)?;
                st.defer_footnote_to_next_page(FootnoteRef { fragment: Some(suffix), ..base }, suffix_px);
            }
        }
        st.finish_merged_note_marker(para, control);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::spare_column_height;
    use crate::renderer::typeset::state::note_list_accepts;

    #[test]
    fn spare_same_width_is_integer_average() {
        // 같은 폭: 1단 12000/11999 쓴 11000 → 1000/999, 2단 같은 폭 둘째 단 끝 → 1000.
        assert_eq!(spare_column_height(42520, 12000, &[(42520, 0)], &[11000], true), 1000);
        assert_eq!(spare_column_height(42520, 11999, &[(42520, 0)], &[11000], true), 999);
        assert_eq!(spare_column_height(42520, 12000, &[(20660, 1200), (20660, 0)], &[11000], true), 6500);
        assert_eq!(spare_column_height(42520, 12000, &[(20660, 1200), (20660, 0)], &[11000, 11000], true), 1000);
    }

    #[test]
    fn spare_other_width_is_weighted_in_100hu() {
        // 다른 폭(저장 합 32768): 단 폭 25952·1557·15011 → 5000·7800·11300·6400.
        let cols = [(25952, 1557), (15011, 0)];
        assert_eq!(spare_column_height(42520, 12000, &cols, &[11000], false), 5000);
        assert_eq!(spare_column_height(42520, 12000, &cols, &[6600], false), 7800);
        assert_eq!(spare_column_height(42520, 12000, &cols, &[1100], false), 11300);
        assert_eq!(spare_column_height(42520, 12000, &cols, &[8800], false), 6400);
    }

    #[test]
    fn note_acceptance_is_strict() {
        // 경계: 예산 1100 에 1100 줄은 거절, 1101 이면 받음.
        // 같은 높이(≤)를 받는 경우는 따르지 않는다(state/notes.rs note_list_accepts).
        assert!(!note_list_accepts(1100, 1100));
        assert!(note_list_accepts(1100, 1101));
    }
}
