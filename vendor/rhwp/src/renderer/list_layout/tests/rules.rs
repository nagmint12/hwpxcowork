//! 드물게 갈리는 규칙을 하나씩: 되감을 때 개체 거두기, 외톨이의 첫 줄 조건, 개체 호환 비트, 정렬, 덧붙임, 다시 쓸 수 있는 한도, 멈춤.
//! 표 쪽은 칸 내용 높이만 주는 대역으로 본다.
use super::super::*;
use super::flow::*;
use super::{cell_host, column_edges, plain_spec, WIDTH};
use std::rc::Rc;
use std::sync::Arc;

fn behind(para: u32, control: u16, h: Hu) -> ObjFacts {
    ObjFacts {
        wrap: Wrap::Behind,
        ..object(para, control, h)
    }
}
fn anchored(objects: Vec<ObjFacts>) -> Text {
    with(1, move |f| f.objects = objects.clone())
}
/// 조각마다 (줄이 있는 문단들, 개체들, 사용 높이).
type Seen = (Vec<u32>, Vec<(u16, u32, Hu, Hu)>, Hu);
fn seen(flow: &Flow, limits: &[Hu]) -> Vec<Seen> {
    let one =
        |(p, _): &(ListPiece, _)| (p.paras.iter().map(|p| p.para).collect(), objects(p), p.used);
    flow.pieces(limits).iter().map(one).collect()
}

// ── 되감기 ──
/// 넘친 줄에 앵커가 있는 개체는 이 조각에서 거두고 다음 조각에서 다시 놓는다.
#[test]
fn an_overflowing_line_takes_its_object_along() {
    let flow = Flow::new(vec![text(1), anchored(vec![behind(1, 0, 500)])]);
    // 줄은 3,080 까지 필요하고 그림은 2,480 까지다.
    assert_eq!(
        seen(&flow, &[3000, 3000]),
        [
            (vec![0], vec![], 1100),
            (vec![1], vec![(0, 0, 0, 500)], 1100)
        ]
    );
}

/// 외톨이 보호로 문단째 되감으면 앞줄에 앵커가 있던 개체도 함께 간다.
fn widowed(objects: Vec<ObjFacts>) -> Flow {
    let second = with(4, move |f| {
        f.widow = true;
        f.objects = objects.clone();
    });
    Flow::new(vec![text(1), second])
}
#[test]
fn rewinding_a_paragraph_takes_its_objects_along() {
    let flow = widowed(vec![behind(1, 0, 500)]);
    // 첫 줄 끝 3,080, 둘째 줄 끝 5,060.
    assert_eq!(
        seen(&flow, &[4000, 9000]),
        [
            (vec![0], vec![], 1100),
            (vec![1], vec![(0, 0, 0, 500)], 7040)
        ]
    );
}

/// 되감을 때 사용 높이는 개체를 거두기 전에 올린다. 넘어간 자리차지 개체의 아래끝이 앞 조각의 높이로 남는다.
#[test]
fn a_withdrawn_blocking_object_still_counts_in_the_height() {
    let flow = widowed(vec![object(1, 0, 500)]);
    // 그림 1,980–2,480, 첫 줄 끝 3,580, 둘째 줄 끝 5,560.
    assert_eq!(
        seen(&flow, &[4000, 9000]),
        [
            (vec![0], vec![], 2480),
            (vec![1], vec![(0, 0, 0, 500)], 7540)
        ]
    );
    // 칸 밖으로 비켜 놓인 개체는 이 단의 높이가 아니다.
    let mut aside = object(1, 0, 500);
    aside.h_off = WIDTH;
    assert_eq!(seen(&widowed(vec![aside]), &[4000, 9000])[0].2, 1100);
}

/// 되감은 뒤의 사용 높이 = 줄 위끝 + 덧붙임 + 본체. 문단 비트 7 이면 줄 위끝 + 걸음 + 문단 아래 간격.
#[test]
fn the_height_after_rewinding() {
    let mut flow = widowed(vec![]);
    flow.paras[0].top_extra = 150;
    flow.paras[0].facts.after = 600;
    // 둘째 문단 첫 줄 끝 3,680, 둘째 줄 끝 5,660.
    assert_eq!(seen(&flow, &[4000, 9000])[0], (vec![0], vec![], 1250));
    let flow = flow.compat(Compat {
        keep_tail: true,
        ..Default::default()
    });
    assert_eq!(seen(&flow, &[4000, 9000])[0], (vec![0], vec![], 2580));
}

/// 끝 줄만 넘치면 한 줄 더 되감지만, 그 줄이 이 조각의 첫 줄이면 되감지 않는다(되감으면 조각이 비어 되풀이된다).
#[test]
fn widow_control_leaves_the_first_line_of_the_piece() {
    let flow = Flow::new(vec![with(6, |f| f.widow = true)]);
    let first = |out: &[(ListPiece, Option<LineStart>)]| {
        out.iter()
            .map(|(p, _)| (p.lines.len(), p.paras[0].first_seg))
            .collect::<Vec<_>>()
    };
    // 넷 / 하나 / 하나.
    assert_eq!(
        first(&flow.pieces(&[7040, 1100, 1100])),
        [(4, 0), (1, 4), (1, 5)]
    );
    // 이어받은 조각에 두 줄이 들면 셋째(끝) 줄 때문에 하나를 물린다: 셋 / 하나 / 둘.
    assert_eq!(
        first(&flow.pieces(&[5060, 3080, 3080])),
        [(3, 0), (1, 3), (2, 4)]
    );
}

/// 저장 줄을 앞부분만 받아들여도(글자처럼 개체 앞까지) 문단의 줄 수를 그만큼으로 여기지 않는다.
#[test]
fn a_shortened_stored_paragraph_is_not_a_short_paragraph() {
    let mut flow = Flow::new(vec![text(1), with(6, |f| f.widow = true)]);
    flow.store_lines();
    flow.paras[1].facts.stored.truncate(3);
    // 둘째 문단: 셋째 줄(끝 7,040)이 넘친다. 여섯 줄 문단이므로 두 줄을 남긴다.
    let out = flow.pieces(&[6000, 20_000]);
    assert_eq!((out[0].0.lines.len(), out[1].0.lines.len()), (3, 4));
}

/// 새 칸의 첫 줄이 안 들어도 개체가 그 줄을 막았으면 '한 줄도 못 놓음'이 아니다. 개체는 이 조각에 남고 줄만 다음 조각으로 간다.
#[test]
fn a_blocked_first_line_does_not_reject_the_cell() {
    let flow = |x| Flow::new(vec![anchored(vec![square(0, 0, x, 6000, 500)])]);
    assert_eq!(
        seen(&flow(4000), &[1000, 1100]),
        [(vec![], vec![(0, 0, 0, 500)], 500), (vec![0], vec![], 1100)]
    );
    // 줄 밖에 있는 개체는 막지 않는다.
    let out = layout_list(&flow(WIDTH), cell_host(Some(1000), false), None);
    assert_eq!(out, Ok(ListOut::Nothing));
}

// ── 개체 호환 비트 ──
/// 비트 3: 겹침 허용을 둘 다 켜야 겹친다. 끄면 하나만 켜도 겹친다. 겹치지 못하면 앞 개체 아래로 간다.
#[test]
fn overlap_needs_both_only_with_the_bit() {
    let y = |first, second, both_overlap| {
        let mut a = square(0, 0, 0, 3000, 1000);
        let mut b = square(0, 1, 2000, 3000, 1000);
        (a.allow_overlap, b.allow_overlap) = (first, second);
        let flow = Flow::new(vec![anchored(vec![a, b])]).compat(Compat {
            both_overlap,
            ..Default::default()
        });
        objects(&flow.whole())[1].2
    };
    assert_eq!(
        [y(false, false, false), y(false, false, true)],
        [1000, 1000]
    );
    assert_eq!([y(true, false, false), y(true, false, true)], [0, 1000]);
    assert_eq!([y(false, true, false), y(false, true, true)], [0, 1000]);
    assert_eq!([y(true, true, false), y(true, true, true)], [0, 0]);
}

/// 밀어낸 개체가 납작해도 4 는 내려간다.
#[test]
fn a_flat_object_pushes_by_four() {
    let pair = vec![square(0, 0, 0, 3000, 2), square(0, 1, 2000, 3000, 1000)];
    let whole = Flow::new(vec![anchored(pair)]).whole();
    assert_eq!(objects(&whole), [(0, 0, 0, 2), (1, 0, 4, 1000)]);
}

/// 앞 개체에 밀린 자리에 안 들면 그 개체만 다음 조각으로 간다. 비트 7 을 켜도 앵커 줄은 남는다(제자리에 안 든 것이 아니므로).
#[test]
fn an_object_pushed_past_the_end_moves_on_alone() {
    let pair = vec![square(0, 0, 0, 3000, 1000), square(0, 1, 2000, 3000, 1000)];
    let flow = Flow::new(vec![anchored(pair)]).compat(Compat {
        push_anchor: true,
        ..Default::default()
    });
    assert_eq!(
        seen(&flow, &[1500, 1500, 1500]),
        [
            (vec![0], vec![(0, 0, 0, 1000)], 1100),
            (vec![0], vec![(1, 0, 0, 1000)], 1100),
        ]
    );
}

/// 비트 4: 표에 주는 높이에서 흐름 몫을 뺄지를 '이어 놓기'가 아니라 표 조각 번호로 가른다. 한 조각도 못 놓고 넘어온 표에서 갈린다.
#[test]
fn the_first_table_piece_pays_its_offset_with_the_bit() {
    let asked = |budget_by_piece| {
        let mut table = split_table(0, 0);
        table.v_off = 1000;
        let flow = Flow::new(vec![anchored(vec![table])])
            .table(0, 0, &[3000, 400])
            .compat(Compat {
                budget_by_piece,
                ..Default::default()
            });
        flow.pieces(&[3500, 9000, 9000]);
        flow.asked.take()
    };
    let ask = |k, a: Hu| (k, Some(a));
    assert_eq!(asked(false), [ask(0, 2499), ask(0, 8999), ask(1, 8999)]);
    assert_eq!(asked(true), [ask(0, 2499), ask(0, 7999), ask(1, 8999)]);
}

/// 비트 6: 넘친 앵커 줄을 물릴 때 표는 그 자리에 둔다. 그림은 늘 함께 간다.
#[test]
fn a_table_stays_when_its_anchor_line_overflows_with_the_bit() {
    let run = |is_table, free_table_anchor| {
        let mut o = object(1, 0, 1000);
        o.is_table = is_table;
        let flow = Flow::new(vec![text(1), anchored(vec![o])])
            .table(1, 0, &[1000])
            .compat(Compat {
                free_table_anchor,
                ..Default::default()
            });
        // 개체 1,980–2,980, 앵커 줄은 그 아래 4,080 까지.
        seen(&flow, &[3500, 3500])
    };
    let together = [
        (vec![0], vec![], 1100),
        (vec![1], vec![(0, 0, 0, 1000)], 2100),
    ];
    assert_eq!(run(true, false), together);
    assert_eq!(run(false, true), together);
    assert_eq!(
        run(true, true),
        [
            (vec![0], vec![(0, 0, 1980, 1000)], 2980),
            (vec![1], vec![], 1100)
        ]
    );
}

/// 비트 7: 개체가 안 들면 앵커 줄부터 다음 조각이다. 끄면 앵커 줄과 뒤 글은 이 조각에 이어진다. 그림도, 첫 행이 안 드는 표도 같다.
#[test]
fn an_object_that_does_not_fit_takes_its_line_along_with_the_bit() {
    let run = |object: ObjFacts, push_anchor| {
        let flow = Flow::new(vec![text(1), anchored(vec![object]), text(1)])
            .table(1, 0, &[9000])
            .compat(Compat {
                push_anchor,
                ..Default::default()
            });
        seen(&flow, &[5100, 20_000])
    };
    let mut table = split_table(1, 0);
    table.wrap = Wrap::Behind;
    for object in [behind(1, 0, 9000), table] {
        let late = vec![(0, 0, 0, 9000)];
        assert_eq!(
            run(object.clone(), false),
            [(vec![0, 1, 2], vec![], 5060), (vec![], late.clone(), 9000)]
        );
        assert_eq!(
            run(object, true),
            [(vec![0], vec![], 1100), (vec![1, 2], late, 9000)]
        );
    }
}

/// '개체와 앵커 함께': 자리차지 개체가 안 들면 앵커 줄도 물린다. 조각 첫 줄이라 물리지 못한 것은 개체만 넘어가되 제 오프셋을
/// 지킨다(한/글 q18).
#[test]
fn an_anchor_held_with_its_object() {
    let held = |para| ObjFacts {
        hold_anchor: true,
        v_off: 700,
        ..object(para, 0, 5000)
    };
    let flow = Flow::new(vec![text(1), anchored(vec![held(1)])]);
    assert_eq!(
        seen(&flow, &[5100, 20_000]),
        [
            (vec![0], vec![], 1100),
            (vec![1], vec![(0, 0, 700, 5000)], 6800)
        ]
    );
    // 첫 조각은 둘째 문단 앞에서 끝나고, 둘째 조각에도 개체가 안 든다.
    assert_eq!(
        seen(&flow, &[1100, 1100, 20_000]),
        [
            (vec![0], vec![], 1100),
            (vec![1], vec![], 1100),
            (vec![], vec![(0, 0, 700, 5000)], 5700),
        ]
    );
}

// ── 자리 ──
/// 가로 자리. 가운데는 두 끝을 더해 나눈다.
#[test]
fn horizontal_alignment() {
    let x = |align, from, to, w, off| {
        let mut o = behind(0, 0, 100);
        (o.h_align, o.h_from, o.h_to, o.h_off) = (align, from, to, off);
        o.size.0 = w;
        Flow::new(vec![anchored(vec![o])]).whole().objects[0].x
    };
    assert_eq!(x(HAlign::Left, 100, 9000, 2000, 300), 400);
    assert_eq!(x(HAlign::Right, 100, 9000, 2000, 300), 6700);
    assert_eq!(x(HAlign::Center, 100, 9000, 2000, 300), 3850);
    assert_eq!(x(HAlign::Center, 141, 1000, 1000, 0), 70);
}

/// 글자처럼 개체의 위끝 = 줄 위끝 + 덧붙임 + 기준선 − 개체의 기준선 몫.
#[test]
fn an_inline_object_sits_on_the_baseline() {
    let mut o = object(1, 0, 500);
    (o.inline, o.ascent) = (true, 425);
    let mut second = anchored(vec![o]);
    second.top_extra = 150;
    let whole = Flow::new(vec![text(1), second]).whole();
    assert_eq!(objects(&whole), [(0, 0, 1980 + 150 + 935 - 425, 500)]);
}

/// 문서에서 뒤에 있는 개체는 앞 개체를 밀지 않는다. 앞 개체가 뒤 개체보다 늦게 놓일 때(비트 6 으로 표만 먼저 넘어간 뒤) 갈린다.
#[test]
fn only_earlier_objects_push() {
    let picture = square(1, 0, 4000, 3000, 500);
    let table = ObjFacts {
        wrap: Wrap::Square,
        h_off: 5000,
        ..split_table(1, 1)
    };
    let run = |picture: ObjFacts, table: ObjFacts| {
        let flow = Flow::new(vec![text(1), anchored(vec![picture, table])])
            .table(1, 1, &[5000])
            .table(1, 0, &[5000])
            .compat(Compat {
                free_table_anchor: true,
                ..Default::default()
            });
        seen(&flow, &[3000, 20_000])[1].1.clone()
    };
    // 표가 먼저 놓여 있어도 그림은 제자리(겹친다).
    assert_eq!(
        run(picture.clone(), table.clone()),
        [(1, 0, 0, 5000), (0, 0, 0, 500)]
    );
    // 차례가 반대면 그림이 표 아래로 간다.
    let (mut first, mut second) = (table, picture);
    (first.key.control, second.key.control) = (0, 1);
    assert_eq!(run(first, second), [(0, 0, 0, 5000), (1, 0, 5000, 500)]);
}

/// 줄을 다시 지어 길어지면 새로 든 앵커의 개체도 이 줄에서 놓는다(둘째 바퀴).
#[test]
fn a_rebuilt_line_places_the_objects_it_gained() {
    // 첫 문단의 개체가 둘째 문단 첫 줄 자리의 오른쪽을 막는다: 네 글자. 둘째 문단의 첫 개체가 줄을 온 폭 자리로 내린다: 열 글자.
    let aside = ObjFacts {
        v_off: 1980,
        allow_overlap: true,
        ..square(0, 0, 4000, 6000, 500)
    };
    let mut second = anchored(vec![
        object(1, 0, 600),
        ObjFacts {
            utf16: 6,
            ..object(1, 1, 400)
        },
    ]);
    (second.chars, second.char_w) = (10, 1000);
    let whole = Flow::new(vec![anchored(vec![aside]), second]).whole();
    assert_eq!(
        objects(&whole),
        [(0, 0, 1980, 500), (0, 0, 1980, 600), (1, 0, 2580, 400)]
    );
    assert_eq!(lines(&whole)[1], (1, 0, 2980, 0, WIDTH));
}

/// 그 개체가 줄을 좁히면 한 번 더 짓는다. 줄 밖으로 밀려난 앵커의 개체도 놓인 자리에 남는다.
#[test]
fn a_rebuilt_line_is_built_once_more_beside_a_gained_object() {
    let aside = ObjFacts {
        v_off: 1980,
        allow_overlap: true,
        ..square(0, 0, 4000, 6000, 500)
    };
    let gained = ObjFacts {
        utf16: 6,
        ..square(1, 1, 4000, 6000, 400)
    };
    let mut second = anchored(vec![object(1, 0, 600), gained]);
    (second.chars, second.char_w) = (10, 1000);
    let whole = Flow::new(vec![anchored(vec![aside]), second]).whole();
    assert_eq!(objects(&whole)[2], (1, 0, 2580, 400));
    assert_eq!(
        lines(&whole)[1..],
        [(1, 0, 2580, 0, 4000), (1, 4, 4560, 0, WIDTH)]
    );
}

// ── 다시 쓸 수 있는 한도 ──
/// `need` 에서는 한도 없는 결과가 그대로 나오고, 1 모자라면 달라진다. 안쪽 표가 정하는 때는 표에 주는 높이가 한도보다 1 작다.
#[test]
fn need_is_exact() {
    let mut table = split_table(0, 0);
    table.wrap = Wrap::Behind;
    let nested = Flow::new(vec![anchored(vec![table])]).table(0, 0, &[3000]);
    let picture = Flow::new(vec![anchored(vec![behind(0, 0, 3000)])]);
    let plain = Flow::new(vec![text(3)]);
    for (flow, need) in [(nested, 3001), (picture, 2999), (plain, 5060)] {
        let whole = flow.whole();
        assert_eq!(whole.need, Some(need));
        let lay = |limit| layout_list(&flow, cell_host(Some(limit), false), None).unwrap();
        assert_eq!(lay(need), ListOut::Done(whole.clone()));
        assert_ne!(lay(need - 1), ListOut::Done(whole));
    }
}

// ── 멈춤 ──
/// 줄 층이 늘 같은 끝을 준다.
struct Broken(fn() -> BuildEnd);
impl ListEnv for Broken {
    fn paras(&self) -> u32 {
        1
    }
    fn facts(&self, _para: u32) -> Rc<ParaFacts> {
        Rc::default()
    }
    fn compat(&self) -> Compat {
        Compat::default()
    }
    fn carve(&self, _: u32, _: u32, _: Hu, _: Hu, _: &[Blocker]) -> Result<Carved, Halt> {
        unreachable!()
    }
    fn build(
        &self,
        _at: LineStart,
        _y: Hu,
        _blockers: &[Blocker],
        _on_line: &mut dyn FnMut(Line) -> RowStep,
    ) -> Result<BuildEnd, Halt> {
        Ok((self.0)())
    }
    fn table(
        &self,
        _: ObjKey,
        _: Option<&TableCarry>,
        _: Option<Hu>,
        _: bool,
    ) -> Result<TableOut, Halt> {
        unreachable!()
    }
}
#[test]
fn a_list_that_does_not_move_on_halts() {
    let env = Broken(|| BuildEnd::Pushed);
    let host = cell_host(Some(9000), true);
    let Ok(ListOut::More(_, carry)) = layout_list(&env, host, None) else {
        panic!("첫 조각은 그 줄에서 잘린다")
    };
    assert_eq!(
        layout_list(&env, host, Some(&carry)),
        Err(Halt::LIST_STALLED)
    );
}
#[test]
fn a_line_layer_that_stops_without_a_last_line_halts() {
    for end in [|| BuildEnd::Finished, || BuildEnd::Stopped] {
        let out = layout_list(&Broken(end), cell_host(None, false), None);
        assert_eq!(out, Err(Halt::BUILD_END));
    }
}

// ── 표 조각 ──
/// 칸마다 정해 둔 내용 높이. `None` = 한 줄도 못 놓음.
struct Fixed(Vec<Option<Hu>>);
impl CellLayer for Fixed {
    fn lay(
        &mut self,
        cell: u32,
        slot: &Slot,
        _budget: Option<Hu>,
        _carry: Option<&ListCarry>,
    ) -> Result<CellOut, Halt> {
        let content = self.0[cell as usize];
        let list = |used| ListPiece {
            piece: slot.piece,
            paras: vec![],
            lines: vec![],
            objects: vec![],
            used,
            need: Some(used),
        };
        Ok(CellOut {
            ret: content.map_or(ListRet::Nothing, |_| ListRet::Done),
            content_h: content.unwrap_or(0),
            list: content.map(|h| Arc::new(list(h))),
            next: None,
        })
    }
}
fn cell(row: u16, col: u16, decl_h: Hu) -> CellSpec {
    CellSpec {
        row,
        col,
        row_span: 1,
        col_span: 1,
        decl_h,
        min_h: 100,
        pad_v: 0,
        header: false,
    }
}
fn spec(rows: u16, cols: u16, spacing: Hu, cells: Vec<CellSpec>) -> TableSpec {
    let widths: Vec<_> = cells.iter().map(|c| (c.col, 1, 1000)).collect();
    let mut spec = plain_spec(rows, cols, Split::Cell, cells);
    spec.spacing = spacing;
    spec.col_edges = column_edges(cols, &widths, spacing, 100);
    spec.index_rows()
}

/// 한 행의 칸은 파일에 적힌 차례로 놓고, 열이 다 차면 남는 칸은 버린다 — 행 높이에도 안 든다(공개 문서 1표: 3열 행에 칸 넷, 둘의
/// 주소가 같음).
#[test]
fn cells_are_placed_in_file_order_and_the_surplus_is_dropped() {
    let row = |cols: [(u16, Hu); 4]| {
        let cells = cols.iter().map(|(col, h)| cell(0, *col, *h)).collect();
        let mut fixed = Fixed(vec![Some(200); 4]);
        let record = lay_piece(&spec(1, 3, 0, cells), None, None, false, &mut fixed);
        let piece = record.unwrap().unwrap().piece;
        let placed: Vec<u32> = piece.slots.iter().map(|q| q.cell).collect();
        (placed, piece.h)
    };
    assert_eq!(
        row([(0, 500), (1, 500), (1, 600), (2, 9000)]),
        (vec![0, 1, 2], 600)
    );
    // 열 차례로 적히지 않아도 파일 차례다.
    assert_eq!(
        row([(2, 500), (0, 700), (1, 500), (1, 9000)]),
        (vec![0, 1, 2], 700)
    );
}

/// 뒤 조각이 되풀이하는 제목 행 기록의 높이 = 제목 행의 아래끝 + 칸 간격(보통 조각과 같은 식).
#[test]
fn the_repeated_header_has_the_height_of_its_rows() {
    let mut table = spec(3, 1, 100, (0..3).map(|row| cell(row, 0, 1000)).collect());
    table.repeat_header = true;
    table.cells[0].header = true;
    let table = table.index_rows();
    // 셋째 행이 안 들어 두 조각으로 나뉜다.
    let first = lay_piece(
        &table,
        None,
        Some(3000),
        false,
        &mut Fixed(vec![Some(500), Some(500), None]),
    );
    let first = first.unwrap().unwrap();
    let carry = first.next.as_deref().unwrap();
    let second = lay_piece(
        &table,
        Some(carry),
        Some(9000),
        true,
        &mut Fixed(vec![Some(500); 3]),
    );
    let header = second.unwrap().unwrap().header.unwrap();
    let last = header.piece.slots.last().unwrap();
    assert_eq!((header.piece.rows.len(), last.y + last.h), (1, 1100));
    assert_eq!((first.piece.band, header.piece.h), (1000, 1200));
}

/// 이어받은 칸의 높이는 선언 높이에서 앞 몫을 뺀 값이되 최소 높이보다 작지 않다.
#[test]
fn a_resumed_cell_keeps_its_least_height() {
    let table = spec(1, 1, 200, vec![cell(0, 0, 1000)]);
    let last = Slot {
        cell: 0,
        flags: CONTINUES,
        ..Slot::HOLE
    };
    let h = |spent| {
        let carry = TableCarry {
            k: 1,
            last: vec![last],
            spent: vec![(0, spent)],
            ..Default::default()
        };
        let record = lay_piece(&table, Some(&carry), None, true, &mut Fixed(vec![Some(50)]));
        record.unwrap().unwrap().piece.slots[0].h
    };
    assert_eq!([h(600), h(900), h(5000)], [400, 100, 100]);
}

/// '더 있음'인데 높이가 없는 조각은 멈춤이다. 음수 칸 간격으로만 만들 수 있다.
#[test]
fn a_piece_without_height_halts() {
    let lay = |spacing, second| {
        let table = spec(2, 1, spacing, vec![cell(0, 0, 1000), cell(1, 0, 1000)]);
        lay_piece(
            &table,
            None,
            Some(5000),
            false,
            &mut Fixed(vec![Some(500), second]),
        )
    };
    assert!(lay(0, None).unwrap().unwrap().piece.more);
    assert_eq!(lay(-2000, None), Err(Halt::PIECE_STALLED));
    // 끝난 표는 되풀이될 일이 없다.
    let done = lay(-2000, Some(500)).unwrap().unwrap().piece;
    assert!(!done.more && done.h <= 0);
}
