//! 칸 안 표와 칸이 놓는 떠 있는 개체의 그리기. 자리의 기대값은 한/글 2022 의 규칙(차지 상자 = 칸 안쪽 + 오프셋, 몸 = 차지 상자 + 바깥 여백 —
//! 한/글 2022 실측)에서 셈한 것이다.
use super::*;
use crate::model::image::Picture;
use crate::model::shape::{CommonObjAttr, HorzRelTo, TextWrap};

/// 칸 폭 18,000·여백 510·141 안의 떠 있는 개체 속성.
fn floating(wrap: TextWrap, (x, y): (u32, u32), (width, height): (u32, u32)) -> CommonObjAttr {
    CommonObjAttr {
        text_wrap: wrap,
        vert_rel_to: VertRelTo::Para,
        horz_rel_to: HorzRelTo::Column,
        flow_with_text: true,
        allow_overlap: true,
        horizontal_offset: x,
        vertical_offset: y,
        width,
        height,
        hwpx_size_rule: true,
        ..Default::default()
    }
}
fn picture(common: CommonObjAttr) -> Control {
    let mut picture = Picture { common, ..Default::default() };
    // 자료가 없는 그림은 자리 표지로 그려진다(편집기에서만 보인다). 바깥 여백 100.
    picture.common.margin = Padding { left: 100, right: 100, top: 100, bottom: 100 };
    Control::Picture(Box::new(picture))
}
fn with(mut p: Paragraph, controls: Vec<Control>) -> Paragraph {
    p.char_count += 8 * controls.len() as u32;
    p.controls = controls;
    p
}
/// 표 마디의 하나뿐인 칸.
fn only_cell(node: &RenderNode) -> &RenderNode {
    cells(node)[0].1
}
fn inner_tables(node: &RenderNode) -> Vec<&RenderNode> {
    node.children.iter().filter(|n| matches!(n.node_type, RenderNodeType::Table(_))).collect()
}

/// 글 없이 글자처럼 표만 든 줄 — 줄 그리기가 적은 가로 자리(문단 정렬)와 기록의 세로 자리에 안쪽 표가 그려지고, 그 칸은 전체 경로로 불린다.
#[test]
fn an_inline_table_alone_on_its_line_is_painted_from_its_record() {
    let mut styles = styles();
    styles.para_styles[0].alignment = Alignment::Center;
    let mut inner = table(1, 1, vec![Cell { width: 6_000, ..cell(0, 0, 2_000, vec![text("가")]) }]);
    inner.common.treat_as_char = true;
    let host_para = with(text(""), vec![Control::Table(Box::new(inner))]);
    let outer = table(1, 1, vec![cell(0, 0, 1_000, vec![host_para])]);
    let (record, _) = lay(&styles, &outer, None, None);
    let node = paint(&LayoutEngine::new(DPI), &outer, &record, &host(&styles));
    let found = inner_tables(only_cell(&node));
    assert_eq!(found.len(), 1);
    // 안쪽 폭 16,980 의 가운데, 줄 위끝.
    assert_eq!(hu_box(found[0]), [510 + (16_980 - 6_000) / 2, 141, 6_000, 2_000]);
    let text = runs(lines(only_cell(found[0]))[0].1)[0];
    let path: Vec<_> = text.cell_context.as_ref().unwrap().path.iter().map(|e| (e.control_index, e.cell_index, e.cell_para_index)).collect();
    assert_eq!((text.text.as_str(), path), ("가", vec![(0, 0, 0), (0, 0, 0)]));
}

/// 떠 있는 그림은 기록의 차지 상자에서 바깥 여백만큼 안쪽이고, 글 뒤는 칸의 글보다 먼저, 글 앞은 뒤 문단의 글보다도 나중에 그려진다.
#[test]
fn floats_of_a_cell_sit_at_their_record_in_their_own_plane() {
    let styles = styles();
    let mut behind = floating(TextWrap::BehindText, (2_000, 1_000), (3_000, 2_000));
    let mut front = floating(TextWrap::InFrontOfText, (4_000, 0), (5_000, 1_500));
    (behind.z_order, front.z_order) = (7, 3);
    let first = with(text("가"), vec![picture(front), picture(behind)]);
    let outer = table(1, 1, vec![cell(0, 0, 1_000, vec![first, text("나")])]);
    let (record, _) = lay(&styles, &outer, None, None);
    let node = paint(&LayoutEngine::new(DPI), &outer, &record, &host(&styles));
    let own = only_cell(&node);
    let kinds: Vec<_> = own
        .children
        .iter()
        .filter_map(|n| match &n.node_type {
            RenderNodeType::TextLine(_) => Some(("글", None)),
            RenderNodeType::Placeholder(_) | RenderNodeType::Image(_) => Some(("그림", Some(hu_box(n)))),
            _ => None,
        })
        .collect();
    let (left, top) = (510 + 100, 141 + 100);
    assert_eq!(
        kinds,
        [
            ("그림", Some([left + 2_000, top + 1_000, 3_000, 2_000])),
            ("글", None),
            ("글", None),
            ("그림", Some([left + 4_000, top, 5_000, 1_500])),
        ]
    );
}

/// 앵커 문단이 앞 조각에서 끝난 안쪽 표의 나머지 — 뒤 조각에는 그 문단의 글이 없지만 표는 그려야 한다. 글은 한 번씩만 나온다.
#[test]
fn an_inner_table_goes_on_after_its_anchor_paragraph_is_used_up() {
    let styles = styles();
    let row = |row| Cell { width: 6_000, ..cell(row, 0, 3_000, vec![text(["가", "나", "다", "라"][usize::from(row)])]) };
    let mut inner = table(4, 1, (0..4).map(row).collect());
    inner.common = floating(TextWrap::TopAndBottom, (0, 0), (6_000, 12_000));
    let outer = table(1, 1, vec![cell(0, 0, 1_000, vec![with(text(""), vec![Control::Table(Box::new(inner))]), text("끝")])]);
    let (first, next) = lay(&styles, &outer, None, Some(8_000));
    let (second, last) = lay(&styles, &outer, next.as_ref(), Some(60_000));
    assert!(last.is_none());
    fn letters(node: &RenderNode, out: &mut String) {
        if let RenderNodeType::TextRun(run) = &node.node_type {
            out.push_str(&run.text);
        }
        node.children.iter().for_each(|child| letters(child, out));
    }
    let engine = LayoutEngine::new(DPI);
    let shown = [&first, &second].map(|record| {
        let node = paint(&engine, &outer, record, &host(&styles));
        let mut out = String::new();
        letters(&node, &mut out);
        assert_eq!(inner_tables(only_cell(&node)).len(), 1);
        out
    });
    assert_eq!(shown.concat(), "가나다라끝");
    assert!(shown[1].ends_with("라끝"), "{shown:?}");
}
