//! 도형/글상자/그룹 개체 레이아웃

mod affine_line;
mod compound_rectangle;
mod connector_style;
mod curve_geometry;
mod image_fill;
mod line_direction;
mod overlay_textbox;
mod path_stroke_arrows;
mod source_line_frame;
mod textbox_reflow;

use super::super::composer::{
    captioned_shape_height_px, compose_paragraph, reflow_line_segs, shape_caption_for_layout,
    ComposedParagraph, ParagraphBox,
};
use super::super::page_layout::LayoutRect;
use super::super::pagination::PageItem;
use super::super::render_tree::*;
use super::super::style_resolver::ResolvedStyleSet;
use super::super::{
    hwpunit_to_px, px_to_hwpunit, PathCommand, ShapeStyle, TextStyle, HWPUNIT_PER_INCH,
};
use super::paragraph_layout::{
    center_alignment_excludes_trailing_space, trailing_space_width_after_last_inline_object,
};
use super::text_measurement::{
    estimate_text_width, is_cjk_char, is_vertical_rotate_char, resolved_to_text_style,
    vertical_substitute_char,
};
use super::utils::{
    drawing_to_line_style, drawing_to_shape_style, extract_shape_transform, find_bin_data,
    find_bin_data_bytes,
};
use super::LayoutEngine;
use super::{CellContext, CellPathEntry};

/// 묶음의 자식별 글상자 번호를 모든 편집 소비 지점에 같은 원문 순서로 전달한다.
/// 좌표·clip·paint는 변경하지 않는다. 중첩 묶음에서 이미 구분한 자식 번호에는 바깥 오프셋만 더한다.
fn offset_group_textbox_sources(node: &mut RenderNode, depth: usize, offset: usize) {
    fn adjust(ctx: &mut CellContext, depth: usize, offset: usize) {
        if let Some(entry) = ctx.path.get_mut(depth) {
            entry.cell_index += offset;
        }
    }
    if let Some((_, ctx)) = &mut node.textbox_source {
        adjust(ctx, depth, offset);
    }
    let context = match &mut node.node_type {
        RenderNodeType::TextRun(run) => run.cell_context.as_mut(),
        RenderNodeType::Table(table) => table.cell_context.as_mut(),
        RenderNodeType::Image(image) => image.cell_context.as_mut(),
        RenderNodeType::RawSvg(svg) => svg.cell_context.as_mut(),
        RenderNodeType::Placeholder(placeholder) => placeholder.cell_context.as_mut(),
        _ => None,
    };
    if let Some(ctx) = context {
        adjust(ctx, depth, offset);
    }
    if let RenderNodeType::Image(image) = &mut node.node_type {
        if let Some(ctx) = &image.cell_context {
            (
                image.cell_index,
                image.cell_para_index,
                image.outer_table_control_index,
            ) = ctx.last_image_indices();
        }
    }
    for child in &mut node.children {
        offset_group_textbox_sources(child, depth, offset);
    }
}
use crate::model::bin_data::BinDataContent;
use crate::model::control::Control;
use crate::model::paragraph::Paragraph;
use crate::model::shape::{Caption, CommonObjAttr, DrawingObjAttr, ShapeObject, TextBox};
use crate::model::shape::{HorzAlign, HorzRelTo, TextWrap, VertAlign, VertRelTo};
use crate::model::style::{Alignment, FillType};
use crate::renderer::object_alignment::draw_frame::{draw_frame, ShapeDrawFrame};

/// 묶음 자식의 AABB에서 부호 있는 점 좌표 원점과 배율을 복원한다.
/// 음수 축의 원점은 오른쪽/아래쪽 변이다. 상자·텍스트 소속은 이동하지 않고
/// 실제 경로 점에만 대칭을 적용하며 비대각 회전은 기존 affine 경로가 담당한다.
/// [hwpx-cowork] 2026-11-30 K12b: 축 부호는 그리기 틀(`draw_frame`)의 C 대각에서 읽는다.
fn group_point_frame(
    frame: Option<&ShapeDrawFrame>,
    matrix_positioned: bool,
    origin: (f64, f64),
    size: (f64, f64),
    scale: (f64, f64),
) -> (f64, f64, f64, f64) {
    let (neg_x, neg_y) = frame.map_or((false, false), ShapeDrawFrame::axis_negative);
    let flip_x = matrix_positioned && neg_x;
    let flip_y = matrix_positioned && neg_y;
    (
        origin.0 + if flip_x { size.0 } else { 0.0 },
        origin.1 + if flip_y { size.1 } else { 0.0 },
        if flip_x { -scale.0 } else { scale.0 },
        if flip_y { -scale.1 } else { scale.1 },
    )
}

// [hwpx-cowork] 2026-11-04 도형 회전 = renderingInfo 행렬(한/글 2022 실측).
// 한/글은 `rotationInfo@angle` 만 바꾸면 무시하고, 행렬 C = T×R×S 로 그린다. 행렬이 sz 와
// 어긋나면(편집기·생성기 문서) 배율만 다시 맞춘다: K = sz / bbox(C×orgSz 상자).
// 한/글이 저장한 회전 도형은 bbox(C×orgSz 상자) = [0, sz] 라 K = 1 이다.
// [hwpx-cowork] 2026-11-30 구조 정리 K12b: 틀은 그리기 틀 `draw_frame` 하나에서 읽는다 — 그리는 점 = C·p
// (한/글 2022 는 꼭짓점을 그 행렬 하나로만 바꾼다 — 실측 6사본, `911fd28bbc`).
// 종전에는 원본 바이트의 첫 transMatrix 이동 T 를 따로 풀어(`rendering_translation`, 지움) 'T + K·(C·p − T)' 로 그렸다.
// K = 1(한/글 저장본·묶음 자식)이면 T 가 지워져 같은 값이고, K ≠ 1 이면 배율의 고정점을 T 대신 C 상자의 왼쪽 위로 둔다
// (C 상자 자리는 그대로, 크기만 sz 로 — T 를 C 와 따로 더하지 않음).

/// 행렬에 회전·전단 성분이 있는지(그리기 틀에서 읽음).
fn rendering_has_rotation(sa: &crate::model::shape::ShapeComponentAttr) -> bool {
    draw_frame(sa, None).is_some_and(|f| f.has_rotation())
}

/// 회전 도형의 그림 틀: (회전 전 상자 중심 x·y, 폭, 높이 — HU, 개체 원점 기준, 회전각(도), 상하 대칭).
/// `sz` 가 None 이면(묶음 자식) K = 1, 중심은 변환된 상자의 왼쪽 위 기준.
fn rotated_shape_frame(
    sa: &crate::model::shape::ShapeComponentAttr,
    sz: Option<(f64, f64)>,
) -> Option<(f64, f64, f64, f64, f64, bool)> {
    let f = draw_frame(sa, sz)?;
    if !f.has_rotation() || sa.original_width == 0 || sa.original_height == 0 {
        return None;
    }
    let (ow, oh) = f.org_size_hu;
    let [a, b, _, c, d, _] = f.c;
    let (min_x, min_y, bw, bh) = f.bbox_hu;
    let (sz_w, sz_h) = sz.unwrap_or((bw, bh));
    if bw <= 1e-6 || bh <= 1e-6 || sz_w <= 0.0 || sz_h <= 0.0 {
        return None;
    }
    let (kx, ky) = f.k;
    let (la, lb, lc, ld) = (kx * a, kx * b, ky * c, ky * d);
    let sx = la.hypot(lc);
    if sx <= 1e-9 {
        return None;
    }
    let sy = (la * ld - lb * lc) / sx;
    let theta = lc.atan2(la).to_degrees();
    let (mx, my) = f.point(ow / 2.0, oh / 2.0);
    let (cx, cy) = if sz.is_some() {
        (min_x + kx * (mx - min_x), min_y + ky * (my - min_y))
    } else {
        (mx - min_x, my - min_y)
    };
    Some((cx, cy, sx * ow, sy.abs() * oh, theta, sy < 0.0))
}

// [hwpx-cowork] 2026-11-04 선 outlineStyle(한/글 실측 var-sweep d2a): OUTER = 굵기 전체가
// 상자 바깥, INNER = 안쪽, NORMAL = 가운데. 선은 노드 상자 가장자리 가운데에 그려지므로 상자를
// 굵기 절반만큼 늘리거나 줄인다.
fn outline_bbox(d: &DrawingObjAttr, x: f64, y: f64, w: f64, h: f64, dpi: f64) -> BoundingBox {
    let bl = &d.border_line;
    let half = if bl.attr & 0x3F == 0 || bl.width <= 0 {
        0.0
    } else {
        bl.width as f64 * dpi / crate::renderer::HWPUNIT_PER_INCH / 2.0
    };
    let k = match bl.outline_style {
        1 => half,
        2 => -half.min(w / 2.0).min(h / 2.0),
        _ => 0.0,
    };
    BoundingBox::new(x - k, y - k, w + 2.0 * k, h + 2.0 * k)
}

/// 평행 그림자 어긋남(HU). 그림자 종류 1~4 = PARELLEL_LEFTTOP·RIGHTTOP·LEFTBOTTOM·RIGHTBOTTOM.
fn parallel_shadow_offset_hu(d: &DrawingObjAttr) -> Option<(f64, f64)> {
    let (dir_x, dir_y) = match d.shadow_type {
        1 => (-1.0, -1.0),
        2 => (1.0, -1.0),
        3 => (-1.0, 1.0),
        4 => (1.0, 1.0),
        _ => return None,
    };
    Some((
        d.shadow_offset_x as f64 + 600.0 * dir_x,
        d.shadow_offset_y as f64 + 600.0 * dir_y,
    ))
}

/// 묶음 자식 행렬을 묶음 sz 에 맞춘 사본(맞출 것이 없으면 None).
fn fit_group_children_to_size(
    children: &[ShapeObject],
    sz_w: f64,
    sz_h: f64,
) -> Option<Vec<ShapeObject>> {
    // 자식 하나짜리 묶음은 한/글이 맞추지 않는다(probe grp, 회귀 A-3d0a39fd611e).
    if children.len() < 2 || sz_w <= 0.0 || sz_h <= 0.0 {
        return None;
    }
    let (mut min_x, mut min_y, mut max_x, mut max_y) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
    // [hwpx-cowork] 2026-11-30 K12b: 자식마다 그리기 틀의 C×orgSz 상자를 합친다.
    for c in children {
        for (gx, gy) in draw_frame(c.shape_attr(), None)?.corners() {
            min_x = min_x.min(gx);
            max_x = max_x.max(gx);
            min_y = min_y.min(gy);
            max_y = max_y.max(gy);
        }
    }
    let (uw, uh) = (max_x - min_x, max_y - min_y);
    if uw <= 1.0 || uh <= 1.0 {
        return None;
    }
    let (kx, ky) = (sz_w / uw, sz_h / uh);
    let near = |k: f64| (k - 1.0).abs() <= 0.002;
    if near(kx) && near(ky) && min_x.abs() <= 2.0 && min_y.abs() <= 2.0 {
        return None;
    }
    let mut out = children.to_vec();
    for c in out.iter_mut() {
        let sa = c.shape_attr_mut();
        sa.render_sx *= kx;
        sa.render_b *= kx;
        sa.render_tx = kx * (sa.render_tx - min_x);
        sa.render_c *= ky;
        sa.render_sy *= ky;
        sa.render_ty = ky * (sa.render_ty - min_y);
    }
    Some(out)
}

/// 직선: 행렬의 회전이 sz 와 맞을 때만(한/글 저장본) 쓴다. 한/글은 sz 와 어긋난 회전 행렬을
/// 가진 직선을 회전 없이 그리고 다시 저장할 때 rotMatrix 를 단위 행렬로 되돌린다(d2b 실측).
fn line_rotation_matches_size(
    sa: &crate::model::shape::ShapeComponentAttr,
    sz_w: f64,
    sz_h: f64,
) -> bool {
    // [hwpx-cowork] 2026-11-30 K12b: 행렬 상자 폭·높이 = 그리기 틀의 C×orgSz 상자(이동과 무관).
    let Some(f) = draw_frame(sa, None).filter(ShapeDrawFrame::has_rotation) else {
        return true;
    };
    let (_, _, bw, bh) = f.bbox_hu;
    let tol = |a: f64, b: f64| (a - b).abs() <= 0.02 * b.max(1.0) + 30.0;
    tol(bw, sz_w) && tol(bh, sz_h)
}

/// 저장한 화살촉이 있으면 모양·크기·끝점 소유를 그대로 사용한다.
/// 연결선 종류의 기본 화살표는 장식 정보가 전혀 없는 생성 경로에만 적용한다.
fn connector_line_style(
    drawing: &DrawingObjAttr,
    link_type: crate::model::shape::LinkLineType,
) -> super::super::LineStyle {
    use super::super::ArrowStyle;
    let style = drawing_to_line_style(drawing);
    if style.start_arrow == ArrowStyle::None && style.end_arrow == ArrowStyle::None {
        connector_style::with_direction(style, link_type)
    } else {
        style
    }
}

/// 글상자에 공백이 아닌 실제 텍스트가 한 글자라도 있는지.
fn textbox_has_visible_text(text_box: &TextBox) -> bool {
    text_box
        .paragraphs
        .iter()
        .any(|para| para.text.chars().any(|ch| !ch.is_whitespace()))
}

fn textbox_contains_non_tac_picture(text_box: &TextBox) -> bool {
    text_box.paragraphs.iter().any(|para| {
        para.controls
            .iter()
            .any(|control| matches!(control, Control::Picture(pic) if !pic.common.treat_as_char))
    })
}

fn textbox_vpos_origin_hu(common: &CommonObjAttr, matrix_positioned: bool) -> Option<i32> {
    if matrix_positioned || common.treat_as_char {
        return None;
    }
    if !matches!(common.vert_rel_to, VertRelTo::Paper | VertRelTo::Page)
        || !matches!(common.layout_vert_align(), VertAlign::Top | VertAlign::Inside)
    {
        return None;
    }

    let origin = crate::renderer::float_placement::signed_hwpunit(common.vertical_offset);
    // 쪽 오프셋이 상자 자체 높이 안에 있으면 저장 줄 vpos를 쪽 좌표로 단정할 수 없다.
    // 이 경우 첫 줄의 상자 내부 여백을 보존한다. 쪽 좌표가 분명한 오프셋만 재기저화한다.
    (origin > 0 && origin >= common.height as i32).then_some(origin)
}

/// 세로쓰기 글자 하나의 그리기 꼴과 세로 전진.
pub(super) struct VerticalGlyph {
    pub render: char,
    pub rotation: f64,
    pub advance: f64,
    /// 열 가운데 맞춤에 쓰는 글자 가로 폭
    pub width: f64,
    /// 그리기 자리 옮김(전진에는 들지 않음) — 전각 '、' '。' 는 칸의 오른쪽 위 4분면
    pub offset: (f64, f64),
}

fn vglyph(render: char, rotation: f64, advance: f64, width: f64) -> VerticalGlyph {
    VerticalGlyph { render, rotation, advance, width, offset: (0.0, 0.0) }
}

/// [hwpx-cowork] 2026-12-09 C1(lane M: 세로쓰기(글상자·칸) 글자 전진 — 한/글 2022 PDF 실측
/// (fl_heur2 c1-tb-*·c1-cell-*, 11pt 자간 −3%):
/// - 한글·한자(서 있는 전각): 전진 = 글자 크기 + 자간(1068 HU — 종전 1em 1100 은 자간을 빠뜨림).
/// - ',' '.' 는 한/글이 전각 '、' '。' 로 바꿔 세워 그리고 전각 칸 하나를 쓴다(종전: 눕힌 반 칸).
/// - VERTICAL(1)의 영문·숫자·'!' 와 두 방향 모두의 '(' ')' 는 90° 눕혀 그리고 전진 = 가로쓰기 전진폭(글자마다 다름 — 'B'→'C' 684,
///   숫자 612 HU; 종전 0.5em 550). 괄호는 세로꼴로 바꾸지 않고 원래 글자를 눕힌다.
/// - VERTICALALL(2)의 영문·숫자는 세워 전각 칸(글자 크기 + 자간, 1068 HU)을 쓴다(종전: 글상자는 눕힌 반 칸).
/// 실측하지 않은 그 밖의 기호(대시·물결·다른 괄호 등)는 종전대로(세로꼴 대체 또는 눕힘, 반 칸).
pub(super) fn vertical_glyph(ch: char, style: &TextStyle, text_direction: u8) -> VerticalGlyph {
    let cell = (style.font_size + style.letter_spacing).max(0.0);
    let horizontal = |c: char| estimate_text_width(&c.to_string(), style);
    match ch {
        ',' | '.' => {
            // 한/글 기준점이 같은 열 한글 글자보다 오른쪽 516·위 552 HU(fl_heur2 c1-tb-v-punct) — 칸 반(534)만큼 옮겨 그린다.
            let render = if ch == ',' { '\u{3001}' } else { '\u{3002}' };
            let mut g = vglyph(render, 0.0, cell, style.font_size);
            g.offset = (cell / 2.0, -cell / 2.0);
            return g;
        }
        '(' | ')' => return vglyph(ch, 90.0, horizontal(ch), style.font_size),
        _ => {}
    }
    if is_cjk_char(ch) {
        return vglyph(ch, 0.0, cell, style.font_size);
    }
    if text_direction == 2 && ch.is_ascii_alphanumeric() {
        return vglyph(ch, 0.0, cell, horizontal(ch));
    }
    if is_vertical_rotate_char(ch) {
        let (render, rotation) = match vertical_substitute_char(ch) {
            Some(sub) => (sub, 0.0),
            None => (ch, 90.0),
        };
        return vglyph(render, rotation, style.font_size * 0.5, style.font_size);
    }
    if text_direction == 1 {
        return vglyph(ch, 90.0, horizontal(ch), style.font_size);
    }
    // VERTICALALL 의 그 밖의 기호(세워 그림, 실측 없음 — 종전 반 칸)
    vglyph(ch, 0.0, style.font_size * 0.5, style.font_size * 0.5)
}

fn normalize_textbox_vpos_hu(vertical_pos: i32, origin_hu: Option<i32>) -> i32 {
    match origin_hu {
        Some(origin) if origin > 0 && vertical_pos >= origin => vertical_pos - origin,
        _ => vertical_pos,
    }
}

fn textbox_vpos_px(vertical_pos: i32, origin_hu: Option<i32>, dpi: f64) -> f64 {
    hwpunit_to_px(normalize_textbox_vpos_hu(vertical_pos, origin_hu), dpi)
}

/// #1681 편람 글상자에 도입된 경험적 보정을 텍스트가 있는 글상자에만 유지한다.
/// 글상자 포함 여부와 비인쇄 여부는 별개이며 이 조건은 포맷의 일반 비인쇄 규칙이 아니다.
/// #6852: 일반 도형의 흰색 채우기를 마스크로 추정하면 명시된 실선까지 소실된다.
/// 글상자 안 글앞으로/글뒤로 표의 (가로, 세로) 오프셋(px). 오프셋에 표 바깥 여백(왼쪽·위)을 더한다.
/// 가로 단·문단 기준 왼쪽 정렬, 세로 문단 기준만 다룬다. 그 밖의 배치는 None 이며 기존처럼 문단 정렬로 놓는다.
fn textbox_floating_table_offset_px(
    common: &CommonObjAttr,
    outer_margin_left: i16,
    outer_margin_top: i16,
    dpi: f64,
) -> Option<(f64, f64)> {
    let floating = matches!(
        common.text_wrap,
        TextWrap::InFrontOfText | TextWrap::BehindText
    );
    let horz = matches!(common.horz_rel_to, HorzRelTo::Column | HorzRelTo::Para)
        && common.horz_align == HorzAlign::Left;
    let vert = common.vert_rel_to == VertRelTo::Para && common.layout_vert_align() == VertAlign::Top;
    (!common.treat_as_char && floating && horz && vert).then(|| {
        (
            // 부호 있는 저장 오프셋과 여백은 합계가 i32 범위를 넘을 수 있다.
            // f64는 이 정수 범위를 정확히 표현하므로 좌표를 자르거나 감싸지 않는다.
            (common.horizontal_offset as i32 as f64 + f64::from(outer_margin_left)) * dpi
                / HWPUNIT_PER_INCH,
            (common.vertical_offset as i32 as f64 + f64::from(outer_margin_top)) * dpi
                / HWPUNIT_PER_INCH,
        )
    })
}

fn should_suppress_group_textbox_construction_stroke(drawing: &DrawingObjAttr) -> bool {
    let Some(text_box) = drawing.text_box.as_ref() else {
        return false;
    };
    if drawing.caption.is_some() {
        return false;
    }
    let sa = &drawing.shape_attr;
    let has_rotation_or_shear = sa.render_b.abs() > 1e-6 || sa.render_c.abs() > 1e-6;
    if sa.group_level == 0 || has_rotation_or_shear {
        return false;
    }
    let line = &drawing.border_line;
    let line_type = line.attr & 0x3f;
    if line_type != 1 || line.color != 0 || line.width <= 0 || line.width > 40 {
        return false;
    }
    textbox_has_visible_text(text_box)
        && drawing.fill.fill_type == FillType::None
        && drawing.fill.gradient.is_none()
        && drawing.fill.image.is_none()
}

fn push_placeholder_render_node(
    tree: &mut PageLayoutContext,
    parent: &mut RenderNode,
    bbox: BoundingBox,
    fill_color: u32,
    stroke_color: u32,
    label: String,
) {
    let node_id = tree.next_id();
    let node = RenderNode::new(
        node_id,
        RenderNodeType::Placeholder(crate::renderer::render_tree::PlaceholderNode::new(
            fill_color,
            stroke_color,
            label,
        )),
        bbox,
    );
    parent.children.push(node);
}

/// [#4694] 셀/글상자 안 ole 의 컨테이너 문맥. 비어 있으면(본문 직속) None —
/// 방출도 비어 selection ref 가 3좌표로 유지된다(회귀 0).
fn ole_cell_context(
    parent_cell_path: &[CellPathEntry],
    para_index: usize,
) -> Option<crate::renderer::layout::CellContext> {
    (!parent_cell_path.is_empty()).then(|| crate::renderer::layout::CellContext {
        in_textbox: false,
        parent_para_index: para_index,
        path: parent_cell_path.to_vec(),
    })
}

fn push_ole_placeholder_render_node(
    tree: &mut PageLayoutContext,
    parent: &mut RenderNode,
    bbox: BoundingBox,
    fill_color: u32,
    stroke_color: u32,
    label: String,
    section_index: usize,
    para_index: usize,
    control_index: usize,
    parent_cell_path: &[CellPathEntry],
) {
    let node_id = tree.next_id();
    let node = RenderNode::new(
        node_id,
        RenderNodeType::Placeholder(crate::renderer::render_tree::PlaceholderNode::ole(
            fill_color,
            stroke_color,
            label,
            section_index,
            para_index,
            control_index,
            ole_cell_context(parent_cell_path, para_index),
        )),
        bbox,
    );
    parent.children.push(node);
}

fn push_raw_svg_render_node(
    tree: &mut PageLayoutContext,
    parent: &mut RenderNode,
    bbox: BoundingBox,
    svg: String,
) {
    let node_id = tree.next_id();
    let node = RenderNode::new(
        node_id,
        RenderNodeType::RawSvg(crate::renderer::render_tree::RawSvgNode::new(svg)),
        bbox,
    );
    parent.children.push(node);
}

fn push_ole_raw_svg_render_node(
    tree: &mut PageLayoutContext,
    parent: &mut RenderNode,
    bbox: BoundingBox,
    svg: String,
    section_index: usize,
    para_index: usize,
    control_index: usize,
    parent_cell_path: &[CellPathEntry],
) {
    let node_id = tree.next_id();
    let node = RenderNode::new(
        node_id,
        RenderNodeType::RawSvg(crate::renderer::render_tree::RawSvgNode::ole(
            svg,
            section_index,
            para_index,
            control_index,
            ole_cell_context(parent_cell_path, para_index),
        )),
        bbox,
    );
    parent.children.push(node);
}

fn push_ole_empty_para_end_anchor(
    tree: &mut PageLayoutContext,
    parent: &mut RenderNode,
    anchor_x: f64,
    anchor_y: f64,
    para: &Paragraph,
    section_index: usize,
    para_index: usize,
    styles: &ResolvedStyleSet,
) {
    let char_shape_id = para.char_shape_id_at(0).unwrap_or(0);
    let style = resolved_to_text_style(styles, char_shape_id, 0);
    let line_height = para
        .line_segs
        .first()
        .map(|line| hwpunit_to_px(line.line_height, crate::renderer::DEFAULT_DPI))
        .filter(|height| *height > 0.0)
        .unwrap_or_else(|| (style.font_size * 1.2).max(12.0));
    let baseline = para
        .line_segs
        .first()
        .map(|line| hwpunit_to_px(line.baseline_distance, crate::renderer::DEFAULT_DPI))
        .filter(|baseline| *baseline > 0.0)
        .unwrap_or(style.font_size * 0.85);

    let node = RenderNode::new(
        tree.next_id(),
        RenderNodeType::TextRun(TextRunNode {
            text: String::new(),
            style,
            char_shape_id: Some(char_shape_id),
            para_shape_id: Some(para.para_shape_id),
            section_index: Some(section_index),
            para_index: Some(para_index),
            char_start: Some(0),
            cell_context: None,
            is_para_end: true,
            is_line_break_end: false,
            rotation: 0.0,
            is_vertical: false,
            char_overlap: None,
            border_fill_id: 0,
            baseline,
            field_marker: FieldMarkerType::None,
            layout_positions: None,
            display_text: None,
        }),
        BoundingBox::new(anchor_x, anchor_y, 0.0, line_height),
    );
    parent.children.push(node);
}

fn ole_chart_fallback_label(message: impl AsRef<str>, bin_data_id: u32) -> String {
    format!("{} (BinData #{bin_data_id})", message.as_ref())
}

fn measure_composed_text_range_width(
    composed: &ComposedParagraph,
    styles: &ResolvedStyleSet,
    start: usize,
    end: usize,
    space_advance_override: Option<f64>,
) -> f64 {
    match measure_composed_text_range_width_with_storage(
        composed,
        styles,
        start,
        end,
        space_advance_override,
        &crate::storage::Unbounded,
    ) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(crate) fn measure_composed_text_range_width_with_storage<S: crate::storage::Storage>(
    composed: &ComposedParagraph,
    styles: &ResolvedStyleSet,
    start: usize,
    end: usize,
    space_advance_override: Option<f64>,
    storage: &S,
) -> Result<f64, S::Error> {
    Ok({
        if start >= end {
            return Ok(0.0);
        }

        let tab_width = styles
            .para_styles
            .get(composed.para_style_id as usize)
            .map(|s| styles.default_tab_width(s.default_tab_width))
            .unwrap_or(0.0);
        let mut width = 0.0;

        for line in &composed.lines {
            let mut run_start = line.char_start;
            for run in &line.runs {
                let run_len = run.text.chars().count();
                let run_end = run_start + run_len;
                let seg_start = start.max(run_start);
                let seg_end = end.min(run_end);

                if seg_start < seg_end {
                    let seg_text = storage.chars(
                        run.text
                            .chars()
                            .skip(seg_start - run_start)
                            .take(seg_end - seg_start),
                    )?;
                    if let Some(space_advance) = space_advance_override {
                        let space_count = seg_text.chars().filter(|&ch| ch == ' ').count();
                        if space_count > 0 && seg_text.chars().all(|ch| ch == ' ') {
                            width += space_advance * space_count as f64;
                            run_start = run_end;
                            continue;
                        }
                    }
                    let mut style = run.try_text_style(styles, storage)?;
                    style.default_tab_width = tab_width;
                    width += super::text_measurement::estimate_text_width_with_storage(
                        &seg_text, &style, storage,
                    )?;
                }

                run_start = run_end;
            }
        }

        width
    })
}

fn textbox_tac_space_advance_override(
    para: &Paragraph,
    composed: &ComposedParagraph,
    total_inline_width: f64,
    alignment: Alignment,
    dpi: f64,
) -> Option<f64> {
    if !matches!(alignment, Alignment::Left)
        || total_inline_width <= 0.0
        // A table's leading spaces are a text prefix, not spacing distributed
        // between the picture glyphs of a stored logo line.
        || para.controls.iter().any(|control| {
            matches!(control, Control::Table(table) if table.common.treat_as_char)
        })
    {
        return None;
    }

    let first_line = composed.lines.first()?;
    let mut space_count = 0usize;
    let mut has_non_space_text = false;
    for run in &first_line.runs {
        for ch in run.text.chars() {
            if ch == ' ' {
                space_count += 1;
            } else {
                has_non_space_text = true;
            }
        }
    }
    if space_count == 0 || has_non_space_text {
        return None;
    }

    let line_width_hu = para
        .line_segs
        .first()
        .map(|seg| seg.segment_width)
        .unwrap_or(first_line.segment_width);
    if line_width_hu <= 0 {
        return None;
    }

    // HWPX 글상자 안의 TAC 그림 사이 공백은 직접 run charPr의 음수 자간으로
    // 압축하지 않고, 문단 스타일(예: 바탕글)로 이미 조판된 lineSeg 폭을 따른다.
    // 순수 공백 + TAC 컨트롤만 있는 라인은 lineSeg.horzsize가 한컴의 공백
    // advance 계약값이므로, 남은 폭을 공백 개수로 나눠 사용한다.
    let line_width = hwpunit_to_px(line_width_hu, dpi);
    let remaining = line_width - total_inline_width;
    if remaining > 0.0 {
        Some(remaining / space_count as f64)
    } else {
        None
    }
}

fn matrix_textbox_lines_need_reflow(para: &Paragraph) -> bool {
    para.controls.is_empty()
        && !para.text.is_empty()
        && !para.text.contains('\n')
        && para.line_segs.len() > 1
}

/// [#9076] 글자 없는 문단의 저장 줄이 미기입 누름틀 안내문을 넣고 나눈 사다리이고, 그 문단에
/// 글자처럼 취급 개체가 있는가.
///
/// 한/글은 안내문을 문단 글자로 저장하고 인쇄에서는 안내문 없이 줄을 다시 나눈다.
/// 안내문만 있던 줄이 사라지고 개체가 앞 줄로 올라오므로 저장 줄로는 개체의 줄을 정할 수 없다.
/// 개체 줄은 높이가 개체에서 나와, 다시 나눈 사다리가 안내문 없는 한/글 저장값과 같다.
/// 글자가 있는 문단은 다시 나누면 한/글의 글자 줄 높이를 잃으므로 저장 줄을 그대로 쓴다.
fn hidden_guide_object_rows_need_reflow(para: &Paragraph) -> bool {
    para.text.is_empty()
        && !para.line_segs.is_empty()
        && para.controls.iter().any(|control| matches!(control, Control::Field(field)
            if field.guide_residue.as_ref().is_some_and(|residue| !residue.text.is_empty())))
        && para.controls.iter().any(Control::is_treat_as_char_object)
}

/// A content-grown, unprotected inline textbox may retain a wrapped cache after
/// its full text fits the unchanged width. Project both its text and host frame
/// together; a paint-only collapse would leave the old height in pagination.
pub(crate) fn normalized_single_line_inline_textbox_host(
    host: &Paragraph,
    styles: &ResolvedStyleSet,
    dpi: f64,
) -> Option<Paragraph> {
    match normalized_single_line_inline_textbox_host_with_storage(
        host,
        styles,
        dpi,
        &crate::storage::Unbounded,
    ) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(crate) fn normalized_single_line_inline_textbox_host_with_storage<
    S: crate::storage::Storage,
>(
    host: &Paragraph,
    styles: &ResolvedStyleSet,
    dpi: f64,
    storage: &S,
) -> Result<Option<Paragraph>, S::Error> {
    crate::storage::with_optional(|failure| {
        let [host_line] = host.line_segs.as_slice() else {
            return None;
        };
        let [Control::Shape(shape)] = host.controls.as_slice() else {
            return None;
        };
        let common = shape.common();
        let attr = shape.shape_attr();
        let drawing = shape.drawing()?;
        let text_box = drawing.text_box.as_ref()?;
        let [paragraph] = text_box.paragraphs.as_slice() else {
            return None;
        };
        let first = paragraph.line_segs.first()?;
        let last = paragraph.line_segs.last()?;
        if !host.text.is_empty()
            || host.stored_text_partition_is_dirty()
            || host.cell_format_vpos_dirty
            || host_line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
            || !common.treat_as_char
            || common.size_protect
            || drawing.caption.is_some()
            || common.height == 0
            || common.height > i32::MAX as u32
            || common.width == 0
            || common.width > i32::MAX as u32
            || attr.group_level != 0
            || attr.rotation_angle != 0
            || attr.render_b.abs() > 1e-6
            || attr.render_c.abs() > 1e-6
            || attr.render_ty.abs() > 1e-6
            || (attr.render_sx - 1.0).abs() > 1e-6
            || attr.original_width != common.width
            || attr.current_width != common.width
            || attr.original_height != common.height
            || attr.current_height <= common.height
            || attr.current_height > i32::MAX as u32
            || (attr.render_sy - f64::from(attr.current_height) / f64::from(attr.original_height))
                .abs()
                > 1e-6
            || host_line.line_height != shape.flow_height_hu()
            || host_line.segment_width <= 0
            || text_box.list_attr & 0x07 != 0
            || text_box.raw_list_header_extra.iter().any(|&byte| byte != 0)
            || [
                text_box.margin_left,
                text_box.margin_right,
                text_box.margin_top,
                text_box.margin_bottom,
            ]
            .iter()
            .any(|&margin| margin < 0)
            || !matrix_textbox_lines_need_reflow(paragraph)
            || paragraph.text.contains(['\r', '\t'])
            || paragraph.stored_text_partition_is_dirty()
            || first.vertical_pos != 0
            || first.text_start != 0
            || paragraph.line_segs.iter().any(|line| {
                line.line_height <= 0
                    || line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
            })
            || paragraph.line_seg_text_start(paragraph.line_segs.len() - 1)
                >= paragraph.char_offsets.last().copied()?.saturating_add(1)
        {
            return None;
        }
        let padding = i32::from(text_box.margin_top) + i32::from(text_box.margin_bottom);
        let cached_height = last
            .vertical_pos
            .checked_add(last.line_height)?
            .checked_add(padding)?;
        if cached_height != attr.current_height as i32 {
            return None;
        }
        let para_style = styles.para_styles.get(paragraph.para_shape_id as usize)?;
        let inner_width = hwpunit_to_px(
            common.width as i32
                - i32::from(text_box.margin_left)
                - i32::from(text_box.margin_right),
            dpi,
        ) - para_style.margin_left
            - para_style.margin_right
            - para_style.indent.max(0.0);
        let composed = crate::storage::optional(
            crate::renderer::composer::compose_paragraph_in_context_with_storage(
                paragraph, styles, storage,
            ),
            failure,
        )?;
        let width = crate::storage::optional(
            measure_composed_text_range_width_with_storage(
                &composed,
                styles,
                0,
                paragraph.text.chars().count(),
                None,
                storage,
            ),
            failure,
        )?;
        let height = first
            .line_height
            .checked_add(padding)?
            .max(common.height as i32);
        if inner_width <= 0.0
            || !width.is_finite()
            || width > inner_width
            || height >= attr.current_height as i32
        {
            return None;
        }
        let mut projected = crate::storage::optional(storage.clone_paragraph(host), failure)?;
        let Control::Shape(shape) = &mut projected.controls[0] else {
            return None;
        };
        let mut single_line =
            crate::storage::optional(crate::storage::try_clone(first, storage), failure)?;
        single_line.segment_width = px_to_hwpunit(inner_width, dpi);
        single_line.tag |= crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY;
        shape.drawing_mut()?.text_box.as_mut()?.paragraphs[0].replace_line_segs(
            crate::storage::optional(storage.collect([single_line]), failure)?,
        );
        let attr = shape.shape_attr_mut();
        attr.current_height = height as u32;
        attr.render_sy = f64::from(height) / f64::from(attr.original_height);
        attr.rotation_center.y = height / 2;
        crate::storage::optional(
            crate::renderer::composer::build_line::reflow_scalar( // [hwpx-cowork] 2026-11-28 줄 조각 K8: 줄 짓기 들머리(`build_line`)로 — 결과 그대로
                &mut projected,
                ParagraphBox::content_width_px(hwpunit_to_px(host_line.segment_width, dpi), dpi),
                styles,
                dpi,
                storage,
            ),
            failure,
        )?;
        for line in &mut projected.line_segs {
            line.tag |= crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY;
        }
        Some(projected)
    })
}

fn matrix_textbox_lines_overflow_height(para: &Paragraph, available_height: f64, dpi: f64) -> bool {
    para.line_segs.last().is_some_and(|seg| {
        hwpunit_to_px(seg.vertical_pos.saturating_add(seg.line_height), dpi)
            > available_height + 0.5
    })
}

fn should_reflow_matrix_textbox_lines(
    matrix_positioned: bool,
    drawing: &DrawingObjAttr,
    text_box: &TextBox,
    text_direction: u8,
    available_width: f64,
    available_height: f64,
    dpi: f64,
) -> bool {
    if text_direction != 0 || available_width <= 0.0 || available_height <= 0.0 {
        return false;
    }

    if !matrix_positioned {
        return false;
    }

    let sa = &drawing.shape_attr;
    let has_axis_scale =
        (sa.render_sx.abs() - 1.0).abs() > 0.001 || (sa.render_sy.abs() - 1.0).abs() > 0.001;
    let has_rotation_or_shear = sa.render_b.abs() > 1e-6 || sa.render_c.abs() > 1e-6;
    // Y-only 축소(sy<1, sx≈1)는 저장 줄의 가로폭을 바꾸지 않는다. groupLevel>0 만으로
    // 재래핑하면 행정업무운영편람 바탕쪽 "업무관리시스템"처럼 저장 1글자×7줄이
    // 가용 폭(lastWidth 2374 HU) 기준 2글자 줄로 합쳐져 세로 제목이 깨진다.
    let width_compressed_group_child =
        sa.group_level > 0 && sa.render_sx > 0.0 && sa.render_sx < 0.99;
    has_axis_scale
        && !has_rotation_or_shear
        && text_box.paragraphs.iter().any(|para| {
            matrix_textbox_lines_need_reflow(para)
                && (width_compressed_group_child
                    || matrix_textbox_lines_overflow_height(para, available_height, dpi))
        })
}

fn reflow_matrix_textbox_para(
    para: &mut Paragraph,
    available_width: f64,
    styles: &ResolvedStyleSet,
    dpi: f64,
) {
    if !matrix_textbox_lines_need_reflow(para) {
        return;
    }

    textbox_reflow::in_frame(para, available_width, styles, dpi);
}

impl LayoutEngine {
    fn push_hwpx_hmapsi_preview_clip_node(
        &self,
        tree: &mut PageLayoutContext,
        parent: &mut RenderNode,
        bbox: BoundingBox,
        cfb_data: &[u8],
        section_index: usize,
        para_index: usize,
        control_index: usize,
        parent_cell_path: &[CellPathEntry],
    ) -> bool {
        if !self.profile.get().hwpx_stored_layout()
            || !crate::parser::ole_container::is_hmapsi_ole_container(cfb_data)
        {
            return false;
        }
        // [#4277] 페이지 기하는 프레임에서 읽는다 — 페인트 root 를 거치지 않는다.
        if tree.page_index() != 0 {
            return false;
        }
        let (page_width, page_height) = tree.page_size();
        let preview = self.hwpx_page_preview.borrow();
        let Some(preview) = preview.as_ref() else {
            return false;
        };

        use base64::Engine;
        let node_id = tree.next_id();
        let clip_id = format!("hmapsi-preview-clip-{node_id}");
        let href = format!(
            "data:{};base64,{}",
            preview.mime,
            base64::engine::general_purpose::STANDARD.encode(&preview.data)
        );
        let svg = format!(
            "<defs><clipPath id=\"{}\" clipPathUnits=\"userSpaceOnUse\"><rect x=\"{:.2}\" y=\"{:.2}\" width=\"{:.2}\" height=\"{:.2}\"/></clipPath></defs>\
<image x=\"0\" y=\"0\" width=\"{:.2}\" height=\"{:.2}\" preserveAspectRatio=\"none\" clip-path=\"url(#{})\" xlink:href=\"{}\" href=\"{}\"/>",
            clip_id,
            bbox.x,
            bbox.y,
            bbox.width,
            bbox.height,
            page_width,
            page_height,
            clip_id,
            href,
            href
        );
        let node = RenderNode::new(
            node_id,
            // HMapsi preview도 다른 OLE preview와 동일하게 원본 control을 보존한다.
            // 화면에는 이미 그려졌지만 ref가 없으면 getPageControlLayout()이 이를 `ole`
            // 선택 대상으로 방출하지 않아 Studio 클릭이 텍스트 hit-test로 빠진다 (#3319).
            RenderNodeType::RawSvg(crate::renderer::render_tree::RawSvgNode::ole(
                svg,
                section_index,
                para_index,
                control_index,
                ole_cell_context(parent_cell_path, para_index),
            )),
            bbox,
        );
        parent.children.push(node);
        true
    }

    pub(crate) fn scan_textbox_overflow(
        &self,
        paragraphs: &[Paragraph],
        shape_items: &[(i32, usize, usize, f64, Alignment)],
    ) -> std::collections::HashMap<(usize, usize), Vec<Paragraph>> {
        use crate::model::shape::ShapeObject;

        // 1단계: 오버플로우 문단 수집 (소스 텍스트박스에서)
        let mut overflow_paras: Vec<(i32, Vec<Paragraph>)> = Vec::new(); // (target_sw, paragraphs)
                                                                         // 빈 텍스트박스 수집 (타겟 후보)
        let mut empty_targets: Vec<(usize, usize, i32)> = Vec::new(); // (para_idx, ctrl_idx, inner_sw)

        for &(_, pi, ci, _, _) in shape_items {
            let para = match paragraphs.get(pi) {
                Some(p) => p,
                None => continue,
            };
            let ctrl = match para.controls.get(ci) {
                Some(c) => c,
                None => continue,
            };
            let drawing = match ctrl {
                Control::Shape(s) => match s.as_ref() {
                    ShapeObject::Rectangle(r) => &r.drawing,
                    _ => continue,
                },
                _ => continue,
            };
            let tb = match &drawing.text_box {
                Some(tb) => tb,
                None => continue,
            };

            // 텍스트가 있는 문단 수
            let has_text = tb.paragraphs.iter().any(|p| !p.text.is_empty());
            if !has_text {
                // 빈 텍스트박스: 첫 문단의 line_seg sw를 inner_sw로 사용하거나 계산
                // 실제로는 오버플로우 문단이 렌더링될 때 sw를 사용
                let inner_sw = tb
                    .paragraphs
                    .first()
                    .and_then(|p| p.line_segs.first())
                    .map(|ls| ls.segment_width)
                    .unwrap_or(0);
                empty_targets.push((pi, ci, inner_sw));
                continue;
            }

            // 오버플로우 감지: 첫 문단의 sw와 다른 sw를 가진 문단 찾기
            let first_sw = tb
                .paragraphs
                .first()
                .and_then(|p| p.line_segs.first())
                .map(|ls| ls.segment_width)
                .unwrap_or(0);
            let mut max_vpos_end: i32 = 0;
            let mut overflow_idx: Option<usize> = None;
            for (tpi, tp) in tb.paragraphs.iter().enumerate() {
                if let Some(first_ls) = tp.line_segs.first() {
                    if tpi > 0
                        && first_ls.segment_width != first_sw
                        && first_ls.vertical_pos < max_vpos_end
                    {
                        overflow_idx = Some(tpi);
                        break;
                    }
                    if let Some(last_ls) = tp.line_segs.last() {
                        let end = last_ls.vertical_pos.saturating_add(last_ls.line_height);
                        if end > max_vpos_end {
                            max_vpos_end = end;
                        }
                    }
                }
            }
            if let Some(oi) = overflow_idx {
                let target_sw = tb.paragraphs[oi]
                    .line_segs
                    .first()
                    .map(|ls| ls.segment_width)
                    .unwrap_or(0);
                let overflow: Vec<Paragraph> = tb.paragraphs[oi..].to_vec();
                overflow_paras.push((target_sw, overflow));
            }
        }

        // 2단계: 오버플로우 문단을 빈 텍스트박스에 매핑 (sw 매칭)
        let mut result = std::collections::HashMap::new();
        for (target_sw, paras) in overflow_paras {
            // sw가 가장 가까운 빈 텍스트박스 찾기
            let best = empty_targets
                .iter()
                .enumerate()
                .min_by_key(|(_, (_, _, esw))| (target_sw - *esw).abs());
            if let Some((idx, &(pi, ci, _))) = best {
                result.insert((pi, ci), paras);
                empty_targets.remove(idx);
            }
        }
        result
    }

    /// 도형(Shape) 레이아웃 - 시각 요소 + 글상자(TextBox) 포함
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn layout_shape(
        &self,
        tree: &mut PageLayoutContext,
        parent: &mut RenderNode,
        paragraphs: &[Paragraph],
        para_index: usize,
        control_index: usize,
        section_index: usize,
        styles: &ResolvedStyleSet,
        col_area: &LayoutRect,
        body_area: &LayoutRect,
        paper_area: &LayoutRect,
        para_y: f64,
        alignment: Alignment,
        bin_data_content: &[BinDataContent],
        overflow_map: &std::collections::HashMap<(usize, usize), Vec<Paragraph>>,
        clamp_negative_para_offset: bool,
        stored_frame_origin: Option<(f64, f64)>,
    ) {
        // [hwpx-cowork] 글상자 안 쪽·종이 기준 개체가 쓸 쪽 영역을 이 도형을 놓는 동안만 둔다.
        let prev = self
            .hc_page_frame
            .replace(Some((*col_area, *body_area, *paper_area, para_y)));
        self.layout_shape_hc_inner(
            tree,
            parent,
            paragraphs,
            para_index,
            control_index,
            section_index,
            styles,
            col_area,
            body_area,
            paper_area,
            para_y,
            alignment,
            bin_data_content,
            overflow_map,
            clamp_negative_para_offset,
            stored_frame_origin,
        );
        self.hc_page_frame.set(prev);
    }

    #[allow(clippy::too_many_arguments)]
    fn layout_shape_hc_inner(
        &self,
        tree: &mut PageLayoutContext,
        parent: &mut RenderNode,
        paragraphs: &[Paragraph],
        para_index: usize,
        control_index: usize,
        section_index: usize,
        styles: &ResolvedStyleSet,
        col_area: &LayoutRect,
        body_area: &LayoutRect,
        paper_area: &LayoutRect,
        para_y: f64,
        alignment: Alignment,
        bin_data_content: &[BinDataContent],
        overflow_map: &std::collections::HashMap<(usize, usize), Vec<Paragraph>>,
        clamp_negative_para_offset: bool,
        stored_frame_origin: Option<(f64, f64)>,
    ) {
        let para = match paragraphs.get(para_index) {
            Some(p) => p,
            None => return,
        };

        let ctrl = match para.controls.get(control_index) {
            Some(c) => c,
            None => return,
        };

        // 수식 컨트롤 처리
        if let Control::Equation(eq) = ctrl {
            // 인라인 좌표가 등록되어 있으면 paragraph_layout에서 이미 렌더링됨 → 스킵
            let inline_pos =
                tree.get_inline_shape_position(section_index, para_index, control_index, None);
            if inline_pos.is_some() {
                return;
            }

            self.layout_floating_equation(
                tree,
                parent,
                eq,
                section_index,
                para_index,
                control_index,
                col_area,
                body_area,
                paper_area,
                para_y,
                alignment,
            );
            return;
        }

        // [#6266] 비-TAC 양식 개체 — 자기 배치(기준·정렬·오프셋)대로 놓는다.
        // 종전에는 IR 에 배치가 없어 인라인으로만 그려졌다.
        if let Control::Form(form) = ctrl {
            if form.common.treat_as_char {
                return;
            }
            let (form_x, form_y) =
                self.form_object_origin(&form.common, col_area, body_area, paper_area, para_y);
            let form_w = hwpunit_to_px(form.common.width.max(form.width) as i32, self.dpi);
            let form_h = hwpunit_to_px(form.common.height.max(form.height) as i32, self.dpi);
            let form_node = RenderNode::new(
                tree.next_id(),
                RenderNodeType::FormObject(FormObjectNode {
                    form_type: form.form_type,
                    caption: form.caption.clone(),
                    text: form.text.clone(),
                    display_text: FormObjectNode::form_display_text(form),
                    appearance: crate::renderer::form_appearance::FormAppearance::resolve(
                        form,
                        styles,
                        para.char_shape_id_at(
                            para.logical_control_positions()
                                .get(control_index)
                                .copied()
                                .unwrap_or(0),
                        )
                        .unwrap_or(0),
                        self.dpi,
                    ),
                    fore_color: super::paragraph_layout::form_color_to_css(form.fore_color),
                    back_color: super::paragraph_layout::form_color_to_css(form.back_color),
                    value: form.value,
                    enabled: form.enabled,
                    section_index,
                    para_index,
                    control_index,
                    name: form.name.clone(),
                    cell_location: None,
                }),
                BoundingBox::new(form_x, form_y, form_w, form_h),
            );
            parent.children.push(form_node);
            return;
        }

        let shape = match ctrl {
            Control::Shape(s) => s.as_ref(),
            _ => return,
        };

        let common = shape.common();
        // [#6185] 세로 오프셋이 **자기 높이의 정확한 음수**인 자리차지 글상자는 그
        // 값이 배치 의도가 아니라 자기 변위 잔재다 — 한글은 무시하고 문단 자리에
        // 그린다(156570535 2쪽: offset -3736 = -(높이 3736), 한글 글상자 상단
        // 514.7 로 표 하단 499.5 아래. 적용하면 465.5 로 49.8px 올라가 표 둘째
        // 행을 통째로 덮는다). #6110 의 `vpos == 그림 높이` 자기-변위 지문과 같은 축.
        //
        // 지문이 **정확 일치**일 때만 발동한다 — 임의의 음수 오프셋은 실제 위치
        // 지정이므로 종전대로 적용한다.
        let self_displacement_offset = !common.treat_as_char
            && matches!(
                common.text_wrap,
                crate::model::shape::TextWrap::TopAndBottom
            )
            && matches!(common.vert_rel_to, crate::model::shape::VertRelTo::Para)
            && matches!(
                common.layout_vert_align(),
                crate::model::shape::VertAlign::Top | crate::model::shape::VertAlign::Inside
            )
            && common.height > 0
            && i64::from(crate::renderer::float_placement::signed_hwpunit(
                common.vertical_offset,
            )) == -i64::from(common.height as i32);
        let adjusted_common;
        let common_for_position = if self_displacement_offset
            || clamp_negative_para_offset
                && !common.treat_as_char
                && matches!(common.vert_rel_to, crate::model::shape::VertRelTo::Para)
                && matches!(
                    common.layout_vert_align(),
                    crate::model::shape::VertAlign::Top | crate::model::shape::VertAlign::Inside
                )
                && (common.vertical_offset as i32) < 0
        {
            adjusted_common = {
                let mut common = common.clone();
                common.vertical_offset = 0;
                common
            };
            &adjusted_common
        } else {
            common
        };

        let (mut shape_w, mut shape_h) =
            self.resolve_object_size(common, col_area, body_area, paper_area);

        // [hwpx-cowork] 2026-11-04 HWPX 는 curSz 를 크기로 쓰지 않는다(`layout_size_hu`).
        if !common.hwpx_size_rule
            && shape
                .drawing()
                .and_then(|drawing| drawing.text_box.as_ref())
                .is_some_and(textbox_contains_non_tac_picture)
        {
            let sa = shape.shape_attr();
            let cur_w = hwpunit_to_px(sa.current_width as i32, self.dpi);
            let cur_h = hwpunit_to_px(sa.current_height as i32, self.dpi);
            if cur_w > shape_w && cur_w > 0.0 {
                shape_w = cur_w;
            }
            if cur_h > shape_h && cur_h > 0.0 {
                shape_h = cur_h;
            }
        }

        // 부동 글상자의 내용 하한은 원점을 정하기 전에 확정한다. 아래 정렬,
        // 쪽 안 제한, 캡션과 실제 paint가 같은 높이·같은 글줄을 소비한다.
        // 묶음/셀의 직접 배치는 각 로컬·아핀 프레임의 소유를 유지한다.
        let prepared_textbox = if !extract_shape_transform(shape.shape_attr()).has_transform() {
            overlay_textbox::prepare(shape, shape_w, shape_h, styles, self.dpi)
        } else {
            None
        };
        if let Some(prepared) = &prepared_textbox {
            shape_h = prepared.height;
        }
        let shape = prepared_textbox
            .as_ref()
            .map_or(shape, |prepared| &prepared.shape);

        // 문단 여백 반영: Para 기준 위치 지정 시 문단의 왼쪽/오른쪽 여백 고려
        let composed_para = paragraphs.get(para_index).and_then(|_| {
            // composed 데이터가 없으므로 paragraphs에서 직접 para_shape_id 사용
            let pid = para.para_shape_id as usize;
            styles.para_styles.get(pid)
        });
        let para_margin_left = composed_para.map(|ps| ps.margin_left).unwrap_or(0.0);
        let para_margin_right = composed_para.map(|ps| ps.margin_right).unwrap_or(0.0);

        // 인라인 Shape: paragraph_layout에서 계산된 좌표가 있으면 사용
        let inline_pos = if common.treat_as_char {
            tree.get_inline_shape_position(section_index, para_index, control_index, None)
        } else {
            None
        };
        // [Issue #476] treat_as_char Shape는 paragraph_layout이 inline_pos 등록 후
        // 본 함수가 그려야 한다. inline_pos 가 없는 경우는 paginator 가 PageItem::Shape 를
        // 잘못된 페이지(박스가 속한 line이 라우팅되지 않은 페이지)에 등록한 결과이며,
        // compute_object_position fallback 으로 그리면 절대 좌표(예: 문단 오프셋=0,0)
        // 기준의 잘못된 위치에 박스가 출현한다 (= 다른 paragraph 영역에 침범).
        // 본질 수정 전까지(paginator A 단계) fallback 그리기를 차단한다.
        // 머리말/꼬리말 HWP3 선 개체는 inline 좌표 등록 없이 들어오는 경우가 있다.
        // 본문 TAC 안전장치는 유지하되 Header/Footer 선만 기존 위치 계산으로 복원한다.
        let allow_header_footer_line_fallback =
            clamp_negative_para_offset && matches!(shape, ShapeObject::Line(_));
        if common.treat_as_char && inline_pos.is_none() && !allow_header_footer_line_fallback {
            if std::env::var("RHWP_DEBUG_LAYOUT").is_ok() {
                eprintln!(
                    "[#476 skip] inline Shape without inline_pos: sec={} para={} ci={}",
                    section_index, para_index, control_index
                );
            }
            return;
        }

        // 통합 좌표 계산 (layout_body_picture와 동일 로직)
        let shape_container = LayoutRect {
            x: col_area.x + para_margin_left,
            y: para_y,
            width: col_area.width - para_margin_left - para_margin_right,
            height: col_area.height - (para_y - col_area.y).max(0.0),
        };
        // 조판이 원본 프레임으로 확정한 잉크 원점은 paint에서 다시 추정하지 않는다.
        let (shape_x, shape_y) = if let Some(origin) =
            stored_frame_origin.filter(|_| prepared_textbox.is_none())
        {
            origin
        } else if let Some((ix, iy)) = inline_pos {
            (ix, iy)
        } else {
            let (mut x, mut y) = self.compute_object_position(
                common_for_position,
                shape_w,
                shape_h,
                &shape_container,
                col_area,
                body_area,
                paper_area,
                para_y,
                alignment,
            );
            let overlay_margin =
                crate::renderer::float_placement::overlay_shape_margin_origin_hu(common);
            x += hwpunit_to_px(overlay_margin.0, self.dpi);
            y += hwpunit_to_px(overlay_margin.1, self.dpi);
            y += hwpunit_to_px(
                crate::renderer::float_placement::topbottom_shape_top_margin_hu(common)
                    + crate::renderer::float_placement::beside_shape_top_margin_hu(common),
                self.dpi,
            );
            // [#5808] 어울림(Square) **도형**의 왼쪽 바깥여백은 한글이 가로 위치에
            // 가산한다 (156518601 1쪽 묶음: 오프셋 29138+여백 566 HU = 471.6px,
            // 한글 실측 471.3 — 미가산이면 7.2px 왼쪽). 그림은 반대 계약이 이미
            // 핀돼 있다(#3821: 그림의 om_left 는 wrap 간격이지 위치 이동이 아님) —
            // 그림 경로가 함께 쓰는 compute_object_position 이 아니라 도형 호출부
            // 에서만 가산한다. 실측이 Left 정렬뿐이라 Center/Right 는 종전 유지.
            // 위 여백(#8399)과 Tight·Through 도 같은 바깥 상자 규칙이다.
            if crate::renderer::float_placement::shape_wraps_beside_text(common)
                && matches!(
                    common.horz_align,
                    crate::model::shape::HorzAlign::Left | crate::model::shape::HorzAlign::Inside
                )
            {
                x += hwpunit_to_px(i32::from(common.margin.left), self.dpi);
            }
            // [hwpx-cowork] 자리차지 도형도 바깥 여백 안쪽에 놓인다 — 한/글 실측(조판 회귀 시험 A
            // `margin`: 바깥 여백 283 인 본문 사각형·글상자·묶음이 오프셋 0 보다 왼쪽·위로 각 3.8px
            // 안쪽, 앵커 글은 위 + 높이 + 아래 여백 뒤). 그림 경로는 이미 그렇게 놓는다.
            let mut y = y;
            if !common.treat_as_char
                && matches!(common.text_wrap, crate::model::shape::TextWrap::TopAndBottom)
                && matches!(common.vert_rel_to, crate::model::shape::VertRelTo::Para)
            {
                if matches!(
                    common.horz_align,
                    crate::model::shape::HorzAlign::Left | crate::model::shape::HorzAlign::Inside
                ) {
                    x += hwpunit_to_px(i32::from(common.margin.left), self.dpi);
                }
            }
            // 자리차지 OLE의 위 여백은 잉크 원점과 본문 예약 높이에 함께 속한다.
            // 일반 문단도 단 이월과 동일한 확정 프레임을 소비한다.
            let y = crate::renderer::float_placement::column_ole_placement(shape, para_y, self.dpi)
                .map_or(y, |placement| placement.table_top);
            (x, y)
        };

        // 캡션 높이 및 간격 계산
        let caption_opt = shape_caption_for_layout(shape);
        let caption = caption_opt.as_ref();
        let caption_height = self.calculate_caption_height(&caption_opt, styles);
        let caption_spacing = caption
            .map(|c| hwpunit_to_px(c.spacing as i32, self.dpi))
            .unwrap_or(0.0);

        use crate::model::shape::CaptionDirection;

        // 캡션 방향에 따라 도형 위치 오프셋 계산
        let (caption_top_offset, caption_left_offset) = if let Some(c) = caption {
            match c.direction {
                CaptionDirection::Top => (caption_height + caption_spacing, 0.0),
                CaptionDirection::Left => {
                    let cw = hwpunit_to_px(c.width as i32, self.dpi);
                    (0.0, cw + caption_spacing)
                }
                _ => (0.0, 0.0),
            }
        } else {
            (0.0, 0.0)
        };
        // [Issue #2075] restrictInPage(flow_with_text, HWP5 attr bit 13) 하단 클램프.
        // layout_body_picture(PR #2033, 이슈 #2032)에는 이 클램프가 있으나 도형 경로엔
        // 빠져 있었다("layout_body_picture와 동일 로직" 주석과 달리 미갱신). vert=Para +
        // 큰 vertOffset + restrictInPage=on 인 floating 도형이 페이지 밖 좌표로 계산되면
        // 어느 페이지에도 그려지지 않아 완전 소실됐다. 표/그림 동등 로직과 동일 시멘틱으로
        // 캡션 포함 프레임 하단이 단 영역을 넘으면 안으로 끌어들인다(상단 bleed 는 유지).
        // restrictInPage=off 는 현행 유지(한컴 정합: 쪽 영역 이탈 허용).
        let shape_y = if !common.treat_as_char
            && common.flow_with_text
            && matches!(common.vert_rel_to, crate::model::shape::VertRelTo::Para)
            // 머리말·꼬리말 도형은 본문 흐름에 참여하지 않는다. 구분선처럼
            // 밴드 밖으로 뻗는 개체를 밴드 높이에 맞추면 유효한 문단 오프셋이
            // 사라져 제목을 가로지른다. 본문 개체의 단 내부 제한만 적용한다.
            && !matches!(
                parent.node_type,
                RenderNodeType::Header | RenderNodeType::Footer
            ) {
            let total_h = captioned_shape_height_px(shape_h, &caption_opt, self.dpi);
            let body_bottom = col_area.y + col_area.height - total_h;
            shape_y.min(body_bottom.max(col_area.y))
        } else {
            shape_y
        };
        let adjusted_shape_x = shape_x + caption_left_offset;
        let adjusted_shape_y = shape_y + caption_top_offset;
        // [hwpx-cowork] 2026-11-26 R5A: 쪽 나눔이 쓴 배치 기록(그리기는 기록을 읽기만 —이 있으면
        // 다시 계산한 차지 상자 원점(잉크 − 공통 차지 상자 occupied_box 의 안쪽 몫)과 견주고, 다르면 기록 원점 + 안쪽 몫에 놓는다
        // (`record_check` — 불일치 수는 진단 통계). 본문 단의 떠 있는 도형만(기록 열쇠는 본문 문단 번호).
        let (adjusted_shape_x, adjusted_shape_y, shape_y) = if !common.treat_as_char
            && stored_frame_origin.is_none()
            && inline_pos.is_none()
            && matches!(parent.node_type, RenderNodeType::Column(_))
        {
            let record = self.placement_records.borrow().get(&(para_index, control_index)).cloned();
            match record {
                Some(record) => {
                    let occupied = crate::renderer::object_alignment::OccupiedBox::shape(
                        shape,
                        shape_w,
                        shape_h,
                        caption,
                        caption_height,
                        self.dpi,
                    );
                    // 잉크는 기록 원점에서 바깥 여백 + 캡션 몫만큼 안쪽이다. 평행 그림자의 왼·위 몫으로는 들이지 않는다 — 한/글 2022 값
                    // x·y 가 본체 자리와 같다(floats2 fl2-shadow-empty-lt 8504,11900 · tacobj-shadow-float 8504,36080, 왼위 −600: 그림자는
                    // 차지 크기에만 든다). 글자처럼 도형의 들임은 떠 있는 도형에서 실측이 없다.
                    let (inner_left, inner_top) = (
                        occupied.margin.left + occupied.caption.left,
                        occupied.margin.top + occupied.caption.top,
                    );
                    match crate::renderer::page_placement_list::record_check(
                        &record,
                        para_index,
                        control_index,
                        adjusted_shape_x - inner_left,
                        adjusted_shape_y - inner_top,
                        self.dpi,
                    ) {
                        Some((x, y)) => (x + inner_left, y + inner_top, y + inner_top - caption_top_offset),
                        None => {
                    // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — object.record.shape_missing
                    crate::renderer::layout_trace_log::render_fallback("object.record.shape_missing", para_index);
                    (adjusted_shape_x, adjusted_shape_y, shape_y)
                }
                    }
                }
                None => (adjusted_shape_x, adjusted_shape_y, shape_y),
            }
        } else {
            (adjusted_shape_x, adjusted_shape_y, shape_y)
        };

        // 도형 타입별 렌더 노드 생성
        self.layout_shape_object(
            tree,
            parent,
            shape,
            adjusted_shape_x,
            adjusted_shape_y,
            shape_w,
            shape_h,
            section_index,
            para_index,
            control_index,
            styles,
            bin_data_content,
            overflow_map,
            &[],
            None, // [Task #1138] 본문 도형 — 셀 정보 없음
            false,
        );

        if matches!(shape, ShapeObject::Ole(_)) && !common.treat_as_char && para.text.is_empty() {
            push_ole_empty_para_end_anchor(
                tree,
                parent,
                adjusted_shape_x + shape_w,
                adjusted_shape_y,
                para,
                section_index,
                para_index,
                styles,
            );
        }

        // 묶음 자식의 글줄은 셀 주소를 소유하며 바깥의 빈 본문 문단을 대신하지 않는다.
        // 조판이 생략한 host 줄의 캐럿은 확정된 본문 흐름 원점에 남긴다. 개체 bbox나 자식
        // 글상자 좌표로 추측하지 않고 기존 숨은 문단 표시기를 재사용하며 전진·인쇄는 바꾸지 않는다.
        if matches!(shape, ShapeObject::Group(_))
            && !common.treat_as_char
            && para.text.trim().is_empty()
            // 머리말·꼬리말·각주의 전용 편집 주소를 본문 주소로 만들지 않는다.
            && matches!(parent.node_type, RenderNodeType::Column(_) | RenderNodeType::Body { .. })
        {
            fn has_body_caret(node: &RenderNode, section: usize, para: usize) -> bool {
                matches!(&node.node_type, RenderNodeType::TextRun(run)
                    if run.section_index == Some(section) && run.para_index == Some(para)
                    && run.cell_context.is_none() && run.char_start.is_some())
                    || node
                        .children
                        .iter()
                        .any(|child| has_body_caret(child, section, para))
            }
            if !has_body_caret(parent, section_index, para_index) {
                let composed = compose_paragraph(para);
                self.layout_hidden_paragraph_marker(
                    tree,
                    parent,
                    para,
                    "",
                    &composed,
                    styles,
                    col_area,
                    para_y,
                    section_index,
                    para_index,
                );
            }
        }

        // 캡션 렌더링
        if let Some(caption) = caption {
            use crate::model::shape::CaptionVertAlign;
            let (cap_x, cap_w, cap_y) = match caption.direction {
                CaptionDirection::Top => (adjusted_shape_x, shape_w, shape_y),
                CaptionDirection::Bottom => (
                    adjusted_shape_x,
                    shape_w,
                    adjusted_shape_y + shape_h + caption_spacing,
                ),
                CaptionDirection::Left | CaptionDirection::Right => {
                    let cw = hwpunit_to_px(caption.width as i32, self.dpi);
                    let cx = if caption.direction == CaptionDirection::Left {
                        shape_x
                    } else {
                        adjusted_shape_x + shape_w + caption_spacing
                    };
                    // Left/Right 캡션의 세로 정렬
                    let cy = match caption.vert_align {
                        CaptionVertAlign::Top => adjusted_shape_y,
                        CaptionVertAlign::Center => {
                            adjusted_shape_y + (shape_h - caption_height).max(0.0) / 2.0
                        }
                        CaptionVertAlign::Bottom => {
                            adjusted_shape_y + (shape_h - caption_height).max(0.0)
                        }
                    };
                    (cx, cw, cy)
                }
            };
            self.layout_caption(
                tree,
                parent,
                caption,
                styles,
                col_area,
                cap_x,
                cap_w,
                cap_y,
                &mut crate::renderer::AutoNumberCounter::new(),
                bin_data_content,
                None,
                CaptionOwner::new(
                    Some(section_index),
                    Some(para_index),
                    Some(control_index),
                    CaptionControlKind::Shape,
                ),
            );
        }
    }

    /// 회전이 있는 그룹 자식 도형을 전체 아핀 변환으로 렌더링한다.
    /// HWPX/HWP renderingInfo is already composed within the top-level group
    /// coordinate system. Apply only that top-level group anchor; nested group
    /// bboxes are structural and must not be applied as another translation.
    /// sa: 자식의 ShapeComponentAttr (아핀 행렬 포함)
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn layout_group_child_affine(
        &self,
        tree: &mut PageLayoutContext,
        parent: &mut RenderNode,
        child: &crate::model::shape::ShapeObject,
        group_origin_x: f64,
        group_origin_y: f64,
        sa: &crate::model::shape::ShapeComponentAttr,
        section_index: usize,
        para_index: usize,
        control_index: usize,
        styles: &ResolvedStyleSet,
        bin_data_content: &[BinDataContent],
        parent_cell_path: &[CellPathEntry],
    ) {
        use crate::model::shape::ShapeObject;

        // 아핀 변환: (x', y') = (a*x + b*y + tx, c*x + d*y + ty)
        // x, y는 원본 좌표(HWP units), 결과는 그룹 로컬 좌표(HWP units)
        // [hwpx-cowork] 2026-11-30 K12b: 점은 그리기 틀의 C·p 하나(`draw_frame`). 이 길은 회전 행렬 자식만 온다
        // (부르는 곳이 `has_rotation` 으로 고름) — 틀이 없으면(유한하지 않은 행렬) 그리지 않는다.
        let Some(frame) = draw_frame(sa, None) else {
            return;
        };

        // HWP 좌표를 아핀 변환 후 페이지 절대 좌표(px)로 변환하는 헬퍼.
        let transform_pt = |ox: f64, oy: f64| -> (f64, f64) {
            let (gx, gy) = frame.point(ox, oy);
            (
                group_origin_x + hwpunit_to_px(gx as i32, self.dpi),
                group_origin_y + hwpunit_to_px(gy as i32, self.dpi),
            )
        };

        match child {
            ShapeObject::Polygon(poly) => {
                let (style, gradient) = drawing_to_shape_style(&poly.drawing, self.dpi);
                let mut commands = Vec::new();
                let mut min_x = f64::MAX;
                let mut min_y = f64::MAX;
                let mut max_x = f64::MIN;
                let mut max_y = f64::MIN;
                for (i, pt) in poly.points.iter().enumerate() {
                    let (px, py) = transform_pt(pt.x as f64, pt.y as f64);
                    min_x = min_x.min(px);
                    min_y = min_y.min(py);
                    max_x = max_x.max(px);
                    max_y = max_y.max(py);
                    if i == 0 {
                        commands.push(PathCommand::MoveTo(px, py));
                    } else {
                        commands.push(PathCommand::LineTo(px, py));
                    }
                }
                if poly.points.len() >= 3 {
                    let first = &poly.points[0];
                    let last = &poly.points[poly.points.len() - 1];
                    if first.x == last.x && first.y == last.y {
                        commands.push(PathCommand::ClosePath);
                    }
                }
                let bbox_w = (max_x - min_x).max(0.0);
                let bbox_h = (max_y - min_y).max(0.0);
                let node_id = tree.next_id();
                let mut path_node = PathNode::new(commands, style, gradient);
                path_stroke_arrows::publish(&mut path_node, &poly.drawing);
                let node = RenderNode::new(
                    node_id,
                    RenderNodeType::Path(path_node),
                    BoundingBox::new(min_x, min_y, bbox_w, bbox_h),
                );
                parent.children.push(node);
            }
            ShapeObject::Line(line) => {
                let (x1, y1) = transform_pt(line.start.x as f64, line.start.y as f64);
                let (x2, y2) = transform_pt(line.end.x as f64, line.end.y as f64);
                let node_id = tree.next_id();
                let (mut kind, bbox) =
                    affine_line::rendered_line(line, (x1, y1), (x2, y2), self.dpi);
                if let RenderNodeType::Line(rendered) = &mut kind {
                    rendered.section_index = Some(section_index);
                    rendered.para_index = Some(para_index);
                    rendered.control_index = Some(control_index);
                }
                let node = RenderNode::new(node_id, kind, bbox);
                parent.children.push(node);
            }
            ShapeObject::Curve(curve) => {
                let (style, gradient) = drawing_to_shape_style(&curve.drawing, self.dpi);
                let commands = curve_geometry::commands(curve, |ox, oy| {
                    // 보간한 원본 단위를 정수로 잘라 접선과 변환 배율을 바꾸지 않는다.
                    let (gx, gy) = frame.point(ox, oy);
                    (
                        group_origin_x + gx * self.dpi / 7200.0,
                        group_origin_y + gy * self.dpi / 7200.0,
                    )
                });
                let Some(bbox) = curve_geometry::control_bounds(&commands) else {
                    return;
                };
                let node_id = tree.next_id();
                let mut path_node = PathNode::new(commands, style, gradient);
                path_stroke_arrows::publish(&mut path_node, &curve.drawing);
                let node = RenderNode::new(node_id, RenderNodeType::Path(path_node), bbox);
                parent.children.push(node);
            }
            ShapeObject::Rectangle(rect) => {
                // 회전된 사각형: 4꼭짓점을 아핀 변환하여 다각형으로 렌더링
                let ow = sa.original_width as f64;
                let oh = sa.original_height as f64;
                let corners = [(0.0, 0.0), (ow, 0.0), (ow, oh), (0.0, oh)];
                let (style, gradient) = drawing_to_shape_style(&rect.drawing, self.dpi);
                let mut commands = Vec::new();
                let mut min_x = f64::MAX;
                let mut min_y = f64::MAX;
                let mut max_x = f64::MIN;
                let mut max_y = f64::MIN;
                for (i, &(ox, oy)) in corners.iter().enumerate() {
                    let (px, py) = transform_pt(ox, oy);
                    min_x = min_x.min(px);
                    min_y = min_y.min(py);
                    max_x = max_x.max(px);
                    max_y = max_y.max(py);
                    if i == 0 {
                        commands.push(PathCommand::MoveTo(px, py));
                    } else {
                        commands.push(PathCommand::LineTo(px, py));
                    }
                }
                commands.push(PathCommand::ClosePath);
                let node_id = tree.next_id();
                let node = RenderNode::new(
                    node_id,
                    RenderNodeType::Path(PathNode::new(commands, style, gradient)),
                    BoundingBox::new(
                        min_x,
                        min_y,
                        (max_x - min_x).max(0.0),
                        (max_y - min_y).max(0.0),
                    ),
                );
                parent.children.push(node);
            }
            ShapeObject::Ellipse(ellipse) => {
                // 회전된 타원: 원래 상자에 내접한 타원을 베지어 4개로 만들어 아핀 변환한다.
                // 아핀 변환은 베지어 제어점에 그대로 적용되므로 모양이 정확히 유지된다.
                // 두 모서리 AABB 폴백은 회전 타원을 축 정렬 타원으로 찌그러뜨렸다.
                const K: f64 = 0.552_284_749_830_793_4;
                let (rx, ry) = (
                    sa.original_width as f64 / 2.0,
                    sa.original_height as f64 / 2.0,
                );
                let pt = |ux: f64, uy: f64| transform_pt(rx + rx * ux, ry + ry * uy);
                let quarters = [
                    [(1.0, K), (K, 1.0), (0.0, 1.0)],
                    [(-K, 1.0), (-1.0, K), (-1.0, 0.0)],
                    [(-1.0, -K), (-K, -1.0), (0.0, -1.0)],
                    [(K, -1.0), (1.0, -K), (1.0, 0.0)],
                ];
                let start = pt(1.0, 0.0);
                let mut commands = vec![PathCommand::MoveTo(start.0, start.1)];
                let (mut min_x, mut min_y, mut max_x, mut max_y) =
                    (start.0, start.1, start.0, start.1);
                for q in quarters {
                    let [c1, c2, end] = q.map(|(ux, uy)| pt(ux, uy));
                    commands.push(PathCommand::CurveTo(c1.0, c1.1, c2.0, c2.1, end.0, end.1));
                    for (px, py) in [c1, c2, end] {
                        min_x = min_x.min(px);
                        min_y = min_y.min(py);
                        max_x = max_x.max(px);
                        max_y = max_y.max(py);
                    }
                }
                commands.push(PathCommand::ClosePath);
                let (style, gradient) = drawing_to_shape_style(&ellipse.drawing, self.dpi);
                let node_id = tree.next_id();
                parent.children.push(RenderNode::new(
                    node_id,
                    RenderNodeType::Path(PathNode::new(commands, style, gradient)),
                    BoundingBox::new(min_x, min_y, max_x - min_x, max_y - min_y),
                ));
            }
            _ => {
                // 그 외 도형(타원, 호, 그림 등): 기본 AABB 방식 폴백
                // [hwpx-cowork] 2026-11-04 회전된 자식은 네 모서리의 AABB 를 넘기고, 도형 쪽
                // (`rotated_shape_frame(sa, None)`)이 그 안에서 회전 상자를 되살린다.
                let (ow, oh) = (sa.original_width as f64, sa.original_height as f64);
                let pts = [
                    transform_pt(0.0, 0.0),
                    transform_pt(ow, 0.0),
                    transform_pt(ow, oh),
                    transform_pt(0.0, oh),
                ];
                let pts = if matches!(child, ShapeObject::Picture(_)) {
                    [pts[0], pts[2], pts[2], pts[0]]
                } else {
                    pts
                };
                let child_x = pts.iter().map(|p| p.0).fold(f64::MAX, f64::min);
                let child_y = pts.iter().map(|p| p.1).fold(f64::MAX, f64::min);
                let child_w = pts.iter().map(|p| p.0).fold(f64::MIN, f64::max) - child_x;
                let child_h = pts.iter().map(|p| p.1).fold(f64::MIN, f64::max) - child_y;
                let empty_map = std::collections::HashMap::new();
                self.layout_shape_object(
                    tree,
                    parent,
                    child,
                    child_x,
                    child_y,
                    child_w,
                    child_h,
                    section_index,
                    para_index,
                    control_index,
                    styles,
                    bin_data_content,
                    &empty_map,
                    parent_cell_path,
                    None, // [Task #1138] TODO: layout_group_child_affine 에 cell ctx propagate (별도 후속)
                    true,
                );
            }
        }
    }

    /// 개별 ShapeObject를 렌더 노드로 변환한다.
    /// base_x/y는 도형의 절대 좌표, w/h는 도형 크기.
    /// parent_cell_path: 중첩 글상자/표에서 상위 경로 (최상위 도형이면 빈 슬라이스)
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn layout_shape_object(
        &self,
        tree: &mut PageLayoutContext,
        parent: &mut RenderNode,
        shape: &crate::model::shape::ShapeObject,
        base_x: f64,
        base_y: f64,
        w: f64,
        h: f64,
        section_index: usize,
        para_index: usize,
        control_index: usize,
        styles: &ResolvedStyleSet,
        bin_data_content: &[BinDataContent],
        overflow_map: &std::collections::HashMap<(usize, usize), Vec<Paragraph>>,
        parent_cell_path: &[CellPathEntry],
        // [Task #1138] 표 셀 내 도형인 경우: (cell_idx, cell_para_idx, outer_table_ctrl_idx)
        table_cell_ref: Option<(usize, usize, usize)>,
        // 그룹 자식은 renderingInfo 행렬로 이미 위치/대칭이 반영되어 있으므로
        // ShapeComponentAttr의 flip/rotation을 다시 SVG transform으로 적용하지 않는다.
        matrix_positioned: bool,
    ) {
        self.layout_shape_object_with_group_origin(
            tree,
            parent,
            shape,
            base_x,
            base_y,
            w,
            h,
            section_index,
            para_index,
            control_index,
            styles,
            bin_data_content,
            overflow_map,
            parent_cell_path,
            table_cell_ref,
            matrix_positioned,
            None,
        );
    }

    /// 일반/연결 직선의 한 점을 HWP5 `renderingInfo` 좌표계로 변환한다.
    ///
    /// 보통의 양수 축척은 호출부가 이미 `render_w/original_size`로 적용한다. 다만
    /// 음수 축척·이동·전단이 있는 경우에는 그 절댓값만 쓰면 시작과 끝이 뒤집혀
    /// 화살표의 방향까지 반대가 된다. 묶음 자식은 이미 별도 affine 경로를 지나므로
    /// 여기서는 top-level 직선만 보정한다.
    fn line_point_in_rendering_frame(
        &self,
        line: &crate::model::shape::LineShape,
        render_x: f64,
        render_y: f64,
        sx: f64,
        sy: f64,
        matrix_positioned: bool,
        x: i32,
        y: i32,
    ) -> (f64, f64) {
        let sa = &line.drawing.shape_attr;
        // [hwpx-cowork] 2026-11-04 sz 와 어긋난 회전 행렬은 한/글처럼 쓰지 않는다.
        let rotation_ok = line_rotation_matches_size(
            sa,
            sx * sa.original_width as f64,
            sy * sa.original_height as f64,
        );
        let uses_signed_affine = !matrix_positioned
            && (source_line_frame::owns_axis_rotation(line)
                || sa.render_sx < 0.0
                || sa.render_sy < 0.0
                || sa.render_b.abs() > 1e-6
                || sa.render_c.abs() > 1e-6
                || sa.render_tx.abs() > 1e-6
                || sa.render_ty.abs() > 1e-6);
        // [hwpx-cowork] 2026-11-30 K12b: 끝점은 그리기 틀의 C·p 하나(`draw_frame`, 유한하지 않은 행렬이면 틀 없음).
        let frame = draw_frame(sa, None);
        if let (true, Some(f)) = (uses_signed_affine, frame.as_ref()) {
            let (x_hu, y_hu) = f.point(f64::from(x), f64::from(y));
            return (
                render_x + x_hu * self.dpi / crate::renderer::HWPUNIT_PER_INCH,
                render_y + y_hu * self.dpi / crate::renderer::HWPUNIT_PER_INCH,
            );
        }

        let (point_x, point_y, sx, sy) = group_point_frame(
            frame.as_ref(),
            matrix_positioned,
            (render_x, render_y),
            (
                hwpunit_to_px(sa.original_width as i32, self.dpi) * sx,
                hwpunit_to_px(sa.original_height as i32, self.dpi) * sy,
            ),
            (sx, sy),
        );
        (
            point_x + hwpunit_to_px(x, self.dpi) * sx,
            point_y + hwpunit_to_px(y, self.dpi) * sy,
        )
    }

    /// 일반 직선의 두 끝점을 HWP5 `renderingInfo` 좌표계로 변환한다.
    fn line_endpoints_in_rendering_frame(
        &self,
        line: &crate::model::shape::LineShape,
        render_x: f64,
        render_y: f64,
        sx: f64,
        sy: f64,
        matrix_positioned: bool,
    ) -> ((f64, f64), (f64, f64)) {
        line_direction::endpoints(
            line.started_right_or_bottom,
            self.line_point_in_rendering_frame(
                line,
                render_x,
                render_y,
                sx,
                sy,
                matrix_positioned,
                line.start.x,
                line.start.y,
            ),
            self.line_point_in_rendering_frame(
                line,
                render_x,
                render_y,
                sx,
                sy,
                matrix_positioned,
                line.end.x,
                line.end.y,
            ),
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn layout_shape_object_with_group_origin(
        &self,
        tree: &mut PageLayoutContext,
        parent: &mut RenderNode,
        shape: &crate::model::shape::ShapeObject,
        base_x: f64,
        base_y: f64,
        w: f64,
        h: f64,
        section_index: usize,
        para_index: usize,
        control_index: usize,
        styles: &ResolvedStyleSet,
        bin_data_content: &[BinDataContent],
        overflow_map: &std::collections::HashMap<(usize, usize), Vec<Paragraph>>,
        parent_cell_path: &[CellPathEntry],
        // [Task #1138] 표 셀 내 도형인 경우: (cell_idx, cell_para_idx, outer_table_ctrl_idx)
        table_cell_ref: Option<(usize, usize, usize)>,
        // 그룹 자식은 renderingInfo 행렬로 이미 위치/대칭이 반영되어 있으므로
        // ShapeComponentAttr의 flip/rotation을 다시 SVG transform으로 적용하지 않는다.
        matrix_positioned: bool,
        inherited_group_origin: Option<(f64, f64)>,
    ) {
        use crate::model::shape::ShapeObject;

        // [hwpx-cowork] 2026-11-04 orgSz 0×0: 한/글은 배율 sz/orgSz 가 inf/nan 이 되어 그리지 않는다
        // (shapes d1 `orgSz 0`, textbox b044 — 재저장 scaMatrix 에 inf·-nan(ind) 를 그대로 씀).
        // 그림은 없지만 한/글 재저장본에는 안 글 저장 줄이 남는다 — 렌더 트리에는 안 글 줄을 두고
        // 상자 선·채움을 없애고 글 영역 clip 을 높이 0 으로 해 보이지 않게 한다.
        if !matches!(shape, ShapeObject::Picture(_) | ShapeObject::Group(_)) {
            let sa = shape.shape_attr();
            if sa.original_width_was_zero && sa.original_height_was_zero {
                let mut hidden = shape.clone();
                {
                    let sa = hidden.shape_attr_mut();
                    sa.original_width_was_zero = false;
                    sa.original_height_was_zero = false;
                }
                if let Some(d) = hidden.drawing_mut() {
                    d.border_line.attr &= !0x3F;
                    d.fill = crate::model::style::Fill::default();
                    d.shadow_type = 0;
                }
                let before = parent.children.len();
                self.layout_shape_object_with_group_origin(
                    tree,
                    parent,
                    &hidden,
                    base_x,
                    base_y,
                    w,
                    h,
                    section_index,
                    para_index,
                    control_index,
                    styles,
                    bin_data_content,
                    overflow_map,
                    parent_cell_path,
                    table_cell_ref,
                    matrix_positioned,
                    inherited_group_origin,
                );
                for node in parent.children[before..].iter_mut() {
                    for child in node.children.iter_mut() {
                        if matches!(child.node_type, RenderNodeType::TextBox) {
                            child.bbox.height = 0.0;
                        }
                    }
                }
                return;
            }
        }

        // [hwpx-cowork] 2026-11-04 평행 그림자(PARELLEL_*) — 한/글 2022 실측(scratch/r5-objects-b/
        // probe/sh, var-sweep shapes d2a·d2b): 그림자 = sz 상자 모양을 그림자 색으로 채운 사본,
        // 어긋남 d = offset + 600·방향(RIGHT/BOTTOM +, LEFT/TOP −). 도형과 그림자를 합친 범위의
        // 왼쪽 위가 개체 자리에 오도록 d < 0 이면 도형을 −d 만큼 옮긴다(RB −1000 → 도형 +400).
        if !matrix_positioned && inherited_group_origin.is_none() {
            if let Some((dx_hu, dy_hu)) = shape.drawing().and_then(parallel_shadow_offset_hu) {
                let to_px = |v: f64| v * self.dpi / crate::renderer::HWPUNIT_PER_INCH;
                let (dx, dy) = (to_px(dx_hu), to_px(dy_hu));
                let (sx, sy) = ((-dx).max(0.0), (-dy).max(0.0));
                let mut main = shape.clone();
                let mut shadow = shape.clone();
                if let Some(d) = main.drawing_mut() {
                    d.shadow_type = 0;
                }
                let shadow_is_line = matches!(shadow, ShapeObject::Line(_));
                if let Some(d) = shadow.drawing_mut() {
                    let color = d.shadow_color;
                    let is_line = d.fill.solid.is_none() && d.fill.fill_type == FillType::None;
                    d.shadow_type = 0;
                    d.text_box = None;
                    d.caption = None;
                    d.fill = crate::model::style::Fill {
                        fill_type: FillType::Solid,
                        solid: Some(crate::model::style::SolidFill {
                            background_color: color & 0x00FF_FFFF,
                            pattern_color: 0,
                            pattern_type: 0,
                        }),
                        gradient: None,
                        image: None,
                        alpha: d.shadow_alpha,
                    };
                    if shadow_is_line || is_line {
                        d.border_line.color = color;
                    } else {
                        d.border_line.attr &= !0x3F;
                    }
                }
                for (s, ox, oy) in [(&shadow, sx + dx, sy + dy), (&main, sx, sy)] {
                    self.layout_shape_object_with_group_origin(
                        tree,
                        parent,
                        s,
                        base_x + ox,
                        base_y + oy,
                        w,
                        h,
                        section_index,
                        para_index,
                        control_index,
                        styles,
                        bin_data_content,
                        overflow_map,
                        parent_cell_path,
                        table_cell_ref,
                        matrix_positioned,
                        inherited_group_origin,
                    );
                }
                return;
            }
        }

        // 공통: 회전/대칭 정보 추출
        // [hwpx-cowork] 2026-11-04 회전은 angle 이 아니라 renderingInfo 행렬로 정한다
        // (`rotated_shape_frame`). angle 만 있고 행렬에 회전이 없으면 한/글처럼 돌리지 않는다.
        // 묶음은 자식 행렬에 회전이 이미 들어 있어 묶음 자체는 돌리지 않는다.
        // 한/글은 OLE·차트의 flip·rotationInfo 를 무시한다(그림 그대로, 재저장 때 0 — var-sweep chart-ole oleOnly_2).
        let px_to_hu = crate::renderer::HWPUNIT_PER_INCH / self.dpi;
        let rotated_frame = if matches!(
            shape,
            ShapeObject::Line(_) | ShapeObject::Group(_) | ShapeObject::Picture(_) | ShapeObject::Ole(_)
        ) {
            None
        } else if matrix_positioned {
            // 묶음 자식(회전 행렬): 호출부가 변환된 상자(AABB)를 넘긴다.
            rotated_shape_frame(shape.shape_attr(), None)
        } else {
            rotated_shape_frame(shape.shape_attr(), Some((w * px_to_hu, h * px_to_hu)))
        };
        let transform = if let (true, Some((_, _, _, _, theta, vflip))) =
            (matrix_positioned, rotated_frame)
        {
            ShapeTransform {
                rotation: theta,
                horz_flip: false,
                vert_flip: vflip,
                // [hwpx-cowork] 비그림 도형은 회전 전 그림 프레임 비율을 쓰지 않는다.
                image_frame_ratio: None,
            }
        } else if matrix_positioned || matches!(shape, ShapeObject::Ole(_)) {
            ShapeTransform::default()
        } else if matches!(shape, ShapeObject::Picture(_)) {
            extract_shape_transform(shape.shape_attr())
        } else if let Some((_, _, _, _, theta, vflip)) = rotated_frame {
            ShapeTransform {
                rotation: theta,
                horz_flip: false,
                vert_flip: vflip,
                image_frame_ratio: None,
            }
        } else if matches!(shape, ShapeObject::Group(_))
            || (matches!(shape, ShapeObject::Line(_))
                && rendering_has_rotation(shape.shape_attr()))
        {
            ShapeTransform::default()
        } else {
            ShapeTransform {
                rotation: 0.0,
                ..extract_shape_transform(shape.shape_attr())
            }
        };

        // [Task #1138] 표 셀 내 도형 식별을 위한 cell 정보 추출 (helper)
        let cell_index = table_cell_ref.map(|(ci, _, _)| ci);
        let cell_para_index = table_cell_ref.map(|(_, cpi, _)| cpi);
        let outer_table_control_index = table_cell_ref.map(|(_, _, otci)| otci);

        // 회전/대칭이 있으면 current 크기로 중앙 배치
        // 그렇지 않으면 호출자가 전달한 w, h를 그대로 사용
        // (그룹 자식은 호출자가 render_sx/sy로 스케일 적용 후 w,h 전달)
        // [hwpx-cowork] 2026-11-04 HWPX 개체는 curSz 로 다시 크기를 잡지 않는다(한/글: 크기 = sz — r5/sizes).
        let (render_x, render_y, render_w, render_h) = if let Some((cx, cy, bw, bh, _, _)) =
            rotated_frame
        {
            let (bw, bh) = (bw / px_to_hu, bh / px_to_hu);
            (
                base_x + cx / px_to_hu - bw / 2.0,
                base_y + cy / px_to_hu - bh / 2.0,
                bw,
                bh,
            )
        } else if matches!(shape, ShapeObject::Picture(_))
            && transform.has_transform()
            && !shape.common().hwpx_size_rule
        {
            let sa = shape.shape_attr();
            let cur_w = hwpunit_to_px(sa.current_width as i32, self.dpi);
            let cur_h = hwpunit_to_px(sa.current_height as i32, self.dpi);
            if cur_w > 0.0 && cur_h > 0.0 {
                let cx = base_x + w / 2.0;
                let cy = base_y + h / 2.0;
                (cx - cur_w / 2.0, cy - cur_h / 2.0, cur_w, cur_h)
            } else {
                (base_x, base_y, w, h)
            }
        } else {
            (base_x, base_y, w, h)
        };

        match shape {
            ShapeObject::Rectangle(rect) => {
                let (mut style, gradient) = drawing_to_shape_style(&rect.drawing, self.dpi);
                // 기존 글상자 보정만 적용한다. 일반 사각형의 선은 원본 스타일을 따른다.
                if should_suppress_group_textbox_construction_stroke(&rect.drawing) {
                    style.stroke_color = None;
                    style.stroke_width = 0.0;
                }
                // [hwpx-cowork] 글맵시: 채우기·선은 글자 것 — 상자는 칠하지 않고 글을 넣는다(아래 append_textart_text)
                let gradient = if rect.textart.is_some() {
                    style.fill_color = None;
                    style.pattern = None;
                    style.stroke_color = None;
                    style.stroke_width = 0.0;
                    style.shadow = None;
                    None
                } else {
                    gradient
                };
                // [hwpx-cowork] 2026-11-04 글 없는 HWPX 사각형은 한/글처럼 꼭짓점 × (sz/orgSz) + transMatrix 이동 자리에 그린다.
                let (render_x, render_y, render_w, render_h) = if rect.drawing.text_box.is_none() {
                    let xs = rect.x_coords.map(f64::from);
                    let ys = rect.y_coords.map(f64::from);
                    hwpx_geometry_draw_box(shape, &transform, (render_x, render_y, render_w, render_h), &xs, &ys, self.dpi)
                } else {
                    (render_x, render_y, render_w, render_h)
                };
                let round_px = if rect.round_rate > 0 {
                    // 한컴 곡률 50%는 반원이다. 짧은 변의 절반이 반지름이며,
                    // 백분율을 적용한 뒤 다시 2로 나누면 50%도 둥근 모서리에 그친다.
                    (rect.round_rate as f64 / 100.0) * render_w.min(render_h)
                } else {
                    0.0
                };
                let node_id = tree.next_id();
                let mut node = RenderNode::new(
                    node_id,
                    RenderNodeType::Rectangle(RectangleNode {
                        section_index: Some(section_index),
                        para_index: Some(para_index),
                        control_index: Some(control_index),
                        transform,
                        cell_index,
                        cell_para_index,
                        outer_table_control_index,
                        drawing_border_width_hu: (rect.drawing.border_line.outline_style == 0
                            && rect.drawing.fill.image.is_none())
                        .then_some(rect.drawing.border_line.width),
                        ..RectangleNode::new(round_px, style, gradient)
                    }),
                    outline_bbox(&rect.drawing, render_x, render_y, render_w, render_h, self.dpi),
                );
                // 이미지 채우기가 있으면 자식으로 이미지 노드 추가
                self.add_image_fill_node(
                    tree,
                    &mut node,
                    &rect.drawing,
                    render_x,
                    render_y,
                    render_w,
                    render_h,
                    bin_data_content,
                );
                if rect.textart.is_some() {
                    super::textart::append_textart_text(
                        tree,
                        &mut node,
                        rect,
                        (render_x, render_y, render_w, render_h),
                        section_index,
                        para_index,
                    );
                } else {
                    compound_rectangle::append_border(tree, &mut node, &rect.drawing);
                }
                // TextBox가 있으면 자식으로 텍스트 레이아웃
                self.layout_textbox_content(
                    tree,
                    &mut node,
                    &rect.drawing,
                    render_x,
                    render_y,
                    render_w,
                    render_h,
                    section_index,
                    para_index,
                    control_index,
                    styles,
                    bin_data_content,
                    overflow_map,
                    parent_cell_path,
                    shape.common().treat_as_char,
                    matrix_positioned,
                    textbox_vpos_origin_hu(shape.common(), matrix_positioned),
                );
                // [hwpx-cowork] 2026-11-04 크기 고정(protect=1) 글상자는 넘친 글을 상자 경계에서
                // 잘라 그린다(한/글 textbox 검정 b015·b019·b093~95·b153·c168·h190). 글 영역 clip 을
                // 상자 세로 범위로 되돌린다(relax_textbox_clip_to_content 가 넓힌 것을 좁힘).
                if shape.common().size_protect && !matrix_positioned {
                    let (top, bottom) = (render_y, render_y + render_h);
                    for child in node.children.iter_mut() {
                        if matches!(child.node_type, RenderNodeType::TextBox) {
                            let y0 = child.bbox.y.max(top);
                            let y1 = (child.bbox.y + child.bbox.height).min(bottom);
                            if y1 > y0 {
                                child.bbox.y = y0;
                                child.bbox.height = y1 - y0;
                            }
                        }
                    }
                }
                node.set_rectangle_control_kind(rect.control_kind());
                parent.children.push(node);
            }
            ShapeObject::Line(line) => {
                // 선 종류 "없음"(0)은 그리지 않는다. 사각형 등은 drawing_to_shape_style 이
                // 같은 규칙으로 테두리를 끈다. 노드는 남겨 개체 질의·선택은 유지한다.
                let line_visible = line.drawing.border_line.attr & 0x3F != 0;
                let sa = &line.drawing.shape_attr;
                let sx = if sa.original_width > 0 {
                    render_w / hwpunit_to_px(sa.original_width as i32, self.dpi)
                } else {
                    1.0
                };
                let sy = if sa.original_height > 0 {
                    render_h / hwpunit_to_px(sa.original_height as i32, self.dpi)
                } else {
                    1.0
                };

                // 선 없음은 남은 두께·화살촉 정보로 가시 직선이 되지 않는다.
                // 회전된 묶음 자식과 같은 경로 표현을 사용하고 소유·선택 영역은
                // 보존한다. 일반 직선의 최소 두께 fallback까지 내려가지 않는다.
                if line.drawing.border_line.attr & 0x3F == 0
                    && line
                        .connector
                        .as_ref()
                        .is_none_or(|connector| connector.control_points.is_empty())
                {
                    let (start, end) = self.line_endpoints_in_rendering_frame(
                        line,
                        render_x,
                        render_y,
                        sx,
                        sy,
                        matrix_positioned,
                    );
                    let (mut kind, bbox) = affine_line::rendered_line(line, start, end, self.dpi);
                    if let RenderNodeType::Path(path) = &mut kind {
                        path.section_index = Some(section_index);
                        path.para_index = Some(para_index);
                        path.control_index = Some(control_index);
                        path.transform = transform;
                        path.cell_index = cell_index;
                        path.cell_para_index = cell_para_index;
                        path.outer_table_control_index = outer_table_control_index;
                    }
                    parent
                        .children
                        .push(RenderNode::new(tree.next_id(), kind, bbox));
                    return;
                }

                // 연결선: 제어점이 있으면 Path로, 없으면 Line으로 렌더링
                if let Some(ref conn) = line.connector {
                    if !conn.control_points.is_empty() {
                        let line_style = connector_line_style(&line.drawing, conn.link_type);
                        // 제어점으로 경로 생성
                        let mut commands = Vec::new();
                        let (conn_x1, conn_y1) = self.line_point_in_rendering_frame(
                            line,
                            render_x,
                            render_y,
                            sx,
                            sy,
                            matrix_positioned,
                            line.start.x,
                            line.start.y,
                        );
                        let (conn_x2, conn_y2) = self.line_point_in_rendering_frame(
                            line,
                            render_x,
                            render_y,
                            sx,
                            sy,
                            matrix_positioned,
                            line.end.x,
                            line.end.y,
                        );
                        let connector_point_xy =
                            |cp: &crate::model::shape::ConnectorControlPoint| {
                                self.line_point_in_rendering_frame(
                                    line,
                                    render_x,
                                    render_y,
                                    sx,
                                    sy,
                                    matrix_positioned,
                                    cp.x,
                                    cp.y,
                                )
                            };
                        let first_control_is_start = conn
                            .control_points
                            .first()
                            .map(|cp| cp.point_type == 3)
                            .unwrap_or(false);
                        let last_control_is_end = conn
                            .control_points
                            .last()
                            .map(|cp| cp.point_type == 26)
                            .unwrap_or(false);
                        let (path_start_x, path_start_y) = if first_control_is_start {
                            connector_point_xy(&conn.control_points[0])
                        } else {
                            (conn_x1, conn_y1)
                        };
                        let mut path_end_x = conn_x2;
                        let mut path_end_y = conn_y2;
                        commands.push(PathCommand::MoveTo(path_start_x, path_start_y));

                        if conn.link_type.is_arc() {
                            // 곡선 연결선: 제어점(type=2)을 bezier 제어점으로, 나머지는 앵커로 사용
                            let cps = &conn.control_points;
                            let end_x = conn_x2;
                            let end_y = conn_y2;
                            // type=2인 제어점만 추출
                            let ctrl_pts: Vec<(f64, f64)> = cps
                                .iter()
                                .filter(|cp| cp.point_type == 2)
                                .map(connector_point_xy)
                                .collect();
                            match ctrl_pts.len() {
                                0 => {
                                    // 제어점 없음 → 직선
                                    commands.push(PathCommand::LineTo(end_x, end_y));
                                }
                                1 => {
                                    // 제어점 1개 → quadratic bezier (cubic으로 변환)
                                    let (qx, qy) = ctrl_pts[0];
                                    let (sx0, sy0) = match commands.last() {
                                        Some(PathCommand::MoveTo(x, y)) => (*x, *y),
                                        _ => (render_x, render_y),
                                    };
                                    // Q→C 변환: C = (S + 2*Q)/3, (2*Q + E)/3, E
                                    let cx1 = (sx0 + 2.0 * qx) / 3.0;
                                    let cy1 = (sy0 + 2.0 * qy) / 3.0;
                                    let cx2 = (2.0 * qx + end_x) / 3.0;
                                    let cy2 = (2.0 * qy + end_y) / 3.0;
                                    commands.push(PathCommand::CurveTo(
                                        cx1, cy1, cx2, cy2, end_x, end_y,
                                    ));
                                }
                                2 => {
                                    // 제어점 2개 → cubic bezier
                                    let (cx1, cy1) = ctrl_pts[0];
                                    let (cx2, cy2) = ctrl_pts[1];
                                    commands.push(PathCommand::CurveTo(
                                        cx1, cy1, cx2, cy2, end_x, end_y,
                                    ));
                                }
                                _ => {
                                    // 3개 이상 → 여러 cubic bezier 세그먼트
                                    let mut i = 0;
                                    while i + 1 < ctrl_pts.len() {
                                        let (cx1, cy1) = ctrl_pts[i];
                                        let (cx2, cy2) = ctrl_pts[i + 1];
                                        let (ex, ey) = if i + 2 < ctrl_pts.len() {
                                            (
                                                (cx2 + ctrl_pts[i + 2].0) / 2.0,
                                                (cy2 + ctrl_pts[i + 2].1) / 2.0,
                                            )
                                        } else {
                                            (end_x, end_y)
                                        };
                                        commands
                                            .push(PathCommand::CurveTo(cx1, cy1, cx2, cy2, ex, ey));
                                        i += 2;
                                    }
                                }
                            }
                        } else {
                            for cp in conn.control_points.iter().skip(if first_control_is_start {
                                1
                            } else {
                                0
                            }) {
                                let (cpx, cpy) = connector_point_xy(cp);
                                commands.push(PathCommand::LineTo(cpx, cpy));
                                path_end_x = cpx;
                                path_end_y = cpy;
                            }
                            if !last_control_is_end {
                                commands.push(PathCommand::LineTo(conn_x2, conn_y2));
                                path_end_x = conn_x2;
                                path_end_y = conn_y2;
                            }
                        }

                        // 비표시 연결선도 원본 제어점·선택 끝점을 유지한다.
                        // 직선 fallback으로 바꾸지 않고 획·화살촉만 제외한다.
                        let line_visible = line.drawing.border_line.attr & 0x3F != 0;
                        let style = if line_visible {
                            ShapeStyle {
                                stroke_color: Some(line_style.color),
                                stroke_width: line_style.width,
                                stroke_dash: line_style.dash.clone(),
                                fill_color: None,
                                ..Default::default()
                            }
                        } else {
                            ShapeStyle::default()
                        };
                        let node_id = tree.next_id();
                        let mut path_node = PathNode::new(commands, style, None);
                        path_node.section_index = Some(section_index);
                        path_node.para_index = Some(para_index);
                        path_node.control_index = Some(control_index);
                        path_node.transform = transform;
                        path_node.cell_index = cell_index;
                        path_node.cell_para_index = cell_para_index;
                        path_node.outer_table_control_index = outer_table_control_index;
                        // 연결선: 시작/끝 좌표 (선 선택 방식용) + 화살표
                        path_node.connector_endpoints =
                            Some((path_start_x, path_start_y, path_end_x, path_end_y));
                        if line_visible
                            && (line_style.start_arrow != super::super::ArrowStyle::None
                                || line_style.end_arrow != super::super::ArrowStyle::None)
                        {
                            path_node.line_style = Some(line_style);
                        }
                        let mut node = RenderNode::new(
                            node_id,
                            RenderNodeType::Path(path_node),
                            BoundingBox::new(render_x, render_y, render_w, render_h),
                        );
                        node.visible = line_visible;
                        parent.children.push(node);
                    } else {
                        // 제어점 없는 연결선 → 직선으로 렌더링
                        let line_style = connector_line_style(&line.drawing, conn.link_type);
                        let ((x1, y1), (x2, y2)) = self.line_endpoints_in_rendering_frame(
                            line,
                            render_x,
                            render_y,
                            sx,
                            sy,
                            matrix_positioned,
                        );
                        let node_id = tree.next_id();
                        let mut line_node = LineNode::new(x1, y1, x2, y2, line_style);
                        line_node.section_index = Some(section_index);
                        line_node.para_index = Some(para_index);
                        line_node.control_index = Some(control_index);
                        line_node.transform = transform;
                        line_node.cell_index = cell_index;
                        line_node.cell_para_index = cell_para_index;
                        line_node.outer_table_control_index = outer_table_control_index;
                        let mut node = RenderNode::new(
                            node_id,
                            RenderNodeType::Line(line_node),
                            BoundingBox::new(render_x, render_y, render_w, render_h),
                        );
                        node.visible = line_visible;
                        parent.children.push(node);
                    }
                } else {
                    // 일반 직선
                    let line_style = drawing_to_line_style(&line.drawing);
                    let ((x1, y1), (x2, y2)) = self.line_endpoints_in_rendering_frame(
                        line,
                        render_x,
                        render_y,
                        sx,
                        sy,
                        matrix_positioned,
                    );
                    let node_id = tree.next_id();
                    let mut line_node = LineNode::new(x1, y1, x2, y2, line_style);
                    line_node.section_index = Some(section_index);
                    line_node.para_index = Some(para_index);
                    line_node.control_index = Some(control_index);
                    line_node.transform = transform;
                    line_node.cell_index = cell_index;
                    line_node.cell_para_index = cell_para_index;
                    line_node.outer_table_control_index = outer_table_control_index;
                    let mut node = RenderNode::new(
                        node_id,
                        RenderNodeType::Line(line_node),
                        BoundingBox::new(render_x, render_y, render_w, render_h),
                    );
                    node.visible = line_visible;
                    parent.children.push(node);
                }
            }
            ShapeObject::Ellipse(ellipse) => {
                let (style, gradient) = drawing_to_shape_style(&ellipse.drawing, self.dpi);
                // [hwpx-cowork] 2026-11-04 글 없는 HWPX 타원은 center ± 축(ax1·ax2) × (sz/orgSz) + transMatrix 이동 자리.
                let (render_x, render_y, render_w, render_h) = if ellipse.drawing.text_box.is_none() {
                    let (c, a1, a2) = (ellipse.center, ellipse.axis1, ellipse.axis2);
                    let rx = (f64::from(a1.x) - f64::from(c.x)).abs().max((f64::from(a2.x) - f64::from(c.x)).abs());
                    let ry = (f64::from(a1.y) - f64::from(c.y)).abs().max((f64::from(a2.y) - f64::from(c.y)).abs());
                    let (cx, cy) = (f64::from(c.x), f64::from(c.y));
                    hwpx_geometry_draw_box(
                        shape,
                        &transform,
                        (render_x, render_y, render_w, render_h),
                        &[cx - rx, cx + rx],
                        &[cy - ry, cy + ry],
                        self.dpi,
                    )
                } else {
                    (render_x, render_y, render_w, render_h)
                };
                let node_id = tree.next_id();
                let mut ell_node = EllipseNode::new(style, gradient);
                ell_node.section_index = Some(section_index);
                ell_node.para_index = Some(para_index);
                ell_node.control_index = Some(control_index);
                ell_node.transform = transform;
                ell_node.cell_index = cell_index;
                ell_node.cell_para_index = cell_para_index;
                ell_node.outer_table_control_index = outer_table_control_index;
                let mut node = RenderNode::new(
                    node_id,
                    RenderNodeType::Ellipse(ell_node),
                    outline_bbox(&ellipse.drawing, render_x, render_y, render_w, render_h, self.dpi),
                );
                self.add_image_fill_node(
                    tree,
                    &mut node,
                    &ellipse.drawing,
                    render_x,
                    render_y,
                    render_w,
                    render_h,
                    bin_data_content,
                );
                let empty_map = std::collections::HashMap::new();
                self.layout_textbox_content(
                    tree,
                    &mut node,
                    &ellipse.drawing,
                    render_x,
                    render_y,
                    render_w,
                    render_h,
                    section_index,
                    para_index,
                    control_index,
                    styles,
                    bin_data_content,
                    &empty_map,
                    parent_cell_path,
                    shape.common().treat_as_char,
                    matrix_positioned,
                    textbox_vpos_origin_hu(shape.common(), matrix_positioned),
                );
                parent.children.push(node);
            }
            ShapeObject::Arc(arc) => {
                let (style, gradient) = drawing_to_shape_style(&arc.drawing, self.dpi);
                // 호(Arc) 좌표 계산: center, axis1, axis2를 렌더 좌표로 변환
                let sa = &arc.drawing.shape_attr;
                let sx = if sa.original_width > 0 {
                    render_w / hwpunit_to_px(sa.original_width as i32, self.dpi)
                } else {
                    1.0
                };
                let sy = if sa.original_height > 0 {
                    render_h / hwpunit_to_px(sa.original_height as i32, self.dpi)
                } else {
                    1.0
                };

                let cx = render_x + hwpunit_to_px(arc.center.x, self.dpi) * sx;
                let cy = render_y + hwpunit_to_px(arc.center.y, self.dpi) * sy;
                let ax1 = render_x + hwpunit_to_px(arc.axis1.x, self.dpi) * sx;
                let ay1 = render_y + hwpunit_to_px(arc.axis1.y, self.dpi) * sy;
                let ax2 = render_x + hwpunit_to_px(arc.axis2.x, self.dpi) * sx;
                let ay2 = render_y + hwpunit_to_px(arc.axis2.y, self.dpi) * sy;

                // center→axis 벡터
                let dx1 = ax1 - cx;
                let dy1 = ay1 - cy;
                let dx2 = ax2 - cx;
                let dy2 = ay2 - cy;

                // 타원 반지름을 axis 좌표 기반으로 계산
                // axis1/axis2가 정확히 축 위에 있으면 각각의 축 반지름 사용
                let (ell_rx, ell_ry) = {
                    let r1 = (dx1 * dx1 + dy1 * dy1).sqrt();
                    let r2 = (dx2 * dx2 + dy2 * dy2).sqrt();
                    if r1 > 0.1 && r2 > 0.1 {
                        // axis1, axis2가 직교축 위에 있다면 rx, ry 분리 가능
                        let a1 = dy1.atan2(dx1);
                        let a2 = dy2.atan2(dx2);
                        let a1_abs = a1.abs();
                        let a2_abs = a2.abs();
                        // axis1이 y축 근처(90° 또는 -90°)이고 axis2가 x축 근처(0° 또는 180°)
                        if (a1_abs - std::f64::consts::FRAC_PI_2).abs() < 0.3 && a2_abs < 0.3 {
                            (r2, r1) // axis2→rx, axis1→ry
                        } else if a1_abs < 0.3 && (a2_abs - std::f64::consts::FRAC_PI_2).abs() < 0.3
                        {
                            (r1, r2) // axis1→rx, axis2→ry
                        } else {
                            (r1.max(r2), r1.min(r2))
                        }
                    } else {
                        (render_w / 2.0, render_h / 2.0)
                    }
                };

                // 각도 계산 (SVG 좌표계: Y-down)
                let angle1 = dy1.atan2(dx1);
                let angle2 = dy2.atan2(dx2);

                // axis1→axis2 방향: 반시계 방향(SVG 좌표) = sweep=0
                // 각도 차이로 large_arc 결정
                let mut sweep_angle = angle1 - angle2;
                if sweep_angle < 0.0 {
                    sweep_angle += 2.0 * std::f64::consts::PI;
                }
                let large_arc = sweep_angle > std::f64::consts::PI;

                let mut commands = Vec::new();
                commands.push(PathCommand::MoveTo(ax1, ay1));
                commands.push(PathCommand::ArcTo(
                    ell_rx, ell_ry, 0.0, large_arc, false, ax2, ay2,
                ));

                match arc.arc_type {
                    1 => {
                        // 부채꼴 (Pie/CircularSector): 호 → 중심 → 시작점 → 닫기
                        commands.push(PathCommand::LineTo(cx, cy));
                        commands.push(PathCommand::ClosePath);
                    }
                    2 => {
                        // 활 (Bow/Chord): 호 끝점 → 시작점 직선 → 닫기
                        commands.push(PathCommand::ClosePath);
                    }
                    _ => {
                        // 호 (Arc): 열린 곡선 (닫지 않음)
                    }
                }

                // [hwpx-cowork] 2026-11-04 보통 호(NORMAL)의 채움은 부채꼴(중심 포함)이고 선만 열린
                // 호다 — 한/글 COM 으로 30° 돌린 호의 채움 범위가 중심점까지 닿음(probe rot_hg
                // `arc 30`). 돌리지 않은 상자에서는 활꼴과 범위가 같아 드러나지 않았다.
                // 대칭(flip) 표시가 붙은 호는 한/글 채움 모양을 아직 재지 못했다 — 종전(활꼴)대로 둔다
                // (var-sweep d1 `arc: flip v` 는 종전 경로로 맞음).
                let (style, gradient) = if arc.arc_type == 0
                    && !transform.horz_flip
                    && !transform.vert_flip
                    && (style.fill_color.is_some() || gradient.is_some() || style.pattern.is_some())
                {
                    let mut fill_cmds = commands.clone();
                    fill_cmds.push(PathCommand::LineTo(cx, cy));
                    fill_cmds.push(PathCommand::ClosePath);
                    let mut fill_style = style.clone();
                    fill_style.stroke_color = None;
                    fill_style.stroke_width = 0.0;
                    let mut fill_node = PathNode::new(fill_cmds, fill_style, gradient);
                    fill_node.section_index = Some(section_index);
                    fill_node.para_index = Some(para_index);
                    fill_node.control_index = Some(control_index);
                    fill_node.transform = transform;
                    fill_node.cell_index = cell_index;
                    fill_node.cell_para_index = cell_para_index;
                    fill_node.outer_table_control_index = outer_table_control_index;
                    let fid = tree.next_id();
                    parent.children.push(RenderNode::new(
                        fid,
                        RenderNodeType::Path(fill_node),
                        BoundingBox::new(render_x, render_y, render_w, render_h),
                    ));
                    let mut stroke_style = style;
                    stroke_style.fill_color = None;
                    stroke_style.pattern = None;
                    (stroke_style, None)
                } else {
                    (style, gradient)
                };

                let node_id = tree.next_id();
                let mut path_node = PathNode::new(commands, style, gradient);
                path_node.section_index = Some(section_index);
                path_node.para_index = Some(para_index);
                path_node.control_index = Some(control_index);
                path_node.transform = transform;
                path_node.cell_index = cell_index;
                path_node.cell_para_index = cell_para_index;
                path_node.outer_table_control_index = outer_table_control_index;
                let node = RenderNode::new(
                    node_id,
                    RenderNodeType::Path(path_node),
                    BoundingBox::new(render_x, render_y, render_w, render_h),
                );
                parent.children.push(node);
            }
            ShapeObject::Polygon(poly) => {
                let (style, gradient) = drawing_to_shape_style(&poly.drawing, self.dpi);
                // 꼭짓점 좌표를 PathCommand로 변환 (원본→렌더 스케일링 적용)
                let sa = &poly.drawing.shape_attr;
                // 저장 행렬은 원본 꼭짓점의 최종 변환이다. 독립 도형도 묶음
                // 자식과 같이 한 번만 적용하며 current 크기·회전을 다시 합치지 않는다.
                let source_affine = !matrix_positioned
                    && (sa.has_saved_affine_geometry() || poly.affine_edit_reference.is_some());
                let sx = if sa.original_width > 0 {
                    render_w / hwpunit_to_px(sa.original_width as i32, self.dpi)
                } else {
                    1.0
                };
                let sy = if sa.original_height > 0 {
                    render_h / hwpunit_to_px(sa.original_height as i32, self.dpi)
                } else {
                    1.0
                };
                // [hwpx-cowork] 2026-11-30 K12b: 점 원점·저장 아핀 점은 그리기 틀 하나에서.
                let frame = draw_frame(sa, None);
                let (point_x, point_y, sx, sy) = group_point_frame(
                    frame.as_ref(),
                    matrix_positioned,
                    (render_x, render_y),
                    (render_w, render_h),
                    (sx, sy),
                );
                let mut commands = Vec::new();
                let mut path_bounds = (
                    f64::INFINITY,
                    f64::INFINITY,
                    f64::NEG_INFINITY,
                    f64::NEG_INFINITY,
                );
                for (i, pt) in poly.points.iter().enumerate() {
                    let (px, py) = if let (true, Some(f)) = (source_affine, frame.as_ref()) {
                        let (gx, gy) = f.point(f64::from(pt.x), f64::from(pt.y));
                        let unit = self.dpi / crate::renderer::HWPUNIT_PER_INCH;
                        (base_x + gx * unit, base_y + gy * unit)
                    } else {
                        (
                            point_x + hwpunit_to_px(pt.x, self.dpi) * sx,
                            point_y + hwpunit_to_px(pt.y, self.dpi) * sy,
                        )
                    };
                    path_bounds.0 = path_bounds.0.min(px);
                    path_bounds.1 = path_bounds.1.min(py);
                    path_bounds.2 = path_bounds.2.max(px);
                    path_bounds.3 = path_bounds.3.max(py);
                    if i == 0 {
                        commands.push(PathCommand::MoveTo(px, py));
                    } else {
                        commands.push(PathCommand::LineTo(px, py));
                    }
                }
                // 첫 점과 끝 점이 같으면 닫힌 다각형, 다르면 열린 폴리라인
                if poly.points.len() >= 3 {
                    let first = &poly.points[0];
                    let last = &poly.points[poly.points.len() - 1];
                    if first.x == last.x && first.y == last.y {
                        commands.push(PathCommand::ClosePath);
                    }
                }
                // 변환된 꼭짓점과 hit-test 상자는 같은 최종 경계를 소비한다.
                let (paint_x, paint_y, paint_w, paint_h) =
                    if source_affine && !poly.points.is_empty() {
                        (
                            path_bounds.0,
                            path_bounds.1,
                            path_bounds.2 - path_bounds.0,
                            path_bounds.3 - path_bounds.1,
                        )
                    } else {
                        (render_x, render_y, render_w, render_h)
                    };
                let node_id = tree.next_id();
                let mut path_node = PathNode::new(commands, style, gradient);
                path_stroke_arrows::publish(&mut path_node, &poly.drawing);
                path_node.section_index = Some(section_index);
                path_node.para_index = Some(para_index);
                path_node.control_index = Some(control_index);
                path_node.transform = if source_affine {
                    ShapeTransform::default()
                } else {
                    transform
                };
                path_node.cell_index = cell_index;
                path_node.cell_para_index = cell_para_index;
                path_node.outer_table_control_index = outer_table_control_index;
                let mut node = RenderNode::new(
                    node_id,
                    RenderNodeType::Path(path_node),
                    BoundingBox::new(paint_x, paint_y, paint_w, paint_h),
                );
                self.add_image_fill_node(
                    tree,
                    &mut node,
                    &poly.drawing,
                    paint_x,
                    paint_y,
                    paint_w,
                    paint_h,
                    bin_data_content,
                );
                let empty_map = std::collections::HashMap::new();
                self.layout_textbox_content(
                    tree,
                    &mut node,
                    &poly.drawing,
                    base_x,
                    base_y,
                    w,
                    h,
                    section_index,
                    para_index,
                    control_index,
                    styles,
                    bin_data_content,
                    &empty_map,
                    parent_cell_path,
                    shape.common().treat_as_char,
                    matrix_positioned,
                    textbox_vpos_origin_hu(shape.common(), matrix_positioned),
                );
                parent.children.push(node);
            }
            ShapeObject::Curve(curve) => {
                let (style, gradient) = drawing_to_shape_style(&curve.drawing, self.dpi);
                let sa = &curve.drawing.shape_attr;
                let sx = if sa.original_width > 0 {
                    render_w / hwpunit_to_px(sa.original_width as i32, self.dpi)
                } else {
                    1.0
                };
                let sy = if sa.original_height > 0 {
                    render_h / hwpunit_to_px(sa.original_height as i32, self.dpi)
                } else {
                    1.0
                };
                let (point_x, point_y, sx, sy) = group_point_frame(
                    draw_frame(sa, None).as_ref(),
                    matrix_positioned,
                    (render_x, render_y),
                    (render_w, render_h),
                    (sx, sy),
                );
                let commands = self.curve_to_path_commands_scaled(curve, point_x, point_y, sx, sy);
                let node_id = tree.next_id();
                let mut path_node = PathNode::new(commands, style, gradient);
                path_stroke_arrows::publish(&mut path_node, &curve.drawing);
                path_node.section_index = Some(section_index);
                path_node.para_index = Some(para_index);
                path_node.control_index = Some(control_index);
                path_node.transform = transform;
                path_node.cell_index = cell_index;
                path_node.cell_para_index = cell_para_index;
                path_node.outer_table_control_index = outer_table_control_index;
                let mut node = RenderNode::new(
                    node_id,
                    RenderNodeType::Path(path_node),
                    BoundingBox::new(render_x, render_y, render_w, render_h),
                );
                self.add_image_fill_node(
                    tree,
                    &mut node,
                    &curve.drawing,
                    render_x,
                    render_y,
                    render_w,
                    render_h,
                    bin_data_content,
                );
                let empty_map = std::collections::HashMap::new();
                self.layout_textbox_content(
                    tree,
                    &mut node,
                    &curve.drawing,
                    base_x,
                    base_y,
                    w,
                    h,
                    section_index,
                    para_index,
                    control_index,
                    styles,
                    bin_data_content,
                    &empty_map,
                    parent_cell_path,
                    shape.common().treat_as_char,
                    matrix_positioned,
                    textbox_vpos_origin_hu(shape.common(), matrix_positioned),
                );
                parent.children.push(node);
            }
            ShapeObject::Group(group) => {
                // 묶음 개체: Group 컨테이너 노드로 감싸서 hittest 시 하나의 개체로 선택되도록 함
                let group_id = tree.next_id();
                let group_origin = inherited_group_origin.unwrap_or({
                    if group.shape_attr.group_level == 0 {
                        (base_x, base_y)
                    } else {
                        (0.0, 0.0)
                    }
                });
                let mut group_node = RenderNode::new(
                    group_id,
                    RenderNodeType::Group(GroupNode {
                        paint_transform: None,
                        section_index: Some(section_index),
                        para_index: Some(para_index),
                        control_index: Some(control_index),
                    }),
                    BoundingBox::new(base_x, base_y, w, h),
                );
                // [hwpx-cowork] 2026-11-04 묶음 맞춤(한/글 2022 실측, var-sweep d3b): 자식 범위
                // = 자식 행렬 C × orgSz 상자의 합(자식 offset 은 무시)을 묶음 sz 에 맞춰 늘이고
                // 줄인다(범위 왼쪽 위 → 묶음 원점). 한/글이 다시 저장한 묶음은 자식 행렬에 이미
                // 맞춤이 들어 있어 K = 1 이다. 편집기·생성기가 만든(맞춤 전) 묶음만 바뀐다.
                let fitted_children = if inherited_group_origin.is_none()
                    && group.shape_attr.group_level == 0
                    && !group.children.iter().any(|c| matches!(c, ShapeObject::Group(_)))
                {
                    fit_group_children_to_size(
                        &group.children,
                        w * crate::renderer::HWPUNIT_PER_INCH / self.dpi,
                        h * crate::renderer::HWPUNIT_PER_INCH / self.dpi,
                    )
                } else {
                    None
                };
                let children = fitted_children.as_ref().unwrap_or(&group.children);
                let mut textbox_offset = 0;
                for child in children {
                    let first_child = group_node.children.len();
                    let sa = child.shape_attr();
                    // [hwpx-cowork] 2026-11-30 K12b: 자식 자리·회전 여부는 그리기 틀 하나에서.
                    let child_frame = draw_frame(sa, None);
                    let has_rotation = child_frame.is_some_and(|f| f.has_rotation());

                    if has_rotation {
                        self.layout_group_child_affine(
                            tree,
                            &mut group_node,
                            child,
                            group_origin.0,
                            group_origin.1,
                            sa,
                            section_index,
                            para_index,
                            control_index,
                            styles,
                            bin_data_content,
                            parent_cell_path,
                        );
                    } else {
                        // render_tx/ty와 render_sx/sy에는 top-level group 로컬 좌표계
                        // 안에서 그룹 스케일/이동/flip이 합성되어 있다. top-level group
                        // anchor만 더하고, nested group bbox는 다시 더하지 않는다. 음수
                        // scale이면 tx는 오른쪽/아래쪽 모서리일 수 있으므로 두 변환
                        // 모서리의 min/max로 실제 bbox를 만든다.
                        let ((x0, y0), (x1, y1)) = child_frame.map_or(((0.0, 0.0), (0.0, 0.0)), |f| {
                            let (ow, oh) = f.org_size_hu;
                            (f.point(0.0, 0.0), f.point(ow, oh))
                        });
                        let child_x = group_origin.0 + hwpunit_to_px(x0.min(x1) as i32, self.dpi);
                        let child_y = group_origin.1 + hwpunit_to_px(y0.min(y1) as i32, self.dpi);
                        let child_w = hwpunit_to_px((x1 - x0).abs() as i32, self.dpi);
                        let child_h = hwpunit_to_px((y1 - y0).abs() as i32, self.dpi);
                        let empty_map = std::collections::HashMap::new();
                        self.layout_shape_object_with_group_origin(
                            tree,
                            &mut group_node,
                            child,
                            child_x,
                            child_y,
                            child_w,
                            child_h,
                            section_index,
                            para_index,
                            control_index,
                            styles,
                            bin_data_content,
                            &empty_map,
                            parent_cell_path,
                            table_cell_ref, // [Task #1138] 그룹 자식 — 부모와 같은 셀 컨텍스트
                            true,
                            Some(group_origin),
                        );
                    }
                    if textbox_offset > 0 {
                        for rendered in &mut group_node.children[first_child..] {
                            offset_group_textbox_sources(
                                rendered,
                                parent_cell_path.len(),
                                textbox_offset,
                            );
                        }
                    }
                    textbox_offset += child.textbox_shape_count();
                }
                parent.children.push(group_node);
            }
            ShapeObject::Picture(pic) => {
                // 그룹 내 그림: common이 비어있으므로 w, h(shape_attr 기반)를 직접 사용
                let bin_data_id = pic.image_attr.bin_data_id;
                let image_data = find_bin_data_bytes(bin_data_content, bin_data_id);
                // [#5568] 그림 자르기(crop)를 본문 경로와 동일하게 싣는다. 묶음은
                // 원본 하나를 imgClip 띠로 나눠 쓰는 문서가 있어(같은 bin_data 를
                // 자식마다 다른 영역으로), 빠뜨리면 원본 전체가 대상 상자에
                // 압착된다(비율 파괴). 렌더러의 crop 분기는 이 두 필드만 소비한다.
                let crop = pic.render_crop_rect();
                let original_size_hu = pic.crop_reference_size();
                let img_id = tree.next_id();
                let img_node = RenderNode::new(
                    img_id,
                    RenderNodeType::Image(ImageNode {
                        transform,
                        crop,
                        original_size_hu,
                        effect: pic.image_attr.effect,
                        brightness: pic.image_attr.brightness,
                        contrast: pic.image_attr.contrast,
                        opacity: pic.image_attr.opacity(),
                        text_wrap: Some(pic.common.text_wrap),
                        external_path: pic.image_attr.external_path.clone(),
                        ..ImageNode::new(bin_data_id, image_data)
                    }),
                    BoundingBox::new(render_x, render_y, render_w, render_h),
                );
                self.append_picture_image_node(tree, parent, pic, img_node);
            }
            ShapeObject::Chart(chart) => {
                // Task #195: 차트 placeholder (점선 테두리 + "차트" 라벨)
                let _chart = chart;
                let node_id = tree.next_id();
                let node = RenderNode::new(
                    node_id,
                    RenderNodeType::Placeholder(
                        crate::renderer::render_tree::PlaceholderNode::new(
                            0xFFE8F0FE,
                            0xFF4A90E2,
                            "차트 (Chart)".to_string(),
                        ),
                    ),
                    BoundingBox::new(render_x, render_y, render_w, render_h),
                );
                parent.children.push(node);
            }
            ShapeObject::Ole(ole) => {
                // Task #195 단계 8: BinData에서 OOXML 차트 시도 → 성공 시 네이티브 SVG 렌더
                // [#4694] 표 셀은 parent_cell_path 가 아니라 table_cell_ref 로 온다(#1138).
                // ole 노드의 컨테이너 문맥 방출용으로 한 경로에 합친다 — 상위 경로 뒤에 셀 항목.
                let ole_container_path: Vec<CellPathEntry> = {
                    let mut p = parent_cell_path.to_vec();
                    if let Some((cell_idx, cell_para_idx, outer_ctrl)) = table_cell_ref {
                        p.push(CellPathEntry {
                            control_index: outer_ctrl,
                            cell_index: cell_idx,
                            cell_para_index: cell_para_idx,
                            text_direction: 0,
                        });
                    }
                    p
                };
                let mut rendered = false;
                // [#5582] legacy 차트 `Contents` 파싱 실패는 최종 판정이 아니라 폴백
                // 사유다 — 라벨만 기억하고 EMF/WMF/네이티브 이미지/hmapsi 폴백을
                // 계속 시도한다. 전부 실패했을 때만 이 라벨로 자리표시를 그린다.
                let mut chart_error_label: Option<String> = None;
                // [#2550] 상한 로드 1회 — 이하 분기가 같은 바이트를 공유한다 (기존 3중
                // 해제 제거 겸). 상한 초과는 아래 placeholder 폴백으로 접힌다.
                if let Some((content, ole_bytes)) =
                    find_bin_data(bin_data_content, ole.bin_data_id as u16).and_then(|content| {
                        content
                            .data
                            .load_limited(crate::model::bin_data::MAX_BIN_DATA_BYTES)
                            .map(|bytes| (content, bytes))
                    })
                {
                    // HWPX에서 주입된 OOXML 차트 XML 직접 경로 (CFB 컨테이너 없음)
                    if content.extension == "ooxml_chart" {
                        if let Some(mut chart) = crate::ooxml_chart::OoxmlChart::parse(&ole_bytes) {
                            if let Some(fallback) = ole.chart_switch_fallback.as_ref() {
                                if let Some(fallback_bytes) =
                                    find_bin_data(bin_data_content, fallback.bin_data_id as u16)
                                        .and_then(|item| {
                                            item.data.load_limited(
                                                crate::model::bin_data::MAX_BIN_DATA_BYTES,
                                            )
                                        })
                                {
                                    if let Some(container) =
                                        crate::parser::ole_container::parse_ole_container(
                                            &fallback_bytes,
                                        )
                                    {
                                        // 두 OOXML 사본이 다른 입력은 미리보기 색을 빌리지 않는다.
                                        if container.ooxml_chart.as_deref()
                                            == Some(ole_bytes.as_slice())
                                        {
                                            if let (Some(contents), Some(preview)) = (
                                                container.raw_contents.as_deref(),
                                                container.preview_emf.as_deref(),
                                            ) {
                                                crate::ole_chart::apply_preview_palette(
                                                    &mut chart, contents, preview, render_w,
                                                    render_h,
                                                );
                                            }
                                        }
                                    }
                                }
                            }
                            let svg_fragment = crate::ole_chart::render_ooxml_chart(
                                &chart,
                                [render_x, render_y, render_w, render_h],
                            );
                            push_ole_raw_svg_render_node(
                                tree,
                                parent,
                                BoundingBox::new(render_x, render_y, render_w, render_h),
                                svg_fragment,
                                section_index,
                                para_index,
                                control_index,
                                &ole_container_path,
                            );
                            rendered = true;
                        }
                    }
                    if !rendered {
                        if let Some(container) =
                            crate::parser::ole_container::parse_ole_container(&ole_bytes)
                        {
                            if let Some(ooxml_bytes) = container.ooxml_chart.as_ref() {
                                if let Some(mut chart) =
                                    crate::ooxml_chart::OoxmlChart::parse(ooxml_bytes)
                                {
                                    if let (Some(contents), Some(preview)) = (
                                        container.raw_contents.as_deref(),
                                        container.preview_emf.as_deref(),
                                    ) {
                                        crate::ole_chart::apply_preview_palette(
                                            &mut chart, contents, preview, render_w, render_h,
                                        );
                                    }
                                    let svg_fragment = crate::ole_chart::render_ooxml_chart(
                                        &chart,
                                        [render_x, render_y, render_w, render_h],
                                    );
                                    push_ole_raw_svg_render_node(
                                        tree,
                                        parent,
                                        BoundingBox::new(render_x, render_y, render_w, render_h),
                                        svg_fragment,
                                        section_index,
                                        para_index,
                                        control_index,
                                        &ole_container_path,
                                    );
                                    rendered = true;
                                }
                            }

                            // #1251: 레거시 HWP 차트의 Contents 스트림을 읽는다.
                            if !rendered {
                                if let Some(raw_contents) = container.raw_contents.as_ref() {
                                    match crate::ole_chart::parse_ole_chart_contents(raw_contents) {
                                        Ok(ole_chart) => {
                                            let svg_fragment =
                                                crate::ole_chart::render_ole_chart_svg_fragment_with_contents(
                                                    &ole_chart,
                                                    raw_contents,
                                                    [render_x, render_y, render_w, render_h],
                                                    ole.bin_data_id,
                                                );
                                            push_ole_raw_svg_render_node(
                                                tree,
                                                parent,
                                                BoundingBox::new(
                                                    render_x, render_y, render_w, render_h,
                                                ),
                                                svg_fragment,
                                                section_index,
                                                para_index,
                                                control_index,
                                                &ole_container_path,
                                            );
                                            rendered = true;
                                        }
                                        Err(error) => {
                                            // [#5582] 종전에는 여기서 자리표시를 그리고
                                            // 끝냈다 — `Contents` 를 가진 차트 아닌
                                            // 일반 OLE 가 갖고 있는 EMF/WMF 미리보기에
                                            // 도달하지 못해 개체가 화면에서 사라졌다
                                            // (36494613 실측: 개체 2개 자리표시 →
                                            // EMF 렌더 복원). 폴백 사유로 강등한다.
                                            chart_error_label = Some(ole_chart_fallback_label(
                                                error.stable_message(),
                                                ole.bin_data_id,
                                            ));
                                        }
                                    }
                                }
                            }

                            // Task #195 단계 14: OOXML 차트 부재 시 EMF 네이티브 SVG 폴백
                            if !rendered {
                                if let Some(emf_bytes) = container.preview_emf.as_ref() {
                                    let render_rect = (
                                        render_x as f32,
                                        render_y as f32,
                                        render_w as f32,
                                        render_h as f32,
                                    );
                                    if let Ok(svg_fragment) =
                                        crate::emf::convert_to_svg(emf_bytes, render_rect)
                                    {
                                        push_ole_raw_svg_render_node(
                                            tree,
                                            parent,
                                            BoundingBox::new(
                                                render_x, render_y, render_w, render_h,
                                            ),
                                            svg_fragment,
                                            section_index,
                                            para_index,
                                            control_index,
                                            &ole_container_path,
                                        );
                                        if let Some(node) = parent.children.last_mut() {
                                            if let RenderNodeType::RawSvg(raw) = &mut node.node_type
                                            {
                                                raw.emf_source =
                                                    Some(crate::emf::EmfReplaySource {
                                                        data: std::sync::Arc::from(
                                                            emf_bytes.as_slice(),
                                                        ),
                                                        render_rect,
                                                    });
                                            }
                                        }
                                        rendered = true;
                                    }
                                }
                            }

                            // [#3363] EMF 부재 시 WMF 프레젠테이션 폴백 — HWP3 내장
                            // OLE(글맵시 등)의 OlePres000 은 표준 WMF 다. 기존 WMF
                            // 그림 경로와 동일하게 SVG 로 변환해 data URI 로 배치한다.
                            if !rendered {
                                if let Some(wmf_bytes) = container.preview_wmf.as_ref() {
                                    if let Some(svg_bytes) =
                                        crate::renderer::svg::convert_wmf_to_svg(wmf_bytes)
                                    {
                                        use base64::Engine;
                                        let b64 = base64::engine::general_purpose::STANDARD
                                            .encode(&svg_bytes);
                                        let href = format!("data:image/svg+xml;base64,{}", b64);
                                        // OLE의 목적 extent는 WMF 창을 가로·세로 독립 환산한다.
                                        let svg_fragment = format!(
                                            "<image x=\"{:.2}\" y=\"{:.2}\" width=\"{:.2}\" height=\"{:.2}\" preserveAspectRatio=\"none\" xlink:href=\"{}\" href=\"{}\"/>",
                                            render_x, render_y, render_w, render_h, href, href
                                        );
                                        push_ole_raw_svg_render_node(
                                            tree,
                                            parent,
                                            BoundingBox::new(
                                                render_x, render_y, render_w, render_h,
                                            ),
                                            svg_fragment,
                                            section_index,
                                            para_index,
                                            control_index,
                                            &ole_container_path,
                                        );
                                        rendered = true;
                                    }
                                }
                            }

                            // 네이티브 임베딩 이미지(BMP/PNG/JPEG/GIF) 폴백
                            if !rendered {
                                if let Some((kind, bytes)) = container.native_image.as_ref() {
                                    use base64::Engine;
                                    // BMP → PNG 재인코딩 (SVG <image>는 data:image/bmp 미지원)
                                    let (render_bytes, render_mime): (
                                        std::borrow::Cow<[u8]>,
                                        &str,
                                    ) = if kind.mime() == "image/bmp" {
                                        match crate::renderer::svg::bmp_bytes_to_png_bytes(bytes) {
                                            Some(png) => {
                                                (std::borrow::Cow::Owned(png), "image/png")
                                            }
                                            None => (
                                                std::borrow::Cow::Borrowed(bytes.as_slice()),
                                                kind.mime(),
                                            ),
                                        }
                                    } else {
                                        (std::borrow::Cow::Borrowed(bytes.as_slice()), kind.mime())
                                    };
                                    let b64 = base64::engine::general_purpose::STANDARD
                                        .encode(&*render_bytes);
                                    let href = format!("data:{};base64,{}", render_mime, b64);
                                    let svg_fragment = format!(
                                    "<image x=\"{:.2}\" y=\"{:.2}\" width=\"{:.2}\" height=\"{:.2}\" preserveAspectRatio=\"xMidYMid meet\" xlink:href=\"{}\" href=\"{}\"/>",
                                    render_x, render_y, render_w, render_h, href, href
                                );
                                    push_ole_raw_svg_render_node(
                                        tree,
                                        parent,
                                        BoundingBox::new(render_x, render_y, render_w, render_h),
                                        svg_fragment,
                                        section_index,
                                        para_index,
                                        control_index,
                                        &ole_container_path,
                                    );
                                    rendered = true;
                                }
                            }

                            // [#5725] 미리보기 없는 한글 수식 OLE — `Contents` 봉투의
                            // 수식 스크립트를 기존 수식 렌더러(Control::Equation 경로와
                            // 동일)로 그린다. 코퍼스의 수식 OLE `OlePres000` 은 전부
                            // 28바이트 스텁이라 미리보기 폴백으로는 그릴 것이 없다 —
                            // 스크립트가 유일한 출처다 (10k 실측 8문서/39개체).
                            if !rendered {
                                if let Some(script) = container.raw_contents.as_deref().and_then(
                                    crate::parser::ole_container::parse_equation_contents_script,
                                ) {
                                    let tokens =
                                        super::super::equation::document_script::tokenize(&script);
                                    let ast =
                                        super::super::equation::parser::EqParser::for_document(
                                            tokens,
                                        )
                                        .parse();
                                    // 글자 크기는 개체 크기에 맞춘다 — 기준 10px 레이아웃의
                                    // 높이 비로 역산. (SVG/Skia 는 수식을 bbox 폭에만 맞춰
                                    // 가로 스케일하므로 세로는 여기서 맞아야 한다.)
                                    let base_layout =
                                        super::super::equation::layout::EqLayout::new(10.0)
                                            .layout(&ast);
                                    let font_size_px = if base_layout.height > 0.0 && render_h > 0.0
                                    {
                                        (10.0 * render_h / base_layout.height).clamp(2.0, 400.0)
                                    } else {
                                        10.0
                                    };
                                    let layout_box =
                                        super::super::equation::layout::EqLayout::new(font_size_px)
                                            .layout(&ast);
                                    let color_str =
                                        super::super::equation::svg_render::eq_color_to_svg(0);
                                    let svg_content =
                                        super::super::equation::svg_render::render_equation_svg(
                                            &layout_box,
                                            &color_str,
                                            font_size_px,
                                        );
                                    let eq_node = RenderNode::new(
                                        tree.next_id(),
                                        RenderNodeType::Equation(EquationNode {
                                            svg_content,
                                            layout_box,
                                            color_str,
                                            color: 0,
                                            script,
                                            font_size: font_size_px,
                                            section_index: Some(section_index),
                                            para_index: Some(para_index),
                                            control_index: Some(control_index),
                                            cell_index: table_cell_ref.map(|(c, _, _)| c),
                                            cell_para_index: table_cell_ref.map(|(_, p, _)| p),
                                            note_ref: None,
                                        }),
                                        BoundingBox::new(render_x, render_y, render_w, render_h),
                                    );
                                    parent.children.push(eq_node);
                                    rendered = true;
                                }
                            }

                            // [#5724] 미리보기 없는 그림(메타파일/비트맵) OLE —
                            // `CONTENTS` 가 곧 그림이다 (CompObj UserType=`그림 (메타
                            // 파일)`, ProgID=StaticMetafile 실측). 미리보기가 있으면 위
                            // EMF/WMF 폴백이 이미 소비했으므로, 이 갈래는 미리보기가
                            // 아예 없는 잔여만 구제한다 (10k 실측 WMF 8문서/11개체 +
                            // BMP 1문서/2개체). 기존 WMF 재생기가 placeable 헤더까지
                            // 자체 처리한다.
                            if !rendered {
                                if let Some(raw) = container.raw_contents.as_deref() {
                                    if crate::parser::ole_container::raw_contents_is_wmf(raw) {
                                        if let Some(svg_bytes) =
                                            crate::renderer::svg::convert_wmf_to_svg(raw)
                                        {
                                            use base64::Engine;
                                            let b64 = base64::engine::general_purpose::STANDARD
                                                .encode(&svg_bytes);
                                            let href = format!("data:image/svg+xml;base64,{}", b64);
                                            // OLE의 목적 extent는 WMF 창을 가로·세로 독립 환산한다.
                                            let svg_fragment = format!(
                                                "<image x=\"{:.2}\" y=\"{:.2}\" width=\"{:.2}\" height=\"{:.2}\" preserveAspectRatio=\"none\" xlink:href=\"{}\" href=\"{}\"/>",
                                                render_x, render_y, render_w, render_h, href, href
                                            );
                                            push_ole_raw_svg_render_node(
                                                tree,
                                                parent,
                                                BoundingBox::new(
                                                    render_x, render_y, render_w, render_h,
                                                ),
                                                svg_fragment,
                                                section_index,
                                                para_index,
                                                control_index,
                                                &ole_container_path,
                                            );
                                            rendered = true;
                                        }
                                    } else if let Some(contents_emf) =
                                        crate::parser::ole_container::contents_emf_payload(raw)
                                    {
                                        let render_rect = (
                                            render_x as f32,
                                            render_y as f32,
                                            render_w as f32,
                                            render_h as f32,
                                        );
                                        if let Ok(svg_fragment) =
                                            crate::emf::convert_to_svg(contents_emf, render_rect)
                                        {
                                            push_ole_raw_svg_render_node(
                                                tree,
                                                parent,
                                                BoundingBox::new(
                                                    render_x, render_y, render_w, render_h,
                                                ),
                                                svg_fragment,
                                                section_index,
                                                para_index,
                                                control_index,
                                                &ole_container_path,
                                            );
                                            if let Some(node) = parent.children.last_mut() {
                                                if let RenderNodeType::RawSvg(raw) =
                                                    &mut node.node_type
                                                {
                                                    raw.emf_source =
                                                        Some(crate::emf::EmfReplaySource {
                                                            data: std::sync::Arc::from(
                                                                contents_emf,
                                                            ),
                                                            render_rect,
                                                        });
                                                }
                                            }
                                            rendered = true;
                                        }
                                    } else if let Some((kind, bytes)) =
                                        crate::parser::ole_container::detect_native_image(raw)
                                    {
                                        use base64::Engine;
                                        // BMP → PNG 재인코딩 (SVG <image>는 data:image/bmp 미지원)
                                        let (render_bytes, render_mime): (
                                            std::borrow::Cow<[u8]>,
                                            &str,
                                        ) = if kind.mime() == "image/bmp" {
                                            match crate::renderer::svg::bmp_bytes_to_png_bytes(
                                                &bytes,
                                            ) {
                                                Some(png) => {
                                                    (std::borrow::Cow::Owned(png), "image/png")
                                                }
                                                None => (
                                                    std::borrow::Cow::Borrowed(bytes.as_slice()),
                                                    kind.mime(),
                                                ),
                                            }
                                        } else {
                                            (
                                                std::borrow::Cow::Borrowed(bytes.as_slice()),
                                                kind.mime(),
                                            )
                                        };
                                        let b64 = base64::engine::general_purpose::STANDARD
                                            .encode(&*render_bytes);
                                        let href = format!("data:{};base64,{}", render_mime, b64);
                                        let svg_fragment = format!(
                                            "<image x=\"{:.2}\" y=\"{:.2}\" width=\"{:.2}\" height=\"{:.2}\" preserveAspectRatio=\"xMidYMid meet\" xlink:href=\"{}\" href=\"{}\"/>",
                                            render_x, render_y, render_w, render_h, href, href
                                        );
                                        push_ole_raw_svg_render_node(
                                            tree,
                                            parent,
                                            BoundingBox::new(
                                                render_x, render_y, render_w, render_h,
                                            ),
                                            svg_fragment,
                                            section_index,
                                            para_index,
                                            control_index,
                                            &ole_container_path,
                                        );
                                        rendered = true;
                                    }
                                }
                            }
                        }
                        if !rendered
                            && self.push_hwpx_hmapsi_preview_clip_node(
                                tree,
                                parent,
                                BoundingBox::new(render_x, render_y, render_w, render_h),
                                &ole_bytes,
                                section_index,
                                para_index,
                                control_index,
                                &ole_container_path,
                            )
                        {
                            rendered = true;
                        }
                    } // !rendered (CFB path)
                }

                // [hwpx-cowork] 2026-11-04 한/글 2022 실측(var-sweep chart-ole anom6·7): 차트 파트(Chart/chartN.xml)가
                // 비었거나 깨졌거나 없으면 같은 크기로 대체 OLE(hp:switch 의 hp:default/hp:ole 미리보기)를 그리고,
                // 대체 OLE 도 없으면 한/글 기본 차트(항목 1~4·계열 1~3·"차트 제목")를 그린다. 조판(자리)은 같다.
                if !rendered && ole.chart_id_ref.is_some() {
                    if let Some(fallback) = ole.chart_switch_fallback.as_ref() {
                        let before = parent.children.len();
                        let mut fb = (**fallback).clone();
                        fb.chart_id_ref = None;
                        fb.chart_switch_fallback = None;
                        let fb_shape = ShapeObject::Ole(Box::new(fb));
                        self.layout_shape_object_with_group_origin(
                            tree,
                            parent,
                            &fb_shape,
                            render_x,
                            render_y,
                            render_w,
                            render_h,
                            section_index,
                            para_index,
                            control_index,
                            styles,
                            bin_data_content,
                            overflow_map,
                            parent_cell_path,
                            table_cell_ref,
                            true,
                            inherited_group_origin,
                        );
                        rendered = parent.children.len() > before;
                    } else if let Some(chart) =
                        crate::ooxml_chart::OoxmlChart::parse(HANGUL_DEFAULT_CHART_XML.as_bytes())
                    {
                        let svg_fragment = chart.render_svg(render_x, render_y, render_w, render_h);
                        push_ole_raw_svg_render_node(
                            tree,
                            parent,
                            BoundingBox::new(render_x, render_y, render_w, render_h),
                            svg_fragment,
                            section_index,
                            para_index,
                            control_index,
                            &ole_container_path,
                        );
                        rendered = true;
                    }
                }

                if !rendered {
                    // [#5582] 차트 `Contents` 파싱이 실패했고 다른 미리보기 폴백도
                    // 전부 실패한 경우엔 그 사유 라벨(종전 색)을 쓴다.
                    //
                    // [#5882] 사유 라벨 없는 회색 자리표시("OLE 개체 (BinData #N)")는
                    // 문서에 없던 이물이다 — 그릴 내용이 원본에 없는 OLE(빈 CFB 등)에 대해
                    // 한글은 빈 자리로 둔다. 진단이 필요할 때만 RHWP_DIAG_OLE_PLACEHOLDER
                    // 로 렌더 트리에 넣는다.
                    let draw_placeholder = chart_error_label.is_some()
                        || std::env::var_os("RHWP_DIAG_OLE_PLACEHOLDER").is_some();
                    if draw_placeholder {
                        let (bg, fg, label) = match chart_error_label {
                            Some(label) => (0xFFFFF4E5, 0xFFB45F06, label),
                            None => (
                                0xFFF0F0F0,
                                0xFF707070,
                                format!("OLE 개체 (BinData #{})", ole.bin_data_id),
                            ),
                        };
                        push_ole_placeholder_render_node(
                            tree,
                            parent,
                            BoundingBox::new(render_x, render_y, render_w, render_h),
                            bg,
                            fg,
                            label,
                            section_index,
                            para_index,
                            control_index,
                            &ole_container_path,
                        );
                    }
                }
            }
        }
    }

}

/// [hwpx-cowork] 2026-11-04 한/글 2022 가 차트 파트·대체 OLE 가 모두 없는 hp:chart 에 그리는 기본 차트
/// (묶은 세로 막대, 항목 1~4, 계열 1~3, 제목 "차트 제목").
const HANGUL_DEFAULT_CHART_XML: &str = concat!(
    r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><c:chartSpace xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">"#,
    r#"<c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>차트 제목</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title><c:autoTitleDeleted val="0"/><c:plotArea><c:layout/><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:varyColors val="0"/>"#,
    r#"<c:ser><c:idx val="0"/><c:order val="0"/><c:tx><c:strRef><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>계열 1</c:v></c:pt></c:strCache></c:strRef></c:tx><c:cat><c:strRef><c:strCache><c:ptCount val="4"/><c:pt idx="0"><c:v>항목 1</c:v></c:pt><c:pt idx="1"><c:v>항목 2</c:v></c:pt><c:pt idx="2"><c:v>항목 3</c:v></c:pt><c:pt idx="3"><c:v>항목 4</c:v></c:pt></c:strCache></c:strRef></c:cat><c:val><c:numRef><c:numCache><c:ptCount val="4"/><c:pt idx="0"><c:v>4.3</c:v></c:pt><c:pt idx="1"><c:v>2.5</c:v></c:pt><c:pt idx="2"><c:v>3.5</c:v></c:pt><c:pt idx="3"><c:v>4.5</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser>"#,
    r#"<c:ser><c:idx val="1"/><c:order val="1"/><c:tx><c:strRef><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>계열 2</c:v></c:pt></c:strCache></c:strRef></c:tx><c:cat><c:strRef><c:strCache><c:ptCount val="4"/><c:pt idx="0"><c:v>항목 1</c:v></c:pt><c:pt idx="1"><c:v>항목 2</c:v></c:pt><c:pt idx="2"><c:v>항목 3</c:v></c:pt><c:pt idx="3"><c:v>항목 4</c:v></c:pt></c:strCache></c:strRef></c:cat><c:val><c:numRef><c:numCache><c:ptCount val="4"/><c:pt idx="0"><c:v>2.4</c:v></c:pt><c:pt idx="1"><c:v>4.4</c:v></c:pt><c:pt idx="2"><c:v>1.8</c:v></c:pt><c:pt idx="3"><c:v>2.8</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser>"#,
    r#"<c:ser><c:idx val="2"/><c:order val="2"/><c:tx><c:strRef><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>계열 3</c:v></c:pt></c:strCache></c:strRef></c:tx><c:cat><c:strRef><c:strCache><c:ptCount val="4"/><c:pt idx="0"><c:v>항목 1</c:v></c:pt><c:pt idx="1"><c:v>항목 2</c:v></c:pt><c:pt idx="2"><c:v>항목 3</c:v></c:pt><c:pt idx="3"><c:v>항목 4</c:v></c:pt></c:strCache></c:strRef></c:cat><c:val><c:numRef><c:numCache><c:ptCount val="4"/><c:pt idx="0"><c:v>2</c:v></c:pt><c:pt idx="1"><c:v>2</c:v></c:pt><c:pt idx="2"><c:v>3</c:v></c:pt><c:pt idx="3"><c:v>5</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser>"#,
    r#"<c:gapWidth val="150"/><c:axId val="1001"/><c:axId val="1002"/></c:barChart><c:catAx><c:axId val="1001"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="b"/><c:crossAx val="1002"/><c:delete val="0"/></c:catAx><c:valAx><c:axId val="1002"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="l"/><c:crossAx val="1001"/><c:delete val="0"/><c:majorGridlines/></c:valAx></c:plotArea><c:legend><c:legendPos val="r"/><c:overlay val="0"/></c:legend><c:plotVisOnly val="1"/></c:chart></c:chartSpace>"#
);

impl LayoutEngine {
    /// 도형의 이미지 채우기를 자식 이미지 노드로 추가한다.
    pub(crate) fn add_image_fill_node(
        &self,
        tree: &mut PageLayoutContext,
        parent: &mut RenderNode,
        drawing: &crate::model::shape::DrawingObjAttr,
        base_x: f64,
        base_y: f64,
        w: f64,
        h: f64,
        bin_data_content: &[BinDataContent],
    ) {
        use crate::model::style::FillType;
        if drawing.fill.fill_type == FillType::Image {
            if let Some(ref img_fill) = drawing.fill.image {
                let bin_data_id = img_fill.bin_data_id;
                let image_data = find_bin_data_bytes(bin_data_content, bin_data_id);
                // 이미지 원본 크기: shape_attr의 original_width/height (HWPUNIT)
                let original_size = {
                    let ow = drawing.shape_attr.original_width;
                    let oh = drawing.shape_attr.original_height;
                    if ow > 0 && oh > 0 {
                        Some((
                            hwpunit_to_px(ow as i32, self.dpi),
                            hwpunit_to_px(oh as i32, self.dpi),
                        ))
                    } else {
                        None
                    }
                };

                let img_id = tree.next_id();
                // [#6895] `ImageNode` 는 화면 순서를, `ImageFill` 은 이진 순서를 담는다.
                // HWPX 파서가 `hc:img` 를 정규화하게 되었으므로(그 전에는 이 축만 안 했다)
                // 여기서 되돌린다. HWP5·HWP3 도형 채움은 종전부터 이진 순서였고 이 자리가
                // 맞바꾸지 않아 색조가 반대로 그려지고 있었다.
                let (img_bright, img_contrast) = img_fill.display_brightness_contrast();
                let img_node = RenderNode::new(
                    img_id,
                    RenderNodeType::Image(ImageNode {
                        fill_mode: Some(img_fill.fill_mode),
                        original_size,
                        brightness: img_bright,
                        contrast: img_contrast,
                        effect: match img_fill.effect {
                            1 => crate::model::image::ImageEffect::GrayScale,
                            2 => crate::model::image::ImageEffect::BlackWhite,
                            3 => crate::model::image::ImageEffect::Pattern8x8,
                            _ => crate::model::image::ImageEffect::RealPic,
                        },
                        ..ImageNode::new(bin_data_id, image_data)
                    }),
                    BoundingBox::new(base_x, base_y, w, h),
                );
                // [hwpx-cowork] 한/글 2022의 그림 채우기는 도형 윤곽 안에 그린다.
                image_fill::append(tree, parent, img_node, drawing);
            }
        }
    }

    fn max_descendant_bottom(node: &RenderNode) -> Option<f64> {
        node.children.iter().fold(None, |acc, child| {
            let child_bottom = child.bbox.y + child.bbox.height;
            let descendant_bottom = Self::max_descendant_bottom(child).unwrap_or(child_bottom);
            Some(acc.map_or(descendant_bottom, |current: f64| {
                current.max(descendant_bottom)
            }))
        })
    }

    fn min_descendant_top(node: &RenderNode) -> Option<f64> {
        node.children.iter().fold(None, |acc, child| {
            let descendant_top = Self::min_descendant_top(child).unwrap_or(child.bbox.y);
            Some(acc.map_or(descendant_top, |current: f64| current.min(descendant_top)))
        })
    }

    /// [#6174·#8153] 편집용 내용 영역과 실제 Print clip을 구분한다.
    ///
    /// 편집용 bbox는 원래 표시 영역과 겹치는 줄의 잉크만 포함한다.
    /// 영역 밖 후속 줄은 새로 수용하지 않는다. Print는 독립 도형 경계를
    /// 별도 소비하며 명시적인 원본 paint clip을 덮어쓰지 않는다.
    fn settle_textbox_clip(textbox_node: &mut RenderNode, shape_bounds: BoundingBox) {
        if textbox_node.paint_clip.is_none() {
            textbox_node.print_clip_bbox = Some(shape_bounds);
        }
        let clip_top = textbox_node.bbox.y;
        let clip_bottom = clip_top + textbox_node.bbox.height;
        let mut new_top = clip_top;
        let mut new_bottom = clip_bottom;
        for child in &textbox_node.children {
            // 원래 표시 영역과 겹치는 줄의 잉크만 확장에 참여한다.
            // 확장된 아래끝으로 다음 줄을 연쇄 수용하지 않는다.
            if matches!(child.node_type, RenderNodeType::TextLine(_))
                && (child.bbox.y >= clip_bottom || child.bbox.y + child.bbox.height <= clip_top)
            {
                continue;
            }
            new_top = new_top.min(Self::min_descendant_top(child).unwrap_or(child.bbox.y));
            new_bottom = new_bottom.max(
                Self::max_descendant_bottom(child).unwrap_or(child.bbox.y + child.bbox.height),
            );
        }
        textbox_node.bbox.y = new_top;
        textbox_node.bbox.height = new_bottom - new_top;
    }

    /// 비인라인 글상자: 절대배치 자식 도형(하단 장식 등)이 박스 세로를 넘으면
    /// 한글은 박스를 내용 높이에 맞춰 늘린다(재현 문서 B 글상자 실측 —
    /// 원본 박스가 선언보다 34px 큼). 텍스트 줄 초과는 대상이 아니다(연결
    /// 글상자 오버플로 관행 보존).
    fn expand_textbox_to_object_children(
        shape_node: &mut RenderNode,
        textbox_node: &mut RenderNode,
        bottom_padding: f64,
    ) {
        let object_bottom = textbox_node
            .children
            .iter()
            .filter(|c| !matches!(c.node_type, RenderNodeType::TextLine(_)))
            .map(|c| {
                let own = c.bbox.y + c.bbox.height;
                Self::max_descendant_bottom(c).map_or(own, |d| d.max(own))
            })
            .fold(f64::NEG_INFINITY, f64::max);
        if !object_bottom.is_finite() {
            return;
        }
        let textbox_bottom = textbox_node.bbox.y + textbox_node.bbox.height;
        if object_bottom > textbox_bottom {
            textbox_node.bbox.height = object_bottom - textbox_node.bbox.y;
        }
        let shape_bottom = shape_node.bbox.y + shape_node.bbox.height;
        let required_shape_bottom = object_bottom + bottom_padding;
        if required_shape_bottom > shape_bottom {
            shape_node.bbox.height = required_shape_bottom - shape_node.bbox.y;
        }
    }

    fn expand_inline_textbox_to_content(
        shape_node: &mut RenderNode,
        textbox_node: &mut RenderNode,
        bottom_padding: f64,
    ) {
        let Some(content_bottom) = Self::max_descendant_bottom(textbox_node) else {
            return;
        };

        let textbox_bottom = textbox_node.bbox.y + textbox_node.bbox.height;
        if content_bottom > textbox_bottom {
            textbox_node.bbox.height = content_bottom - textbox_node.bbox.y;
        }

        let shape_bottom = shape_node.bbox.y + shape_node.bbox.height;
        let required_shape_bottom = content_bottom + bottom_padding;
        if required_shape_bottom > shape_bottom {
            shape_node.bbox.height = required_shape_bottom - shape_node.bbox.y;
        }
    }

    /// 도형 내 TextBox 콘텐츠를 레이아웃한다.
    /// parent_cell_path: 상위 글상자/표의 경로 (최상위이면 빈 슬라이스)
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn layout_textbox_content(
        &self,
        tree: &mut PageLayoutContext,
        shape_node: &mut RenderNode,
        drawing: &crate::model::shape::DrawingObjAttr,
        base_x: f64,
        base_y: f64,
        w: f64,
        h: f64,
        section_index: usize,
        para_index: usize,
        control_index: usize,
        styles: &ResolvedStyleSet,
        bin_data_content: &[BinDataContent],
        overflow_map: &std::collections::HashMap<(usize, usize), Vec<Paragraph>>,
        parent_cell_path: &[CellPathEntry],
        parent_treat_as_char: bool,
        matrix_positioned: bool,
        textbox_vpos_origin_hu: Option<i32>,
    ) {
        let text_box = match &drawing.text_box {
            Some(tb) => tb,
            None => return,
        };
        let _body_tables = self.leave_body_tables(); // [hwpx-cowork] 2026-12-23 글상자 문단의 번호는 본문의 것이 아니다

        let mut textbox_path = parent_cell_path.to_vec();
        textbox_path.push(CellPathEntry {
            control_index,
            cell_index: 0,
            cell_para_index: 0,
            text_direction: 0,
        });
        shape_node.textbox_source = Some((
            section_index,
            CellContext {
                parent_para_index: para_index,
                path: textbox_path,
                in_textbox: true,
            },
        ));

        // [hwpx-cowork] 2026-11-04 음수 안 여백은 한/글이 0 으로 다룬다(textbox 검정 b058·b062).
        let margin_left = hwpunit_to_px((text_box.margin_left as i32).max(0), self.dpi);
        let margin_right = hwpunit_to_px((text_box.margin_right as i32).max(0), self.dpi);
        let margin_top = hwpunit_to_px((text_box.margin_top as i32).max(0), self.dpi);
        let margin_bottom = hwpunit_to_px((text_box.margin_bottom as i32).max(0), self.dpi);

        let inner_area = LayoutRect {
            x: base_x + margin_left,
            y: base_y + margin_top,
            width: (w - margin_left - margin_right).max(0.0),
            height: (h - margin_top - margin_bottom).max(0.0),
        };
        let mut textbox_node = RenderNode::new(
            tree.next_id(),
            RenderNodeType::TextBox,
            BoundingBox::new(
                inner_area.x,
                inner_area.y,
                inner_area.width,
                inner_area.height,
            ),
        );

        if let Some(paths) = &text_box.paint_clip {
            let scale = self.dpi / 7200.0;
            textbox_node.paint_clip = Some(
                paths
                    .iter()
                    .map(|p| p.map(|x, y| (base_x + x * scale, base_y + y * scale)))
                    .collect(),
            );
        }

        // [Task #874 #3 / #930] shortcut.hwp 1 페이지 우측하단 자동번호 "1" 시각 정합:
        // 도형이 원본 (sa.original_*) 대비 확대된 마스터 페이지 글상자는 한컴이 내부
        // 글꼴을 축소 렌더링한다. base_size 가 25400 (254 pt) 인 자동번호 글상자가 현재
        // 좌표계에서 그대로 339 px 로 그려지면 본문 우측 단축키 행과 겹친다.
        //
        // [#930] 발동 조건을 두 축 모두 1.5× 초과 (= min_ratio > 1.5, 등방 확대) 로
        // 좁힌다. table-in-tbox.hwp 2 페이지처럼 한 축만 강하게 늘어난 이방 확��
        // 글상자 (sx≈1.07, sy≈8.2) 는 내부 문단이 이미 current 박스 기준으로 조판된
        // 일반 본문이므로 축소하면 안 된다 (글꼴이 1/8 로 깨짐).
        //
        // [#930] 축소 계수는 2.0 / max_ratio. #874 의 1.0 / max_ratio 는 한컴 2022
        // PDF 측정 대비 자동번호를 약 2× 과축소했다 (글리프 93 px vs PDF 187 px).
        // 단일 샘플 (shortcut.hwp 자동번호) 기반 경험적 보정이므로, 다른 등방 확대
        // 글상자 샘플이 확보되면 재검증한다.
        // [Task #928] 인라인 도형 (treat_as_char=true) 은 폰트 자동 축소 적용 안 함.
        // exam_kor 5p 다이어그램의 사각형 [A 단계] 가 original=(2925, 975) HU →
        // current=(6518, 1983) HU 로 2.2배 확대된 채 IR 인코딩되어 있으나 한컴은
        // 폰트를 11.5pt 그대로 유지한다. 본 ratio 축소 (#874 #3) 가 잘못 발동하여
        // 폰트가 6.88px 로 축소되던 회귀를 차단. shortcut.hwp 마스터 페이지
        // 글상자는 tac=false 라 ratio 적용 유지.
        //
        // [PR #1276] HWPX 바탕쪽 하단 글상자처럼 current size 가 음수 HWPUNIT 을
        // u32 로 보존한 값이면(예: curSz height 4294965455 = -1841) 확대율로
        // 사용하지 않는다. 이를 양수로 해석하면 sh_ratio 가 수백만 배가 되어
        // 내부 글꼴이 0px 에 가깝게 붕괴한다.
        //
        // [hwpx-cowork] 2026-11-24 위 축소를 쓰지 않는다 — 한/글은 늘린 글상자 안 글자를 줄여 조판하지 않는다.
        // 한/글 2022(12.0.0.3146)가 다시 저장한 줄 정보(lineseg)로 잰 세 경우가 모두 원래 글자 크기다:
        //  - 사용자 문서(한글 2018 저장, xmlVersion 1.2) 1쪽 제목 글상자(15541×7024 → 39960×16426, 2.57×·2.34×, 22pt
        //    130%): 높이 2200·간격 660.
        //  - 합성 문서 tests/helpers/scaled-textbox-doc.mjs(같은 늘림, 22pt 180%) — 글만·자동 번호(쪽 번호)가 든 글상자
        //    모두 높이 2200·간격 1760(늘리지 않은 글상자와 같다, tests/fixtures/layout/scaled-textbox-20261124/hangul.json).
        //  - 이 축소의 근거 표본 shortcut.hwp 바탕쪽 쪽 번호 글상자(16135×13359 → 43201×33570, 2.68×·2.51×, 254pt):
        //    높이 25400·글자 높이 25400.
        // 또 우리 엔진에서는 이 축소가 그려지는 글자 크기를 바꾸지 않았다(shortcut 쪽 번호 '1' 338.67px = 254pt, 제목
        // 29.33px = 22pt) — 바뀌는 것은 저장 줄 없는 문단을 다시 조판할 때의 줄 높이뿐이었고(제목 줄 높이 1711 →
        // 줄 사이 29.7px, 한/글 38.1px), 그것이 한/글과 달랐다.

        // 세로쓰기 판정: 글상자 list_attr bit 0~2 = text_direction
        // (0=가로, 1=영문 눕힘, 2=영문 세움)
        // 주의: 테이블 셀은 bit 16~18이지만 글상자 LIST_HEADER는 bit 0~2
        let text_direction = (text_box.list_attr & 0x07) as u8;
        // [hwpx-cowork] 2026-12-09 C1: 세로쓰기 그리기에는 VERTICALALL(영문 세움)을 2 로 넘긴다(칸의 text_direction 과 같은 값 — 한/글 실측 fl_heur2 c1-tb-va-*).
        let vertical_text_direction = if text_direction != 0 && text_box.vertical_all { 2 } else { text_direction };
        let reflows_matrix_lines = should_reflow_matrix_textbox_lines(
            matrix_positioned,
            drawing,
            text_box,
            text_direction,
            inner_area.width,
            inner_area.height,
            self.dpi,
        );
        // [#9076] 안내문을 넣고 나눈 개체 줄도 같은 사전 단계에서 이 글상자 폭으로 다시 나눈다.
        let reflows_hidden_guide_rows = text_direction == 0
            && inner_area.width > 0.0
            && text_box
                .paragraphs
                .iter()
                .any(hidden_guide_object_rows_need_reflow);
        // [hwpx-cowork] 2026-11-27 R8C-4: 저장 줄이 자기 글을 담지 못하는(과밀 — `stored_rows_are_stale`, 칸·본문과 같은 한 판정)
        // 글상자 문단은 저장 줄을 버리고 저장 줄 없는 문단처럼 다시 조판한다 — 한/글은 글상자 안 저장 줄과 무관하게 다시 조판한다
        // (2026-11-04 변수 검정 b156~b161: 줄 1개만 남긴 저장본도 한/글은 제 줄로 그림). 기계 생성 문서의 '다줄 문단에 저장 줄 하나'
        // 꼴이다. 한/글 2022 값 r8c4 tbox-part-stored: 11pt 글 세 줄 + 위아래 그림 오프셋 3000, 저장 줄 첫 줄 하나 → 줄
        // 0·7000·8980(엔진 종전 한 줄). 저장 줄이 글을 담는 문단(정상 저장본)은 종전대로 저장 줄을 믿는다.
        let stale_stored_rows: Vec<bool> = if text_direction == 0 && inner_area.width > 0.0 {
            text_box
                .paragraphs
                .iter()
                .map(|para| {
                    !para.line_segs.is_empty()
                        && !crate::renderer::para_has_no_stored_line_segs(para)
                        && crate::renderer::composer::stored_rows_are_stale(
                            &crate::renderer::composer::compose_paragraph_in_context(para, styles),
                            para,
                            inner_area.width,
                            styles,
                        )
                })
                .collect()
        } else {
            Vec::new()
        };
        let reflows_stale_rows = stale_stored_rows.iter().any(|&stale| stale);
        let reflowed_textbox_paragraphs = if reflows_matrix_lines || reflows_hidden_guide_rows || reflows_stale_rows {
            let mut paragraphs = text_box.paragraphs.clone();
            for (para, _) in paragraphs
                .iter_mut()
                .zip(stale_stored_rows.iter())
                .filter(|(_, &stale)| stale)
            {
                para.line_segs.clear();
            }
            for index in 0..paragraphs.len() {
                let matrix_lines =
                    reflows_matrix_lines && matrix_textbox_lines_need_reflow(&paragraphs[index]);
                let hidden_guide_rows = reflows_hidden_guide_rows
                    && hidden_guide_object_rows_need_reflow(&paragraphs[index]);
                if !matrix_lines && !hidden_guide_rows {
                    continue;
                }
                let previous_end =
                    crate::renderer::composer::paragraph_flow_end(&paragraphs[index]);
                if matrix_lines {
                    reflow_matrix_textbox_para(
                        &mut paragraphs[index],
                        inner_area.width,
                        styles,
                        self.dpi,
                    );
                } else {
                    textbox_reflow::in_frame(
                        &mut paragraphs[index],
                        inner_area.width,
                        styles,
                        self.dpi,
                    );
                }
                // 줄 수가 바뀌면 뒤 문단도 새 흐름 끝에서 이어진다. 저장 쪽/글상자
                // 리셋은 공통 vpos 재계산기가 보존하며 이전 줄의 끝과 구분한다.
                if crate::renderer::composer::paragraph_flow_end(&paragraphs[index]) != previous_end
                {
                    crate::renderer::composer::recalculate_section_vpos(
                        &mut paragraphs,
                        index,
                        None,
                        previous_end,
                        styles,
                        self.dpi,
                        false,
                    );
                }
            }
            Some(paragraphs)
        } else {
            None
        };
        let textbox_paragraphs = reflowed_textbox_paragraphs
            .as_deref()
            .unwrap_or(&text_box.paragraphs);

        // [#5721] page-기준 vpos 재기저화(origin 빼기)는 저장 vpos 스트림 **전체**가
        // page 좌표일 때만 유효하다. box 좌표 스트림(첫 문단 vpos 가 origin 미만)
        // 에서 줄 단위로 발동하면, origin 을 우연히 넘는 뒤쪽 문단만 재기저화되어
        // 순서가 꺾인다 — 2568129 글상자 실측: 제목 표 문단 vpos 228.6px(17145HU) 가
        // origin(~199px) 을 넘어 29.4px 로 내려앉아 앞의 발신처 표(110.3px) **위**에
        // 그려졌다. 첫 유효 vpos 가 origin 이상인 스트림에만 origin 을 유지한다.
        let textbox_vpos_origin_hu = textbox_vpos_origin_hu.filter(|origin| {
            textbox_paragraphs
                .iter()
                .find_map(|p| p.line_segs.first())
                .map(|seg| seg.vertical_pos >= *origin)
                .unwrap_or(false)
        });

        // 빈 텍스트박스에 오버플로우 문단이 매핑되어 있는지 확인 (가로/세로 공통)
        let key = (para_index, control_index);
        if let Some(overflow_paras) = overflow_map.get(&key) {
            if text_direction != 0 {
                // 세로쓰기 오버플로우 수신: 오버플로우 문단을 세로 레이아웃으로 렌더링
                self.layout_vertical_textbox_text_with_paras(
                    tree,
                    &mut textbox_node,
                    overflow_paras,
                    text_box,
                    styles,
                    &inner_area,
                    vertical_text_direction,
                    section_index,
                    para_index,
                    control_index,
                    parent_cell_path,
                );
            } else {
                // 이 텍스트박스는 연결된 텍스트박스의 타겟: 오버플로우 문단 렌더링
                let composed_paras: Vec<_> = overflow_paras
                    .iter()
                    .map(|p| crate::renderer::composer::compose_paragraph_in_context(p, styles))
                    .collect();
                let mut para_y = inner_area.y;
                for (tb_para_idx, composed) in composed_paras.iter().enumerate() {
                    let para = &overflow_paras[tb_para_idx];
                    if let Some(first_ls) = para.line_segs.first() {
                        let vpos_y = inner_area.y
                            + textbox_vpos_px(
                                first_ls.vertical_pos,
                                textbox_vpos_origin_hu,
                                self.dpi,
                            );
                        para_y = vpos_y.max(para_y);
                    }
                    let para_col_area = LayoutRect {
                        y: para_y,
                        ..inner_area
                    };
                    let cell_ctx = CellContext {
                        in_textbox: true,
                        parent_para_index: para_index,
                        path: {
                            let mut p = parent_cell_path.to_vec();
                            p.push(CellPathEntry {
                                control_index,
                                cell_index: 0,
                                cell_para_index: tb_para_idx,
                                text_direction: 0,
                            });
                            p
                        },
                    };
                    let is_last_para = tb_para_idx + 1 == composed_paras.len();
                    para_y = self.layout_composed_paragraph(
                        tree,
                        &mut textbox_node,
                        composed,
                        styles,
                        &para_col_area,
                        para_y,
                        0,
                        composed.lines.len(),
                        section_index,
                        tb_para_idx,
                        Some(cell_ctx),
                        true,
                        is_last_para,
                        0.0,
                        None,
                        Some(para),
                        None,
                        None, // 도형 컨텍스트 — wrap zone 무관
                    );
                }
            }
            if !textbox_node.children.is_empty() {
                if parent_treat_as_char {
                    Self::expand_inline_textbox_to_content(
                        shape_node,
                        &mut textbox_node,
                        margin_bottom,
                    );
                } else {
                    Self::expand_textbox_to_object_children(
                        shape_node,
                        &mut textbox_node,
                        margin_bottom,
                    );
                    Self::settle_textbox_clip(&mut textbox_node, shape_node.bbox);
                }
                shape_node.children.push(textbox_node);
            }
            return;
        }

        // 오버플로우 감지 (가로/세로 공통): 텍스트박스 내 문단의 line_segs에서
        // vpos가 리셋(이전 문단보다 감소)되고 sw가 변경되면
        // 해당 문단은 다른 텍스트박스(연결된 글상자)에 속함
        let first_sw = textbox_paragraphs
            .first()
            .and_then(|p| p.line_segs.first())
            .map(|ls| ls.segment_width)
            .unwrap_or(0);
        let mut max_vpos_end: i32 = 0;
        let mut overflow_start_idx: Option<usize> = None;
        for (pi, para) in textbox_paragraphs.iter().enumerate() {
            if let Some(first_ls) = para.line_segs.first() {
                let sw = first_ls.segment_width;
                let vpos = first_ls.vertical_pos;
                // sw가 변경되고 vpos가 이전 최대치보다 작으면 오버플로우
                if pi > 0 && sw != first_sw && vpos < max_vpos_end {
                    overflow_start_idx = Some(pi);
                    break;
                }
                // 이 문단의 마지막 line_seg의 끝 위치 추적
                if let Some(last_ls) = para.line_segs.last() {
                    let end = last_ls.vertical_pos.saturating_add(last_ls.line_height);
                    if end > max_vpos_end {
                        max_vpos_end = end;
                    }
                }
            }
        }

        // 현재 텍스트박스에 속하는 문단만 사용
        let para_count = overflow_start_idx.unwrap_or(textbox_paragraphs.len());

        // 세로쓰기: 오버플로우 감지 후 세로 레이아웃으로 분기
        if text_direction != 0 {
            self.layout_vertical_textbox_text_with_paras(
                tree,
                &mut textbox_node,
                &textbox_paragraphs[..para_count],
                text_box,
                styles,
                &inner_area,
                vertical_text_direction,
                section_index,
                para_index,
                control_index,
                parent_cell_path,
            );
            if !textbox_node.children.is_empty() {
                if parent_treat_as_char {
                    Self::expand_inline_textbox_to_content(
                        shape_node,
                        &mut textbox_node,
                        margin_bottom,
                    );
                } else {
                    Self::expand_textbox_to_object_children(
                        shape_node,
                        &mut textbox_node,
                        margin_bottom,
                    );
                    Self::settle_textbox_clip(&mut textbox_node, shape_node.bbox);
                }
                shape_node.children.push(textbox_node);
            }
            return;
        }

        // [hwpx-cowork] X1: 글상자 목록의 줄 간격·격자 계산과 grid_top_pad은 자동 높이와 같은 결과다.
        let textbox_grid = if self.profile.get().hwpx_container() && !matrix_positioned
            && textbox_vpos_origin_hu.is_none() && overflow_start_idx.is_none()
            && reflowed_textbox_paragraphs.is_none()
        {
            crate::renderer::composer::prepare_textbox_grid(
                text_box, textbox_paragraphs, inner_area.width, styles, self.dpi,
                self.section_line_grid_hu(),
            )
        } else {
            None
        };
        let textbox_paragraphs = textbox_grid.as_ref()
            .map_or(textbox_paragraphs, |grid| grid.paragraphs.as_slice());
        let mut composed_paras: Vec<_> = textbox_paragraphs[..para_count]
            .iter()
            .map(|para| {
                let mut composed =
                    crate::renderer::composer::compose_paragraph_in_context(para, styles);
                if inner_area.width > 0.0 && Self::sole_fresh_nested_inline_table(para).is_some() {
                    // [hwpx-cowork]. 한/글 글상자 3행은 9000HU + 호스트
                    // 줄간격 880HU를 전진한다. 칸과 같은 재조판 프레임을 쓴다.
                    crate::renderer::composer::recompose_cell_lines_with_nested_tables(
                        &mut composed, para, inner_area.width,
                        0, styles, self.dpi,
                        self.profile.get().stored_geometry_policy(), false,
                        &self.single_line_overflow_cache,
                        |table| self.nested_table_body_height_uncached(table, styles),
                    );
                    return composed;
                }
                if !para.line_segs.is_empty() {
                    return composed;
                }

                // [#4968 R4C-4] 저장 LINE_SEG가 없는 가로 글상자는 본문·표 셀과
                // 같은 fresh paragraph measurement를 사용한다. 종전에는 여기서
                // compose_paragraph의 45자 fallback을 그대로 렌더해 exact kerning
                // registry가 있어도 K0/K1 줄 경계가 항상 같았다. 저장 조판은 위에서
                // 그대로 반환해 기존 feature-detection 계약을 건드리지 않는다.
                let para_style = styles.para_styles.get(composed.para_style_id as usize);
                let margin_left = para_style.map(|style| style.margin_left).unwrap_or(0.0);
                let margin_right = para_style.map(|style| style.margin_right).unwrap_or(0.0);
                let inner_width = (inner_area.width - margin_left - margin_right).max(0.0);
                if inner_width <= 0.0 {
                    return composed;
                }
                let paragraph_box = crate::renderer::composer::ParagraphBox::body_for_style(
                    inner_area.width,
                    para_style,
                    self.dpi,
                );
                crate::renderer::composer::recompose_stored_lines_in_frame(
                    &composed,
                    para,
                    paragraph_box,
                    inner_width,
                    styles,
                    self.dpi,
                    self.profile.get().stored_geometry_policy(),
                    crate::renderer::composer::StoredRowMissPolicy::Reflow,
                    &[],
                )
                .unwrap_or(composed)
            })
            .collect();
        if let Some(grid) = &textbox_grid {
            for (composed, extras) in composed_paras.iter_mut().zip(&grid.line_top_extras) {
                composed.grid_spacing = Some((0.0, 0.0));
                composed.line_top_extra.clone_from(extras);
            }
        }

        // AutoNumber(Page) 치환: 글상자 안의 쪽번호 필드를 현재 페이지 번호로 변환
        let current_pn = self.current_page_number.get();
        if current_pn > 0 {
            for (pi, para) in textbox_paragraphs[..para_count].iter().enumerate() {
                if para.controls.iter().any(|c| {
                    matches!(c, crate::model::control::Control::AutoNumber(an)
                        if an.number_type == crate::model::control::AutoNumberType::Page)
                }) {
                    if let Some(comp) = composed_paras.get_mut(pi) {
                        self.substitute_page_auto_numbers_in_composed(para, comp, current_pn);
                    }
                }
            }
        }

        // AutoNumber(TotalPage) 치환: 글상자 안의 총쪽수 필드를 문서 전체 쪽수로 변환
        let total_pages = self.total_pages.get();
        if total_pages > 0 {
            for (pi, para) in textbox_paragraphs[..para_count].iter().enumerate() {
                if para.controls.iter().any(|c| {
                    matches!(c, crate::model::control::Control::AutoNumber(an)
                        if an.number_type == crate::model::control::AutoNumberType::TotalPage)
                }) {
                    if let Some(comp) = composed_paras.get_mut(pi) {
                        self.substitute_total_page_auto_numbers_in_composed(
                            para,
                            comp,
                            total_pages,
                        );
                    }
                }
            }
        }

        // 저장 줄이 없는 글상자는 세로 정렬에 쓸 줄 끝을 저장 좌표로 알 수 없다. 이때는
        // 문단을 위쪽 정렬로 실제 배치한 결과의 끝으로 정렬량을 정하고, 배치한 노드를
        // 그만큼 옮긴다. 측정이 앞 간격·줄 간격 규칙을 따로 흉내 내지 않는다.
        let align_by_laid_out_flow = matches!(
            text_box.vertical_align,
            crate::model::table::VerticalAlign::Center | crate::model::table::VerticalAlign::Bottom
        ) && textbox_paragraphs[..para_count]
            .iter()
            .all(|p| p.line_segs.is_empty());

        // 세로 정렬: 전체 콘텐츠 높이를 계산하여 center/bottom 오프셋 적용
        let mut content_height_for_align = 0.0f64;
        let mut vert_offset = {
            use crate::model::table::VerticalAlign;
            match text_box.vertical_align {
                VerticalAlign::Center | VerticalAlign::Bottom => {
                    // 전체 콘텐츠 높이 = line_seg 끝 위치와 글상자 내부 non-TAC 개체 높이의 최대값.
                    //
                    // HWPX hy-002처럼 글상자 문단이 빈 line_seg + non-TAC 그림 하나로 구성되면
                    // line_seg 높이만으로 CENTER 오프셋을 계산할 수 없다. 그렇게 하면 그림이 실제
                    // 콘텐츠 높이에서 빠지고, 아래 picture container가 오프셋 이후 남은 높이로
                    // 줄어들어 한컴보다 과도하게 축소된다.
                    let mut total_content_height = textbox_paragraphs[..para_count]
                        .iter()
                        .flat_map(|p| p.line_segs.last())
                        .map(|ls| {
                            textbox_vpos_px(ls.vertical_pos, textbox_vpos_origin_hu, self.dpi)
                                + hwpunit_to_px(ls.line_height, self.dpi)
                        })
                        .last()
                        .unwrap_or(0.0);
                    // [hwpx-cowork] 2026-11-04 저장 줄이 없으면(편집기·생성기 문서 — 줄 자리 표시만 있음)
                    // 글 높이가 0 으로 셈해져 가운데 +글 높이/2, 아래 +글 높이만큼 더 내려 그렸다
                    // (textbox 검정 b073·b074·b079·c181·c182·h199). 엔진이 나눈 줄로 글 높이를 잰다:
                    // 마지막 줄 끝 = Σ(줄 높이 + 줄 간격) − 마지막 줄 간격.
                    if total_content_height <= 0.01 {
                        let mut acc = 0i32;
                        let mut last_spacing = 0i32;
                        for cp in composed_paras.iter().take(para_count) {
                            for line in &cp.lines {
                                acc = acc
                                    .saturating_add(line.line_height)
                                    .saturating_add(line.line_spacing);
                                last_spacing = line.line_spacing;
                            }
                        }
                        if acc > 0 {
                            total_content_height =
                                hwpunit_to_px(acc.saturating_sub(last_spacing), self.dpi);
                        }
                    }

                    for para in &textbox_paragraphs[..para_count] {
                        let para_vpos = para
                            .line_segs
                            .first()
                            .map(|ls| {
                                normalize_textbox_vpos_hu(ls.vertical_pos, textbox_vpos_origin_hu)
                            })
                            .unwrap_or(0);
                        for ctrl in &para.controls {
                            let common = match ctrl {
                                Control::Picture(pic) if !pic.common.treat_as_char => {
                                    Some(&pic.common)
                                }
                                Control::Shape(shape) if !shape.as_ref().common().treat_as_char => {
                                    Some(shape.as_ref().common())
                                }
                                _ => None,
                            };

                            if let Some(common) = common {
                                let top = para_vpos.saturating_add(common.vertical_offset as i32);
                                let bottom = top.saturating_add(common.height as i32);
                                total_content_height =
                                    total_content_height.max(hwpunit_to_px(bottom, self.dpi));
                            }
                        }
                        // [#5820 축2] 저장 lineseg 가 없는 문단(기계생성 로고 줄)은
                        // TAC 인라인 개체 높이가 곧 그 줄의 콘텐츠 높이다 — 제외하면
                        // 콘텐츠 높이 0 으로 계산돼 CENTER 오프셋이 반칸(+21.2px)
                        // 과대해지고 로고가 글상자 아래로 흘러넘친다(156560092:
                        // 한글 로고 B 상자-상대 top +2.4 vs rhwp +21.2). lineseg 가
                        // 있으면 그 lh 가 이미 줄을 계상하므로 이중 가산하지 않는다.
                        if para.line_segs.is_empty() {
                            let tac_max: i32 = para
                                .controls
                                .iter()
                                .filter_map(|ctrl| match ctrl {
                                    Control::Picture(pic) if pic.common.treat_as_char => {
                                        Some(pic.common.height as i32)
                                    }
                                    Control::Shape(shape)
                                        if shape.as_ref().common().treat_as_char =>
                                    {
                                        Some(shape.as_ref().common().height as i32)
                                    }
                                    Control::Equation(eq) if eq.common.treat_as_char => {
                                        Some(crate::renderer::equation::flow_height_hwp(eq) as i32)
                                    }
                                    _ => None,
                                })
                                .max()
                                .unwrap_or(0);
                            if tac_max > 0 {
                                let bottom = para_vpos.saturating_add(tac_max);
                                total_content_height =
                                    total_content_height.max(hwpunit_to_px(bottom, self.dpi));
                            }
                        }
                    }

                    // [hwpx-cowork] 2026-11-04 저장 줄 없는 글상자 문단(생성 문서, 그리고 한/글처럼 안 글 저장 줄을
                    // 버리고 다시 조판하는 경우)은 위 line_seg 합이 0 이다 — 조판한 줄 높이로 센다. 한/글: 가운데 정렬
                    // 오프셋 = (안 높이 − 글 높이)/2, 글 높이 = 줄 높이 합 + 줄 사이 간격(마지막 줄 간격 빼고)
                    // (변수 검정 글상자 b073·b074·b079: 11pt 2줄 = 1100+880+1100 = 3080).
                    if textbox_paragraphs[..para_count]
                        .iter()
                        .any(|p| p.line_segs.is_empty())
                    {
                        let mut composed_h_hu: i32 = 0;
                        let mut last_ls_hu: i32 = 0;
                        for comp in composed_paras.iter().take(para_count) {
                            for line in &comp.lines {
                                composed_h_hu = composed_h_hu
                                    .saturating_add(line.line_height)
                                    .saturating_add(line.line_spacing);
                                last_ls_hu = line.line_spacing;
                            }
                        }
                        let composed_h =
                            hwpunit_to_px(composed_h_hu.saturating_sub(last_ls_hu).max(0), self.dpi);
                        total_content_height = total_content_height.max(composed_h);
                    }
                    content_height_for_align = total_content_height;
                    if align_by_laid_out_flow {
                        0.0
                    } else {
                        let free_space = (inner_area.height - total_content_height).max(0.0);
                        match text_box.vertical_align {
                            VerticalAlign::Center => free_space / 2.0,
                            VerticalAlign::Bottom => free_space,
                            _ => 0.0,
                        }
                    }
                }
                _ => 0.0,
            }
        };

        let flow_first_child = textbox_node.children.len();
        let flow_first_border_range = self.para_border_ranges.borrow().len();
        let mut paragraph_origins = Vec::with_capacity(composed_paras.len());
        let mut para_y = inner_area.y + vert_offset;
        // [hwpx-cowork] 문단마다의 문단 위 y — 떠 있는 표는 글 줄이 아니라 이 자리에 앵커된다.
        let mut hc_para_tops: Vec<f64> = Vec::with_capacity(composed_paras.len());
        let mut empty_table_flow_bottom: f64 = 0.0;
        for (tb_para_idx, composed) in composed_paras.iter().enumerate() {
            // vpos 기반 수직 위치: 원본 HWP 파일에서는 vertical_pos가 누적 절대값,
            // 편집 후 reflow된 문단은 vertical_pos=0이므로 incremental para_y와 비교하여
            // 더 큰 값 사용 (원본 호환 + 편집 후 정상 배치 모두 지원)
            let para = &textbox_paragraphs[tb_para_idx];
            // [hwpx-cowork] 문단 기준 자리차지 표가 첫 줄과 겹치면 한/글은 문단 글을 표 띠 아래에서
            // 시작하고, 저장 줄도 그 자리(문단 위 + 띠)를 적는다(글상자 시험지 실측, upstream #8513).
            let host_band = self.cell_host_topbottom_band_bottom(para, composed, styles);
            // [hwpx-cowork] PK-40987 한/글 2022: 저장 줄 없는 빈 앵커는
            // 세로 오프셋이 빈 줄보다 길어도 자리차지 표 끝까지 후속 흐름을
            // 밀어낸다. 이미 계산하는 중첩 개체의 원점과 바깥 여백을 쓴다.
            let empty_table_band = if crate::renderer::para_has_no_stored_line_segs(para)
                && para.text.chars().all(|ch| ch.is_whitespace() || ch == '\u{FFFC}')
            {
                para.controls
                    .iter()
                    .filter_map(|ctrl| match ctrl {
                        Control::Table(table)
                            if !table.common.treat_as_char
                                && table.common.text_wrap == TextWrap::TopAndBottom
                                && table.common.vert_rel_to == VertRelTo::Para
                                && table.common.layout_vert_align() == VertAlign::Top
                                && matches!(table.common.horz_rel_to, HorzRelTo::Column | HorzRelTo::Para)
                                && table.common.horz_align == HorzAlign::Left =>
                        {
                            let top = crate::renderer::float_placement::nested_float_vertical_offset(
                                &table.common, self.dpi,
                            );
                            // calc_nested_table_height already includes both outer margins.
                            Some(top + self.calc_nested_table_height(table, styles))
                        }
                        _ => None,
                    })
                    .reduce(f64::max)
            } else {
                None
            };
            // [hwpx-cowork] 문단 기준 자리차지 그림·도형도 표와 같다 — 첫 줄과 겹치면 문단 글이
            // 개체 띠(오프셋 + 바깥 위여백 + 높이 + 바깥 아래여백) 아래에서 시작하고 한/글 저장
            // 줄도 그 자리를 적는다. 문단 위(개체 앵커)는 저장 줄 − 띠다. 종전에는 저장 줄을
            // 문단 위로 써서 한/글 재저장본의 글상자 안 개체가 제 높이만큼 아래로 갔다.
            let hc_object_band = composed.lines.first().and_then(|first| {
                let line_h = hwpunit_to_px(first.line_height, self.dpi);
                para.controls
                    .iter()
                    .filter_map(|ctrl| {
                        // 글에 맞춰 늘린 글상자는 늘린 높이가 띠다 — 조판 준비(`textbox_autogrow`)가
                        // 이미 common.height 를 늘려 둔다.
                        let common = match ctrl {
                            Control::Picture(pic) => &pic.common,
                            Control::Shape(shape) => shape.as_ref().common(),
                            _ => return None,
                        };
                        use crate::model::shape::{TextFlow, TextWrap};
                        if common.treat_as_char
                            || !common.flow_with_text
                            || !matches!(common.vert_rel_to, crate::model::shape::VertRelTo::Para)
                        {
                            return None;
                        }
                        // 어울림(Square·Tight·Through)이라도 글이 흐를 수 있는 쪽에 자리가 없으면 한/글은
                        // 자리차지처럼 글을 개체 아래로 민다(재저장 줄 실측: 왼쪽 끝 개체 + '왼쪽만' 흐름 →
                        // 첫 줄이 개체 높이만큼 아래).
                        let blocks_line = match common.text_wrap {
                            TextWrap::TopAndBottom => true,
                            TextWrap::Square | TextWrap::Tight | TextWrap::Through => {
                                let ps = styles.para_styles.get(para.para_shape_id as usize);
                                let frame = crate::renderer::float_placement::NestedFloatFrame {
                                    text_x: inner_area.x,
                                    text_w: inner_area.width,
                                    box_x: base_x,
                                    box_w: w,
                                    para_margin_left: ps.map(|s| s.margin_left).unwrap_or(0.0),
                                    para_margin_right: ps.map(|s| s.margin_right).unwrap_or(0.0),
                                };
                                let ow = hwpunit_to_px(common.width as i32, self.dpi);
                                let ml = hwpunit_to_px(i32::from(common.margin.left), self.dpi);
                                let mr = hwpunit_to_px(i32::from(common.margin.right), self.dpi);
                                crate::renderer::float_placement::nested_float_origin_x(
                                    common, ow, ml, mr, &frame, self.dpi,
                                )
                                .is_some_and(|ox| {
                                    let left = ox - ml - inner_area.x;
                                    let right = inner_area.x + inner_area.width - (ox + ow + mr);
                                    let room = match common.text_flow {
                                        TextFlow::LeftOnly => left,
                                        TextFlow::RightOnly => right,
                                        TextFlow::BothSides | TextFlow::LargestOnly => left.max(right),
                                    };
                                    room < 1.0
                                })
                            }
                            _ => false,
                        };
                        if !blocks_line {
                            return None;
                        }
                        let offset = crate::renderer::float_placement::nested_float_vertical_offset(
                            common, self.dpi,
                        );
                        let top = offset + hwpunit_to_px(i32::from(common.margin.top), self.dpi);
                        // [hwpx-cowork] 2026-12-02 띠 아래끝 = 오프셋 + 차지 상자(바깥 여백 + 위/아래 캡션 + 몸, occupied_box). 종전 몫은
                        // 캡션을 빼, 저장 줄 있는 글상자 문단의 개체 원점(저장 첫 줄 − 띠)이 캡션 몫만큼 내려갔다(한/글 2022 재저장
                        // 시험지 audit-anchor t-pic-text-bottom: 그림 +1857·캡션 +1850).
                        (top < line_h).then(|| {
                            offset
                                + crate::renderer::object_alignment::object_flow_box_height_px(
                                    ctrl, common, self.dpi,
                                )
                        })
                    })
                    .reduce(f64::max)
            });
            // [hwpx-cowork] 2026-11-26 R8C: 저장 줄 없는 글상자 문단의 위아래 그림·도형은 칸과 같은 규칙(
            // 글상자 안도 겹침 피하기 — 걸린 줄을 밀기)으로 놓는다. 띠 = 가로로 겹치는 개체를 쌓은 아래끝(칸
            // `cell_topbottom_stacked_band` 와 같은 함수), 줄은 앞 간격부터 차례로 놓아 띠에 걸린 첫 줄 k 부터 띠 아래.
            // 빈 앵커·안 걸린 글은 뒤 문단 = max(글 끝, 문단 위 + 띠). 한/글 2022 값 r8ctbox(글상자 안 줄 자리):
            // 그림 아래 글 6000·빈 앵커 뒤 6000·오프셋 그림 0·7000·8980·그림 둘 쌓임 4000 → 글 8000·앞 간격 830 은 띠에 흡수
            // (글 6000) / 그림 위 830 + 뒤 문단 띠 끝 8000. 종전(첫 줄만·쌓기 없음·앞 간격 더함·빈 앵커 띠 없음)을 대신한다.
            // 글상자 문단의 줄은 그리기에서 글상자 폭으로 다시 나뉘므로(조판 줄이 한 줄일 수 있다) 띠에 걸린 줄은 실제로 놓인
            // 글줄 상자로 찾는다 — (띠 아래끝, 가장 위 개체 윗끝) px, 문단 위에서.
            let tb_push: Option<(f64, f64)> = (crate::renderer::para_has_no_stored_line_segs(para)
                && host_band.is_none()
                && empty_table_band.is_none())
            .then(|| {
                let inner_hu = crate::renderer::px_to_hwpunit(inner_area.width, self.dpi);
                self.cell_topbottom_stacked_band(para, inner_hu.max(0) as u32, i64::from(inner_hu))
            })
            .flatten();
            let hc_object_band = if tb_push.is_some() { None } else { hc_object_band };
            let host_band = match (host_band, hc_object_band) {
                (Some(a), Some(b)) => Some(a.max(b)),
                (a, b) => a.or(b),
            };
            let flow_top = para_y;
            // [hwpx-cowork] 2026-11-04 글 없는 앵커 문단(표만 든 빈 문단)은 한/글이 빈 줄과 표 띠를 같은
            // 자리에서 시작해 다음 글을 max(띠 끝, 빈 줄 끝)에 둔다 — 칸 안(`reflow_block_table_host_occupied_height`)
            // 과 같은 규칙. 종전에는 띠 아래에 빈 줄을 하나 더 쌓아 다음 글이 한 줄(1980HU) 내려갔다.
            let mut empty_host_band_bottom: Option<f64> = None;
            if textbox_grid.is_some() {
                para_y = inner_area.y + vert_offset
                    + hwpunit_to_px(para.line_segs[0].vertical_pos, self.dpi);
                hc_para_tops.push(para_y);
            } else if let Some(first_ls) = para.line_segs.first() {
                let vpos_y = inner_area.y
                    + vert_offset
                    + textbox_vpos_px(first_ls.vertical_pos, textbox_vpos_origin_hu, self.dpi);
                para_y = vpos_y.max(para_y);
                hc_para_tops.push(match host_band {
                    Some(band) => (para_y - band).max(flow_top),
                    // [hwpx-cowork] 2026-11-26 R8C-2: 저장 줄 없는 문단의 합성 줄 vpos 는 이미 개체에 밀린 자리일 수 있다(옆 자리
                    // 없는 어울림 그림: vpos = 그림 아래). 개체 원점은 문단 위(흐름 위)다 — 종전엔 띠(`hc_object_band`)로 되돌렸다.
                    None if tb_push.is_some() => flow_top,
                    None => para_y,
                });
            } else {
                hc_para_tops.push(para_y);
                if let Some(band) = host_band {
                    if crate::renderer::float_placement::reflow_block_table_host_occupied_height(
                        para, 0.0, band, 0.0, self.dpi,
                    )
                    .is_some()
                    {
                        empty_host_band_bottom = Some(para_y + band);
                    } else {
                        para_y += band;
                    }
                }
            }
            paragraph_origins.push(para_y);
            // [#6651] 글자처럼 개체 폭 합을 첫 줄 글자 오프셋(`first_line_x_offset`)으로
            // 넘기지 않는다. 그 오프셋은 "개체를 문단 시작에 놓고 글자를 뒤에" 두던 옛
            // 모델의 것이고, 지금은 `layout_composed_paragraph` 의 `run_tacs` 분기가 개체의
            // 글자 위치에서 `tac_w` 를 전진시키며 아래 인라인 개체 렌더러가 개체를 그 자리에
            // 놓는다. 오프셋을 겹쳐 주면 글자만 개체 폭만큼 두 번 밀린다 — table-in-tbox
            // 2쪽 "␣[그림]␣서비스 기간" 의 '서' 가 134.3 (한/글 116.8, 그림 17.5).
            let para_col_area = LayoutRect {
                y: para_y,
                ..inner_area
            };
            let cell_ctx = CellContext {
                in_textbox: true,
                parent_para_index: para_index,
                path: {
                    let mut p = parent_cell_path.to_vec();
                    p.push(CellPathEntry {
                        control_index,
                        cell_index: 0,
                        cell_para_index: tb_para_idx,
                        text_direction: 0,
                    });
                    p
                },
            };
            let is_last_para = tb_para_idx + 1 == composed_paras.len();
            // 띠의 원점 = 문단 위(합성 줄 vpos 가 이미 밀린 자리여도) — 개체 원점과 같은 `hc_para_tops`.
            let tb_para_top = hc_para_tops.last().copied().unwrap_or(para_y);
            let tb_first_child = textbox_node.children.len();
            para_y = self.layout_composed_paragraph_in_frame(
                tree,
                &mut textbox_node,
                composed,
                styles,
                &para_col_area,
                para_y,
                0,
                composed.lines.len(),
                section_index,
                tb_para_idx,
                Some(cell_ctx),
                true,
                is_last_para,
                0.0,
                None,
                Some(para),
                None,
                None, // 도형 컨텍스트 — wrap zone 무관
                false,
                false,
                None,
                textbox_grid.as_ref().map(|_| inner_area.y + vert_offset),
            );
            if let Some((band, top)) = tb_push {
                // [hwpx-cowork] 2026-11-26 R8C: 실제로 놓인 글줄을 차례로 보아 띠 [문단 위 + 윗끝, 문단 위 + 아래끝)에 걸린
                // 첫 줄부터 그 줄이 띠 아래끝에 오도록 내린다(앞 간격은 띠에 흡수 — 첫 줄이면 앞 간격 자리도 띠가 차지).
                // 빈 앵커(글 없음)는 줄을 밀지 않는다. 안 걸리면 뒤 문단 = max(글 끝, 문단 위 + 띠).
                let (band_top, band_bottom) = (tb_para_top + top, tb_para_top + band);
                let hit = (!para.text.is_empty())
                    .then(|| {
                        textbox_node.children[tb_first_child..].iter().position(|node| {
                            matches!(node.node_type, RenderNodeType::TextLine(_))
                                && node.bbox.y < band_bottom - 0.01
                                && node.bbox.y + node.bbox.height > band_top + 0.01
                        })
                    })
                    .flatten();
                if let Some(j) = hit {
                    let shift = band_bottom - textbox_node.children[tb_first_child + j].bbox.y;
                    for node in &mut textbox_node.children[tb_first_child + j..] {
                        if matches!(node.node_type, RenderNodeType::TextLine(_)) {
                            Self::translate_subtree_y(node, shift);
                        }
                    }
                    para_y += shift;
                } else {
                    para_y = para_y.max(band_bottom);
                }
            }
            if let Some(bottom) = empty_host_band_bottom {
                para_y = para_y.max(bottom);
            }
            if let Some(band) = empty_table_band {
                let bottom = hc_para_tops[tb_para_idx] + band;
                para_y = para_y.max(bottom);
                empty_table_flow_bottom = empty_table_flow_bottom.max(bottom - inner_area.y);
            }
        }

        if align_by_laid_out_flow {
            let flow_bottom = textbox_node.children[flow_first_child..]
                .iter()
                .map(|node| node.bbox.y + node.bbox.height - inner_area.y)
                .fold(empty_table_flow_bottom, f64::max);
            let free_space =
                (inner_area.height - content_height_for_align.max(flow_bottom)).max(0.0);
            vert_offset = match text_box.vertical_align {
                crate::model::table::VerticalAlign::Center => free_space / 2.0,
                _ => free_space,
            };
            if vert_offset > 0.0 {
                for origin in &mut paragraph_origins {
                    *origin += vert_offset;
                }
                // [hwpx-cowork] PK-40987 한/글 2022(12.0.0.3146 COM 쪽 그림): 저장 줄 없는 세로 가운데 정렬
                // 글상자는 문단 기준 자리차지 표도 글과 함께 내린다(가운데 정렬 시험지: T1 308px,
                // 표 378~454px, A1 460px — 위 정렬 때와 같은 T1→표 간격). 떠 있는 개체가 앵커로 쓰는
                // 문단 위 y 도 흐름을 옮긴 양만큼 옮긴다. 종전에는 글만 내려가고 표는 위 정렬 자리에 남았다.
                for top in &mut hc_para_tops {
                    *top += vert_offset;
                }
                for node in &mut textbox_node.children[flow_first_child..] {
                    Self::translate_subtree_y(node, vert_offset);
                }
                for range in &mut self.para_border_ranges.borrow_mut()[flow_first_border_range..] {
                    range.2 += vert_offset;
                    range.4 += vert_offset;
                    for band in &mut range.10 {
                        band.top += vert_offset;
                        band.bottom += vert_offset;
                        if let Some((_, origin_y)) = band.anchor.as_mut() {
                            *origin_y += vert_offset;
                        }
                    }
                }
                let parent_path: Vec<(usize, usize, usize)> = parent_cell_path
                    .iter()
                    .map(|e| (e.control_index, e.cell_index, e.cell_para_index))
                    .collect();
                tree.translate_inline_shape_positions_y(
                    |(sec, para, _, path)| {
                        *sec == section_index
                            && *para == para_index
                            && path.len() == parent_path.len() + 1
                            && path.starts_with(&parent_path)
                            && path
                                .last()
                                .is_some_and(|&(ci, cell, _)| ci == control_index && cell == 0)
                    },
                    vert_offset,
                );
            }
        }

        // 텍스트 박스 내 인라인 도형 컨트롤 렌더링
        // treat_as_char 도형은 텍스트 흐름 내 문단 시작 위치에 배치
        // 오버플로우된 문단은 제외 (다른 텍스트박스에서 처리)

        let mut inline_y = inner_area.y + vert_offset; // 텍스트 영역 시작 위치
        for (pi, para) in textbox_paragraphs[..para_count].iter().enumerate() {
            // 글과 개체가 같은 실제 문단 배치 결과를 소비한다. 떠 있는 개체의
            // paint 끝을 다음 문단 원점으로 사용하면 글 흐름과 소유가 갈라진다.
            let para_start_y = paragraph_origins[pi];

            // 문단 정렬 조회
            let para_alignment = if pi < composed_paras.len() {
                let para_style_id = composed_paras[pi].para_style_id as usize;
                styles
                    .para_styles
                    .get(para_style_id)
                    .map(|s| s.alignment)
                    .unwrap_or(Alignment::Left)
            } else {
                Alignment::Left
            };

            // [#6465] 인라인 개체가 놓인 **그 줄**을 쓴다 — 첫 줄이 아니다.
            //
            // 저장 사다리가 문단을 두 줄로 적고 개체를 둘째 줄에 배정한 형상
            // (156677575 13쪽: `tp=0`/`tp=9`, 개체 둘 다 text pos 9 = 둘째 줄 시작)
            // 에서 첫 줄로 재면 ① 정렬 기준 폭이 첫 줄 공백 9자만큼 부풀고
            // ② 개체 앞 전진이 그 9자를 또 더하고 ③ y 가 첫 줄 것이 된다.
            // 방출 경로(`emit_line_runs`)는 이미 둘째 줄에 싣고 있었다.
            let inline_line_idx: usize = textbox_grid.as_ref()
                .filter(|_| pi == 0)
                .map(|grid| grid.mixed_line_index)
                .or_else(|| composed_paras
                .get(pi)
                .and_then(|comp| {
                    let first_tac = comp.tac_controls.iter().map(|(pos, _, _)| *pos).min()?;
                    comp.lines
                        .iter()
                        .enumerate()
                        .rev()
                        .find(|(_, line)| line.char_start <= first_tac)
                        .map(|(idx, _)| idx)
                }))
                .unwrap_or(0);
            // 개체가 놓인 줄의 y — 저장 사다리의 그 줄 `vertical_pos` 를 따른다.
            let mut inline_obj_y = if inline_line_idx > 0 {
                para.line_segs
                    .get(inline_line_idx)
                    .map(|seg| {
                        inner_area.y
                            + vert_offset
                            + textbox_vpos_px(seg.vertical_pos, textbox_vpos_origin_hu, self.dpi)
                    })
                    .unwrap_or(para_start_y)
            } else {
                para_start_y
            };

            // 문단 시작 위치로 inline_y 갱신 (이전 문단보다 앞으로 가지 않도록)
            inline_y = inline_y.max(para_start_y);
            // [hwpx-cowork] 2026-11-26 R8C: 같은 문단 위아래 그림끼리의 쌓기 — [왼, 오른, 아래끝] px.
            let mut tb_topbottom_stack: Vec<(f64, f64, f64)> = Vec::new();
            // [hwpx-cowork] 저장 첫 줄이 이 문단 첫머리 자리차지 개체에 밀려 내려갔으면 문단 기준
            // 떠 있는 개체의 세로 원점은 그 첫 줄이 아니라 문단 위다(`stored_head_float_pushdown_hu`).
            let stored_head_float_pushdown_px = if pi < composed_paras.len() {
                crate::renderer::layout::stored_head_float_pushdown_hu(
                    pi.checked_sub(1).and_then(|i| textbox_paragraphs.get(i)),
                    para,
                )
                .map(|hu| hwpunit_to_px(hu, self.dpi))
                .unwrap_or(0.0)
            } else {
                0.0
            };

            // 인라인(treat_as_char) 컨트롤의 총 너비를 먼저 계산하여 정렬에 사용
            let mut total_inline_width = 0.0f64;
            let mut max_inline_height = 0.0f64;
            for ctrl in &para.controls {
                match ctrl {
                    Control::Shape(shape) => {
                        let child_common = shape.as_ref().common();
                        if child_common.treat_as_char {
                            total_inline_width +=
                                hwpunit_to_px(child_common.width as i32, self.dpi);
                            max_inline_height = max_inline_height
                                .max(hwpunit_to_px(child_common.height as i32, self.dpi));
                        }
                    }
                    Control::Picture(pic) => {
                        if pic.common.treat_as_char {
                            total_inline_width += hwpunit_to_px(pic.common.width as i32, self.dpi);
                            max_inline_height = max_inline_height
                                .max(hwpunit_to_px(pic.common.height as i32, self.dpi));
                        }
                    }
                    Control::Equation(eq) => {
                        total_inline_width += hwpunit_to_px(
                            crate::renderer::equation::inline_box::horizontal_metrics(eq)
                                .occupied_width_hwp(),
                            self.dpi,
                        );
                        max_inline_height = max_inline_height.max(hwpunit_to_px(
                            crate::renderer::equation::flow_height_hwp(eq) as i32,
                            self.dpi,
                        ));
                    }
                    Control::Table(table) if table.common.treat_as_char => {
                        total_inline_width += hwpunit_to_px(table.flow_width_hu() as i32, self.dpi)
                            + hwpunit_to_px(table.outer_margin_left as i32, self.dpi)
                            + hwpunit_to_px(table.outer_margin_right as i32, self.dpi);
                    }
                    _ => {}
                }
            }

            // 인라인 컨트롤의 시작 x 위치 (정렬 기반)
            // 이미지+텍스트 전체 폭을 기준으로 정렬 (함께 센터링)
            let first_line_text_width: f64 =
                if total_inline_width > 0.0 && pi < composed_paras.len() {
                    if let Some(first_line) = composed_paras[pi].lines.get(inline_line_idx) {
                        let tab_width = styles
                            .para_styles
                            .get(composed_paras[pi].para_style_id as usize)
                            .map(|s| styles.default_tab_width(s.default_tab_width))
                            .unwrap_or(0.0);
                        first_line
                            .runs
                            .iter()
                            .map(|run| {
                                let mut ts = run.text_style(styles);
                                ts.default_tab_width = tab_width;
                                estimate_text_width(&run.text, &ts)
                            })
                            .sum()
                    } else {
                        0.0
                    }
                } else {
                    0.0
                };
            // [#5820 축3] 한글은 오른쪽 정렬 폭에서 말미 공백을 제외한다 — 글상자
            // [로고A][로고B][공백5] RIGHT 문단에서 포함하면 로고가 말미 공백 폭
            // (32.7px)만큼 좌측 이탈한다(156560092 실측: 한글 로고 B 우변 여백
            // 4.1px vs rhwp 36.8). paragraph_layout 의 셀-밖 Right 제외 규칙과
            // 같은 계약이다.
            //
            // [Issue #6173] 말미 판정은 **마지막 인라인 개체 뒤**부터다 —
            // `[로고A][공백4][로고B][공백2]` 는 공백 6칸 run 하나로 합성되므로
            // run 만 보고 뒤에서 세면 로고 사이 4칸(26.7px)까지 걷어내 로고가
            // 그만큼 우측으로 밀리고 마지막 로고가 글상자 밖으로 잘린다.
            // paragraph_layout 의 셀-밖 Right 경로와 **같은 헬퍼**를 쓴다.
            let trailing_ws_width: f64 =
                if para_alignment == Alignment::Right && pi < composed_paras.len() {
                    let comp = &composed_paras[pi];
                    comp.lines
                        .get(inline_line_idx)
                        .map(|line| {
                            let line_end = line.char_start
                                + line
                                    .runs
                                    .iter()
                                    .map(|r| r.text.chars().count())
                                    .sum::<usize>();
                            let last_obj = comp
                                .tac_controls
                                .iter()
                                .map(|(pos, _, _)| *pos)
                                .filter(|pos| *pos >= line.char_start && *pos <= line_end)
                                .max();
                            trailing_space_width_after_last_inline_object(
                                line,
                                last_obj,
                                styles,
                                false,
                                estimate_text_width,
                            )
                        })
                        .unwrap_or(0.0)
                } else {
                    0.0
                };
            let total_line_width = total_inline_width + first_line_text_width - trailing_ws_width;
            let mut inline_x = match para_alignment {
                Alignment::Center | Alignment::Distribute => {
                    inner_area.x + (inner_area.width - total_line_width).max(0.0) / 2.0
                }
                Alignment::Right => inner_area.x + (inner_area.width - total_line_width).max(0.0),
                _ => inner_area.x,
            };

            let space_advance_override = if pi < composed_paras.len() {
                textbox_tac_space_advance_override(
                    para,
                    &composed_paras[pi],
                    total_inline_width,
                    para_alignment,
                    self.dpi,
                )
            } else {
                None
            };

            let control_text_positions = para.control_text_positions();
            // [#6465] 개체 앞 전진은 **그 개체가 놓인 줄의 시작**부터 잰다. 0 부터 재면
            // 앞 줄의 글자 폭까지 더해 개체가 그만큼 우측으로 밀린다.
            let mut text_cursor = composed_paras
                .get(pi)
                .and_then(|comp| comp.lines.get(inline_line_idx))
                .map(|line| line.char_start)
                .unwrap_or(0);

            // [hwpx-cowork] 글상자 안 떠 있는 도형·그림도 떠 있는 표와 같은 한/글 규칙으로 놓는다
            // (vendor/README 72, `nested_float_origin_x`) — 가로는 단·쪽 = 글 영역, 종이 = 글상자
            // 상자, 문단 = 글 영역 − 문단 여백에서 정렬·오프셋·바깥 여백, 세로는 문단 위 + 오프셋 +
            // 바깥 위여백. 종전 도형은 글상자 상자 왼끝 + 오프셋(정렬·안 여백 무시), 그림은 글 영역
            // 정렬(종이 기준·바깥 여백 무시)이었다(조판 회귀 2026-11-03 글상자 묶음 실측).
            let hc_para_top = hc_para_tops.get(pi).copied().unwrap_or(para_start_y);
            let hc_nested_origin = |common: &crate::model::shape::CommonObjAttr,
                                    obj_w: f64|
             -> Option<(f64, f64)> {
                let ps = styles.para_styles.get(para.para_shape_id as usize);
                let frame = crate::renderer::float_placement::NestedFloatFrame {
                    text_x: inner_area.x,
                    text_w: inner_area.width,
                    box_x: base_x,
                    box_w: w,
                    para_margin_left: ps.map(|s| s.margin_left).unwrap_or(0.0),
                    para_margin_right: ps.map(|s| s.margin_right).unwrap_or(0.0),
                };
                let x = crate::renderer::float_placement::nested_float_origin_x(
                    common,
                    obj_w,
                    hwpunit_to_px(i32::from(common.margin.left), self.dpi),
                    hwpunit_to_px(i32::from(common.margin.right), self.dpi),
                    &frame,
                    self.dpi,
                )?;
                let y = hc_para_top
                    + crate::renderer::float_placement::nested_float_vertical_offset(
                        common, self.dpi,
                    )
                    + hwpunit_to_px(i32::from(common.margin.top), self.dpi);
                Some((x, y))
            };

            // 개체가 여러 줄에 나뉘면 개체마다 **자기 줄**의 정렬 시작·글자 전진 원점·y 를 쓴다.
            // 위 기준 줄 하나(#6465)로 모두 재면 줄바꿈된 개체가 첫 줄 오른쪽으로 이어 붙어
            // 글상자 밖으로 나간다. 줄 y 는 저장 사다리가 있으면 그 줄의 vpos, 없으면 조판한
            // 줄 높이·줄 간격의 누적이다(본문 글줄이 쓰는 것과 같은 값).
            let tac_line_plan = composed_paras.get(pi).filter(|_| textbox_grid.is_none()).and_then(|comp| {
                let tac_width = |ctrl: &Control| -> Option<(f64, f64)> {
                    match ctrl {
                        Control::Shape(shape) if shape.as_ref().common().treat_as_char => {
                            let c = shape.as_ref().common();
                            Some((
                                hwpunit_to_px(c.width as i32, self.dpi),
                                hwpunit_to_px(c.height as i32, self.dpi),
                            ))
                        }
                        Control::Picture(pic) if pic.common.treat_as_char => Some((
                            hwpunit_to_px(pic.common.width as i32, self.dpi),
                            hwpunit_to_px(pic.common.height as i32, self.dpi),
                        )),
                        Control::Equation(eq) => Some((
                            hwpunit_to_px(
                                crate::renderer::equation::flow_width_hwp(eq) as i32,
                                self.dpi,
                            ),
                            hwpunit_to_px(
                                crate::renderer::equation::flow_height_hwp(eq) as i32,
                                self.dpi,
                            ),
                        )),
                        Control::Table(table) if table.common.treat_as_char => Some((
                            hwpunit_to_px(table.flow_width_hu() as i32, self.dpi)
                                + hwpunit_to_px(table.outer_margin_left as i32, self.dpi)
                                + hwpunit_to_px(table.outer_margin_right as i32, self.dpi),
                            0.0,
                        )),
                        _ => None,
                    }
                };
                let line_of = |pos: usize| {
                    comp.lines
                        .iter()
                        .enumerate()
                        .rev()
                        .find(|(_, line)| line.char_start <= pos)
                        .map(|(idx, _)| idx)
                        .unwrap_or(0)
                };
                let stream_line_owners = if para.text.is_empty()
                    || styles.flow_options.bottom_object_baseline
                {
                    comp.control_line_indices(para)
                } else {
                    None
                };
                let ctrl_line: Vec<Option<usize>> = para
                    .controls
                    .iter()
                    .enumerate()
                    .map(|(ci, ctrl)| {
                        tac_width(ctrl)?;
                        // [hwpx-cowork] #9076. Text character positions
                        // alias every object in a control-only paragraph.
                        // The stored/reflowed control stream owns their lines.
                        if para.text.is_empty() || styles.flow_options.bottom_object_baseline {
                            if let Some(owner) = stream_line_owners.as_ref()
                                .and_then(|owners| owners.get(ci).copied())
                                .or_else(|| super::control_line_seg_index(para, ci))
                                .filter(|&line| line < comp.lines.len())
                            {
                                return Some(owner);
                            }
                        }
                        Some(line_of(control_text_positions.get(ci).copied()?))
                    })
                    .collect();
                let lines_used: std::collections::BTreeSet<usize> =
                    ctrl_line.iter().flatten().copied().collect();
                if lines_used.len() < 2 {
                    return None;
                }
                let tab_width = styles
                    .para_styles
                    .get(comp.para_style_id as usize)
                    .map(|s| styles.default_tab_width(s.default_tab_width))
                    .unwrap_or(0.0);
                let mut start_x = Vec::with_capacity(comp.lines.len());
                let mut line_y = Vec::with_capacity(comp.lines.len());
                let mut line_h = Vec::with_capacity(comp.lines.len());
                let mut cursor_y = para_start_y;
                for (li, line) in comp.lines.iter().enumerate() {
                    let (mut w, mut h) = (0.0f64, 0.0f64);
                    for (ci, ctrl) in para.controls.iter().enumerate() {
                        if ctrl_line[ci] == Some(li) {
                            if let Some((cw, ch)) = tac_width(ctrl) {
                                w += cw;
                                h = h.max(ch);
                            }
                        }
                    }
                    let text_w: f64 = line
                        .runs
                        .iter()
                        .map(|run| {
                            let mut ts = run.text_style(styles);
                            ts.default_tab_width = tab_width;
                            estimate_text_width(&run.text, &ts)
                        })
                        .sum();
                    // 본문과 같은 소유 줄·말미 공백 계약을 쓴다. 마지막 개체 앞의
                    // 공백은 개체 사이 내용이므로 가운데·오른쪽 정렬 폭에 남긴다.
                    let last_inline_object_pos = ctrl_line
                        .iter()
                        .enumerate()
                        .filter(|(_, owner)| **owner == Some(li))
                        .filter_map(|(ci, _)| control_text_positions.get(ci).copied())
                        .max();
                    let center_excludes_trailing_ws = center_alignment_excludes_trailing_space(
                        para_alignment,
                        line,
                        last_inline_object_pos,
                        li + 1 == comp.lines.len(),
                        !crate::renderer::para_has_no_stored_line_segs(para),
                    );
                    let trailing_ws_width =
                        if para_alignment == Alignment::Right || center_excludes_trailing_ws {
                            trailing_space_width_after_last_inline_object(
                                line,
                                last_inline_object_pos,
                                styles,
                                center_excludes_trailing_ws,
                                estimate_text_width,
                            )
                        } else {
                            0.0
                        };
                    let total = w + text_w - trailing_ws_width;
                    start_x.push(match para_alignment {
                        Alignment::Center | Alignment::Distribute => {
                            inner_area.x + (inner_area.width - total).max(0.0) / 2.0
                        }
                        Alignment::Right => inner_area.x + (inner_area.width - total).max(0.0),
                        _ => inner_area.x,
                    });
                    let y = para
                        .line_segs
                        .get(li)
                        .map(|seg| {
                            inner_area.y
                                + vert_offset
                                + textbox_vpos_px(
                                    seg.vertical_pos,
                                    textbox_vpos_origin_hu,
                                    self.dpi,
                                )
                        })
                        .unwrap_or(cursor_y);
                    line_y.push(y);
                    line_h.push(h);
                    cursor_y = y + hwpunit_to_px(line.line_height + line.line_spacing, self.dpi);
                }
                Some((ctrl_line, start_x, line_y, line_h))
            });
            let mut plan_line: Option<usize> = None;

            for (ctrl_idx_in_para, ctrl) in para.controls.iter().enumerate() {
                if let Some((ctrl_line, start_x, line_y, line_h)) = tac_line_plan.as_ref() {
                    if let Some(line) = ctrl_line.get(ctrl_idx_in_para).copied().flatten() {
                        if plan_line != Some(line) {
                            plan_line = Some(line);
                            inline_x = start_x[line];
                            text_cursor = composed_paras[pi].lines[line].char_start;
                            inline_obj_y = line_y[line];
                            max_inline_height = line_h[line];
                        }
                    }
                }
                let ctrl_text_pos = control_text_positions
                    .get(ctrl_idx_in_para)
                    .copied()
                    .unwrap_or(text_cursor);
                let mut advance_to_control = |inline_x: &mut f64| {
                    if ctrl_text_pos > text_cursor && pi < composed_paras.len() {
                        *inline_x += measure_composed_text_range_width(
                            &composed_paras[pi],
                            styles,
                            text_cursor,
                            ctrl_text_pos,
                            space_advance_override,
                        );
                        text_cursor = ctrl_text_pos;
                    }
                };

                match ctrl {
                    Control::Shape(shape) => {
                        let child_common = shape.as_ref().common();

                        let child_w = hwpunit_to_px(child_common.width as i32, self.dpi);
                        let child_h = hwpunit_to_px(child_common.height as i32, self.dpi);

                        let (child_x, child_y) = if child_common.treat_as_char {
                            // 인라인 도형: 텍스트 내 삽입 위치까지의 advance를 반영하여 배치
                            advance_to_control(&mut inline_x);
                            let x = inline_x;
                            inline_x += child_w;
                            (x, inline_obj_y)
                        } else if let Some(origin) =
                            self.hc_page_escaped_origin(child_common, child_w, child_h)
                        {
                            origin
                        } else if let Some(origin) = hc_nested_origin(child_common, child_w) {
                            origin
                        } else {
                            // 절대 위치 도형 — 세로 기준이 Para(앵커 문단)이면 글상자
                            // 상단이 아니라 앵커 문단의 시작 y 에서 오프셋을 적용한다.
                            let anchor_y = if matches!(
                                child_common.vert_rel_to,
                                crate::model::shape::VertRelTo::Para
                            ) {
                                para_start_y - stored_head_float_pushdown_px
                            } else {
                                base_y
                            };
                            // 문단/단 기준은 글상자 테두리가 아니라 안 여백을
                            // 제외한 텍스트 프레임에서 시작한다. 밴드 계산과
                            // 실제 개체가 같은 가로 원점을 소비한다.
                            let anchor_x = if matches!(
                                child_common.horz_rel_to,
                                crate::model::shape::HorzRelTo::Para
                                    | crate::model::shape::HorzRelTo::Column
                            ) {
                                inner_area.x
                            } else {
                                base_x
                            };
                            (
                                anchor_x
                                    + hwpunit_to_px(
                                        child_common.horizontal_offset as i32,
                                        self.dpi,
                                    ),
                                anchor_y
                                    + hwpunit_to_px(child_common.vertical_offset as i32, self.dpi),
                            )
                        };

                        // 중첩 도형: 현재 글상자의 경로 엔트리를 추가하여 자식에 전달
                        let mut nested_parent_path = parent_cell_path.to_vec();
                        nested_parent_path.push(CellPathEntry {
                            control_index,
                            cell_index: 0,
                            cell_para_index: pi,
                            text_direction: 0,
                        });
                        let empty_map = std::collections::HashMap::new();
                        // [hwpx-cowork] 쪽·종이 기준으로 그릇을 벗어난 개체는 글상자 글 영역에 넣지
                        // 않는다(글상자 잘림·늘림 대상 아님).
                        let hc_escaped = self.hc_is_page_escaped(child_common);
                        let child_parent: &mut RenderNode = if hc_escaped {
                            &mut *shape_node
                        } else {
                            &mut textbox_node
                        };
                        self.layout_shape_object(
                            tree,
                            child_parent,
                            shape.as_ref(),
                            child_x,
                            child_y,
                            child_w,
                            child_h,
                            section_index,
                            para_index,
                            ctrl_idx_in_para,
                            styles,
                            bin_data_content,
                            &empty_map,
                            &nested_parent_path,
                            None, // [Task #1138] TODO: layout_textbox_content 에 cell ctx propagate (별도 후속)
                            false,
                        );
                    }
                    Control::Picture(pic) => {
                        // [Task #1171] 글상자 내부 picture — cellPath sentinel(cell_index=0)을
                        // 빌드해 ImageNode.cell_context 로 전달. text-run(1963행)/표 경로와 동일 패턴.
                        // 식별자: (바깥 Shape control_index, cell_index=0, 글상자 문단 pi). innerControlIdx 는
                        // layout_picture 의 control_index 인자(= ctrl_idx_in_para)로 별도 전달된다.
                        let pic_cell_ctx = CellContext {
                            in_textbox: true,
                            parent_para_index: para_index,
                            path: {
                                let mut p = parent_cell_path.to_vec();
                                p.push(CellPathEntry {
                                    control_index,
                                    cell_index: 0,
                                    cell_para_index: pi,
                                    text_direction: 0,
                                });
                                p
                            },
                        };
                        if pic.common.treat_as_char {
                            // 인라인 이미지: 텍스트 내 삽입 위치까지의 advance를 반영하여 배치
                            advance_to_control(&mut inline_x);
                            let pic_w = hwpunit_to_px(pic.common.width as i32, self.dpi);
                            let pic_h = hwpunit_to_px(pic.common.height as i32, self.dpi);
                            // [Task #477] 도형 컨테이너 폭 초과 시 비율 유지 클램프
                            let clamped_w = pic_w.min(inner_area.width);
                            let clamped_h = if pic_w > 0.0 {
                                pic_h * (clamped_w / pic_w)
                            } else {
                                pic_h
                            };
                            // A saved object line owns its baseline, which need
                            // not be the bottom of the object box. Preserve the
                            // baseline proportion for each inline picture when
                            // the complete saved line matches this object row.
                            // Without an authoritative row, keep the existing
                            // composed bottom alignment (#5820).
                            let baseline_fraction = para
                                .line_segs
                                .get(inline_line_idx)
                                .filter(|line| {
                                    !para.stored_text_partition_is_dirty()
                                        && !para.cell_format_vpos_dirty
                                        && line.tag
                                            & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
                                            == 0
                                        && line.line_height > 0
                                        && line.baseline_distance >= 0
                                        && line.baseline_distance <= line.line_height
                                        && (max_inline_height
                                            - hwpunit_to_px(line.line_height, self.dpi))
                                            .abs()
                                            <= self.dpi / 7200.0
                                })
                                .map(|line| {
                                    f64::from(line.baseline_distance)
                                        / f64::from(line.line_height)
                                })
                                .unwrap_or(1.0);
                            // [hwpx-cowork] X1: inline object baseline uses the owning row's baseline
                            // and grid offset in the textbox list as well.
                            let picture_top = composed_paras.get(pi).and_then(|composed| {
                                let row = plan_line.unwrap_or(inline_line_idx);
                                let line = composed.lines.get(row)?;
                                let extra = composed.line_top_extra.get(row).copied().unwrap_or(0);
                                (styles.flow_options.bottom_object_baseline && line.line_height > 0)
                                    .then(|| {
                                        let baseline = hwpunit_to_px(line.baseline_distance + extra, self.dpi);
                                        let (_, _, margin_top, _) =
                                            super::paragraph_layout::tac_picture_outer_margins_px(pic, self.dpi);
                                        self.inline_picture_top(Some(para), styles, &[], inline_obj_y, baseline, pic)
                                            + margin_top
                                    })
                            });
                            let pic_container = LayoutRect {
                                x: inline_x,
                                // [#6465] 개체가 뒤 줄에 배정됐으면 그 줄의 y 를 쓴다.
                                y: picture_top.unwrap_or_else(|| {
                                    inline_obj_y + (max_inline_height - clamped_h).max(0.0) * baseline_fraction
                                }),
                                width: clamped_w,
                                height: clamped_h,
                            };
                            // [Task #1151 v4] 글상자 내부 picture (inline) — section/para/control
                            // 전달하여 findPictureAtClick 의 secIdx undefined skip 차단.
                            self.layout_picture(
                                tree,
                                &mut textbox_node,
                                pic,
                                &pic_container,
                                bin_data_content,
                                Alignment::Left,
                                Some(section_index),
                                Some(para_index),
                                Some(ctrl_idx_in_para),
                                Some(&pic_cell_ctx),
                                styles,
                            );
                            inline_x += clamped_w;
                        } else if let Some(((hc_x, hc_y), hc_escaped)) = self
                            // [hwpx-cowork] 쪽·종이 기준(·제한 끈) 그림은 그릇을 벗어나 쪽 좌표에 놓는다.
                            .hc_page_escaped_origin(
                                &pic.common,
                                hwpunit_to_px(pic.common.width as i32, self.dpi),
                                hwpunit_to_px(pic.common.height as i32, self.dpi),
                            )
                            .map(|o| (o, true))
                            .or_else(|| {
                                hc_nested_origin(
                                    &pic.common,
                                    hwpunit_to_px(pic.common.width as i32, self.dpi),
                                )
                                .map(|o| (o, false))
                            }) {
                            // [hwpx-cowork] 위 `hc_nested_origin` 자리에 그대로 놓는다 — 자리를 이미
                            // 정했으므로 정렬·오프셋을 비운 사본을 그 자리 왼쪽 위에 맞춰 그린다.
                            let mut placed = pic.clone();
                            placed.common.horizontal_offset = 0;
                            placed.common.vertical_offset = 0;
                            placed.common.horz_align = crate::model::shape::HorzAlign::Left;
                            placed.common.vert_align = crate::model::shape::VertAlign::Top;
                            let pic_w = hwpunit_to_px(pic.common.width as i32, self.dpi);
                            let pic_h = hwpunit_to_px(pic.common.height as i32, self.dpi);
                            // [hwpx-cowork] 2026-11-26 R8C: 저장 줄 없는 글상자 문단의 문단 기준 위아래 그림이 앞 그림과 가로로
                            // 겹치면 그 아래로(칸 그리기와 같은 쌓기, r8ctbox tbox-two-pics: 둘째 그림 0 → 4000).
                            let hc_y = if !hc_escaped
                                && crate::renderer::para_has_no_stored_line_segs(para)
                                && !pic.common.treat_as_char
                                && pic.common.text_wrap == crate::model::shape::TextWrap::TopAndBottom
                                && pic.common.flow_with_text
                                && matches!(pic.common.vert_rel_to, crate::model::shape::VertRelTo::Para)
                            {
                                let below = tb_topbottom_stack
                                    .iter()
                                    .filter(|(l, r, _)| hc_x < *r && *l < hc_x + pic_w)
                                    .map(|(_, _, b)| *b)
                                    .fold(hc_y, f64::max);
                                tb_topbottom_stack.push((
                                    hc_x,
                                    hc_x + pic_w,
                                    below + pic_h + hwpunit_to_px(i32::from(pic.common.margin.bottom), self.dpi),
                                ));
                                below
                            } else {
                                hc_y
                            };
                            let pic_container = LayoutRect {
                                x: hc_x,
                                y: hc_y,
                                width: inner_area.width + pic_w,
                                height: inner_area.height + pic_h,
                            };
                            let pic_parent: &mut RenderNode = if hc_escaped {
                                &mut *shape_node
                            } else {
                                &mut textbox_node
                            };
                            self.layout_picture(
                                tree,
                                pic_parent,
                                &placed,
                                &pic_container,
                                bin_data_content,
                                Alignment::Left,
                                Some(section_index),
                                Some(para_index),
                                Some(ctrl_idx_in_para),
                                Some(&pic_cell_ctx),
                                styles,
                            );
                            if !hc_escaped {
                                max_inline_height = max_inline_height.max(pic_h);
                            }
                        } else {
                            // 절대 위치 이미지
                            // [hwpx-cowork] 첫 줄이 이 그림에 밀린 문단이면 문단 위가 원점이다.
                            let pic_anchor_y = if stored_head_float_pushdown_px > 0.0
                                && matches!(
                                    pic.common.vert_rel_to,
                                    crate::model::shape::VertRelTo::Para
                                ) {
                                para_start_y - stored_head_float_pushdown_px
                            } else {
                                inline_y
                            };
                            let pic_container = LayoutRect {
                                x: inner_area.x,
                                y: pic_anchor_y,
                                width: inner_area.width,
                                height: (inner_area.height - (pic_anchor_y - inner_area.y)).max(0.0),
                            };
                            // [Task #1151 v4] 글상자 내부 picture (absolute) — section/para/control 전달.
                            self.layout_picture(
                                tree,
                                &mut textbox_node,
                                pic,
                                &pic_container,
                                bin_data_content,
                                para_alignment,
                                Some(section_index),
                                Some(para_index),
                                Some(ctrl_idx_in_para),
                                Some(&pic_cell_ctx),
                                styles,
                            );
                            let pic_h = hwpunit_to_px(pic.common.height as i32, self.dpi);
                            max_inline_height = max_inline_height.max(pic_h);
                        }
                    }
                    Control::Equation(eq) => {
                        // 글상자 내 수식: 항상 글자처럼 인라인 배치
                        let eq_w = hwpunit_to_px(
                            crate::renderer::equation::inline_box::horizontal_metrics(eq)
                                .occupied_width_hwp(),
                            self.dpi,
                        );
                        let eq_h = hwpunit_to_px(
                            crate::renderer::equation::flow_height_hwp(eq) as i32,
                            self.dpi,
                        );
                        // [Task #962] 글상자 내부 paragraph 의 inline equation 은
                        // paragraph_layout 가 layout_composed_paragraph 경로에서 정확한
                        // gap 위치 (text 사이) 에 emit 한다. 본 두번째 loop 는
                        // paragraph_layout 미지원 이전의 legacy fallback. paragraph_layout
                        // 가 이미 inline_shape_position 으로 등록한 경우 중복 emit 차단.
                        // (시험지 page 2 문14 <보기> textbox 의 6개 inline 수식이
                        //  paragraph_layout + 본 분기 양쪽에서 각각 emit → 중복).
                        let equiv_cell_ctx = CellContext {
                            in_textbox: true,
                            parent_para_index: para_index,
                            path: {
                                let mut p = parent_cell_path.to_vec();
                                p.push(CellPathEntry {
                                    control_index,
                                    cell_index: 0,
                                    cell_para_index: pi,
                                    text_direction: 0,
                                });
                                p
                            },
                        };
                        if tree
                            .get_inline_shape_position(
                                section_index,
                                pi,
                                ctrl_idx_in_para,
                                Some(&equiv_cell_ctx),
                            )
                            .is_some()
                        {
                            // paragraph_layout 가 이미 emit — inline_x 만 advance
                            inline_x += eq_w;
                        } else {
                            let (eq_x, eq_y) = {
                                let x = inline_x;
                                inline_x += eq_w;
                                (x, inline_obj_y)
                            };

                            let font_size_px = hwpunit_to_px(eq.font_size as i32, self.dpi);
                            let super::super::equation::PaintParts {
                                layout_box,
                                color_str,
                                svg_content,
                            } = super::super::equation::paint_parts(eq, self.dpi);

                            let eq_node = RenderNode::new(
                                tree.next_id(),
                                RenderNodeType::Equation(EquationNode {
                                    svg_content,
                                    layout_box,
                                    color_str,
                                    color: eq.color,
                                    script: eq.script.clone(),
                                    font_size: font_size_px,
                                    section_index: Some(section_index),
                                    para_index: Some(para_index),
                                    control_index: Some(ctrl_idx_in_para),
                                    cell_index: None,
                                    cell_para_index: None,
                                    note_ref: None,
                                }),
                                BoundingBox::new(
                                    crate::renderer::equation::inline_box::horizontal_metrics(eq)
                                        .content_origin_x(eq_x, self.dpi),
                                    eq_y,
                                    hwpunit_to_px(
                                        crate::renderer::equation::inline_box::horizontal_metrics(
                                            eq,
                                        )
                                        .content_width_hwp,
                                        self.dpi,
                                    ),
                                    eq_h,
                                ),
                            );
                            textbox_node.children.push(eq_node);
                        }
                    }
                    Control::Table(table) => {
                        // TextBox 내 인라인 표 렌더링
                        // 현재 글상자의 경로 + 이 문단의 표 컨트롤 인덱스를 전달
                        let mut table_enclosing_path = parent_cell_path.to_vec();
                        table_enclosing_path.push(CellPathEntry {
                            control_index,
                            cell_index: 0,
                            cell_para_index: pi,
                            text_direction: 0,
                        });
                        // 호스트 문단의 정렬 속성
                        let host_align = styles
                            .para_styles
                            .get(para.para_shape_id as usize)
                            .map(|ps| ps.alignment)
                            .unwrap_or(Alignment::Left);
                        // [hwpx-cowork] 글자처럼 취급하지 않는 표는 칸 안과 같은 한/글 규칙으로 놓는다 —
                        // 가로는 글 영역/글상자 상자 기준 정렬·오프셋·바깥 여백, 세로는 문단 위 +
                        // 오프셋 + 바깥 위여백. 종전에는 오프셋을 읽지 않고 문단 정렬로 x 를, 첫 저장
                        // 줄 y 로 위를 정해 제목 글자와 겹쳤다(upstream #8513). 세로 기준이 쪽·종이인
                        // 표는 규칙 밖이라 종전대로 둔다.
                        let hc_float = if table.common.treat_as_char {
                            None
                        } else {
                            let ps = styles.para_styles.get(para.para_shape_id as usize);
                            let frame = crate::renderer::float_placement::NestedFloatFrame {
                                text_x: inner_area.x,
                                text_w: inner_area.width,
                                box_x: base_x,
                                box_w: w,
                                para_margin_left: ps.map(|s| s.margin_left).unwrap_or(0.0),
                                para_margin_right: ps.map(|s| s.margin_right).unwrap_or(0.0),
                            };
                            // [hwpx-cowork] 2026-12-03 가로 정렬은 차지 상자(occupied_box — 바깥 여백 + 옆 캡션 폭·간격 + 몸) 전체에 건다.
                            // 종전엔 몸 폭만 정렬하고 왼 캡션 몫을 그 뒤에 더해, 가운데·오른 정렬 표가 캡션 폭만큼 오른쪽으로 밀리고
                            // 오른 정렬이면 글상자 밖으로 나갔다. 한/글 2022 재저장(시험지 `scripts/layout-probe-sets/layoutrest.mjs`,
                            // 글상자 42000 안 표 20000·여백 283·캡션 폭 8503·간격 850): 가운데 + 왼 캡션 캡션 x 6324·칸 글 x 16188,
                            // 가운데 + 오른 캡션 칸 글 6828·캡션 27168, 오른 + 왼 캡션 12360·22224, 오른 + 오른 캡션 12876·33216
                            // (상자 29919 를 가운데 6040 / 오른 12081 에 놓은 값). 본문 표(capalign)와 같은 규칙.
                            let side_caption_w = table
                                .caption
                                .as_ref()
                                .filter(|c| {
                                    !c.paragraphs.is_empty()
                                        && matches!(
                                            c.direction,
                                            crate::model::shape::CaptionDirection::Left
                                                | crate::model::shape::CaptionDirection::Right
                                        )
                                })
                                .map_or(0.0, |c| hwpunit_to_px(c.width as i32 + c.spacing as i32, self.dpi));
                            crate::renderer::float_placement::nested_float_origin_x(
                                &table.common,
                                hwpunit_to_px(table.common.width as i32, self.dpi) + side_caption_w,
                                hwpunit_to_px(table.outer_margin_left as i32, self.dpi),
                                hwpunit_to_px(table.outer_margin_right as i32, self.dpi),
                                &frame,
                                self.dpi,
                            )
                            .map(|x| {
                                let top = hc_para_tops.get(pi).copied().unwrap_or(para_start_y)
                                    + crate::renderer::float_placement::nested_float_vertical_offset(
                                        &table.common,
                                        self.dpi,
                                    )
                                    + hwpunit_to_px(table.outer_margin_top as i32, self.dpi);
                                (x, top)
                            })
                        };
                        // [hwpx-cowork] 2026-12-02 글상자 안 떠 있는 표의 캡션 — 종전에는 그리지 않았고(`layout_embedded_table` 에 캡션
                        // 갈래 없음), 위 캡션·왼 캡션 몫도 표 몸 자리에 넣지 않았다. 차지 상자(occupied_box)는 위 캡션이면 몸 위에 캡션 + 간격,
                        // 왼 캡션이면 몸 왼쪽에 캡션 폭 + 간격을 둔다. 한/글 2022 재저장(시험지 audit-anchor): t-tb-text-top 표 위 2126
                        // (= 283 + 1000 + 850)·캡션 위 277, t-tb-text-bottom 캡션 위 4146, t-tb-text-left 칸 글 x +9353(왼 정렬 표).
                        // 가운데·오른 정렬 표의 왼 캡션 몫, 글자처럼 표의 캡션은 이 갈래 밖이다(미측정).
                        let tb_caption = table
                            .caption
                            .as_ref()
                            .filter(|c| !c.paragraphs.is_empty() && !table.common.treat_as_char);
                        let (tb_cap_h, tb_cap_gap) = tb_caption.map_or((0.0, 0.0), |c| {
                            (
                                self.calculate_caption_height(&table.caption, styles),
                                hwpunit_to_px(c.spacing as i32, self.dpi),
                            )
                        });
                        let hc_float = hc_float.map(|(x, y)| match tb_caption {
                            Some(c) if c.direction == crate::model::shape::CaptionDirection::Top => {
                                (x, y + tb_cap_h + tb_cap_gap)
                            }
                            Some(c) if c.direction == crate::model::shape::CaptionDirection::Left => {
                                (x + hwpunit_to_px(c.width as i32, self.dpi) + tb_cap_gap, y)
                            }
                            _ => (x, y),
                        });
                        // [hwpx-cowork] 쪽·종이 기준 표는 그릇을 벗어나 쪽 좌표에 놓고(글상자 글 영역
                        // 밖), 글상자 안 흐름을 밀지 않는다.
                        let hc_escaped_table = if table.common.treat_as_char {
                            None
                        } else {
                            self.hc_page_escaped_origin(
                                &table.common,
                                hwpunit_to_px(table.common.width as i32, self.dpi),
                                hwpunit_to_px(table.common.height as i32, self.dpi),
                            )
                        };
                        if let Some((ex, ey)) = hc_escaped_table {
                            self.layout_embedded_table(
                                tree,
                                &mut *shape_node,
                                table,
                                styles,
                                &inner_area,
                                ey,
                                Some((
                                    section_index,
                                    para_index,
                                    &table_enclosing_path,
                                    ctrl_idx_in_para,
                                )),
                                bin_data_content,
                                host_align,
                                Some(ex),
                            );
                            continue;
                        }
                        // 글상자 안에서 글앞으로/글뒤로 떠 있는 표는 자기 가로·세로 오프셋 자리에 놓는다.
                        // 글상자 안의 단·문단 기준은 글상자 글 영역이다.
                        let floating_offset = textbox_floating_table_offset_px(
                            &table.common,
                            table.outer_margin_left,
                            table.outer_margin_top,
                            self.dpi,
                        );
                        let table_ctx = CellContext {
                            in_textbox: true,
                            parent_para_index: para_index,
                            path: table_enclosing_path.clone(),
                        };
                        let inline_origin = table
                            .common
                            .treat_as_char
                            .then(|| {
                                tree.get_inline_shape_position(
                                    section_index,
                                    pi,
                                    ctrl_idx_in_para,
                                    Some(&table_ctx),
                                )
                            })
                            .flatten();
                        let table_inline_x = if table.common.treat_as_char {
                            advance_to_control(&mut inline_x);
                            let x =
                                inline_x + hwpunit_to_px(table.outer_margin_left as i32, self.dpi);
                            inline_x += hwpunit_to_px(table.flow_width_hu() as i32, self.dpi)
                                + hwpunit_to_px(table.outer_margin_left as i32, self.dpi)
                                + hwpunit_to_px(table.outer_margin_right as i32, self.dpi);
                            Some(inline_origin.map_or(x, |(x, _)| x))
                        } else {
                            hc_float.map(|(x, _)| x).or_else(|| floating_offset.map(|(dx, _)| inner_area.x + dx))
                        };
                        let dy = floating_offset.map_or(0.0, |(_, dy)| dy);
                        let fallback_y = if table.common.treat_as_char {
                            inline_obj_y + hwpunit_to_px(table.outer_margin_top as i32, self.dpi)
                        } else {
                            para_start_y + dy
                        };
                        let table_y = inline_origin.map_or(fallback_y, |(_, y)| y);
                        let tb_first_child = textbox_node.children.len();
                        let table_bottom = self.layout_embedded_table(
                            tree,
                            &mut textbox_node,
                            table,
                            styles,
                            &inner_area,
                            hc_float.map(|(_, y)| y).unwrap_or(table_y),
                            Some((
                                section_index,
                                para_index,
                                &table_enclosing_path,
                                ctrl_idx_in_para,
                            )),
                            bin_data_content,
                            host_align,
                            table_inline_x,
                        );
                        // [hwpx-cowork] 2026-12-02 글상자 안 떠 있는 표의 캡션을 본문·칸 표와 같은 셈(`layout_table` 7단계 — 위/아래 캡션
                        // 띠 `top_bottom_caption_band`, 옆 캡션 세로 정렬)으로 그린다. 표 상자는 방금 그린 표 마디에서 읽는다.
                        let mut tb_caption_below = 0.0;
                        if let (Some(caption), Some(_)) = (tb_caption, hc_float) {
                            let placed = textbox_node.children[tb_first_child..]
                                .iter()
                                .rev()
                                .find(|node| matches!(node.node_type, RenderNodeType::Table(_)))
                                .map(|node| (node.bbox.x, node.bbox.y, node.bbox.width, node.bbox.height));
                            if let Some((tx, ty, tw, th)) = placed {
                                use crate::model::shape::{CaptionDirection, CaptionVertAlign};
                                let (band_x, band_w) = super::table_layout::top_bottom_caption_band(
                                    table, caption, tx, tw, self.dpi,
                                );
                                let (cap_x, cap_w, cap_y) = match caption.direction {
                                    CaptionDirection::Top => (band_x, band_w, ty - tb_cap_h - tb_cap_gap),
                                    CaptionDirection::Bottom => {
                                        tb_caption_below = tb_cap_gap + tb_cap_h;
                                        (band_x, band_w, ty + th + tb_cap_gap)
                                    }
                                    CaptionDirection::Left | CaptionDirection::Right => {
                                        let cw = hwpunit_to_px(caption.width as i32, self.dpi);
                                        let cx = if caption.direction == CaptionDirection::Left {
                                            tx - cw - tb_cap_gap
                                        } else {
                                            tx + tw + tb_cap_gap
                                        };
                                        let cy = match caption.vert_align {
                                            CaptionVertAlign::Top => ty,
                                            CaptionVertAlign::Center => ty + (th - tb_cap_h).max(0.0) / 2.0,
                                            CaptionVertAlign::Bottom => ty + (th - tb_cap_h).max(0.0),
                                        };
                                        (cx, cw, cy)
                                    }
                                };
                                // [hwpx-cowork] 한/글 2022에서는 글상자 안 표의 캡션을 그 표에서 편집한다.
                                // 렌더 트리에도 글상자 문단과 그 안 표의 캡션 주소를 함께 남긴다.
                                let mut caption_ctx = table_ctx.clone();
                                caption_ctx.path.push(CellPathEntry {
                                    control_index: ctrl_idx_in_para,
                                    cell_index: crate::document_core::TABLE_CAPTION_CELL_SENTINEL,
                                    cell_para_index: 0,
                                    text_direction: 0,
                                });
                                self.layout_table_caption_clipped(
                                    tree,
                                    &mut textbox_node,
                                    caption,
                                    styles,
                                    &inner_area,
                                    cap_x,
                                    cap_w,
                                    cap_y,
                                    &mut crate::renderer::AutoNumberCounter::new(),
                                    bin_data_content,
                                    Some(caption_ctx),
                                    // 칸 안 표 캡션과 같은 꼴 — 주인 = 맨 위 앵커(이 글상자의 본문 문단·컨트롤).
                                    CaptionOwner::new(
                                        Some(section_index),
                                        Some(para_index),
                                        Some(control_index),
                                        CaptionControlKind::Table,
                                    ),
                                    BoundingBox::new(tx, ty, tw, th),
                                );
                            }
                        }
                        // 떠 있는 표는 자리차지일 때만 뒤 흐름을 띠 아래로 민다.
                        inline_y = match hc_float {
                            Some(_) if table.common.text_wrap == crate::model::shape::TextWrap::TopAndBottom => inline_y
                                .max(
                                    table_bottom
                                        + hwpunit_to_px(table.outer_margin_bottom as i32, self.dpi)
                                        + tb_caption_below,
                                ),
                            Some(_) => inline_y,
                            None if floating_offset.is_some() => inline_y,
                            None => table_bottom,
                        };
                    }
                    _ => {}
                }
            }
            // 인라인 컨트롤의 최대 높이만큼 y 전진
            if max_inline_height > 0.0 {
                inline_y += max_inline_height;
            }
        }
        if !textbox_node.children.is_empty() {
            if parent_treat_as_char {
                Self::expand_inline_textbox_to_content(
                    shape_node,
                    &mut textbox_node,
                    margin_bottom,
                );
            } else {
                Self::expand_textbox_to_object_children(
                    shape_node,
                    &mut textbox_node,
                    margin_bottom,
                );
                // [hwpx-cowork] Group children keep the authored text clipping frame.
                if !matrix_positioned {
                    Self::settle_textbox_clip(&mut textbox_node, shape_node.bbox);
                }
            }
            shape_node.children.push(textbox_node);
        }
    }

    /// [hwpx-cowork] 그릇(글상자·글상자 안 표 칸) 안에서 세로 기준이 쪽·종이인 떠 있는 개체의 자리
    /// (개체 왼쪽 위, px). 한/글은 그릇을 벗어나 쪽 좌표에 놓는다 — 세로는 본문(쪽)·용지(종이),
    /// 가로도 본문 단·본문·용지(문단 기준은 본문 단) 기준 정렬·오프셋, 바깥 여백은 본문 개체처럼
    /// 상자에 넣는다(vendor/README 72, 조판 회귀 2026-11-03 글상자 시험지: 쪽 위 = 본문 위 133px,
    /// 종이 위 = 0, 쪽 가운데 = 본문 가운데, 가로 단 왼쪽 = 본문 왼끝 113px).
    pub(crate) fn hc_page_escaped_origin(
        &self,
        common: &crate::model::shape::CommonObjAttr,
        obj_w: f64,
        obj_h: f64,
    ) -> Option<(f64, f64)> {
        if !self.hc_is_page_escaped(common) {
            return None;
        }
        let (col, body, paper, anchor_y) = self.hc_page_frame.get()?;
        let ml = hwpunit_to_px(i32::from(common.margin.left), self.dpi);
        let mr = hwpunit_to_px(i32::from(common.margin.right), self.dpi);
        let mt = hwpunit_to_px(i32::from(common.margin.top), self.dpi);
        let mb = hwpunit_to_px(i32::from(common.margin.bottom), self.dpi);
        let (x, y) = self.compute_object_position(
            common,
            obj_w + ml + mr,
            obj_h + mt + mb,
            &col,
            &col,
            &body,
            &paper,
            anchor_y,
            Alignment::Left,
        );
        Some((x + ml, y + mt))
    }

    /// [hwpx-cowork] 그릇 안 개체가 그릇을 벗어나 쪽 개체로 놓이는가 — 세로 기준이 쪽·종이이거나,
    /// 문단 기준이라도 '쪽 영역 안으로 제한'(flowWithText)이 꺼졌으면 한/글은 바깥 본문 문단
    /// (그릇을 품은 문단 위)과 본문 단 기준으로 놓는다(한/글 2022 실측: 글상자를 오른쪽 8000·아래
    /// 3000 옮겨도 제한 끈 사각형은 본문 왼끝 113px·글상자 문단 위 185px 그대로, 표 칸 안도 같다).
    pub(crate) fn hc_is_page_escaped(&self, common: &crate::model::shape::CommonObjAttr) -> bool {
        use crate::model::shape::VertRelTo;
        !common.treat_as_char
            && (matches!(common.vert_rel_to, VertRelTo::Page | VertRelTo::Paper)
                || (matches!(common.vert_rel_to, VertRelTo::Para) && !common.flow_with_text))
            && self.hc_page_frame.get().is_some()
    }

    /// 글상자 세로쓰기 레이아웃
    ///
    /// 텍스트 방향: 위→아래, 열(column)은 오른쪽→왼쪽
    /// text_direction: 1=영문 눕힘(회전), 2=영문 세움(직립)
    /// 정렬 매핑: Top→오른쪽(첫 열), Center→중앙, Bottom→왼쪽
    #[allow(clippy::too_many_arguments)]
    fn layout_vertical_textbox_text_with_paras(
        &self,
        tree: &mut PageLayoutContext,
        shape_node: &mut RenderNode,
        paragraphs: &[Paragraph],
        text_box: &crate::model::shape::TextBox,
        styles: &ResolvedStyleSet,
        inner_area: &LayoutRect,
        text_direction: u8,
        section_index: usize,
        para_index: usize,
        control_index: usize,
        parent_cell_path: &[CellPathEntry],
    ) {
        use super::super::composer::compose_paragraph;

        // 1. line_seg 기반으로 composed lines를 열(column)로 변환
        struct CharInfo {
            ch: char,
            style: TextStyle,
            char_style_id: u32,
            para_style_id: u16,
            cell_para_index: usize,
            char_offset: usize,
            is_para_end: bool,
        }

        struct ColumnInfo {
            start_idx: usize,
            end_idx: usize,
            col_width: f64, // line_height + line_spacing (px), 마지막 칼럼은 line_height만
            col_spacing: f64, // 항상 0 (line_spacing이 col_width에 흡수됨)
            total_height: f64,
            alignment: Alignment,
            absorbed_spacing: f64, // 흡수된 line_spacing (px) — 마지막 칼럼 후처리용
        }

        let composed_paras: Vec<_> = paragraphs
            .iter()
            .map(|p| crate::renderer::composer::compose_paragraph_in_context(p, styles))
            .collect();

        let get_alignment = |para_style_id: u16| -> Alignment {
            styles
                .para_styles
                .get(para_style_id as usize)
                .map(|s| s.alignment)
                .unwrap_or(Alignment::Left)
        };

        let mut chars: Vec<CharInfo> = Vec::new();
        let mut columns: Vec<ColumnInfo> = Vec::new();

        for (cp_idx, composed) in composed_paras.iter().enumerate() {
            let para = &paragraphs[cp_idx];
            let alignment = get_alignment(composed.para_style_id);

            if composed.lines.is_empty() {
                // 빈 문단: 빈 열 추가
                // 칼럼 너비 = line_height + line_spacing (전체 피치를 칼럼에 흡수)
                let ls = para.line_segs.first();
                let spacing = ls
                    .map(|l| hwpunit_to_px(l.line_spacing, self.dpi))
                    .unwrap_or(0.0);
                columns.push(ColumnInfo {
                    start_idx: chars.len(),
                    end_idx: chars.len(),
                    col_width: ls
                        .map(|l| {
                            hwpunit_to_px(l.line_height.saturating_add(l.line_spacing), self.dpi)
                        })
                        .unwrap_or(13.0),
                    col_spacing: 0.0,
                    total_height: 0.0,
                    alignment,
                    absorbed_spacing: spacing,
                });
                continue;
            }

            let mut char_offset = 0usize;
            for (line_idx, line) in composed.lines.iter().enumerate() {
                let ls = para.line_segs.get(line_idx);
                // 칼럼 너비 = line_height + line_spacing (전체 피치 흡수)
                let col_width = ls
                    .map(|l| hwpunit_to_px(l.line_height.saturating_add(l.line_spacing), self.dpi))
                    .unwrap_or(13.0);
                let col_spacing = 0.0;
                let absorbed_spacing = ls
                    .map(|l| hwpunit_to_px(l.line_spacing, self.dpi))
                    .unwrap_or(0.0);

                let col_start = chars.len();
                let mut col_height = 0.0;

                for run in &line.runs {
                    let text_style = run.text_style(styles);
                    for ch in run.text.chars() {
                        if ch == '\n' || ch == '\r' {
                            char_offset += 1;
                            continue;
                        }
                        // [hwpx-cowork] 2026-12-09 C1: 전진은 `vertical_glyph`(한/글 실측) 하나로 잰다.
                        let advance = vertical_glyph(ch, &text_style, text_direction).advance;
                        chars.push(CharInfo {
                            ch,
                            style: text_style.clone(),
                            char_style_id: run.char_style_id,
                            para_style_id: composed.para_style_id,
                            cell_para_index: cp_idx,
                            char_offset,
                            is_para_end: false,
                        });
                        col_height += advance;
                        char_offset += 1;
                    }
                }

                if line_idx == composed.lines.len() - 1 {
                    if let Some(last) = chars.last_mut() {
                        if last.cell_para_index == cp_idx {
                            last.is_para_end = true;
                        }
                    }
                }

                columns.push(ColumnInfo {
                    start_idx: col_start,
                    end_idx: chars.len(),
                    col_width,
                    col_spacing,
                    total_height: col_height,
                    alignment,
                    absorbed_spacing,
                });
            }
        }

        if chars.is_empty() && columns.iter().all(|c| c.start_idx == c.end_idx) {
            return;
        }

        // 마지막 칼럼은 뒤에 간격이 불필요하므로 흡수된 line_spacing분 제거
        if let Some(last_col) = columns.last_mut() {
            last_col.col_width -= last_col.absorbed_spacing;
        }

        // 2. 열 배치 x좌표 계산 (오른쪽→왼쪽)
        let total_cols_width: f64 = if columns.is_empty() {
            0.0
        } else {
            columns.iter().map(|c| c.col_width).sum::<f64>()
                + columns[..columns.len() - 1]
                    .iter()
                    .map(|c| c.col_spacing)
                    .sum::<f64>()
        };

        use crate::model::table::VerticalAlign;
        // 열이 셀보다 넓으면 첫 열이 오른쪽 가장자리에서 시작하도록 클램핑
        let right_aligned = inner_area.x + inner_area.width - total_cols_width;
        let cols_x_start = match text_box.vertical_align {
            VerticalAlign::Top => right_aligned,
            VerticalAlign::Center => {
                let centered = inner_area.x + (inner_area.width - total_cols_width) / 2.0;
                centered.min(right_aligned)
            }
            VerticalAlign::Bottom => inner_area.x.min(right_aligned),
        };

        // 3. 각 글자를 TextLine + TextRun 노드로 생성
        let mut col_x = cols_x_start + total_cols_width;

        for col in &columns {
            col_x -= col.col_width;

            let free_space = (inner_area.height - col.total_height).max(0.0);
            let y_start = inner_area.y
                + match col.alignment {
                    Alignment::Center | Alignment::Distribute => free_space / 2.0,
                    Alignment::Right => free_space,
                    _ => 0.0,
                };
            let mut char_y = y_start;
            let col_bottom = inner_area.y + inner_area.height;

            for i in col.start_idx..col.end_idx {
                let ci = &chars[i];
                // [hwpx-cowork] 2026-12-09 C1: 그리기 꼴·전진·가로 폭은 `vertical_glyph`(한/글 실측) 하나에서.
                let glyph = vertical_glyph(ci.ch, &ci.style, text_direction);
                let advance = glyph.advance;

                // 열 높이 초과 시 렌더링 중단
                if char_y + advance > col_bottom + 0.5 {
                    break;
                }

                let char_width = glyph.width;

                let char_x = col_x + (col.col_width - char_width) / 2.0 + glyph.offset.0;
                let draw_y = char_y + glyph.offset.1;
                let (render_ch, rotation) = (glyph.render, glyph.rotation);

                let cell_ctx = CellContext {
                    in_textbox: true,
                    parent_para_index: para_index,
                    path: {
                        let mut p = parent_cell_path.to_vec();
                        p.push(CellPathEntry {
                            control_index,
                            cell_index: 0,
                            cell_para_index: ci.cell_para_index,
                            text_direction,
                        });
                        p
                    },
                };

                let line_id = tree.next_id();
                let mut line_node = RenderNode::new(
                    line_id,
                    RenderNodeType::TextLine(TextLineNode::new(advance, advance * 0.85)),
                    BoundingBox::new(char_x, draw_y, char_width, advance),
                );

                let run_id = tree.next_id();
                // [hwpx-cowork] As in vertical table cells, shading uses the
                // logical column width, independently of rotated glyph bounds.
                let mut fill_style = ci.style.clone();
                fill_style.logical_shade_box = Some((col_x, char_y, col.col_width, advance));
                let run_node = RenderNode::new(
                    run_id,
                    RenderNodeType::TextRun(TextRunNode {
                        text: render_ch.to_string(),
                        style: fill_style,
                        char_shape_id: Some(ci.char_style_id),
                        para_shape_id: Some(ci.para_style_id),
                        section_index: Some(section_index),
                        para_index: Some(ci.cell_para_index),
                        char_start: Some(ci.char_offset),
                        cell_context: Some(cell_ctx),
                        is_para_end: ci.is_para_end,
                        is_line_break_end: false,
                        rotation,
                        is_vertical: true,
                        char_overlap: None,
                        border_fill_id: styles
                            .char_styles
                            .get(ci.char_style_id as usize)
                            .map(|cs| cs.border_fill_id)
                            .unwrap_or(0),
                        baseline: advance * 0.85,
                        field_marker: FieldMarkerType::None,
                        layout_positions: None,
                        display_text: None,
                    }),
                    BoundingBox::new(char_x, draw_y, char_width, advance),
                );

                line_node.children.push(run_node);
                shape_node.children.push(line_node);

                char_y += advance;
            }

            col_x -= col.col_spacing;
        }
    }

    pub(crate) fn curve_to_path_commands_scaled(
        &self,
        curve: &crate::model::shape::CurveShape,
        base_x: f64,
        base_y: f64,
        sx: f64,
        sy: f64,
    ) -> Vec<PathCommand> {
        curve_geometry::commands(curve, |x, y| {
            (
                base_x + x * self.dpi / 7200.0 * sx,
                base_y + y * self.dpi / 7200.0 * sy,
            )
        })
    }

    /// TopAndBottom 모드 글상자들의 앵커 문단별 예약 높이 계산
    /// 각 (앵커 문단 인덱스, 글상자 하단 y) 쌍을 반환
    /// 앵커 문단 이전 문단은 글상자 위에, 앵커 문단부터는 글상자 아래에 배치됨
    /// [hwpx-cowork] 그릇(글상자·표 칸, 여러 겹) 안에서 세로 쪽·종이 기준으로 그릇을 벗어난 자리차지
    /// 개체의 세로 띠(위, 아래 px). 한/글은 이 개체를 본문 개체처럼 다뤄 띠와 겹치는 본문 줄을 띠
    /// 아래로 민다(조판 회귀 2026-11-03 글상자·글상자 칸·칸 시험지, 한/글 쪽 그림: 쪽 위 → 구역 첫
    /// 문단부터 6000 아래, 쪽 가운데·종이 가운데 → 띠에 걸린 뒤 문단만 띠 아래, 쪽 아래·종이 위 →
    /// 본문 줄과 안 겹쳐 그대로). 본문(겉) 개체는 종전 `calculate_shape_reserved_heights` 가 맡는다.
    pub(crate) fn hc_nested_escaped_bands(
        &self,
        paragraphs: &[Paragraph],
        items: &[PageItem],
        col_area: &LayoutRect,
        body_area: &LayoutRect,
    ) -> Vec<(f64, f64)> {
        let mut seen = std::collections::HashSet::new();
        let mut out = Vec::new();
        for item in items {
            let pi = match item {
                PageItem::FullParagraph { para_index, .. }
                | PageItem::PartialParagraph { para_index, .. }
                | PageItem::Table { para_index, .. }
                | PageItem::Shape { para_index, .. } => *para_index,
                _ => continue,
            };
            if pi >= self.endnote_para_base.get() || !seen.insert(pi) {
                continue;
            }
            let Some(para) = paragraphs.get(pi) else {
                continue;
            };
            // [hwpx-cowork] 2026-11-26 R6A: 개체 고르기·띠 셈은 쪽 나눔과 같은 함수(`float_placement::nested_escaped_page_objects`·
            // `nested_escaped_page_band` — 칸·글상자 안에서 쪽 기준으로 놓이는 개체). 용지 = 실제 쪽 크기.
            let paper = LayoutRect {
                x: 0.0,
                y: 0.0,
                width: self.current_paper_width.get(),
                height: self.current_page_height.get(),
            };
            for ctrl in &para.controls {
                for common in crate::renderer::float_placement::nested_escaped_page_objects(ctrl) {
                    if let Some(band) = crate::renderer::float_placement::nested_escaped_page_band(
                        common, col_area, body_area, &paper, self.dpi,
                    ) {
                        out.push(band);
                    }
                }
            }
        }
        out.sort_by(|a, b| a.0.total_cmp(&b.0));
        out
    }

    pub(crate) fn calculate_shape_reserved_heights(
        &self,
        paragraphs: &[Paragraph],
        items: &[PageItem],
        col_area: &LayoutRect,
        body_area: &LayoutRect,
    ) -> Vec<(usize, f64)> {
        use crate::model::shape::TextWrap;

        let mut result: Vec<(usize, f64)> = Vec::new();

        for item in items {
            let (para_index, control_index) = match item {
                PageItem::Shape {
                    para_index,
                    control_index,
                } => (para_index, control_index),
                PageItem::Table {
                    para_index,
                    control_index,
                } => (para_index, control_index),
                _ => continue,
            };
            {
                let para = match paragraphs.get(*para_index) {
                    Some(p) => p,
                    None => continue,
                };
                let ctrl = match para.controls.get(*control_index) {
                    Some(c) => c,
                    None => continue,
                };
                let common = match ctrl {
                    Control::Shape(s) => s.common(),
                    Control::Table(t) if !t.common.treat_as_char => &t.common,
                    Control::Picture(p) if !p.common.treat_as_char => &p.common,
                    _ => continue,
                };

                if col_area.width < body_area.width {
                    if let Some(bottom) = crate::renderer::float_placement::stored_square_top_band(
                        para, ctrl, body_area, self.dpi,
                    ) {
                        result.push((*para_index, bottom));
                        continue;
                    }
                }
                if !matches!(common.text_wrap, TextWrap::TopAndBottom) {
                    continue;
                }

                // 글자처럼 취급(인라인)은 LineSeg가 이미 높이를 포함하므로 예약 불필요
                if common.treat_as_char {
                    continue;
                }

                // vert=Para: 문단 상대 위치 표/도형은 shape_reserved 제외
                // 이 개체들은 앵커 문단의 y_offset에 따라 배치되므로
                // 미리 공간을 예약하면 y_offset이 이중으로 밀려남
                if matches!(common.vert_rel_to, crate::model::shape::VertRelTo::Para) {
                    continue;
                }

                // [#7696] 쪽·종이 기준 자리차지 그림·도형은 앵커 문단에서 점프하는 예약이 아니라
                // 세로 밴드로 계상한다 — 밴드 안에서 시작하는 문단만 밴드 아래로 간다
                // (`ObjectPlacementFrame::page_anchored_topbottom_band`, 조판과 같은 계산).
                if matches!(ctrl, Control::Picture(_) | Control::Shape(_)) {
                    continue;
                }
                // [hwpx-cowork] 저장 줄 없는 문단의 쪽 기준 자리차지 표도 같은 띠(조판이 정한
                // `page_band_flow_starts`)로 계상한다 — 단 하나일 때만(조판 `section.rs` 의 같은 술어).
                if col_area.width + 0.5 >= body_area.width
                    && crate::renderer::float_placement::page_band_table(para).is_some()
                {
                    continue;
                }

                // 수평 겹침 확인
                if !self.check_horizontal_overlap(common, col_area, body_area) {
                    continue;
                }

                // 하단 y 좌표 계산
                // Table: common.height는 실제 렌더링 높이(셀 콘텐츠 포함)보다 작을 수 있음
                // 셀 내 LINE_SEG 기반 실제 높이를 사용하여 보정
                let effective_common = if let Control::Table(t) = ctrl {
                    let measured_h = crate::renderer::float_placement::table_reserved_height_hu(t);
                    if measured_h > common.height {
                        let mut c = common.clone();
                        c.height = measured_h;
                        Some(c)
                    } else {
                        None
                    }
                } else {
                    None
                };
                let effective_ref = effective_common.as_ref().unwrap_or(common);
                let (bottom_y, shape_y) = if let Control::Table(table) = ctrl {
                    let (ref_y, ref_h) = match common.vert_rel_to {
                        VertRelTo::Page => (body_area.y, body_area.height),
                        VertRelTo::Paper => (0.0, self.current_page_height.get()),
                        VertRelTo::Para => unreachable!("문단 기준 표는 위에서 제외됨"),
                    };
                    let (top, bottom) =
                        crate::renderer::float_placement::absolute_table_vertical_geometry(
                            table,
                            ref_y,
                            ref_h,
                            hwpunit_to_px(effective_ref.height as i32, self.dpi),
                            self.dpi,
                        );
                    (bottom, top)
                } else {
                    self.calc_shape_bottom_y(ctrl, effective_ref, col_area, body_area)
                };

                // 본문 시작 근처만 고려 (페이지 하단 개체는 제외)
                let threshold_y = col_area.y + col_area.height / 3.0;
                if shape_y > threshold_y {
                    continue;
                }

                // 같은 앵커 문단에 여러 글상자가 있으면 최대 하단 y 사용
                if let Some(existing) = result.iter_mut().find(|(pi, _)| *pi == *para_index) {
                    if bottom_y > existing.1 {
                        existing.1 = bottom_y;
                    }
                } else {
                    result.push((*para_index, bottom_y));
                }
            }
        }

        result
    }

    /// [#6266] 양식 개체의 좌상단 좌표 — `calc_shape_bottom_y` 와
    /// `check_horizontal_overlap` 이 쓰는 것과 같은 기준·정렬 산식이다.
    fn form_object_origin(
        &self,
        common: &CommonObjAttr,
        col_area: &LayoutRect,
        body_area: &LayoutRect,
        paper_area: &LayoutRect,
        para_y: f64,
    ) -> (f64, f64) {
        let w = hwpunit_to_px(common.width as i32, self.dpi);
        let h = hwpunit_to_px(common.height as i32, self.dpi);
        let h_offset = hwpunit_to_px(common.horizontal_offset as i32, self.dpi);
        // [hwpx-cowork] 2026-11-26 R5A: 세로 오프셋은 vertical_offset(`vertical_offset_hu`).
        let v_offset = hwpunit_to_px(
            crate::renderer::object_alignment::vertical_offset_hu(common, self.extend_vert_limit.get()),
            self.dpi,
        );
        // 가장자리 정렬은 바깥 여백만큼 안쪽으로 들어간다. 2955289 실측:
        // margin.bottom=4252HU(42.5pt) 이고 한글이 이 개체를 용지 하단에서
        // 정확히 그만큼 위(788.5pt)에 둔다.
        let m_left = hwpunit_to_px(i32::from(common.margin.left), self.dpi);
        let m_right = hwpunit_to_px(i32::from(common.margin.right), self.dpi);
        let m_top = hwpunit_to_px(i32::from(common.margin.top), self.dpi);
        let m_bottom = hwpunit_to_px(i32::from(common.margin.bottom), self.dpi);

        let (ref_x, ref_w) = match common.horz_rel_to {
            HorzRelTo::Paper => (paper_area.x, paper_area.width),
            HorzRelTo::Page => (body_area.x, body_area.width),
            _ => (col_area.x, col_area.width),
        };
        // [hwpx-cowork] 2026-11-26 R5A: 자리 식 하나(개체 정렬 `aligned_origin`) — 차지 상자(바깥 여백 포함)를 정렬하고 잉크는 왼·위
        // 여백만큼 안쪽. 왼·오른·위·아래 정렬은 종전 식과 같고, 가운데는 여백이 다를 때 상자 기준이 된다(표·그림과 같은 규칙).
        use crate::renderer::object_alignment::{aligned_origin, Edge};
        let x = aligned_origin(
            ref_x,
            ref_w,
            m_left + w + m_right,
            Edge::horizontal(crate::renderer::float_placement::effective_horz_align(common.horz_align)),
            h_offset,
        ) + m_left;

        let (ref_y, ref_h) = match common.vert_rel_to {
            VertRelTo::Paper => (paper_area.y, paper_area.height),
            VertRelTo::Page => (body_area.y, body_area.height),
            VertRelTo::Para => (para_y, (col_area.y + col_area.height - para_y).max(0.0)),
        };
        let y = aligned_origin(
            ref_y,
            ref_h,
            m_top + h + m_bottom,
            Edge::vertical(crate::renderer::float_placement::effective_vert_align(
                common.vert_rel_to,
                common.layout_vert_align(),
            )),
            v_offset,
        ) + m_top;
        (x, y)
    }

    /// TopAndBottom 개체의 하단 y 좌표와 상단 y 좌표를 계산 (pub(crate) — Task #901 Stage 8 flow-around)
    pub(crate) fn calc_shape_bottom_y(
        &self,
        control: &Control,
        common: &CommonObjAttr,
        col_area: &LayoutRect,
        body_area: &LayoutRect,
    ) -> (f64, f64) {
        use crate::model::shape::VertRelTo;
        // [hwpx-cowork] 2026-11-26 R5A: 세로 오프셋은 vertical_offset(`vertical_offset_hu`).
        let v_offset = hwpunit_to_px(
            crate::renderer::object_alignment::vertical_offset_hu(common, self.extend_vert_limit.get()),
            self.dpi,
        );
        // [hwpx-cowork] 2026-11-25: 도형의 평행 그림자 몫(위 + 아래)도 띠 높이(조판 `page_anchored_topbottom_band` 와 같은 값).
        let shape_h = hwpunit_to_px(
            common.height as i32 + crate::renderer::float_shape_shadow_tb_hu(control),
            self.dpi,
        );
        let (ref_y, ref_h) = match common.vert_rel_to {
            VertRelTo::Paper => (0.0_f64, body_area.y + body_area.height + body_area.y),
            VertRelTo::Page => (body_area.y, body_area.height),
            VertRelTo::Para => (col_area.y, col_area.height),
        };
        let margin_top = if matches!(control, Control::Shape(_)) {
            hwpunit_to_px(
                crate::renderer::float_placement::topbottom_shape_top_margin_hu(common),
                self.dpi,
            )
        } else {
            0.0
        };
        // [hwpx-cowork] 2026-11-26 R5A: 정렬은 자리 식 하나(개체 정렬 `aligned_origin`).
        let shape_y = margin_top
            + crate::renderer::object_alignment::aligned_origin(
                ref_y,
                ref_h,
                shape_h,
                crate::renderer::object_alignment::Edge::vertical(
                    crate::renderer::float_placement::effective_vert_align(
                        common.vert_rel_to,
                        common.layout_vert_align(),
                    ),
                ),
                v_offset,
            );
        // 캡션의 간격과 실제 글줄 상자를 포함한 프레임 뒤에 본문 여백을 둔다.
        let frame_h = if let Control::Shape(shape) = control {
            captioned_shape_height_px(shape_h, &shape_caption_for_layout(shape), self.dpi)
        } else {
            shape_h
        };
        let margin_bottom = hwpunit_to_px(common.margin.bottom as i32, self.dpi);
        (shape_y + frame_h + margin_bottom, shape_y)
    }

    /// 다단 레이아웃에서 body_area 전체에 걸치는 TopAndBottom 개체의 예약 높이 계산
    /// 모든 단의 items를 순회하여 body_area 너비와 동일하거나 큰 개체만 반환
    pub(crate) fn calculate_body_wide_shape_reserved(
        &self,
        paragraphs: &[Paragraph],
        column_contents: &[super::super::pagination::ColumnContent],
        body_area: &LayoutRect,
    ) -> Vec<(usize, f64)> {
        use crate::model::shape::TextWrap;

        let mut result: Vec<(usize, f64)> = Vec::new();

        for col_content in column_contents {
            for item in &col_content.items {
                let (para_index, control_index) = match item {
                    super::super::pagination::PageItem::Shape {
                        para_index,
                        control_index,
                    } => (para_index, control_index),
                    super::super::pagination::PageItem::Table {
                        para_index,
                        control_index,
                    } => (para_index, control_index),
                    _ => continue,
                };
                let para = match paragraphs.get(*para_index) {
                    Some(p) => p,
                    None => continue,
                };
                let ctrl = match para.controls.get(*control_index) {
                    Some(c) => c,
                    None => continue,
                };
                let common = match ctrl {
                    Control::Shape(s) => s.common(),
                    Control::Table(t) if !t.common.treat_as_char => &t.common,
                    Control::Picture(p) if !p.common.treat_as_char => &p.common,
                    _ => continue,
                };
                if let Some(bottom) = crate::renderer::float_placement::stored_square_top_band(
                    para, ctrl, body_area, self.dpi,
                ) {
                    result.push((*para_index, bottom));
                    continue;
                }
                if !matches!(common.text_wrap, TextWrap::TopAndBottom) || common.treat_as_char {
                    continue;
                }
                // body_area 너비의 80% 이상 차지하는 개체만 (2단에 걸치는 개체)
                let shape_w = hwpunit_to_px(common.width as i32, self.dpi);
                if shape_w < body_area.width * 0.8 {
                    continue;
                }
                let (bottom_y, shape_y) = if let Control::Table(table) = ctrl {
                    if matches!(common.vert_rel_to, VertRelTo::Page | VertRelTo::Paper) {
                        let (ref_y, ref_h) = if common.vert_rel_to == VertRelTo::Page {
                            (body_area.y, body_area.height)
                        } else {
                            (0.0, self.current_page_height.get())
                        };
                        let (top, bottom) =
                            crate::renderer::float_placement::absolute_table_vertical_geometry(
                                table,
                                ref_y,
                                ref_h,
                                hwpunit_to_px(common.height as i32, self.dpi),
                                self.dpi,
                            );
                        (bottom, top)
                    } else {
                        // [hwpx-cowork] 2026-12-22 ups093: 문단 기준 표의 상자는 바깥 위 여백 뒤에서 시작한다 — 조판
                        // `compute_body_wide_top_reserve_for_para` 와 같은 셈.
                        let (bottom, top) =
                            self.calc_shape_bottom_y(ctrl, common, body_area, body_area);
                        let outer_top = if common.vert_rel_to == VertRelTo::Para {
                            hwpunit_to_px(common.margin.top as i32, self.dpi)
                        } else {
                            0.0
                        };
                        (bottom + outer_top, top)
                    }
                } else {
                    self.calc_shape_bottom_y(ctrl, common, body_area, body_area)
                };
                // 머리말에만 있는 용지 기준 개체는 모든 단의 본문을 밀지 않는다.
                // 위 여백·캡션을 반영한 최종 프레임 끝으로 판정한다.
                if common.vert_rel_to == VertRelTo::Paper && bottom_y <= body_area.y {
                    continue;
                }
                let threshold_y = body_area.y + body_area.height / 3.0;
                if shape_y > threshold_y {
                    continue;
                }
                if let Some(existing) = result.iter_mut().find(|(pi, _)| *pi == *para_index) {
                    if bottom_y > existing.1 {
                        existing.1 = bottom_y;
                    }
                } else {
                    result.push((*para_index, bottom_y));
                }
            }
        }

        result
    }

    /// 개체가 단 영역과 수평으로 겹치는지 확인
    pub(crate) fn check_horizontal_overlap(
        &self,
        common: &CommonObjAttr,
        col_area: &LayoutRect,
        body_area: &LayoutRect,
    ) -> bool {
        // [hwpx-cowork] 2026-11-26 R6A: 쪽 나눔과 같은 함수(정렬은 개체 정렬 `aligned_origin` — R5A).
        crate::renderer::float_placement::object_overlaps_column_horizontally(
            common, col_area, body_area, self.dpi,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::paragraph::{CharShapeRef, LineSeg};
    use crate::renderer::style_resolver::{ResolvedCharStyle, ResolvedParaStyle};

    fn line_seg(text_start: u32, vertical_pos: i32) -> LineSeg {
        LineSeg {
            text_start,
            vertical_pos,
            line_height: 2000,
            text_height: 2000,
            baseline_distance: 1700,
            line_spacing: 1200,
            segment_width: 16856,
            tag: LineSeg::TAG_SINGLE_SEGMENT_LINE,
            ..Default::default()
        }
    }

    #[test]
    fn matrix_textbox_para_reflows_imported_lines_when_frame_width_changed() {
        let mut para = Paragraph {
            char_count: 2,
            text: "AB".to_string(),
            char_offsets: vec![0, 1],
            char_shapes: vec![CharShapeRef {
                start_pos: 0,
                char_shape_id: 0,
            }],
            line_segs: vec![line_seg(0, 0), line_seg(1, 3200)],
            ..Default::default()
        };
        let mut styles = ResolvedStyleSet::default();
        styles.char_styles.push(ResolvedCharStyle {
            font_family: "Arial".to_string(),
            font_families: vec!["Arial".to_string(); 7],
            font_size: 20.0,
            ..Default::default()
        });
        styles.para_styles.push(ResolvedParaStyle::default());

        reflow_matrix_textbox_para(&mut para, 80.0, &styles, 96.0);

        assert_eq!(para.line_segs.len(), 1);
        assert_eq!(para.line_segs[0].text_start, 0);
        assert_eq!(para.line_segs[0].segment_width, px_to_hwpunit(80.0, 96.0));
    }
}

/// [hwpx-cowork] 2026-11-04 한/글 2022 도형 그리기 규칙(개체 변수 검정 shapes 규칙 1): 그리는 자리 =
/// 기하 점 × (sz/orgSz) + renderingInfo 합성 행렬 C = T×R×S 의 이동. 사각형(pt0~3)·타원(center/ax1/ax2)도
/// 같다 — 종전 rhwp 는 sz 상자에 그렸다(orgSz·기하 점·행렬 무시). HWPX 크기 규칙 개체(`hwpx_size_rule`)이고
/// orgSz 가 온전하며 회전·대칭이 없을 때만 쓴다(회전은 `rotated_shape_frame`). 기하 점이 orgSz 상자와 같고
/// 이동이 0 인 보통 문서는 결과가 sz 상자와 같다.
/// [hwpx-cowork] 2026-11-28 이동은 transMatrix 하나가 아니라 합성 C 의 (e3, e6) — 파서가 한 번 셈한
/// `render_tx/ty`(parse_rendering_info, HWP5 도 같은 합성)를 읽고 원본 바이트를 다시 풀지 않는다.
/// 한/글 2022 실측(크기 바뀐 사각형 하나의 행렬·offset 만 바꾼 사본 6가지, CreatePageImage 150dpi):
/// 원본(T 이동 1317·2546, S 이동 −1317·−2546) = 개체 자리 그대로 · S 이동만 0 → +T · T 이동만 0 → +S(−) ·
/// 둘 다 0 → 그대로 · hp:offset 만 0 → 그대로 · offset 0 + S 이동 0 → +T. 곧 이동 = T.t + S.t(= C 이동),
/// hp:offset 은 쓰지 않는다. 11-04 검정은 S 이동이 0 인 사본이라 T 이동만으로도 맞았다.
fn hwpx_geometry_draw_box(
    shape: &crate::model::shape::ShapeObject,
    transform: &ShapeTransform,
    sz_box: (f64, f64, f64, f64),
    xs_hu: &[f64],
    ys_hu: &[f64],
    dpi: f64,
) -> (f64, f64, f64, f64) {
    let sa = shape.shape_attr();
    if !shape.common().hwpx_size_rule
        || transform.has_transform()
        || sa.original_width == 0
        || sa.original_height == 0
        || xs_hu.is_empty()
        || ys_hu.is_empty()
    {
        return sz_box;
    }
    let (bx, by, bw, bh) = sz_box;
    let (tx, ty) = hwpx_composed_translation_hu(sa);
    let sx = bw / hwpunit_to_px(sa.original_width as i32, dpi);
    let sy = bh / hwpunit_to_px(sa.original_height as i32, dpi);
    if !sx.is_finite() || !sy.is_finite() {
        return sz_box;
    }
    let px = |v: f64| hwpunit_to_px(v.round() as i32, dpi);
    let min_x = xs_hu.iter().copied().fold(f64::MAX, f64::min);
    let max_x = xs_hu.iter().copied().fold(f64::MIN, f64::max);
    let min_y = ys_hu.iter().copied().fold(f64::MAX, f64::min);
    let max_y = ys_hu.iter().copied().fold(f64::MIN, f64::max);
    (
        bx + px(min_x) * sx + px(tx),
        by + px(min_y) * sy + px(ty),
        px(max_x - min_x) * sx,
        px(max_y - min_y) * sy,
    )
}

/// [hwpx-cowork] 2026-11-28 그리는 자리의 이동 = renderingInfo 합성 C = T×R×S 의 (e3, e6)(HU) — 파서가
/// 셈한 `render_tx/ty`. 행렬이 없거나 값이 온전하지 않으면 0(종전 원본 바이트가 없을 때와 같음).
/// [hwpx-cowork] 2026-11-30 K12b: 그리기 틀(`draw_frame`)의 C 이동 칸을 읽는다.
fn hwpx_composed_translation_hu(sa: &crate::model::shape::ShapeComponentAttr) -> (f64, f64) {
    draw_frame(sa, None).map_or((0.0, 0.0), |f| (f.c[2], f.c[5]))
}

#[cfg(test)]
mod hwpx_geometry_draw_box_tests {
    use super::*;
    use crate::model::shape::{RectangleShape, ShapeObject};

    /// 크기 바뀐 사각형: orgSz 100×200, sz 150×300, 기하 점 = orgSz 상자.
    fn rect(render_tx: f64, render_ty: f64, raw_t: (f64, f64)) -> ShapeObject {
        let mut r = RectangleShape::default();
        r.common.hwpx_size_rule = true;
        r.x_coords = [0, 7200, 7200, 0];
        r.y_coords = [0, 0, 14400, 14400];
        let sa = &mut r.drawing.shape_attr;
        sa.original_width = 7200;
        sa.original_height = 14400;
        sa.render_sx = 1.5;
        sa.render_sy = 1.5;
        sa.render_tx = render_tx;
        sa.render_ty = render_ty;
        // 원본 바이트의 첫 행렬(transMatrix) 이동 — 합성과 다르게 둬서 이것을 읽지 않는지 본다.
        let mut raw = 1_u16.to_le_bytes().to_vec();
        for v in [1.0, 0.0, raw_t.0, 0.0, 1.0, raw_t.1] {
            raw.extend_from_slice(&f64::to_le_bytes(v));
        }
        sa.raw_rendering = raw;
        ShapeObject::Rectangle(r)
    }

    fn draw(shape: &ShapeObject) -> (f64, f64, f64, f64) {
        let r = match shape {
            ShapeObject::Rectangle(r) => r,
            _ => unreachable!(),
        };
        let xs = r.x_coords.map(f64::from);
        let ys = r.y_coords.map(f64::from);
        // 96dpi: 7200 HU = 96px. sz 상자 = (10, 20) 에서 144×288px.
        hwpx_geometry_draw_box(shape, &ShapeTransform::default(), (10.0, 20.0, 144.0, 288.0), &xs, &ys, 96.0)
    }

    #[test]
    fn transmatrix_cancelled_by_scamatrix_draws_at_object_position() {
        // 한/글 저장 꼴: T 이동 7200·3600, S 이동 −7200·−3600 → 합성 이동 0. 한/글 = 개체 자리 그대로.
        let b = draw(&rect(0.0, 0.0, (7200.0, 3600.0)));
        assert_eq!((b.0, b.1), (10.0, 20.0));
        assert_eq!((b.2, b.3), (144.0, 288.0));
    }

    #[test]
    fn composed_translation_moves_the_drawing() {
        // S 이동 0(11-04 검정 꼴): 합성 이동 = T 이동 7200·3600 HU = 96·48px.
        let b = draw(&rect(7200.0, 3600.0, (7200.0, 3600.0)));
        assert_eq!((b.0, b.1), (106.0, 68.0));
        // T 이동 0, S 이동만 −7200·−3600: 합성 이동 = −96·−48px (한/글 실측 'T 이동만 0').
        let b = draw(&rect(-7200.0, -3600.0, (0.0, 0.0)));
        assert_eq!((b.0, b.1), (-86.0, -28.0));
    }

    #[test]
    fn non_finite_composed_translation_is_zero() {
        let b = draw(&rect(f64::NAN, 0.0, (7200.0, 0.0)));
        assert_eq!((b.0, b.1), (10.0, 20.0));
    }
}
