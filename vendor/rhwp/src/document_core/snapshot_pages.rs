//! [hwpx-cowork] 2026-12-28 문서 사본으로 되돌려 문단이 늘거나 줄었을 때도 보던 쪽부터 짠다.
//!
//! 사본으로 되돌리면 지난 쪽 목록을 잠시 더 보이며 보는 쪽만 먼저 짜고 나머지는 쉬는 동안 처음부터 짠다(`rebuild_snapshot_derived_state`).
//! 지난 쪽이 되돌린 원문의 문단을 가리킬 수 있을 때만 되는 길이라, 문단이나 개체가 하나라도 늘거나 줄면(쪽·단 나누기, 수식·차트 넣기의
//! 되돌리기) 문서 전체를 그 자리에서 짰다. 여기서 지난 쪽의 문단 번호를 되돌린 원문에 맞춰 옮긴다.
//!
//! 옮긴 쪽은 **잠시 보이는 것**뿐이다. 바뀐 문단이 든 쪽에는 어느 문단이 있는지만 남기고(보는 때 다시 짠다), 마지막 쪽은 늘 구역 처음부터 새로 짠
//! 결과다. 그래서 두 원문을 견주는 일은 어림이어도 되고, 옮긴 쪽이 원문 밖을 가리키지 않는지는 `previous_pages_fit` 이 다시 본다.
use super::DocumentCore;
use crate::model::control::Control;
use crate::model::document::Section;
use crate::model::paragraph::Paragraph;
use crate::renderer::pagination::{ColumnContent, PageItem, PaginationResult};

/// 되돌리기가 바꾼 문단: 되돌리기 전 `first..old_end` 가 되돌린 뒤 `first..new_end` 가 되었다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct ChangedSpan {
    pub(crate) first: usize,
    pub(crate) old_end: usize,
    pub(crate) new_end: usize,
}

/// 이보다 많은 쪽에 걸친 변경(여러 쪽짜리 표)은 옮기지 않는다.
const MAX_TOUCHED_PAGES: usize = 6;
/// 보는 쪽을 먼저 짤 수 있는 칸 수(`visible_pages::MAX_CELLS`)와 한 번에 짜는 쪽 수.
const MAX_CELLS: usize = 1500;
const RUN: usize = 3;

/// 쪽 항목이 가리킬 수 있는 것(글·줄 수·개체의 종류와 표 크기)이 같은가.
fn same_shape(a: &Paragraph, b: &Paragraph) -> bool {
    a.char_count == b.char_count
        && a.line_segs.len() == b.line_segs.len()
        && a.column_type == b.column_type
        && a.controls.len() == b.controls.len()
        && a.text == b.text
        && a.controls.iter().zip(&b.controls).all(|(a, b)| match (a, b) {
            (Control::Table(a), Control::Table(b)) => {
                (a.row_count, a.col_count, a.cells.len()) == (b.row_count, b.col_count, b.cells.len())
            }
            _ => std::mem::discriminant(a) == std::mem::discriminant(b),
        })
}

/// 구역마다 바뀐 문단. 구역 수가 다르면 빈 목록 — 옮기지 않는다.
pub(crate) fn changed_spans(old: &[Section], new: &[Section]) -> Vec<Option<ChangedSpan>> {
    if old.len() != new.len() {
        return Vec::new();
    }
    old.iter()
        .zip(new)
        .map(|(old, new)| {
            let (old, new) = (&old.paragraphs, &new.paragraphs);
            let shorter = old.len().min(new.len());
            let first = (0..shorter).find(|&i| !same_shape(&old[i], &new[i])).unwrap_or(shorter);
            let same_tail = old[first..].iter().rev().zip(new[first..].iter().rev()).take_while(|(a, b)| same_shape(a, b)).count();
            let span = ChangedSpan { first, old_end: old.len() - same_tail, new_end: new.len() - same_tail };
            (span.first < span.old_end || span.first < span.new_end).then_some(span)
        })
        .collect()
}

impl DocumentCore {
    /// 지난 쪽 목록을 되돌린 원문의 번호로 옮긴다. 옮길 수 없으면 그대로 둔다 — 그때는 전체를 그 자리에서 짠다.
    pub(crate) fn carry_previous_pages(&mut self, spans: &[Option<ChangedSpan>]) {
        let sections = &self.document.sections;
        if !self.typeset_tail_deferral
            || spans.len() != sections.len()
            || self.pagination.len() != sections.len()
            || self.measured_sections.len() != sections.len()
            || spans.iter().all(Option::is_none)
        {
            return;
        }
        let moved: Option<Vec<_>> = spans
            .iter()
            .enumerate()
            .map(|(index, span)| match span {
                None => Some(None),
                Some(span) => {
                    let was = (sections[index].paragraphs.len() + span.old_end).checked_sub(span.new_end)?;
                    let headers_stay = self.pagination.iter().flat_map(|result| &result.pages).all(|page| {
                        [&page.active_header, &page.active_footer]
                            .into_iter()
                            .flatten()
                            .all(|header| header.source_section_index != index || header.para_index < span.first)
                    });
                    if !headers_stay || self.measured_sections[index].paragraphs != was {
                        return None;
                    }
                    carried(&self.pagination[index], *span, &sections[index].paragraphs).map(Some)
                }
            })
            .collect();
        let Some(moved) = moved else { return };
        for (index, result) in moved.into_iter().enumerate() {
            if let Some(result) = result {
                self.pagination[index] = result;
                self.measured_sections[index].paragraphs = self.document.sections[index].paragraphs.len();
            }
        }
    }
}

fn owners(columns: &[ColumnContent]) -> impl Iterator<Item = usize> + '_ {
    columns.iter().flat_map(|column| &column.items).map(PageItem::para_index).filter(|&para| para != usize::MAX)
}

/// 한 구역의 지난 쪽을 옮긴 것.
fn carried(result: &PaginationResult, span: ChangedSpan, paragraphs: &[Paragraph]) -> Option<PaginationResult> {
    let ChangedSpan { first, old_end, new_end } = span;
    if !result.endnotes.is_empty() || result.pages.is_empty() || paragraphs.is_empty() {
        return None;
    }
    let pages = &result.pages;
    let changed = |para: usize| (first..old_end).contains(&para);
    // 바뀐 문단이 놓인 쪽. 넣기만 한 자리면 그 앞 문단이 끝난 쪽이다.
    let mut touched = pages.iter().enumerate().filter(|(_, page)| {
        let mut before = false;
        let mut after = false;
        let mut hit = false;
        for para in owners(&page.column_contents) {
            hit |= changed(para);
            before |= para < first;
            after |= para >= old_end;
        }
        hit || (before && after)
    });
    let (from, until) = match touched.next() {
        Some((from, _)) => (from, touched.last().map_or(from, |(last, _)| last) + 1),
        None => {
            let page = pages.iter().rposition(|page| owners(&page.column_contents).any(|para| para < first)).unwrap_or(0);
            (page, page + 1)
        }
    };
    if until - from > MAX_TOUCHED_PAGES {
        return None;
    }
    let shift = |para: usize| if para < first { para } else { (para + new_end).saturating_sub(old_end) };
    let offset = i32::try_from(new_end as i64 - old_end as i64).ok()?;
    let last = paragraphs.len() - 1;

    // 바뀐 쪽을 보는 때 다시 짤 수 있는 크기인가(못 짜면 문단만 남은 쪽이 보인다).
    let reach = |page: usize| pages.get(page).and_then(|page| owners(&page.column_contents).max());
    let low = owners(&pages[from.saturating_sub(RUN)].column_contents).min().map_or(0, shift);
    let high = reach((until + RUN).min(pages.len() - 1)).map_or(last, shift).min(last).max(new_end.min(last));
    let cells: usize = paragraphs[low.min(high)..=high]
        .iter()
        .flat_map(|paragraph| &paragraph.controls)
        .map(|control| if let Control::Table(table) = control { table.cells.len() } else { 0 })
        .sum();
    if cells > MAX_CELLS {
        return None;
    }

    let mut moved = result.without_pages();
    moved.pages.reserve(pages.len());
    for (index, page) in pages.iter().enumerate() {
        if index >= until {
            moved.pages.push(page.clone().into_shifted(offset));
            continue;
        }
        let mut page = page.clone();
        if index >= from {
            // 이 쪽에 있을 문단만 적는다. 되살아난 문단은 바뀐 첫 쪽에 모두 넣어 캐럿이 찾을 수 있게 한다.
            let mut shown: Vec<usize> = owners(&page.column_contents).filter(|&para| !changed(para)).map(shift).collect();
            if index == from {
                shown.extend(first..new_end);
            }
            if shown.is_empty() {
                shown.push(first.min(last));
            }
            shown.sort_unstable();
            shown.dedup();
            if shown.last().is_some_and(|&para| para > last) {
                return None;
            }
            let mut column = page.column_contents.first()?.clone();
            column.items = shown.into_iter().map(|para_index| PageItem::FullParagraph { para_index }).collect();
            column.flow_tops.clear();
            column.computed_paragraphs.clear();
            column.stored_paragraph_flow_ends.clear();
            column.stored_column_top_spacings.clear();
            column.paragraph_float_placements.clear();
            column.float_pushed_line_spacings.clear();
            column.page_band_flow_starts.clear();
            column.inline_flow_plans.clear();
            column.inline_placements.clear();
            column.wrap_around_paras.clear();
            column.wrap_anchors.clear();
            column.placement_records.clear();
            column.nested_page_owners.clear();
            page.column_contents = vec![column];
            page.footnotes.clear();
            page.ladder_band_tables.clear();
        }
        moved.pages.push(page);
    }
    moved.hidden_empty_paras = result.hidden_empty_paras.iter().copied().filter(|&para| !changed(para)).map(shift).collect();
    moved.pre_emitted_host_paras = result.pre_emitted_host_paras.iter().copied().filter(|&para| !changed(para)).map(shift).collect();
    let heights = |map: &std::collections::HashMap<usize, f64>| {
        map.iter().filter(|(&para, _)| !changed(para)).map(|(&para, &height)| (shift(para), height)).collect()
    };
    moved.pre_emitted_host_heights = heights(&result.pre_emitted_host_heights);
    moved.pre_emitted_host_content_heights = heights(&result.pre_emitted_host_content_heights);
    moved.wrap_around_paras.retain(|wrap| !changed(wrap.para_index) && !changed(wrap.table_para_index));
    for wrap in &mut moved.wrap_around_paras {
        wrap.para_index = shift(wrap.para_index);
        wrap.table_para_index = shift(wrap.table_para_index);
    }
    Some(moved)
}
