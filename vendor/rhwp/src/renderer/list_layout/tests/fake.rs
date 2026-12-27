//! 가짜 줄 층으로 목록 고리의 경계 규칙을 하나씩 본다. 줄은 높이 1,100·간격 880, 칸 위아래 여백은 282.
use super::super::*;
use super::{grid_up, plain_spec, seat_line, WIDTH};
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;
use std::sync::Arc;

const PAD_V: Hu = 282;

/// 문단 하나. `heights`·`gaps` 가 있으면 그 줄만 다르게 한다.
#[derive(Clone, Default)]
struct Para {
    lines: u32,
    empty: bool,
    heights: Vec<Hu>,
    gaps: Vec<Hu>,
    facts: ParaFacts,
}

/// 안쪽 표에 넘긴 A 와 나온 조각.
#[derive(Debug, PartialEq)]
struct InnerCall {
    budget: Option<Hu>,
    force: bool,
    /// (조각 번호, 첫 행, 끝 행, 높이, 더 있음). `None` = 첫 행도 못 둠.
    piece: Option<(u32, u16, u16, Hu, bool)>,
}

struct Env {
    paras: Vec<Para>,
    tables: HashMap<ObjKey, TableSpec>,
    inner: RefCell<Vec<InnerCall>>,
}
impl Env {
    fn new(paras: Vec<Para>) -> Env {
        Env {
            paras,
            tables: HashMap::new(),
            inner: RefCell::default(),
        }
    }
    fn line(&self, para: u32, n: u32) -> Line {
        let p = &self.paras[para as usize];
        let body = p.heights.get(n as usize).copied().unwrap_or(1100);
        let spacing = p.gaps.get(n as usize).copied().unwrap_or(880);
        let span = Span {
            utf16: n * 10,
            x: 0,
            w: WIDTH,
            tag: 0,
        };
        Line {
            para,
            line: n,
            first_seg: 0,
            utf16: n * 10,
            end: (n + 1) * 10,
            y: 0,
            box_h: body,
            text_h: body,
            baseline: body * 85 / 100,
            spacing,
            body,
            pitch: body + spacing,
            top_extra: 0,
            spans: vec![span],
            last: n + 1 == p.lines,
        }
    }
}
impl ListEnv for Env {
    fn paras(&self) -> u32 {
        self.paras.len() as u32
    }
    fn facts(&self, para: u32) -> Rc<ParaFacts> {
        Rc::new(self.paras[para as usize].facts.clone())
    }
    fn compat(&self) -> Compat {
        Compat::default()
    }
    fn carve(
        &self,
        para: u32,
        line: u32,
        y: Hu,
        box_h: Hu,
        blockers: &[Blocker],
    ) -> Result<Carved, Halt> {
        let own_empty = line == 0 && self.paras[para as usize].empty;
        Ok(super::carve_line(WIDTH, own_empty.then_some(para), y, box_h, blockers).0)
    }
    fn build(
        &self,
        at: LineStart,
        mut y: Hu,
        blockers: &[Blocker],
        on_line: &mut dyn FnMut(Line) -> RowStep,
    ) -> Result<BuildEnd, Halt> {
        let mut n = at.line;
        let para = &self.paras[at.para as usize];
        loop {
            let mut line = self.line(at.para, n);
            let own = (n == 0 && para.empty).then_some(at.para);
            let Some((top, spans)) = seat_line(WIDTH, own, y, line.box_h, 0, blockers) else {
                return Ok(BuildEnd::Pushed);
            };
            (line.y, line.spans[0].w) = (top, spans[0].1);
            match on_line(line) {
                RowStep::Next { y: next } => {
                    (n, y) = (n + 1, grid_up(next, para.facts.y_grid));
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
        let out = lay_piece(&self.tables[&key], carry, budget, force, &mut OneLineCells)?;
        let piece = out.as_ref().map(|r| {
            let (first, last) = (r.piece.rows.first().unwrap(), r.piece.rows.last().unwrap());
            (r.piece.k, first.row, last.row, r.piece.h, r.piece.more)
        });
        self.inner.borrow_mut().push(InnerCall {
            budget,
            force,
            piece,
        });
        let Some(mut record) = out else {
            return Ok(TableOut::NoFit);
        };
        let next = record.next.take().map(|next| *next);
        Ok(TableOut::Placed {
            w: record.piece.w,
            h: record.piece.h,
            need: record.need,
            table: NestedTable {
                frame: (0, 0),
                caption: None,
                caption_list: None,
                record: Arc::new(record),
            },
            next,
        })
    }
}

/// 안쪽 표의 칸: 한 줄짜리 문단 하나.
struct OneLineCells;
impl CellLayer for OneLineCells {
    fn lay(
        &mut self,
        _cell: u32,
        slot: &Slot,
        budget: Option<Hu>,
        carry: Option<&ListCarry>,
    ) -> Result<CellOut, Halt> {
        lay_cell(&Env::new(vec![text(1)]), budget, slot.has(RESUMED), carry)
    }
}

/// 칸 하나를 행 예산 `budget` 으로 짠다(여백을 뺀 값이 목록의 한도다).
fn lay_cell(
    env: &Env,
    budget: Option<Hu>,
    resumed: bool,
    carry: Option<&ListCarry>,
) -> Result<CellOut, Halt> {
    let host = super::cell_host(budget.map(|b| (b - PAD_V).max(0)), resumed);
    Ok(super::cell_out(layout_list(env, host, carry)?, PAD_V))
}

fn text(lines: u32) -> Para {
    Para {
        lines,
        ..Para::default()
    }
}
fn texts(count: u32) -> Vec<Para> {
    (0..count).map(|_| text(1)).collect()
}
/// 문단 첫 글자에 앵커가 있는 자리차지 개체.
fn object(para: u32, control: u16, h: Hu) -> ObjFacts {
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
fn splittable(para: u32, control: u16) -> ObjFacts {
    ObjFacts {
        is_table: true,
        can_split: true,
        ..object(para, control, 0)
    }
}
/// 한 열 `rows` 행, 행마다 선언 높이 4,100.
fn one_column(rows: u16) -> TableSpec {
    let cells = (0..rows)
        .map(|row| CellSpec {
            row,
            col: 0,
            row_span: 1,
            col_span: 1,
            decl_h: 4100,
            min_h: PAD_V,
            pad_v: PAD_V,
            header: false,
        })
        .collect();
    let mut spec = plain_spec(rows, 1, Split::Cell, cells);
    spec.col_edges = vec![0, WIDTH];
    spec.index_rows()
}

/// 칸 조각 하나의 결과를 견주기 쉬운 꼴로.
#[derive(Debug, PartialEq)]
struct Piece {
    ret: ListRet,
    content_h: Hu,
    /// (문단, 줄 수)
    lines: Vec<(u32, usize)>,
    /// (조판 부호 차례, 표 조각 번호, y, 높이, 더 있음)
    objects: Vec<(u16, u32, Hu, Hu, bool)>,
}
fn piece(
    ret: ListRet,
    content_h: Hu,
    lines: &[(u32, usize)],
    objects: &[(u16, u32, Hu, Hu, bool)],
) -> Piece {
    Piece {
        ret,
        content_h,
        lines: lines.to_vec(),
        objects: objects.to_vec(),
    }
}

/// 이어짐이 없어질 때까지 예산을 하나씩 써서 짠다. 줄을 새로 짓든, 저장 줄이 맞든, 저장 줄의 폭이 틀려 버리고 다시
/// 짓든 결과가 같아야 한다.
fn pieces(env: &mut Env, budgets: &[Hu]) -> Vec<Piece> {
    let built = pieces_once(env, budgets);
    let inner = env.inner.take();
    for off in [0, 4] {
        for para in 0..env.paras.len() as u32 {
            let lines = 0..env.paras[para as usize].lines;
            let mut stored: Vec<Line> = lines.map(|n| env.line(para, n)).collect();
            stored.iter_mut().for_each(|line| line.spans[0].w -= off);
            env.paras[para as usize].facts.stored = stored;
        }
        assert_eq!(pieces_once(env, budgets), built, "저장 줄 폭 차이 {off}");
        assert_eq!(env.inner.take(), inner, "저장 줄 폭 차이 {off}");
    }
    env.inner.replace(inner);
    built
}
fn pieces_once(env: &Env, budgets: &[Hu]) -> Vec<Piece> {
    let (mut out, mut carry) = (Vec::new(), None);
    for (i, budget) in budgets.iter().enumerate() {
        let cell = lay_cell(env, Some(*budget), i > 0, carry.as_ref())
            .unwrap_or_else(|halt| panic!("{i}째 조각에서 멈춤: {}", halt.0));
        let list = cell.list.as_deref();
        out.push(Piece {
            ret: cell.ret,
            content_h: cell.content_h,
            lines: list.map_or(vec![], |l| {
                l.paras.iter().map(|p| (p.para, p.lines.len())).collect()
            }),
            objects: list.map_or(vec![], |l| {
                l.objects
                    .iter()
                    .map(|o| (o.key.control, o.piece, o.y, o.h, o.more))
                    .collect()
            }),
        });
        carry = cell.next;
        if carry.is_none() {
            return out;
        }
    }
    panic!("예산 {}개로 끝나지 않음: {out:?}", budgets.len());
}

use ListRet::{Done, More, Nothing};

/// 칸의 줄은 한도와 같으면 들고, 새 칸에서 1 모자라면 한 줄도 못 놓는다(반환 3).
#[test]
fn first_line_boundary() {
    let mut env = Env::new(vec![text(1)]);
    assert_eq!(
        pieces(&mut env, &[1382]),
        [piece(Done, 1382, &[(0, 1)], &[])]
    );
    assert_eq!(pieces(&mut env, &[1381]), [piece(Nothing, 0, &[], &[])]);
    let cell = lay_cell(&env, Some(1382), false, None).ok().unwrap();
    assert_eq!(cell.list.unwrap().need, Some(1100));
}

/// 표의 `need` 도 정확하다: 그 A 면 한도 없는 결과 그대로, 1 모자라면 끝 행이 1 낮아진다.
#[test]
fn need_of_a_table_is_exact() {
    let spec = one_column(3);
    let lay = |a| {
        lay_piece(&spec, None, a, false, &mut OneLineCells)
            .unwrap()
            .unwrap()
    };
    let whole = lay(None);
    // 행 셋(4,100씩) + 여유 100.
    assert_eq!((whole.piece.h, whole.need), (12_300, Some(12_400)));
    assert_eq!(lay(Some(12_400)), whole);
    assert_eq!(lay(Some(12_399)).piece.h, 12_299);
}

/// 빈 앵커에 19행 안쪽 표, 뒤에 글 한 줄. 한/글의 칸 내용 높이가 37,182 와 42,382 다.
#[test]
fn nested_table_split_keeps_following_text_for_the_last_piece() {
    let mut anchor = text(1);
    anchor.empty = true;
    anchor.facts.objects = vec![splittable(0, 0)];
    let mut env = Env::new(vec![anchor, text(1)]);
    env.tables.insert(
        ObjKey {
            para: 0,
            control: 0,
        },
        one_column(19),
    );
    assert_eq!(
        pieces(&mut env, &[37_941, 65_661]),
        [
            piece(More, 37_182, &[(0, 1)], &[(0, 0, 0, 36_900, true)]),
            piece(Done, 42_382, &[(1, 1)], &[(0, 1, 0, 41_000, false)]),
        ]
    );
    let call = |budget, force, piece| InnerCall {
        budget: Some(budget),
        force,
        piece: Some(piece),
    };
    assert_eq!(
        env.inner.take(),
        [
            call(37_658, false, (0, 0, 8, 36_900, true)),
            call(65_378, true, (1, 9, 18, 41_000, false)),
        ]
    );
}

/// 이어받은 조각의 첫 문단에서 큰 개체만 들고 그 아래 앵커 줄이 안 들어도 나아간 것이다 — 다음 조각에 줄이 온다(첫 조각이면 그대로 되던 것).
#[test]
fn an_object_alone_in_a_resumed_piece_is_progress() {
    let mut anchor = text(1);
    anchor.facts.objects = vec![object(1, 0, 9_000)];
    let mut env = Env::new(vec![text(5), anchor, text(1)]);
    let big = [(0, 0, 0, 9_000, false)];
    assert_eq!(
        pieces(&mut env, &[10_000; 4])[1..],
        [piece(More, 9_282, &[], &big), piece(Done, 3_362, &[(1, 1), (2, 1)], &[])]
    );
}

/// 글 있는 앵커에 그림과 세 조각으로 나뉘는 표. 두 조각 앞에 놓은 그림이 다시 놓이면 안 된다.
#[test]
fn picture_beside_a_three_piece_table_is_placed_once() {
    let mut anchor = text(1);
    let behind = ObjFacts {
        wrap: Wrap::Behind,
        ..object(0, 0, 500)
    };
    anchor.facts.objects = vec![behind, splittable(0, 1)];
    let mut env = Env::new(vec![anchor, text(1)]);
    env.tables.insert(
        ObjKey {
            para: 0,
            control: 1,
        },
        one_column(12),
    );
    let first = [(0, 0, 0, 500, false), (1, 0, 0, 19_617, true)];
    assert_eq!(
        pieces(&mut env, &[20_000; 4]),
        [
            piece(More, 19_899, &[], &first),
            piece(More, 19_899, &[], &[(1, 1, 0, 19_617, true)]),
            piece(Done, 11_562, &[(0, 1), (1, 1)], &[(1, 2, 0, 8200, false)]),
        ]
    );
}

/// 표의 끝 조각은 들었는데 그 아래 앵커 줄이 안 들면, 다음 조각에는 줄만 온다(표를 다시 놓지 않는다).
#[test]
fn anchor_line_after_the_last_table_piece_does_not_replace_the_table() {
    let mut anchor = text(1);
    anchor.facts.objects = vec![splittable(0, 0)];
    let mut env = Env::new(vec![anchor]);
    env.tables.insert(
        ObjKey {
            para: 0,
            control: 0,
        },
        one_column(4),
    );
    assert_eq!(
        pieces(&mut env, &[8800, 9000, 9000]),
        [
            piece(More, 8482, &[], &[(0, 0, 0, 8200, true)]),
            piece(More, 8482, &[], &[(0, 1, 0, 8200, false)]),
            piece(Done, 1382, &[(0, 1)], &[]),
        ]
    );
}

/// 줄 격자가 걸린 새 칸: 앞 간격이 있어도 단 맨 위로 보고 '한 줄도 못 놓음'을 낸다.
#[test]
fn oversized_first_line_in_a_grid_cell_is_rejected() {
    let mut para = text(1);
    para.heights = vec![9000];
    (para.facts.before, para.facts.y_grid) = (600, 600);
    let mut env = Env::new(vec![para]);
    assert_eq!(pieces(&mut env, &[5000]), [piece(Nothing, 0, &[], &[])]);
}

/// 음수 줄 간격이면 끝 줄보다 앞 줄이 더 내려간다. 다시 쓸 수 있는 한도는 줄 끝의 최댓값이다.
#[test]
fn need_is_the_lowest_line_bottom_with_negative_spacing() {
    let mut para = text(2);
    (para.heights, para.gaps) = (vec![4426, 1200], vec![-2826, 0]);
    let env = Env::new(vec![para]);
    let whole = lay_cell(&env, None, false, None).ok().unwrap();
    let list = whole.list.unwrap();
    assert_eq!((list.used, list.need), (2800, Some(4426)));
    let lay = |budget| {
        lay_cell(&env, Some(budget + PAD_V), false, None)
            .ok()
            .unwrap()
    };
    assert_eq!(lay(4426).list.unwrap(), list);
    assert!(matches!(lay(4425).ret, Nothing));
}

/// 한도 25,779 = 13줄(한/글 시험지 q04 와 같은 꼴). `before` 문단 뒤의 4줄 문단이 경계에 걸린다.
fn across_boundary(before: u32, edit: impl Fn(&mut ParaFacts)) -> Vec<Piece> {
    let mut paras = texts(before);
    let mut last = text(4);
    edit(&mut last.facts);
    paras.push(last);
    pieces(&mut Env::new(paras), &[26_061, 65_661])
}
fn lines_of(pieces: &[Piece]) -> Vec<(ListRet, Hu, usize, Option<(u32, usize)>)> {
    pieces
        .iter()
        .map(|p| {
            let total = p.lines.iter().map(|(_, n)| n).sum();
            (p.ret, p.content_h, total, p.lines.last().copied())
        })
        .collect()
}

#[test]
fn widow_control_at_a_cell_piece_boundary() {
    // 끔: 첫 줄만 들어가면 1 + 3, 끝 줄만 넘치면 3 + 1.
    let off = lines_of(&across_boundary(12, |_| {}));
    assert_eq!((off[0].2, off[1].3), (13, Some((12, 3))));
    let off = lines_of(&across_boundary(10, |_| {}));
    assert_eq!((off[0].3, off[1].3), (Some((10, 3)), Some((10, 1))));
    // 켬: 첫 줄만 들어가면 문단째 다음 조각.
    let on = across_boundary(12, |f| f.widow = true);
    assert_eq!(
        lines_of(&on),
        [
            (More, 23_162, 12, Some((11, 1))),
            (Done, 7322, 4, Some((12, 4))),
        ]
    );
    // 켬: 끝 줄만 넘치면 2 + 2.
    let on = across_boundary(10, |f| f.widow = true);
    assert_eq!(
        lines_of(&on),
        [
            (More, 23_162, 12, Some((10, 2))),
            (Done, 3362, 2, Some((10, 2))),
        ]
    );
}

#[test]
fn keep_lines_moves_the_whole_paragraph() {
    let kept = across_boundary(10, |f| f.keep_lines = true);
    assert_eq!(
        lines_of(&kept),
        [
            (More, 19_202, 10, Some((9, 1))),
            (Done, 7322, 4, Some((10, 4))),
        ]
    );
}

#[test]
fn keep_with_next_moves_the_chain() {
    let mut paras = texts(14);
    paras[12].facts.keep_next = true;
    let kept = pieces(&mut Env::new(paras), &[26_061, 65_661]);
    assert_eq!(
        lines_of(&kept),
        [
            (More, 23_162, 12, Some((11, 1))),
            (Done, 3362, 2, Some((13, 1))),
        ]
    );
}

/// 조각 맨 위까지 되감아야 하면 되감지 않고 그 줄에서 자른다.
#[test]
fn rewinding_never_reaches_the_top_of_the_piece() {
    let mut para = text(20);
    para.facts.keep_lines = true;
    let cut = pieces(&mut Env::new(vec![para]), &[26_061, 65_661]);
    assert_eq!(cut[0].lines, [(0, 13)]);
    assert_eq!(cut[1].lines, [(0, 7)]);
    let mut paras = texts(14);
    paras.iter_mut().for_each(|p| p.facts.keep_next = true);
    let cut = lines_of(&pieces(&mut Env::new(paras), &[26_061, 65_661]));
    assert_eq!((cut[0].2, cut[1].2), (13, 1));
}

/// 나눌 수 없는 개체가 안 들면 개체만 다음 조각으로 가고, 앵커 줄과 뒤 글은 이 조각에 이어진다.
#[test]
fn text_after_a_deferred_picture_stays_in_this_piece() {
    let mut anchor = text(1);
    anchor.facts.objects = vec![object(1, 0, 9000)];
    let mut env = Env::new(vec![text(9), anchor, text(2)]);
    assert_eq!(
        pieces(&mut env, &[26_061, 65_661]),
        [
            piece(More, 23_162, &[(0, 9), (1, 1), (2, 2)], &[]),
            piece(Done, 9282, &[], &[(0, 0, 0, 9000, false)]),
        ]
    );
}

/// 개체는 줄보다 1 더 들어간다: 줄은 아래끝 ≤ 한도, 개체는 y + 높이 − 1 ≤ 한도.
#[test]
fn object_fits_one_unit_past_the_line_limit() {
    let lay = |h| {
        let mut anchor = text(1);
        let behind = ObjFacts {
            wrap: Wrap::Behind,
            ..object(0, 0, h)
        };
        anchor.facts.objects = vec![behind];
        pieces(&mut Env::new(vec![anchor]), &[5000 + PAD_V, 65_661])
    };
    let line = [(0, 1)];
    assert_eq!(
        lay(5001),
        [piece(Done, 5283, &line, &[(0, 0, 0, 5001, false)])]
    );
    assert_eq!(
        lay(5002),
        [
            piece(More, 1382, &line, &[]),
            piece(Done, 5284, &[], &[(0, 0, 0, 5002, false)]),
        ]
    );
}
