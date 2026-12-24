//! [hwpx-cowork] 2026-12-24 쪽 나눔을 미룬 입력 — 고친 칸 하나를 지금 글로 다시 짜서, 화면이 그리는 기록에 바로 넣는다.
//!
//! 새 길의 그리기는 측정이 들고 있는 기록(`MeasuredTable::whole`)의 줄만 읽는다. 쪽 나눔을 미룬 동안 그 기록은 고치기 전 것이라, 줄이 바뀌는
//! 입력에서 새 글이 옛 줄 나눔에 눌려 한 줄로 그려지고 캐럿도 거기 섰다(공개 문서 `2010-01-06_hwp` 표 0/14/0 에 '다다다': 옛 길은 바로 두 줄).
//! 그래서 고친 뒤 짠 목록을 버리지 않고 그 칸의 목록으로 바꿔 넣는다. 그리기·캐럿·누르기가 모두 그 그림을 읽으므로 같은 줄을 본다.
//!
//! 칸·표의 상자와 뒤 문단은 쪽을 나눌 때까지 그대로다(옛 길과 같다 — 칸을 넘친 글은 칸에서 잘린다). 바꿔 넣은 기록이 다음 측정에 남지 않는 까닭:
//! 고친 문단은 `dirty_paragraphs` 에 올라 있어 다음 쪽 나눔이 그 표를 처음부터 다시 잰다(`RecordTables::measure` 의 `kept`).
use std::sync::Arc;

use crate::document_core::{DocumentCore, TABLE_CAPTION_CELL_SENTINEL};
use crate::model::control::Control;
use crate::renderer::height_measurer::MeasuredTable;
use crate::renderer::list_layout::{Hu, ListPiece, TableShape, TableSpec, WholeTable};

/// 본문 표의 칸 문단 — (구역, 문단, 조판 부호, 칸, 칸 안 문단). 캡션의 칸 번호는 `TABLE_CAPTION_CELL_SENTINEL`.
pub(crate) type CellAt = (usize, usize, usize, usize, usize);

/// 고치기 전에 화면에 있던 칸. 고친 뒤 [`DocumentCore::relay_shown_cell`] 에 돌려준다.
pub(crate) struct ShownCell {
    list: Option<Arc<ListPiece>>,
    /// 측정의 표 꼴(열 경계). 글만 고쳤을 때는 그대로라 다시 셈하지 않는다.
    spec: Option<Arc<TableSpec>>,
    /// 측정의 표 번호와 꼴을 믿는다 — 밀린 변경이 없거나 글 편집뿐이다. 아니면 기록에 손대지 않는다(번호가 밀려 다른 표일 수 있다).
    trusted: bool,
}

/// 문단의 흐름: 칸 글 높이, 개체마다 (자리, 높이), 그 문단의 줄마다 (글자 자리, 줄 상자, 글 높이, 간격). 다르면 쪽을 다시 나눠야 한다. 개체만
/// 움직여도 다시 그려야 하므로 개체도 견준다.
type Flow = (Hu, Vec<(Hu, Hu)>, Vec<(u32, Hu, Hu, Hu)>);
fn flow(list: Option<&ListPiece>, para: usize) -> Option<Flow> {
    let list = list?;
    let part = list.paras.iter().find(|part| part.para as usize == para)?;
    let lines = &list.lines[part.lines.start as usize..part.lines.end as usize];
    Some((
        list.used,
        list.objects.iter().map(|object| (object.y, object.h)).collect(),
        lines.iter().map(|line| (line.utf16, line.box_h, line.text_h, line.spacing)).collect(),
    ))
}

/// 통째 표의 기록에서 그 칸의 목록 자리.
fn list_of(whole: &WholeTable, cell: usize) -> Option<&Arc<ListPiece>> {
    if cell == TABLE_CAPTION_CELL_SENTINEL {
        return whole.table.caption_list.as_ref();
    }
    let record = &whole.table.record;
    let holds = |slot: u32| record.piece.slots.get(slot as usize).is_some_and(|slot| slot.cell as usize == cell);
    record.contents.iter().find(|content| holds(content.slot)).map(|content| &content.list)
}

/// `beside` = 옆 캡션이다. 위·아래 캡션은 글 높이가 곧 상자 높이라, 줄이 늘거나 줄면 상자를 고치고 위 캡션이면 표도 그만큼 옮긴다 — 안 옮기면
/// 새 줄이 표에 겹친다(옛 길도 그 자리에서 표를 옮겨 그린다). 줄에서 차지하는 크기(`size`)는 쪽을 나눌 때까지 그대로다.
fn replace_list(whole: &mut WholeTable, cell: usize, list: Arc<ListPiece>, beside: bool) {
    if cell == TABLE_CAPTION_CELL_SENTINEL {
        let made = &mut whole.table;
        if let Some(own) = made.caption.as_mut().filter(|_| !beside) {
            let grown = list.used - own[3];
            own[3] = list.used;
            if own[1] < made.frame.1 {
                made.frame.1 += grown;
            }
        }
        made.caption_list = Some(list);
        return;
    }
    let record = Arc::make_mut(&mut whole.table.record);
    let slots = &record.piece.slots;
    let holds = |slot: u32| slots.get(slot as usize).is_some_and(|slot| slot.cell as usize == cell);
    if let Some(content) = record.contents.iter_mut().find(|content| holds(content.slot)) {
        content.list = list;
    }
}

fn find(tables: Option<&mut Vec<MeasuredTable>>, para: usize, control: usize) -> Option<&mut MeasuredTable> {
    tables?.iter_mut().find(|table| (table.para_index, table.control_index) == (para, control) && table.whole.is_some())
}

impl DocumentCore {
    /// 새 길 표의 칸을 고치기 바로 전에 부른다. 옛 길 표와, 목록이 없는 캡션(옛 셈으로 높이를 낸 것)은 `None` — 살아 있는 줄로 견준다.
    ///
    /// 견줄 값은 화면이 그리는 기록 그 자체다. 다시 짜지 않으므로 글자 하나에 칸을 한 번만 짠다.
    pub(crate) fn shown_cell(&self, at: CellAt) -> Option<ShownCell> {
        let (section, para, control, cell, _) = at;
        if !self.laid_by_record(section, para, control) {
            return None;
        }
        let table = self.body_table_at(section, para, control)?;
        let trusted = self.text_edit_trust_before();
        let measured = self
            .measured_sections
            .get(section)
            .and_then(|measured| measured.get_measured_table(para, control))
            .filter(|measured| trusted && measured.whole.as_ref().is_some_and(|whole| whole.fits(table)));
        let list = measured.and_then(|table| list_of(table.whole.as_ref()?, cell)).cloned();
        let spec = measured.and_then(|table| table.spec.clone());
        match list {
            Some(_) => Some(ShownCell { list, spec, trusted }),
            None if cell == TABLE_CAPTION_CELL_SENTINEL => None,
            // 기록을 못 믿거나 쪽에 나뉘어 놓인 표다 — 고치기 전 글로 짜서 견주기만 한다.
            None => Some(ShownCell { list: self.lay_shown(at, None), spec: None, trusted: false }),
        }
    }

    /// 칸의 글을 고치고 줄을 다시 지은 뒤 부른다. 지금 글로 짠 목록을 화면의 기록에 넣고, 문단의 흐름이 바뀌었는지 답한다.
    ///
    /// 살아 있는 줄(옛 채움)의 수와 높이로 견주면 새 채움에서만 줄이 늘 때 '그대로'라고 답한다.
    pub(crate) fn relay_shown_cell(&mut self, at: CellAt, before: ShownCell) -> bool {
        let (section, para, control, cell, cell_para) = at;
        let list = self.lay_shown(at, before.spec.as_deref());
        let beside = self.caption_is_beside(section, para, control);
        let changed = flow(before.list.as_deref(), cell_para) != flow(list.as_deref(), cell_para);
        let Some(list) = list.filter(|_| before.trusted) else {
            // [hwpx-cowork] 2026-12-24 다른 변경의 쪽 나눔이 밀려 있어 화면의 기록을 못 믿는다 — 표를 통째로 다시 짜 넣는다. 안 그러면 고친 글이 앞 글의
            // 줄에 눌려 그려진다.
            if !self.batch_mode {
                self.mend_record_hosts(section, &[para].into());
            }
            return changed;
        };
        let shape = self.body_table_at(section, para, control).map(TableShape::of).unwrap_or_default();
        // 쪽 나눔의 측정과 그리기의 측정이 기록 하나를 나눠 가진다. 하나를 내려놓고 고쳐야 큰 표의 기록을 글자마다 베끼지 않는다.
        let paint = find(self.measured_tables.get_mut(section), para, control);
        let kept = find(self.measured_sections.get_mut(section).map(|measured| &mut measured.tables), para, control);
        let Some((kept, paint)) = kept.zip(paint) else {
            return changed;
        };
        paint.whole = None;
        if let Some(whole) = kept.whole.as_mut() {
            let whole = Arc::make_mut(whole);
            replace_list(whole, cell, list, beside);
            whole.shape = shape;
        }
        paint.whole = kept.whole.clone();
        changed
    }

    fn caption_is_beside(&self, section: usize, para: usize, control: usize) -> bool {
        use crate::model::shape::CaptionDirection::{Left, Right};
        let host = self.document.sections.get(section).and_then(|owner| owner.paragraphs.get(para));
        let owned = host.and_then(|host| host.controls.get(control));
        matches!(owned, Some(Control::Table(table)) if table.caption.as_ref().is_some_and(|c| matches!(c.direction, Left | Right)))
    }

    fn lay_shown(&self, (section, para, control, cell, _): CellAt, spec: Option<&TableSpec>) -> Option<Arc<ListPiece>> {
        let host = self.document.sections.get(section)?.paragraphs.get(para)?;
        let Control::Table(table) = host.controls.get(control)? else {
            return None;
        };
        self.lay_cell_again(section, table, cell, 0, spec)
    }
}

#[cfg(test)]
mod tests;
