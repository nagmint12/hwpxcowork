//! [hwpx-cowork] 2026-12-23 목록·표 조각 고리의 시험. 글꼴·문서 없이 돈다.
mod carry;
mod engine;
mod fake;
mod flow;
mod rules;

use super::*;

/// 시험용 열 경계. `cells` = (열, 열 수, 폭). 제품은 `hancom_column_boundaries_hu` 를 쓴다.
fn column_edges(cols: u16, cells: &[(u16, u16, Hu)], spacing: Hu, slack: Hu) -> Vec<Hu> {
    let mut edges = vec![spacing];
    let mut edge = slack + spacing;
    for col in 1..=cols {
        for (at, _, width) in cells.iter().filter(|(at, span, _)| at + span == col) {
            edge = edge.max(edges[usize::from(*at)] + width + spacing);
        }
        edges.push(edge);
        edge += slack;
    }
    edges
}

/// 행·열 수와 칸만 다른 표. 나머지는 부르는 쪽이 덮는다.
fn plain_spec(rows: u16, cols: u16, split: Split, cells: Vec<CellSpec>) -> TableSpec {
    TableSpec {
        rows,
        cols,
        split,
        repeat_header: false,
        no_adjust: false,
        protect: false,
        separate_line: false,
        spacing: 0,
        cells,
        col_edges: Vec::new(),
        row_edges: Vec::new(),
        header_rows: 0,
        group_first: Vec::new(),
        row_at: Vec::new(),
        order: Vec::new(),
    }
}

/// 칸 목록의 문맥. 새 칸이고 한도가 있을 때만 '한 줄도 못 놓음'을 낼 수 있다.
fn cell_host(limit: Option<Hu>, resumed: bool) -> ListHost {
    ListHost {
        kind: ListKind::TableCell,
        width: WIDTH,
        pad_left: 0,
        pad_right: 0,
        limit,
        closed: true,
        may_reject: limit.is_some() && !resumed,
    }
}

fn cell_out(out: ListOut, pad_v: Hu) -> CellOut {
    let (ret, list, next) = match out {
        ListOut::Nothing => (ListRet::Nothing, None, None),
        ListOut::Done(list) => (ListRet::Done, Some(list), None),
        ListOut::More(list, next) => (ListRet::More, Some(list), Some(next)),
    };
    CellOut {
        ret,
        content_h: list.as_ref().map_or(0, |list| list.used + pad_v),
        list: list.map(std::sync::Arc::new),
        next,
    }
}

/// 가짜 칸의 안쪽 폭.
const WIDTH: Hu = 10_000;
/// 이보다 좁은 옆 조각은 쓰지 않는다.
const MIN_SPAN: Hu = 1440;

/// 줄 [y, y + 줄 상자 높이) 를 막는 개체로 깎는다. 자리차지는 온 폭을, 어울림은 겹친 몫을 막는다. 쓸 만한 조각이
/// 없으면 가장 이른 개체 아래에서 다시 본다. '더 있음'인 표가 줄에 걸리거나 줄 위에서 끝났으면 이 줄부터 다음 조각이다.
/// `own_empty` = 이 줄이 빈 앵커 문단의 첫 줄이면 그 문단. 제 개체가 막으면 폭 0 으로 그 자리에 선다('더 있음'이어도).
/// 둘째 값은 다음에 다시 볼 y 다. 첫 글자가 안 들면 줄 층이 거기서 다시 깎는다.
fn carve_line(
    width: Hu,
    own_empty: Option<u32>,
    mut y: Hu,
    box_h: Hu,
    blockers: &[Blocker],
) -> (Carved, Option<Hu>) {
    let mut push = None;
    loop {
        let (mut spans, mut event) = (vec![(0, width)], None::<Hu>);
        for b in blockers {
            let (right, bottom) = (b.x + b.w, b.y + b.h);
            if b.x >= width || right <= 0 {
                continue;
            }
            if b.more && ((b.wrap == Wrap::TopBottom && b.y < y + box_h) || bottom <= y) {
                push = Some(Push::Next);
                spans.clear();
            } else if b.y < y + box_h && y < bottom {
                push = Some(Push::Down);
                event = Some(event.map_or(bottom, |e| e.min(bottom)));
                spans = if b.wrap == Wrap::TopBottom {
                    vec![]
                } else {
                    let sides = |(x, w): (Hu, Hu)| {
                        [
                            (x, b.x.min(x + w) - x),
                            (right.max(x), x + w - right.max(x)),
                        ]
                    };
                    spans
                        .into_iter()
                        .flat_map(sides)
                        .filter(|s| s.1 > 0)
                        .collect()
                };
            }
            if spans.iter().any(|s| s.1 >= MIN_SPAN) {
                continue;
            }
            if own_empty == Some(b.key.para) {
                let (spans, push) = (vec![(0, 0)], Some(Push::Down));
                return (Carved { y, spans, push }, event);
            }
            break;
        }
        if push == Some(Push::Next) {
            return (
                Carved {
                    y,
                    spans: vec![],
                    push,
                },
                None,
            );
        }
        if spans.iter().any(|s| s.1 >= MIN_SPAN) {
            if spans.len() > 1 {
                spans.retain(|s| s.1 >= MIN_SPAN);
            }
            return (Carved { y, spans, push }, event);
        }
        y = event.expect("막은 개체가 있다");
    }
}

/// 줄을 앉히는 자리: 첫 글자(들여쓰기까지 `first`)가 어느 조각에도 안 들고 아래에 다시 볼 y 가 있으면 내려간다.
/// `None` = 이 줄부터 다음 조각.
fn seat_line(
    width: Hu,
    own_empty: Option<u32>,
    mut y: Hu,
    box_h: Hu,
    first: Hu,
    blockers: &[Blocker],
) -> Option<(Hu, Vec<(Hu, Hu)>)> {
    loop {
        let (carved, event) = carve_line(width, own_empty, y, box_h, blockers);
        match (carved.push, event) {
            (Some(Push::Next), _) => return None,
            (_, Some(event)) if carved.spans.iter().all(|s| s.1 < first) => y = event,
            _ => return Some((carved.y, carved.spans)),
        }
    }
}

fn grid_up(y: Hu, grid: Hu) -> Hu {
    if grid > 0 {
        (y + grid - 1).div_euclid(grid) * grid
    } else {
        y
    }
}
