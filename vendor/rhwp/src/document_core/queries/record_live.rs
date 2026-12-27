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
use crate::renderer::list_layout::{
    lay_page_piece, table_spec, CellLayer, EngineCells, Hu, ListCarry, ListCx, ListPiece, Slot, TableCarry, TableOut, TablePieceRecord,
    TableShape, TableSpec, WholeTable, RESUMED,
};
use crate::renderer::pagination::{PageItem, PlacedPiece};
use crate::renderer::typeset::placed_item;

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
    /// 표의 칸을 고치기 바로 전에 부른다. 아직 안 짠 표와 목록이 없는 캡션은 `None` — 살아 있는 줄로 견준다.
    ///
    /// 견줄 값은 화면이 그리는 기록 그 자체다. 다시 짜지 않으므로 글자 하나에 칸을 한 번만 짠다.
    pub(crate) fn shown_cell(&self, at: CellAt) -> Option<ShownCell> {
        let (section, para, control, cell, _) = at;
        if !self.has_record(section, para, control) {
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
            // 기록을 못 믿는다 — 고치기 전 글로 짜서 견주기만 한다.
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
            replace_list(whole, cell, list.clone(), beside);
            whole.shape = shape;
        }
        paint.whole = kept.whole.clone();
        self.relay_placed_cell(at, list, beside, shape);
        changed
    }

    /// 이 표의 조각이 놓인 (쪽, 단)을 놓인 차례로, 첫 조각(k = 0)마다 갈라서. 미룬 동안에는 앞 조판의 쪽이 뒤에 남아 같은 표가 두 벌 보일 수 있다.
    fn placed_runs(&self, section: usize, key: (usize, usize)) -> Vec<Vec<(usize, usize, Arc<PlacedPiece>)>> {
        let mut runs: Vec<Vec<(usize, usize, Arc<PlacedPiece>)>> = Vec::new();
        for (page, content) in self.pagination.get(section).iter().flat_map(|result| result.pages.iter().enumerate()) {
            for (column, placed) in content.column_contents.iter().enumerate() {
                let Some(piece) = placed.placement_records.get(&key).and_then(|record| record.piece.as_ref()) else { continue };
                if piece.record.piece.k == 0 || runs.is_empty() {
                    runs.push(Vec::new());
                }
                if let Some(run) = runs.last_mut() {
                    run.push((page, column, piece.clone()));
                }
            }
        }
        runs
    }

    /// [hwpx-cowork] 2026-12-24 쪽에 놓인 표(2종부터)는 그리기가 쪽 조각의 기록을 읽는다 — 그 기록에도 새 줄을 넣는다. 칸이 여러 조각에 걸치면 조각마다
    /// 지금 칸 높이만큼 담아 차례로 이어 짠다. 칸·표 상자와 쪽 경계는 쪽을 나눌 때까지 그대로라, 넘친 글은 마지막 조각의 칸에서 잘린다. 이 표의 조각에는 모두
    /// 지금 표의 모양(`shape`)을 적는다 — 이 칸이 없는 쪽의 조각도 지금 표의 것이다(`PlacedPiece::fits`). 되풀이하는 제목 행의 칸이면 뒤 조각의 띠에도 넣는다.
    /// 칸만 바꿔 넣지 못하면 표를 통째로 다시 짜 넣는다 — 옛 모양의 조각을 남기면 그 표가 안 그려진다.
    fn relay_placed_cell(&mut self, at: CellAt, whole: Arc<ListPiece>, beside: bool, shape: TableShape) {
        let (section, para, control, cell, _) = at;
        let key = (para, control);
        for run in self.placed_runs(section, key) {
            let holds = |record: &TablePieceRecord| {
                record.contents.iter().position(|content| {
                    record.piece.slots.get(content.slot as usize).is_some_and(|slot| slot.cell as usize == cell)
                })
            };
            // 이 칸이 놓인 조각마다 (조각 차례, 내용 자리, 담을 높이).
            let parts: Vec<(usize, Option<usize>, Hu)> = if cell == TABLE_CAPTION_CELL_SENTINEL {
                run.iter().enumerate().filter(|(_, part)| part.2.caption_list.is_some()).map(|(index, _)| (index, None, 0)).collect()
            } else {
                let own = |(index, part): (usize, &(usize, usize, Arc<PlacedPiece>))| {
                    let record = &part.2.record;
                    let at = holds(record)?;
                    Some((index, Some(at), record.piece.slots[record.contents[at].slot as usize].h))
                };
                run.iter().enumerate().filter_map(own).collect()
            };
            let lists = match parts.as_slice() {
                [] => Vec::new(),
                [_] => vec![whole.clone()],
                many => match self.lay_cell_parts(at, &many.iter().map(|part| part.2).collect::<Vec<_>>()) {
                    Some(lists) => lists,
                    None => return self.relay_placed_table(section, para, control),
                },
            };
            let mut fresh = parts.into_iter().zip(lists).peekable();
            // 뒤 조각이 함께 쓰는 제목 띠는 한 번만 고친다.
            let mut band: Option<(Arc<TablePieceRecord>, Arc<TablePieceRecord>)> = None;
            for (index, (page, column, old)) in run.into_iter().enumerate() {
                drop(old);
                let slot = self.pagination.get_mut(section).and_then(|result| result.pages.get_mut(page));
                let records = slot.and_then(|page| page.column_contents.get_mut(column)).map(|column| &mut column.placement_records);
                let Some(piece) = records.and_then(|r| r.get_mut(&key)).and_then(|record| record.piece.as_mut()) else { continue };
                let piece = Arc::make_mut(piece);
                piece.shape = shape;
                if let Some(header) = &mut piece.record.header {
                    if let Some((_, made)) = band.as_ref().filter(|(known, _)| Arc::ptr_eq(known, header)) {
                        *header = made.clone();
                    } else if let Some(at) = holds(header) {
                        let known = header.clone();
                        Arc::make_mut(header).contents[at].list = whole.clone();
                        band = Some((known, header.clone()));
                    }
                }
                let Some(((_, content, _), list)) = fresh.next_if(|((at, ..), _)| *at == index) else { continue };
                match content {
                    Some(at) => piece.record.contents[at].list = list,
                    None => {
                        if let Some(own) = piece.caption.as_mut().filter(|_| !beside) {
                            let grown = list.used - own[3];
                            own[3] = list.used;
                            if own[1] < piece.frame.1 {
                                piece.frame.1 += grown;
                            }
                        }
                        piece.caption_list = Some(list);
                    }
                }
            }
        }
    }

    /// [hwpx-cowork] 2026-12-24 표를 통째로 다시 짠 뒤(`DocumentCore::mend_record_hosts`) 쪽에 놓인 조각도 지금 표로 바꾼다. 조각이 놓인 쪽·자리와 받은
    /// 높이는 지난 쪽 나눔의 것이고, 그 높이마다 차례로 이어 짠다. 남은 행은 마지막 조각이 모두 담고(쪽 끝을 넘으면 잘려 보인다), 표가 줄어 일찍 끝나면 뒤
    /// 조각은 빈다. 뒤 문단은 옛 길처럼 쉬는 동안 옮긴다. 못 짜면 두고, 그리기가 낡은 조각을 거른다(`PlacedPiece::fits`).
    pub(crate) fn relay_placed_table(&mut self, section: usize, para: usize, control: usize) {
        let key = (para, control);
        for parts in self.placed_runs(section, key) {
            let Some(made) = self.lay_placed_table((section, para, control), &parts) else { return };
            let Some(table) = self.body_table_at(section, para, control) else { return };
            let made: Vec<_> = made.into_iter().map(|piece| (placed_item(key, table, &piece.record), piece)).collect();
            let result = &mut self.pagination[section];
            for ((page, column, old), (shown, piece)) in parts.into_iter().zip(made) {
                drop(old);
                let column = &mut result.pages[page].column_contents[column];
                let mine = |item: &&mut PageItem| match item {
                    PageItem::Table { para_index, control_index }
                    | PageItem::PartialTable { para_index, control_index, .. }
                    | PageItem::Shape { para_index, control_index } => (*para_index, *control_index) == key,
                    _ => false,
                };
                if let Some(item) = column.items.iter_mut().find(mine) {
                    *item = shown;
                }
                if let Some(record) = column.placement_records.get_mut(&key) {
                    record.piece = Some(Arc::new(piece));
                }
            }
        }
    }

    /// 지금 표를 놓였던 조각들의 자리와 높이에 차례로 짠 것(`old` 와 같은 수).
    fn lay_placed_table(
        &self,
        (section, para, control): (usize, usize, usize),
        old: &[(usize, usize, Arc<PlacedPiece>)],
    ) -> Option<Vec<PlacedPiece>> {
        let owner = self.document.sections.get(section)?;
        let table = self.body_table_at(section, para, control)?;
        let measured = self.measured_sections.get(section)?.get_measured_table(para, control)?;
        let whole = measured.whole.as_deref().filter(|whole| whole.fits(table))?;
        let _tabs = self.styles.section_tab_scope(owner.section_def.default_tab_spacing, self.dpi);
        let styles = self.styles.for_lists();
        let cx = ListCx { memo: Some(&self.list_memo), ..self.list_cx(&styles, owner) };
        let made;
        let spec = match &measured.spec {
            Some(spec) => &**spec,
            None => {
                made = table_spec(table, cx.styles).ok()?;
                &made
            }
        };
        let lay = |carry: Option<&TableCarry>, budget: Option<Hu>, force: bool| {
            match lay_page_piece(&cx, table, spec, whole, carry, budget, force) {
                Ok(TableOut::Placed { table, next, .. }) => Some((table, next)),
                _ => None,
            }
        };
        let mut carry: Option<TableCarry> = None;
        let mut out: Vec<PlacedPiece> = Vec::with_capacity(old.len());
        for (index, (_, _, piece)) in old.iter().enumerate() {
            if index > 0 && carry.is_none() {
                let mut empty = PlacedPiece { caption: None, caption_list: None, shape: whole.shape, ..(**piece).clone() };
                let record = &mut empty.record;
                (record.piece.more, record.piece.h, record.next, record.header) = (false, 0, None, None);
                record.piece.rows.clear();
                record.piece.slots.clear();
                record.contents.clear();
                out.push(empty);
                continue;
            }
            let from = carry.as_ref();
            // 새 자리에 첫 행도 안 들면 한 행은 둔다 — 다음 단으로 넘기는 것은 쪽 나눔의 일이다.
            let (table, next) = lay(from, piece.budget, index > 0).or_else(|| lay(from, piece.budget, true))?;
            let (table, next) = match next {
                Some(_) if index + 1 == old.len() => lay(from, None, true)?,
                next => (table, next),
            };
            let made = PlacedPiece::seated(table, next.clone(), piece.corner, piece.flow_after, piece.budget, whole.shape);
            out.push(PlacedPiece { anchor_line: piece.anchor_line, note_floor: piece.note_floor, ..made });
            carry = next;
        }
        Some(out)
    }

    /// 칸 하나를 지금 글로, 정해 둔 칸 높이마다 한 조각씩 이어 짠다. 마지막 조각은 남은 글을 모두 담는다.
    fn lay_cell_parts(&self, (section, para, control, cell, _): CellAt, heights: &[Hu]) -> Option<Vec<Arc<ListPiece>>> {
        let owner = self.document.sections.get(section)?;
        let Control::Table(table) = owner.paragraphs.get(para)?.controls.get(control)? else {
            return None;
        };
        let _tabs = self.styles.section_tab_scope(owner.section_def.default_tab_spacing, self.dpi);
        let styles = self.styles.for_lists();
        let cx = ListCx { memo: Some(&self.list_memo), ..self.list_cx(&styles, owner) };
        let spec = table_spec(table, cx.styles).ok()?;
        let at = spec.cells.get(cell)?;
        let edge = |column: u16| spec.col_edges.get(usize::from(column)).copied().unwrap_or(0);
        let w = edge(at.col + at.col_span) - spec.spacing - edge(at.col);
        let mut carry: Option<ListCarry> = None;
        let mut out: Vec<Arc<ListPiece>> = Vec::with_capacity(heights.len());
        for (index, height) in heights.iter().enumerate() {
            let flags = if carry.is_some() { RESUMED } else { 0 };
            let slot = Slot { cell: u32::try_from(cell).ok()?, w, flags, ..Slot::HOLE };
            let budget = (index + 1 < heights.len()).then_some(*height);
            let laid = EngineCells { cx: &cx, table, spec: &spec }.lay(slot.cell, &slot, budget, carry.as_ref()).ok()?;
            carry = laid.next;
            // 첫 줄도 안 드는 조각의 칸은 빈다. 글이 줄어 앞 조각에서 끝났으면 뒤 조각의 칸도 빈다.
            let empty = || Arc::new(ListPiece { piece: index as u16, paras: Vec::new(), lines: Vec::new(), objects: Vec::new(), used: 0, need: None });
            out.push(laid.list.unwrap_or_else(empty));
            if carry.is_none() {
                out.resize_with(heights.len(), empty);
                break;
            }
        }
        Some(out)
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
