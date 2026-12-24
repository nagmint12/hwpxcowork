//! [hwpx-cowork] 2026-12-23 표 조각 하나를 짜는 고리.
//!
//! 행을 하나씩 만들고 칸을 짜서 받을지 정한 뒤 아래끝을 맞춘다. 앞 조각에서 읽는 것은
//! `TableCarry` 뿐이고 아무 상태도 바꾸지 않는다. 행·슬롯·크기·이어짐·제목 띠와
//! 칸에 넘기는 한도는 시험지로 한/글과 견주었다.
use super::types::*;
use std::sync::Arc;

/// 내용이 끝난 칸의 남는 빈 높이가 이 값 이상이면 빈 상자를 다음 조각으로 넘긴다.
pub(crate) const BLANK_TAIL_CARRY: Hu = 1283;

impl TableSpec {
    /// 행마다 시작하는 칸, 병합으로 묶인 행 묶음, 제목 행 수를 채운다. 앞의 칸들은 부르는 쪽이 채워 온다.
    pub(crate) fn index_rows(mut self) -> Self {
        let rows = usize::from(self.rows);
        self.row_at = vec![0; rows + 1];
        for c in self.cells.iter().filter(|c| c.row < self.rows) {
            self.row_at[usize::from(c.row) + 1] += 1;
        }
        for r in 0..rows {
            self.row_at[r + 1] += self.row_at[r];
        }
        let mut at = self.row_at.clone();
        self.order = vec![0; self.row_at[rows] as usize];
        let mut end: Vec<u16> = (1..=self.rows).collect();
        let mut titled = vec![false; rows];
        for (id, c) in self
            .cells
            .iter()
            .enumerate()
            .filter(|(_, c)| c.row < self.rows)
        {
            let r = usize::from(c.row);
            self.order[at[r] as usize] = id as u32;
            at[r] += 1;
            end[r] = end[r].max((c.row + c.row_span).min(self.rows));
            titled[r] |= c.header;
        }
        (self.group_first, self.header_rows) = (vec![0; rows], 0);
        let (mut first, mut leading) = (0usize, true);
        while first < rows {
            let (mut last, mut r) = (usize::from(end[first]), first);
            while r < last {
                last = last.max(usize::from(end[r]));
                r += 1;
            }
            self.group_first[first..last].fill(first as u16);
            // 묶음의 첫 행만 본다.
            leading &= titled[first];
            if leading {
                self.header_rows = last as u16;
            }
            first = last;
        }
        self
    }
    /// 행 축: 크기 보호 표의 칸 높이에만 쓴다.
    pub(crate) fn row_grid(&self) -> Vec<Hu> {
        let mut ends: Vec<Vec<u32>> = vec![Vec::new(); usize::from(self.rows) + 1];
        for (id, c) in self.cells.iter().enumerate() {
            if let Some(e) = ends.get_mut(usize::from(c.row + c.row_span)) {
                e.push(id as u32);
            }
        }
        let mut g = vec![self.spacing];
        let mut edge = self.slack() + self.spacing;
        for r in 1..=usize::from(self.rows) {
            for id in &ends[r] {
                let c = &self.cells[*id as usize];
                edge = edge.max(g[usize::from(c.row)] + c.decl_h.max(c.min_h) + self.spacing);
            }
            g.push(edge);
            edge += self.slack();
        }
        g
    }
    pub(crate) fn slack(&self) -> Hu {
        if self.no_adjust {
            1
        } else {
            100
        }
    }
    fn cell(&self, id: u32) -> Option<&CellSpec> {
        self.cells.get(id as usize)
    }
    fn cell_end(&self, q: &Slot) -> u16 {
        let c = &self.cells[q.cell as usize];
        c.row + c.row_span
    }
    fn is_header(&self, row: u16) -> bool {
        self.repeat_header && self.split != Split::None && row < self.header_rows
    }
}

enum NextRow {
    At(u16),
    Stop,
    Fail,
}
#[derive(Clone, Copy, PartialEq, Eq)]
enum RowRet {
    Next,
    Stop,
    NoFit,
}

struct Page {
    row: u32,
    slot: u32,
    cell: u32,
    list: Option<Arc<ListPiece>>,
    next: Option<ListCarry>,
}

struct Build<'t> {
    t: &'t TableSpec,
    carry: Option<&'t TableCarry>,
    p: TablePiece,
    pages: Vec<Page>,
    end_row: Option<u16>,
    need: Need,
    /// 끝 행이 아직 안 지난 소유 슬롯. 마감이 앞 행 전부를 다시 훑지 않게 한다(행 수 제곱 막기).
    open: Vec<u32>,
}

/// 표 조각 하나. 상태를 바꾸지 않는다. `Ok(None)` = −3(첫 행도 못 둠).
/// 여유(100, noAdjust 면 1)와 칸 간격은 여기 한 곳에서만 뺀다.
pub(crate) fn lay_piece(
    t: &TableSpec,
    carry: Option<&TableCarry>,
    a: Option<Hu>,
    force: bool,
    cells: &mut dyn CellLayer,
) -> Result<Option<TablePieceRecord>, Halt> {
    let (k, band) = carry.map_or((0, 0), |c| (c.k, c.band));
    let cs = t.spacing;
    let p = TablePiece {
        k,
        cols: t.cols,
        more: true,
        band,
        ..Default::default()
    };
    let mut b = Build {
        t,
        carry,
        p,
        pages: Vec::new(),
        end_row: None,
        need: Some(0),
        open: Vec::new(),
    };
    let mut y = if t.split != Split::None && t.separate_line && k != 0 {
        0
    } else {
        cs
    };
    if band != 0 {
        y += cs + band;
    }
    let mut next = b.new_row(y);
    loop {
        cells.event(PieceEvent::Row(
            if let NextRow::At(r) = next {
                Some(r)
            } else {
                None
            },
            &b.p,
        ));
        match next {
            NextRow::Fail => {
                b.p.more = false;
                break;
            }
            NextRow::Stop => {
                let end = b.close_last();
                cells.event(PieceEvent::Closed(true, end));
                break;
            }
            NextRow::At(r) => {
                let budget = if t.is_header(r) {
                    None
                } else {
                    a.map(|a| (a - t.slack() - cs - y).max(0))
                };
                let ret = b.lay_row(budget, force, cells)?;
                cells.event(PieceEvent::Laid(
                    budget,
                    match ret {
                        RowRet::Next => 0,
                        RowRet::Stop => -2,
                        RowRet::NoFit => -3,
                    },
                    &b.p,
                ));
                match ret {
                    RowRet::NoFit => return Ok(None),
                    RowRet::Stop => {
                        let end = b.close_last();
                        cells.event(PieceEvent::Closed(true, end));
                        break;
                    }
                    RowRet::Next => {
                        y = b.close(y, false);
                        cells.event(PieceEvent::Closed(false, y));
                        next = b.new_row(y);
                    }
                }
            }
        }
    }
    let record = b.finish();
    // '더 있음'인데 높이가 없으면 다음 조각도 같은 자리에서 되풀이된다.
    if record.piece.more && record.piece.h <= 0 {
        return Err(Halt::PIECE_STALLED);
    }
    Ok(Some(record))
}

impl Build<'_> {
    /// 다음 행 기록을 만들어 붙인다.
    fn new_row(&mut self, y: Hu) -> NextRow {
        let (t, cols) = (self.t, usize::from(self.p.cols));
        let first = self.p.rows.is_empty();
        let mut resumed = false;
        let past_end = |r: u16| self.end_row.is_some_and(|end| end <= r);
        let r = match (self.p.rows.last(), self.carry) {
            (Some(last), _) => {
                let r = last.row + 1;
                if past_end(r) {
                    return NextRow::Stop;
                }
                r
            }
            (None, None) => 0,
            (None, Some(carry)) => {
                let (mut ended, mut open) = (None::<u16>, None::<u16>);
                let mut s = 0;
                while let Some(q) = carry.last.get(s) {
                    let Some(c) = t.cell(q.cell) else { break };
                    if q.has(CONTINUES) {
                        resumed = true;
                        open = open.max(Some(c.row));
                    } else {
                        ended = ended.max(Some(c.row + c.row_span));
                    }
                    s += usize::from(c.col_span.max(1));
                }
                match (ended, open) {
                    (Some(e), Some(o)) if e <= o => o,
                    (Some(e), _) => e,
                    (None, Some(o)) => o,
                    (None, None) => return NextRow::Fail,
                }
            }
        };
        if r >= t.rows {
            return NextRow::Fail;
        }
        let base = self.p.slots.len();
        self.p.rows.push(RowRec {
            row: r,
            flags: if resumed { ROW_RESUMED } else { 0 },
            y,
        });
        self.p.slots.resize(base + cols, Slot::HOLE);
        let (mut s, mut nth) = (0usize, t.row_at[usize::from(r)]);
        while s < cols {
            let above = if first {
                self.carry.map(|c| c.last[s])
            } else {
                Some(self.p.slots[base - cols + s])
            };
            let q = match above {
                Some(p) => {
                    let Some(c) = t.cell(p.cell) else { break };
                    if first && p.has(CONTINUES) {
                        Some(self.resumed_slot(&p, c, y))
                    } else if c.row + c.row_span <= r {
                        self.fresh_slot(r, &mut nth, y)
                    } else {
                        Some(Slot {
                            cell: p.cell,
                            flags: SHADOW,
                            ..Slot::HOLE
                        })
                    }
                }
                None => self.fresh_slot(r, &mut nth, y),
            };
            let Some(q) = q else { break };
            let span = usize::from(t.cells[q.cell as usize].col_span.max(1));
            self.p.slots[base + s] = q;
            if q.owned() {
                self.open.push((base + s) as u32);
            }
            for z in 1..span.min(cols - s) {
                self.p.slots[base + s + z] = Slot {
                    cell: q.cell,
                    flags: SHADOW,
                    ..Slot::HOLE
                };
            }
            s += span;
        }
        NextRow::At(r)
    }

    fn fresh_slot(&self, r: u16, nth: &mut u32, y: Hu) -> Option<Slot> {
        let t = self.t;
        if *nth >= t.row_at[usize::from(r) + 1] {
            return None;
        }
        let id = t.order[*nth as usize];
        *nth += 1;
        let c = &t.cells[id as usize];
        let at = |g: &[Hu], i: u16| g.get(usize::from(i)).copied().unwrap_or(0);
        let h = if t.protect {
            at(&t.row_edges, c.row + c.row_span) - t.spacing - at(&t.row_edges, c.row)
        } else {
            c.decl_h.max(c.min_h)
        };
        Some(Slot {
            cell: id,
            piece: 0,
            flags: 0,
            x: at(&t.col_edges, c.col),
            y,
            w: at(&t.col_edges, c.col + c.col_span) - t.spacing - at(&t.col_edges, c.col),
            h,
        })
    }

    fn resumed_slot(&self, p: &Slot, c: &CellSpec, y: Hu) -> Slot {
        let spent = self
            .carry
            .and_then(|k| k.spent.iter().find(|(id, _)| *id == p.cell))
            .map_or(0, |(_, s)| *s);
        Slot {
            cell: p.cell,
            piece: p.piece + u16::from(!p.has(EMPTY | DONE)),
            flags: RESUMED | (p.flags & DONE),
            x: p.x,
            y,
            w: p.w,
            h: (c.decl_h.max(c.min_h) - spent).max(c.min_h),
        }
    }

    /// 현 행의 칸을 짜고 행을 받을지 정한다.
    fn lay_row(
        &mut self,
        budget: Option<Hu>,
        force: bool,
        cells: &mut dyn CellLayer,
    ) -> Result<RowRet, Halt> {
        let (t, cols) = (self.t, usize::from(self.p.cols));
        let ri = self.p.rows.len() - 1;
        let (r, r0, top) = (self.p.rows[ri].row, self.p.rows[0].row, self.p.rows[ri].y);
        let group = t.group_first[usize::from(r)];
        let budget = if t.split == Split::Table && group <= r0 && force {
            None
        } else {
            budget
        };
        let whole = budget.filter(|_| t.split == Split::Table);
        let lines = budget.filter(|_| t.split == Split::Cell);
        let mut ret = if r + 1 < t.rows {
            RowRet::Next
        } else {
            RowRet::Stop
        };
        for i in ri * cols..(ri + 1) * cols {
            let mut q = self.p.slots[i];
            if !q.owned() {
                continue;
            }
            let c = &t.cells[q.cell as usize];
            let (mut content_h, mut inner) = (c.min_h, Some(0));
            if whole.is_some_and(|b| b < q.h) || q.has(DONE) {
                q.flags |= EMPTY;
            } else {
                let carry = self
                    .carry
                    .filter(|_| q.has(RESUMED))
                    .and_then(|k| k.lists.iter().find(|(id, _)| *id == q.cell))
                    .map(|(_, l)| l);
                let out = cells.lay(q.cell, &q, lines, carry)?;
                q.flags |= match out.ret {
                    ListRet::Done => DONE,
                    ListRet::More => CONTINUES,
                    ListRet::Nothing => CONTINUES | EMPTY,
                };
                if !q.has(EMPTY) {
                    content_h = out.content_h;
                    inner = out.list.as_ref().and_then(|l| l.need).map(|n| n + c.pad_v);
                    self.pages.push(Page {
                        row: ri as u32,
                        slot: i as u32,
                        cell: q.cell,
                        list: out.list,
                        next: out.next,
                    });
                }
            }
            if whole.is_some_and(|b| q.has(EMPTY) || b < content_h) {
                if group <= r0 {
                    return Ok(RowRet::NoFit);
                }
                self.drop_rows(self.p.rows.iter().take_while(|row| row.row < group).count());
                self.end_row = Some(group);
                self.need = None;
                return Ok(RowRet::Stop);
            }
            if lines.is_some() && q.flags & (RESUMED | EMPTY) == EMPTY {
                if r0 < r {
                    self.drop_rows(ri);
                    self.need = None;
                    return Ok(RowRet::Stop);
                }
                if !force {
                    return Ok(RowRet::NoFit);
                }
            }
            let full = q.h;
            if content_h < q.h {
                if let Some(b) = lines.filter(|b| *b < q.h) {
                    let cut = b.max(content_h);
                    if !q.has(DONE) || q.h - cut >= BLANK_TAIL_CARRY {
                        q.flags |= CONTINUES;
                    } else {
                        q.flags &= !CONTINUES;
                    }
                    q.h = cut;
                }
            } else if !t.protect {
                q.h = content_h;
            }
            if !t.is_header(r) {
                self.need = match (self.need, inner) {
                    (Some(n), Some(inner)) if !q.has(CONTINUES) && q.h >= full => {
                        Some(n.max(top + t.slack() + t.spacing + q.h.max(content_h).max(inner)))
                    }
                    _ => None,
                };
            }
            if q.has(CONTINUES) {
                self.p.rows[ri].flags |= ROW_CONTINUES;
                let end = c.row + c.row_span;
                self.end_row = Some(self.end_row.map_or(end, |e| e.min(end)));
                ret = RowRet::Next;
            }
            self.p.slots[i] = q;
        }
        Ok(ret)
    }

    /// 앞 `keep` 행만 남긴다. 지운 행의 칸 내용도 함께 버린다.
    fn drop_rows(&mut self, keep: usize) {
        self.p.rows.truncate(keep);
        self.p.slots.truncate(keep * usize::from(self.p.cols));
        self.pages.retain(|page| (page.row as usize) < keep);
        let e = self.p.rows.last().map_or(0, |row| row.row) + 1;
        self.open = (0..self.p.slots.len())
            .filter(|i| self.p.slots[*i].owned() && self.t.cell_end(&self.p.slots[*i]) >= e)
            .map(|i| i as u32)
            .collect();
    }

    fn close_last(&mut self) -> Hu {
        let y = self.p.rows.last().map_or(0, |row| row.y);
        let bottom = self.close(y, true);
        let t = self.t;
        if t.repeat_header
            && t.split != Split::None
            && self.p.k == 0
            && self.p.more
            && t.header_rows != 0
        {
            self.p.band = self
                .p
                .owner(t, usize::from(t.header_rows) - 1, 0)
                .map_or(0, |q| q.y + q.h)
                - t.spacing;
        }
        bottom
    }

    /// 행 마감. 이 행에서 끝나는 칸(마무리에서는 이어지는 칸도)을 같은 아래끝에 맞추고 그 값을 돌려준다.
    fn close(&mut self, y: Hu, last: bool) -> Hu {
        let (t, cols) = (self.t, usize::from(self.p.cols));
        let e = self.p.rows.last().map_or(0, |row| row.row) + 1;
        let slots = &mut self.p.slots;
        self.open.retain(|i| t.cell_end(&slots[*i as usize]) >= e);
        if last && t.split == Split::Cell {
            let from = self.end_row.map_or(e + 1, |end| end.min(e + 1));
            for i in self.open.iter().map(|i| *i as usize) {
                if !slots[i].has(CONTINUES) && t.cell_end(&slots[i]) >= from {
                    slots[i].flags |= CONTINUES;
                    self.p.rows[i / cols].flags |= ROW_CONTINUES;
                }
            }
        }
        let target = |q: &Slot| (last && q.has(CONTINUES)) || t.cell_end(q) == e;
        let bottom = self
            .open
            .iter()
            .map(|i| &slots[*i as usize])
            .filter(|q| target(q))
            .fold(y + t.slack(), |b, q| b.max(q.y + q.h + t.spacing));
        for i in &self.open {
            let q = &mut slots[*i as usize];
            if target(q) {
                q.h = bottom
                    - q.y
                    - if t.separate_line && last && q.has(CONTINUES) {
                        0
                    } else {
                        t.spacing
                    };
            }
        }
        if last && t.rows <= e && self.p.rows.iter().all(|row| row.flags & ROW_CONTINUES == 0) {
            self.p.more = false;
        }
        bottom
    }

    /// 크기 + 다음 조각의 입력 + 제목 행 기록.
    fn finish(mut self) -> TablePieceRecord {
        let (t, n) = (self.t, self.p.rows.len());
        if n == 0 {
            (self.p.w, self.p.h) = (7200, 7200);
        } else {
            let right = self
                .p
                .owner(t, 0, usize::from(self.p.cols) - 1)
                .map_or(0, |q| q.x + q.w);
            let bottom = self.p.owner(t, n - 1, 0).map_or(0, |q| q.y + q.h);
            let open =
                t.separate_line && self.p.rows.iter().any(|row| row.flags & ROW_CONTINUES != 0);
            (self.p.w, self.p.h) = (right + t.spacing, bottom + if open { 0 } else { t.spacing });
        }
        let mut lists = Vec::new();
        let contents: Vec<CellContent> = self
            .pages
            .into_iter()
            .filter_map(|page| {
                if let Some(next) = page.next {
                    lists.push((page.cell, next));
                }
                page.list.map(|list| CellContent {
                    slot: page.slot,
                    list,
                })
            })
            .collect();
        let p = self.p;
        let header = if p.k > 0 {
            self.carry.and_then(|c| c.header.clone())
        } else if p.more && p.band != 0 {
            Some(Arc::new(header_record(t, &p, &contents)))
        } else {
            None
        };
        let next = (p.more && n != 0).then(|| {
            let last: Vec<Slot> = (0..usize::from(p.cols))
                .map(|c| p.owner(t, n - 1, c).copied().unwrap_or(Slot::HOLE))
                .collect();
            let mut spent: Vec<(u32, Hu)> = Vec::new();
            for q in last.iter().filter(|q| q.has(CONTINUES)) {
                if spent.iter().any(|(id, _)| *id == q.cell) {
                    continue;
                }
                let before = self
                    .carry
                    .and_then(|k| k.spent.iter().find(|(id, _)| *id == q.cell))
                    .map_or(0, |(_, s)| *s);
                spent.push((q.cell, before + q.h));
            }
            Box::new(TableCarry {
                k: p.k + 1,
                band: p.band,
                last,
                spent,
                lists,
                header: header.clone(),
            })
        });
        let header = header.filter(|_| p.k > 0);
        TablePieceRecord {
            need: self.need.filter(|_| !p.more && p.k == 0),
            col_edges: t.col_edges.clone(),
            piece: p,
            contents,
            next,
            header,
        }
    }
}

fn header_record(t: &TableSpec, p: &TablePiece, contents: &[CellContent]) -> TablePieceRecord {
    let rows = usize::from(t.header_rows).min(p.rows.len());
    let slots = rows * usize::from(p.cols);
    let piece = TablePiece {
        rows: p.rows[..rows].to_vec(),
        slots: p.slots[..slots].to_vec(),
        more: false,
        h: p.band + 2 * t.spacing,
        ..p.clone()
    };
    let contents = contents
        .iter()
        .filter(|c| (c.slot as usize) < slots)
        .cloned()
        .collect();
    TablePieceRecord {
        piece,
        need: None,
        col_edges: t.col_edges.clone(),
        contents,
        next: None,
        header: None,
    }
}

impl TablePiece {
    /// 행 기록 `row_index` 의 `col` 슬롯, 그림자면 주인 칸 조각.
    pub(crate) fn owner(&self, t: &TableSpec, row_index: usize, col: usize) -> Option<&Slot> {
        let cols = usize::from(self.cols);
        let q = self
            .slots
            .get(row_index * cols + col)
            .filter(|_| col < cols)?;
        if q.cell == NO_CELL {
            return None;
        }
        if !q.has(SHADOW) {
            return Some(q);
        }
        let c = &t.cells[q.cell as usize];
        self.slots.get(
            usize::from(c.row.saturating_sub(self.rows.first()?.row)) * cols + usize::from(c.col),
        )
    }
}
