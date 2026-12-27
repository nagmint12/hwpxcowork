//! 글자 폭이 있는 가짜 줄 층: 개체 옆 조각, 개체 아래로 내려 짓는 줄, 문단 중간에서 이어 짓기, 단 묶음.
//!
//! 글자는 문단마다 같은 폭이고 부호는 폭이 없다. 표는 조각 높이만 정해 둔 대역이다. 기대값은 한/글의 규칙으로
//! 손으로 셈했다.
use super::super::*;
use super::{cell_host, grid_up, seat_line, WIDTH};
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;
use std::sync::Arc;

/// 같은 폭의 글자 `chars` 개인 문단.
#[derive(Clone)]
pub(super) struct Text {
    pub chars: u32,
    pub char_w: Hu,
    pub body: Hu,
    pub gap: Hu,
    pub indent: Hu,
    pub empty: bool,
    pub top_extra: Hu,
    pub facts: ParaFacts,
}
/// 온 폭 한 줄에 다섯 글자. 본체 1,100·간격 880.
pub(super) fn text(lines: u32) -> Text {
    Text {
        chars: lines * 5,
        char_w: 2000,
        body: 1100,
        gap: 880,
        indent: 0,
        empty: false,
        top_extra: 0,
        facts: ParaFacts::default(),
    }
}
pub(super) fn with(lines: u32, edit: impl Fn(&mut ParaFacts)) -> Text {
    let mut text = text(lines);
    edit(&mut text.facts);
    text
}
/// 문단 첫 글자에 앵커가 있는 온 폭 자리차지 개체.
pub(super) fn object(para: u32, control: u16, h: Hu) -> ObjFacts {
    ObjFacts {
        key: ObjKey { para, control },
        utf16: 0,
        inline: false,
        wrap: Wrap::TopBottom,
        hold_anchor: false,
        allow_overlap: false,
        is_table: false,
        can_split: false,
        v_off: 0,
        v_frame: None,
        h_from: 0,
        h_to: WIDTH,
        h_off: 0,
        h_align: HAlign::Left,
        size: (WIDTH, h),
        ascent: 0,
    }
}
/// 어울림 개체(왼쪽에서 x, 폭 w).
pub(super) fn square(para: u32, control: u16, x: Hu, w: Hu, h: Hu) -> ObjFacts {
    ObjFacts {
        wrap: Wrap::Square,
        h_off: x,
        size: (w, h),
        ..object(para, control, h)
    }
}
pub(super) fn split_table(para: u32, control: u16) -> ObjFacts {
    ObjFacts {
        is_table: true,
        can_split: true,
        ..object(para, control, 0)
    }
}

#[derive(Default)]
pub(super) struct Flow {
    pub width: Hu,
    pub paras: Vec<Text>,
    /// 표 → 조각마다의 높이.
    pub tables: HashMap<ObjKey, Vec<Hu>>,
    pub compat: Compat,
    /// 표에 넘긴 (조각 번호, A).
    pub asked: RefCell<Vec<(u32, Option<Hu>)>>,
}
impl Flow {
    pub(super) fn new(paras: Vec<Text>) -> Flow {
        Flow {
            width: WIDTH,
            paras,
            ..Default::default()
        }
    }
    pub(super) fn table(mut self, para: u32, control: u16, pieces: &[Hu]) -> Flow {
        self.tables
            .insert(ObjKey { para, control }, pieces.to_vec());
        self
    }
    pub(super) fn compat(mut self, compat: Compat) -> Flow {
        self.compat = compat;
        self
    }
    fn host(&self, limit: Option<Hu>, resumed: bool) -> ListHost {
        ListHost {
            width: self.width,
            ..cell_host(limit, resumed)
        }
    }
    /// 한도 없이.
    pub(super) fn whole(&self) -> ListPiece {
        match layout_list(self, self.host(None, false), None) {
            Ok(ListOut::Done(piece)) => piece,
            other => panic!("{other:?}"),
        }
    }
    /// 한도를 하나씩 써서 끝까지. 새 칸의 첫 줄이 안 들면 멈춘다.
    pub(super) fn pieces(&self, limits: &[Hu]) -> Vec<(ListPiece, Option<LineStart>)> {
        let (mut out, mut carry) = (vec![], None::<ListCarry>);
        for limit in limits {
            let host = self.host(Some(*limit), carry.is_some());
            match layout_list(self, host, carry.as_ref()) {
                Ok(ListOut::Done(piece)) => {
                    out.push((piece, None));
                    return out;
                }
                Ok(ListOut::More(piece, next)) => {
                    out.push((piece, next.start));
                    carry = Some(next);
                }
                other => panic!("{other:?}"),
            }
        }
        panic!("한도 {}개로 끝나지 않음: {out:?}", limits.len())
    }
    fn own(&self, para: u32, line: u32) -> Option<u32> {
        (line == 0 && self.paras[para as usize].empty).then_some(para)
    }
    /// 처음부터 지은 줄을 저장 줄로 준다. 세로 자리는 읽지 않으므로 터무니없는 값을 넣는다.
    pub(super) fn store_lines(&mut self) {
        let whole = self.whole();
        for (at, para) in self.paras.iter_mut().enumerate() {
            let record = whole.paras.iter().find(|p| p.para as usize == at).unwrap();
            let rows = &whole.lines[record.lines.start as usize..record.lines.end as usize];
            let mut stored: Vec<Line> = vec![];
            for (n, row) in rows.iter().enumerate() {
                let end = rows.get(n + 1).map_or(record.end, |next| next.utf16);
                let span = Span {
                    utf16: row.utf16,
                    x: row.x,
                    w: row.w,
                    tag: row.tag,
                };
                // 같은 줄의 조각은 y 가 같다.
                if n > 0 && rows[n - 1].y == row.y {
                    let line = stored.last_mut().unwrap();
                    line.spans.push(span);
                    line.end = end;
                } else {
                    stored.push(line(para, at as u32, stored.len() as u32, vec![span], end));
                }
            }
            stored.iter_mut().for_each(|line| line.y = 77_777);
            para.facts.stored = stored;
        }
    }
}
fn line(text: &Text, para: u32, n: u32, spans: Vec<Span>, end: u32) -> Line {
    Line {
        para,
        line: n,
        first_seg: 999, // 고리가 센다.
        utf16: spans[0].utf16,
        end,
        y: 0,
        box_h: text.body,
        text_h: text.body,
        baseline: text.body * 85 / 100,
        spacing: text.gap,
        body: text.body,
        pitch: text.body + text.gap,
        top_extra: text.top_extra,
        spans,
        last: end >= text.chars,
    }
}

impl ListEnv for Flow {
    fn paras(&self) -> u32 {
        self.paras.len() as u32
    }
    fn facts(&self, para: u32) -> Rc<ParaFacts> {
        Rc::new(self.paras[para as usize].facts.clone())
    }
    fn compat(&self) -> Compat {
        self.compat
    }
    fn carve(
        &self,
        para: u32,
        line: u32,
        y: Hu,
        box_h: Hu,
        blockers: &[Blocker],
    ) -> Result<Carved, Halt> {
        Ok(super::carve_line(self.width, self.own(para, line), y, box_h, blockers).0)
    }
    fn build(
        &self,
        at: LineStart,
        mut y: Hu,
        blockers: &[Blocker],
        on_line: &mut dyn FnMut(Line) -> RowStep,
    ) -> Result<BuildEnd, Halt> {
        let text = &self.paras[at.para as usize];
        let (mut n, mut from) = (at.line, at.utf16);
        loop {
            let indent = if n == 0 { text.indent } else { 0 };
            let own = self.own(at.para, n);
            // 빈 문단의 첫 글자는 폭 없는 문단 끝이라 들여쓰기만 남는다.
            let first = indent + if text.chars == 0 { 0 } else { text.char_w };
            let Some((top, seats)) = seat_line(self.width, own, y, text.body, first, blockers)
            else {
                return Ok(BuildEnd::Pushed);
            };
            let mut end = from;
            let mut spans = vec![];
            for (i, (x, w)) in seats.into_iter().enumerate() {
                spans.push(Span {
                    utf16: end,
                    x,
                    w,
                    tag: 0,
                });
                let room = w - if i == 0 { indent } else { 0 };
                end = (end + (room / text.char_w) as u32).min(text.chars);
            }
            let mut line = line(text, at.para, n, spans, end);
            line.y = top;
            match on_line(line) {
                RowStep::Next { y: next } => {
                    (n, from, y) = (n + 1, end, grid_up(next, text.facts.y_grid));
                }
                RowStep::Redo => return Ok(BuildEnd::Redo),
                RowStep::Stop => return Ok(BuildEnd::Stopped),
            }
        }
    }
    fn table(
        &self,
        key: ObjKey,
        carry: Option<&TableCarry>,
        budget: Option<Hu>,
        force: bool,
    ) -> Result<TableOut, Halt> {
        let (k, pieces) = (carry.map_or(0, |c| c.k), &self.tables[&key]);
        self.asked.borrow_mut().push((k, budget));
        let h = pieces[k as usize];
        if !force && budget.is_some_and(|a| a < h) {
            return Ok(TableOut::NoFit);
        }
        let more = k as usize + 1 < pieces.len();
        let piece = TablePiece {
            k,
            more,
            h,
            ..Default::default()
        };
        let need = (!more && k == 0).then_some(h);
        let record = TablePieceRecord {
            piece,
            need,
            col_edges: vec![],
            contents: vec![],
            next: None,
            header: None,
        };
        let table = NestedTable {
            frame: (0, 0),
            caption: None,
            caption_list: None,
            record: Arc::new(record),
        };
        let next = more.then(|| TableCarry {
            k: k + 1,
            ..Default::default()
        });
        Ok(TableOut::Placed {
            w: WIDTH,
            h,
            table,
            next,
            need,
        })
    }
}

/// 줄마다 (문단, 글자 자리, y, x, 폭).
pub(super) fn lines(piece: &ListPiece) -> Vec<(u32, u32, Hu, Hu, Hu)> {
    let of = |p: &ParaRec| {
        let para = p.para;
        piece.lines[p.lines.start as usize..p.lines.end as usize]
            .iter()
            .map(move |l| (para, l.utf16, l.y, l.x, l.w))
    };
    piece.paras.iter().flat_map(of).collect()
}
/// 개체마다 (조판 부호 차례, 표 조각 번호, y, 높이).
pub(super) fn objects(piece: &ListPiece) -> Vec<(u16, u32, Hu, Hu)> {
    let rec = |o: &ObjectRec| (o.key.control, o.piece, o.y, o.h);
    piece.objects.iter().map(rec).collect()
}
/// 다음 조각의 (문단, 줄, 글자 자리, 앞에서 쓴 가로 조각 수).
fn start(at: &Option<LineStart>) -> (u32, u32, u32, u32) {
    let at = at.expect("이어질 글이 있다");
    (at.para, at.line, at.utf16, at.seg)
}

/// 첫 글자(2,000)가 개체 옆 조각(1,500)보다 넓으면 줄은 개체 아래로 내려간다. 다시 깎는 자리도 내려간 자리다 — 옛 흐름 y 에서
/// 깎으면 온 폭 줄이 개체 위에 겹친다. 저장 줄로 주어도 같다.
#[test]
fn a_line_whose_first_letter_does_not_fit_beside_goes_below() {
    let side = |f: &mut ParaFacts| f.objects = vec![square(0, 0, 1500, 8500, 5000)];
    let mut flow = Flow::new(vec![with(2, side)]);
    let want = [(0, 0, 5000, 0, WIDTH), (0, 5, 6980, 0, WIDTH)];
    let whole = flow.whole();
    assert_eq!(lines(&whole), want);
    assert_eq!((objects(&whole), whole.used), (vec![(0, 0, 0, 5000)], 8080));
    flow.store_lines();
    assert_eq!(flow.whole(), whole);
    // 한도 6,100 이면 내려간 첫 줄까지. 옛 자리로 셈하면 둘째 줄도 든다.
    let cut = flow.pieces(&[6100, 6100]);
    assert_eq!(
        (lines(&cut[0].0), cut[0].0.used),
        (want[..1].to_vec(), 6100)
    );
    assert_eq!((start(&cut[0].1), cut[1].0.used), ((0, 1, 5, 1), 1100));
}

/// 한/글 2022 의 줄(시험지 q30, 안쪽 폭 42,520): 10pt 두 글자 문단에 앵커가 있는 어울림 그림 옆으로 30pt 문단이 온다.
#[test]
fn lines_beside_a_picture_match_hangul() {
    let (small, big) = ((972, 1000, 600), (2912, 3000, 1800));
    let para = |chars, (char_w, body, gap)| Text {
        chars,
        char_w,
        body,
        gap,
        ..text(0)
    };
    // 그림은 (오른쪽에 남는 폭, 오프셋, 높이).
    let run = |pictures: &[(Hu, Hu, Hu)], second: Text| {
        let mut anchor = para(2, small);
        let picture = |(i, (side, v_off, h)): (usize, &(Hu, Hu, Hu))| ObjFacts {
            v_off: *v_off,
            ..square(0, i as u16, 0, 42_520 - side, *h)
        };
        anchor.facts.objects = pictures.iter().enumerate().map(picture).collect();
        let mut flow = Flow::new(vec![anchor, second, para(5, small)]);
        flow.width = 42_520;
        let whole = flow.whole();
        (lines(&whole)[1..].to_vec(), whole.used)
    };
    let full = |para, at, y| (para, at, y, 0, 42_520);
    // 옆 폭 2,000 에는 30pt 글자(2,912)가 안 든다. 문단 위 간격 400 은 내려간 자리에 더해지지 않는다.
    let lowered = (vec![full(1, 0, 6000), full(2, 0, 10_800)], 11_800);
    assert_eq!(run(&[(2000, 0, 6000)], para(3, big)), lowered);
    let mut spaced = para(3, big);
    spaced.facts.before = 400;
    assert_eq!(run(&[(2000, 0, 6000)], spaced), lowered);
    // 옆 폭 4,000 이어도 첫 줄 들여쓰기 1,500 을 빼면 모자란다.
    let mut indented = para(3, big);
    indented.indent = 1500;
    assert_eq!(run(&[(4000, 0, 6000)], indented), lowered);
    // 계단꼴: 4,000 아래는 옆 폭이 8,000 이라 거기서 멈춘다.
    let stairs = [(2000, 0, 4000), (8000, 4000, 4000)];
    assert_eq!(
        run(&stairs, para(4, big)),
        (
            vec![
                (1, 0, 4000, 34_520, 8000),
                full(1, 2, 8800),
                full(2, 0, 13_600)
            ],
            14_600
        )
    );

    // 나뉘는 칸(한도 25,779): 내려간 자리가 한도를 넘으면 그 줄부터 다음 조각의 맨 위. 그림은 앞 조각에 남는다.
    let mut paras = vec![para(1, (972, 1100, 880)); 9];
    let mut anchor = para(2, small);
    anchor.facts.objects = vec![square(9, 0, 0, 40_520, 7000)];
    paras.extend([anchor, para(3, big), para(4, small)]);
    let mut flow = Flow::new(paras);
    flow.width = 42_520;
    let out = flow.pieces(&[25_779, 65_479]);
    assert_eq!(
        *lines(&out[0].0).last().unwrap(),
        (9, 0, 17_820, 40_520, 2000)
    );
    assert_eq!(
        (objects(&out[0].0), out[0].0.used),
        (vec![(0, 0, 17_820, 7000)], 24_820)
    );
    assert_eq!(lines(&out[1].0), [full(10, 0, 0), full(11, 0, 4800)]);
    assert_eq!(out[1].0.used, 5800);
}

/// 앞 간격이 있는 문단이 개체 아래로 내려가도 앞 간격은 두 번 들지 않는다. 뒤 개체는 내려간 흐름 y(앞 간격을 뺀 값)에서 놓인다.
#[test]
fn a_lowered_line_keeps_the_space_before_out_of_the_flow() {
    let mut second = with(1, |f| {
        f.before = 600;
        f.objects = vec![ObjFacts {
            wrap: Wrap::Behind,
            ..object(1, 0, 100)
        }];
    });
    second.chars = 3;
    let side = |f: &mut ParaFacts| f.objects = vec![square(0, 0, 1500, 8500, 5000)];
    let flow = Flow::new(vec![with(1, side), second]);
    let whole = flow.whole();
    let ys: Vec<Hu> = lines(&whole).iter().map(|l| l.2).collect();
    assert_eq!(ys, [5000, 6980 + 600]);
    assert_eq!(objects(&whole)[1], (0, 0, 6980, 100));

    let mut first = with(1, |f| f.before = 600);
    first.facts.objects = vec![square(0, 0, 1500, 8500, 5000)];
    let whole = Flow::new(vec![first]).whole();
    assert_eq!((lines(&whole)[0].2, whole.used), (5000, 6100));
}

/// 빈 앵커 줄은 제 개체에 막혀도 폭 0 으로 제자리에 선다. 첫 줄 들여쓰기가 양수면 그 조각에 들지 못해 개체 아래로 간다. 개체가 더
/// 이어지면 내려갈 자리가 없으므로 들여쓰기가 있어도 제자리다(한/글 시험지 q25, 공개 문서 9건·1건).
#[test]
fn an_indented_empty_anchor_goes_below_a_finished_object_only() {
    let run = |indent, pieces: &[Hu]| {
        let mut anchor = with(0, |f| f.objects = vec![split_table(0, 0)]);
        (anchor.empty, anchor.indent) = (true, indent);
        let flow = Flow::new(vec![anchor, text(1)]).table(0, 0, pieces);
        let out = flow.pieces(&[10_000; 2]);
        out.iter()
            .map(|(piece, _)| lines(piece))
            .collect::<Vec<_>>()
    };
    let below = (1, 0, 3000, 0, WIDTH);
    assert_eq!(run(0, &[3000]), [vec![(0, 0, 0, 0, 0), below]]);
    let lowered = [(0, 0, 3000, 0, WIDTH), (1, 0, 4980, 0, WIDTH)];
    assert_eq!(run(500, &[3000]), [lowered.to_vec()]);
    let next = (1, 0, 2000, 0, WIDTH);
    for indent in [0, 500] {
        assert_eq!(
            run(indent, &[3000, 2000]),
            [vec![(0, 0, 0, 0, 0)], vec![next]]
        );
    }
}

/// 개체 양옆에 조각 둘인 줄이 두 개, 그 아래 온 폭 줄이 두 개. 어디서 끊어도 앞에서 쓴 가로 조각 수가 이어진다.
#[test]
fn the_segment_count_survives_every_cut() {
    let flow = |widow| {
        // 한 줄에 왼쪽 둘 + 오른쪽 둘 = 네 글자, 온 폭은 다섯.
        let mut text = with(0, |f| {
            f.objects = vec![square(0, 0, 4000, 2000, 3000)];
            f.widow = widow;
        });
        text.chars = 18;
        Flow::new(vec![text])
    };
    let whole = flow(false).whole();
    let want = [
        (0, 0, 0, 0, 4000),
        (0, 2, 0, 6000, 4000),
        (0, 4, 1980, 0, 4000),
        (0, 6, 1980, 6000, 4000),
        (0, 8, 3960, 0, WIDTH),
        (0, 13, 5940, 0, WIDTH),
    ];
    assert_eq!(lines(&whole), want);
    let cut = |widow, limit| {
        let out = flow(widow).pieces(&[limit, 20_000]);
        assert_eq!(out[1].0.paras[0].first_seg, start(&out[0].1).3);
        start(&out[0].1)
    };
    // 한 줄·두 줄·세 줄.
    assert_eq!(cut(false, 3000), (0, 1, 4, 2));
    assert_eq!(cut(false, 4000), (0, 2, 8, 4));
    assert_eq!(cut(false, 6000), (0, 3, 13, 5));
    // 끝 줄만 넘치면 한 줄 더 되감는다. 되감은 줄의 수가 이어진다.
    assert_eq!(cut(true, 6000), (0, 2, 8, 4));
}

/// 이어받은 조각 안에서 다시 끊어도 문단 처음부터 센 값이다.
#[test]
fn the_segment_count_adds_up_over_three_pieces() {
    let mut text = with(0, |f| f.objects = vec![square(0, 0, 4000, 2000, 3000)]);
    text.chars = 23;
    let out = Flow::new(vec![text]).pieces(&[4000, 3500, 3500]);
    let first: Vec<u32> = out.iter().map(|(p, _)| p.paras[0].first_seg).collect();
    assert_eq!(first, [0, 4, 6]);
}

/// 줄을 짓다 밀림 2 를 만나면 줄이 하나도 오지 않고 끝난다. 그 줄부터 다음 조각이고 되감지 않는다(되감으면 '다음 문단과 함께'가
/// 앵커 문단까지 데려간다).
#[test]
fn a_build_that_ends_pushed_cuts_before_that_line() {
    let mut anchor = with(0, |f| {
        f.objects = vec![split_table(1, 0)];
        f.keep_next = true;
    });
    anchor.empty = true;
    let flow = Flow::new(vec![text(1), anchor, text(1)]).table(1, 0, &[3000, 2000]);
    let out = flow.pieces(&[20_000; 2]);
    let want = vec![(0, 0, 0, 0, WIDTH), (1, 0, 1980, 0, 0)];
    assert_eq!((lines(&out[0].0), out[0].0.used), (want, 4980));
    assert_eq!(start(&out[0].1), (2, 0, 0, 0));
    assert_eq!(objects(&out[1].0), [(0, 1, 0, 2000)]);
}

/// 저장 줄을 버리고 다시 짓다가 한 줄도 못 짓고 밀리면 저장 줄은 그대로 살아서 다음 조각이 다시 견준다. 한 줄이라도 지었으면 뒤
/// 저장 줄은 죽었다.
#[test]
fn stored_lines_outlive_a_push_that_built_nothing() {
    // 저장 줄: 온 폭에서 4 모자란 폭(다시 짓게 된다), 상자 높이는 지금(1,100)과 다르다.
    let run = |v_off, box_h| {
        let table = ObjFacts {
            v_off,
            ..split_table(0, 0)
        };
        let anchor = with(1, |f| f.objects = vec![table.clone()]);
        let mut flow = Flow::new(vec![anchor, text(2)]).table(0, 0, &[3000, 500]);
        let text = flow.paras[1].clone();
        let row = |n: u32| {
            let utf16 = n * 5;
            let span = Span {
                utf16,
                x: 0,
                w: WIDTH - 4,
                tag: 0,
            };
            Line {
                box_h,
                ..line(&text, 1, n, vec![span], utf16 + 5)
            }
        };
        flow.paras[1].facts.stored = (0..2).map(row).collect();
        let at = flow.pieces(&[20_000; 2])[0].1.unwrap();
        ((at.para, at.line), at.stored)
    };
    // 표가 3,000 에서 시작: 둘째 문단 첫 줄(1,980)의 저장 상자는 표에 안 닿고, 새로 지을 줄의 상자는 닿는다.
    assert_eq!(run(3000, 1000), ((1, 0), true));
    // 표가 4,000 에서 시작: 첫 줄은 짓고 둘째 줄(3,960)에서 밀린다.
    assert_eq!(run(4000, 1000), ((1, 1), false));
}

/// 1단이어도 단 정의가 다시 나오면 단 묶음이 갈린다. 새 묶음은 앞 묶음 아래끝(줄 간격·문단 아래 간격 없이) + 간격에서 시작하고,
/// 간격은 사용 높이에 든다.
#[test]
fn a_repeated_column_definition_starts_a_new_band() {
    let band = |f: &mut ParaFacts| f.new_band = Some(1134);
    let flow = || {
        let first = with(2, |f| f.after = 500);
        let last = with(1, |f| {
            band(f);
            f.before = 300;
        });
        Flow::new(vec![first, last])
    };
    let whole = flow().whole();
    let ys = |piece: &ListPiece| lines(piece).iter().map(|l| l.2).collect::<Vec<_>>();
    // 묶음 1 = 3,080. 묶음 2 = 300 + 1,100.
    assert_eq!(
        (ys(&whole), whole.used),
        (vec![0, 1980, 4514], 3080 + 1134 + 1400)
    );
    assert_eq!(whole.need, Some(5614));
    assert_eq!(flow().pieces(&[5614])[0].0, whole);
    // 묶음은 열렸는데 첫 줄이 안 들면 간격까지 이 조각에 남는다. 묶음도 못 열면 앞 묶음에서 끝난다.
    let cut = |limit| {
        let out = flow().pieces(&[limit, 20_000]);
        assert_eq!((start(&out[0].1), out[1].0.used), ((1, 0, 0, 0), 1400));
        out[0].0.used
    };
    assert_eq!([cut(5613), cut(4214), cut(4213)], [4214, 4214, 3080]);
    // 문단 비트 7: 마지막 줄 뒤 간격과 문단 아래 간격까지가 묶음의 높이다.
    let keep_tail = Compat {
        keep_tail: true,
        ..Default::default()
    };
    let kept = flow().compat(keep_tail).whole();
    assert_eq!(kept.used, (3960 + 500) + 1134 + (300 + 1980));
}

/// 한/글 2022 의 칸(시험지 q23·q32, 구역 `spaceColumns` 0·1,134·3,000): 본체 1,000·간격 600 인 한 줄 문단들.
#[test]
fn bands_match_hangul() {
    let para = |band| Text {
        body: 1000,
        gap: 600,
        ..with(1, |f| f.new_band = band)
    };
    // 묶음마다 `rows` 줄씩 셋.
    let bands = |gap, rows| {
        let at = |i: usize| para((i > 0 && i % rows == 0).then_some(gap));
        Flow::new((0..3 * rows).map(at).collect())
    };
    let used = |gap| bands(gap, 3).whole().used;
    assert_eq!([used(0), used(1134), used(3000)], [12_600, 14_868, 18_600]);
    // 아홉 줄씩, 한도 23,799: (앞 조각 줄 수, 사용 높이), (뒤 조각의 것).
    let split = |gap| {
        let out = bands(gap, 9).pieces(&[23_799, 65_479]);
        [0, 1].map(|i| (out[i].0.lines.len(), out[i].0.used))
    };
    assert_eq!(split(0), [(15, 22_800), (12, 18_000)]);
    assert_eq!(split(1134), [(14, 22_334), (13, 20_734)]);
    assert_eq!(split(3000), [(13, 22_600), (14, 24_200)]);

    // 묶음 1·2 의 둘째 문단에 자리차지 그림(높이 1,500). 묶음 0 끝 문단의 아래 간격, 묶음 1 첫 문단의 위 간격.
    let pictures = |gap, after, before| {
        let mut paras: Vec<Text> = (0..6)
            .map(|i| para((i == 2 || i == 4).then_some(gap)))
            .collect();
        paras[1].facts.after = after;
        paras[2].facts.before = before;
        for i in [3, 5] {
            paras[i].facts.objects = vec![object(i as u32, 0, 1500)];
        }
        let whole = Flow::new(paras).whole();
        (whole.objects[0].y, whole.objects[1].y, whole.used)
    };
    assert_eq!(pictures(0, 0, 0), (4200, 8300, 10_800));
    assert_eq!(pictures(0, 600, 0), (4200, 8300, 10_800));
    assert_eq!(pictures(0, 0, 400), (4600, 8700, 11_200));
    assert_eq!(pictures(3000, 0, 0), (7200, 14_300, 16_800));
    assert_eq!(pictures(3000, 600, 0), (7200, 14_300, 16_800));
    assert_eq!(pictures(3000, 0, 400), (7600, 14_700, 17_200));
}

/// 단 묶음의 높이는 자리차지 개체의 아래끝까지다(글 뒤 개체는 아니다). 넘길 개체가 있으면 자리가 남아도 새 묶음을 열지 않는다.
#[test]
fn objects_decide_where_the_next_band_starts() {
    let run = |wrap, h, limit: &[Hu]| {
        let mut anchor = text(1);
        // 앵커 줄 아래에 놓인다.
        anchor.facts.objects = vec![ObjFacts {
            wrap,
            v_off: 1100,
            ..object(0, 0, h)
        }];
        let last = with(1, |f| f.new_band = Some(1134));
        let flow = Flow::new(vec![anchor, last]);
        let out = flow.pieces(limit);
        let seen = |(p, _): &(ListPiece, _)| (lines(p).iter().map(|l| l.2).collect(), p.used);
        out.iter().map(seen).collect::<Vec<(Vec<Hu>, Hu)>>()
    };
    assert_eq!(
        run(Wrap::TopBottom, 3000, &[20_000]),
        [(vec![0, 5234], 6334)]
    );
    assert_eq!(run(Wrap::Behind, 3000, &[20_000]), [(vec![0, 2234], 4100)]);
    assert_eq!(
        run(Wrap::Behind, 9000, &[5000, 20_000]),
        [(vec![0], 1100), (vec![0], 9000)]
    );
}

/// 되감기는 단 묶음의 첫 문단을 넘지 않는다: 사슬이 묶음 첫 문단에 닿으면 원래 자리에서 자른다.
#[test]
fn rewinding_stops_at_the_band() {
    let flow = |band| {
        let chain = with(1, |f| {
            f.keep_next = true;
            f.new_band = band;
        });
        Flow::new(vec![text(1), chain, text(1)])
    };
    // 묶음 없이: 1,980 과 3,960. 묶음이 있으면 2,234 와 4,214.
    assert_eq!(start(&flow(None).pieces(&[5000, 9000])[0].1), (1, 0, 0, 0));
    assert_eq!(
        start(&flow(Some(1134)).pieces(&[5000, 9000])[0].1),
        (2, 0, 0, 0)
    );
}
