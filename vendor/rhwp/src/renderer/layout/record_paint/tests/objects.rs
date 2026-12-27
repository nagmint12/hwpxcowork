//! 칸 안에 글자처럼 놓인 개체(4종)의 그리기. 기대값은 한/글 2022 의 줄·개체 기록(시험지 `s8_objs`, 자리마다 사례 이름 — 폭 20,000·안 여백 510·141 인 칸)이다.
use super::*;
use crate::model::control::{Equation, FormObject};
use crate::model::image::Picture;
use crate::model::shape::{RectangleShape, ShapeObject};

type Margins = [i16; 4];
const NONE: Margins = [0; 4];
const WIDE: Margins = [300, 200, 400, 100];

fn common(w: u32, h: u32, [left, right, top, bottom]: Margins) -> CommonObjAttr {
    CommonObjAttr {
        treat_as_char: true,
        width: w,
        height: h,
        margin: Padding { left, right, top, bottom },
        ..Default::default()
    }
}
fn picture(w: u32, h: u32, margin: Margins) -> Control {
    Control::Picture(Box::new(Picture { common: common(w, h, margin), ..Default::default() }))
}
fn rectangle(w: u32, h: u32, margin: Margins) -> Control {
    let mut shape = RectangleShape { common: common(w, h, margin), ..Default::default() };
    (shape.drawing.shape_attr.original_width, shape.drawing.shape_attr.original_height) = (w, h);
    Control::Shape(Box::new(ShapeObject::Rectangle(shape)))
}
fn equation(w: u32, h: u32, margin: Margins) -> Control {
    let made = Equation { common: common(w, h, margin), script: "a+b".into(), font_size: 1000, baseline: 86, ..Default::default() };
    Control::Equation(Box::new(made))
}
fn form(w: u32, h: u32, margin: Margins) -> Control {
    let made = FormObject { common: common(w, h, margin), width: w, height: h, ..Default::default() };
    Control::Form(Box::new(made))
}
/// 글 없이 개체만 든 문단.
fn only(controls: Vec<Control>, shape: u16) -> Paragraph {
    Paragraph {
        char_count: 8 * controls.len() as u32 + 1,
        char_shapes: vec![CharShapeRef { start_pos: 0, char_shape_id: 0 }],
        para_shape_id: shape,
        has_para_text: true,
        controls,
        ..Default::default()
    }
}
/// 문단 모양: 0–3 = 왼쪽·가운데·오른쪽·배분, 4–6 = 세로 정렬 위·가운데·아래.
fn object_styles() -> ResolvedStyleSet {
    let mut made = styles();
    let align = |alignment| ResolvedParaStyle { alignment, line_spacing: 160.0, ..Default::default() };
    let upright = |vertical_alignment| ResolvedParaStyle { vertical_alignment, ..align(Alignment::Left) };
    made.char_styles[0].font_size = 10.0 * DPI / 72.0;
    made.para_styles = [Alignment::Left, Alignment::Center, Alignment::Right, Alignment::Distribute].map(align).into();
    made.para_styles.extend([1, 2, 3].map(upright));
    made
}
/// 그린 칸 하나와, 그 안의 개체마다 (글줄의 자식인가, 칸 위왼쪽에서 잰 상자).
fn painted(paragraphs: Vec<Paragraph>) -> (RenderNode, Vec<(bool, [Hu; 4])>) {
    let styles = object_styles();
    let mut own = cell(0, 0, 1_500, paragraphs);
    own.width = 20_000;
    let t = table(1, 1, vec![own]);
    let engine = LayoutEngine::new(DPI);
    let node = paint(&engine, &t, &lay(&styles, &t, None, None).0, &host(&styles));
    let made = cells(&node)[0].1.clone();
    let found = objects_of(&made);
    (made, found)
}
fn objects_of(made: &RenderNode) -> Vec<(bool, [Hu; 4])> {
    let object = |node: &RenderNode| match &node.node_type {
        RenderNodeType::Placeholder(_) | RenderNodeType::Image(_) | RenderNodeType::Equation(_) | RenderNodeType::FormObject(_) => true,
        RenderNodeType::Rectangle(r) => r.control_index.is_some(),
        _ => false,
    };
    let mut found = Vec::new();
    for child in &made.children {
        if object(child) {
            found.push((false, hu_box(child)));
        }
        found.extend(child.children.iter().filter(|node| object(node)).map(|node| (true, hu_box(node))));
    }
    found
}
fn boxes(paragraphs: Vec<Paragraph>) -> Vec<[Hu; 4]> {
    painted(paragraphs).1.into_iter().map(|(_, at)| at).collect()
}

/// `a-pic`·`a-eq`·`a-rect`·`a-form`: 혼자 든 개체의 정렬. 배분 정렬은 개체 사이를 벌리지 않는다.
#[test]
fn an_object_alone_sits_by_the_paragraph_alignment() {
    for (shape, x) in [(0, 510), (1, 510 + 8_490), (2, 510 + 16_980), (3, 510)] {
        let (cell, made) = painted(vec![only(vec![picture(2_000, 2_500, NONE)], shape)]);
        assert_eq!((hu_box(&cell)[3], made), (2_782, vec![(true, [x, 141, 2_000, 2_500])]), "{shape}");
    }
    let two = || vec![picture(2_000, 2_500, NONE), picture(2_000, 2_500, NONE)];
    assert_eq!(boxes(vec![only(two(), 3)]), [[510, 141, 2_000, 2_500], [2_510, 141, 2_000, 2_500]]);
    // 도형은 글줄의 형제다. 수식·양식은 글줄의 자식이다.
    assert_eq!(painted(vec![only(vec![rectangle(2_000, 2_500, NONE)], 1)]).1, [(false, [9_000, 141, 2_000, 2_500])]);
    assert_eq!(painted(vec![only(vec![form(5_000, 1_500, NONE)], 1)]).1, [(true, [510 + 6_990, 141, 5_000, 1_500])]);
    let (_, made) = painted(vec![only(vec![equation(3_000, 1_200, [56, 56, 0, 0])], 1)]);
    assert_eq!((made[0].0, made[0].1[..2].to_vec()), (true, vec![510 + 7_934 + 56, 141]));
}

/// `b-many`: 글 없는 문단의 개체가 여러 줄로 갈리면 줄마다 제 개체만 갖는다. 줄이 자리를 물어 글자 번호로는 가를 수 없다.
#[test]
fn objects_without_text_stay_on_the_rows_the_layout_gave_them() {
    let five = (0..5).map(|_| picture(7_000, 3_000, NONE)).collect();
    let at = |x: Hu, y: Hu| [510 + x, 141 + y, 7_000, 3_000];
    let want = [at(0, 0), at(7_000, 0), at(0, 3_600), at(7_000, 3_600), at(0, 7_200)];
    assert_eq!(boxes(vec![only(five, 0)]), want);
    // 도형 한 줄, 그 아래 그림과 수식 — 수식은 그림의 기준선에 앉는다.
    let mixed = vec![rectangle(12_000, 2_000, NONE), picture(9_000, 1_500, NONE), equation(3_000, 1_200, [56, 56, 0, 0])];
    let mut made: Vec<[Hu; 2]> = boxes(vec![only(mixed, 0)]).iter().map(|b| [b[0] - 510, b[1] - 141]).collect();
    made.sort();
    assert_eq!(made, [[0, 0], [0, 2_600], [9_056, 2_843]]);
}

/// `c-margin`: 줄에 앉는 것은 바깥 여백까지의 차지 상자(2,500 × 3,000, 가운데면 x 8,240)이고 몸은 왼·위 여백만큼 안쪽이다.
#[test]
fn margins_are_part_of_the_box_that_sits_on_the_line() {
    for control in [picture(2_000, 2_500, WIDE), rectangle(2_000, 2_500, WIDE)] {
        let (cell, made) = painted(vec![only(vec![control], 1)]);
        assert_eq!((hu_box(&cell)[3], made[0].1), (3_282, [510 + 8_240 + 300, 141 + 400, 2_000, 2_500]));
    }
    let (cell, made) = painted(vec![only(vec![form(5_000, 1_500, WIDE)], 0)]);
    assert_eq!((hu_box(&cell)[3], made[0].1), (2_282, [510 + 300, 141 + 400, 5_000, 1_500]));
}

/// `d-valign-*`: 문단의 세로 정렬이 위·가운데·아래면 낮은 개체가 줄의 그 자리에 붙는다.
#[test]
fn a_short_object_follows_the_vertical_alignment_of_the_paragraph() {
    for (shape, y) in [(4, 0), (5, 1_000), (6, 2_000)] {
        let pair = vec![picture(2_000, 1_000, NONE), picture(2_000, 3_000, NONE)];
        let made = boxes(vec![only(pair, shape)]);
        assert_eq!(made, [[510, 141 + y, 2_000, 1_000], [2_510, 141, 2_000, 3_000]], "{shape}");
    }
}

/// 글 사이의 그림: 글은 그림의 폭만큼 떨어지고, 캐럿이 읽는 글자 번호는 개체를 한 칸으로 센다. 그림의 주소는 바깥 문단과 칸 경로다.
#[test]
fn a_picture_between_words_keeps_the_text_and_its_address() {
    let mut own = text("앞뒤");
    // 부호는 두 글자 사이 8유닛 자리에 있다.
    own.char_offsets = vec![0, 9];
    own.char_count = 11;
    own.controls = vec![picture(2_000, 2_500, NONE)];
    own.has_para_text = true;
    let (cell, made) = painted(vec![own]);
    let line = lines(&cell)[0].1;
    let runs: Vec<_> = line
        .children
        .iter()
        .filter_map(|n| match &n.node_type {
            RenderNodeType::TextRun(run) if !run.text.is_empty() => Some((run.text.as_str(), run.char_start, n.bbox.x, n.bbox.width)),
            _ => None,
        })
        .collect();
    assert_eq!(runs.iter().map(|r| (r.0, r.1)).collect::<Vec<_>>(), [("앞", Some(0)), ("뒤", Some(2))]);
    let [x, y, w, _] = made[0].1;
    assert_eq!((x, y, w), (hu(runs[0].2 + runs[0].3), 141, 2_000));
    assert_eq!(hu(runs[1].2), x + w);
    let drawn = line.children.iter().find_map(|n| match &n.node_type {
        RenderNodeType::Placeholder(p) => p.cell_context.clone().zip(p.control_ref.clone()),
        _ => None,
    });
    let (path, at) = drawn.unwrap();
    assert_eq!((path.parent_para_index, path.path.len(), path.path[0].cell_para_index), (3, 1, 0));
    assert_eq!((at.para_index, at.control_index), (3, 0));
}

/// 줄 끝 공백은 정렬 폭에 들지 않는다. 한/글 공개 `issue8446` 의 그림(34,722) + 공백 가운데 줄: 안쪽 폭 46,604 에서 x 5,941.
#[test]
fn spaces_after_the_last_object_do_not_move_a_centered_line() {
    let mut own = only(vec![picture(4_000, 2_500, NONE)], 1);
    (own.text, own.char_offsets, own.char_count) = (" ".into(), vec![8], 10);
    assert_eq!(boxes(vec![own]), [[510 + (18_980 - 4_000) / 2, 141, 4_000, 2_500]]);
}

/// `e-caption`: 위 캡션은 그림을, 왼 캡션은 그림을 제 폭 + 간격만큼 민다. 캡션의 글줄은 칸의 글줄이 아니다 — 주인 표시가 있는 형제이거나(그림·도형)
/// 수식의 문단이다.
#[test]
fn captions_of_objects_are_not_rows_of_the_cell() {
    let caption = |direction| {
        // 수식 캡션의 높이는 캡션 문단의 줄에서 나온다.
        let row = LineSeg { line_height: 1_000, text_height: 1_000, baseline_distance: 850, segment_width: 3_000, ..Default::default() };
        let own = Paragraph { line_segs: vec![row], ..text("가") };
        Caption { direction, width: 3_000, spacing: 300, paragraphs: vec![own], ..Default::default() }
    };
    let with = |control: Control, direction| match control {
        Control::Picture(mut p) => {
            p.caption = Some(caption(direction));
            Control::Picture(p)
        }
        Control::Equation(mut e) => {
            e.caption = Some(caption(direction));
            Control::Equation(e)
        }
        Control::Shape(mut s) => {
            s.drawing_mut().unwrap().caption = Some(caption(direction));
            Control::Shape(s)
        }
        other => other,
    };
    // 그림 자료가 없으면 그림의 캡션은 그리지 않는다(칸 그림의 함수 그대로) — 자리만 본다.
    for control in [picture(3_000, 2_500, NONE), rectangle(3_000, 2_500, NONE)] {
        let made = boxes(vec![only(vec![with(control, CaptionDirection::Left)], 0)]);
        assert_eq!(made, [[510 + 3_300, 141, 3_000, 2_500]]);
    }
    let (cell, _) = painted(vec![only(vec![with(rectangle(3_000, 2_500, NONE), CaptionDirection::Left)], 0)]);
    let owned = lines(&cell).iter().filter(|(line, _)| line.caption_owner.is_some()).count();
    assert_eq!((lines(&cell).len(), owned), (2, 1));
    let (cell, made) = painted(vec![only(vec![with(equation(3_000, 1_200, NONE), CaptionDirection::Bottom)], 0)]);
    assert_eq!((lines(&cell).len(), made.len()), (1, 1));
    // 수식 캡션의 글은 칸 경로보다 한 단계 깊다.
    let inside = lines(&cell)[0].1.children.iter().flat_map(|n| &n.children).find_map(|n| match &n.node_type {
        RenderNodeType::TextRun(run) => run.cell_context.as_ref().map(|ctx| ctx.path.len()),
        _ => None,
    });
    assert_eq!(inside, Some(2));
}

/// 칸 안 도형의 캡션은 글자처럼이든 떠 있든 같은 주소 — 본문 문단과 바깥 표의 부호 — 만 적는다. 칸 경로를 적으면 그 경로는 글상자 안 문단이다.
#[test]
fn captions_of_shapes_in_a_cell_name_only_their_owner() {
    let addresses = [true, false].map(|inline| {
        let Control::Shape(mut shape) = rectangle(3_000, 2_500, NONE) else { panic!() };
        let common = shape.common_mut();
        common.treat_as_char = inline;
        common.vert_rel_to = VertRelTo::Para;
        (common.flow_with_text, common.allow_overlap) = (true, true);
        common.text_wrap = crate::model::shape::TextWrap::TopAndBottom;
        let row = LineSeg { line_height: 1_000, text_height: 1_000, baseline_distance: 850, segment_width: 3_000, ..Default::default() };
        let own = Paragraph { line_segs: vec![row], ..text("가") };
        shape.drawing_mut().unwrap().caption = Some(Caption { direction: CaptionDirection::Bottom, spacing: 300, paragraphs: vec![own], ..Default::default() });
        let (cell, _) = painted(vec![only(vec![Control::Shape(shape)], 0)]);
        let found: Vec<_> = lines(&cell).into_iter().filter_map(|(line, node)| Some((line.caption_owner?, node))).collect();
        assert_eq!(found.len(), 1, "글자처럼 {inline}");
        let (owner, node) = &found[0];
        let written = runs(node);
        assert!(written.iter().any(|run| run.text == "가") && written.iter().all(|run| run.cell_context.is_none()), "글자처럼 {inline}");
        (owner.sec_idx, owner.para_idx, owner.control_idx, owner.control_kind)
    });
    assert_eq!(addresses[0], addresses[1]);
    assert_eq!((addresses[0].1, addresses[0].2, addresses[0].3), (3, 0, CaptionControlKind::Shape));
}

/// 쪽에서 나뉜 칸(떠 있는 표의 4종): 조각마다 제 줄의 개체만, 그 조각의 맨 위에서부터 그린다. 일관성만 본다 — 자리는 `b-many` 의 줄이다.
#[test]
fn each_piece_of_a_split_cell_paints_its_own_objects() {
    let styles = object_styles();
    let five = (0..5).map(|_| picture(7_000, 3_000, NONE)).collect();
    let mut own = cell(0, 0, 1_500, vec![only(five, 0)]);
    own.width = 20_000;
    let t = table(1, 1, vec![own]);
    let engine = LayoutEngine::new(DPI);
    let (mut carry, mut made) = (None, Vec::new());
    for a in [7_500, 65_761] {
        let (record, next) = lay(&styles, &t, carry.as_ref(), Some(a));
        let node = paint(&engine, &t, &record, &host(&styles));
        let own = cells(&node)[0].1;
        let at: Vec<_> = objects_of(own).iter().map(|(_, b)| [b[0] - 510, b[1] - 141]).collect();
        // 줄 끝 캐럿의 글자 번호 — 앞 조각의 개체까지 센다.
        let carets: Vec<_> = lines(own).iter().map(|(_, line)| runs(line).last().unwrap().char_start.unwrap()).collect();
        made.push((at, carets));
        carry = next;
    }
    assert!(carry.is_none());
    let first = (vec![[0, 0], [7_000, 0], [0, 3_600], [7_000, 3_600]], vec![2, 4]);
    assert_eq!(made, [first, (vec![[0, 0]], vec![5])]);
}
