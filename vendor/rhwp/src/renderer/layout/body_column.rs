//! [hwpx-cowork] 2026-12-27 본문 단 그리기.
//!
//! 줄과 개체의 세로 자리는 쪽 나눔이 정해 단 기록(`ColumnContent::flow_tops`, 줄 계획, 배치 기록)에 적어 두었다. 여기서는 적힌 자리에 그리기만 한다 — 저장된 세로 자리도,
//! 앞 항목을 그린 끝도 다시 보지 않는다.

use super::paragraph_layout::ParagraphLineRange;
use super::*;
use crate::renderer::float_placement::ParagraphFloatFlow;
use crate::renderer::inline_flow::InlineFlowPlan;
use std::collections::HashMap;

/// 단을 그리는 동안 항목들이 함께 쓰는 값. `starts` = 문단마다 첫 줄 묶음을 그린 자리(쪽 절대 px) — 문단에 기대는 개체의 원점이다.
#[derive(Default)]
struct Painted {
    starts: HashMap<usize, f64>,
}

impl LayoutEngine {
    /// 본문 단 하나를 그린다. 돌려주는 값은 마지막으로 그린 것의 아래끝(각주를 본문 바로 아래에 둘 때 쓴다).
    pub(super) fn build_body_column(
        &self,
        tree: &mut PageLayoutContext,
        paper_images: &mut Vec<RenderNode>,
        column: &ColumnContent,
        ctx: &ColumnItemCtx<'_>,
    ) -> (RenderNode, f64) {
        self.load_column_records(column);
        self.prime_column_layout_env(ctx.layout);
        let mut node = RenderNode::new(tree.next_id(), RenderNodeType::Column(column.column_index), layout_rect_to_bbox(ctx.col_area));
        let mut painted = Painted::default();
        let mut bottom = f64::NAN;
        self.paint_body_shapes(tree, &mut node, paper_images, column, ctx, &painted.starts, true);
        for item in &column.items {
            self.last_item_content_bottom.set(f64::NAN);
            self.last_item_flow_line_bottom.set(f64::NAN);
            let top = item.flow_key().and_then(|key| column.flow_tops.get(&key)).copied().unwrap_or(0.0);
            let y = ctx.col_area.y + top;
            let fixed = self.fixed_cell_tac_object_for_item(item, ctx.paragraphs, column, ctx.col_area);
            let outer = self.fixed_cell_body_placement.replace(fixed.map(|(picture, _)| picture));
            match *item {
                PageItem::FullParagraph { para_index } => self.paint_whole_paragraph(tree, &mut node, &mut painted, ctx, para_index, y),
                PageItem::PartialParagraph { para_index, start_line, end_line } => {
                    self.paint_paragraph_lines(tree, &mut node, &mut painted, ctx, para_index, (start_line, end_line), y);
                }
                PageItem::Table { para_index, control_index } | PageItem::PartialTable { para_index, control_index, .. } => {
                    self.layout_placed_table(tree, &mut node, (para_index, control_index), ctx);
                }
                PageItem::Shape { para_index, control_index } => {
                    // 단 위끝보다 먼저 정한 절대 자리의 개체는 도형 단계에서만 그린다.
                    let own = ctx.paragraph_float_placements.get(&(para_index, control_index));
                    if own.is_none_or(|own| own.flow != ParagraphFloatFlow::AbsolutePageFrame) {
                        self.paint_body_object(tree, &mut node, paper_images, &mut painted.starts, (para_index, control_index), ctx, y);
                    }
                }
                PageItem::EndnoteSeparator { separator_length, margin_above, margin_below, line_type, line_width, color } => {
                    self.layout_endnote_separator_item(tree, &mut node, ctx.col_area, y, separator_length, margin_above, margin_below, line_type, line_width, color);
                }
            }
            self.fixed_cell_body_placement.set(outer);
            let own = self.last_item_content_bottom.get();
            if own.is_finite() {
                bottom = own;
            }
        }
        self.paint_body_shapes(tree, &mut node, paper_images, column, ctx, &painted.starts, false);
        self.render_para_border_groups(tree, ctx.composed, &mut node, ctx.styles, ctx.col_area, ctx.bin_data_content, 0);
        (node, bottom)
    }

    /// 이 단에 통째로 놓인 문단.
    fn paint_whole_paragraph(
        &self,
        tree: &mut PageLayoutContext,
        node: &mut RenderNode,
        painted: &mut Painted,
        ctx: &ColumnItemCtx<'_>,
        para_index: usize,
        y: f64,
    ) {
        let Some(para) = ctx.paragraphs.get(para_index) else { return };
        if let Some(plan) = ctx.inline_flow_plans.get(&para_index) {
            return self.paint_planned_paragraph(tree, node, painted, ctx, para_index, para, plan);
        }
        let comp = ctx.composed.get(para_index);
        let section = ctx.page_content.section_index;
        // 조판이 높이 없이 거둔 빈 문단은 편집용 부호만 남긴다.
        if self.hidden_empty_paras.borrow().contains(&para_index) {
            let y = self.below_record_bands(ctx.page_content, ctx.paragraphs, para_index, ctx.col_area, y); // [hwpx-cowork] 2026-12-25
            if let Some(comp) = comp {
                painted.starts.insert(para_index, y);
                self.layout_hidden_paragraph_marker(tree, node, para, &para.text, comp, ctx.styles, ctx.col_area, y, section, para_index);
            }
            return;
        }
        let numbered = self.apply_paragraph_numbering(comp, para, ctx.styles, ctx.outline_numbering_id);
        painted.starts.insert(para_index, y);
        self.layout_partial_paragraph_with_spacing_before(
            tree,
            node,
            para,
            numbered.as_ref().or(comp),
            ctx.styles,
            ctx.styles.hwp3_variant,
            ctx.col_area,
            y,
            ParagraphLineRange::Whole,
            section,
            para_index,
            ctx.multi_col_width,
            Some(ctx.bin_data_content),
            ctx.wrap_anchors.get(&para_index),
            ctx.float_pushed_line_spacings.get(&para_index).map(|line| line.spacing_before),
            ctx.computed_paragraphs.get(&para_index),
            false,
        );
        // 줄 안에 자리가 있는 각주 번호는 줄과 함께 그려졌다.
        if comp.is_none_or(|comp| comp.footnote_positions.is_empty()) {
            self.add_footnote_superscripts(tree, node, para, ctx.styles);
        }
    }

    /// 여러 단에 나뉜 문단에서 이 단의 줄 `start..end`.
    #[allow(clippy::too_many_arguments)]
    fn paint_paragraph_lines(
        &self,
        tree: &mut PageLayoutContext,
        node: &mut RenderNode,
        painted: &mut Painted,
        ctx: &ColumnItemCtx<'_>,
        para_index: usize,
        (start, end): (usize, usize),
        y: f64,
    ) {
        let Some(para) = ctx.paragraphs.get(para_index) else { return };
        let holds = |plan: &&InlineFlowPlan| plan.line_range == Some((start, end));
        if let Some(plan) = ctx.inline_flow_plans.get(&para_index).filter(holds) {
            return self.paint_planned_paragraph(tree, node, painted, ctx, para_index, para, plan);
        }
        let source = ctx.composed.get(para_index);
        // 글머리표는 이어지는 조각도 제 값을 쓴다. 번호는 첫 조각에서 한 번만 센다.
        let bullet = ctx.styles.para_styles.get(usize::from(para.para_shape_id)).is_some_and(|style| style.head_type == HeadType::Bullet);
        let numbered = (start == 0 || bullet).then(|| self.apply_paragraph_numbering(source, para, ctx.styles, ctx.outline_numbering_id)).flatten();
        // 앞 단에서 이어진 문단에 기대는 개체는 단 위끝에서 잰다.
        painted.starts.entry(para_index).or_insert(if start == 0 { y } else { ctx.col_area.y });
        self.layout_partial_paragraph_with_spacing_before(
            tree,
            node,
            para,
            numbered.as_ref().or(source),
            ctx.styles,
            ctx.styles.hwp3_variant,
            ctx.col_area,
            y,
            ParagraphLineRange::Partial { start, end },
            ctx.page_content.section_index,
            para_index,
            None,
            Some(ctx.bin_data_content),
            ctx.wrap_anchors.get(&para_index),
            ctx.float_pushed_line_spacings.get(&para_index).filter(|_| start == 0).map(|line| line.spacing_before),
            ctx.computed_paragraphs.get(&para_index),
            false,
        );
    }

    /// 줄 고리가 줄과 개체의 자리를 모두 정한 문단.
    #[allow(clippy::too_many_arguments)]
    fn paint_planned_paragraph(
        &self,
        tree: &mut PageLayoutContext,
        node: &mut RenderNode,
        painted: &mut Painted,
        ctx: &ColumnItemCtx<'_>,
        para_index: usize,
        para: &Paragraph,
        plan: &InlineFlowPlan,
    ) {
        self.apply_paragraph_numbering(ctx.composed.get(para_index), para, ctx.styles, ctx.outline_numbering_id);
        painted.starts.insert(para_index, ctx.col_area.y + plan.start);
        self.layout_inline_flow_plan(
            tree,
            node,
            para,
            ctx.styles,
            ctx.col_area,
            ctx.page_content.section_index,
            para_index,
            ctx.bin_data_content,
            ctx.measured_tables,
            plan,
        );
    }

    /// 이 단의 배치 기록을 그리기 상태에 올린다.
    pub(super) fn load_column_records(&self, column: &ColumnContent) {
        *self.page_list_pushed.borrow_mut() = column
            .paragraph_float_placements
            .iter()
            .filter_map(|(key, placement)| match placement.flow {
                ParagraphFloatFlow::PageListPushed { dy } => Some((*key, dy)),
                _ => None,
            })
            .collect();
        // [hwpx-cowork] 2026-11-26 R5A·R6A: 이 단의 배치 기록(쪽 나눔이 쓴 자리)과 그릇 안 쪽 기준 개체의 쪽 판정.
        *self.placement_records.borrow_mut() = column.placement_records.clone();
        *self.nested_page_owners.borrow_mut() = column.nested_page_owners.clone();
    }
}

/// 단마다 폭이 다른 영역의 단 폭(HU). 폭이 같으면(차이 1,000HU 이하) 없다.
pub(super) fn uneven_column_width_hu(zone: &PageLayoutInfo, column: &LayoutRect, dpi: f64) -> Option<i32> {
    let hu = |px: f64| (px / dpi * 7200.0).round() as i32;
    let widths = zone.column_areas.iter().map(|area| area.width);
    let (widest, narrowest) = (widths.clone().fold(0.0f64, f64::max), widths.fold(f64::MAX, f64::min));
    (zone.column_areas.len() > 1 && hu(widest - narrowest) > 1000).then(|| hu(column.width))
}
