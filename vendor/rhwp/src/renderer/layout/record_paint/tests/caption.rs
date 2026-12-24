//! 캡션 그리기의 시험. 자리의 기대값은 한/글 2022 의 표 기록과 쪽 그림(`probe_objects_capside`)이고, 일관성만 보는 시험은 그렇게 적었다.
use super::*;
use crate::model::control::{AutoNumber, AutoNumberType};
use crate::model::shape::CaptionVertAlign;
use crate::model::style::Numbering;

/// 캡션 글 10pt, 줄 간격 150% — 시험지의 캡션 줄(높이 1,000, 기준선 850, 간격 500)과 같은 모양. 문단 모양 1 = 테두리 1, 2 = 번호 머리.
fn small() -> ResolvedStyleSet {
    let mut styles = styles();
    styles.char_styles[0].font_size = 10.0 * DPI / 72.0;
    styles.para_styles[0].line_spacing = 150.0;
    styles.para_styles.push(ResolvedParaStyle { border_fill_id: 1, ..styles.para_styles[0].clone() });
    styles.para_styles.push(ResolvedParaStyle { head_type: HeadType::Number, numbering_id: 1, ..styles.para_styles[0].clone() });
    styles.numberings.push(Numbering::default());
    styles
}
fn captioned(size: (u32, u32), direction: CaptionDirection, paragraphs: Vec<Paragraph>) -> Table {
    let mut t = table(1, 1, vec![Cell { width: size.0, ..cell(0, 0, size.1, vec![text("가")]) }]);
    t.common.treat_as_char = true;
    t.caption = Some(Caption { direction, width: 8_503, spacing: 850, paragraphs, ..Default::default() });
    t
}
/// 표 마디 뒤에 그려진 것 — 틀 왼쪽 위가 (0, 0). `before` 는 단에 먼저 있던 마디다.
fn painted(engine: &LayoutEngine, styles: &ResolvedStyleSet, t: &Table, before: Vec<RenderNode>) -> Vec<RenderNode> {
    let whole = whole(styles, t);
    let made = &whole.table;
    let at = PieceAt { frame: made.frame, caption: made.caption, list: made.caption_list.as_deref() };
    let mut tree = PageLayoutContext::new(0, 2_000.0, 3_000.0);
    let mut parent = column();
    let count = before.len();
    parent.children = before;
    engine.paint_piece_with_caption(&mut tree, &mut parent, t, &made.record, &at, (0.0, 0.0), &host(styles));
    let mut drawn = parent.children.split_off(count);
    assert!(matches!(drawn.remove(0).node_type, RenderNodeType::Table(_)));
    drawn
}
fn caption_of(styles: &ResolvedStyleSet, t: &Table) -> Vec<RenderNode> {
    painted(&LayoutEngine::new(DPI), styles, t, vec![])
}
/// 줄마다 (x, y, 폭, 높이) HU.
fn boxes(nodes: &[RenderNode]) -> Vec<[Hu; 4]> {
    nodes.iter().filter(|n| matches!(n.node_type, RenderNodeType::TextLine(_))).map(hu_box).collect()
}

/// 한/글 `probe_objects_capside` 의 표(폭 × 높이)와 캡션(폭 8,503·간격 850)마다 캡션 줄의 자리, 표 틀 왼쪽 위 기준. 옆 캡션의 가로는 차지 폭 33,353 과
/// 틀 자리에서, 위 캡션은 차지 상자 위끝에서 나온다. 문단 65(표 29,745×8,000, 두 줄, 아래 맞춤)의 첫 줄은 한/글 쪽 그림에서 위 맞춤 캡션보다 73px
/// (= 8,000 − 2,500 HU) 아래다.
#[test]
fn caption_lines_sit_where_hangul_puts_them() {
    use CaptionDirection::{Bottom, Left, Right, Top};
    use CaptionVertAlign as V;
    let styles = small();
    let two = || vec![text("가\n나")];
    let cases = [
        ("s0/p2", (24_000, 6_000), Right, V::Top, vec![text("가")], vec![[24_850, 0, 8_500, 1_000]]),
        ("s0/p20", (24_000, 6_000), Left, V::Top, vec![text("가")], vec![[-9_353, 0, 8_500, 1_000]]),
        ("s0/p65", (29_745, 8_000), Right, V::Bottom, two(), vec![[30_595, 5_500, 8_500, 1_000], [30_595, 7_000, 8_500, 1_000]]),
        ("s0/p72", (24_000, 6_000), Bottom, V::Top, vec![text("가")], vec![[0, 6_850, 24_000, 1_000]]),
        ("s0/p77", (24_000, 6_000), Top, V::Top, vec![text("가")], vec![[0, -1_850, 24_000, 1_000]]),
        // 위·아래 캡션의 상자는 글 높이라 세로 맞춤이 자리를 바꾸지 않는다.
        ("s0/p77 아래 맞춤", (24_000, 6_000), Top, V::Bottom, vec![text("가")], vec![[0, -1_850, 24_000, 1_000]]),
    ];
    for (name, size, direction, align, paragraphs, want) in cases {
        let mut t = captioned(size, direction, paragraphs);
        t.caption.as_mut().unwrap().vert_align = align;
        assert_eq!(boxes(&caption_of(&styles, &t)), want, "{name}");
    }
}

/// 한/글 `probe_objects_capside` 문단 81(표 24,000×1,500, 오른 캡션 세 줄): 표보다 긴 옆 캡션은 위에서 시작하고 표 아래로는 보이지 않는다 — 쪽 그림에서
/// 둘째 줄의 윗부분까지만 보인다.
#[test]
fn a_side_caption_longer_than_its_table_starts_at_the_top_and_is_clipped() {
    let styles = small();
    for align in [CaptionVertAlign::Top, CaptionVertAlign::Center, CaptionVertAlign::Bottom] {
        let mut t = captioned((24_000, 1_500), CaptionDirection::Right, vec![text("가\n나\n다")]);
        t.caption.as_mut().unwrap().vert_align = align;
        let drawn = caption_of(&styles, &t);
        assert_eq!(boxes(&drawn).iter().map(|b| b[1]).collect::<Vec<_>>(), [0, 1_500, 3_000]);
        let bottoms: Vec<_> = drawn.iter().map(|n| n.clip.map(|c| hu(c.y + c.height))).collect();
        assert_eq!(bottoms, [None, Some(1_500), Some(1_500)]);
    }
}

/// 한/글 2022 `tacobj2-caption-width` ㄷ(표 30,000 + 왼·오른 여백 3,000, 여백 포함): 캡션 줄 폭 36,000, 왼쪽 끝 = 표 − 3,000. 여백 포함이 꺼지면 표 폭이다.
#[test]
fn a_full_size_caption_spans_the_outer_margins() {
    let styles = small();
    for direction in [CaptionDirection::Top, CaptionDirection::Bottom] {
        let mut t = captioned((30_000, 5_000), direction, vec![text("가")]);
        (t.outer_margin_left, t.outer_margin_right) = (3_000, 3_000);
        let side = |t: &Table| boxes(&caption_of(&styles, t)).iter().map(|b| (b[0], b[2])).collect::<Vec<_>>();
        assert_eq!(side(&t), [(0, 30_000)]);
        t.caption.as_mut().unwrap().include_margin = true;
        assert_eq!(side(&t), [(-3_000, 36_000)]);
    }
}

/// 여러 문단과 자동 번호(일관성): 줄마다 몇째 문단인지와 주인 표가 적히고, 칸 경로는 캡션 번호 65534 다. 번호는 자리표 글자의 보이는 글로만 나와 뒤 글자의
/// 번호가 그대로다.
#[test]
fn caption_paragraphs_keep_their_address_and_show_the_number() {
    let styles = small();
    let mut first = text("표   제목");
    first.controls = vec![Control::AutoNumber(AutoNumber { number_type: AutoNumberType::Table, number: 7, assigned_number: 7, ..Default::default() })];
    // 자동 번호 부호는 여덟 유닛이다.
    first.char_offsets = vec![0, 1, 2, 10, 11, 12];
    first.char_count = 14;
    let t = captioned((24_000, 6_000), CaptionDirection::Top, vec![first, text("둘째")]);
    let drawn = caption_of(&styles, &t);
    let lines = lines_of(&drawn);
    let owner = |ordinal| Some((0, 3, 0, ordinal));
    assert_eq!(
        lines.iter().map(|(l, _)| l.caption_owner.map(|o| (o.sec_idx, o.para_idx, o.control_idx, o.caption_ordinal))).collect::<Vec<_>>(),
        [owner(0), owner(1)]
    );
    assert!(lines.iter().all(|(line, _)| (line.para_index, line.line_index) == (Some(0), Some(0))));
    for (ordinal, (_, node)) in lines.iter().enumerate() {
        for run in runs(node) {
            let ctx = run.cell_context.as_ref().unwrap();
            let at: Vec<_> = ctx.path.iter().map(|e| (e.control_index, e.cell_index, e.cell_para_index)).collect();
            assert_eq!((ctx.parent_para_index, at), (3, vec![(0, 65_534, ordinal)]));
        }
    }
    let shown: String = runs(lines[0].1).iter().map(|r| r.display_text.clone().unwrap_or_else(|| r.text.clone())).collect();
    assert_eq!(shown, "표 7 제목");
    let after = runs(lines[0].1).into_iter().find(|r| r.text.contains('제')).unwrap();
    assert_eq!(after.char_start.unwrap() + after.text.chars().position(|c| c == '제').unwrap(), 4);
}
fn lines_of(nodes: &[RenderNode]) -> Vec<(&TextLineNode, &RenderNode)> {
    nodes
        .iter()
        .filter_map(|n| match &n.node_type {
            RenderNodeType::TextLine(line) => Some((line, n)),
            _ => None,
        })
        .collect()
}

/// 일관성: 캡션 안 글자처럼 표는 제 기록으로 그린다. 표의 자리 = 기록의 줄 자리 + 바깥 여백, 뒤 글은 차지 폭 뒤에서 잇고, 안쪽 표의 캡션도 그 표에 딸려 나온다.
/// 껍데기의 마디는 남지 않는다.
#[test]
fn a_table_in_a_caption_line_is_painted_from_its_own_record() {
    let styles = small();
    let mut inner = captioned((6_000, 2_000), CaptionDirection::Top, vec![text("나")]);
    (inner.outer_margin_left, inner.outer_margin_right, inner.outer_margin_top, inner.outer_margin_bottom) = (200, 300, 100, 150);
    let mut host = text("가나");
    host.char_offsets = vec![0, 9];
    host.char_count = 11;
    host.controls = vec![Control::Table(Box::new(inner))];
    let t = captioned((24_000, 6_000), CaptionDirection::Bottom, vec![host]);
    let whole = whole(&styles, &t);
    let list = whole.table.caption_list.as_ref().unwrap();
    let object = list.objects.iter().find(|o| o.inline).unwrap();
    assert_eq!((object.w, object.h), (6_500, 100 + 1_000 + 850 + 2_000 + 150));

    let drawn = caption_of(&styles, &t);
    let tables: Vec<_> = drawn.iter().filter(|n| matches!(n.node_type, RenderNodeType::Table(_))).collect();
    assert_eq!(tables.len(), 1);
    let line = lines_of(&drawn)[0].1;
    let run_box = |ch: char| {
        line.children.iter().find(|n| matches!(&n.node_type, RenderNodeType::TextRun(r) if r.text.contains(ch))).unwrap().bbox
    };
    let (before, after) = (run_box('가'), run_box('나'));
    let table = tables[0].bbox;
    assert!((table.x - (before.x + before.width) - px(200)).abs() < 0.02);
    assert!((after.x - (table.x + px(6_000 + 300))).abs() < 0.02);
    let top = 6_850 + object.y;
    assert_eq!((hu(table.y), hu(table.height)), (top + 100 + 1_850, 2_000));
    // 안쪽 표의 캡션 줄 — 경로는 바깥 캡션 아래로 이어진다.
    let own: Vec<_> = lines_of(&drawn).into_iter().filter(|(l, _)| l.caption_owner.is_some_and(|o| (o.para_idx, o.control_idx) == (0, 0))).collect();
    assert_eq!(own.len(), 1);
    assert_eq!(hu(own[0].1.bbox.y), top + 100);
    let path = &runs(own[0].1)[0].cell_context.as_ref().unwrap().path;
    assert_eq!(path.iter().map(|e| (e.control_index, e.cell_index)).collect::<Vec<_>>(), [(0, 65_534), (0, 65_534)]);
}

/// 일관성: 글 없이 표 하나만 든 캡션 줄, 줄 폭을 다 채우는 표와 글이 한 문단인 캡션, 떠 있는 표가 든 캡션 — 구성이 줄을 더 나누거나 표를 빠뜨리지 않고,
/// 표의 세로 자리는 기록 그대로다.
#[test]
fn every_table_of_a_caption_list_is_painted_once() {
    let styles = small();
    let inner = |w: u32, tac: bool| {
        let mut t = captioned((w, 2_000), CaptionDirection::Top, vec![]);
        t.caption = None;
        t.common.treat_as_char = tac;
        t.common.text_wrap = TextWrap::TopAndBottom;
        t.common.allow_overlap = false;
        t
    };
    let holding = |before: &str, t: Table| {
        let mut p = text(before);
        p.char_count += 8;
        p.controls = vec![Control::Table(Box::new(t))];
        p
    };
    for (name, paragraphs) in [
        ("표만", vec![holding("", inner(6_000, true))]),
        ("줄을 채우는 표", vec![holding("가나", inner(23_000, true)), text("다")]),
        ("떠 있는 표", vec![holding("가나", inner(6_000, false))]),
    ] {
        let t = captioned((24_000, 6_000), CaptionDirection::Bottom, paragraphs);
        let whole = whole(&styles, &t);
        let list = whole.table.caption_list.as_ref().unwrap();
        let object = &list.objects[0];
        let before = paint_notes();
        let drawn = caption_of(&styles, &t);
        assert_eq!(paint_notes(), before, "{name}");
        assert_eq!(boxes(&drawn).len(), list.lines.len(), "{name}");
        for (made, rec) in boxes(&drawn).iter().zip(&list.lines) {
            assert_eq!(made[1], 6_850 + rec.y, "{name}");
        }
        let tables: Vec<_> = drawn.iter().filter(|n| matches!(n.node_type, RenderNodeType::Table(_))).map(hu_box).collect();
        assert_eq!(tables.len(), 1, "{name}");
        assert_eq!((tables[0][1], tables[0][3]), (6_850 + object.y, 2_000), "{name}");
    }
}

/// 일관성: 떠 있는 그림이 든 캡션은 아직 기록으로 못 그려 옛 캡션 그리기로 간다(본문이 놓는 그림은 목록의 기록에 없어 모델에서 센다). 셈에 남고, 상자의
/// 자리와 줄의 주소는 새 그리기와 같다.
#[test]
fn a_caption_with_a_floating_picture_goes_to_the_old_painter() {
    let styles = small();
    let mut picture = crate::model::image::Picture::default();
    (picture.common.width, picture.common.height) = (2_000, 1_000);
    picture.common.text_wrap = TextWrap::InFrontOfText;
    picture.common.vert_rel_to = VertRelTo::Para;
    let mut p = text("가");
    p.char_count += 8;
    p.controls = vec![Control::Picture(Box::new(picture))];
    // 옛 그리기는 문단이 들고 있는 줄을 그린다(문서를 열면 늘 있다).
    p.line_segs = vec![LineSeg {
        line_height: 1_000,
        text_height: 1_000,
        baseline_distance: 850,
        line_spacing: 500,
        segment_width: 8_500,
        tag: LineSeg::TAG_SINGLE_SEGMENT_LINE,
        ..Default::default()
    }];
    let noted = || paint_notes().get("caption").copied().unwrap_or(0);
    for (direction, x) in [(CaptionDirection::Left, -9_353), (CaptionDirection::Right, 24_850)] {
        let mut t = captioned((24_000, 6_000), direction, vec![p.clone()]);
        t.caption.as_mut().unwrap().vert_align = CaptionVertAlign::Bottom;
        let before = noted();
        let drawn = caption_of(&styles, &t);
        assert_eq!(noted(), before + 1);
        let lines = lines_of(&drawn);
        assert_eq!(lines.len(), 1);
        assert_eq!((hu(lines[0].1.bbox.x), hu(lines[0].1.bbox.y)), (x, 5_000), "{direction:?}");
        assert_eq!(lines[0].0.caption_owner.map(|o| (o.para_idx, o.control_idx)), Some((3, 0)));
    }
}

/// 일관성: 캡션은 단의 다른 마디와 본문의 상태를 건드리지 않는다. 문단 배경·테두리는 캡션 안에서만 잇고, 세지 않은 번호 머리는 본문의 계수기를 움직이지 않는다.
#[test]
fn a_caption_leaves_the_column_and_the_counters_alone() {
    let styles = small();
    let engine = LayoutEngine::new(DPI);
    engine.last_item_content_bottom.set(77.0);
    engine.para_border_ranges.borrow_mut().push((1, 1.0, 2.0, 3.0, 4.0, 0.0, 0.0, false, false, 5, vec![]));
    let bordered = |shape| Paragraph { para_shape_id: shape, ..text("가") };
    let t = captioned((24_000, 6_000), CaptionDirection::Top, vec![bordered(1), bordered(2)]);
    let numbers = format!("{:?}", engine.numbering_state.borrow());
    let body = RenderNode::new(9, RenderNodeType::TextLine(TextLineNode::new(10.0, 8.0)), BoundingBox::new(1.0, 2.0, 3.0, 4.0));
    let drawn = painted(&engine, &styles, &t, vec![body]);
    assert_eq!(boxes(&drawn).len(), 2);
    // 첫 문단의 테두리 — 캡션 폭만큼이다.
    let frames: Vec<_> = drawn.iter().filter(|n| !matches!(n.node_type, RenderNodeType::TextLine(_))).map(hu_box).collect();
    assert!(!frames.is_empty(), "문단 테두리를 안 그림");
    assert!(frames.iter().all(|b| b[0] >= 0 && b[0] + b[2] <= 24_000), "{frames:?}");
    assert_eq!(engine.last_item_content_bottom.get(), 77.0);
    assert_eq!(engine.para_border_ranges.borrow().len(), 1);
    assert_eq!(format!("{:?}", engine.numbering_state.borrow()), numbers);
}

/// [hwpx-cowork] 2026-12-24 한/글 2022 쪽 그림(시험지 r5 1쪽, r4 1쪽): 끝 문단의 상자는 위 캡션이면 표 위끝까지, 아래 캡션이면 제 글 높이까지, 옆 캡션이면 표
/// 아래끝까지만 보인다. 거기를 넘어 잘린 상자는 아래 변이 없다. 간격이 줄 간격보다 넓은 위 캡션은 상자가 다 들어가 네 변이 있다.
#[test]
fn a_caption_box_is_cut_where_hangul_cuts_it() {
    let styles = small();
    // (방향, 캡션 간격, 세로 맞춤, 상자 위끝·아래끝, 아래 변이 있는가). 글 1,000 + 줄 간격 500.
    let cases = [
        (CaptionDirection::Top, 850, CaptionVertAlign::Top, (-1_850, -350), true),
        (CaptionDirection::Top, 300, CaptionVertAlign::Top, (-1_300, 0), false),
        (CaptionDirection::Bottom, 850, CaptionVertAlign::Top, (6_850, 7_850), false),
        (CaptionDirection::Right, 850, CaptionVertAlign::Bottom, (5_000, 6_000), false),
        (CaptionDirection::Right, 850, CaptionVertAlign::Top, (0, 1_500), true),
    ];
    for (direction, gap, align, want, closed) in cases {
        let mut t = captioned((24_000, 6_000), direction, vec![Paragraph { para_shape_id: 1, ..text("가") }]);
        let caption = t.caption.as_mut().unwrap();
        (caption.spacing, caption.vert_align) = (gap, align);
        let drawn = caption_of(&styles, &t);
        let own: Vec<_> = drawn.iter().filter(|n| !matches!(n.node_type, RenderNodeType::TextLine(_))).collect();
        let top = own.iter().map(|n| hu(n.bbox.y)).min();
        let bottom = own.iter().map(|n| hu(n.bbox.y + n.bbox.height)).max();
        // 낱선으로 그린 변의 상자는 선 굵기의 절반만큼 넓다.
        let near = |got: Option<Hu>, want: Hu| got.is_some_and(|got| (got - want).abs() <= 20);
        assert!(near(top, want.0) && near(bottom, want.1), "{direction:?} {gap}: {top:?} {bottom:?}");
        assert_eq!(own.iter().any(|n| matches!(n.node_type, RenderNodeType::Rectangle(_))), closed, "{direction:?} {gap}");
    }
}
