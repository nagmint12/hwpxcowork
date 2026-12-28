//! [hwpx-cowork] 2026-12-23 목록·표 고리의 엔진 쪽 — 문서 모델의 칸과 줄 층을 순수 함수(`lay_piece`·`layout_list`)에 잇는다.
//!
//! 안쪽 표는 `EngineList::table` → `lay_table` → `EngineCells` → `layout_list` 로 스스로를 다시 부른다. 문서도 저장 줄도 고치지 않는다.
use super::facts::*;
use super::*;
use crate::model::control::Control;
use crate::model::paragraph::{LineSeg, Paragraph};
use crate::model::table::{Cell, Table};
use crate::model::Padding;
use crate::renderer::composer::build_line::{
    fill_rows, list_fill_supported, FillFrom, FillOptions, FillStep, RowsEnd,
};
use crate::renderer::composer::caption_height_px_in_context;
use crate::renderer::layout_frame::{FrameLineGrid, LayoutFrame, PhysicalRow};
use crate::renderer::line_pieces::{record_anchor_line_stays, AnchorList, CarveRecord};
use crate::renderer::object_alignment::table_box_of_width_hu;
use crate::renderer::page_placement_list::control_common;
use crate::renderer::style_resolver::ResolvedStyleSet;
use crate::renderer::typeset::paragraph::grid::LineGridLine;
use crate::renderer::HWPUNIT_PER_INCH;
use std::cell::{Cell as StdCell, RefCell};
use std::rc::Rc;
use std::sync::Arc;

/// 한 구역의 조판 문맥. 줄 격자와 단 묶음 간격은 구역 값이다.
#[derive(Clone, Copy)]
pub(crate) struct ListCx<'a> {
    pub styles: &'a ResolvedStyleSet,
    pub dpi: f64,
    pub line_grid: Hu,
    /// 구역 `spaceColumns` — 칸 안에서 1단 정의가 되풀이될 때 단 묶음 사이 간격(한/글 q23·q32).
    pub space_columns: Hu,
    /// 문서의 저장 줄을 받는가([`keeps_stored_lines`]).
    pub stored_lines: bool,
    pub memo: Option<&'a ListMemo>,
    pub depth: u8,
}

/// 안쪽 표 깊이의 한계(바깥 표 = 0). 넘는 표는 빈 틀이다([`stand_in`]). 한/글 2022 는 60겹도 그리지만, wasm 스택(1MB)이 개발 빌드에서 40겹은 견디고 60겹에서
/// 넘쳐 엔진이 통째로 멈춘다(`sheets/broken/out/deep{40,60}.hwp`). 견본 문서 2,422개에는 16겹을 넘는 표가 없다.
pub(super) const MAX_DEPTH: u8 = 32;

/// 바깥 여백·캡션을 뺀 A 로 표 조각을 짜고 차지 상자를 낸다. 본문과 칸이 함께 쓴다.
pub(crate) fn lay_table(
    cx: &ListCx<'_>,
    table: &Table,
    spec: &TableSpec,
    carry: Option<&TableCarry>,
    a: Option<Hu>,
    force: bool,
) -> Result<TableOut, Halt> {
    lay_table_with(
        cx,
        table,
        spec,
        carry,
        a,
        force,
        &mut EngineCells { cx, table, spec },
    )
}

/// `lay_table` 의 몸통. 진단이 칸 조판을 감싸 사건을 적는다(`shadow`).
pub(super) fn lay_table_with(
    cx: &ListCx<'_>,
    table: &Table,
    spec: &TableSpec,
    carry: Option<&TableCarry>,
    a: Option<Hu>,
    force: bool,
    cells: &mut dyn CellLayer,
) -> Result<TableOut, Halt> {
    // 표 틀의 폭은 열 경계에서 나온다(조각마다 같다).
    let laid = lay_caption(cx, table, spec.col_edges.last().copied().unwrap_or(0));
    let caption_h = laid.h;
    // [hwpx-cowork] 2026-12-28 둘레 몫(바깥 여백·캡션)만 읽는다 — 폭은 조각의 것을 쓰므로 표의 흐름 폭을 구하지 않는다.
    let b = table_box_of_width_hu(table, 0, Some(0), Some(caption_h), false);
    let top = if carry.is_none_or(|c| c.k == 0) {
        b.caption_top
    } else {
        0
    };
    let take = b.margin_top + b.margin_bottom + b.caption_bottom + top;
    let Some(mut record) = lay_piece(spec, carry, a.map(|a| (a - take).max(0)), force, cells)?
    else {
        return Ok(TableOut::NoFit);
    };
    let next = record.next.take().map(|next| *next);
    let (piece_w, piece_h) = (record.piece.w, record.piece.h);
    let bottom = if record.piece.more {
        0
    } else {
        b.caption_bottom
    };
    let (frame, (w, h)) = occupied(table, caption_h, &record.piece);
    let gap = table.caption.as_ref().map_or(0, |c| Hu::from(c.spacing));
    let caption = if top != 0 {
        Some([frame.0, b.margin_top, piece_w, caption_h])
    } else if bottom != 0 {
        Some([frame.0, frame.1 + piece_h + gap, piece_w, caption_h])
    } else if b.caption_left != 0 {
        Some([b.margin_left, frame.1, b.caption_left - gap, piece_h])
    } else if b.caption_right != 0 {
        Some([
            frame.0 + piece_w + gap,
            frame.1,
            b.caption_right - gap,
            piece_h,
        ])
    } else {
        None
    };
    Ok(TableOut::Placed {
        w,
        h,
        need: record.need.map(|need| need + take),
        table: NestedTable {
            frame,
            caption,
            record: Arc::new(record),
            caption_list: laid.list.filter(|_| caption.is_some()),
        },
        next,
    })
}

/// 이미 짠 조각의 틀 왼쪽 위와 차지 크기.
pub(super) fn occupied_of(
    cx: &ListCx<'_>,
    table: &Table,
    piece: &TablePiece,
) -> ((Hu, Hu), (Hu, Hu)) {
    occupied(table, lay_caption(cx, table, piece.w).h, piece)
}

/// 놓인 조각의 틀 왼쪽 위(차지 상자 기준)와 차지 크기.
fn occupied(table: &Table, caption_h: Hu, piece: &TablePiece) -> ((Hu, Hu), (Hu, Hu)) {
    // [hwpx-cowork] 2026-12-28 둘레 몫(바깥 여백·캡션)만 읽는다 — 폭은 조각의 것을 쓰므로 표의 흐름 폭을 구하지 않는다.
    let b = table_box_of_width_hu(table, 0, Some(0), Some(caption_h), false);
    let top = b.margin_top + if piece.k == 0 { b.caption_top } else { 0 };
    let bottom = b.margin_bottom + if piece.more { 0 } else { b.caption_bottom };
    let left = b.margin_left + b.caption_left;
    (
        (left, top),
        (
            left + piece.w + b.margin_right + b.caption_right,
            top + piece.h + bottom,
        ),
    )
}

/// 짠 캡션. `list` 가 있으면 `h` 는 그 사용 높이다.
#[derive(Default)]
struct LaidCaption {
    h: Hu,
    list: Option<Arc<ListPiece>>,
}

/// 캡션의 높이 = 캡션 문단 목록을 한도 없이 짠 사용 높이(같은 목록 조판을 쓴다). 줄 층이 못 지으면 지금 길의 셈으로.
fn lay_caption(cx: &ListCx<'_>, table: &Table, width: Hu) -> LaidCaption {
    let Some(caption) = table.caption.as_ref().filter(|c| !c.paragraphs.is_empty()) else {
        return LaidCaption::default();
    };
    let margins = Padding {
        left: table.outer_margin_left,
        right: table.outer_margin_right,
        top: table.outer_margin_top,
        bottom: table.outer_margin_bottom,
    };
    let host = ListHost {
        kind: ListKind::Caption,
        width: caption.line_width_hu(width.max(0) as u32, &margins) as Hu,
        pad_left: 0,
        pad_right: 0,
        limit: None,
        closed: true,
        may_reject: false,
    };
    let env = EngineList::new(cx, &caption.paragraphs, host, false);
    // 저장된 틀 폭(`lastWidth`)이 지금 폭과 다르면 캡션 목록의 저장 줄을 통째로 버린다(한/글 2022 실측 `stored7` K05).
    let same = caption.max_width == caption.frame_width_hu(width.max(0) as u32, &margins);
    match finished_list((EngineList { stored: same, ..env }).run(host, None)) {
        Some(list) => LaidCaption {
            h: list.used,
            list: Some(Arc::new(list)),
        },
        None => LaidCaption {
            h: caption_height_px_in_context(&table.caption, Some(cx.styles), HWPUNIT_PER_INCH)
                .round() as Hu,
            list: None,
        },
    }
}

/// [hwpx-cowork] 2026-12-24 지금 글로 다시 짠 캡션 목록(줄 층이 못 지으면 `None`). 쪽 나눔을 미룬 입력이 쓴다.
pub(crate) fn caption_list(cx: &ListCx<'_>, table: &Table, spec: &TableSpec) -> Option<Arc<ListPiece>> {
    lay_caption(cx, table, spec.col_edges.last().copied().unwrap_or(0)).list
}

/// 끝까지 짠 목록(캡션·글상자). 줄 층이 못 짓는 문단이면 조용히 `None` 이고, 고리가 스스로 멈춘 것(`Halt::ALL`)이나 한도가 없는데도 덜 짠 것은 새 길의
/// 잘못이라 0 이어야 하는 셈에 올린다 — 옛 셈의 높이로 덮여도 드러나게.
pub(super) fn finished_list(laid: Result<ListOut, Halt>) -> Option<ListPiece> {
    let halt = match laid {
        Ok(ListOut::Done(list)) => return Some(list),
        Ok(ListOut::More(..) | ListOut::Nothing) => Halt::LIST_STALLED,
        Err(halt) => halt,
    };
    halted(halt);
    None
}

// ── 칸 ───────────────────────────────────────────────────
pub(crate) struct EngineCells<'a> {
    pub cx: &'a ListCx<'a>,
    pub table: &'a Table,
    pub spec: &'a TableSpec,
}
impl CellLayer for EngineCells<'_> {
    fn lay(
        &mut self,
        cell: u32,
        slot: &Slot,
        budget: Option<Hu>,
        carry: Option<&ListCarry>,
    ) -> Result<CellOut, Halt> {
        let c = self.table.cells.get(cell as usize).ok_or(Halt("grid"))?;
        let pad = cell_padding(c, self.table);
        let pad_v = self.spec.cells[cell as usize].pad_v;
        // [hwpx-cowork] 2026-12-27 세로쓰기 칸은 행 고리에서 짜지 않는다 — 글이 몇 자든 행 높이에는 첫 줄의 높이만 들고(한/글 2022 기록 7호출 모두 1,100 + 위아래 여백), 글은 행 높이가 정해진 뒤
        // 그 높이를 줄 폭으로 삼아 앉는다(그리기의 `layout_vertical_cell_text`).
        if c.text_direction != 0 {
            let line = c.paragraphs.first().and_then(|para| para.line_segs.first());
            let content_h = line.map_or(0, |line| line.line_height) + pad_v;
            return Ok(CellOut { ret: ListRet::Done, content_h, list: None, next: None });
        }
        let limit = budget.map(|b| (b - pad_v).max(0));
        let fresh = !slot.has(RESUMED);
        let host = ListHost {
            kind: ListKind::TableCell,
            width: slot.w - Hu::from(pad.left) - Hu::from(pad.right),
            pad_left: Hu::from(pad.left),
            pad_right: Hu::from(pad.right),
            limit,
            closed: true,
            may_reject: limit.is_some() && fresh,
        };
        let list = |host: ListHost, carry: Option<&ListCarry>| {
            layout_paragraphs(self.cx, &c.paragraphs, host, c.line_wrap != 0, carry)
        };
        // 한도 없이 짠 결과를 기억해 두면, 그 결과가 그대로 나오는 한도(`need` 이상)에서는 다시 짜지 않는다.
        if fresh && carry.is_none() {
            let whole =
                memo::whole_list(
                    self.cx,
                    &c.paragraphs,
                    &host,
                    c.line_wrap != 0,
                    || match list(
                        ListHost {
                            limit: None,
                            may_reject: false,
                            ..host
                        },
                        None,
                    )? {
                        ListOut::Done(piece) => Ok(Arc::new(piece)),
                        ListOut::More(..) | ListOut::Nothing => Err(Halt::LIST_STALLED),
                    },
                )?;
            if let Some(piece) =
                whole.filter(|p| limit.is_none_or(|l| p.need.is_some_and(|need| need <= l)))
            {
                // 한도 안에서 다시 쓴 결과도 검증 모드에서는 그 한도를 넣어 짜 본다(`need` 가 틀리면 여기서 드러난다).
                if let Some(memo) = self.cx.memo.filter(|memo| limit.is_some() && memo.verify_enabled()) {
                    let cut = list(host, None)?;
                    memo.record_verify(matches!(&cut, ListOut::Done(cut) if *cut == *piece), || {
                        format!("칸 {cell} 을 한도 {limit:?} 에서 다시 쓴 결과")
                    });
                }
                return Ok(CellOut {
                    ret: ListRet::Done,
                    content_h: piece.used + pad_v,
                    list: Some(piece),
                    next: None,
                });
            }
        }
        let (ret, list, next) = match list(host, carry)? {
            ListOut::Done(list) => (ListRet::Done, Some(list), None),
            ListOut::More(list, next) => (ListRet::More, Some(list), Some(next)),
            ListOut::Nothing => (ListRet::Nothing, None, None),
        };
        Ok(CellOut {
            ret,
            content_h: list.as_ref().map_or(0, |l| l.used + pad_v),
            list: list.map(Arc::new),
            next,
        })
    }
}

/// 문단 목록 하나를 한 조각 짠다. 쪽 기록이 낡은 동안 칸 하나를 다시 짤 때도 이것을 부른다(폭·여백은 `EngineCells::lay` 의 `host` 와 같게).
pub(crate) fn layout_paragraphs(
    cx: &ListCx<'_>,
    paragraphs: &[Paragraph],
    host: ListHost,
    no_soft_wrap: bool,
    carry: Option<&ListCarry>,
) -> Result<ListOut, Halt> {
    // 문단 없는 칸은 길을 정할 때 거른다(`lane.rs` 의 `empty_cell`). 칸 하나만 다시 짜는 부름이 여기로 바로 와도 멈추지 않게 한다.
    if paragraphs.is_empty() {
        return Err(Halt("empty_cell"));
    }
    EngineList::new(cx, paragraphs, host, no_soft_wrap).run(host, carry)
}

/// [hwpx-cowork] 2026-12-26 저장 줄을 받을지를 부르는 쪽이 정하는 [`layout_paragraphs`](글만 든 글상자 — `linked::lay_box_lines`).
pub(super) fn layout_paragraphs_from(
    cx: &ListCx<'_>,
    paragraphs: &[Paragraph],
    host: ListHost,
    stored: bool,
    carry: Option<&ListCarry>,
) -> Result<ListOut, Halt> {
    if paragraphs.is_empty() {
        return Err(Halt("empty_cell"));
    }
    let env = EngineList::new(cx, paragraphs, host, false);
    EngineList { stored, ..env }.run(host, carry)
}

// ── 문단 목록 ────────────────────────────────
/// 칸 하나의 문단 목록. 문단 성질과 글자처럼 개체의 크기는 문단마다 한 번 셈한다.
pub(crate) struct EngineList<'a> {
    cx: &'a ListCx<'a>,
    paragraphs: &'a [Paragraph],
    /// 글자 축이 모델과 다른 문단의 사본(`list_axis`).
    own: Vec<Option<Box<Paragraph>>>,
    host: ListHost,
    no_soft_wrap: bool,
    /// 이 목록이 저장 줄을 받는가. 글상자 안 문단의 저장 줄은 열 때 늘 버린다(한/글 2022 실측 `stored7`, 사본 13개 모두).
    stored: bool,
    facts: RefCell<Vec<Option<Rc<ParaFacts>>>>,
    inline: RefCell<Vec<Option<Rc<InlineSizes>>>>,
    halted: StdCell<Option<Halt>>,
    /// 막는 개체 없이 문단 첫머리부터 지은 줄(문단, 줄들). 고리가 같은 문단을 다시 열 때 쓴다.
    built: RefCell<Option<(u32, Arc<Vec<Line>>)>>,
}

impl<'a> EngineList<'a> {
    pub(crate) fn new(
        cx: &'a ListCx<'a>,
        paragraphs: &'a [Paragraph],
        host: ListHost,
        no_soft_wrap: bool,
    ) -> Self {
        let count = paragraphs.len();
        Self {
            cx,
            paragraphs,
            own: paragraphs
                .iter()
                .map(|p| list_axis(p).map(Box::new))
                .collect(),
            host,
            no_soft_wrap,
            stored: host.kind != ListKind::TextBox,
            facts: RefCell::new(vec![None; count]),
            inline: RefCell::new(vec![None; count]),
            halted: StdCell::new(None),
            built: RefCell::new(None),
        }
    }

    fn run(&self, host: ListHost, carry: Option<&ListCarry>) -> Result<ListOut, Halt> {
        // 이어지는 문단의 줄을 앞 조각이 지어 두었으면 그것을 쓴다.
        if let Some((start, (key, lines))) = carry.and_then(|c| Some((c.start?, c.built.0.as_ref()?))) {
            if self.lines_key(start.para).as_ref() == Some(key) {
                *self.built.borrow_mut() = Some((start.para, lines.clone()));
            }
        }
        let mut out = layout_list(self, host, carry);
        // `facts` 는 고리에 오류를 돌려줄 길이 없어 적어 둔다. 먼저 난 까닭이 진짜 까닭이다.
        if let Some(halt) = self.halted.get() {
            return Err(halt);
        }
        if let Ok(ListOut::More(_, next)) = &mut out {
            let start = next.start.filter(|start| start.line > 0);
            let built = self.built.borrow();
            if let Some((para, lines)) = built.as_ref().filter(|(para, _)| start.is_some_and(|s| s.para == *para)) {
                next.built = BuiltLines(self.lines_key(*para).map(|key| (key, lines.clone())));
            }
        }
        out
    }

    /// 막는 개체 없이 지은 줄을 정하는 입력. 문단 밖 상태를 읽는 문단이면 `None`.
    fn lines_key(&self, para: u32) -> Option<crate::renderer::layout_memo::MemoKey> {
        let p = std::slice::from_ref(self.para(para));
        memo::list_key(self.cx, p, &self.host, self.no_soft_wrap)
    }

    fn para(&self, para: u32) -> &Paragraph {
        self.own[para as usize]
            .as_deref()
            .unwrap_or(&self.paragraphs[para as usize])
    }

    /// 줄을 짓기 전에 글자처럼 개체의 크기를 정한다. 표는 한도 없이 짠다.
    fn inline_sizes(&self, para: u32) -> Result<Rc<InlineSizes>, Halt> {
        if let Some(found) = &self.inline.borrow()[para as usize] {
            return Ok(found.clone());
        }
        let mut sizes = InlineSizes::default();
        for (index, control) in self.para(para).controls.iter().enumerate() {
            if !control.is_treat_as_char_object() {
                continue;
            }
            let (size, table) = match control {
                Control::Table(table) => match self.lay_inner(table, None, None, false)? {
                    TableOut::Placed { w, h, table, .. } => ((w, h), Some(table)),
                    TableOut::NoFit => return Err(Halt::PIECE_STALLED),
                },
                // [hwpx-cowork] 2026-12-28 줄 단위 수식은 목록의 폭을 통째로 차지한다(`Equation::takes_whole_line`, 시험지 `x11_rel` 줄_칸).
                Control::Equation(equation) if equation.takes_whole_line() => ((self.host.width, inline_size(self.cx, control).1), None),
                _ => (inline_size(self.cx, control), None),
            };
            sizes.0.push((
                u16::try_from(index).map_err(|_| Halt("line_unfit"))?,
                size,
                table,
            ));
        }
        let sizes = Rc::new(sizes);
        self.inline.borrow_mut()[para as usize] = Some(sizes.clone());
        Ok(sizes)
    }

    fn lay_inner(
        &self,
        table: &Table,
        carry: Option<&TableCarry>,
        a: Option<Hu>,
        force: bool,
    ) -> Result<TableOut, Halt> {
        if self.cx.depth >= MAX_DEPTH {
            return Err(Halt("depth"));
        }
        let cx = ListCx {
            depth: self.cx.depth + 1,
            ..*self.cx
        };
        let laid = table_spec(table, cx.styles).and_then(|spec| lay_table(&cx, table, &spec, carry, a, force));
        // 안쪽 표 하나가 멈췄다고 바깥 표까지 잃지 않는다.
        Ok(laid.unwrap_or_else(|halt| stand_in(cx, table, halt).1))
    }

    /// 줄을 깎고 짓는 틀. 막는 개체의 글 흐름은 기록에 없어 원래 개체에서 읽는다.
    fn frame(&self, para: u32, line: u32, y: Hu, blockers: &[Blocker]) -> LayoutFrame {
        let (cx, p) = (self.cx, self.para(para));
        let mut frame = LayoutFrame::new(paragraph_box(cx, p, &self.host), y, Vec::new());
        frame.minimum_width = minimum_width(cx);
        let rule = grid_rule(cx, p);
        if let Some(style) = style_of(p, cx.styles).filter(|_| !rule.is_inert()) {
            frame.line_grid = Some(FrameLineGrid {
                rule,
                line: LineGridLine::of_style(0, 0, 0, style, cx.dpi),
            });
        }
        frame.next_y_grid = self.facts(para).y_grid;
        // 표 칸 목록만 호환 비트와 무관하게 빈 앵커 특례를 받는다.
        let anchor_list = match self.host.kind {
            ListKind::TableCell => AnchorList::TableCell,
            _ => AnchorList::Other,
        };
        for blocker in blockers {
            let owner =
                &self.para(blocker.key.para).controls[usize::from(blocker.key.control)];
            let Some(record) = control_common(owner)
                .and_then(|c| CarveRecord::from_blocker(blocker, text_flow(c)))
            else {
                continue;
            };
            let own = (blocker.key.para == para).then_some(usize::from(blocker.key.control));
            if line == 0 && record_anchor_line_stays(p, own, cx.styles, anchor_list) {
                frame.empty_anchor_exclusion = Some(frame.blockers.len());
            }
            frame.blockers.push(record);
        }
        frame
    }

    /// 지은 물리 줄 → 고리의 줄.
    fn line(&self, para: u32, line: u32, row: &PhysicalRow, last: bool) -> Line {
        let p = self.para(para);
        let metrics = row.metrics();
        let valign = style_of(p, self.cx.styles).map_or(0, |s| s.vertical_alignment);
        let segments = row.segments();
        let text_end = segments
            .iter()
            .map(|seg| seg.text_range.end)
            .max()
            .unwrap_or(0);
        let spans = segments
            .iter()
            .enumerate()
            .map(|(i, seg)| {
                let first = if i == 0 {
                    LineSeg::TAG_FIRST_SEGMENT
                } else {
                    0
                };
                let end = if i + 1 == segments.len() {
                    LineSeg::TAG_LAST_SEGMENT
                } else {
                    0
                };
                // 문단이 끝난 뒤 남은 조각의 글자 자리는 문단 끝 표지 다음이다(한/글 q06).
                let after_end = last && i > 0 && seg.text_range.start >= text_end;
                Span {
                    utf16: if after_end {
                        p.char_count.max(1)
                    } else {
                        seg.text_range.start
                    },
                    x: seg.horizontal.start,
                    w: seg.horizontal.end - seg.horizontal.start,
                    tag: seg.source_tag | first | end,
                }
            })
            .collect();
        Line {
            para,
            line,
            first_seg: 0,
            utf16: segments.first().map_or(0, |seg| seg.text_range.start),
            // 끝 글자 뒤의 부호까지 마지막 줄이 품는다.
            end: if last {
                paragraph_end(p)
            } else {
                segments.last().map_or(0, |seg| seg.text_range.end)
            },
            y: metrics.vertical_pos,
            box_h: row.box_height(),
            text_h: metrics.line_height,
            baseline: aligned_baseline(valign, metrics.line_height, metrics.baseline_distance),
            spacing: row.spacing(),
            body: row.body(),
            pitch: row.pitch(),
            top_extra: row.top_extra(),
            spans,
            last,
        }
    }

    /// 줄 층을 한 번 부른다. 돌려주는 것은 끝난 꼴과 넘긴 줄 수.
    fn fill(
        &self,
        at: LineStart,
        y: Hu,
        blockers: &[Blocker],
        on_line: &mut dyn FnMut(Line) -> RowStep,
    ) -> Result<(RowsEnd, u32), Halt> {
        let sizes = self.inline_sizes(at.para)?;
        let inline: Vec<(u16, Hu, Hu)> = sizes
            .0
            .iter()
            .map(|(control, (w, h), _)| (*control, *w, *h))
            .collect();
        let options = FillOptions {
            no_soft_wrap: self.no_soft_wrap,
            column: Some(column_width(&self.host)),
            inline: &inline,
        };
        let from = FillFrom {
            utf16: at.utf16,
            head: at.line == 0,
        };
        let mut frame = self.frame(at.para, at.line, y, blockers);
        let mut handed = 0;
        let mut on_row = |frame: &mut LayoutFrame, row: usize, last: bool| {
            let Some(line) = frame
                .row(row)
                .map(|row| self.line(at.para, at.line + handed, row, last))
            else {
                return FillStep::Stop;
            };
            handed += 1;
            match on_line(line) {
                RowStep::Next { y } => {
                    frame.settle_last_row(y);
                    FillStep::Next
                }
                RowStep::Redo | RowStep::Stop => FillStep::Stop,
            }
        };
        let (p, styles, dpi) = (self.para(at.para), self.cx.styles, self.cx.dpi);
        let end = fill_rows(p, &mut frame, styles, dpi, from, options, &mut on_row);
        Ok((end, handed))
    }

    /// 막는 개체가 없을 때의 줄들(`at` 부터 문단 끝까지)과 첫 줄의 차례. 줄의 모양은 y 와 무관하므로 y 는 넘길 때 정한다.
    fn free_lines(&self, at: LineStart) -> Result<(Arc<Vec<Line>>, usize), Halt> {
        if let Some((_, lines)) = self
            .built
            .borrow()
            .as_ref()
            .filter(|(para, _)| *para == at.para)
        {
            if let Some(from) = lines
                .iter()
                .position(|line| (line.line, line.utf16) == (at.line, at.utf16))
            {
                return Ok((lines.clone(), from));
            }
        }
        let mut lines = Vec::new();
        let (end, _) = self.fill(at, 0, &[], &mut |line| {
            let y = line.y + line.pitch;
            lines.push(line);
            RowStep::Next { y }
        })?;
        if end != RowsEnd::Finished {
            return Err(Halt("line_unfit"));
        }
        let lines = Arc::new(lines);
        *self.built.borrow_mut() = Some((at.para, lines.clone()));
        Ok((lines, 0))
    }
}

impl ListEnv for EngineList<'_> {
    fn paras(&self) -> u32 {
        self.paragraphs.len() as u32
    }

    fn facts(&self, para: u32) -> Rc<ParaFacts> {
        if let Some(found) = &self.facts.borrow()[para as usize] {
            return found.clone();
        }
        let p = self.para(para);
        let made = if list_fill_supported(p) {
            self.inline_sizes(para)
                .and_then(|inline| para_facts(self.cx, para, p, &self.host, &inline, self.stored))
        } else {
            // 저장 줄이 있으면 줄 짓기를 안 부르므로 여기서 묻는다. 글을 고친 뒤 길이 바뀌지 않게 한다.
            Err(Halt("line_unfit"))
        };
        let facts = Rc::new(made.unwrap_or_else(|halt| {
            self.halted.set(self.halted.get().or(Some(halt)));
            ParaFacts::default()
        }));
        self.facts.borrow_mut()[para as usize] = Some(facts.clone());
        facts
    }

    fn compat(&self) -> Compat {
        let flow = self.cx.styles.flow_options;
        Compat {
            keep_tail: flow.last_para_spacing,
            both_overlap: flow.require_both_overlap,
            budget_by_piece: flow.budget_by_piece,
            free_table_anchor: flow.free_table_anchor,
            push_anchor: flow.push_anchor,
        }
    }

    fn carve(
        &self,
        para: u32,
        line: u32,
        y: Hu,
        box_h: Hu,
        blockers: &[Blocker],
    ) -> Result<Carved, Halt> {
        if let Some(halt) = self.halted.get() {
            return Err(halt);
        }
        if blockers.is_empty() {
            let span = paragraph_box(self.cx, self.para(para), &self.host);
            return Ok(Carved {
                y,
                spans: vec![(span.start, span.end - span.start)],
                push: None,
            });
        }
        let mut frame = self.frame(para, line, y, blockers);
        let spans = frame
            .carve(box_h)
            .iter()
            .map(|span| (span.start, span.end - span.start))
            .collect();
        Ok(Carved {
            y: frame.top,
            spans,
            push: frame.push(),
        })
    }

    fn build(
        &self,
        at: LineStart,
        y: Hu,
        blockers: &[Blocker],
        on_line: &mut dyn FnMut(Line) -> RowStep,
    ) -> Result<BuildEnd, Halt> {
        if let Some(halt) = self.halted.get() {
            return Err(halt);
        }
        if !blockers.is_empty() {
            let mut redo = false;
            let (end, _) = self.fill(at, y, blockers, &mut |line| {
                let step = on_line(line);
                redo = matches!(step, RowStep::Redo);
                step
            })?;
            return match end {
                RowsEnd::Finished => Ok(BuildEnd::Finished),
                RowsEnd::Stopped if redo => Ok(BuildEnd::Redo),
                RowsEnd::Stopped => Ok(BuildEnd::Stopped),
                RowsEnd::Pushed => Ok(BuildEnd::Pushed),
                RowsEnd::Unusable => Err(Halt("line_unfit")),
            };
        }
        let (lines, from) = self.free_lines(at)?;
        let grid = self.facts(at.para).y_grid.max(1);
        let mut top = y;
        for line in &lines[from..] {
            match on_line(Line {
                y: top,
                ..line.clone()
            }) {
                RowStep::Next { y } => top = (y + grid - 1).div_euclid(grid) * grid,
                RowStep::Redo => return Ok(BuildEnd::Redo),
                RowStep::Stop => return Ok(BuildEnd::Stopped),
            }
        }
        Ok(BuildEnd::Finished)
    }

    fn table(
        &self,
        key: ObjKey,
        carry: Option<&TableCarry>,
        budget: Option<Hu>,
        force: bool,
    ) -> Result<TableOut, Halt> {
        match &self.para(key.para).controls[usize::from(key.control)] {
            Control::Table(table) => self.lay_inner(table, carry, budget, force),
            _ => Err(Halt("nested_table")),
        }
    }

    fn inline_table(&self, key: ObjKey) -> Option<NestedTable> {
        let sizes = self.inline_sizes(key.para).ok()?;
        sizes
            .0
            .iter()
            .find(|(control, ..)| *control == key.control)
            .and_then(|(_, _, table)| table.clone())
    }
}

// ── 측정 ─────────────────────────────────────────────────────────
/// 표 하나의 측정 — 바뀌지 않는 입력과 한도 없이 짠 기록.
#[derive(Debug)]
pub(crate) struct Measured {
    pub spec: Arc<TableSpec>,
    pub whole: Arc<WholeTable>,
}

/// 표 하나를 한도 없이 짠다. 어디에 놓이는지는 묻지 않는다.
pub(crate) fn measure(cx: &ListCx<'_>, table: &Table) -> Measured {
    let laid = table_spec(table, cx.styles).and_then(|spec| Ok((lay_table(cx, table, &spec, None, None, false)?, spec)));
    let (spec, out) = match laid {
        Ok((out @ TableOut::Placed { .. }, spec)) => (spec, out),
        Ok((TableOut::NoFit, _)) => stand_in(*cx, table, Halt::PIECE_STALLED),
        Err(halt) => stand_in(*cx, table, halt),
    };
    let TableOut::Placed { w, h, table: made, .. } = out else { unreachable!("한도 없이 짠 표") };
    let whole = WholeTable { table: made, size: (w, h), setup: ListSetup::of(cx), shape: TableShape::of(table) };
    Measured { spec: Arc::new(spec), whole: Arc::new(whole) }
}

/// 짜다가 스스로 멈춘 표 대신 두는 빈 틀(선언 크기, 빈 칸 하나). 여기 오면 조판의 잘못이라 셈에 남긴다([`halted`]). 문서는 열리고 글은 문서에 그대로 있다.
fn stand_in(cx: ListCx<'_>, table: &Table, halt: Halt) -> (TableSpec, TableOut) {
    struct Blank;
    impl CellLayer for Blank {
        fn lay(&mut self, _: u32, _: &Slot, _: Option<Hu>, _: Option<&ListCarry>) -> Result<CellOut, Halt> {
            Ok(CellOut { ret: ListRet::Done, content_h: 0, list: None, next: None })
        }
    }
    halted(halt);
    let one = Table {
        row_count: 1,
        col_count: 1,
        cell_spacing: 0,
        cells: vec![Cell::new_empty(0, 0, table.common.width, table.common.height, table.border_fill_id)],
        common: table.common.clone(),
        border_fill_id: table.border_fill_id,
        outer_margin_left: table.outer_margin_left,
        outer_margin_right: table.outer_margin_right,
        outer_margin_top: table.outer_margin_top,
        outer_margin_bottom: table.outer_margin_bottom,
        ..Default::default()
    };
    let laid = table_spec(&one, cx.styles).and_then(|spec| Ok((lay_table_with(&cx, &one, &spec, None, None, false, &mut Blank)?, spec)));
    let (out, spec) = laid.expect("한 칸 빈 표");
    (spec, out)
}
