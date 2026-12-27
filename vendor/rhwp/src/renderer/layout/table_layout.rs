//! 표 레이아웃 (layout_table + 셀 높이/줄범위 계산)

// [hwpx-cowork] 2026-11-28: 칸 안 개체 띠 메서드는 N2 파일로 옮김(결과 그대로).
mod cell_object_band;
// [hwpx-cowork] 2026-11-28 N1 K10b: 칸 조각 세로 정렬 옮김·사용 높이 셈.
pub(crate) mod cell_piece_shift;
mod declared_first_frame;
mod plain_cell_flow;
// [hwpx-cowork] 2026-11-09 K4: 첫 저장 조각 행 프레임(`stored_plain_opening_row_frame`)도 같은 흡수 상한을 쓴다.
mod stored_ordinary_row_frame;

use super::super::composer::ComposedParagraph;
use super::super::page_layout::LayoutRect;

use super::super::render_tree::*;
use super::super::style_resolver::{ResolvedBorderStyle, ResolvedStyleSet};
use crate::model::bin_data::BinDataContent;
use crate::model::control::Control;
use crate::model::paragraph::Paragraph;
use crate::model::style::{Alignment, BorderLine, CenterLine};
use crate::model::table::TablePageBreak;
use crate::renderer::float_placement::{
    original_hwpx_column_rowbreak_equal_outer_margin_hu, signed_hwpunit,
    topbottom_float_outer_margin_left_hu, topbottom_flow_vertical_offset_hu,
};

const ROWBREAK_OBJECT_BOTTOM_BLEED_TOLERANCE_PX: f64 = 64.0;

/// Paint-only extent of the character border owned by an object row.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct TableCharBorder {
    fill_id: u16,
    before: f64,
    after: f64,
}


/// [hwpx-cowork] 2026-11-26 R7C: 위·아래 캡션의 가로 띠(x, 폭 — px). fullSz(모델 `include_margin`)면
/// 개체 차지 상자 폭(표 + 좌우 바깥 여백)이고 x 는 왼쪽 바깥 여백만큼 앞 — 캡션 자리는 차지 상자(`occupied_box`) 안에서 정한다.
/// 한/글 2022 tacobj2-caption-width ㄷ(표 30000 + 여백 3000×2, fullSz 1): 캡션 줄 폭 36000, x = 표 x − 3000
/// — 종전 엔진 폭 30000·x +3004). 줄 나눔 폭은 이미 같은 규칙(`document.rs` 캡션 합성).
/// 나눈 표의 첫·끝 조각(`table_partial.rs`)도 같은 띠를 쓴다.
pub(crate) fn top_bottom_caption_band(
    table: &crate::model::table::Table,
    caption: &crate::model::shape::Caption,
    table_x: f64,
    table_width: f64,
    dpi: f64,
) -> (f64, f64) {
    if !caption.include_margin {
        return (table_x, table_width);
    }
    let left = hwpunit_to_px(i32::from(table.outer_margin_left).max(0), dpi);
    let right = hwpunit_to_px(i32::from(table.outer_margin_right).max(0), dpi);
    (table_x - left, table_width + left + right)
}

/// [#6697] 칸 안 **문단 기준 자리차지** 중첩 표가 호스트 문단 상단에서 내려앉는 몫.
///
/// 본문 경로는 이 오프셋을 앵커 y 에 더하는데(`#6104`) 셀 경로는 한 번도 읽지 않아
/// 표가 호스트 줄과 같은 y 에 놓였다(80550 30쪽: 지시 +40.8px, rhwp 0 — 한/글이
/// 31쪽으로 넘기는 표를 30쪽 바닥에 밀어 넣는다).
///
/// ⚠ `vertical_offset` 은 `u32` 에 담긴 **부호 있는** 값이다(`4294944683` = −22613HU).
/// `signed_hwpunit` 없이 `> 0` 을 보면 음수가 통과해 표가 위로 튄다(3184241 −301.5px).
///
/// ⚠ 범위는 텍스트를 밀어내는 **어울림**(`TopAndBottom`·`Square`) 로 한정한다. 두
/// wrap 모두 문단 기준 `vertOffset` 을 따르는데, 셀 안 제목 줄이 어울림 표를 안으면
/// (`#6697` 이 그 제목 줄을 그리기 시작한 뒤) `Square` 표만 오프셋이 빠져 표가 제목
/// 줄과 같은 y 에 겹친다. 글 앞/뒤 overlay(`InFrontOfText`·`BehindText`) 표는 세로
/// 배치 계약이 따로 있어 제외한다 — 그쪽까지 먹이면 편람 1×1 안내 상자가 본문 글자
/// 위로 내려앉는다(`text_overlap` 18 → 22).
#[doc(hidden)]
pub fn para_relative_float_table_lead(table: &crate::model::table::Table, dpi: f64) -> f64 {
    if table.common.treat_as_char
        || !matches!(table.common.vert_rel_to, VertRelTo::Para)
        || !matches!(
            table.layout_text_wrap(), // [hwpx-cowork] 2026-11-04 표 TIGHT/THROUGH = SQUARE
            TextWrap::TopAndBottom | TextWrap::Square
        )
    {
        return 0.0;
    }
    let offset = signed_hwpunit(table.common.vertical_offset);
    if offset <= 0 {
        return 0.0;
    }
    hwpunit_to_px(offset, dpi)
}

use super::super::{hwpunit_to_px, ShapeStyle};
use super::border_rendering::create_border_line_nodes;
use super::utils::find_bin_data_bytes;
use super::{CellContext, LayoutEngine};

// 표 수평 정렬: model::shape 타입 사용
use crate::model::shape::{
    Caption, CaptionDirection, CommonObjAttr, HorzAlign, HorzRelTo, TextWrap, VertRelTo,
};





fn caption_flow_extra(caption: &Option<Caption>, caption_height: f64, caption_spacing: f64) -> f64 {
    let is_lr_caption = caption.as_ref().is_some_and(|cap| {
        matches!(
            cap.direction,
            CaptionDirection::Left | CaptionDirection::Right
        )
    });
    if is_lr_caption || caption_height <= 0.0 {
        0.0
    } else {
        caption_height + caption_spacing
    }
}

fn render_cell_box_borders(
    tree: &mut PageLayoutContext,
    bs: &ResolvedBorderStyle,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
) -> Vec<RenderNode> {
    let mut nodes = Vec::new();
    nodes.extend(create_border_line_nodes(
        tree,
        &bs.borders[2],
        x,
        y,
        x + w,
        y,
    ));
    nodes.extend(create_border_line_nodes(
        tree,
        &bs.borders[3],
        x,
        y + h,
        x + w,
        y + h,
    ));
    nodes.extend(create_border_line_nodes(
        tree,
        &bs.borders[0],
        x,
        y,
        x,
        y + h,
    ));
    nodes.extend(create_border_line_nodes(
        tree,
        &bs.borders[1],
        x + w,
        y,
        x + w,
        y + h,
    ));
    nodes
}

/// 셀 간격이 있으면 표 외곽과 칸 외곽은 서로 다른 네 변이다.
/// 칸·cellzone의 선을 표 스타일로 대체하지 않고 표 자신의 프레임을 추가한다.
pub(super) fn render_spaced_table_outer_frame(
    tree: &mut PageLayoutContext,
    table: &crate::model::table::Table,
    styles: &ResolvedStyleSet,
    frame: BoundingBox,
    open_top: bool,
) -> Vec<RenderNode> {
    if table.cell_spacing == 0 {
        return Vec::new();
    }
    let Some(style) = table
        .border_fill_id
        .checked_sub(1)
        .and_then(|index| styles.border_styles.get(usize::from(index)))
    else {
        return Vec::new();
    };
    let mut border = style.clone();
    if open_top {
        border.borders[2].line_type = crate::model::style::BorderLineType::None;
    }
    render_cell_box_borders(tree, &border, frame.x, frame.y, frame.width, frame.height)
}

pub(crate) fn border_style_has_diagonal(bs: &ResolvedBorderStyle) -> bool {
    let slash_bits = (bs.diagonal_attr >> 2) & 0x07;
    let backslash_bits = (bs.diagonal_attr >> 5) & 0x07;
    (slash_bits != 0 || backslash_bits != 0 || bs.center_line != CenterLine::None)
        && bs.diagonal.diagonal_type != 0
}


impl LayoutEngine {
    /// [hwpx-cowork] 2026-12-02 개체를 아는 판 — 개체 높이 = 차지 상자 기록(위/아래 캡션 포함, `object_flow_box_height_px`).
    /// 측정 `HeightMeasurer::non_inline_control_flow_height` 와 같은 값이다(K11b 가 측정만 바꿔 그리기 띠가 캡션을 빼던 것).
    /// 개체를 모르는 옛 판(`non_inline_control_flow_height`)은 표 조각 자르기(`typeset/table/piece/cut.rs`) 같은 곳에 남아 있다.
    pub(crate) fn non_inline_control_flow_height_of(
        &self,
        control: &Control,
        common: &CommonObjAttr,
    ) -> f64 {
        let object_height =
            crate::renderer::object_alignment::object_flow_box_height_px(control, common, self.dpi);
        self.non_inline_flow_height_with(common, object_height)
    }

    fn non_inline_flow_height_with(&self, common: &CommonObjAttr, object_height: f64) -> f64 {
        if common.treat_as_char || !matches!(common.text_wrap, TextWrap::TopAndBottom) {
            return 0.0;
        }
        // [hwpx-cowork] 그릇(칸) 안 쪽·종이 기준 개체는 그릇을 벗어나 쪽 좌표에 놓이고 칸 글 흐름을
        // 밀지 않는다(한/글 2022 회귀 시험 cell·splitCell v-PAGE/v-PAPER: 앵커·뒤 문단 저장 줄이
        // 개체 높이만큼 밀리지 않는다). 이 함수는 칸·글상자 내용의 흐름 높이에만 쓰인다.
        if crate::renderer::float_placement::nested_float_escapes_to_page(common) {
            return 0.0;
        }
        if matches!(common.vert_rel_to, VertRelTo::Para) {
            if common.flow_with_text {
                hwpunit_to_px(topbottom_flow_vertical_offset_hu(common), self.dpi) + object_height
            } else {
                0.0
            }
        } else {
            object_height
        }
    }

    /// A stored object row owns its character border and adjacent spaces.
    /// Visible text on another row is irrelevant; mixed visible text/object
    /// rows remain with their line owner and are not decorated a second time.
    pub(super) fn standalone_table_char_border_fill(
        para: Option<&Paragraph>,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> TableCharBorder {
        let Some(para) = para else {
            return TableCharBorder::default();
        };
        if !table.common.treat_as_char
            || para
                .controls
                .iter()
                .filter(|c| {
                    matches!(
                        c,
                        Control::Table(_)
                            | Control::Picture(_)
                            | Control::Shape(_)
                            | Control::Equation(_)
                    )
                })
                .count()
                != 1
        {
            return TableCharBorder::default();
        }
        let Some(ci) = para
            .controls
            .iter()
            .position(|c| matches!(c, Control::Table(_)))
        else {
            return TableCharBorder::default();
        };
        // The object owns the style at its raw control slot. The next visible
        // character can start a different run after the eight-unit control.
        let char_id = para.control_utf16_positions().get(ci).and_then(|raw| {
            para.char_shapes
                .iter()
                .rev()
                .find(|shape| shape.start_pos <= *raw)
                .or_else(|| para.char_shapes.first())
                .map(|shape| shape.char_shape_id)
        });
        let fill_id = char_id
            .and_then(|id| styles.char_styles.get(id as usize))
            .filter(|style| {
                style.border_fill_id > 0
                    && styles
                        .border_styles
                        .get(usize::from(style.border_fill_id) - 1)
                        .is_some_and(|border| {
                            border.borders.iter().any(|edge| {
                                edge.line_type != crate::model::style::BorderLineType::None
                            })
                        })
            })
            .map_or(0, |style| style.border_fill_id);
        if fill_id == 0 {
            return TableCharBorder::default();
        }
        let mut border = TableCharBorder {
            fill_id,
            ..Default::default()
        };
        // The stored/composed row owns the decoration. Text on another row of
        // the same paragraph must not suppress the table's character border.
        let composed = crate::renderer::composer::compose_paragraph_in_context(para, styles);
        let Some(line) =
            super::control_line_seg_index(para, ci).and_then(|line| composed.lines.get(line))
        else {
            // No saved row: preserve the standalone-object contract. A raw
            // control or U+FFFC is an object marker, not visible paragraph text.
            return if para
                .text
                .chars()
                .all(|ch| ch <= '\u{001f}' || ch == '\u{fffc}' || ch.is_whitespace())
            {
                border
            } else {
                TableCharBorder::default()
            };
        };
        if line
            .runs
            .iter()
            .flat_map(|run| run.text.chars())
            .any(|ch| ch > '\u{001f}' && ch != '\u{fffc}' && !ch.is_whitespace())
        {
            // Mixed visible text/object rows are painted by their line owner.
            return TableCharBorder::default();
        }
        let position = para.control_text_positions()[ci];
        let mut index = line.char_start;
        let mut before = Vec::new();
        let mut after = Vec::new();
        for run in &line.runs {
            let matching_border = styles
                .char_styles
                .get(run.char_style_id as usize)
                .is_some_and(|style| style.border_fill_id == fill_id);
            for ch in run.text.chars() {
                if ch != '\u{fffc}' && ch > '\u{001f}' {
                    let width = (matching_border && ch == ' ').then(|| {
                        super::estimate_text_width_unrounded(" ", &run.text_style(styles))
                    });
                    if index < position {
                        before.push(width);
                    } else {
                        after.push(width);
                    }
                }
                index += 1;
            }
        }
        // A differently decorated space breaks the run; do not bridge it to
        // a later space just because that later run has the same border ID.
        border.before = before.into_iter().rev().map_while(|width| width).sum();
        border.after = after.into_iter().map_while(|width| width).sum();
        border
    }

    fn paint_standalone_table_char_border(
        &self,
        tree: &mut PageLayoutContext,
        node: &mut RenderNode,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        border: TableCharBorder,
        bounds: BoundingBox,
    ) {
        let Some(style) = styles.border_styles.get(usize::from(border.fill_id) - 1) else {
            return;
        };
        // Hancom 2020 independent PDFs: vertical character-decoration margins
        // have a 2.5 mm floor (708 HWPUNIT). 700/800 HU and one/both-side
        // 1000/2000 HU controls distinguish this from a fixed bottom offset.
        // See tests/fixtures/pr7200_hancom_recomposed/README.md. This is a paint
        // contract, not the physical outer margin used by table layout.
        const MIN_DECORATION_MARGIN_HU: i32 = 708;
        let top = i32::from(table.outer_margin_top);
        let bottom = i32::from(table.outer_margin_bottom);
        let y = bounds.y - hwpunit_to_px(top, self.dpi);
        let height = bounds.height
            + hwpunit_to_px(
                top.max(MIN_DECORATION_MARGIN_HU) + bottom.max(MIN_DECORATION_MARGIN_HU),
                self.dpi,
            );
        let x = bounds.x - border.before;
        let right = bounds.x + bounds.width + border.after;
        for (index, x1, y1, x2, y2) in [
            (0, x, y, x, y + height),
            (1, right, y, right, y + height),
            (2, x, y, right, y),
            (3, x, y + height, right, y + height),
        ] {
            node.children
                .extend(super::border_rendering::create_border_line_nodes(
                    tree,
                    &style.borders[index],
                    x1,
                    y1,
                    x2,
                    y2,
                ));
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn layout_table(
        &self,
        tree: &mut PageLayoutContext,
        col_node: &mut RenderNode,
        table: &crate::model::table::Table,
        section_index: usize,
        styles: &ResolvedStyleSet,
        outline_numbering_id: u16,
        col_area: &LayoutRect,
        y_start: f64,
        bin_data_content: &[BinDataContent],
        depth: usize,
        table_meta: Option<(usize, usize)>,
        host_alignment: Alignment,
        enclosing_cell_ctx: Option<CellContext>,
        host_margin_left: f64,
        host_margin_right: f64,
        inline_x_override: Option<f64>,
        para_y: Option<f64>,
        outer_host_stored_vpos_hu: Option<i32>,
        allow_para_top_bleed: bool,
        physical_outer_box_paint_inset_px: f64,
        resolved_table_origin: Option<(Option<f64>, f64)>,
        host_char_border_fill_id: TableCharBorder,
    ) -> f64 {
        // [hwpx-cowork] 2026-12-27 칸 안 글자처럼 표는 그 칸의 목록이 이미 그렸다 — 줄 그리기에는 속을 비운 껍데기만 와서 자리만 차지한다(`record_paint/list.rs shell_inline_tables`).
        if table.cells.is_empty() {
            return if depth > 0 { hwpunit_to_px(signed_hwpunit(table.common.height), self.dpi) } else { y_start };
        }
        // [hwpx-cowork] 2026-12-23 새 길로 짠 본문 글자처럼 표는 그 기록을 그대로 그린다. 본문 단을 그리는 중이 아니거나 옛 길이면 상태도 마디 번호도
        // 건드리지 않고 아래로 간다.
        if let Some(at) = table_meta.filter(|_| depth == 0 && enclosing_cell_ctx.is_none()) {
            let decorate = |tree: &mut PageLayoutContext, node: &mut RenderNode, bounds: BoundingBox| {
                self.paint_standalone_table_char_border(tree, node, table, styles, host_char_border_fill_id, bounds);
            };
            let host = super::record_paint::PieceHost {
                boxed: None,
                anchor: Some((*col_area, para_y.unwrap_or(y_start))),
                section: section_index,
                at: Some(at),
                cell_ctx: None,
                styles,
                bins: bin_data_content,
                outline_numbering_id,
                body_top: self.is_body_flow_col_area(col_area).then_some(col_area.y),
                decorate: (host_char_border_fill_id.fill_id > 0).then_some(&decorate),
            };
            let place = super::record_paint::WholeAt {
                area: col_area,
                y: y_start,
                inline_x: inline_x_override,
                resolved: resolved_table_origin,
                align: host_alignment,
                host_margins: (host_margin_left, host_margin_right),
            };
            if let Some(bottom) = self.paint_body_table(tree, col_node, table, &host, &place) {
                return bottom;
            }
        }
        // [hwpx-cowork] 2026-12-27 본문 표의 기록이 없는 표도 새 길로 짜서 그린다. 자리는 그 목록이 정해 준 그대로다.
        let decorate = |tree: &mut PageLayoutContext, node: &mut RenderNode, bounds: BoundingBox| {
            self.paint_standalone_table_char_border(tree, node, table, styles, host_char_border_fill_id, bounds);
        };
        let host = super::record_paint::PieceHost {
            boxed: None,
            anchor: (depth == 0).then_some((*col_area, para_y.unwrap_or(y_start))),
            section: section_index,
            at: table_meta,
            cell_ctx: enclosing_cell_ctx.clone(),
            styles,
            bins: bin_data_content,
            outline_numbering_id,
            body_top: (depth == 0 && self.is_body_flow_col_area(col_area)).then_some(col_area.y),
            decorate: (host_char_border_fill_id.fill_id > 0).then_some(&decorate),
        };
        let place = super::record_paint::OwnAt {
            area: col_area,
            y: y_start,
            depth,
            align: host_alignment,
            host_margins: (host_margin_left, host_margin_right),
            inline_x: inline_x_override,
            para_y,
            stored_anchor: outer_host_stored_vpos_hu,
            top_bleed: allow_para_top_bleed,
            inset: physical_outer_box_paint_inset_px,
            resolved: resolved_table_origin,
        };
        self.paint_own_table(tree, col_node, table, &host, &place)
    }

    /// 셀 배경 렌더링 (fill_color + pattern + gradient)
    pub(crate) fn render_cell_background(
        &self,
        tree: &mut PageLayoutContext,
        cell_node: &mut RenderNode,
        border_style: Option<&crate::renderer::style_resolver::ResolvedBorderStyle>,
        cell_x: f64,
        cell_y: f64,
        cell_w: f64,
        cell_h: f64,
        bin_data_content: &[BinDataContent],
    ) {
        cell_node.children.extend(
            Self::border_fill_background_nodes(
                tree,
                border_style,
                BoundingBox::new(cell_x, cell_y, cell_w, cell_h),
                bin_data_content,
            )
            .into_iter()
            .map(|mut background| {
                background.table_background_paint = true;
                background
            }),
        );
    }

    /// [hwpx-cowork] 2026-11-24 표의 왼/오른 캡션이 가로로 차지하는 폭(캡션 폭 + 간격, px). 위/아래 캡션은 0.
    fn side_caption_extra_px(&self, table: &crate::model::table::Table) -> f64 {
        hwpunit_to_px(
            crate::renderer::composer::tac_caption_extra_width_hu(table.caption.as_ref()),
            self.dpi,
        )
    }

    pub(crate) fn compute_table_x_position(
        &self,
        table: &crate::model::table::Table,
        table_width: f64,
        col_area: &LayoutRect,
        depth: usize,
        host_alignment: Alignment,
        host_margin_left: f64,
        host_margin_right: f64,
        inline_x_override: Option<f64>,
        topbottom_outer_margin_already_applied: bool,
        paper_width: Option<f64>,
    ) -> f64 {
        if let Some(ix) = inline_x_override {
            // inline_x_override: 外部(テキストフロー)で既に正しい位置が計算済み
            // TAC表のh_offsetはテキストフロー位置には不要 (非TAC表のみ加算)
            if table.common.treat_as_char {
                ix
            } else {
                let h_offset = hwpunit_to_px(table.common.horizontal_offset as i32, self.dpi);
                ix + h_offset
            }
        } else if depth == 0 && table.common.treat_as_char {
            // 글자처럼 취급(treat_as_char)
            // TAC 표의 위치는 텍스트 플로우에 의해 결정되므로 h_offset 미적용
            let ref_x = col_area.x + host_margin_left;
            let ref_w = col_area.width - host_margin_left - host_margin_right;
            // [hwpx-cowork] 2026-11-24 왼/오른 캡션이 있으면 표 + 간격 + 캡션 상자 전체를 정렬한다(한/글 2022 —
            // `composer::tac_caption_extra_width_hu`). 왼 캡션의 표 이동(캡션 폭 + 간격)은 호출자가 더한다.
            let box_width = table_width + self.side_caption_extra_px(table);
            match host_alignment {
                Alignment::Center | Alignment::Distribute => {
                    ref_x + (ref_w - box_width).max(0.0) / 2.0
                }
                Alignment::Right => ref_x + (ref_w - box_width).max(0.0),
                _ => ref_x,
            }
        } else if depth == 0 {
            // 표 자체 위치 속성
            let horz_rel_to = table.common.horz_rel_to;
            let horz_align = crate::renderer::float_placement::effective_table_horz_align(table.common.horz_align);
            let h_offset = hwpunit_to_px(table.common.horizontal_offset as i32, self.dpi);
            let (ref_x, ref_w) = match horz_rel_to {
                HorzRelTo::Paper => {
                    let paper_w = paper_width.unwrap_or({
                        // fallback: col_area 기반 추정 (paper_width 미전달 시)
                        if table_width > col_area.width {
                            col_area.x * 2.0 + table_width
                        } else {
                            col_area.x * 2.0 + col_area.width
                        }
                    });
                    // 용지/쪽 기준 글앞·글뒤 표도 오프셋은 바깥여백 상자의
                    // 원점이다. 측정의 horizontal_range와 같은 여백을 한 번
                    // 소비하고, 표 자체의 저장 폭과 세로 절대 배치는 보존한다.
                    let om_l =
                        crate::renderer::float_placement::overlay_table_outer_margin_left_hu(table)
                            .filter(|_| !topbottom_outer_margin_already_applied)
                            .map(|hu| hwpunit_to_px(hu, self.dpi))
                            .unwrap_or(0.0);
                    (om_l, paper_w - om_l)
                }
                HorzRelTo::Page => {
                    // Task #347: 본문 영역(body_area) 기준. 미설정 시 col_area 폴백.
                    let body = self.current_body_area.get();
                    let (ref_x, ref_w) = if body.2 > 0.0 {
                        (body.0, body.2)
                    } else {
                        (col_area.x, col_area.width)
                    };
                    let om_l =
                        crate::renderer::float_placement::overlay_table_outer_margin_left_hu(table)
                            .filter(|_| !topbottom_outer_margin_already_applied)
                            .map(|hu| hwpunit_to_px(hu, self.dpi))
                            .unwrap_or(0.0);
                    (ref_x + om_l, ref_w - om_l)
                }
                HorzRelTo::Para => {
                    // [#7063] 왼쪽 정렬 자리차지 표의 저장 `horzOffset` 은 **바깥
                    // 여백 상자**의 왼끝을 가리킨다 — 표 자신의 왼끝은 거기서
                    // `outMargin.left` 만큼 안쪽이다. `#6887` 이 어울림(Square) 표
                    // 경로에서 확정한 규칙이고 이 경로만 빠져 있었다.
                    let om_l = if matches!(
                        table.common.text_wrap,
                        TextWrap::Square | TextWrap::BehindText | TextWrap::InFrontOfText
                    ) {
                        crate::renderer::float_placement::para_relative_left_aligned_outer_margin_left_hu(table)
                    } else {
                        topbottom_float_outer_margin_left_hu(table)
                    }
                        .filter(|_| !topbottom_outer_margin_already_applied)
                        .map(|hu| hwpunit_to_px(hu, self.dpi))
                        .unwrap_or(0.0);
                    (
                        col_area.x + host_margin_left + om_l,
                        col_area.width - host_margin_left - om_l,
                    )
                }
                _ => {
                    // [#6378] 원본 HWPX 단 기준 RowBreak 1열 자리차지 표만
                    // outMargin.left 를 싣는다. 같은 문서 HWP 경로는 283HU=
                    // 3.8px 안쪽에 둔다(tac-img-02 1쪽 Table x 79.4 vs 75.6).
                    // HWP5 저장 조판 계약과 연속 block 표(#1133)는 여기서
                    // 더하지 않는다 — 이중 가산·간격 회귀 금지.
                    let om_l = original_hwpx_column_rowbreak_equal_outer_margin_hu(
                        !self.profile.get().hwp5_stored_pagination_layout(),
                        table,
                        // [hwpx-cowork] 2026-12-01: 세로 오프셋은 `vertical_offset_hu` 값(세로 자리 갈래와 같은 판정).
                        crate::renderer::object_alignment::vertical_offset_hu(&table.common, self.extend_vert_limit.get()),
                    )
                    // [#7063] 단 기준 왼쪽 정렬 자리차지 표도 같은 여백을 받는다 —
                    // 위 `#6378` 술어는 그 부분집합(원본 HWPX·RowBreak·사방 균등)이다.
                    .or_else(|| topbottom_float_outer_margin_left_hu(table))
                    // [hwpx-cowork] 단 기준 왼쪽 정렬 어울림 표도 같은 여백을 받는다.
                    .or_else(|| {
                        crate::renderer::float_placement::square_column_left_outer_margin_left_hu(
                            table,
                        )
                    })
                    .or_else(|| {
                        crate::renderer::float_placement::overlay_table_outer_margin_left_hu(table)
                    })
                    .filter(|_| !topbottom_outer_margin_already_applied)
                    .map(|hu| hwpunit_to_px(hu, self.dpi))
                    .unwrap_or(0.0);
                    (col_area.x + om_l, col_area.width)
                }
            };
            // [hwpx-cowork] 2026-11-24 왼/오른 캡션이 있는 자리차지 표의 가운데·오른쪽 정렬은 표 + 간격 + 캡션
            // 상자 전체를 기준으로 한다 — 한/글 2022 COM 실측(probe_objects_captalign, 단 기준 가운데 21000 표 +
            // 캡션 8503·간격 850): 오른 캡션 표 x 194, 왼 캡션 319px(엔진은 표만 가운데에 두어 256.9·381.6).
            // 왼 캡션의 표 이동(캡션 폭 + 간격)은 호출자가 더한다. 왼쪽 정렬은 같은 식이 종전과 같다.
            // [hwpx-cowork] 2026-11-24 가운데 정렬 자리차지 표(문단·단 기준)도 바깥 여백 두 변을 차지 상자에 넣고, 그 상자의
            // 왼끝에서 왼쪽 여백만큼 들어가 그린다 — 한/글 개체 차지 상자 = 안쪽 크기 + 바깥 여백 4변 + 캡션
            // (한/글 2022 COM 실측 probe_objects_capvalign(단 가운데,
            // 21000 표 + 오른 캡션 8503·간격 850 + 바깥 왼 1700·오른 850): 표 x 200px(여백을 빼면 194.5). 왼쪽·오른쪽 정렬은
            // 위 여백 갈래(`topbottom_float_outer_margin_left_hu`·`_right_hu`)가 이미 같은 상자를 쓴다.
            let center_outer_margins = (!table.common.treat_as_char
                && matches!(table.common.text_wrap, crate::model::shape::TextWrap::TopAndBottom)
                && matches!(
                    horz_rel_to,
                    crate::model::shape::HorzRelTo::Para | crate::model::shape::HorzRelTo::Column
                )
                && matches!(horz_align, crate::model::shape::HorzAlign::Center)
                && !topbottom_outer_margin_already_applied)
                .then(|| {
                    (
                        hwpunit_to_px(i32::from(table.outer_margin_left), self.dpi),
                        hwpunit_to_px(i32::from(table.outer_margin_right), self.dpi),
                    )
                })
                .filter(|(left, right)| *left > 0.0 || *right > 0.0)
                .unwrap_or((0.0, 0.0));
            crate::renderer::object_alignment::aligned_horizontal_origin(
                ref_x,
                ref_w,
                table_width
                    + self.side_caption_extra_px(table)
                    + center_outer_margins.0
                    + center_outer_margins.1,
                horz_align,
                h_offset,
            ) + center_outer_margins.0
                // [hwpx-cowork] 2026-12-08: 오른쪽 정렬 어울림 표는 차지 상자(바깥 여백 포함)의 오른끝을 기준 영역
                // 오른끝에 맞춘다 — 표 = 기준 오른끝 − 바깥 오른 여백 − 폭. 쪽 나눔의 줄 조각 배제(`page_anchored_square_table_exclusion`·
                // `plan_square_table_host`)와 통째 표 계획(`plan.rs resolved_position`)은 이미 이 상자를 쓰고, 나뉜 조각 그리기만 여백을 뺐다.
                // 한/글 2022 실측(여백 283, 원본·재저장 같음): 문단 기준 fl_geom g7-square-tbl-right-split·fl_rel e-para-right-split-f0,
                // 쪽 기준 c-page-right-split-f0 표 x 27237 = 42520 − 283 − 15000(엔진 27518), 종이 기준 c-paper-right-split-f0 35741(엔진 36023).
                // 왼쪽 정렬은 종전 갈래(`square_column_left_outer_margin_left_hu`)가 맞고(283), 가운데 정렬은 재지 않아 그대로 둔다.
                - if !table.common.treat_as_char
                    && table.layout_text_wrap() == TextWrap::Square
                    && matches!(horz_align, crate::model::shape::HorzAlign::Right)
                    && !topbottom_outer_margin_already_applied
                {
                    hwpunit_to_px(i32::from(table.outer_margin_right), self.dpi)
                } else {
                    0.0
                }
        } else {
            // [hwpx-cowork] 칸 안 떠 있는 표는 한/글 실측 규칙 하나로 놓는다 — 문단/단/쪽/종이 기준 ×
            // 왼쪽/가운데/오른쪽 × 오프셋이 배치 방식과 무관하게 같은 식을 따른다
            // (`nested_float_origin_x`). 아래 갈래들(#3308 "좁으면 가운데"·#5787 어울림 양수
            // 오프셋·#6787 자리차지 문단 기준·글 앞/뒤)은 그 규칙의 일부만 옮겨 와서, 단 기준
            // 자리차지 표의 오프셋을 버리고 가운데에 두었다(upstream #8322). 세로 기준이 쪽·종이인
            // 표는 이 규칙 밖이라 종전 갈래를 그대로 쓴다.
            if !table.common.treat_as_char {
                if let Some(frame) = self.nested_float_frame.get() {
                    if let Some(x) = crate::renderer::float_placement::nested_float_origin_x(
                        &table.common,
                        table_width,
                        hwpunit_to_px(table.outer_margin_left as i32, self.dpi),
                        hwpunit_to_px(table.outer_margin_right as i32, self.dpi),
                        &frame,
                        self.dpi,
                    ) {
                        return x;
                    }
                }
            }
            // 중첩 표: outer_margin_left 적용 + host_alignment에 따라 셀 내에서 정렬
            let om_left = hwpunit_to_px(table.outer_margin_left as i32, self.dpi);
            let area_x = col_area.x + om_left;
            let area_w = (col_area.width - om_left).max(0.0);
            // 글 앞/뒤 표는 셀의 텍스트 흐름과 별개인 부동 개체다. 자리차지
            // 표의 가운데 배치 호환 규칙을 적용하면 명시한 LEFT/RIGHT 앵커가
            // 사라진다. 한컴 PDF에서도 문단 기준 LEFT/offset=0은 셀 왼끝이다.
            if !table.common.treat_as_char
                && matches!(
                    table.common.text_wrap,
                    TextWrap::BehindText | TextWrap::InFrontOfText
                )
                && matches!(
                    table.common.horz_rel_to,
                    HorzRelTo::Para | HorzRelTo::Column
                )
            {
                let offset =
                    hwpunit_to_px(signed_hwpunit(table.common.horizontal_offset), self.dpi);
                // [hwpx-cowork] 2026-11-26: 정렬은 자리 식 하나(`aligned_horizontal_origin`).
                return crate::renderer::object_alignment::aligned_horizontal_origin(
                    area_x,
                    area_w,
                    table_width,
                    crate::renderer::float_placement::effective_table_horz_align(table.common.horz_align),
                    offset,
                );
            }
            // 문단/단 기준 자리차지 표의 가로 앵커는 같은 셀 안쪽 영역을 쓴다.
            // 저장 LEFT/offset을 부모 문단 정렬이나 표 폭으로 대체하지 않는다.
            // 넓은 안내문과 좁은 직인 표의 실제 한컴 경계가 이 원점을 공유한다.
            if !table.common.treat_as_char
                && matches!(table.common.text_wrap, TextWrap::TopAndBottom)
                && matches!(
                    table.common.horz_rel_to,
                    HorzRelTo::Para | HorzRelTo::Column
                )
            {
                // Paragraph-relative objects use the paragraph box, not its
                // first-line (possibly hanging) indent or the whole cell box.
                let (area_x, area_w) = if table.common.horz_rel_to == HorzRelTo::Para {
                    (
                        area_x + host_margin_left,
                        (area_w - host_margin_left - host_margin_right).max(0.0),
                    )
                } else {
                    (area_x, area_w)
                };
                let offset =
                    hwpunit_to_px(signed_hwpunit(table.common.horizontal_offset), self.dpi);
                // [hwpx-cowork] 2026-11-26: 정렬은 자리 식 하나(`aligned_horizontal_origin`).
                return crate::renderer::object_alignment::aligned_horizontal_origin(
                    area_x,
                    area_w,
                    table_width,
                    crate::renderer::float_placement::effective_table_horz_align(table.common.horz_align),
                    offset,
                );
            }
            // [#5787] 칸 안 **어울림(SQUARE)** 중첩 표가 양의 horzOffset 을 선언하고
            // 그 자리로 표가 셀 안에 온전히 들어가면 한글은 저장 오프셋을 그대로
            // 쓴다 (2025571 당직근무 일지: 칸 왼끝+안여백+7975HU = 576.19 ↔ 한글
            // 실측 576.17, 0.02px). TopAndBottom의 명시 앵커는 위 공통 경로가
            // 소비한다. 이 분기는 어울림의 기존 셀 내부 수용 계약이다.
            let h_offset = hwpunit_to_px(table.common.horizontal_offset as i32, self.dpi);
            if !table.common.treat_as_char
                && matches!(table.layout_text_wrap(), TextWrap::Square)
                && h_offset >= 0.0
                && matches!(table.common.horz_align, HorzAlign::Left | HorzAlign::Inside)
                && h_offset + table_width <= area_w + 0.5
            {
                return area_x + h_offset;
            }
            // [#3308/#3820] 비-TAC 중첩 표는 저장 폭을 유지하고, 부모 셀보다 좁으면
            // 저장 h_offset(편집기 대화상자 표시값)과 무관하게 셀 안 가운데에 배치한다.
            // 76076 p34의 near-fit 1×1 표도 이 계약을 따른다. 부모 폭으로의 확장은
            // PDF 줄바꿈·조각 높이를 바꾸므로 적용하지 않는다.
            if !table.common.treat_as_char
                && table_width
                    < area_w * crate::renderer::render_normalization::NESTED_STRETCH_MIN_RATIO
            {
                return area_x + (area_w - table_width).max(0.0) / 2.0;
            }
            match host_alignment {
                Alignment::Center | Alignment::Distribute => {
                    area_x + (area_w - table_width).max(0.0) / 2.0
                }
                Alignment::Right => area_x + (area_w - table_width).max(0.0),
                _ => area_x,
            }
        }
    }

    /// 표 세로 위치 결정 (text_wrap + v_offset + 캡션)
    pub(super) fn compute_table_y_position(
        &self,
        table: &crate::model::table::Table,
        table_height: f64,
        y_start: f64,
        col_area: &LayoutRect,
        depth: usize,
        caption_height: f64,
        caption_spacing: f64,
        para_y: Option<f64>,
        // [#6598] 앵커 문단의 저장 흐름 상단(HWPUNIT). `para_y` 가 칼럼 상단으로 들어오는
        // 경로를 이 값으로 바로잡는다.
        stored_anchor_vpos_hu: Option<i32>,
        allow_para_top_bleed: bool,
        // [#6929] 이 단(column)에 아직 아무것도 안 놓였나 — 공동 앵커 형제 쌓임과
        // 앵커 자신의 줄 예약을 가른다.
        column_is_empty: bool,
    ) -> f64 {
        let table_treat_as_char = table.common.treat_as_char;
        let table_text_wrap = if depth == 0 {
            table.common.text_wrap
        } else {
            crate::model::shape::TextWrap::Square
        };

        if depth == 0
            && !table_treat_as_char
            && matches!(
                table_text_wrap,
                crate::model::shape::TextWrap::TopAndBottom
                    | crate::model::shape::TextWrap::BehindText
                    | crate::model::shape::TextWrap::InFrontOfText
            )
        {
            // 자리차지(1) / 글뒤로(2) / 글앞으로(3): v_offset 기반 절대 위치

            // [hwpx-cowork] 2026-12-01: 음수 세로 오프셋은 한/글 규칙(`object_alignment::vertical_offset_hu` — 글자처럼 아님·
            // 문단 기준·본문 제한·호환 extendVertLimitToPageMargins 꺼짐이면 0, N2-size B43 실측)으로 읽는다 — 그림·도형 자리(`shape_layout`)와
            // 같은 판정. 한/글 2022 개체 기록 mwoip342183149 구역 3 표 804(vertOffset −99): 상자 위끝 = 문단 위 + 바깥 위 여백 283.
            let v_offset_hu =
                crate::renderer::float_placement::captioned_table_flow_vertical_offset_hu(table);
            let v_offset_hu = if v_offset_hu < 0 {
                crate::renderer::object_alignment::vertical_offset_hu(&table.common, self.extend_vert_limit.get())
            } else {
                v_offset_hu
            };
            let v_offset = hwpunit_to_px(v_offset_hu, self.dpi);
            // 문단 기준일 때 para_y 사용 (같은 문단의 여러 표가 동일 기준점 공유)
            let anchor_y = para_y.unwrap_or(y_start);
            // bit 13: VertRelTo가 'para'일 때 본문 영역으로 제한

            let page_h_approx = col_area.y * 2.0 + col_area.height;
            let vert_rel_to = table.common.vert_rel_to;
            // [#6598] 문단 기준 표의 저장 흐름 상단. `Some` 이면 아래 `ref_y` 와
            // `om_top_px` 가 같이 그 기준으로 옮겨간다(둘을 따로 켜면 1.9px 어긋난다).
            //
            // ⚠⚠ **입력이 모순인 경우만** 고친다. `para_y` 가 칼럼 상단과 같다는 것은
            // "이 문단이 단의 첫 줄"이라는 뜻인데, 저장 사다리는 그 문단이 더 아래에서
            // 시작한다고 적는다 — 둘 중 `para_y` 가 틀린 것이다.
            //
            // 이 두 조건을 다 요구하지 않고 "저장 vpos 가 para_y 보다 아래"만으로
            // 넓히면 자리차지 표 핀 **57건**이 깨진다(실측). 정상 문서에서는 저장 vpos
            // 가 문단 흐름 위치와 다른 게 오히려 흔하기 때문이다.
            let para_anchor_y = para_y.unwrap_or(y_start);
            let para_anchor_is_column_top = (para_anchor_y - col_area.y).abs() <= 0.5;
            // ⚠ 흐름(`y_start`)이 이미 칼럼 상단을 지났다는 **독립 증거**가 있어야 한다.
            // `y_start` 도 칼럼 상단이면 `para_y` 가 틀렸다고 볼 근거가 없다 — 이월된
            // 표의 빈 host 가 정확히 그 형상이고(#6032: para_y=y_start=col_y,
            // stored 65212=869.5px 는 **앞 쪽 말미** 좌표), 그때 저장 vpos 로 옮기면
            // 그 축의 계약이 깨진다.
            let flow_advanced_past_column_top = y_start > para_anchor_y + 0.5;
            let para_stored_anchor_y =
                if matches!(vert_rel_to, crate::model::shape::VertRelTo::Para)
                    && para_anchor_is_column_top
                    && flow_advanced_past_column_top
                {
                    stored_anchor_vpos_hu
                        .filter(|hu| *hu > 0)
                        .map(|hu| col_area.y + hwpunit_to_px(hu, self.dpi))
                        .filter(|y| *y > para_anchor_y + 0.5)
                        // ⚠⚠ 저장값이 **흐름을 뒷받침**할 때만 쓴다.
                        //
                        // 옳은 사례(2744465)는 저장 138.3 ↔ 흐름 139.9 로 1.6px 안이다 —
                        // `para_y` 만 낡았고 나머지 둘은 같은 곳을 가리킨다. 반대로
                        // `issue6147/156741101_press_release_band.hwpx` 는 저장 492.0 ↔
                        // 흐름 135.8/323.4 로 169~356px 벌어져 있다. 그 저장값은 이
                        // 배치와 무관한 좌표이고, 그걸 기준점으로 삼으면 뒤 내용이
                        // 용지 밖으로 밀려 **off-canvas 10건**이 났다.
                        .filter(|y| (*y - y_start).abs() <= 4.0)
                } else {
                    None
                };
            // Task #297: Page는 본문 영역(body area) 기준, Paper는 용지 전체 기준
            // (HWP 스펙: Page=쪽 본문, Paper=용지 전체). 바탕쪽 문맥에서는
            // col_area = paper_area이므로 두 경로 결과가 동일하여 회귀 없음.
            let (ref_y, ref_h) = match vert_rel_to {
                crate::model::shape::VertRelTo::Page => {
                    // Task #347: 본문 영역(body_area) 기준. 미설정 시 col_area 폴백.
                    let body = self.current_body_area.get();
                    if body.3 > 0.0 {
                        (body.1, body.3)
                    } else {
                        (col_area.y, col_area.height)
                    }
                }
                crate::model::shape::VertRelTo::Para => {
                    // [#6598] 문단 기준 오프셋의 기준점은 **앵커 문단의 흐름 상단**이다.
                    //
                    // 그런데 `para_y` 가 **칼럼 상단**으로 들어오는 경로가 있다
                    // (`2744465` 1쪽: 표는 문단 1 의 컨트롤인데 `para_index=1`,
                    // `y_offset=para_y=108.5=col_area.y`). 그러면 `v_offset` 전체가
                    // 앵커 문단 진행량만큼 위로 뜬다 — 테두리 그림은 제자리인데 그 안
                    // 양식이 통째로 31.3px 올라갔다.
                    //
                    // 저장 사다리가 그 문단의 흐름 상단을 정확히 적고 있다
                    // (`vertpos=2240HU=29.87px`, 108.5+29.87=138.4). 그것을 기준점으로
                    // 쓴다 — 한/글 실측 171.5 ≈ 138.4 + v_offset 31.41 + om_top 1.88.
                    //
                    // ⚠ **아래로만 움직인다.** 저장 vpos 가 현재 앵커보다 위를 가리키면
                    // 종전 경로를 그대로 둔다(되감김·재배치 문서를 건드리지 않는다).
                    let base_y = para_stored_anchor_y.unwrap_or(anchor_y);
                    (base_y, col_area.height - (base_y - col_area.y).max(0.0))
                }
                crate::model::shape::VertRelTo::Paper => {
                    // [#6874] 용지 기준 표의 세로 기준 높이는 **실제 용지 높이**다.
                    // `page_h_approx` 는 상·하 여백이 같다고 가정하는데 코퍼스 10k 의
                    // 48.0%(4,779건)가 그렇지 않다. 어긋난 문서에서는 `Bottom` 정렬이
                    // `ref_y + ref_h - …` 로 그대로 아래로 밀린다 — 위 30mm·아래 20mm
                    // 문서에서 1160.3px 대 실제 1122.5px = +37.8px(#6266 실측).
                    // 가로축은 이미 같은 자리에서 실제 용지 너비를 쓴다(`HorzRelTo::Paper`).
                    //
                    // ⚠ 아래 쪽 맞춤 가드(`pushed + table_height <= page_h_approx`)는
                    // 자리차지·글뒤로·글앞으로 **모든 표**가 타므로 건드리지 않는다.
                    // 이 기준 높이를 실제로 소비하는 `VertRelTo::Paper` 표는 10k 중
                    // 113문서·637개뿐이고, 그중 상≠하 문서는 6건(표 26개)이다.
                    let ph = self.current_page_height.get();
                    (0.0, if ph > 0.0 { ph } else { page_h_approx })
                }
            };
            // Top 캡션: 표 위치를 캡션 높이만큼 아래로 이동
            let caption_top_offset = if let Some(ref cap) = table.caption {
                use crate::model::shape::CaptionDirection;
                if matches!(cap.direction, CaptionDirection::Top) {
                    caption_height
                        + if caption_height > 0.0 {
                            caption_spacing
                        } else {
                            0.0
                        }
                } else {
                    0.0
                }
            } else {
                0.0
            };
            let vert_align = table.common.layout_vert_align();
            // [Task #898] Paper-relative 표는 v_offset 이 외곽 박스 (outer_margin 포함) 기준이므로
            // 가시 표 상단 = v_offset + outer_margin_top. 한컴 PDF (exam_math.hwp 바탕쪽 쪽번호 박스) 정합.
            // [#6598] `Para` 도 저장 기준점으로 옮긴 경우에는 바깥여백 위를 더한다 —
            // 한/글 실측 171.5 = 저장 상단 138.4 + v_offset 31.41 + om_top 1.88.
            // 앞 host 글 조각에서 받은 문단 상단도 바깥 상자의 원점이다.
            // 그 글의 내용 바닥은 push floor이며, 문단 오프셋에 위여백이
            // 들어 있다는 뜻은 아니다. 저장 앵커 재선택 여부와 분리한다.
            let om_top_px = if matches!(vert_rel_to, crate::model::shape::VertRelTo::Paper)
                || para_stored_anchor_y.is_some()
                || (matches!(vert_rel_to, crate::model::shape::VertRelTo::Para)
                    && matches!(
                        table_text_wrap,
                        TextWrap::BehindText | TextWrap::InFrontOfText
                    )) {
                hwpunit_to_px(table.outer_margin_top as i32, self.dpi)
            } else {
                0.0
            };
            let om_bottom_px = if matches!(vert_rel_to, crate::model::shape::VertRelTo::Paper) {
                hwpunit_to_px(table.outer_margin_bottom as i32, self.dpi)
            } else {
                0.0
            };
            let raw_y = if matches!(
                vert_rel_to,
                crate::model::shape::VertRelTo::Page | crate::model::shape::VertRelTo::Paper
            ) {
                // [hwpx-cowork] 2026-11-24 쪽·종이 기준 세로 가운데·아래 정렬은 차지 상자(표 + 바깥 위·아래 여백 + 위/아래
                // 캡션과 간격)를 정렬하고, 표는 그 상자에서 위 여백(+ 위 캡션)만큼 내려 그린다 — 개체 차지 상자 규칙
                // (한/글 2022 COM 실측 probe_objects_capvalign(쪽 가운데
                // 21000×4000 표: 아래 캡션 532px·위 캡션 556px, 쪽 아래 + 위 캡션 표 아래끝 = 본문 아래끝 1009px). 종전에는
                // 표만 정렬하고 위 캡션을 뒤에 더해 가운데는 캡션 절반만큼 아래, 아래 정렬은 본문 밖으로 밀렸다.
                // 그림은 같은 규칙을 이미 쓴다(같은 시험지의 그림 사례 모두 일치). 위 정렬은 종전 식과 같다.
                let caption_bottom_extent = table.caption.as_ref().map_or(0.0, |cap| {
                    if matches!(cap.direction, crate::model::shape::CaptionDirection::Bottom)
                        && caption_height > 0.0
                    {
                        caption_height + caption_spacing
                    } else {
                        0.0
                    }
                });
                let offset = hwpunit_to_px(
                    crate::renderer::float_placement::signed_hwpunit(table.common.vertical_offset),
                    self.dpi,
                );
                let om_t = hwpunit_to_px(i32::from(table.outer_margin_top), self.dpi);
                let om_b = hwpunit_to_px(i32::from(table.outer_margin_bottom), self.dpi);
                match crate::renderer::float_placement::effective_vert_align(vert_rel_to, vert_align) {
                    crate::model::shape::VertAlign::Center => {
                        let occupied =
                            table_height + om_t + om_b + caption_top_offset + caption_bottom_extent;
                        ref_y + (ref_h - occupied) / 2.0 + offset + om_t + caption_top_offset
                    }
                    crate::model::shape::VertAlign::Bottom
                    | crate::model::shape::VertAlign::Outside => {
                        ref_y + ref_h - offset - om_b - caption_bottom_extent - table_height
                    }
                    _ => {
                        crate::renderer::float_placement::absolute_table_vertical_geometry(
                            table,
                            ref_y,
                            ref_h,
                            table_height,
                            self.dpi,
                        )
                        .0 + caption_top_offset
                    }
                }
            } else {
                match crate::renderer::float_placement::effective_vert_align(vert_rel_to, vert_align) {
                    crate::model::shape::VertAlign::Top
                    | crate::model::shape::VertAlign::Inside => {
                        ref_y + v_offset + caption_top_offset + om_top_px
                    }
                    crate::model::shape::VertAlign::Center => {
                        ref_y + (ref_h - table_height) / 2.0 + v_offset + caption_top_offset
                    }
                    crate::model::shape::VertAlign::Bottom
                    | crate::model::shape::VertAlign::Outside => {
                        ref_y + ref_h - table_height - v_offset + caption_top_offset - om_bottom_px
                    }
                }
            };
            // Para 기준 + bit 13: 본문 영역으로 제한
            // 앞선 표/텍스트가 차지한 영역(y_start) 아래로 밀어내고, 본문 영역 내로 클램핑
            // Task #347: TopAndBottom 만 y_start 이하로 밀어냄. 글뒤로(BehindText) /
            // 글앞으로(InFrontOfText) 표는 절대 위치 오버레이이므로 push-down 미적용.
            if matches!(vert_rel_to, crate::model::shape::VertRelTo::Para) {
                let body_top = col_area.y;
                let body_bottom = col_area.y + col_area.height - table_height;
                let declared_height = hwpunit_to_px(table.common.height as i32, self.dpi).max(0.0);
                let allow_rowbreak_object_bottom_bleed =
                    matches!(table.layout_page_break(), TablePageBreak::RowBreak)
                        && !table.common.treat_as_char
                        && table.row_count == 1
                        && table.col_count == 1
                        && table.cells.len() == 1
                        && signed_hwpunit(table.common.vertical_offset) <= 0
                        && declared_height > 0.0
                        && table_height
                            > declared_height + ROWBREAK_OBJECT_BOTTOM_BLEED_TOLERANCE_PX;
                // [#6929] 앵커가 칼럼 맨 위면 push-down 의 기준은 **앵커 자신**이다.
                //
                // `#347` 의 push-down 은 "앞선 표·텍스트 아래로 민다"인데, 앵커 문단이
                // 칼럼 최상단에 있으면 앞선 것이 없다. 그때 `y_start` 가 앵커보다 아래인
                // 것은 **앵커 문단 자신의 줄 예약**뿐이고, 그 아래로 밀면 문단 기준
                // `vert_offset` 이 통째로 무시된다. 실측(`samples/issue6929/148776468_…​.hwp`
                // 1쪽): 본문 상단 94.5 + 저장 `vertOffset` 433 HU(5.77px) = 100.3 인데
                // `y_start` 118.5(= 94.5 + 앵커 줄 24.0)로 밀려, 표 아래끝이 제목 문단을
                // 18.2px 침범했다. 한/글 2020 정본은 100.2 에 그린다.
                //
                // ⚠ **단이 비었을 때만**이다. 한 문단에 자리차지 표가 여럿 달리면
                // (co-anchored) 그 쌓임을 만드는 것이 `y_start` 다 — `#1639` 가 그 순서를,
                // `#1549` 가 "보이는 host 제목 아래로 민다"를 잠그고 있다. 둘 다 이 조건에서
                // 빠진다(앞자는 형제가 이미 놓여 단이 비지 않았고, 뒷자는 제목 줄이 먼저 놓인다).
                let anchor_at_column_top = (anchor_y - col_area.y).abs() <= 0.5;
                let push_floor = if anchor_at_column_top
                    && column_is_empty
                    && matches!(vert_align, crate::model::shape::VertAlign::Top)
                    && v_offset > 0.0
                {
                    anchor_y
                } else {
                    // [#7418] 바로 앞이 이 표의 host 글 조각이면 바닥은 그 글의 **내용 바닥**
                    // 이다. `y_start` 는 host 마지막 줄의 줄간격까지 지난 흐름 y 라, 문단 기준
                    // 오프셋이 그 줄간격 띠 안을 가리키는 표를 띠 아래로 밀었다. 한/글은 띠
                    // 안에 둔다 — 78494 9쪽 pi=90: host 공백 줄 175.9..195.9(줄간격 12px 로
                    // 흐름 207.9), 표 위끝 한/글 199.3 = 문단 상단 175.9 + 오프셋 21.65 + 1.9.
                    // 다른 앞 항목(앞 문단·같은 문단의 앞 표)은 값이 없어 종전대로 `y_start`.
                    self.table_push_floor
                        .get()
                        .filter(|floor| *floor < y_start)
                        .unwrap_or(y_start)
                };
                let pushed =
                    if matches!(table_text_wrap, crate::model::shape::TextWrap::TopAndBottom) {
                        raw_y.max(push_floor)
                    } else {
                        raw_y
                    };
                let min_y = if allow_para_top_bleed && v_offset < 0.0 {
                    body_top + v_offset
                } else {
                    body_top
                } + if matches!(
                    table_text_wrap,
                    TextWrap::BehindText | TextWrap::InFrontOfText
                ) {
                    // 본문 제한도 원점과 같은 바깥 상자 좌표계로 적용한다.
                    // 괘선 상단을 본문 상단에 제한하면 이미 소비한 위여백이 사라진다.
                    om_top_px
                } else {
                    0.0
                };
                // [#4514] 문단 기준 다행 RowBreak overlay(글앞/글뒤) 표는 상향 클램프를
                // 걸지 않는다. 앵커가 쪽 하단 부근이면 body_bottom 클램프가 표를 수백
                // px 위로 끌어올려 선행 표 위에 겹쳐 그렸다(8쪽: 880→491.4, 555.5px
                // 겹침 — 판독 불가). 한컴은 이 표를 쪽 경계에서 행 분할한다. 분할
                // 페인트 전 단계로, 앵커 위치를 보존하고 하단 bleed 는 쪽에서 잘리게
                // 둔다(겹침 해소가 우선). 1×1 장식 래퍼는 종전 클램프 유지.
                let overlay_multirow_rowbreak = matches!(
                    table_text_wrap,
                    crate::model::shape::TextWrap::InFrontOfText
                        | crate::model::shape::TextWrap::BehindText
                ) && table.row_count > 1
                    && matches!(table.layout_page_break(), TablePageBreak::RowBreak);
                if allow_rowbreak_object_bottom_bleed || overlay_multirow_rowbreak {
                    pushed.max(min_y)
                } else {
                    let clamped = pushed.clamp(min_y, body_bottom.max(min_y));
                    if matches!(table_text_wrap, crate::model::shape::TextWrap::TopAndBottom)
                        && matches!(
                            table.common.layout_vert_align(),
                            crate::model::shape::VertAlign::Top
                                | crate::model::shape::VertAlign::Inside
                        )
                        && ((signed_hwpunit(table.common.vertical_offset) == 0
                                && clamped < y_start - 0.5
                                && y_start <= body_bottom + table_height + 0.5
                                && y_start + table_height <= page_h_approx + 0.5))
                    {
                        if std::env::var("RHWP_5699_DBG").is_ok() {
                            eprintln!(
                                "DBG5699_J3 bodybottom-clamp release: clamped={clamped:.1} < y_start={y_start:.1}, keep pushed={:.1}",
                                pushed.max(min_y)
                            );
                        }
                        pushed.max(min_y)
                    } else {
                        clamped
                    }
                }
            } else {
                raw_y
            }
        } else if depth == 0 {
            let v_offset = if table_treat_as_char {
                hwpunit_to_px(table.common.vertical_offset as i32, self.dpi)
            } else {
                0.0
            };
            if let Some(ref caption) = table.caption {
                use crate::model::shape::CaptionDirection;
                if matches!(caption.direction, CaptionDirection::Top) {
                    y_start + caption_height + caption_spacing + v_offset
                } else {
                    y_start + v_offset
                }
            } else {
                y_start + v_offset
            }
        } else {
            // 중첩 표: outer_margin_top 적용
            let om_top = hwpunit_to_px(table.outer_margin_top as i32, self.dpi);
            y_start + om_top
        }
    }

}

#[cfg(test)]
#[path = "../../../tests/cases/stored_negative_spacing.rs"]
mod stored_negative_spacing_tests;

