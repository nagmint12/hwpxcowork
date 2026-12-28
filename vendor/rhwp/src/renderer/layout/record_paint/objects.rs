//! [hwpx-cowork] 2026-12-24 칸 안에 글자처럼 놓인 그림·도형·묶음·수식·양식(4종).
//!
//! 한/글은 글자처럼 개체를 줄 지을 때 잰 차지 상자로 줄에 앉히고(줄 위끝 + 덧붙임 + 기준선 − 개체의 기준점) 그릴 때는 그 자리를 읽기만
//! 한다. 여기서도 세로 자리는 기록(`ObjectRec::y`)을 읽는다. 가로 자리는 기록에 없으므로 줄 그리기가 글 사이에 폭을 띄우며 적은 차지 상자의
//! 왼쪽 끝을 읽는다. 줄 그리기의 개체 갈래(저장 줄과 본문 흐름으로 자리를 어림한다)는 이 개체들에 듣지 않는다.
//!
//! 마디의 자리는 옛 그리기와 같다: 그림·수식·양식은 제 글줄 마디의 자식, 도형과 개체의 캡션은 글줄 다음의 형제. 글자처럼 표는 `list.rs` 의 `paint_tables` 가 그린다.
use super::super::paragraph_layout::form_color_to_css;
use super::super::*;
use super::list::{to_model_control, PaintList, PaintPara};
use super::{note, PieceHost};
use crate::model::control::{Equation, FormObject};
use crate::model::paragraph::LineSeg;
use crate::model::shape::{Caption, CaptionVertAlign, ShapeObject};
use crate::renderer::composer::build_line::control_marks;
use crate::renderer::list_layout::{Hu, LineRec, ObjectRec, ParaRec};
use crate::renderer::list_layout::AxisInsert;
use crate::renderer::object_alignment::{object_box_any_hu, ObjectBox};

/// 문단의 글자처럼 개체 하나가 든 줄.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(in crate::renderer::layout) struct Seat {
    /// 모델의 부호 차례와, 개체가 든 구성 줄.
    pub control: usize,
    pub line: usize,
    /// 줄 그리기가 띄울 차지 폭. 표는 껍데기가 제 폭을 가지므로 없고, 다른 조각의 개체도 없다(그 줄은 그리지 않는다).
    pub width: Option<Hu>,
    /// [hwpx-cowork] 2026-12-28 줄 그리기는 자리만 적고 몸은 따로 그리는가. 본문에서는 표만 그렇다 — 비율로 적은 그림과 수식은 폭만 이 값이고 그리는 것은 줄이다. 폭이 있다는 것만으로 몸을 맡기면 아무도
    /// 그리지 않는다(한/글 2022 시험지 `x11_rel` 그림_단·줄만, 공개 문서 `task2070` 31쪽의 수식).
    pub apart: bool,
}

/// 문단의 글자처럼 개체마다 든 줄. `own` = 줄을 끊은 축의 문단, `rows` = 구성에 줄 줄 배열(그리지 않는 앞뒤 줄까지). 이 몫의 기록에 개체가 하나도
/// 없으면 비어 있다. 앞 조각이 그린 개체도 든다 — 캐럿이 읽는 글자 번호는 문단 처음부터 개체를 한 칸씩 센다. 모델이 싣지 않은 개체는 뺀다.
pub(super) fn seats(
    own: &Paragraph,
    para: u32,
    rows: &[LineSeg],
    objects: &[ObjectRec],
    inserts: &[AxisInsert],
) -> Vec<Seat> {
    let recorded = |control: usize| {
        objects.iter().find(|o| o.inline && (o.key.para, usize::from(o.key.control)) == (para, control))
    };
    if !objects.iter().any(|object| object.inline && object.key.para == para) {
        return Vec::new();
    }
    let marks = control_marks(own);
    let inline = own.controls.iter().zip(&marks).enumerate().filter(|(_, (control, _))| control.is_treat_as_char_object());
    inline
        .filter_map(|(index, (_, mark))| {
            let object = recorded(index);
            Some(Seat {
                control: to_model_control(inserts, index)?,
                line: rows.iter().rposition(|row| row.text_start <= *mark)?,
                width: object.filter(|object| object.table.is_none()).map(|object| object.w),
                apart: true,
            })
        })
        .collect()
}

impl PaintPara {
    /// 구성은 개체만 든 줄의 높이와 기준선을 개체 크기로 다시 적는다(양식의 바깥 여백이 빠진다). 개체가 든 문단이면 기록의 값으로 돌려놓는다.
    pub(super) fn keep_recorded_rows(&mut self, lines: &[LineRec]) {
        if self.seats.is_empty() {
            return;
        }
        for (line, rec) in self.composed.lines.iter_mut().skip(self.head).zip(lines) {
            (line.line_height, line.baseline_distance, line.line_spacing) = (rec.box_h, rec.baseline, rec.spacing);
        }
    }
}

/// 개체 하나를 그리는 데 드는 것. `x`·`y` = 차지 상자의 왼쪽 위(쪽 px).
struct ObjectAt<'a> {
    x: f64,
    y: f64,
    /// 차지 상자(HU). 양식은 없다.
    frame: Option<ObjectBox>,
    /// 기록의 차지 폭.
    width: Hu,
    /// 기록의 차지 높이 — 글상자는 조판이 글에 맞춰 늘린 값이다.
    height: Hu,
    para: usize,
    control: usize,
    ctx: &'a CellContext,
}

/// 칸 안 도형(글자처럼·떠 있는 것 모두)의 캡션이 적는 주인 — 본문 도형처럼 본문 문단과 그 문단의 부호(바깥 표)만이다. 칸 경로는 주지 않는다: 도형의
/// (부호, 칸 0, 문단) 경로는 **글상자 안 문단**의 주소라, 캡션 줄에 적으면 캡션을 눌러 친 글이 글상자에 들어간다. 그림·수식은 글상자가 없어 그 경로가 곧
/// 캡션 문단이다(`CellContext::picture_caption`).
pub(super) fn shape_caption_owner(host: &PieceHost<'_>, ctx: &CellContext) -> Option<CaptionOwner> {
    let control = ctx.path.first().map(|entry| entry.control_index);
    // [hwpx-cowork] 2026-12-26 글상자 안에서는 맨 바깥 부호가 도형(그 글상자)이라, 도형으로 적으면 바깥 글상자의 캡션으로 읽힌다.
    let kind = if host.boxed.is_some() { CaptionControlKind::Table } else { CaptionControlKind::Shape };
    CaptionOwner::new(Some(host.section), Some(ctx.parent_para_index), control, kind)
}

impl LayoutEngine {
    // ── 줄 그리기가 읽는 것 ───────────────────────────────────────
    /// 기록으로 그리는 문단의 글자처럼 개체마다 (부호 차례, 구성 줄). 기록으로 그리는 중이 아니거나 그런 개체가 없으면 `None`.
    pub(in crate::renderer::layout) fn record_object_lines(&self, ctx: Option<&CellContext>) -> Option<Vec<(usize, usize)>> {
        let (state, body) = (self.record_cell.borrow(), self.body_seats.borrow());
        // 본문 줄은 줄 고리의 계획이 앉힌 것(`body_objects.rs`).
        let seats = if ctx.is_none() { body.as_slice() } else { state.as_ref()?.seats(ctx) };
        (!seats.is_empty()).then(|| seats.iter().map(|seat| (seat.control, seat.line)).collect())
    }

    /// [hwpx-cowork] 2026-12-27 본문 문단의 개체마다 든 줄을 새 길의 계획이 정했는가 — 줄 고리가 앉힌 문단(`body_objects.rs`)이거나 새 길 글자처럼 표와 섞인 문단(`host_rows.rs`).
    pub(in crate::renderer::layout) fn rows_seat_objects(&self, ctx: Option<&CellContext>, para: Option<&Paragraph>) -> bool {
        ctx.is_none() && (!self.body_seats.borrow().is_empty() || para.is_some_and(crate::renderer::list_layout::rows_hold_tables))
    }

    /// 줄 그리기가 그리지 않고 자리만 적을 개체의 차지 폭(px).
    pub(in crate::renderer::layout) fn record_seat(&self, ctx: Option<&CellContext>, control: usize) -> Option<f64> {
        self.seat_width(ctx, control, true)
    }

    /// 조판이 줄에 준 개체의 차지 폭(px). `apart` 면 몸을 따로 그리는 개체만.
    pub(in crate::renderer::layout) fn seat_width(&self, ctx: Option<&CellContext>, control: usize, apart: bool) -> Option<f64> {
        let (state, body) = (self.record_cell.borrow(), self.body_seats.borrow());
        let seats = if ctx.is_none() { body.as_slice() } else { state.as_ref()?.seats(ctx) };
        let seat = seats.iter().find(|seat| seat.control == control && (seat.apart || !apart))?;
        seat.width.map(|width| hwpunit_to_px(width, self.dpi))
    }

    // ── 그리기 ──────────────────────────────────────────────────
    /// 방금 그린 문단 몫(`nodes[from..]`)의 개체들.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn paint_inline_objects(
        &self,
        tree: &mut PageLayoutContext,
        nodes: &mut Vec<RenderNode>,
        from: usize,
        model: &Paragraph,
        rec: &ParaRec,
        made: &PaintPara,
        own: &PaintList<'_>,
        ctx: &CellContext,
        styles: &ResolvedStyleSet,
        host: &PieceHost<'_>,
    ) {
        let mine = |object: &&ObjectRec| object.inline && object.table.is_none() && object.key.para == rec.para;
        if !own.list.objects.iter().any(|object| mine(&object)) {
            return;
        }
        let inserts = crate::renderer::list_layout::axis_inserts(model);
        let (para, section) = (rec.para as usize, host.section);
        for object in own.list.objects.iter().filter(mine) {
            let at = to_model_control(&inserts, usize::from(object.key.control)).and_then(|control| {
                let (x, _) = tree.get_inline_shape_position(section, para, control, Some(ctx))?;
                Some((control, x))
            });
            // 모델이 싣지 않은 개체이거나 줄이 자리를 적지 않았다.
            let Some((control, x)) = at else {
                note("objects");
                continue;
            };
            let drawn = &model.controls[control];
            let at = ObjectAt {
                x,
                y: own.content.1 + hwpunit_to_px(object.y, self.dpi),
                frame: object_box_any_hu(drawn, None, None, styles.flow_options.extend_vert_limit),
                width: object.w,
                height: object.h,
                para,
                control,
                ctx,
            };
            // 옆에 그려 제자리로 옮긴다.
            let mut held = RenderNode::new(0, RenderNodeType::Column(0), BoundingBox::new(x, at.y, 0.0, 0.0));
            let mut origin = (at.x, at.y);
            match drawn {
                Control::Picture(_) => self.paint_picture(tree, &mut held, drawn, &at, styles, host),
                Control::Shape(shape) => origin = self.paint_shape(tree, &mut held, shape, &at, styles, host),
                Control::Equation(equation) => self.paint_equation(tree, &mut held, equation, &at, styles, host),
                Control::Form(form) => self.paint_form(tree, &mut held, form, model, &at, styles, host),
                _ => note("objects"),
            }
            if let Some(ink) = held.children.first().filter(|_| !matches!(drawn, Control::Shape(_))) {
                origin = (ink.bbox.x, ink.bbox.y);
            }
            // 적어 둔 자리는 옛 그리기처럼 그린 몸의 왼쪽 위다(칸 안 누르기와 캐럿이 읽는다).
            tree.set_inline_shape_position(section, para, control, Some(ctx), origin.0, origin.1);
            let index = made.seats.iter().find(|seat| seat.control == control).map(|seat| seat.line);
            let index = index.map(|line| (line + rec.first_seg as usize).saturating_sub(made.head) as u32);
            let line = nodes[from..].iter_mut().find(|node| {
                matches!(&node.node_type, RenderNodeType::TextLine(line) if line.line_index.is_some() && line.line_index == index)
            });
            // 그림의 캡션은 글줄이라 글줄 마디 안에 겹쳐 두지 않고 형제로 둔다. 수식의 캡션에는 주인 표시가 없어 칸의 글줄로 읽히므로 줄 안에 둔다.
            let captions = held.children.iter().position(|node| {
                matches!(&node.node_type, RenderNodeType::TextLine(line) if line.caption_owner.is_some())
            });
            let captions = held.children.split_off(captions.unwrap_or(held.children.len()));
            match line.filter(|_| !matches!(drawn, Control::Shape(_))) {
                // 줄의 자식은 읽는 차례다 — 개체 뒤의 글 앞에 넣는다.
                Some(line) => {
                    let middle = at.x + hwpunit_to_px(object.w, self.dpi) / 2.0;
                    let next = line.children.iter().position(|child| child.bbox.x >= middle).unwrap_or(line.children.len());
                    line.children.splice(next..next, held.children.drain(..));
                }
                None => nodes.append(&mut held.children),
            }
            nodes.extend(captions);
        }
    }

    /// 그림(자르기·회전·캡션·그림 없음 표시까지 칸 그림의 한 함수로). 글자처럼 그림은 저장된 배치와 무관하게 글과 같은 층이다.
    fn paint_picture(
        &self,
        tree: &mut PageLayoutContext,
        held: &mut RenderNode,
        picture: &Control,
        at: &ObjectAt<'_>,
        styles: &ResolvedStyleSet,
        host: &PieceHost<'_>,
    ) {
        let (left, top) = at.frame.map_or((0, 0), |b| (b.margin_left, b.margin_top));
        let origin = (at.x + hwpunit_to_px(left, self.dpi), at.y + hwpunit_to_px(top, self.dpi));
        self.layout_fixed_cell_child(tree, held, picture, origin, host.section, styles, host.outline_numbering_id, host.bins, at.ctx, at.control);
        held.children.iter_mut().for_each(RenderNode::paint_picture_as_letter);
    }

    /// 도형과 묶음. 안의 글은 도형 그리기가 짓는다. 몸의 왼쪽 위를 돌려준다.
    fn paint_shape(
        &self,
        tree: &mut PageLayoutContext,
        held: &mut RenderNode,
        shape: &ShapeObject,
        at: &ObjectAt<'_>,
        styles: &ResolvedStyleSet,
        host: &PieceHost<'_>,
    ) -> (f64, f64) {
        let px = |hu: Hu| hwpunit_to_px(hu, self.dpi);
        let Some(b) = at.frame else { return (at.x, at.y) };
        let x = at.x + px(b.margin_left + b.caption_left + b.shadow_left);
        let y = at.y + px(b.margin_top + b.caption_top + b.shadow_top);
        let mut shape = shape.clone();
        // 글에 맞춰 늘어난 글상자는 조판이 셈한 높이로 그린다(아래로 늘어난다).
        let grown = at.height - b.height;
        if grown != 0 && matches!(shape, ShapeObject::Rectangle(_)) {
            let common = shape.common_mut();
            common.height = (common.height as Hu + grown).max(0) as u32;
        }
        let size = (px(shape.common().width as Hu), px(shape.common().height as Hu));
        let caption = shape_caption_for_layout(&shape);
        let shape = Control::Shape(Box::new(shape));
        self.paint_shape_body(tree, held, &shape, (x, y), at.ctx, at.control, styles, host);
        if let Some(caption) = caption.filter(|c| !c.paragraphs.is_empty()) {
            self.paint_shape_caption(tree, held, &caption, &b, (x, y), size, at, styles, host);
        }
        (x, y)
    }

    /// 칸·글상자 안 도형의 몸(글상자면 그 안의 글까지)을 `origin` 에.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn paint_shape_body(
        &self,
        tree: &mut PageLayoutContext,
        node: &mut RenderNode,
        shape: &Control,
        origin: (f64, f64),
        ctx: &CellContext,
        control: usize,
        styles: &ResolvedStyleSet,
        host: &PieceHost<'_>,
    ) {
        match shape {
            Control::Shape(own) if host.boxed.is_some() => self.paint_boxed_shape(tree, node, own, origin, ctx, control, styles, host),
            _ => self.layout_fixed_cell_child(tree, node, shape, origin, host.section, styles, host.outline_numbering_id, host.bins, ctx, control),
        }
    }

    /// 도형 캡션. 옛 칸 그리기는 이것을 그리지 않았다 — 자리는 본문 도형의 캡션과 같은 규칙이다(차지 상자에 캡션 몫이 들어 있다).
    #[allow(clippy::too_many_arguments)]
    fn paint_shape_caption(
        &self,
        tree: &mut PageLayoutContext,
        held: &mut RenderNode,
        caption: &Caption,
        b: &ObjectBox,
        (x, y): (f64, f64),
        (w, h): (f64, f64),
        at: &ObjectAt<'_>,
        styles: &ResolvedStyleSet,
        host: &PieceHost<'_>,
    ) {
        let px = |hu: Hu| hwpunit_to_px(hu, self.dpi);
        let gap = px(Hu::from(caption.spacing));
        let beside = || {
            let free = (h - self.calculate_caption_height(&Some(caption.clone()), styles)).max(0.0);
            y + match caption.vert_align {
                CaptionVertAlign::Top => 0.0,
                CaptionVertAlign::Center => free / 2.0,
                CaptionVertAlign::Bottom => free,
            }
        };
        let (left, width, top) = match caption.direction {
            CaptionDirection::Top => (x, w, at.y + px(b.margin_top)),
            CaptionDirection::Bottom => (x, w, y + h + px(b.shadow_bottom) + gap),
            CaptionDirection::Left => (at.x + px(b.margin_left), px(caption.width as Hu), beside()),
            CaptionDirection::Right => (x + w + px(b.shadow_right) + gap, px(caption.width as Hu), beside()),
        };
        self.layout_caption(
            tree,
            held,
            caption,
            styles,
            &LayoutRect::default(),
            left,
            width,
            top,
            &mut AutoNumberCounter::new(),
            host.bins,
            None,
            shape_caption_owner(host, at.ctx),
        );
    }

    /// 수식. 마디의 주소는 글줄 안 수식의 약속(바깥 표의 부호와 칸)이다 — 편집기가 칸 안 수식을 그 주소로 찾는다.
    fn paint_equation(
        &self,
        tree: &mut PageLayoutContext,
        held: &mut RenderNode,
        equation: &Equation,
        at: &ObjectAt<'_>,
        styles: &ResolvedStyleSet,
        host: &PieceHost<'_>,
    ) {
        use crate::renderer::equation;
        let (_, _, margin_top, _) = equation::outer_margins_hwp(equation);
        let (caption_top, _) = equation::caption_extra_hwp(equation);
        let y = at.y + hwpunit_to_px(margin_top + caption_top, self.dpi);
        let horizontal = equation::inline_box::horizontal_metrics(equation);
        let width = hwpunit_to_px(horizontal.content_width_hwp, self.dpi);
        let x = horizontal.origin_in_seat(equation, at.x, hwpunit_to_px(at.width, self.dpi), self.dpi);
        let equation::PaintParts { layout_box, color_str, svg_content } = equation::paint_parts(equation, self.dpi);
        let declared = hwpunit_to_px(equation::flow_height_hwp(equation) as i32, self.dpi);
        let height = if declared > 0.0 { declared } else { layout_box.height };
        let owner = at.ctx.path.first();
        held.children.push(RenderNode::new(
            tree.next_id(),
            RenderNodeType::Equation(EquationNode {
                svg_content,
                layout_box,
                color_str,
                color: equation.color,
                script: equation.script.clone(),
                font_size: hwpunit_to_px(equation.font_size as i32, self.dpi),
                section_index: Some(host.section),
                para_index: Some(at.ctx.parent_para_index),
                control_index: owner.map(|entry| entry.control_index),
                cell_index: owner.map(|entry| entry.cell_index),
                cell_para_index: owner.map(|entry| entry.cell_para_index),
                note_ref: None,
            }),
            BoundingBox::new(x, y, width, height),
        ));
        // 캡션의 글은 칸 문단이 아니라 수식 안의 문단이다.
        let caption = CellContext::picture_caption(Some(at.ctx), Some(at.para), at.control);
        self.layout_equation_caption(tree, held, equation, styles, x, width, y, height, host.bins, caption);
    }

    #[allow(clippy::too_many_arguments)]
    fn paint_form(
        &self,
        tree: &mut PageLayoutContext,
        held: &mut RenderNode,
        form: &FormObject,
        model: &Paragraph,
        at: &ObjectAt<'_>,
        styles: &ResolvedStyleSet,
        host: &PieceHost<'_>,
    ) {
        let px = |hu: Hu| hwpunit_to_px(hu, self.dpi);
        let (left, _, top, _) = super::super::paragraph_layout::form_outer_margins_hu(form);
        let place = model.logical_control_positions().get(at.control).copied().unwrap_or(0);
        let shape = model.char_shape_id_at(place).unwrap_or(0);
        let location = |entry: &CellPathEntry| {
            (at.ctx.parent_para_index, entry.control_index, entry.cell_index, entry.cell_para_index)
        };
        held.children.push(RenderNode::new(
            tree.next_id(),
            RenderNodeType::FormObject(FormObjectNode {
                form_type: form.form_type,
                caption: form.caption.clone(),
                text: form.text.clone(),
                display_text: FormObjectNode::form_display_text(form),
                appearance: crate::renderer::form_appearance::FormAppearance::resolve(form, styles, shape, self.dpi),
                fore_color: form_color_to_css(form.fore_color),
                back_color: form_color_to_css(form.back_color),
                value: form.value,
                enabled: form.enabled,
                section_index: host.section,
                para_index: at.para,
                control_index: at.control,
                name: form.name.clone(),
                cell_location: at.ctx.path.first().map(location),
            }),
            BoundingBox::new(at.x + px(left), at.y + px(top), px(form.width as Hu), px(form.height as Hu)),
        ));
    }
}
