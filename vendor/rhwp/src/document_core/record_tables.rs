//! [hwpx-cowork] 2026-12-23 새 구조로 짜는 본문 표의 측정 — 한 번의 쪽 나눔 안에서 구역마다 한 벌만 만든다.
//!
//! 렌더 정규화·구역 측정·줄 짓기가 같은 벌을 읽는다(`list_layout::RecordTables`). 칸은 정규화 사본이 아니라 **원본**에서 읽는다 — 사본으로 짜면
//! 한/글과 높이가 다른 표가 있다(공개 문서 `issue6300` 문단 408: 원본 69,044 = 한/글, 사본 68,746).
use super::DocumentCore;
use crate::model::control::Control;
use crate::model::paragraph::Paragraph;
use crate::model::table::Table;
use crate::renderer::height_measurer::MeasuredTable;
use crate::renderer::composer::compose_paragraph_with_horizontal_shaping;
use crate::renderer::list_layout::{ListCx, RecordTables, WholeTable};
use std::collections::{BTreeSet, HashMap};
use std::ops::Range;
use std::sync::{Arc, Mutex, PoisonError};

/// 쪽 나눔이 도는 동안 구역마다 만들어 둔 측정. 쪽 나눔 밖에서는 `None` 이고, 그때 물으면 그 자리에서 새로 만든다.
pub(crate) type RecordPass = Arc<Mutex<Option<HashMap<usize, Arc<RecordTables>>>>>;

/// 쪽 나눔 하나. 사라질 때(중간에 돌아가도) 만들어 둔 것을 버린다 — 다음 편집 뒤에 낡은 측정이 쓰이지 않게.
pub(crate) struct RecordPassScope(RecordPass);
impl Drop for RecordPassScope {
    fn drop(&mut self) {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner) = None;
    }
}

impl DocumentCore {
    pub(crate) fn record_pass_scope(&self) -> RecordPassScope {
        let pass = self.typeset_resume.record_pass.clone();
        *pass.lock().unwrap_or_else(PoisonError::into_inner) = Some(HashMap::new());
        RecordPassScope(pass)
    }

    /// 구역의 새 길 표. 스위치가 꺼져 있으면 아무것도 만들지 않는다.
    pub(crate) fn record_tables(&self, section: usize) -> Option<Arc<RecordTables>> {
        if self.table_route().0 == 0 {
            return None;
        }
        let pass = &self.typeset_resume.record_pass;
        let made = pass.lock().unwrap_or_else(PoisonError::into_inner).as_ref().map(|made| made.get(&section).cloned());
        if let Some(Some(made)) = made {
            return Some(made);
        }
        let count = self.document.sections.get(section)?.paragraphs.len();
        let tables = self.record_tables_in(section, 0..count)?;
        if let Some(made) = pass.lock().unwrap_or_else(PoisonError::into_inner).as_mut() {
            made.insert(section, tables.clone());
        }
        Some(tables)
    }

    /// 구역의 문단 일부만. 문단 번호는 `range` 의 첫 문단이 0 이다 — 구역 가운데를 떼어 다시 재는 자리가 쓴다.
    pub(crate) fn record_tables_in(&self, section: usize, range: Range<usize>) -> Option<Arc<RecordTables>> {
        if self.table_route().0 == 0 {
            return None;
        }
        let owner = self.document.sections.get(section)?;
        let _tabs = self.styles.section_tab_scope(owner.section_def.default_tab_spacing, self.dpi);
        let styles = self.styles.for_lists();
        let cx = ListCx { memo: Some(&*self.list_memo), ..self.list_cx(&styles, owner) };
        // 구역 측정과 같은 규칙: 어느 문단이 바뀌었는지 모르면 모두, 알면 바뀐 문단만 다시 잰다.
        let dirty = self.dirty_paragraphs.get(section).and_then(|bits| bits.as_deref());
        let kept = |para: usize| dirty.is_some_and(|bits| bits.get(para) == Some(&false));
        let previous = self.measured_sections.get(section);
        Some(Arc::new(RecordTables::measure(&cx, &owner.paragraphs, range, self.table_route(), previous, kept)))
    }

    /// 문단 하나의 새 길 표를 지금 글로 잰 벌. 편집이 그 문단의 줄을 다시 짓기 직전에 묻는다 — 지난 측정은 문단 번호가 밀렸을 수 있어 쓰지 않는다.
    /// 글자처럼 표가 없는 문단과 꺼진 길은 `None`.
    pub(crate) fn record_host(&self, section: usize, para: usize) -> Option<RecordTables> {
        self.record_hosts(section, [para]).pop().map(|(_, tables)| tables)
    }

    /// 여러 문단을 저마다 [`Self::record_host`] 로 잰 것(글자처럼 표가 없는 문단은 뺀다).
    fn record_hosts(&self, section: usize, paras: impl IntoIterator<Item = usize>) -> Vec<(usize, RecordTables)> {
        let Some(owner) = self.document.sections.get(section).filter(|_| self.table_route().0 != 0) else {
            return Vec::new();
        };
        let hosts: Vec<usize> = paras.into_iter().filter(|para| owner.paragraphs.get(*para).is_some_and(holds_inline_table)).collect();
        if hosts.is_empty() {
            return Vec::new();
        }
        let _tabs = self.styles.section_tab_scope(owner.section_def.default_tab_spacing, self.dpi);
        let styles = self.styles.for_lists();
        let cx = ListCx { memo: Some(&*self.list_memo), ..self.list_cx(&styles, owner) };
        let measure = |para: usize| RecordTables::measure(&cx, &owner.paragraphs, para..para + 1, self.table_route(), None, |_| false);
        hosts.into_iter().map(|para| (para, measure(para))).collect()
    }

    pub(crate) fn holds_inline_table_at(&self, section: usize, para: usize) -> bool {
        self.document.sections.get(section).and_then(|owner| owner.paragraphs.get(para)).is_some_and(holds_inline_table)
    }

    /// 본문의 표 하나.
    pub(crate) fn body_table_at(&self, section: usize, para: usize, control: usize) -> Option<&Table> {
        match self.document.sections.get(section)?.paragraphs.get(para)?.controls.get(control)? {
            Control::Table(table) => Some(table),
            _ => None,
        }
    }

    /// 새 길 표의 기록이 가리키는 문단 번호가 밀렸는가 — 쪽 나눔을 미룬 동안 측정과 원문의 문단 수가 달라졌다.
    pub(crate) fn record_addresses_moved(&self) -> bool {
        self.table_route().0 != 0
            && self.document.sections.iter().zip(&self.measured_sections).any(|(owner, measured)| {
                measured.fallback_paragraphs.len() != owner.paragraphs.len() && measured.tables.iter().any(MeasuredTable::is_record)
            })
    }

    /// [hwpx-cowork] 2026-12-24 쪽 나눔을 미룬 채 돌아가는 편집이 부른다 — 화면의 기록이 앞 표의 것으로 남은 새 길 표를 지금 표로 다시 짜 바꿔 넣는다.
    ///
    /// 새 길의 그리기·캐럿은 기록만 읽는다. 앞선 미룸(용지·범위 서식·각주, HWP 의 첫 편집)이 남아 있으면 `paginate` 가 그냥 돌아와서, 행을 지운 표를
    /// 앞 칸 수의 기록으로 그리다 멈추고 칸에서 Enter 로 생긴 문단은 안 그려졌다. 미룬 일을 버리고 바로 쪽을 나누지 않는 까닭: 구역 전체를 다시 재야
    /// 해서 큰 문서의 편집마다 앞에서부터 짠다. 여기서는 고친 문단의 표만 짜고(안 바뀐 칸은 `list_memo` 가 준다), 표 뒤의 문단은 옛 길처럼 쉬는 동안
    /// 옮긴다. 다음 쪽 나눔은 이 기록을 쓰지 않는다 — 고친 문단이거나 구역 전체를 다시 잰다.
    pub(crate) fn mend_shown_records(&mut self) {
        // 묶음(batch)은 끝에서 쪽을 나눈다. 고친 자리는 그때까지 모아 둔다.
        if self.batch_mode {
            return;
        }
        let touched = std::mem::take(&mut self.interactive_layout.touched);
        if self.table_route().0 == 0 {
            return;
        }
        self.interactive_layout.unseated.extend(&touched);
        for section in 0..self.document.sections.len() {
            if self.dirty_sections.get(section) != Some(&true) {
                continue;
            }
            let hosts = self.unfit_hosts(section, &touched);
            self.mend_record_hosts(section, &hosts);
        }
    }

    /// 기록을 다시 짜야 하는 문단: 고친 문단 가운데 글자처럼 표가 있거나 있던 것과, 기록이 지금 표와 맞지 않는 표의 문단.
    fn unfit_hosts(&self, section: usize, touched: &BTreeSet<(usize, usize)>) -> BTreeSet<usize> {
        let mut out = BTreeSet::new();
        let owner = &self.document.sections[section];
        let kept = self.measured_sections.get(section).map(|measured| &measured.tables);
        for t in kept.into_iter().chain(self.measured_tables.get(section)).flatten().filter(|t| t.is_record()) {
            // 쪽마다 조각으로 놓이는 표에는 통째 기록이 없다. 그 종류를 켤 때 여기서 함께 본다.
            let table = self.body_table_at(section, t.para_index, t.control_index);
            let fits = t.whole.as_ref().is_none_or(|whole| table.is_some_and(|table| whole.fits(table)));
            if !fits || touched.contains(&(section, t.para_index)) {
                out.insert(t.para_index);
            }
        }
        let touched = touched.range((section, 0)..(section + 1, 0)).map(|(_, para)| *para);
        out.extend(touched.filter(|para| owner.paragraphs.get(*para).is_some_and(holds_inline_table)));
        out
    }

    /// 칸의 글을 고친 뒤 쪽 나눔을 미루고 돌아갈 때. 화면에 기록이 있던 표는 `relay_shown_cell` 이 그 칸만 바꿔 넣는다. 여기는 앞선 미룸이 남은 동안
    /// 측정에는 아직 없고 보는 쪽에만 임시로 짠 표(되돌리기 직후)를 받는다.
    pub(crate) fn mend_typed_host(&mut self, section: usize, para: usize) {
        if self.interactive_layout.pending && !self.batch_mode && self.table_route().0 != 0 {
            self.mend_record_hosts(section, &[para].into());
        }
    }

    /// 화면의 새 길 표가 읽는 기록 — 구역 측정의 것, 없으면 보는 쪽만 임시로 짠 것 — 과, 그것이 지금 표의 것인가.
    pub(crate) fn shown_whole(&self, section: usize, para: usize, control: usize) -> Option<(&WholeTable, bool)> {
        let table = self.body_table_at(section, para, control)?;
        let kept = self.measured_sections.get(section).map(|measured| &measured.tables);
        let mut lists = kept.into_iter().chain(self.measured_tables.get(section)).flatten();
        let whole = lists.find_map(|t| t.whole.as_deref().filter(|_| (t.para_index, t.control_index) == (para, control)))?;
        Some((whole, whole.fits(table)))
    }

    /// 본문 문단들의 새 길 표를 지금 글로 짜서 화면과 측정의 기록에 바꿔 넣는다. 옛 길이 된 표와 없어진 표의 기록은 뺀다 — 그 표는 옛 그리기가 스스로
    /// 잰다. 문단 번호가 측정과 어긋난 동안에는 손대지 않는다(그리기가 [`WholeTable::fits`](crate::renderer::list_layout::WholeTable::fits) 로 막는다).
    pub(crate) fn mend_record_hosts(&mut self, section: usize, paras: &BTreeSet<usize>) {
        let aligned = self.document.sections.get(section).zip(self.measured_sections.get(section));
        if paras.is_empty() || !aligned.is_some_and(|(owner, measured)| owner.paragraphs.len() == measured.fallback_paragraphs.len()) {
            return;
        }
        let mut tables: HashMap<usize, RecordTables> = self.record_hosts(section, paras.iter().copied()).into_iter().collect();
        for para in paras {
            self.put_record_host(section, *para, tables.remove(para));
        }
        self.invalidate_page_tree_cache();
    }

    fn put_record_host(&mut self, section: usize, para: usize, tables: Option<RecordTables>) {
        let made: Vec<MeasuredTable> = {
            let controls = self.document.sections[section].paragraphs.get(para).map_or(&[][..], |host| &host.controls);
            let made = controls.iter().enumerate().filter_map(|(control, owned)| {
                let Control::Table(table) = owned else { return None };
                let made = tables.as_ref()?.get(0, control)?.as_ref().ok()?;
                match MeasuredTable::from_record(made, table, (para, control), self.dpi, &crate::storage::Unbounded) {
                    Ok(table) => Some(table),
                    Err(never) => match never {},
                }
            });
            made.collect()
        };
        let put = |list: &mut Vec<MeasuredTable>, table: MeasuredTable| {
            let key = (para, table.control_index);
            match list.iter().position(|t| (t.para_index, t.control_index) >= key) {
                Some(at) if (list[at].para_index, list[at].control_index) == key => list[at] = table,
                at => list.insert(at.unwrap_or(list.len()), table),
            }
        };
        let gone = |t: &MeasuredTable| {
            t.para_index == para && t.is_record() && !made.iter().any(|m| m.control_index == t.control_index)
        };
        if let Some(paint) = self.measured_tables.get_mut(section) {
            paint.retain(|t| !gone(t));
            made.iter().for_each(|table| put(paint, table.clone()));
        }
        // 구역 측정의 높이는 **지난 쪽 나눔**의 것으로 둔다: 다음 쪽 나눔이 그 높이와 견줘 표가 놓인 본문 줄을 맞춘다(`tac_host_row_candidates`). 여기서 새
        // 높이로 바꾸면 자란 표의 뒤 문단이 안 옮겨진다.
        if let Some(kept) = self.measured_sections.get_mut(section).map(|measured| &mut measured.tables) {
            for t in kept.iter_mut().filter(|t| gone(t)) {
                // 높이만 남긴 빈 측정. 행 높이가 없으므로 옛 길이 하한으로 쓰지 않는다.
                (t.route, t.whole, t.spec) = Default::default();
                t.row_heights.clear();
                t.baseline_row_heights = Some(Vec::new());
            }
            for mut table in made {
                let laid = kept.iter().find(|t| (t.para_index, t.control_index) == (para, table.control_index));
                table.total_height = laid.map_or(table.total_height, |laid| laid.total_height);
                put(kept, table);
            }
        }
        self.mark_paragraph_dirty(section, para);
        // 표가 앉은 줄의 구성도 새 높이로(`compose_record_hosts` 와 같다).
        if let (Some(tables), Some(slot)) = (tables, self.composed.get_mut(section).and_then(|composed| composed.get_mut(para))) {
            let owner = &self.document.sections[section];
            let _tabs = self.styles.section_tab_scope(owner.section_def.default_tab_spacing, self.dpi);
            let host = &owner.paragraphs[para..para + 1];
            let _seats = tables.seat(host);
            *slot = compose_paragraph_with_horizontal_shaping(&host[0], &self.styles);
        }
    }

    /// 새 길 표가 든 문단의 구성을 지금 표 높이로 다시 짓는다. 구성은 문서를 열거나 고칠 때 표를 재기 전에 지어져 옛 높이가 들어 있을 수 있다.
    pub(crate) fn compose_record_hosts(&mut self, section: usize, tables: &RecordTables) {
        let (Some(owner), Some(composed)) = (self.document.sections.get(section), self.composed.get_mut(section)) else {
            return;
        };
        let _tabs = self.styles.section_tab_scope(owner.section_def.default_tab_spacing, self.dpi);
        let _seats = tables.seat(&owner.paragraphs);
        let dirty = self.dirty_paragraphs.get(section).and_then(|bits| bits.as_deref());
        for para in tables.hosts() {
            let clean = dirty.is_some_and(|bits| bits.get(para) == Some(&false));
            if let (false, Some(slot), Some(host)) = (clean, composed.get_mut(para), owner.paragraphs.get(para)) {
                *slot = compose_paragraph_with_horizontal_shaping(host, &self.styles);
            }
        }
    }
}

fn holds_inline_table(host: &Paragraph) -> bool {
    host.controls.iter().any(|c| matches!(c, Control::Table(table) if table.common.treat_as_char))
}

#[cfg(test)]
mod tests;
