//! [hwpx-cowork] 2026-12-24 칸(목록)이 놓는 떠 있는 개체 — 그림·도형·수식·양식을 기록의 자리에 그리고, 글 뒤·글 앞 개체를 제 층에 넣는다.
//!
//! 자리는 조판이 정했다(`ObjectRec` 의 x·y = 차지 상자의 왼쪽 위, 내용 원점 기준). 여기서는 차지 상자에서 몸까지의 몫(바깥 여백·캡션)만 더한다.
//! 문단의 줄·앵커·저장 값으로 자리를 다시 셈하지 않는다.
use super::super::*;
use super::list::{to_model_control, PaintList, PaintPara, PaintPart};
use super::objects::shape_caption_owner;
use super::{note, PieceHost};
use crate::model::control::Control;
use crate::model::shape::{CaptionVertAlign, CommonObjAttr, HorzAlign, ShapeObject, TextWrap, VertAlign};
use crate::renderer::composer::shape_caption_for_layout;
use crate::renderer::list_layout::{axis_inserts, Hu, ObjectRec};
use crate::renderer::object_alignment::{object_box_any_hu, ObjectBox};

/// 목록의 글줄을 다 그린 뒤 제 층에 들어갈 마디들. 어울림·자리차지 개체는 제 문단의 글 바로 뒤에 그대로 둔다(글과 겹치지 않는다).
#[derive(Default)]
pub(super) struct Floats {
    behind: Vec<(i32, Vec<RenderNode>)>,
    front: Vec<(i32, Vec<RenderNode>)>,
}

impl Floats {
    /// 방금 그린 떠 있는 개체 하나(`node` 의 `from` 번째 자식부터)를 층에 맡긴다.
    pub(super) fn take(&mut self, node: &mut RenderNode, from: usize, common: &CommonObjAttr) {
        let plane = match common.text_wrap {
            TextWrap::BehindText => &mut self.behind,
            TextWrap::InFrontOfText => &mut self.front,
            _ => return,
        };
        plane.push((common.z_order, node.children.split_off(from)));
    }

    /// 글 뒤 개체는 목록이 그린 것 가운데 맨 아래(`background` = 칸 배경 뒤의 자리), 글 앞 개체는 맨 위. 층 안의 차례는 개체의 겹침 차례다.
    pub(super) fn settle(mut self, node: &mut RenderNode, background: usize) {
        self.behind.sort_by_key(|(z, _)| *z);
        self.front.sort_by_key(|(z, _)| *z);
        let behind: Vec<RenderNode> = self.behind.into_iter().flat_map(|(_, nodes)| nodes).collect();
        node.children.splice(background..background, behind);
        node.children.extend(self.front.into_iter().flat_map(|(_, nodes)| nodes));
    }
}

/// 칸 안 글자처럼 표의 껍데기를 조판이 줄에 준 차지 상자(바깥 여백·옆 캡션까지)로 바꾼다. 여백을 껍데기에 따로 두면 줄 그리기의 정렬 폭에서 빠져, 가운데 줄의
/// 표가 여백만큼 오른쪽에 놓인다(한/글 2022 기록 `issue5966` 0/420: x 8,205 ↔ 8,490, `issue8677` 6/270: 1,703 ↔ 1,988). 캡션은 이미 켜져 있는
/// 1종의 결과라 그대로 둔다 — 캡션 안 표 뒤의 캐럿만 여백만큼 왼쪽에 선다(`issue8677` 6/139).
pub(super) fn occupy_seats(made: &mut PaintPara, model: &Paragraph, para: u32, objects: &[ObjectRec]) {
    for object in objects.iter().filter(|o| o.inline && o.table.is_some() && o.key.para == para) {
        let Some(control) = to_model_control(&axis_inserts(model), usize::from(object.key.control)) else { continue };
        if let Some(Control::Table(shell)) = made.para.controls.get_mut(control) {
            shell.common.width = object.w.max(0) as u32;
            (shell.outer_margin_left, shell.outer_margin_right, shell.caption) = (0, 0, None);
        }
        if let Some(seat) = made.composed.tac_controls.iter_mut().find(|(_, _, index)| *index == control) {
            seat.1 = object.w;
        }
    }
}

/// 차지 상자의 왼쪽 위에서 몸(캡션을 뺀 개체)까지. 평행 그림자의 몫으로는 들이지 않는다 — 떠 있는 도형의 자리는 몸의 자리다(한/글 기록 `floats2`,
/// 본문 도형 그리기와 같은 규칙).
fn body_inset(own: &ObjectBox) -> (Hu, Hu) {
    (own.margin_left + own.caption_left, own.margin_top + own.caption_top)
}

impl LayoutEngine {
    /// 이 조각에 글줄이 없는 문단의 개체. 앵커 줄은 앞 조각에 있고, 그 문단은 이 조각의 문단 몫(`ListPiece::paras`)에 없다.
    pub(super) fn paint_carried(
        &self,
        tree: &mut PageLayoutContext,
        node: &mut RenderNode,
        own: &PaintList<'_>,
        styles: &ResolvedStyleSet,
        host: &PieceHost<'_>,
        floats: &mut Floats,
    ) {
        let mut done: Vec<u32> = Vec::new();
        for para in own.list.objects.iter().map(|object| object.key.para) {
            if done.contains(&para) || own.list.paras.iter().any(|rec| rec.para == para) {
                continue;
            }
            done.push(para);
            let Some(model) = own.paragraphs.get(para as usize) else { continue };
            let ctx = self.cell_context(host, own.cell, para as usize, own.text_direction);
            let at = PaintPart { para, para_index: para as usize, ctx: &ctx };
            self.paint_tables(tree, node, model, own, &at, styles, host, floats);
            self.paint_floats(tree, node, model, own, &at, styles, host, floats);
        }
    }

    /// 문단 `at.para` 에 든 떠 있는 개체(표 빼고). 표는 `paint_tables` 가 제 기록으로 그린다.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn paint_floats(
        &self,
        tree: &mut PageLayoutContext,
        node: &mut RenderNode,
        model: &Paragraph,
        own: &PaintList<'_>,
        at: &PaintPart<'_>,
        styles: &ResolvedStyleSet,
        host: &PieceHost<'_>,
        floats: &mut Floats,
    ) {
        let mine = |object: &&ObjectRec| object.key.para == at.para && !object.inline && object.table.is_none();
        for object in own.list.objects.iter().filter(mine) {
            // 모델이 싣지 않은 개체는 그릴 것이 없다.
            let Some(control) = to_model_control(&axis_inserts(model), usize::from(object.key.control)) else { continue };
            let Some(owned) = model.controls.get(control) else { continue };
            let from = node.children.len();
            let boxes = self.para_border_ranges.borrow().len();
            self.paint_float(tree, node, model, owned, control, object, own, at, styles, host);
            // 글상자 안 문단의 테두리는 이 칸이 함께 그린다. 주인은 개체가 든 칸 문단이다.
            for range in &mut self.para_border_ranges.borrow_mut()[boxes..] {
                range.9 = at.para as usize;
            }
            if let Some(common) = crate::renderer::page_placement_list::control_common(owned) {
                floats.take(node, from, common);
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn paint_float(
        &self,
        tree: &mut PageLayoutContext,
        node: &mut RenderNode,
        model: &Paragraph,
        control: &Control,
        index: usize,
        object: &ObjectRec,
        own: &PaintList<'_>,
        at: &PaintPart<'_>,
        styles: &ResolvedStyleSet,
        host: &PieceHost<'_>,
    ) {
        let px = |hu: Hu| hwpunit_to_px(hu, self.dpi);
        let (left, top) = (own.content.0 + px(object.x), own.content.1 + px(object.y));
        let outer = object_box_any_hu(control, None, None, styles.flow_options.extend_vert_limit);
        match (control, outer) {
            (Control::Picture(picture), Some(outer)) => {
                // 그림 그리기가 캡션을 스스로 놓으므로 바깥 여백까지만 들인다. 폭·높이가 0 인 자리는 그림을 줄이지 말라는 뜻이다.
                let area = LayoutRect { x: left + px(outer.margin_left), y: top + px(outer.margin_top), width: 0.0, height: 0.0 };
                let mut placed = picture.clone();
                let common = &mut placed.common;
                (common.horizontal_offset, common.vertical_offset) = (0, 0);
                (common.horz_align, common.vert_align) = (HorzAlign::Left, VertAlign::Top);
                self.layout_picture(
                    tree, node, &placed, &area, host.bins, Alignment::Left, Some(host.section),
                    Some(at.ctx.parent_para_index), Some(index), Some(at.ctx), styles,
                );
            }
            (Control::Shape(shape), Some(outer)) => {
                let inset = body_inset(&outer);
                let origin = (left + px(inset.0), top + px(inset.1));
                // 글에 맞춰 늘어난 글상자는 조판이 정한 높이로 그린다. 선은 두께 몫이 상자에 더해져 있을 뿐이다.
                let grown = object.h - outer.height;
                let taller = (grown > 0 && matches!(**shape, ShapeObject::Rectangle(_))).then(|| {
                    let mut taller = shape.as_ref().clone();
                    let height = &mut taller.common_mut().height;
                    *height = height.saturating_add(grown as u32);
                    Control::Shape(Box::new(taller))
                });
                let drawn = taller.as_ref().unwrap_or(control);
                self.paint_shape_body(tree, node, drawn, origin, at.ctx, index, styles, host);
                self.paint_float_caption(tree, node, shape, &outer, grown.max(0), origin, styles, host, at.ctx);
            }
            // 수식 그리기는 바깥 여백을 스스로 더한다.
            (Control::Equation(_), _) => self.layout_fixed_cell_child(
                tree, node, control, (left, top), host.section, styles, host.outline_numbering_id, host.bins, at.ctx, index,
            ),
            (Control::Form(form), _) => self.paint_float_form(tree, node, model, form, index, (left, top), styles, host, at.ctx),
            _ => note("objects"),
        }
    }

    /// 칸 안 도형의 캡션 — 본문 도형과 같은 자리 규칙(몸 기준)이다. 주소는 글자처럼 도형의 캡션과 같다([`shape_caption_owner`]).
    #[allow(clippy::too_many_arguments)]
    fn paint_float_caption(
        &self,
        tree: &mut PageLayoutContext,
        node: &mut RenderNode,
        shape: &ShapeObject,
        outer: &ObjectBox,
        grown: Hu,
        (x, y): (f64, f64),
        styles: &ResolvedStyleSet,
        host: &PieceHost<'_>,
        ctx: &CellContext,
    ) {
        let caption = shape_caption_for_layout(shape);
        let Some(own) = caption.as_ref().filter(|c| !c.paragraphs.is_empty()) else { return };
        let px = |hu: Hu| hwpunit_to_px(hu, self.dpi);
        let gap = px(i32::from(own.spacing));
        let (w, h) = (px(outer.body_width), px(outer.body_height + grown));
        let used = self.calculate_caption_height(&caption, styles);
        let beside = match own.vert_align {
            CaptionVertAlign::Top => y,
            CaptionVertAlign::Center => y + (h - used).max(0.0) / 2.0,
            CaptionVertAlign::Bottom => y + (h - used).max(0.0),
        };
        let side = px(own.width as i32);
        let (left, width, top) = match own.direction {
            CaptionDirection::Top => (x, w, y - gap - used),
            CaptionDirection::Bottom => (x, w, y + h + gap),
            CaptionDirection::Left => (x - gap - side, side, beside),
            CaptionDirection::Right => (x + w + gap, side, beside),
        };
        self.layout_caption(
            tree, node, own, styles, &LayoutRect::default(), left, width, top, &mut AutoNumberCounter::new(), host.bins, None,
            shape_caption_owner(host, ctx),
        );
    }

    #[allow(clippy::too_many_arguments)]
    fn paint_float_form(
        &self,
        tree: &mut PageLayoutContext,
        node: &mut RenderNode,
        model: &Paragraph,
        form: &crate::model::control::FormObject,
        index: usize,
        (left, top): (f64, f64),
        styles: &ResolvedStyleSet,
        host: &PieceHost<'_>,
        ctx: &CellContext,
    ) {
        let px = |hu: Hu| hwpunit_to_px(hu, self.dpi);
        let margin = &form.common.margin;
        let at = model.logical_control_positions().get(index).copied().unwrap_or(0);
        let color = paragraph_layout::form_color_to_css;
        let made = RenderNode::new(
            tree.next_id(),
            RenderNodeType::FormObject(FormObjectNode {
                form_type: form.form_type,
                caption: form.caption.clone(),
                text: form.text.clone(),
                display_text: FormObjectNode::form_display_text(form),
                appearance: crate::renderer::form_appearance::FormAppearance::resolve(
                    form,
                    styles,
                    model.char_shape_id_at(at).unwrap_or(0),
                    self.dpi,
                ),
                fore_color: color(form.fore_color),
                back_color: color(form.back_color),
                value: form.value,
                enabled: form.enabled,
                section_index: host.section,
                para_index: ctx.path.last().map_or(0, |entry| entry.cell_para_index),
                control_index: index,
                name: form.name.clone(),
                cell_location: ctx
                    .path
                    .first()
                    .map(|entry| (ctx.parent_para_index, entry.control_index, entry.cell_index, entry.cell_para_index)),
            }),
            BoundingBox::new(
                left + px(i32::from(margin.left).max(0)),
                top + px(i32::from(margin.top).max(0)),
                px(form.common.width.max(form.width) as i32),
                px(form.common.height.max(form.height) as i32),
            ),
        );
        node.children.push(made);
    }
}
