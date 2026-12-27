//! [hwpx-cowork] 2026-12-24 쪽 나눔이 밀린 동안, 지난 쪽 목록의 표 항목이 **지금** 표를 가리키게 한다.
//!
//! 각주·용지·범위 서식은 쪽 나눔을 쉬는 때로 미룬다. 그동안 표 앞에 각주를 넣거나 지우면 표의 부호 번호가 밀려 쪽 목록이 표가 아닌 것을 가리킨다.
//! 읽는 자리(그리기·캐럿·누르기·찾기)가 많아 저마다 막지 않고, 미룬 채 돌아가는 편집이 끝날 때(`DocumentCore::mend_shown_records`) 쪽 목록 자체를 고친다.
//! 표의 행과 칸이 바뀐 것은 조각이 든 기록으로 안다(`WholeTable::fits`).
//!
//! 맞추기 전의 목록은 구역마다 한 번 적어 둔다(`InteractiveLayout::laid`). 되돌리기는 지난 쪽을 되돌린 원문에 그대로 쓴다.
use super::DocumentCore;
use crate::model::control::Control;
use crate::model::paragraph::Paragraph;
use crate::renderer::height_measurer::MeasuredTable;
use crate::renderer::pagination::{ColumnContent, PageItem, PaginationResult};
use std::collections::{BTreeMap, BTreeSet};

/// 앞에 다른 개체(각주 등)를 넣거나 지워 통째로 밀린 표 번호의 차이. 표가 아닌 것을 가리키게 된 번호가 있을 때만 묻는다.
fn control_shift(host: &Paragraph, shown: &BTreeSet<usize>) -> Option<isize> {
    let table = |at: isize| usize::try_from(at).ok().and_then(|at| host.controls.get(at)).is_some_and(|c| matches!(c, Control::Table(_)));
    (1..=host.controls.len() as isize).flat_map(|by| [by, -by]).find(|by| shown.iter().all(|c| table(*c as isize + by)))
}

/// 쪽 항목이 놓는 표의 번호.
fn table_of(item: &PageItem) -> Option<(usize, usize)> {
    match item {
        PageItem::Table { para_index, control_index } | PageItem::PartialTable { para_index, control_index, .. } => Some((*para_index, *control_index)),
        _ => None,
    }
}

fn columns(result: &mut PaginationResult) -> impl Iterator<Item = &mut ColumnContent> {
    result.pages.iter_mut().flat_map(|page| &mut page.column_contents)
}

/// 문단의 표 번호를 `by` 만큼 옮긴다.
fn renumber(result: &mut PaginationResult, tables: &mut [MeasuredTable], para: usize, by: isize) {
    fn moved<V>(map: &mut std::collections::HashMap<(usize, usize), V>, para: usize, by: isize) {
        if map.keys().any(|key| key.0 == para) {
            *map = map.drain().filter_map(|((p, c), v)| if p == para { Some(((p, c.checked_add_signed(by)?), v)) } else { Some(((p, c), v)) }).collect();
        }
    }
    for column in columns(result) {
        for item in &mut column.items {
            if let PageItem::Table { para_index, control_index } | PageItem::PartialTable { para_index, control_index, .. } = item {
                if *para_index == para {
                    *control_index = control_index.saturating_add_signed(by);
                }
            }
        }
        moved(&mut column.placement_records, para, by);
        moved(&mut column.paragraph_float_placements, para, by);
        moved(&mut column.inline_placements, para, by);
    }
    for table in tables.iter_mut().filter(|t| t.para_index == para) {
        table.control_index = table.control_index.saturating_add_signed(by);
    }
}

impl DocumentCore {
    /// 구역의 지난 쪽 목록에서, 앞에 각주 따위를 넣거나 지워 밀린 표의 부호 번호를 지금 문단에 맞춘다.
    ///
    /// 본문 문단 수가 측정과 다르면 손대지 않는다 — 번호가 모두 밀린 쪽 목록은 부르는 쪽이 새로 짠다(`shown_addresses_moved`).
    pub(crate) fn renumber_shown_tables(&mut self, section: usize) {
        let (Some(owner), Some(result), Some(measured)) = (self.document.sections.get(section), self.pagination.get(section), self.measured_sections.get(section)) else {
            return;
        };
        if measured.paragraphs != owner.paragraphs.len() {
            return;
        }
        // 표가 아닌 것을 가리키게 된 항목이 있는 문단과, 그 문단에 놓인 표 번호들. 문단 번호가 밀린 목록이면 번호를 옮길 근거가 못 된다.
        let hosts = &owner.paragraphs;
        let lost = |(p, c): (usize, usize)| hosts.get(p).is_some_and(|host| !matches!(host.controls.get(c), Some(Control::Table(_))));
        let items = || result.pages.iter().flat_map(|page| &page.column_contents).flat_map(|column| &column.items);
        let displaced = self.interactive_layout.displaced.contains(&section);
        let mut moved: BTreeMap<usize, BTreeSet<usize>> =
            items().filter_map(table_of).filter(|at| !displaced && lost(*at)).map(|at| (at.0, BTreeSet::new())).collect();
        if !moved.is_empty() {
            for (p, c) in items().filter_map(table_of) {
                if let Some(shown) = moved.get_mut(&p) {
                    shown.insert(c);
                }
            }
        }
        let mut renumbered = false;
        for (para, shown) in moved {
            // [hwpx-cowork] 2026-12-25 옮길 곳이 없으면 지운 표의 항목이다. 그리기는 표가 아닌 것을 가리키는 항목을 건너뛰므로 그대로 둔다 — 표만 든 문단은
            // 쪽 목록에 그 항목으로만 있어, 빼면 문단이 어느 쪽에도 없게 되어 지운 자리에 캐럿을 놓지 못했다.
            let Some(by) = control_shift(&self.document.sections[section].paragraphs[para], &shown) else { continue };
            self.keep_laid_pages(section);
            let mut none = Vec::new();
            let tables = self.measured_tables.get_mut(section).unwrap_or(&mut none);
            renumber(&mut self.pagination[section], tables, para, by);
            renumbered = true;
        }
        if renumbered {
            self.invalidate_page_tree_cache();
        }
    }

    /// 조각을 옮기거나 빼기 직전의 쪽 목록을 구역마다 한 번 적어 둔다.
    fn keep_laid_pages(&mut self, section: usize) {
        let shown = &self.pagination[section];
        self.interactive_layout.laid.entry(section).or_insert_with(|| shown.clone());
    }

    /// 되돌리기가 지난 쪽을 다시 쓰기 전에, 맞추기 전의 목록을 도로 놓는다. 그 목록이 되돌린 원문에 안 들어맞으면 부르는 쪽(`previous_pages_fit`)이 새로 짠다.
    pub(crate) fn restore_laid_pages(&mut self) {
        for (section, laid) in std::mem::take(&mut self.interactive_layout.laid) {
            if let Some(shown) = self.pagination.get_mut(section) {
                *shown = laid;
            }
        }
    }

    /// 지난 쪽 목록과 측정이 다른 문단을 가리키게 되었는가 — 쪽 나눔을 미룬 동안 본문 문단 수가 달라진 구역에 표가 있다.
    pub(crate) fn shown_addresses_moved(&self) -> bool {
        self.document.sections.iter().zip(&self.measured_sections).any(|(owner, measured)| {
            !measured.tables.is_empty() && measured.paragraphs != owner.paragraphs.len()
        })
    }
}

#[cfg(test)]
mod tests;
