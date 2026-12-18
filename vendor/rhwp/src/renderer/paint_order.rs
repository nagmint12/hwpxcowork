//! 같은 단의 글줄 흐름과 문단 앵커 개체를 그리는 공통 순서.
//!
//! 문서/조판 tree의 자식 순서는 유지한다. paint 소비자만 같은 단에서 흐름을 먼저,
//! 앵커를 원본 z-order와 문서 주소 순으로 소비하며 소유 clip을 넘어 이동하지 않는다.

use super::render_tree::{paint_tie_path_for_node, DocPath, RenderNode, RenderNodeType};
use crate::model::shape::TextWrap;

pub(crate) enum Children<'a> {
    Document(std::slice::Iter<'a, RenderNode>),
    Paint(std::vec::IntoIter<&'a RenderNode>),
}

impl<'a> Iterator for Children<'a> {
    type Item = &'a RenderNode;

    fn next(&mut self) -> Option<Self::Item> {
        match self {
            Self::Document(children) => children.next(),
            Self::Paint(children) => children.next(),
        }
    }
}

fn key(node: &RenderNode) -> (u8, i32, DocPath) {
    let wrap = node.layer.and_then(|layer| layer.text_wrap);
    let plane = match wrap {
        Some(TextWrap::BehindText) => 0,
        Some(TextWrap::InFrontOfText) => 3,
        Some(_) => 2,
        None => match &node.node_type {
            // 명시적 layer 이전의 Image plane도 Native/SVG 계약대로 유지한다.
            RenderNodeType::Image(image) => match image.text_wrap {
                Some(TextWrap::BehindText) => 0,
                Some(TextWrap::InFrontOfText) => 3,
                _ => 1,
            },
            _ => 1,
        },
    };
    if plane == 1 {
        // 일반 흐름끼리는 안정 정렬로 기존 문서 순서를 유지한다.
        return (1, 0, Vec::new());
    }
    (
        plane,
        node.layer.map_or(0, |layer| layer.z_order),
        if node.layer.is_some() {
            // [hwpx-cowork] 동률은 쪽에 놓인 차례 — 같은 문단은 앞 차수부터, 차수 안은 조판 부호 차례.
            paint_tie_path_for_node(node)
        } else {
            Vec::new()
        },
    )
}

pub(crate) fn children(node: &RenderNode) -> Children<'_> {
    if !matches!(node.node_type, RenderNodeType::Column(_))
        || !node.children.iter().any(|child| {
            child.layer.and_then(|layer| layer.text_wrap).is_some()
                || matches!(&child.node_type, RenderNodeType::Image(image)
                    if matches!(image.text_wrap, Some(TextWrap::BehindText | TextWrap::InFrontOfText)))
        })
    {
        return Children::Document(node.children.iter());
    }
    let mut ordered: Vec<_> = node.children.iter().collect();
    ordered.sort_by_key(|child| key(child));
    Children::Paint(ordered.into_iter())
}

#[cfg(test)]
mod tests {
    // [hwpx-cowork](2026-11-25) 쪽 배치 목록 차례(배치 목록 차례 비교) — 한/글 실측 시험지 paint·paint2.
    use super::*;
    use crate::renderer::render_tree::{BoundingBox, RectangleNode, RenderLayerInfo};
    use crate::renderer::ShapeStyle;

    fn rect(id: u32, para: usize, control: usize, wrap: TextWrap, z: i32, level: u8) -> RenderNode {
        let mut r = RectangleNode::new(0.0, ShapeStyle::default(), None);
        r.section_index = Some(0);
        r.para_index = Some(para);
        r.control_index = Some(control);
        let mut node = RenderNode::new(id, RenderNodeType::Rectangle(r), BoundingBox::new(0.0, 0.0, 10.0, 10.0));
        node.set_layer(
            RenderLayerInfo::new(Some(wrap), z, ((para as u32) << 16) | control as u32)
                .with_placement_level(level),
        );
        node
    }

    fn order(children: Vec<RenderNode>) -> Vec<u32> {
        let mut column = RenderNode::new(0, RenderNodeType::Column(0), BoundingBox::new(0.0, 0.0, 100.0, 100.0));
        column.children = children;
        children_ids(&column)
    }

    fn children_ids(column: &RenderNode) -> Vec<u32> {
        super::children(column).map(|n| n.id).collect()
    }

    #[test]
    fn layer_then_z_order_then_placement_level() {
        // 글 앞 z1 이 보통 z50 위(paint a2), 같은 층은 큰 zOrder 가 위(paint b1).
        assert_eq!(
            order(vec![rect(1, 1, 0, TextWrap::InFrontOfText, 1, 1), rect(2, 1, 1, TextWrap::TopAndBottom, 50, 1)]),
            vec![2, 1]
        );
        assert_eq!(
            order(vec![rect(1, 1, 0, TextWrap::TopAndBottom, 10, 1), rect(2, 1, 1, TextWrap::TopAndBottom, 5, 1)]),
            vec![2, 1]
        );
        // zOrder 같으면 같은 문단 안 차수(끼운 차례)가 문서 차례보다 먼저(paint c2: 차수 2 빨강이 차수 1 초록 위).
        assert_eq!(
            order(vec![rect(1, 1, 0, TextWrap::BehindText, 7, 2), rect(2, 1, 1, TextWrap::BehindText, 7, 1)]),
            vec![2, 1]
        );
        // 차수도 같으면 조판 부호 차례(paint c3), 다른 문단은 문단 차례가 차수보다 먼저.
        assert_eq!(
            order(vec![rect(1, 1, 0, TextWrap::TopAndBottom, 7, 1), rect(2, 1, 1, TextWrap::TopAndBottom, 7, 1)]),
            vec![1, 2]
        );
        assert_eq!(
            order(vec![rect(1, 1, 0, TextWrap::TopAndBottom, 7, 2), rect(2, 2, 0, TextWrap::TopAndBottom, 7, 0)]),
            vec![1, 2]
        );
    }
}
