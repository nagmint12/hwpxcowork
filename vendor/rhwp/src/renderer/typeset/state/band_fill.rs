//! [hwpx-cowork] 2026-12-27 단 띠를 고르게 채우기.
//!
//! 다단 띠의 단 경계는 쪽 끝이 아니라 단 맞춤이 정한다. 띠 뒤에 다른 띠가 오면 단들을 고르게 하는 높이로 채우므로, 한도 없이 한 번 채워 본 뒤 띠를 연 문단으로 되돌아가 고른 높이로
//! 다시 채운다. 저장된 단 경계는 보지 않는다.
use super::TypesetState;
use crate::model::control::Control;
use crate::model::page::ColumnType;
use crate::model::paragraph::{ColumnBreakType, Paragraph};
use crate::renderer::style_resolver::ResolvedStyleSet;

/// 문단이 여는 띠의 (단 수, 종류).
fn band_of(para: &Paragraph) -> Option<(u16, ColumnType)> {
    para.band_definition().map(|definition| (definition.column_count.max(1), definition.column_type))
}

/// 문단 `at` 에서 띠가 시작할 때의 단 정의. 제 정의가 없으면(쪽 나누기나 단 나눔 뒤) 앞의 정의가 이어진다.
fn band_at(paragraphs: &[Paragraph], at: usize) -> Option<(u16, ColumnType)> {
    paragraphs[..=at].iter().rev().find_map(band_of)
}

fn opens_new_page(para: &Paragraph, styles: &ResolvedStyleSet) -> bool {
    matches!(para.column_type, ColumnBreakType::Page | ColumnBreakType::Section)
        || styles.para_styles.get(usize::from(para.para_shape_id)).is_some_and(|style| style.page_break_before)
}

/// 단 맞춤의 한 걸음.
#[derive(Debug, Clone, Copy, serde::Serialize, serde::Deserialize)]
pub(in crate::renderer::typeset) struct BandFill {
    /// 띠를 여는 문단.
    start: usize,
    /// 단 높이의 한도(HU)를 거는 쪽(`pages.len()`). 0 = 아직 한도 없이 채운다.
    page: usize,
    limit: i32,
    /// 한도 없이 채웠을 때 가장 긴 단(HU).
    longest: i32,
    /// 한도 없이 채웠을 때 이미 쪽 끝에서 나뉜 표(문단, 부호).
    cut: Option<(usize, usize)>,
}

/// 문단 `start` 에서 시작하는 띠의 단을 고르게 맞추는가(한/글 2022 시험지 `b8_break`·`b9_band2`, 공개 문서 basic__shortcut).
///
/// 배분 단은 늘, 신문형은 같은 쪽에 다른 띠가 이어질 때만 맞춘다(아니면 쪽 끝까지 채운다). 평행 단은 맞추지 않는다. 띠 안에서 사람이 나눈 단이 있으면 그대로 둔다 —
/// 다만 그 나눔이 다음 쪽으로 넘긴 뒤의 줄은 거기서 시작한 띠처럼 맞춘다(신문_나눔셋_4_1_5: 넘어간 다섯 줄이 셋·둘). 각주는 단의 높이를 채우는 동안 바꾸므로 뺀다.
fn is_balanced(paragraphs: &[Paragraph], start: usize, styles: &ResolvedStyleSet) -> bool {
    let Some((columns, kind)) = band_at(paragraphs, start) else { return false };
    if columns < 2 || kind == ColumnType::Parallel {
        return false;
    }
    let ends = |para: &Paragraph| opens_new_page(para, styles) || band_of(para).is_some() || kind == ColumnType::Distribute && para.has_column_break();
    let end = (start + 1..paragraphs.len()).find(|&at| ends(&paragraphs[at])).unwrap_or(paragraphs.len());
    let followed = paragraphs.get(end).is_some_and(|next| !opens_new_page(next, styles));
    (kind == ColumnType::Distribute || followed)
        && (start..end).all(|at| {
            let para = &paragraphs[at];
            (at == start || !para.has_column_break()) && !para.controls.iter().any(|control| matches!(control, Control::Footnote(_)))
        })
}

impl TypesetState {
    /// 문단이 새 띠를 열거나, 앞 띠를 새 쪽에서 잇는가.
    fn enters_a_band(&self, index: usize, para: &Paragraph, styles: &ResolvedStyleSet) -> bool {
        if index == 0 {
            return self.data.current_items.is_empty();
        }
        opens_new_page(para, styles)
            || band_of(para).is_some()
            || para.has_column_break() && (self.break_ends_band() || self.data.current_column + 1 >= self.data.col_count)
    }
    /// 문단 `index` 를 놓기 바로 앞: 단을 다시 맞춰야 할 띠를 여는가. 그러면 부르는 쪽이 여기로 되돌아올 사본을 둔다.
    pub(in crate::renderer::typeset) fn plans_band_fill(&mut self, index: usize, paragraphs: &[Paragraph], styles: &ResolvedStyleSet) -> bool {
        let plans = self.enters_a_band(index, &paragraphs[index], styles) && is_balanced(paragraphs, index, styles);
        if plans && self.data.next_band_fill.is_none_or(|fill| fill.start != index) {
            self.data.next_band_fill = Some(BandFill { start: index, page: 0, limit: i32::MAX, longest: i32::MAX, cut: None });
        }
        plans
    }

    /// 단 나눔이 띠를 끝내는가 — 배분 단은 어느 단에서나, 평행 단은 마지막 단에서.
    pub(in crate::renderer::typeset) fn break_ends_band(&self) -> bool {
        self.data.col_count > 1
            && match self.data.current_zone_column_type {
                ColumnType::Distribute => true,
                ColumnType::Parallel => self.data.current_column + 1 >= self.data.col_count,
                _ => false,
            }
    }

    /// 새 단 띠의 위끝을 정한 바로 뒤. 맞출 수 있는 띠는 늘 맞춘다.
    pub(in crate::renderer::typeset) fn enter_band(&mut self, index: usize) {
        self.data.band_fill = self.data.next_band_fill.take().filter(|fill| fill.start == index);
    }
    /// 단을 맞추는 동안 이 쪽 단 하나의 높이 한도(px).
    pub(in crate::renderer::typeset) fn band_fill_limit(&self) -> Option<f64> {
        let fill = self.data.band_fill.filter(|fill| fill.page == self.data.pages.len() && self.data.col_count > 1)?;
        Some(crate::renderer::hwpunit_to_px(fill.limit, self.data.layout.dpi))
    }

    /// [hwpx-cowork] 2026-12-27 단을 고르게 맞추는 동안 통째로 두는 표인가. 한도 없이 채울 때 통째로 놓인 표는 고르게 맞춘 단 끝에서 나뉘지 않는다 — 안 들면 다음 단으로 가고, 그래도 안 들면
    /// 한도가 커진다(한/글 2022 시험지 `n4_cols` 의 띠 뒤 띠 40사례 × 편집 여섯: 나뉜 표는 쪽 끝에 걸린 것뿐이다. 2단_없음_FTx_이어 에서 칸에 글을 넣으면 첫 단에 한 행이 들 자리가 있어도 표가
    /// 통째로 둘째 단 166px 에 선다).
    pub(in crate::renderer::typeset) fn band_keeps_table_whole(&self, key: (usize, usize)) -> bool {
        self.band_fill_limit().is_some() && self.data.band_fill.is_some_and(|fill| fill.cut != Some(key))
    }

    /// 닫은 띠에서 다음 단으로 이어진 첫 표.
    fn table_cut_in_closed_zone(&self) -> Option<(usize, usize)> {
        use crate::renderer::pagination::PageItem;
        self.closed_zone_columns().flat_map(|column| &column.items).find_map(|item| match item {
            PageItem::PartialTable { para_index, control_index, .. } => Some((*para_index, *control_index)),
            _ => None,
        })
    }

    /// 다시 맞춘 띠의 단들을 닫은 바로 뒤: 가장 긴 단에서 단마다의 평균 여유를 뺀 높이로 다시 채우고, 안 들면 1,000 씩 늘린다. 다시 채워야 하면 다음 걸음을 적는다 — 부르는 쪽이
    /// 띠를 연 문단으로 되돌아간다. 여러 쪽에 걸친 띠는 끝 쪽의 단만 맞춘다.
    ///
    /// 너비가 다른 단의 평균은 너비로 무게를 둔다. 한/글 2022 시험지 너비다름(20,000 과 11,768, 줄 걸음 1,980): 여덟 ~ 열세 줄의 첫 단이 다섯·다섯·여섯·일곱·일곱·여덟 줄이고 여섯 모두 이
    /// 셈과 같다(그냥 평균이면 열두 줄이 여섯·여섯). 한/글은 문단이 너비가 다른 단으로 가면 줄도 그 폭으로 다시 나누는데 우리는 있던 줄 그대로 채운다 — 여러 줄 문단이 든 그런 띠는 단이 한두
    /// 줄 다를 수 있다(시험지 s3_wide).
    pub(in crate::renderer::typeset) fn judge_band_fill(&mut self, columns: &[i32]) {
        let Some(fill) = self.data.band_fill else { return };
        let page = self.data.pages.len();
        let next = if fill.page == 0 {
            let longest = columns.iter().copied().max().unwrap_or(0);
            let width = |at: usize| self.data.layout.column_areas.get(at).map_or(1, |area| i64::from(crate::renderer::px_to_hwpunit(area.width, self.data.layout.dpi)).max(1));
            let (mut slack, mut across) = (0_i64, 0_i64);
            for at in 0..usize::from(self.data.col_count.max(1)) {
                slack += i64::from(longest - columns.get(at).copied().unwrap_or(0)) * width(at);
                across += width(at);
            }
            let limit = i64::from(longest) - (slack + across / 2) / across;
            (longest >= 1_000 && limit > 0 && limit < i64::from(longest)).then(|| BandFill { page, limit: limit as i32, longest, cut: self.table_cut_in_closed_zone(), ..fill })
        } else {
            // [hwpx-cowork] 2026-12-27 끝 한도는 가장 긴 단이 그대로 드는 높이다 — 줄은 한도보다 작아야 드므로 한 단위 넉넉히 둔다(공개 문서 basic__shortcut 문단 118~126:
            // 아홉 줄이 다섯·넷. 6,600 에 6,600 이 안 들어 넷·다섯이 되고 끝 줄이 다음 쪽으로 갔다).
            let overflowed = page > fill.page || self.band_leaves_objects(fill.start);
            (overflowed && fill.limit <= fill.longest).then(|| BandFill { limit: fill.limit.saturating_add(1_000).min(fill.longest.saturating_add(1)), ..fill })
        };
        if crate::renderer::layout_trace_log::enabled() {
            let what = format!("{columns:?} {fill:?} → {next:?}");
            crate::renderer::layout_trace_log::record(page, "bandFill", 0.0, 0.0, what, std::panic::Location::caller());
        }
        self.data.band_refill = next;
    }

    /// 이 띠의 표·그림이 어느 단에도 못 들고 다음 쪽을 기다리는가 — 그 한도로는 띠가 다 들지 않은 것이다(한/글 2022 시험지 probe_objects_e1stored2 col-fill: 표가 한도 34,370 의
    /// 두 단에 안 들어 다음 띠로 새어 나갔다. 한/글은 한도를 늘려 표를 둘째 단 맨 위에 둔다).
    fn band_leaves_objects(&self, start: usize) -> bool {
        let data = &self.data;
        data.queued_record_tables.iter().any(|entry| entry.para_index >= start)
            || data.deferred_next_page_stored_frames.iter().chain(&data.deferred_next_column_stored_frames).any(|frame| frame.para_index >= start)
    }

    /// 되돌아온 '다음 문단과 함께' 묶음의 첫 문단을 다음 단에서 놓는다(`section/keep_chain.rs`).
    pub(in crate::renderer::typeset) fn start_in_next_column(&mut self, head: usize) {
        self.data.keep_break = Some(head);
    }

    pub(in crate::renderer::typeset) fn starts_in_next_column(&mut self, index: usize) -> bool {
        self.data.keep_break.is_some() && self.data.keep_break.take() == Some(index)
    }

    pub(in crate::renderer::typeset) fn take_band_refill(&mut self) -> Option<BandFill> {
        self.data.band_refill.take()
    }

    /// 띠를 연 문단으로 되돌아온 뒤 이 걸음으로 다시 채운다.
    pub(in crate::renderer::typeset) fn fill_band_again(&mut self, fill: BandFill) {
        self.data.next_band_fill = Some(fill);
    }
}
