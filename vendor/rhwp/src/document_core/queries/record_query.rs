//! [hwpx-cowork] 2026-12-23 새 구조로 짠 표(`renderer::list_layout`)의 커서·찾기가 읽는 자리 — 줄 경계와 칸 글이 놓인 쪽.
//!
//! 새 길은 칸 문단의 `line_segs` 를 고치지 않는다. 그래서 살아 있는 줄로 세면 화면은 여섯 줄인데 End·위아래 이동은 다섯 줄로
//! 안다(한/글 2022 실측 `sheets3/q22`). 여기 함수들은 쪽에 놓인 기록을 먼저 읽고, 기록이 없는 표(옛 길)에는 `None` 이나 받은 참조를 그대로
//! 돌려주어 부르는 쪽이 지금까지의 길로 간다. 스위치가 꺼져 있으면 기록을 찾지도 않는다.
use std::borrow::Cow;

use crate::document_core::{DocumentCore, TABLE_CAPTION_CELL_SENTINEL};
use crate::model::control::Control;
use crate::model::paragraph::{LineSeg, Paragraph};
use crate::model::shape::{ShapeObject, SizeCriterion};
use crate::model::table::Table;
use crate::renderer::list_layout::{
    axis_inserts, body_text_boxes, caption_list, lay_linked_boxes, lay_text_box, model_control, shares_of, table_spec, to_model, AxisInsert, CellLayer, EngineCells,
    LineRec, ListCx, ListPiece, Slot, TablePieceRecord, TableShape, TableSpec,
};

/// 칸 문단의 주소 한 마디 — (조판 부호, 칸, 칸 안 문단). 캡션의 칸 번호는 `TABLE_CAPTION_CELL_SENTINEL`.
type Step = (usize, usize, usize);

/// 화면에 놓인 표 조각 하나.
pub(super) struct Shown<'a> {
    /// 전역 쪽 번호. 나뉘지 않는 표의 기록은 측정이 들고 있어 쪽을 모른다.
    pub(super) page: Option<u32>,
    pub(super) record: &'a TablePieceRecord,
    pub(super) caption: Option<&'a ListPiece>,
}

impl<'a> Shown<'a> {
    /// 이 조각에 놓인 그 칸의 글. 되풀이하는 제목 행은 첫 조각에만 있다 — 뒤 조각의 띠(`record.header`)를 더하면 줄이 쪽 수만큼 는다.
    fn lists(&self, cell: usize) -> impl Iterator<Item = &'a ListPiece> + use<'a> {
        let record = self.record;
        let caption = self.caption.filter(|_| cell == TABLE_CAPTION_CELL_SENTINEL);
        let contents = record.contents.iter().filter(move |content| {
            cell != TABLE_CAPTION_CELL_SENTINEL && record.piece.slots[content.slot as usize].cell as usize == cell
        });
        caption.into_iter().chain(contents.map(|content| &*content.list))
    }
}

/// 놓인 가로 조각 하나.
pub(super) struct ShownLine {
    page: Option<u32>,
    pub(super) line: LineRec,
    /// 문단이 끝난 뒤 남은 빈 조각(글자 자리 = 문단 끝 표지 다음). 저장하는 줄에는 있지만 캐럿이 설 자리는 없다.
    tail: bool,
}

#[cfg(test)]
impl ShownLine {
    pub(super) fn at(line: LineRec) -> Self {
        Self { page: None, line, tail: false }
    }
}

/// 칸 조각들에 나뉘어 놓인 문단의 줄 전부. 앞이나 뒤가 빠졌으면(아직 놓지 않은 조각, 낡은 기록) `None`.
pub(super) fn placed_lines<'a>(lists: impl Iterator<Item = (Option<u32>, &'a ListPiece)>, para: usize) -> Option<Vec<ShownLine>> {
    let (mut out, mut whole) = (Vec::new(), false);
    for (page, list) in lists {
        let Some(part) = list.paras.iter().find(|part| part.para as usize == para) else {
            continue;
        };
        if part.first_seg as usize != out.len() {
            return None;
        }
        let lines = &list.lines[part.lines.start as usize..part.lines.end as usize];
        out.extend(lines.iter().map(|&line| ShownLine { page, line, tail: !part.more && line.utf16 > part.end }));
        whole = !part.more;
    }
    whole.then_some(out)
}

/// 놓인 줄 → 모델 글자 축의 줄. 안내 글 한가운데에서 시작하는 줄은 그 필드의 시작 부호 바로 뒤로 모인다.
fn caret_rows(inserts: &[AxisInsert], lines: &[ShownLine]) -> Vec<LineSeg> {
    lines
        .iter()
        .map(|ShownLine { line, .. }| LineSeg {
            text_start: to_model(inserts, line.utf16).0,
            vertical_pos: line.y,
            line_height: line.box_h,
            text_height: line.text_h,
            baseline_distance: line.baseline,
            line_spacing: line.spacing,
            column_start: line.x,
            segment_width: line.w,
            // 남기면 '모두 엔진이 지은 줄'로 읽힌다(옛 길의 표지).
            tag: line.tag & !LineSeg::TAG_IMPLEMENTATION_PROPERTY,
        })
        .collect()
}

fn with_rows(live: &Paragraph, rows: Vec<LineSeg>) -> Paragraph {
    let mut own = live.clone();
    own.replace_line_segs(rows);
    own
}

fn paragraphs_of(table: &Table, cell: usize) -> Option<&[Paragraph]> {
    if cell == TABLE_CAPTION_CELL_SENTINEL {
        return Some(&table.caption.as_ref()?.paragraphs);
    }
    Some(&table.cells.get(cell)?.paragraphs)
}

impl DocumentCore {
    /// 경로의 칸 문단을 화면에 놓인 줄로 바꾼 사본(글자 축은 모델). 옛 길 표이거나 줄 경계가 같으면 받은 참조 그대로다. 줄 수·줄 시작만 묻는
    /// 자리에 쓴다 — 저장할 줄이 아니다(축이 다르고, 줄 경계가 같을 때 높이는 기록의 것이 아니다).
    pub(crate) fn shown_paragraph<'a>(
        &self,
        section: usize,
        para: usize,
        path: &[Step],
        live: &'a Paragraph,
    ) -> Cow<'a, Paragraph> {
        let Some(mut lines) = self.record_lines(section, para, path) else {
            return Cow::Borrowed(live);
        };
        lines.retain(|line| !line.tail);
        let inserts = axis_inserts(live);
        let mut rows = caret_rows(&inserts, &lines);
        if !inserts.is_empty() {
            // 안내 글이나 모델이 싣지 않은 개체만 든 줄에는 캐럿이 설 자리가 없다. 앞 줄과 한 줄로 센다 — 남겨 두면 ↑ 가 그 줄에서 멈춘다.
            let starts = Self::build_line_char_starts(&with_rows(live, rows.clone()));
            let mut at = 0..rows.len();
            rows.retain(|_| {
                let i = at.next().unwrap_or(0);
                i == 0 || starts[i] != starts[i - 1] || lines[i].line.utf16 <= lines[i - 1].line.utf16
            });
        }
        let same = rows.len() == live.line_segs.len()
            && rows.iter().enumerate().all(|(i, row)| row.text_start == live.line_seg_text_start(i));
        if same || rows.is_empty() {
            return Cow::Borrowed(live);
        }
        Cow::Owned(with_rows(live, rows))
    }

    /// 본문 표의 칸 문단(`(문단, 부호, 칸, 칸 안 문단)`)에 거는 [`Self::shown_paragraph`]. 칸이 아니면 받은 그대로.
    pub(crate) fn shown_cell_paragraph<'a>(
        &self,
        section: usize,
        cell: Option<(usize, usize, usize, usize)>,
        live: &'a Paragraph,
    ) -> Cow<'a, Paragraph> {
        match cell {
            Some((para, control, cell, cell_para)) => {
                self.shown_paragraph(section, para, &[(control, cell, cell_para)], live)
            }
            None => Cow::Borrowed(live),
        }
    }

    /// [hwpx-cowork] 2026-12-26 연결된 글상자(`(문단, 부호)`)의 글이 놓일 수 있는 문단들 — 사슬의 상자가 놓인 문단이다. 받는 상자가 다른 쪽에 있으면 캐럿도 그 쪽에서 찾는다.
    pub(crate) fn linked_box_hosts(&self, section: usize, spot: (usize, usize)) -> Vec<usize> {
        let Some(owner) = self.document.sections.get(section) else { return Vec::new() };
        let boxes: Vec<_> = body_text_boxes(&owner.paragraphs)
            .filter_map(|(at, rect)| Some((at, rect.drawing.text_box.as_ref().filter(|text| text.linked_height.is_some())?.live_link)))
            .collect();
        let mut next = boxes.iter().find(|(at, _)| *at == spot).map_or(0, |(_, link)| link.next);
        let mut hosts = Vec::new();
        while let Some(((para, _), link)) = boxes.iter().find(|(_, link)| next != 0 && link.id == next).filter(|_| hosts.len() < boxes.len()) {
            hosts.push(*para);
            next = link.next;
        }
        hosts
    }

    /// 본문 표의 칸이 놓인 쪽(전역, 앞에서부터). 쪽에 새 길 조각이 없으면 `None` — 옛 길 표와, 쪽 항목 하나로 놓이는 나뉘지 않는 표다.
    ///
    /// `target`(칸 안 문단, 캐럿 자리)이 있으면 그 글자가 든 줄의 쪽만 낸다. 조각의 첫 글자 자리는 앞 조각 끝의 캐럿이기도 해서 앞 쪽도 함께,
    /// 앞 쪽 먼저 낸다. 조각의 컷은 새 길에서 '이어짐' 표지일 뿐이라 컷으로 쪽을 고르면 안 된다.
    pub(crate) fn record_pages(
        &self,
        section: usize,
        para: usize,
        (control, cell): (usize, usize),
        target: Option<(usize, usize)>,
    ) -> Option<Vec<u32>> {
        let pieces = self.placed_pieces(section, para, control);
        if pieces.is_empty() {
            return None;
        }
        if let Some((cell_para, offset)) = target.filter(|_| self.records_are_current(section) && self.placed_fits(section, para, control)) {
            let live = self.get_cell_paragraph_ref(section, para, control, cell, cell_para);
            let lines = placed_lines(pieces.iter().flat_map(|s| s.lists(cell).map(|l| (s.page, l))), cell_para);
            if let Some((live, mut lines)) = live.zip(lines) {
                lines.retain(|line| !line.tail);
                let starts = Self::build_line_char_starts(&with_rows(live, caret_rows(&axis_inserts(live), &lines)));
                // `compute_line_info_struct` 와 같은 줄을 고른다. 같은 자리에서 시작하는 줄이 앞에 더 있으면 그 앞 줄까지.
                let last = (1..starts.len()).take_while(|&i| offset >= starts[i]).last().unwrap_or(0);
                let first = (0..=last).rev().find(|&i| i == 0 || starts[i] != offset).unwrap_or(0);
                return Some(distinct(lines[first..=last].iter().filter_map(|line| line.page)));
            }
        }
        // 글자 자리를 믿을 수 없는 동안(미룬 쪽 나눔)은 그 문단이 놓였던 쪽을 먼저, 이어서 그 칸의 글이 있는 쪽 모두.
        let has_para = |s: &&Shown<'_>| {
            target.is_some_and(|(at, _)| s.lists(cell).any(|list| list.paras.iter().any(|part| part.para as usize == at)))
        };
        let has_text = |s: &&Shown<'_>| s.lists(cell).next().is_some();
        let has_box = |s: &&Shown<'_>| s.record.piece.slots.iter().any(|slot| slot.owned() && slot.cell as usize == cell);
        let of = |s: &Shown<'_>| s.page;
        let mut pages = distinct(
            pieces.iter().filter(has_para).filter_map(of).chain(pieces.iter().filter(has_text).filter_map(of)),
        );
        // 글이 없는 칸은 상자가 있는 쪽, 행에서 버려진 칸(열이 다 참)은 표가 놓인 쪽 모두.
        if pages.is_empty() {
            pages = distinct(pieces.iter().filter(has_box).filter_map(of));
        }
        if pages.is_empty() {
            pages = distinct(pieces.iter().filter_map(of));
        }
        Some(pages)
    }

    /// 이 표를 이미 짜 두었는가 — 구역 측정이나 쪽 목록에 기록이 있다.
    pub(crate) fn has_record(&self, section: usize, para: usize, control: usize) -> bool {
        self.shown_whole(section, para, control).is_some() || !self.placed_pieces(section, para, control).is_empty()
    }

    /// 쪽 기록이 지금 글의 것인가. 쪽 나눔을 미룬 동안에는 고치기 전 것이다.
    pub(crate) fn records_are_current(&self, section: usize) -> bool {
        self.dirty_sections.get(section) == Some(&false)
            && self.deferred_pagination_descriptor.is_none()
            && !self.typeset_tail_pending()
    }

    /// [hwpx-cowork] 2026-12-24 쪽에 놓인 조각이 모두 지금 표의 것인가(`PlacedPiece::fits`). 조각이 없으면 참이다 — 그때는 통째 기록이 답한다.
    fn placed_fits(&self, section: usize, para: usize, control: usize) -> bool {
        let Some(result) = self.pagination.get(section) else { return true };
        let columns = result.pages.iter().flat_map(|page| &page.column_contents);
        let mut pieces = columns.filter_map(|column| column.placement_records.get(&(para, control))?.piece.as_ref()).peekable();
        if pieces.peek().is_none() {
            return true;
        }
        let now = self.body_table_at(section, para, control).map(TableShape::of);
        pieces.all(|piece| Some(piece.shape) == now)
    }

    /// 쪽마다 놓인 새 길 조각, 앞에서부터 표가 끝나는 조각까지.
    pub(super) fn placed_pieces(&self, section: usize, para: usize, control: usize) -> Vec<Shown<'_>> {
        let mut out = Vec::new();
        let Some(result) = self.pagination.get(section) else {
            return out;
        };
        let before: usize = self.pagination[..section].iter().map(|result| result.pages.len()).sum();
        for (page, content) in (before as u32..).zip(&result.pages) {
            for column in &content.column_contents {
                let placed = column.placement_records.get(&(para, control)).and_then(|record| record.piece.as_ref());
                if let Some(piece) = placed {
                    out.push(Shown { page: Some(page), record: &piece.record, caption: piece.caption_list.as_deref() });
                    if !piece.record.piece.more {
                        return out;
                    }
                }
            }
        }
        out
    }

    /// 경로의 문단이 놓인 줄(목록의 글자 축, 놓인 차례). 겉 표가 옛 길이면 `None`.
    ///
    /// 기록이 낡았거나 문단 끝까지 놓이지 않았으면 그 칸만 높이 한도 없이 다시 짠다. 줄 경계는 글을 막는 개체가 조각을 넘지 않는 한 쪽 나눔과
    /// 무관하다. 이 갈래가 없으면 쪽 나눔을 미룬 입력 동안 End 가 고치기 전 글의 줄로 움직인다.
    fn record_lines(&self, section: usize, para: usize, path: &[Step]) -> Option<Vec<ShownLine>> {
        if let Some(lines) = self.text_box_lines(section, para, path) {
            return Some(lines);
        }
        let (&(control, cell, cell_para), outer) = path.split_last()?;
        let (&(root, ..), _) = path.split_first()?;
        let mut shown = self.placed_pieces(section, para, root);
        // [hwpx-cowork] 2026-12-24 앞 표의 기록은 읽지 않고 그 칸을 다시 짠다(`WholeTable::fits`).
        let mut current = self.records_are_current(section);
        if shown.is_empty() {
            let (whole, fits) = self.shown_whole(section, para, root)?;
            current &= fits;
            let whole = &whole.table;
            shown.push(Shown { page: None, record: &whole.record, caption: whole.caption_list.as_deref() });
        } else if current {
            current = self.placed_fits(section, para, root);
        }
        let mut host = self.document.sections.get(section)?.paragraphs.get(para)?;
        for (depth, &(control, cell, cell_para)) in outer.iter().enumerate() {
            let Control::Table(table) = host.controls.get(control)? else {
                return None;
            };
            host = paragraphs_of(table, cell)?.get(cell_para)?;
            // 기록의 부호 번호는 목록 조판이 읽은 사본의 차례다.
            let (inserts, inner) = (axis_inserts(host), path[depth + 1].0);
            let objects = shown.iter().flat_map(|s| s.lists(cell).map(|list| (s.page, list)));
            shown = objects
                .flat_map(|(page, list)| list.objects.iter().map(move |object| (page, object)))
                .filter(|(_, object)| {
                    object.key.para as usize == cell_para
                        && model_control(&inserts, object.key.control).map(usize::from) == Some(inner)
                })
                .filter_map(|(page, object)| {
                    let table = object.table.as_ref()?;
                    Some(Shown { page, record: &table.record, caption: table.caption_list.as_deref() })
                })
                .collect();
        }
        let Control::Table(table) = host.controls.get(control)? else {
            return None;
        };
        if current {
            let lists = shown.iter().flat_map(|s| s.lists(cell).map(|list| (s.page, list)));
            if let Some(lines) = placed_lines(lists, cell_para) {
                return Some(lines);
            }
        }
        let list = self.lay_cell_again(section, table, cell, outer.len(), None)?;
        placed_lines(std::iter::once((None, &*list)), cell_para)
    }

    /// [hwpx-cowork] 2026-12-26 글상자 목록(11단계)에 놓인 문단의 줄 — 글상자에 바로 든 문단과 그 안 표의 칸. 이 목록은 기록을 남기지 않으므로 그리기와 같은 함수로 지금 글을
    /// 짠다. 글상자의 저장 줄은 조판이 늘 버리므로 문단에 남은 줄로 세면 화면과 다르다.
    fn text_box_lines(&self, section: usize, para: usize, path: &[Step]) -> Option<Vec<ShownLine>> {
        let owner = self.document.sections.get(section)?;
        let mut host = owner.paragraphs.get(para)?;
        // 경로에서 가장 안쪽 글상자. 본문 표의 칸을 먼저 지났으면 본문이 놓는 개체의 자리를 모른다(`lay_text_box`).
        let (mut found, mut framed) = (None, true);
        for (depth, &(control, cell, index)) in path.iter().enumerate() {
            host = match host.controls.get(control)? {
                Control::Table(table) => {
                    framed &= found.is_some();
                    paragraphs_of(table, cell)?.get(index)?
                }
                Control::Shape(shape) => {
                    let ShapeObject::Rectangle(rect) = &**shape else { return None };
                    let own = rect.drawing.text_box.as_ref().filter(|_| cell == 0)?.paragraphs.get(index)?;
                    found = Some((depth, rect, own));
                    own
                }
                _ => return None,
            };
        }
        let (depth, rect, mut host) = found?;
        if rect.common.width_criterion != SizeCriterion::Absolute {
            return None;
        }
        let _tabs = self.styles.section_tab_scope(owner.section_def.default_tab_spacing, self.dpi);
        let styles = self.styles.for_lists();
        let cx = ListCx { memo: Some(&self.list_memo), ..self.list_cx(&styles, owner) };
        // 연결된 글상자는 사슬째 짠다 — 한 문단의 줄이 두 상자에 나뉘어 있을 수 있다.
        let linked = match depth {
            0 if rect.drawing.text_box.as_ref().is_some_and(|text| text.linked_height.is_some()) => {
                lay_linked_boxes(&cx, &owner.paragraphs)
            }
            _ => Default::default(),
        };
        let shares = shares_of(&linked, (para, path[0].0));
        let laid = if shares.is_empty() { lay_text_box(&cx, rect, rect.common.width as i32, framed) } else { None };
        let (mut lists, mut index): (Vec<&ListPiece>, _) = (shares.into_iter().chain(laid.as_ref()).map(|laid| &laid.list).collect(), path[depth].2);
        for &(control, cell, inner) in &path[depth + 1..] {
            let inserts = axis_inserts(host);
            let object = lists.iter().flat_map(|list| &list.objects).find(|object| {
                object.key.para as usize == index && model_control(&inserts, object.key.control).map(usize::from) == Some(control)
            })?;
            let made = object.table.as_ref()?;
            lists = vec![Shown { page: None, record: &made.record, caption: made.caption_list.as_deref() }.lists(cell).next()?];
            let Control::Table(table) = host.controls.get(control)? else { return None };
            host = paragraphs_of(table, cell)?.get(inner)?;
            index = inner;
        }
        if lists.is_empty() {
            return None;
        }
        placed_lines(lists.into_iter().map(|list| (None, list)), index)
    }

    /// 지금 글로 칸(또는 캡션) 하나를 한도 없이 짠다. 못 짜는 칸은 `None`(살아 있는 줄을 쓴다). `spec` = 이미 아는 표의 꼴.
    pub(super) fn lay_cell_again(
        &self,
        section: usize,
        table: &Table,
        cell: usize,
        depth: usize,
        spec: Option<&TableSpec>,
    ) -> Option<std::sync::Arc<ListPiece>> {
        let owner = self.document.sections.get(section)?;
        let _tabs = self.styles.section_tab_scope(owner.section_def.default_tab_spacing, self.dpi);
        let styles = self.styles.for_lists();
        let cx = ListCx { memo: Some(&self.list_memo), depth: u8::try_from(depth).ok()?, ..self.list_cx(&styles, owner) };
        let made;
        let spec = match spec {
            Some(spec) => spec,
            None => {
                made = table_spec(table, cx.styles).ok()?;
                &made
            }
        };
        // [hwpx-cowork] 2026-12-24 캡션도 칸처럼 지금 글로 짠다 — 미룬 입력의 줄 정보가 그림과 같은 줄을 본다.
        if cell == TABLE_CAPTION_CELL_SENTINEL {
            return caption_list(&cx, table, spec);
        }
        let at = spec.cells.get(cell)?;
        let edge = |column: u16| spec.col_edges.get(usize::from(column)).copied().unwrap_or(0);
        let slot = Slot {
            cell: u32::try_from(cell).ok()?,
            w: edge(at.col + at.col_span) - spec.spacing - edge(at.col),
            ..Slot::HOLE
        };
        EngineCells { cx: &cx, table, spec }.lay(slot.cell, &slot, None, None).ok()?.list
    }
}

fn distinct(pages: impl Iterator<Item = u32>) -> Vec<u32> {
    let mut out = Vec::new();
    for page in pages {
        if !out.contains(&page) {
            out.push(page);
        }
    }
    out
}

/// 기록은 손으로 만들어 넣는다. 줄 시작과 조각 경계의 값은 한/글 2022 기록(자리마다 시험지 이름)이고, 나머지는 약속(앞 쪽 먼저, 기록이 없으면
/// 지금 길 그대로)의 시험이다.

#[cfg(test)]
impl DocumentCore {
    /// 큰 표의 행 창·빠른 캐럿은 옛 조각의 컷으로 자리를 셈한다. 새 길로 놓인 표면 그 길로 가면 안 된다.
    pub(crate) fn placed_by_record(&self, section: usize, para: usize, control: usize) -> bool {
        !self.placed_pieces(section, para, control).is_empty()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::control::{Field, FieldType, GuideResidue};
    use crate::model::paragraph::FieldRange;
    use crate::model::shape::Caption;
    use crate::renderer::list_layout::{
        CellContent, NestedTable, ObjKey, ObjectRec, ParaRec, TablePiece, WholeTable, Wrap,
    };
    use crate::renderer::pagination::{PlacedPiece, PlacementRecord};
    use std::sync::Arc;

    fn field(json: &str, key: &str) -> usize {
        let at = json.find(&format!("\"{key}\":")).unwrap_or_else(|| panic!("{key}: {json}")) + key.len() + 3;
        json[at..].chars().take_while(char::is_ascii_digit).collect::<String>().parse().unwrap()
    }

    /// 본문 표 하나(칸마다 문단 하나). 조판이 지은 기록은 지운다.
    fn document(rows: u16, texts: &[&str]) -> (DocumentCore, usize, usize) {
        let mut core = DocumentCore::new_empty();
        core.create_blank_document_native().unwrap();
        let made = core.create_table_native(0, 0, 0, rows, 1).unwrap();
        let (para, control) = (field(&made, "paraIdx"), field(&made, "controlIdx"));
        for (cell, text) in texts.iter().enumerate().filter(|(_, text)| !text.is_empty()) {
            core.insert_text_in_cell_native(0, para, control, cell, 0, 0, text).unwrap();
        }
        core.paginate_if_needed();
        // 시험이 넣는 기록만 남긴다.
        core.measured_sections[0].tables.iter_mut().for_each(|table| table.whole = None);
        core.pagination[0].pages.iter_mut().flat_map(|page| &mut page.column_contents).for_each(|column| column.placement_records.clear());
        (core, para, control)
    }
    fn table_mut(core: &mut DocumentCore, para: usize, control: usize) -> &mut Table {
        match &mut core.document.sections[0].paragraphs[para].controls[control] {
            Control::Table(table) => table,
            _ => panic!("표가 아니다"),
        }
    }
    fn live(core: &DocumentCore, para: usize, control: usize, cell: usize) -> &Paragraph {
        core.get_cell_paragraph_ref(0, para, control, cell, 0).unwrap()
    }
    fn starts(p: &Paragraph) -> Vec<u32> {
        (0..p.line_segs.len()).map(|i| p.line_seg_text_start(i)).collect()
    }

    /// 문단 몫 하나: (문단, 앞 조각들이 쓴 줄 수, 줄 시작들, 끝, 다음 조각으로 이어짐).
    type Part<'a> = (u32, u32, &'a [u32], u32, bool);
    fn list(parts: &[Part<'_>]) -> ListPiece {
        let mut out = ListPiece { piece: 0, paras: vec![], lines: vec![], objects: vec![], used: 0, need: None };
        for &(para, first_seg, at, end, more) in parts {
            let from = out.lines.len() as u32;
            out.lines.extend(at.iter().map(|&utf16| LineRec {
                utf16,
                y: 0,
                box_h: 1000,
                text_h: 1000,
                baseline: 850,
                spacing: 600,
                body: 1000,
                top_extra: 0,
                x: 0,
                w: 10_500,
                tag: 393_216 | LineSeg::TAG_IMPLEMENTATION_PROPERTY,
            }));
            out.paras.push(ParaRec { para, first_seg, end, more, lines: from..out.lines.len() as u32 });
        }
        out
    }
    /// 칸 상자 (칸, 그 안의 글)들이 한 행씩 놓인 조각.
    fn record(more: bool, cells: Vec<(u32, Option<ListPiece>)>) -> TablePieceRecord {
        let slots = cells.iter().map(|&(cell, _)| Slot { cell, w: 11_520, ..Slot::HOLE }).collect();
        let contents = (0..).zip(cells).filter_map(|(slot, (_, list))| Some(CellContent { slot, list: Arc::new(list?) }));
        TablePieceRecord {
            piece: TablePiece { cols: 1, more, slots, ..Default::default() },
            need: None,
            col_edges: vec![],
            contents: contents.collect(),
            next: None,
            header: None,
        }
    }
    fn nested(record: TablePieceRecord, caption: Option<ListPiece>) -> NestedTable {
        NestedTable { frame: (0, 0), caption: None, record: Arc::new(record), caption_list: caption.map(Arc::new) }
    }
    /// 나뉘지 않는 표의 기록은 측정에 있다.
    fn put_whole(core: &mut DocumentCore, para: usize, control: usize, table: NestedTable) {
        let shape = TableShape::of(table_mut(core, para, control));
        let tables = &mut core.measured_sections[0].tables;
        let measured = tables.iter_mut().find(|t| (t.para_index, t.control_index) == (para, control)).unwrap();
        measured.whole = Some(Arc::new(WholeTable { table, size: (0, 0), setup: Default::default(), shape }));
    }
    /// 나뉘는 표의 기록은 쪽마다 있다. 첫 조각을 쪽 1 에 둔다.
    fn put_pieces(core: &mut DocumentCore, key: (usize, usize), records: Vec<TablePieceRecord>) {
        let shape = TableShape::of(table_mut(core, key.0, key.1));
        let pages = &mut core.pagination[0].pages;
        while pages.len() < records.len() + 1 {
            pages.push(pages[0].clone());
        }
        for (page, record) in pages[1..].iter_mut().zip(records) {
            page.column_contents[0].placement_records.insert(key, placed(record, shape));
        }
    }
    fn placed(record: TablePieceRecord, shape: TableShape) -> PlacementRecord {
        PlacementRecord {
            horizontal: 0..0,
            vertical: 0..0,
            layer: 0,
            z_order: 0,
            seq: 0,
            has_box: false,
            fragment: None,
            piece: Some(Arc::new(PlacedPiece {
                frame: (0, 0),
                corner: (0, 0),
                caption: None,
                caption_list: None,
                flow_after: 0,
                anchor_line: None,
                note_floor: None,
                budget: None,
                shape,
                record,
            })),
        }
    }

    #[test]
    fn a_table_without_a_record_keeps_the_live_paragraph_itself() {
        let (mut core, para, control) = document(2, &["가나다", "라마바"]);
        let untouched = |core: &DocumentCore| {
            let p = live(core, para, control, 0);
            assert!(std::ptr::eq(&*core.shown_paragraph(0, para, &[(control, 0, 0)], p), p));
            assert_eq!(core.record_pages(0, para, (control, 0), Some((0, 1))), None);
            assert!(!core.placed_by_record(0, para, control));
        };
        untouched(&core);
        put_whole(&mut core, para, control, nested(record(false, vec![(0, Some(list(&[(0, 0, &[0, 1], 3, false)])))]), None));
        put_pieces(&mut core, (para, control), vec![record(false, vec![(0, Some(list(&[(0, 0, &[0, 2], 3, false)])))])]);
        assert_eq!(starts(&core.shown_paragraph(0, para, &[(control, 0, 0)], live(&core, para, control, 0))), [0, 2]);
        // 줄 경계가 같으면 사본을 만들지 않는다.
        let p = live(&core, para, control, 1);
        assert!(matches!(core.shown_paragraph(0, para, &[(control, 1, 0)], p), Cow::Borrowed(_)));
    }

    // 한/글 `sheets3/q22` p32 의 칸 문단 5: 글자 하나 + 빈칸 30, 여섯 줄(0·2·9·16·23·30).
    #[test]
    fn line_end_and_vertical_moves_follow_the_lines_on_the_page() {
        let text = format!("가{}", " ".repeat(30));
        let (mut core, para, control) = document(2, &[&text, "나"]);
        let lines = |end: u32| Some(list(&[(0, 0, if end > 1 { &[0, 2, 9, 16, 23, 30] } else { &[0] }, end, false)]));
        put_whole(&mut core, para, control, nested(record(false, vec![(0, lines(31)), (1, lines(1))]), None));
        let info = |at| core.get_line_info_in_cell_native(0, para, control, 0, 0, at).unwrap();
        assert_eq!(info(25), r#"{"lineIndex":4,"lineCount":6,"charStart":23,"charEnd":30}"#);
        assert_eq!(info(31), r#"{"lineIndex":5,"lineCount":6,"charStart":30,"charEnd":31}"#);
        // 줄의 왼쪽 끝에서 ↑ 한 번 = 바로 앞 줄의 첫 글자.
        let cell = |cell| Some((para, control, cell, 0));
        let flat = core.move_vertical_native(0, 0, 30, -1, 0.0, cell(0)).unwrap();
        assert_eq!(field(&flat, "charOffset"), 23, "{flat}");
        let path = DocumentCore::format_path_json(&[(control, 0, 0)]);
        let by_path = core.move_vertical_by_path_native(0, para, &path, 30, -1, 0.0).unwrap();
        assert_eq!(field(&by_path, "charOffset"), 23, "{by_path}");
        // 아래 칸에서 ↑ = 위 칸의 마지막 줄.
        let up = core.move_vertical_native(0, 0, 0, -1, 0.0, cell(1)).unwrap();
        assert_eq!((field(&up, "cellIndex"), field(&up, "charOffset")), (0, 30), "{up}");
        let path = DocumentCore::format_path_json(&[(control, 1, 0)]);
        let up = core.move_vertical_by_path_native(0, para, &path, 0, -1, 0.0).unwrap();
        assert_eq!((field(&up, "cellIndex"), field(&up, "charOffset")), (0, 30), "{up}");
    }

    // 문단이 끝난 뒤 남은 가로 조각(한/글 q06: 글자 자리 = 끝 표지 다음)은 줄로 세지 않는다.
    #[test]
    fn a_leftover_span_after_the_paragraph_end_is_not_a_line() {
        let (mut core, para, control) = document(1, &["가나다"]);
        put_whole(&mut core, para, control, nested(record(false, vec![(0, Some(list(&[(0, 0, &[0, 2, 4], 3, false)])))]), None));
        let p = live(&core, para, control, 0);
        let shown = core.shown_paragraph(0, para, &[(control, 0, 0)], p);
        assert_eq!(starts(&shown), [0, 2]);
        assert!(shown.line_segs.iter().all(|seg| seg.tag == 393_216), "엔진이 지은 줄의 표지는 떼어 낸다");
    }

    // 안내 글(목록 축에만 있다)이 세 줄에 걸친 문단. 캐럿이 설 수 있는 줄은 앞 글의 줄과 뒤 글의 줄 둘이다.
    #[test]
    fn lines_inside_a_guide_text_come_back_to_the_model_axis() {
        let (mut core, para, control) = document(1, &["가나다라"]);
        let p = &mut table_mut(&mut core, para, control).cells[0].paragraphs[0];
        let guide_residue = Some(GuideResidue { text: "여기를누르세요".into(), char_shape_id: 0 });
        p.controls.push(Control::Field(Field { field_type: FieldType::ClickHere, guide_residue, ..Field::default() }));
        p.field_ranges.push(FieldRange { start_char_idx: 2, end_char_idx: 2, control_idx: 0, ..Default::default() });
        p.char_offsets[2..].iter_mut().for_each(|offset| *offset += 16);
        p.char_count += 16;
        // 모델: 가 0 나 1 필드 2–17 다 18 라 19. 목록: 안내 글 10–16, 필드 끝 17–24, 다 25 라 26.
        let lines = Some(list(&[(0, 0, &[0, 12, 15, 25], 27, false)]));
        put_whole(&mut core, para, control, nested(record(false, vec![(0, lines)]), None));
        let info = |at| core.get_line_info_in_cell_native(0, para, control, 0, 0, at).unwrap();
        assert_eq!(info(1), r#"{"lineIndex":0,"lineCount":2,"charStart":0,"charEnd":2}"#);
        assert_eq!(info(3), r#"{"lineIndex":1,"lineCount":2,"charStart":2,"charEnd":4}"#);
    }

    // 한/글 `resaved/q04_keep` p21 의 칸 문단 12: 둘째 조각이 글자 4 에서 시작한다. `q02` p11: 문단 22 까지 첫 조각, 23 부터 둘째.
    #[test]
    fn a_caret_is_on_the_page_of_its_line_and_on_both_at_a_cut() {
        let (mut core, para, control) = document(3, &["가나다라마바사아자차카타파하가나", "", "제목"]);
        let table = table_mut(&mut core, para, control);
        let next = table.cells[0].paragraphs[0].clone();
        table.cells[0].paragraphs.push(next);
        let mut second = record(
            true,
            vec![(0, Some(list(&[(0, 1, &[4, 8, 12], 16, false)]))), (1, None)],
        );
        // 되풀이 제목은 뒤 조각의 띠로만 있다.
        second.header = Some(Arc::new(record(false, vec![(2, Some(list(&[(0, 0, &[0], 2, false)])))])));
        let third = record(false, vec![(0, Some(list(&[(1, 0, &[0], 16, false)])))]);
        let title = Some(list(&[(0, 0, &[0], 2, false)]));
        let first = record(true, vec![(2, title), (0, Some(list(&[(0, 0, &[0], 4, true)])))]);
        put_pieces(&mut core, (para, control), vec![first, second, third]);
        let pages = |core: &DocumentCore, cell, target| core.find_pages_for_cell_position(0, para, control, cell, target).unwrap();
        for (offset, expected) in [(0, &[1][..]), (3, &[1]), (4, &[1, 2]), (5, &[2]), (8, &[2]), (16, &[2])] {
            assert_eq!(pages(&core, 0, Some((0, offset))), expected, "자리 {offset}");
        }
        // 문단 사이에서 나뉘면 뒤 문단의 첫 자리는 뒤 쪽뿐이다.
        assert_eq!(pages(&core, 0, Some((1, 0))), [3]);
        assert_eq!(pages(&core, 0, None), [1, 2, 3]);
        assert_eq!(pages(&core, 1, None), [2], "글이 없는 칸은 상자가 있는 쪽");
        assert_eq!(pages(&core, 2, None), [1], "되풀이 제목은 첫 조각의 것");
        // 쪽 나눔을 미룬 동안은 글자 자리를 믿지 않는다: 그 문단이 놓였던 쪽부터, 칸의 쪽 모두.
        core.dirty_sections[0] = true;
        assert_eq!(pages(&core, 0, Some((0, 5))), [1, 2, 3]);
        assert_eq!(pages(&core, 0, Some((1, 5))), [3, 1, 2]);
    }

    #[test]
    fn a_paragraph_cut_between_pieces_keeps_all_its_lines() {
        let (mut core, para, control) = document(1, &["가나다라마바사아"]);
        let part = |more, part| record(more, vec![(0, Some(list(&[part])))]);
        let (first, second) = ((0, 0, &[0, 3][..], 5, true), (0, 2, &[5][..], 8, false));
        put_pieces(&mut core, (para, control), vec![part(true, first), part(false, second)]);
        let count = |core: &DocumentCore| starts(&core.shown_paragraph(0, para, &[(control, 0, 0)], live(core, para, control, 0)));
        assert_eq!(count(&core), [0, 3, 5]);
        // 뒤 조각이 없으면(아직 놓지 않음) 기록을 쓰지 않고 칸을 다시 짠다 — 이 글은 넓은 칸의 한 줄이다.
        core.pagination[0].pages[2].column_contents[0].placement_records.clear();
        assert_eq!(count(&core), [0]);
    }

    #[test]
    fn a_table_inside_a_cell_is_found_through_its_object() {
        let (mut core, para, control) = document(1, &["겉"]);
        let (inner, ..) = document(1, &["가나다라마"]);
        let made = inner.document.sections[0].paragraphs.iter().find_map(|p| p.controls.iter().find(|c| matches!(c, Control::Table(_))));
        let host = &mut table_mut(&mut core, para, control).cells[0].paragraphs[0];
        host.controls.push(made.unwrap().clone());
        let step = host.controls.len() - 1;
        let mut outer = list(&[(0, 0, &[0], 1, false)]);
        let own = nested(record(false, vec![(0, Some(list(&[(0, 0, &[0, 3], 5, false)])))]), None);
        outer.objects.push(ObjectRec {
            key: ObjKey { para: 0, control: step as u16 },
            piece: 0,
            inline: false,
            wrap: Wrap::TopBottom,
            more: false,
            x: 0,
            y: 0,
            w: 0,
            h: 0,
            table: Some(own),
        });
        put_whole(&mut core, para, control, nested(record(false, vec![(0, Some(outer))]), None));
        let path = [(control, 0, 0), (step, 0, 0)];
        let p = core.resolve_paragraph_by_path(0, para, &path).unwrap();
        assert_eq!(starts(&core.shown_paragraph(0, para, &path, p)), [0, 3]);
    }

    #[test]
    fn a_caption_reads_the_rows_kept_beside_the_table() {
        let (mut core, para, control) = document(1, &["가나다"]);
        let table = table_mut(&mut core, para, control);
        let paragraphs = table.cells[0].paragraphs.clone();
        table.caption = Some(Caption { paragraphs, ..Default::default() });
        let own = record(false, vec![(0, Some(list(&[(0, 0, &[0], 3, false)])))]);
        put_whole(&mut core, para, control, nested(own, Some(list(&[(0, 0, &[0, 2], 3, false)]))));
        let info = core.get_line_info_in_cell_native(0, para, control, TABLE_CAPTION_CELL_SENTINEL, 0, 1).unwrap();
        assert_eq!(info, r#"{"lineIndex":0,"lineCount":2,"charStart":0,"charEnd":2}"#);
    }

    // 쪽 나눔을 미룬 입력 바로 뒤의 End: 기록은 앞 글의 것이고, 살아 있는 줄은 옛 채움의 것이라 둘 다 읽지 않는다.
    #[test]
    fn an_edit_with_pagination_put_off_lays_the_cell_again() {
        let (mut core, para, control) = document(1, &["가"]);
        put_whole(&mut core, para, control, nested(record(false, vec![(0, Some(list(&[(0, 0, &[0], 1, false)])))]), None));
        core.insert_text_in_cell_native_deferred_pagination(0, para, control, 0, 0, 1, "\n나다").unwrap();
        let p = &mut table_mut(&mut core, para, control).cells[0].paragraphs[0];
        let one = p.line_segs[..1].to_vec();
        p.replace_line_segs(one);
        let info = |at| core.get_line_info_in_cell_native(0, para, control, 0, 0, at).unwrap();
        assert_eq!(info(0), r#"{"lineIndex":0,"lineCount":2,"charStart":0,"charEnd":1}"#);
        assert_eq!(info(3), r#"{"lineIndex":1,"lineCount":2,"charStart":2,"charEnd":4}"#);
    }

}
