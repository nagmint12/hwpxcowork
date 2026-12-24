//! [hwpx-cowork] 2026-12-24 문단 테두리·배경, 글자 테두리, 줄 세로 정렬의 시험. 기대값은 한/글 2022 쪽 그림(지어낸 시험지 rv2 1쪽, r4 1쪽·2~5쪽, r5 1쪽,
//! r6 1·2쪽 — 192dpi)에서 읽은 규칙이고, 자마다 1px(37.5HU) 안에서 맞은 것이다.
use super::*;
use crate::renderer::layout::border_rendering::border_width_to_px;

/// 10pt·16pt, 줄 간격 160%. 테두리 4 = 초록 변과 배경. 문단 모양은 시험이 더한다.
fn boxed() -> ResolvedStyleSet {
    let mut styles = styles();
    styles.char_styles[0].font_size = 10.0 * DPI / 72.0;
    styles.char_styles.push(ResolvedCharStyle { font_size: 16.0 * DPI / 72.0, ..styles.char_styles[0].clone() });
    styles.char_styles.push(ResolvedCharStyle { border_fill_id: 4, ..styles.char_styles[0].clone() });
    styles.border_styles.push(ResolvedBorderStyle { fill_color: Some(BLUE), ..frame(GREEN) });
    styles.para_styles[0].line_spacing = 160.0;
    styles
}
fn shape(styles: &mut ResolvedStyleSet, change: impl Fn(&mut ResolvedParaStyle)) -> u16 {
    let mut made = ResolvedParaStyle { border_fill_id: 4, ..styles.para_styles[0].clone() };
    change(&mut made);
    styles.para_styles.push(made);
    styles.para_styles.len() as u16 - 1
}
fn shaped(words: &str, shape: u16) -> Paragraph {
    Paragraph { para_shape_id: shape, ..text(words) }
}
/// 칸 하나(높이 `height`)를 짓고 그린 칸 마디.
fn drawn(styles: &ResolvedStyleSet, height: u32, paragraphs: Vec<Paragraph>) -> RenderNode {
    let t = table(1, 1, vec![cell(0, 0, height, paragraphs)]);
    let (record, _) = lay(styles, &t, None, None);
    let node = paint(&LayoutEngine::new(DPI), &t, &record, &host(styles));
    cells(&node)[0].1.clone()
}
/// 배경(색이 찬 네모)과 테두리(획이 있는 네모)를 그린 차례대로 — (배경인가, 칸 안쪽 위끝에서의 위끝, 높이).
fn frames(node: &RenderNode) -> Vec<(bool, Hu, Hu)> {
    let shapes = node.children.iter().filter_map(|n| match &n.node_type {
        RenderNodeType::Rectangle(r) if r.style.fill_color.is_some() || r.style.stroke_color.is_some() => {
            Some((r.style.fill_color.is_some(), hu(n.bbox.y) - 141, hu(n.bbox.height)))
        }
        _ => None,
    });
    shapes.collect()
}

/// rv2 1쪽 첫 칸들과 r4 1쪽: 문단 상자는 끝 줄의 줄 간격(10pt 160% → 1,600)과 문단 아래 간격까지다. 목록의 끝 문단도 같고, 뒤에 문단이 있어도 같다.
#[test]
fn a_paragraph_box_holds_the_line_spacing_and_the_space_after() {
    let mut styles = boxed();
    let plain = shape(&mut styles, |_| {});
    let after = shape(&mut styles, |s| s.spacing_after = px(800));
    // '문단 여백 무시'인 상자는 글줄(10pt)에서 끝난다 — r9 1쪽 '무시 뒤900'.
    let ignores = shape(&mut styles, |s| (s.spacing_after, s.border_ignore_margin) = (px(900), true));
    let bare = frames(&drawn(&styles, 9_000, vec![shaped("가", ignores)]));
    assert!(bare.iter().all(|f| f.1 + f.2 <= 1_600) && !bare.is_empty(), "{bare:?}");
    for (paragraphs, want) in [
        (vec![shaped("가", plain)], 1_600),
        (vec![shaped("가\n나", plain)], 3_200),
        (vec![shaped("가", after)], 2_400),
        (vec![shaped("가", after), text("나")], 2_400),
    ] {
        let made = drawn(&styles, 9_000, paragraphs);
        let got = frames(&made);
        assert_eq!(got.iter().filter(|f| !f.0).map(|f| (f.1, f.2)).collect::<Vec<_>>(), [(0, want)]);
        assert_eq!(got.iter().filter(|f| f.0).map(|f| f.1 + f.2).max(), Some(want), "배경도 같은 데서 끝난다");
    }
}

/// rv2 1쪽 '뒤 간격 800 끝'(아래 맞춤): 상자가 칸을 넘어도 줄이지 않고 칸 마디가 자른다. 그래서 칸 마디에는 자르기가 있어야 한다.
#[test]
fn a_box_past_the_cell_is_left_to_the_clip_of_the_cell() {
    let mut styles = boxed();
    let after = shape(&mut styles, |s| s.spacing_after = px(3_000));
    let made = drawn(&styles, 2_000, vec![shaped("가", after)]);
    assert_eq!(frames(&made).last(), Some(&(false, 0, 4_600)));
    assert!(hu(made.bbox.height) < 4_600);
    assert!(matches!(&made.node_type, RenderNodeType::TableCell(cell) if cell.clip));
}

/// r6 2쪽 '사방 400' 두 문단: 뒤 문단의 배경이 앞 문단의 아래 변을 덮는다 — 문단마다 배경, 테두리 차례다. 서로 잇는 두 문단은 한 상자다.
#[test]
fn boxes_are_drawn_paragraph_by_paragraph() {
    let mut styles = boxed();
    let apart = shape(&mut styles, |s| s.border_spacing = [px(400); 4]);
    let got = frames(&drawn(&styles, 9_000, vec![shaped("가", apart), shaped("나", apart)]));
    assert_eq!(got.iter().map(|f| f.0).collect::<Vec<_>>(), [true, false, true, false]);
    assert!(got[1].1 + got[1].2 > got[2].1, "두 상자가 겹친다: {got:?}");
    let joined = shape(&mut styles, |s| (s.border_connect, s.spacing_after) = (true, px(800)));
    let got = frames(&drawn(&styles, 9_000, vec![shaped("가", joined), shaped("나", joined)]));
    assert_eq!(got.iter().filter(|f| !f.0).map(|f| (f.1, f.2)).collect::<Vec<_>>(), [(0, 4_800)]);
}

/// 줄 세로 정렬 `align`(0 글꼴 기준 · 1 위 · 2 가운데 · 3 아래)인 '16pt 글 + 테두리 있는 10pt 글' 한 줄 → (16pt 기준선, 10pt 기준선, 테두리 상자 위끝, 높이).
fn mixed(align: u8) -> [Hu; 4] {
    let mut styles = boxed();
    let shape = shape(&mut styles, |s| (s.border_fill_id, s.vertical_alignment) = (0, align));
    let mut p = shaped("큰작", shape);
    p.char_shapes = [(0, 1), (1, 2)].map(|(start_pos, char_shape_id)| CharShapeRef { start_pos, char_shape_id }).to_vec();
    let made = drawn(&styles, 9_000, vec![p]);
    let line = lines(&made)[0].1;
    let own = runs(line);
    let back = line.children.iter().find_map(|n| match &n.node_type {
        RenderNodeType::Rectangle(r) if r.char_background_span.is_some() => Some((hu(n.bbox.y - line.bbox.y), hu(n.bbox.height))),
        _ => None,
    });
    let (top, height) = back.expect("글자 배경이 없음");
    [hu(own[0].baseline), hu(own[1].baseline), top, height]
}

/// r4 1쪽 '큰글 테두리'와 r6 1쪽: 글자 테두리·배경은 줄 높이가 아니라 글자 크기만 한 상자다. 글꼴 기준이면 기준선에서 위로 0.85, 위·가운데·아래 정렬이면
/// 상자가 줄의 위·가운데·아래에 붙는다. 글은 r4 2쪽(함초롬바탕)처럼 큰 글과 작은 글이 함께 위·가운데·아래로 맞는다(여기 글꼴은 메트릭이 없어 0.85/0.15).
#[test]
fn letters_and_their_boxes_follow_the_vertical_alignment_of_the_line() {
    assert_eq!(mixed(0), [1_360, 1_360, 510, 1_000]);
    assert_eq!(mixed(1), [1_360, 850, 0, 1_000]);
    assert_eq!(mixed(2), [1_360, 1_150, 300, 1_000]);
    assert_eq!(mixed(3), [1_360, 1_450, 600, 1_000]);
}

/// 한/글 그림 r4 1쪽·r6 1쪽(10pt·7pt 글자에 0.3mm 네 변): 위·아래 변은 글자 크기 상자의 바깥에 붙어, 낱선의 가운데가 상자에서 굵기의 절반만큼 떨어진다.
#[test]
fn the_edges_of_letters_lie_outside_their_font_box() {
    let mut styles = boxed();
    let wide = BorderLine { width: 5, ..line(GREEN) };
    styles.border_styles[3].borders = [wide; 4];
    let half = hu(border_width_to_px(5) / 2.0);
    let mut p = text("큰작");
    p.char_shapes = [(0, 1), (1, 2)].map(|(start_pos, char_shape_id)| CharShapeRef { start_pos, char_shape_id }).to_vec();
    let made = drawn(&styles, 9_000, vec![p]);
    let row = lines(&made)[0].1;
    let mut edges: Vec<Hu> = row.children.iter().filter_map(|n| match &n.node_type {
        RenderNodeType::Line(l) if (l.y1 - l.y2).abs() < 1e-9 => Some(hu(l.y1 - row.bbox.y)),
        _ => None,
    }).collect();
    edges.sort_unstable();
    assert_eq!(edges, [510 - half, 1_510 + half]);
}
