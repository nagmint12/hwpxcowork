//! [hwpx-cowork] 2026-12-26 표가 든 글상자(11단계) — 지금 글로 목록을 한 번 짜서(`lay_text_box`) 칸과 같은 함수(`paint_list`)로 그린다.
//!
//! 상자의 높이는 여는 단계(`textbox_autogrow`)가 같은 함수로 정해 두었다. 세로 정렬도 칸과 같은 식이고, 내용 높이에는 떠 있는 표의 아래끝이 들어 있다.
//! 쪽 나무로 나가는 주소는 옛 글상자 그리기(`layout_textbox_content`·`layout_embedded_table`)의 약속 그대로다 — 캐럿·누르기·선택이 그것을 읽는다.
use super::super::table_layout::cell_piece_shift::piece_shift_hu;
use super::super::*;
use super::cell::RecordCellScope;
use super::list::PaintList;
use super::PieceHost;
use crate::model::control::Control;
use crate::model::shape::{CommonObjAttr, HorzAlign, RectangleShape, ShapeObject, VertAlign, VertRelTo};
use crate::renderer::list_layout::{
    column_width, is_linked, lay_linked_boxes, lay_table, lay_text_box, table_spec, LinkedShare, ListCx, Spot, TableOut,
};
use crate::renderer::page_placement_list::control_common;
use crate::renderer::px_to_hwpunit;
use std::collections::HashMap;
use std::sync::Arc;

/// 글상자 안 목록을 그리는 중이라는 표지.
#[derive(Debug, Clone, Copy)]
pub(in crate::renderer::layout) struct Boxed {
    /// 이 글상자의 (문단, 부호) — 안의 표 캡션이 적는 주인이다.
    pub owner: (usize, usize),
    /// 글상자에 바로 든 표인가(그 표의 칸 안이면 거짓).
    pub direct: bool,
}

/// [hwpx-cowork] 2026-12-26 지금 그리는 쪽의 연결된 글상자마다 제 몫과, 첫 상자가 가진 글(`list_layout/linked.rs`).
pub(in crate::renderer::layout) type LinkedPaints = HashMap<Spot, (LinkedShare, Arc<Vec<Paragraph>>)>;

/// 본문 도형을 그리는 동안만 몫을 둔다 — 머리말·바탕쪽의 도형도 같은 (문단, 부호) 번호를 쓴다.
pub(in crate::renderer::layout) struct LinkedScope<'a>(&'a LayoutEngine);
impl Drop for LinkedScope<'_> {
    fn drop(&mut self) {
        self.0.linked_paints.borrow_mut().clear();
    }
}

/// 글상자가 놓이는 쪽 px 상자와 쪽 나무의 주소.
pub(in crate::renderer::layout) struct BoxAt<'a> {
    pub bounds: BoundingBox,
    pub section: usize,
    pub para: usize,
    pub control: usize,
    /// 글상자를 품은 칸·글상자까지의 경로(본문에 바로 놓였으면 비었다).
    pub parents: &'a [CellPathEntry],
}

/// 글상자가 아니라 본문이 놓는 개체.
pub(super) fn body_places(common: &CommonObjAttr) -> bool {
    !common.treat_as_char && (common.vert_rel_to != VertRelTo::Para || !common.flow_with_text)
}

/// 글상자 안의 것은 모두 그 글상자의 층에서 그린다. 글 앞·글 뒤의 차례는 목록 그리기가 이미 마디 차례로 정했다(`Floats`) — 층 표지를 남기면 글 뒤 표가 쪽의 글 뒤 층으로 빠져
/// 상자의 배경에 가린다(한/글 2022 그림 `b1_box` behind). 누르기가 읽는 원래 층은 마디에 남는다.
fn stay_in_the_box(node: &mut RenderNode, in_table: bool) {
    let table = matches!(node.node_type, RenderNodeType::Table(_));
    node.paint_with_parent();
    // 글상자 안의 표와 그 칸의 그림은 옛 그리기가 층도 배치도 적지 않았다(칸의 도형은 적었다). 누르기에도 똑같이 낸다.
    if table || in_table && matches!(node.node_type, RenderNodeType::Image(_)) {
        node.click_marks = None;
    }
    node.children.iter_mut().for_each(|child| stay_in_the_box(child, in_table || table));
}

impl LayoutEngine {
    /// 이 쪽에 연결된 글상자가 있으면 구역의 사슬을 짜서 상자마다의 몫을 둔다. 받는 상자는 다른 쪽에 있을 수 있어 구역의 문단 모두에서 찾는다(한/글 2022 실측 `k3_chain` 의 pages).
    pub(in crate::renderer::layout) fn share_linked_boxes(
        &self,
        paragraphs: &[Paragraph],
        shapes: impl Iterator<Item = Spot>,
        styles: &ResolvedStyleSet,
    ) -> LinkedScope<'_> {
        let text_of = |(para, control): Spot| match paragraphs.get(para)?.controls.get(control)? {
            Control::Shape(shape) => shape.drawing()?.text_box.as_ref(),
            _ => None,
        };
        let mut own = shapes;
        if let Some((setup, memo)) = self.list_setup.borrow().clone().filter(|_| own.any(|at| text_of(at).is_some_and(|text| is_linked(text)))) {
            let styles = &*self.list_styles(styles);
            let _body = self.leave_body_tables();
            let cx = ListCx { memo: Some(&memo), ..setup.cx(styles, self.dpi) };
            let mut texts = HashMap::new();
            let laid = lay_linked_boxes(&cx, paragraphs).into_iter().filter_map(|(at, share)| {
                let text = texts.entry(share.source).or_insert_with(|| text_of(share.source).map(|text| Arc::new(text.paragraphs.clone())));
                Some((at, (share, text.clone()?)))
            });
            *self.linked_paints.borrow_mut() = laid.collect();
        }
        LinkedScope(self)
    }

    /// 표가 든 글상자를 새 고리로 그린다. 새 길이 아니면 거짓이고, 그때는 마디 번호를 하나도 쓰지 않는다(꺼진 결과의 번호가 밀리지 않게).
    pub(in crate::renderer::layout) fn paint_text_box(
        &self,
        tree: &mut PageLayoutContext,
        shape_node: &mut RenderNode,
        rect: &RectangleShape,
        at: &BoxAt<'_>,
        styles: &ResolvedStyleSet,
        bins: &[BinDataContent],
    ) -> bool {
        let Some((setup, memo)) = self.list_setup.borrow().clone() else { return false };
        let Some(text) = rect.drawing.text_box.as_ref() else { return false };
        let framed = self.hc_page_frame.get().is_some();
        let styles = &*self.list_styles(styles);
        let _body = self.leave_body_tables();
        let cx = ListCx { memo: Some(&memo), ..setup.cx(styles, self.dpi) };
        // 연결된 글상자는 사슬째 짠 제 몫을 그린다. 글은 어느 상자에 그리든 첫 상자의 문단이라 주소도 그 상자의 것이다 — 넘어온 글을 누르고 고치면 그 글이 고쳐진다.
        let linked = self.linked_paints.borrow().get(&(at.para, at.control)).filter(|_| at.parents.is_empty()).cloned();
        let fixed = linked.as_ref().is_some_and(|(share, _)| !share.last);
        let (owner, paragraphs, laid) = match &linked {
            Some((share, paragraphs)) => (share.source, &paragraphs[..], share.laid.clone()),
            None => {
                let laid = lay_text_box(&cx, rect, px_to_hwpunit(at.bounds.width, self.dpi), framed);
                ((at.para, at.control), &text.paragraphs[..], laid)
            }
        };
        let Some(laid) = laid else { return false };

        let px = |hu: i32| hwpunit_to_px(hu, self.dpi);
        let (left, top, bottom) = (px(laid.host.pad_left), px(laid.pad.0), px(laid.pad.1));
        let height = px_to_hwpunit(at.bounds.height, self.dpi);
        // 쪽 나눔을 미룬 동안에는 상자의 높이가 고치기 전 것일 수 있다. 크기 고정이 아니면 글이 드는 데까지 늘려 그린다.
        let fixed = fixed || rect.common.size_protect;
        if !fixed && laid.needed() > height {
            shape_node.bbox.height += px(laid.needed() - height);
        }
        let height = if fixed { height } else { height.max(laid.needed()) };
        let inner_height = height - laid.pad.0 - laid.pad.1;
        let own = |para: usize| CellPathEntry { control_index: owner.1, cell_index: 0, cell_para_index: para, text_direction: 0 };
        let path = |para: usize| CellContext {
            parent_para_index: owner.0,
            path: at.parents.iter().cloned().chain([own(para)]).collect(),
            in_textbox: true,
        };
        // 글이 없는 데를 누르면 이 상자에 놓인 첫 문단으로 간다.
        let first = laid.list.paras.first().map_or(0, |part| part.para as usize);
        shape_node.textbox_source = Some((at.section, path(first)));
        let inner = BoundingBox::new(
            at.bounds.x + left,
            at.bounds.y + top,
            (at.bounds.width - left - px(laid.host.pad_right)).max(0.0),
            (px(height) - top - bottom).max(0.0),
        );
        let mut node = RenderNode::new(tree.next_id(), RenderNodeType::TextBox, inner);
        let host = PieceHost {
            section: at.section,
            at: None,
            cell_ctx: Some(path(0)),
            styles,
            bins,
            outline_numbering_id: 0,
            body_top: None,
            decorate: None,
            boxed: Some(Boxed { owner, direct: true }),
            anchor: None,
        };
        let list = PaintList {
            paragraphs,
            list: &laid.list,
            content: (inner.x, inner.y + px(piece_shift_hu(text.vertical_align, inner_height, laid.list.used))),
            column: column_width(&laid.host),
            squeeze: false,
            cell: 0,
            text_direction: 0,
            owner: None,
            floor: None,
            // 옛 길처럼 글상자 문단은 본문의 번호 계수기에 들지 않는다(`assign_numbering_markers` 도 들르지 않는다).
            counts: false,
        };
        let _state = RecordCellScope::enter(self);
        self.paint_list(tree, &mut node, &list, styles, &host);
        let outside = shape_node.children.len();
        // 문단이 두 상자에 걸치면 본문이 놓는 개체는 앞 몫에서 한 번만 그린다.
        let begins = |index: usize| laid.list.paras.iter().any(|part| part.para as usize == index && part.first_seg == 0);
        for (index, para) in paragraphs.iter().enumerate().filter(|(index, _)| linked.is_none() || begins(*index)) {
            for (control, object) in para.controls.iter().enumerate() {
                if control_common(object).is_some_and(body_places) {
                    self.paint_escaped(tree, shape_node, object, control, &path(index), &cx, &host);
                }
            }
        }
        node.children.iter_mut().chain(&mut shape_node.children[outside..]).for_each(|node| stay_in_the_box(node, false));
        let tables = match &linked {
            Some(_) => laid.list.objects.iter().filter(|object| object.table.is_some()).count(),
            None => paragraphs.iter().flat_map(|p| &p.controls).filter(|control| matches!(control, Control::Table(_))).count(),
        };
        let address = at.parents.iter().fold(format!("{}/{}", at.para, at.control), |all, e| {
            format!("{all}/{}.{}.{}", e.control_index, e.cell_index, e.cell_para_index)
        });
        let doc = SPLIT_CELL_CURRENT_DOC.with(|doc| doc.get());
        super::BOXES.with_borrow_mut(|boxes| boxes.insert((doc, at.section, address), tables));
        Self::settle_textbox_clip(&mut node, shape_node.bbox);
        // 자라지 않는 연결된 상자는 넘친 표를 상자 끝에서 자른다(한/글 2022 그림 `k3_chain` tbl_split).
        if linked.is_some() && fixed {
            let bottom = (at.bounds.y + at.bounds.height).min(node.bbox.y + node.bbox.height);
            node.bbox.height = (bottom - node.bbox.y).max(0.0);
        }
        shape_node.children.push(node);
        true
    }

    /// 본문이 놓는 개체(쪽·종이 기준이거나 본문 제한을 끔). 글상자 밖에 쪽 좌표로 놓이고 글상자의 줄·높이에 들지 않는다(한/글 2022 실측 2사례). 자리는 옛 길과 같은 함수다.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn paint_escaped(
        &self,
        tree: &mut PageLayoutContext,
        node: &mut RenderNode,
        object: &Control,
        control: usize,
        ctx: &CellContext,
        cx: &ListCx<'_>,
        host: &PieceHost<'_>,
    ) {
        let Some(common) = control_common(object) else { return };
        let size = [common.width, common.height].map(|hu| hwpunit_to_px(hu as i32, self.dpi));
        let Some((x, y)) = self.escaped_origin(common, (size[0], size[1]), (ctx, control), host) else { return super::note("objects") };
        match object {
            Control::Table(table) => {
                let laid = table_spec(table, cx.styles).and_then(|spec| lay_table(cx, table, &spec, None, None, false));
                if let Ok(TableOut::Placed { table: made, .. }) = laid {
                    let para = ctx.path.last().map_or(0, |entry| entry.cell_para_index);
                    self.paint_inner_table(tree, node, table, &made, (x, y), ctx, (para, control), cx.styles, host);
                }
            }
            Control::Picture(picture) => {
                // 자리를 이미 정했으므로 정렬·오프셋을 비운 사본을 그 자리에 맞춰 그린다.
                let mut placed = picture.clone();
                (placed.common.horizontal_offset, placed.common.vertical_offset) = (0, 0);
                (placed.common.horz_align, placed.common.vert_align) = (HorzAlign::Left, VertAlign::Top);
                let area = LayoutRect { x, y, width: 0.0, height: 0.0 };
                self.layout_picture(
                    tree, node, &placed, &area, host.bins, Alignment::Left, Some(host.section), Some(ctx.parent_para_index),
                    Some(control), Some(ctx), cx.styles,
                );
            }
            Control::Shape(shape) => self.paint_boxed_shape(tree, node, shape, (x, y), ctx, control, cx.styles, host),
            _ => super::note("objects"),
        }
    }

    /// 글상자 안의 도형. 글상자에 바로 든 것은 본문 문단과 제 부호에 글상자까지의 경로를, 글상자 안 표의 칸에 든 것은 칸까지의 온 경로를 적는다.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn paint_boxed_shape(
        &self,
        tree: &mut PageLayoutContext,
        node: &mut RenderNode,
        shape: &ShapeObject,
        (x, y): (f64, f64),
        ctx: &CellContext,
        control: usize,
        styles: &ResolvedStyleSet,
        host: &PieceHost<'_>,
    ) {
        if ctx.in_textbox {
            let size = [shape.common().width, shape.common().height].map(|hu| hwpunit_to_px(hu as i32, self.dpi));
            return self.layout_shape_object(
                tree, node, shape, x, y, size[0], size[1], host.section, ctx.parent_para_index, control, styles, host.bins,
                &HashMap::new(), &ctx.path, None, false,
            );
        }
        let Some(cell) = ctx.path.last() else { return };
        let owner = (host.section, ctx.parent_para_index, cell.control_index, cell.cell_index, cell.cell_para_index, control);
        let area = LayoutRect { x, y, width: 0.0, height: 0.0 };
        self.layout_cell_shape_with_parent_path(
            tree, node, shape, &area, y, Alignment::Left, 0, styles, host.bins, false, Some(owner), &ctx.path, Some((x, y)),
        );
    }
}
