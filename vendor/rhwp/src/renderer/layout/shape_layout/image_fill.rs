//! [hwpx-cowork] 한/글 재저장 164-embedded-fill의 타원은 네 모서리를 비우고 그림 위에 윤곽선을 그린다.
use crate::model::shape::DrawingObjAttr;
use crate::model::text_clip::{ClipCommand, TextClipPath};
use crate::renderer::render_tree::{PageLayoutContext, PathNode, RenderNode, RenderNodeType};
use crate::renderer::{svg_arc_to_beziers, PathCommand, ShapeStyle};

fn clip_contour(commands: &[PathCommand]) -> TextClipPath {
    let mut clip = Vec::with_capacity(commands.len());
    let mut start = (0.0, 0.0);
    let mut current = start;
    for command in commands {
        current = match *command {
            PathCommand::MoveTo(x, y) => {
                start = (x, y);
                clip.push(ClipCommand::Move(x, y));
                start
            }
            PathCommand::LineTo(x, y) => {
                clip.push(ClipCommand::Line(x, y));
                (x, y)
            }
            PathCommand::CurveTo(a, b, c, d, x, y) => {
                clip.push(ClipCommand::Cubic(a, b, c, d, x, y));
                (x, y)
            }
            PathCommand::ArcTo(rx, ry, angle, large, sweep, x, y) => {
                let curves =
                    svg_arc_to_beziers(current.0, current.1, rx, ry, angle, large, sweep, x, y);
                clip.extend(clip_contour(&curves).commands);
                (x, y)
            }
            PathCommand::ClosePath => {
                clip.push(ClipCommand::Close);
                start
            }
        };
    }
    TextClipPath {
        commands: clip,
        even_odd: false,
    }
}

pub(super) fn append(
    tree: &mut PageLayoutContext,
    parent: &mut RenderNode,
    mut image: RenderNode,
    drawing: &DrawingObjAttr,
) {
    let bbox = parent.bbox;
    let mut commands = Vec::new();
    let (style, compound) = match &mut parent.node_type {
        RenderNodeType::Rectangle(rect) => {
            super::compound_rectangle::append_contour(
                &mut commands,
                bbox,
                rect.corner_radius,
                0.0,
                false,
            );
            (
                &mut rect.style,
                matches!(drawing.border_line.attr & 0x3f, 8..=11),
            )
        }
        RenderNodeType::Ellipse(ellipse) => {
            let (rx, ry) = (bbox.width / 2.0, bbox.height / 2.0);
            let left = bbox.x;
            let right = bbox.x + bbox.width;
            let cy = bbox.y + ry;
            commands.push(PathCommand::MoveTo(right, cy));
            commands.push(PathCommand::ArcTo(rx, ry, 0.0, false, true, left, cy));
            commands.push(PathCommand::ArcTo(rx, ry, 0.0, false, true, right, cy));
            commands.push(PathCommand::ClosePath);
            (&mut ellipse.style, false)
        }
        RenderNodeType::Path(path) => {
            commands.clone_from(&path.commands);
            (&mut path.style, false)
        }
        _ => {
            parent.children.push(image);
            return;
        }
    };
    // 다각형·곡선은 조판 때 생성한 선분·3차 곡선을 사용한다. 열린 경로의 채움은 암묵적으로 닫힌다.
    if commands.is_empty() {
        return;
    }
    image.paint_clip = Some(vec![clip_contour(&commands)]);
    parent.children.push(image);
    // 복합선 띠는 기존 append_border가 그린다. 다른 선은 그림 다음, 글상자 글 앞에 한 번만 그린다.
    if !compound && style.stroke_color.is_some() && style.stroke_width > 0.0 {
        let stroke = ShapeStyle {
            stroke_color: style.stroke_color.take(),
            stroke_width: style.stroke_width,
            stroke_dash: style.stroke_dash.clone(),
            opacity: style.opacity,
            ..Default::default()
        };
        let mut border = PathNode::new(commands, stroke, None);
        if let RenderNodeType::Path(path) = &mut parent.node_type {
            border.line_style = path.line_style.take();
            border.connector_endpoints = path.connector_endpoints;
        }
        parent.children.push(RenderNode::new(
            tree.next_id(),
            RenderNodeType::Path(border),
            bbox,
        ));
    }
}
