//! [hwpx-cowork] 2026-12-23 새 구조로 짠 표(`renderer::list_layout`)를 파일에 적는 자리 — 저장 사본의 칸 줄·표 높이·칸 값을 기록의 것으로 바꾼다.
//!
//! 새 길은 칸 문단의 `line_segs` 를 고치지 않아서, 글을 고친 칸의 살아 있는 줄은 엔진의 옛 채움이 지은 것이다. 그대로 적으면 한/글도 우리도 다시 열 때
//! 그 줄을 저장 줄로 받아 화면과 다른 줄이 된다. 한/글이 다시 저장한 파일(표 294개·칸 줄 4,891개)의 줄은 메모리의 칸 조각 줄
//! 그대로이고(세로 자리는 칸 조각마다 0 부터), 표 높이는 **첫 조각**의 틀 높이다.
//!
//! 파일의 줄을 그대로 가진 칸은 바꾸지 않는다. 바꿀 것이 없으면 계획이 비고, 저장은 지금까지의 길을 지난다. 스위치가 꺼져 있으면 아무것도 보지 않는다.
use super::record_query::{placed_lines, ShownLine, Shown};
use crate::document_core::tac_host_rows::{fit_host_row, host_spacing, Shift};
use crate::document_core::{DocumentCore, TABLE_CAPTION_CELL_SENTINEL};
use crate::model::control::Control;
use crate::model::document::Document;
use crate::model::paragraph::{LineSeg, Paragraph};
use crate::model::shape::SizeCriterion;
use crate::model::table::{Cell, Table};
use crate::model::HwpUnit;
use crate::renderer::list_layout::{axis_inserts, model_control, to_file, Hu, ListPiece};
use crate::renderer::px_to_hwpunit;
use crate::serializer::keeps_line_partition;
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SaveTarget {
    Hwpx,
    Hwp,
}

/// 저장 사본에 적을 것 모두. 비었으면 사본을 만들 까닭이 없다.
#[derive(Debug, Default)]
pub(crate) struct RecordWrites {
    /// 저장기가 원래 줄이 없던 문단의 줄(구현 태그)을 빼는가 — HWPX 와, HWPX 의 저장 줄 계약을 물려받는 HWP. 나머지 HWP 저장기는 싣는다.
    drops_built: bool,
    tables: Vec<RecordWrite>,
    /// 표가 놓인 본문 줄을 맞출 표 — (구역, 문단, 부호), 표 틀 높이, 위·아래 캡션이 간격까지 합쳐 더 차지하는 높이.
    /// 마지막은 고친 표인가 — 아니면 밀린 본문의 쪽 원점은 파일의 것을 둔다.
    hosts: Vec<((usize, usize, usize), (Hu, Hu, Option<Hu>), bool)>,
}

/// 표 하나에 적을 것.
#[derive(Debug)]
struct RecordWrite {
    /// 본문 표의 (구역, 문단, 부호).
    root: (usize, usize, usize),
    /// 안쪽 표까지의 마디들 — (칸, 칸 안 문단, 부호).
    path: Vec<(usize, usize, usize)>,
    /// 첫 조각의 틀 높이. 고친 표에만 있다.
    height: Option<HwpUnit>,
    cells: Vec<CellWrite>,
}
#[derive(Debug)]
struct CellWrite {
    cell: usize,
    /// 여는 단계가 고쳐 적은 칸 여백·크기를 한/글이 쓰는 값으로.
    values: bool,
    lines: Vec<(usize, Vec<LineSeg>)>,
}

/// 문단 줄의 처지.
struct Lines {
    /// 저장기가 이 문단의 줄을 파일에 적는가. 원래 줄이 없던 문단, 탭 폭을 아직 모르는 문단은 안 적어 읽는 쪽이 새로 짓게 한다.
    kept: bool,
    /// 파일의 줄이 아닌가.
    rebuilt: bool,
    /// 그 까닭이 편집인가(여는 단계가 새로 지은 줄이면 파일 줄의 사본이 옆에 있다).
    edited: bool,
}
fn lines_of(p: &Paragraph, drops_built: bool) -> Lines {
    let synthetic = |seg: &LineSeg| seg.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0;
    // 여는 단계가 새로 지은 줄도 엔진의 표지를 달지만, 파일 줄의 사본이 옆에 있으면 줄이 있던 문단이다.
    let had_none = p.file_lines.is_none() && p.line_segs.iter().all(synthetic);
    let kept = !p.line_segs.is_empty() && keeps_line_partition(p, drops_built) && !(drops_built && had_none);
    let rebuilt = kept && (p.file_rows.is_some() || p.file_lines.is_some());
    Lines { kept, rebuilt, edited: rebuilt && p.file_lines.is_none() }
}

/// 놓인 줄 → 저장할 줄. 글자 자리는 파일에 적는 안내 글까지 센 축이고, 파일에서 읽은 짧은 축의 문단은 그 축을 지킨다.
fn saved_rows(p: &Paragraph, lines: &[ShownLine]) -> Vec<LineSeg> {
    let inserts = axis_inserts(p);
    let shift = p.line_seg_text_start_of(1) - 1;
    lines
        .iter()
        .map(|ShownLine { line, .. }| LineSeg {
            text_start: to_file(&inserts, line.utf16).saturating_sub(shift),
            vertical_pos: line.y,
            line_height: line.box_h,
            text_height: line.text_h,
            baseline_distance: line.baseline,
            line_spacing: line.spacing,
            column_start: line.x,
            segment_width: line.w,
            tag: line.tag & !LineSeg::TAG_IMPLEMENTATION_PROPERTY,
        })
        .collect()
}

/// 문단에 남은 줄이 화면에 놓인 줄과 다른가(세로 자리와 표지는 안 본다). 칸 폭을 고치면 새 길은 그 칸의 저장 줄을 버리고 새로 짓지만 문단에는 옛 줄이
/// 남아 있다.
fn stale_rows(p: &Paragraph, index: usize, placed: &[(Option<u32>, &ListPiece)]) -> bool {
    let Some(own) = placed_lines(placed.iter().copied(), index).filter(|own| !own.is_empty()) else { return false };
    let own = saved_rows(p, &own);
    let key = |s: &LineSeg| (s.text_start, s.line_height, s.text_height, s.baseline_distance, s.line_spacing, s.column_start, s.segment_width);
    own.len() != p.line_segs.len() || own.iter().zip(&p.line_segs).any(|(ours, had)| key(ours) != key(had))
}

/// 여는 단계가 고쳐 적은 폭을 파일의 폭으로 되돌릴 수 있는 표인가. 기준에 맞춰 펴는 상대 폭 표는 거꾸로 파일의 폭이 모델에 남아 있다.
fn widths_were_changed(table: &Table) -> bool {
    table.common.width_criterion == SizeCriterion::Absolute
}
fn has_hangul_values(table: &Table, cell: &Cell) -> bool {
    let (ours, hangul) = (&cell.padding, cell.hangul_padding());
    (ours.left, ours.right, ours.top, ours.bottom) != (hangul.left, hangul.right, hangul.top, hangul.bottom)
        || cell.hangul_height() != cell.height
        || (widths_were_changed(table) && cell.hangul_width() != cell.width)
}

struct Planner<'a> {
    drops_built: bool,
    root: (usize, usize, usize),
    /// 이 본문 표가 편집으로 다시 조판됐다고 표시됐는가.
    marked: bool,
    out: &'a mut Vec<RecordWrite>,
}
impl Planner<'_> {
    /// 표 하나와 그 안의 표들. 고친 표인지 돌려준다 — 안쪽 표가 자라면 바깥 칸의 줄과 표 높이도 파일의 것이 아니다.
    fn table(&mut self, table: &Table, shown: &[Shown<'_>], path: &mut Vec<(usize, usize, usize)>) -> bool {
        let mut lists: HashMap<usize, Vec<(Option<u32>, &ListPiece)>> = HashMap::new();
        for piece in shown {
            for content in &piece.record.contents {
                let cell = piece.record.piece.slots[content.slot as usize].cell as usize;
                lists.entry(cell).or_default().push((piece.page, &content.list));
            }
            if let Some(caption) = piece.caption {
                lists.entry(TABLE_CAPTION_CELL_SENTINEL).or_default().push((piece.page, caption));
            }
        }
        let first = shown.iter().map(|piece| &piece.record.piece).find(|piece| piece.k == 0);
        let height = first.and_then(|piece| HwpUnit::try_from(piece.h).ok()).filter(|h| *h != table.common.height);
        // 행·열·칸 크기만 고친 표는 글을 다시 조판하지 않아 문단에 표시가 없다. 표가 스스로 말한다.
        let mut edited = (self.marked && height.is_some()) || table.reshaped;
        let mut cells = Vec::new();
        let caption = table.caption.as_ref().map(|caption| (TABLE_CAPTION_CELL_SENTINEL, &caption.paragraphs, None));
        let owned = table.cells.iter().enumerate().map(|(at, cell)| (at, &cell.paragraphs, Some(cell)));
        for (at, paragraphs, cell) in owned.chain(caption) {
            let placed = lists.get(&at).map_or(&[][..], |lists| lists);
            let mut rebuilt = false;
            for (index, p) in paragraphs.iter().enumerate() {
                let lines = lines_of(p, self.drops_built);
                rebuilt |= lines.rebuilt || (table.reshaped && lines.kept && stale_rows(p, index, placed));
                edited |= lines.edited;
                if p.controls.iter().any(|control| matches!(control, Control::Table(_))) {
                    let inner = self.inside(p, (at, index), placed, path);
                    rebuilt |= inner;
                    edited |= inner;
                }
            }
            let mut lines = Vec::new();
            for (index, p) in paragraphs.iter().enumerate().filter(|_| rebuilt) {
                if !lines_of(p, self.drops_built).kept {
                    continue;
                }
                // 놓인 줄이 없으면(놓이지 않은 조각) 있던 줄을 둔다.
                let own = placed_lines(placed.iter().copied(), index).filter(|own| !own.is_empty());
                if let Some(own) = own {
                    lines.push((index, saved_rows(p, &own)));
                }
            }
            let values = cell.is_some_and(|cell| has_hangul_values(table, cell));
            if values || !lines.is_empty() {
                cells.push(CellWrite { cell: at, values, lines });
            }
        }
        let height = height.filter(|_| edited);
        if height.is_some() || !cells.is_empty() {
            self.out.push(RecordWrite { root: self.root, path: path.clone(), height, cells });
        }
        edited
    }

    /// 칸 문단 하나에 든 표들.
    fn inside(
        &mut self,
        p: &Paragraph,
        (cell, index): (usize, usize),
        placed: &[(Option<u32>, &ListPiece)],
        path: &mut Vec<(usize, usize, usize)>,
    ) -> bool {
        let inserts = axis_inserts(p);
        let mut edited = false;
        for (control, owned) in p.controls.iter().enumerate() {
            let Control::Table(table) = owned else { continue };
            let shown: Vec<Shown<'_>> = placed
                .iter()
                .flat_map(|(page, list)| list.objects.iter().map(move |object| (*page, object)))
                .filter(|(_, object)| {
                    object.key.para as usize == index
                        && model_control(&inserts, object.key.control).map(usize::from) == Some(control)
                })
                .filter_map(|(page, object)| {
                    let table = object.table.as_ref()?;
                    Some(Shown { page, record: &table.record, caption: table.caption_list.as_deref() })
                })
                .collect();
            if !shown.is_empty() {
                path.push((cell, index, control));
                edited |= self.table(table, &shown, path);
                path.pop();
            }
        }
        edited
    }
}

impl DocumentCore {
    /// 새 길로 짠 본문 표인가. 저장의 옛 되쓰기(행 합 높이·쪽 경계의 되감김)는 이런 표를 건드리지 않는다.
    pub(crate) fn laid_by_record(&self, section: usize, para: usize, control: usize) -> bool {
        self.table_route().0 != 0
            && (self
                .measured_sections
                .get(section)
                .and_then(|measured| measured.get_measured_table(para, control))
                .is_some_and(|measured| measured.is_record())
                || self.placed_by_record(section, para, control))
    }

    /// 저장 사본에 적을 것. 파일의 줄이 아닌 줄이 든 칸은 그 칸의 문단 모두(저장기가 줄을 적는 것만), 고친 표는 높이도.
    ///
    /// 쪽 나눔을 미룬 동안에는 본문 글자처럼 표만 지금 글로 다시 재서 적는다 — 떠 있는 표의 조각 경계는 쪽을 나눠야 알 수 있다.
    pub(crate) fn record_writes(&self, target: SaveTarget) -> RecordWrites {
        if self.table_route().0 == 0 {
            return RecordWrites::default();
        }
        let drops_built = target == SaveTarget::Hwpx || self.hwp_keeps_hwpx_lines();
        let (mut out, mut hosts) = (Vec::new(), Vec::new());
        for (section, owner) in self.document.sections.iter().enumerate() {
            // 원본 스트림을 그대로 내는 구역이다.
            if target == SaveTarget::Hwp && owner.raw_stream.is_some() {
                continue;
            }
            let fresh = if self.records_are_current(section) { None } else { self.record_tables(section) };
            let measured: HashMap<_, _> = self
                .measured_sections
                .get(section)
                .filter(|_| self.records_are_current(section))
                .into_iter()
                .flat_map(|measured| &measured.tables)
                .filter_map(|table| Some(((table.para_index, table.control_index), &**table.whole.as_ref()?)))
                .collect();
            for (para, host) in owner.paragraphs.iter().enumerate() {
                for (control, owned) in host.controls.iter().enumerate() {
                    let Control::Table(table) = owned else { continue };
                    let whole = match &fresh {
                        Some(tables) => tables.get(para, control).and_then(|made| Some(&*made.as_ref().ok()?.whole)),
                        None => measured.get(&(para, control)).copied(),
                    };
                    // [hwpx-cowork] 2026-12-24 앞 표의 기록이면 적지 않는다. 지금 표로 다시 짠다.
                    let remade = whole.filter(|whole| !whole.fits(table)).and_then(|_| self.record_host(section, para));
                    let whole = match &remade {
                        Some(tables) => tables.get(0, control).and_then(|made| Some(&*made.as_ref().ok()?.whole)),
                        None => whole,
                    };
                    let mut shown = match &fresh {
                        Some(_) => Vec::new(),
                        None => self.placed_pieces(section, para, control),
                    };
                    let mut seat = None;
                    if let (true, Some(whole)) = (shown.is_empty(), whole) {
                        seat = Some(whole.seat(table));
                        let (record, caption) = (&whole.table.record, whole.table.caption_list.as_deref());
                        shown.push(Shown { page: None, record, caption });
                    }
                    if shown.is_empty() {
                        continue;
                    }
                    let marked = self.table_text_reflowed_path_exists(section, para, control);
                    let mut planner = Planner { drops_built, root: (section, para, control), marked, out: &mut out };
                    let edited = planner.table(table, &shown, &mut Vec::new());
                    // 여는 단계가 지은 줄에는 옛 길로 잰 표 높이가 들어 있다. HWP 저장기는 그 줄을 싣는다.
                    let built = |p: &Paragraph| p.line_segs.iter().any(|seg| seg.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0);
                    if let Some((height, extra)) = seat.filter(|_| edited || (!drops_built && built(host))) {
                        // 쪽 나눔을 미룬 동안에는 지난 쪽 나눔이 앉힌 크기(표 + 캡션 몫)가 측정에 남아 있다(`put_record_host`).
                        let laid = self.measured_sections.get(section).and_then(|m| m.get_measured_table(para, control));
                        let laid = laid.map(|laid| px_to_hwpunit(laid.total_height, self.dpi));
                        hosts.push(((section, para, control), (height, extra, laid), edited));
                    }
                }
            }
        }
        RecordWrites { drops_built, tables: out, hosts }
    }

    /// HWP 로 내보낸 파일이 HWPX 의 저장 줄 계약(원래 줄이 없던 문단은 줄 없음)을 지니는가 — `try_convert_if_hwpx_source` 가 붙이는 표지와 같은 조건.
    fn hwp_keeps_hwpx_lines(&self) -> bool {
        use crate::model::document::{HWP3_ORIGIN_HWPX_MARKER_PATH, HWP5_ORIGIN_HWPX_MARKER_PATH, HWPX_ORIGIN_STREAM_PATH};
        let document = &self.document;
        let marked = document.extra_streams.iter().any(|(path, _)| path == HWPX_ORIGIN_STREAM_PATH);
        document.hwpx_origin_keeps_source_lines()
            || (self.source_format == crate::parser::FileFormat::Hwpx
                && !marked
                && document.hwpx_aux_entry(HWP5_ORIGIN_HWPX_MARKER_PATH).is_none()
                && document.hwpx_aux_entry(HWP3_ORIGIN_HWPX_MARKER_PATH).is_none())
    }
}

impl RecordWrites {
    pub(crate) fn is_empty(&self) -> bool {
        self.tables.is_empty() && self.hosts.is_empty()
    }

    /// 저장 사본에 적는다. 사본의 문단·표 차례는 살아 있는 문서와 같아야 한다.
    pub(crate) fn apply(self, snapshot: &mut Document, core: &DocumentCore) {
        // 줄이 표의 옛 높이를 담고 있는지 보므로 표 높이보다 먼저 맞춘다.
        for ((section, para, control), (height, extra, laid), edited) in self.hosts {
            let Some(owner) = snapshot.sections.get_mut(section) else { continue };
            let spacing = host_spacing(&core.styles, core.dpi);
            let moved = fit_host_row(&mut owner.paragraphs, (para, control), height, extra, laid, !self.drops_built, Shift::Saved, spacing);
            for at in moved.into_iter().flatten().chain([para]).filter(|_| !edited) {
                let live = core.document.sections.get(section).and_then(|live| live.paragraphs.get(at));
                owner.paragraphs[at].stored_flow_shifted = live.is_some_and(|live| live.stored_flow_shifted);
                owner.paragraphs[at].stored_flow_moved = live.map_or(0, |live| live.stored_flow_moved);
            }
        }
        for write in self.tables {
            let (section, para, control) = write.root;
            let Some(section) = snapshot.sections.get_mut(section) else { continue };
            let mut host = section.paragraphs.get_mut(para);
            let mut at = control;
            for &(cell, index, next) in &write.path {
                host = host
                    .and_then(|p| table_mut(p, at))
                    .and_then(|table| paragraphs_mut(table, cell))
                    .and_then(|paragraphs| paragraphs.get_mut(index));
                at = next;
            }
            let Some(table) = host.and_then(|p| table_mut(p, at)) else { continue };
            if let Some(height) = write.height {
                table.sync_ctrl_height(height);
            }
            let widths = widths_were_changed(table);
            for CellWrite { cell, values, lines } in write.cells {
                if let Some(cell) = table.cells.get_mut(cell).filter(|_| values) {
                    write_hangul_values(cell, widths);
                }
                let Some(paragraphs) = paragraphs_mut(table, cell) else { continue };
                for (index, rows) in lines {
                    if let Some(p) = paragraphs.get_mut(index) {
                        let shift = p.line_seg_text_start_of(1) - 1;
                        p.replace_line_segs(rows);
                        p.hwpx_axis_shift = shift;
                    }
                }
            }
        }
    }
}

/// 여는 단계가 고친 칸 값을 한/글이 쓰는 값으로. 그대로 적으면 다시 열 때 원래 값을 알 길이 없어 칸 높이와 열 격자가 달라진다. 음수 여백은 HWPX
/// 저장기가 `as_hangul` 과 견줘 파일의 꼴(부호 없는 32비트)로 적는다.
fn write_hangul_values(cell: &mut Cell, widths: bool) {
    cell.padding = cell.hangul_padding();
    cell.height = cell.hangul_height();
    let width = cell.hangul_width();
    if widths && width != cell.width {
        cell.shift_text_area_width(i64::from(width) - i64::from(cell.width));
        cell.width = width;
    }
}

fn table_mut(p: &mut Paragraph, control: usize) -> Option<&mut Table> {
    match p.controls.get_mut(control)? {
        Control::Table(table) => Some(table),
        _ => None,
    }
}
fn paragraphs_mut(table: &mut Table, cell: usize) -> Option<&mut Vec<Paragraph>> {
    if cell == TABLE_CAPTION_CELL_SENTINEL {
        return Some(&mut table.caption.as_mut()?.paragraphs);
    }
    Some(&mut table.cells.get_mut(cell)?.paragraphs)
}

#[cfg(test)]
mod tests;
