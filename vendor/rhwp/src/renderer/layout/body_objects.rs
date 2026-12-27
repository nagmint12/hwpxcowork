//! [hwpx-cowork] 2026-12-27 본문 단의 개체 항목 그리기.
//!
//! 떠 있는 그림은 항목 차례에, 떠 있는 도형·표·양식 개체는 zOrder 차례에 그린다. 글자처럼 개체는 줄이 그리므로 그림의 캡션만 여기서 그린다. 자리는 쪽 나눔이 정했다 — 배치
//! 기록(`placement_records`)이 있으면 그것이고, 없으면 `float_origin` 에서 잰 자리다.

use super::*;
use crate::model::image::Picture;
use crate::model::shape::CaptionDirection;
use crate::renderer::float_placement::{signed_hwpunit, ParagraphFloatFlow};
use crate::renderer::page_placement_list::control_common;
use std::collections::HashMap;

/// 떠 있는 개체가 기대는 세로 원점(쪽 px): 쪽 나눔이 이 개체에 따로 적은 자리, 없으면 문단 첫 줄의 자리.
fn float_origin(ctx: &ColumnItemCtx<'_>, starts: &HashMap<usize, f64>, key: (usize, usize), control: &Control, dpi: f64) -> f64 {
    let top = ctx.col_area.y;
    let picture = matches!(control, Control::Picture(_));
    let own = ctx.paragraph_float_placements.get(&key);
    let kept = own.filter(|own| match own.flow {
        ParagraphFloatFlow::StoredPicture { .. } | ParagraphFloatFlow::OnRow => true,
        ParagraphFloatFlow::NextLine => matches!(control, Control::Shape(_)),
        ParagraphFloatFlow::SiblingObjects { .. } | ParagraphFloatFlow::StoredPictureGroup { .. } | ParagraphFloatFlow::InlineHostPicture { .. } => picture,
        ParagraphFloatFlow::Exclusion => picture && own.stored_host_origin.is_some(),
        _ => false,
    });
    if let Some(own) = kept {
        let offset = control_common(control).filter(|_| matches!(own.flow, ParagraphFloatFlow::InlineHostPicture { .. }));
        return top + offset.map_or(own.anchor_y, |common| own.table_top - hwpunit_to_px(signed_hwpunit(common.vertical_offset), dpi));
    }
    let pushed = own.map_or(0.0, |own| if let ParagraphFloatFlow::PageListPushed { dy } = own.flow { dy } else { 0.0 });
    starts.get(&key.0).copied().unwrap_or(top) + pushed
}

/// 문단의 정렬과 좌우 여백.
fn paragraph_frame(ctx: &ColumnItemCtx<'_>, para_index: usize) -> (Alignment, f64, f64) {
    let own = ctx.composed.get(para_index).map(|own| own.para_style_id as usize);
    let shape = own.or_else(|| ctx.paragraphs.get(para_index).map(|para| usize::from(para.para_shape_id)));
    let style = shape.and_then(|shape| ctx.styles.para_styles.get(shape));
    style.map_or((Alignment::Left, 0.0, 0.0), |style| (style.alignment, style.margin_left, style.margin_right))
}

fn sheet(tree: &mut PageLayoutContext, page: &PageLayoutInfo) -> RenderNode {
    RenderNode::new(tree.next_id(), RenderNodeType::Column(0), BoundingBox::new(0.0, 0.0, page.page_width, page.page_height))
}

impl LayoutEngine {
    /// 개체 항목 하나. `y` = 조판이 이 항목에 적은 자리, `starts` = 문단마다 첫 줄의 자리(문단에 기대는 개체의 원점).
    #[allow(clippy::too_many_arguments)]
    pub(super) fn paint_body_object(
        &self,
        tree: &mut PageLayoutContext,
        node: &mut RenderNode,
        paper_images: &mut Vec<RenderNode>,
        starts: &mut HashMap<usize, f64>,
        key: (usize, usize),
        ctx: &ColumnItemCtx<'_>,
        y: f64,
    ) {
        // 표 줄에 앉은 개체의 자리는 문단의 시작이 아니다.
        let on_row = ctx.paragraph_float_placements.get(&key).is_some_and(|placement| placement.flow == ParagraphFloatFlow::OnRow);
        if !on_row {
            starts.entry(key.0).or_insert(y);
        }
        match ctx.paragraphs.get(key.0).and_then(|para| para.controls.get(key.1)) {
            Some(Control::Picture(picture)) if picture.common.treat_as_char => self.paint_inline_picture_caption(tree, node, picture, key, ctx),
            Some(control @ Control::Picture(picture)) => {
                let top = float_origin(ctx, starts, key, control, self.dpi);
                self.paint_floating_picture(tree, node, paper_images, starts, picture, key, ctx, top);
            }
            _ => {}
        }
    }

    /// 떠 있는 도형·표·양식 개체를 zOrder 차례로 그린다. `fixed` = 글보다 먼저 자리를 잡는 붙박이 글상자만.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn paint_body_shapes(
        &self,
        tree: &mut PageLayoutContext,
        node: &mut RenderNode,
        paper_images: &mut Vec<RenderNode>,
        column: &ColumnContent,
        ctx: &ColumnItemCtx<'_>,
        starts: &HashMap<usize, f64>,
        fixed: bool,
    ) {
        let control = |(para, control): (usize, usize)| ctx.paragraphs.get(para).and_then(|para| para.controls.get(control));
        let shapes = column.items.iter().filter_map(|item| {
            let PageItem::Shape { para_index, control_index } = *item else { return None };
            let order = match control((para_index, control_index))? {
                Control::Shape(shape) => shape.z_order(),
                Control::Table(table) => table.common.z_order,
                Control::Form(form) => form.common.z_order,
                _ => 0,
            };
            Some((order, para_index, control_index, 0.0, Alignment::Left))
        });
        let mut shapes: Vec<_> = shapes.collect();
        shapes.sort_by_key(|own| own.0);
        let _linked = self.share_linked_boxes(ctx.paragraphs, shapes.iter().map(|own| (own.1, own.2)), ctx.styles);
        let overflow = self.scan_textbox_overflow(ctx.paragraphs, &shapes);
        let page = ctx.layout;
        let paper = LayoutRect { x: 0.0, y: 0.0, width: page.page_width, height: page.page_height };
        for (_, para_index, control_index, ..) in shapes {
            let key = (para_index, control_index);
            let Some(own) = control(key).filter(|own| fixed_textbox_flow::is_fixed_flow_textbox(own) == fixed) else { continue };
            let Some(common) = control_common(own).filter(|_| !matches!(own, Control::Picture(_))) else { continue };
            let layer = Self::render_layer_from_common(common, para_index, control_index);
            if matches!(own, Control::Table(_)) {
                let mut sheet = sheet(tree, page);
                self.layout_placed_table(tree, &mut sheet, key, ctx);
                Self::push_layered_paper_children(paper_images, &mut sheet, layer);
                continue;
            }
            // 미주의 개체에게는 미주가 시작한 자리부터가 쪽이다.
            let notes = self.endnote_object_frame(para_index, starts, &page.body_area);
            let (body, paper) = (notes.as_ref().unwrap_or(&page.body_area), notes.as_ref().unwrap_or(&paper));
            let placed = ctx.paragraph_float_placements.get(&key);
            let framed = placed.filter(|own| own.flow == ParagraphFloatFlow::AbsolutePageFrame);
            let framed = framed.and_then(|own| Some((own.table_left?, ctx.col_area.y + own.table_top)));
            let mut top = float_origin(ctx, starts, key, own, self.dpi);
            if !placed.is_some_and(|own| own.flow == ParagraphFloatFlow::OnRow) {
                top += preceding_topbottom_band_height_px(&ctx.paragraphs[para_index], control_index, self.dpi);
            }
            let mut draw = |parent: &mut RenderNode| {
                self.layout_shape(
                    tree,
                    parent,
                    ctx.paragraphs,
                    para_index,
                    control_index,
                    ctx.page_content.section_index,
                    ctx.styles,
                    ctx.col_area,
                    body,
                    paper,
                    top,
                    paragraph_frame(ctx, para_index).0,
                    ctx.bin_data_content,
                    &overflow,
                    false,
                    framed,
                );
            };
            let on_paper = matches!(common.horz_rel_to, HorzRelTo::Paper | HorzRelTo::Page) || common.vert_rel_to != VertRelTo::Para;
            if on_paper {
                let mut sheet = RenderNode::new(0, RenderNodeType::Column(0), BoundingBox::new(0.0, 0.0, page.page_width, page.page_height));
                draw(&mut sheet);
                if matches!(own, Control::Equation(_)) {
                    paper_images.append(&mut sheet.children);
                } else {
                    Self::push_layered_paper_children(paper_images, &mut sheet, layer);
                }
                continue;
            }
            let first = node.children.len();
            draw(node);
            if matches!(own, Control::Shape(_)) && !common.treat_as_char {
                for drawn in node.children[first..].iter_mut().filter(|drawn| drawn.layer.is_none()) {
                    drawn.set_layer(layer);
                }
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn paint_floating_picture(
        &self,
        tree: &mut PageLayoutContext,
        node: &mut RenderNode,
        paper_images: &mut Vec<RenderNode>,
        starts: &HashMap<usize, f64>,
        picture: &Picture,
        key: (usize, usize),
        ctx: &ColumnItemCtx<'_>,
        top: f64,
    ) {
        let (common, column, page) = (&picture.common, ctx.col_area, ctx.layout);
        let section = ctx.page_content.section_index;
        let layer = Self::render_layer_from_common(common, key.0, key.1);
        let paper = LayoutRect { x: 0.0, y: 0.0, width: page.page_width, height: page.page_height };
        // 미주의 개체에게는 미주가 시작한 자리부터가 쪽이다.
        let notes = self.endnote_object_frame(key.0, starts, &page.body_area);
        let (body, paper) = (notes.as_ref().unwrap_or(&page.body_area), notes.as_ref().unwrap_or(&paper));
        if common.vert_rel_to != VertRelTo::Para && matches!(common.horz_rel_to, HorzRelTo::Paper | HorzRelTo::Page) {
            let mut sheet = sheet(tree, page);
            self.layout_body_picture(
                tree, &mut sheet, picture, paper, column, body, paper, ctx.bin_data_content, ctx.styles, Alignment::Left, 0.0, section, key.0, key.1,
            );
            Self::push_layered_paper_children(paper_images, &mut sheet, layer);
            return;
        }
        let (alignment, left, right) = paragraph_frame(ctx, key.0);
        let holder = LayoutRect {
            x: column.x + left,
            y: top,
            width: (column.width - left - right).max(0.0),
            height: column.height - (top - column.y),
        };
        let first = node.children.len();
        let bottom = self.layout_body_picture(
            tree,
            node,
            picture,
            &holder,
            column,
            body,
            paper,
            ctx.bin_data_content,
            ctx.styles,
            alignment,
            top,
            section,
            key.0,
            key.1,
        );
        for drawn in &mut node.children[first..] {
            drawn.set_layer(layer);
        }
        if common.vert_rel_to == VertRelTo::Para && common.text_wrap == TextWrap::TopAndBottom {
            self.last_item_content_bottom.set(bottom);
        }
    }

    /// 글자처럼 그림의 캡션. 그림은 줄이 이미 그렸고 그 자리를 남겼다.
    fn paint_inline_picture_caption(&self, tree: &mut PageLayoutContext, node: &mut RenderNode, picture: &Picture, key: (usize, usize), ctx: &ColumnItemCtx<'_>) {
        let section = ctx.page_content.section_index;
        let Some(caption) = &picture.caption else { return };
        let Some((x, y)) = tree.get_inline_shape_position(section, key.0, key.1, None) else { return };
        let gap = hwpunit_to_px(i32::from(caption.spacing), self.dpi);
        let top = if caption.direction == CaptionDirection::Top {
            Self::offset_inline_image_y(node, key.0, key.1, self.calculate_caption_height(&picture.caption, ctx.styles) + gap);
            y
        } else {
            y + hwpunit_to_px(picture.common.height as i32, self.dpi) + gap
        };
        let entry = CellPathEntry { control_index: key.1, cell_index: 0, cell_para_index: 0, text_direction: 0 };
        self.layout_caption(
            tree,
            node,
            caption,
            ctx.styles,
            ctx.col_area,
            x,
            self.resolve_inline_picture_size(picture, ctx.col_area).0,
            top,
            &mut crate::renderer::AutoNumberCounter::new(),
            ctx.bin_data_content,
            Some(CellContext { in_textbox: false, parent_para_index: key.0, path: vec![entry] }),
            CaptionOwner::new(Some(section), Some(key.0), Some(key.1), CaptionControlKind::Image),
        );
    }
}
