//! 표 셀 내용 레이아웃 (세로쓰기, 셀 도형, 내장 표)

use super::super::composer::{compose_paragraph, ComposedParagraph};
use super::super::page_layout::LayoutRect;
use super::super::render_tree::*;
use super::super::style_resolver::ResolvedStyleSet;
use super::super::{hwpunit_to_px, TextStyle};
use super::shape_layout::vertical_glyph;
use super::text_measurement::resolved_to_text_style;
use super::{CellContext, CellPathEntry, LayoutEngine};
use crate::model::bin_data::BinDataContent;
use crate::model::control::Control;
use crate::model::paragraph::Paragraph;
use crate::model::style::Alignment;
use crate::model::table::VerticalAlign;
use crate::renderer::kerning::ExactFontSlot;
use crate::renderer::shaping_vertical::{
    BoundedVerticalHwp5TableCellSidecar, TypedVerticalIntent, VerticalLatinOrientation,
    VerticalLegacyGeometry, VerticalPoint, VerticalRect, VerticalShapingContextRequest,
    VerticalShapingSidecarRejectReason, NOTO_SANS_KR_REGULAR_SHA256,
};
use std::sync::Arc;

struct BoundedVerticalHwp5TableCellCommit {
    first_node_id: NodeId,
    node_count: u32,
    line_node: RenderNode,
    sidecar: Arc<BoundedVerticalHwp5TableCellSidecar>,
}

/// The only Q4-D2 mutation boundary. The page frame validates and attaches the
/// sidecar before advancing its ID cursor; the cell receives the fully built
/// line only after that infallible frame commit succeeds.
fn commit_bounded_vertical_hwp5_table_cell(
    tree: &mut PageLayoutContext,
    cell_node: &mut RenderNode,
    commit: BoundedVerticalHwp5TableCellCommit,
) -> Result<(), VerticalShapingSidecarRejectReason> {
    tree.commit_bounded_vertical_hwp5_table_cell_frame(
        commit.first_node_id,
        commit.node_count,
        commit.sidecar,
    )?;
    cell_node.children.push(commit.line_node);
    Ok(())
}

impl LayoutEngine {
    /// 세로쓰기 셀의 텍스트를 수직 방향으로 배치한다.
    ///
    /// HWP 세로쓰기 규칙:
    /// - 텍스트 방향: 위→아래, 열(column)은 오른쪽→왼쪽
    /// - text_direction: 1=영문 눕힘(회전), 2=영문 세움(직립)
    /// - 정렬 매핑: Top→오른쪽(첫 열), Center→중앙, Bottom→왼쪽
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn layout_vertical_cell_text(
        &self,
        tree: &mut PageLayoutContext,
        cell_node: &mut RenderNode,
        composed_paras: &[ComposedParagraph],
        paragraphs: &[Paragraph],
        styles: &ResolvedStyleSet,
        inner_area: &LayoutRect,
        vertical_align: VerticalAlign,
        text_direction: u8,
        section_index: usize,
        table_meta: Option<(usize, usize)>,
        cell_idx: usize,
        table_cell_count: usize,
        enclosing_cell_ctx: Option<CellContext>,
    ) {
        // 1. line_seg 기반으로 composed lines를 열(column)로 변환
        //    세로쓰기에서 각 composed line = 하나의 열
        //    line_seg.line_height = 열 폭, line_seg.line_spacing = 열 간격
        struct CharInfo {
            ch: char,
            style: TextStyle,
            char_style_id: u32,
            lang_index: usize,
            para_style_id: u16,
            cell_para_index: usize,
            char_offset: usize,
            is_para_end: bool,
        }

        struct ColumnInfo {
            start_idx: usize,
            end_idx: usize,   // exclusive
            col_width: f64,   // line_height + line_spacing (px), 마지막 칼럼은 line_height만
            col_spacing: f64, // 항상 0 (line_spacing이 col_width에 흡수됨)
            total_height: f64,
            alignment: Alignment,
            absorbed_spacing: f64, // 흡수된 line_spacing (px) — 마지막 칼럼 후처리용
        }

        let get_alignment = |para_style_id: u16| -> Alignment {
            styles
                .para_styles
                .get(para_style_id as usize)
                .map(|s| s.alignment)
                .unwrap_or(Alignment::Left)
        };

        let mut chars: Vec<CharInfo> = Vec::new();
        let mut columns: Vec<ColumnInfo> = Vec::new();

        // [#6029] 세로쓰기의 줄(세로줄) 예산은 **칸 높이**다. 호출자가 넘긴
        // composed 는 가로쓰기 계약의 칸-너비 재분할(recompose, Task #671)을
        // 이미 거쳤는데, 세로 칸의 저장 lineseg 는 세로줄 extent 를
        // horzsize(=칸 높이 축)에 담으므로 그 재분할이 "가로로 넘친 한 줄"로
        // 오인해 열을 2~3자마다 쪼갠다 — 3200477 "담당" 열(폭 ≈17pt)에서
        // 직함 27자 중 18자가 칸 밖으로 밀려 소실됐다(한글 2020 은 칸 높이
        // ~113pt 한 열에 11자). 여기서 원문으로 다시 compose 해(저장 lineseg
        // 의 열 구조 보존) 칸 **높이** measure 로만 재분할한다.
        let height_recomposed: Vec<Option<ComposedParagraph>> = paragraphs
            .iter()
            .map(|para| {
                if !para.text.is_empty() {
                    // 가로 축에서 합성한 줄은 원본 저장 줄이 아니다. 최종 칸 높이를
                    // 소유한 공통 구성 경로가 다시 나누고 일반/부분 표가 함께 소비한다.
                    Some(crate::renderer::composer::compose_vertical_cell_lines(
                        para,
                        styles,
                        inner_area.height,
                        self.dpi,
                        self.profile.get().stored_geometry_policy(),
                    ))
                } else {
                    None
                }
            })
            .collect();
        let composed_paras: Vec<&ComposedParagraph> = composed_paras
            .iter()
            .enumerate()
            .map(|(idx, comp)| {
                height_recomposed
                    .get(idx)
                    .and_then(|o| o.as_ref())
                    .unwrap_or(comp)
            })
            .collect();
        for (cp_idx, &composed) in composed_paras.iter().enumerate() {
            let para = paragraphs.get(cp_idx);
            let alignment = get_alignment(composed.para_style_id);

            if composed.lines.is_empty() {
                // 빈 문단: 빈 열 추가 (개행)
                // 칼럼 너비 = line_height + line_spacing (전체 피치를 칼럼에 흡수)
                let ls = para.and_then(|p| p.line_segs.first());
                let spacing = ls
                    .map(|l| hwpunit_to_px(l.line_spacing, self.dpi))
                    .unwrap_or(0.0);
                columns.push(ColumnInfo {
                    start_idx: chars.len(),
                    end_idx: chars.len(),
                    col_width: ls
                        .map(|l| hwpunit_to_px(l.line_height + l.line_spacing, self.dpi))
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
                let ls = para.and_then(|p| p.line_segs.get(line_idx));
                // 칼럼 너비 = line_height + line_spacing (전체 피치 흡수)
                // 마지막 칼럼은 후처리로 line_spacing분 제거
                let col_width = ls
                    .map(|l| hwpunit_to_px(l.line_height + l.line_spacing, self.dpi))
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
                        // [hwpx-cowork] 2026-12-09 C1: 전진은 글상자와 같은 `vertical_glyph`(한/글 실측 fl_heur2 c1-cell-*).
                        let advance = vertical_glyph(ch, &text_style, text_direction).advance;
                        chars.push(CharInfo {
                            ch,
                            style: text_style.clone(),
                            char_style_id: run.char_style_id,
                            lang_index: run.lang_index,
                            para_style_id: composed.para_style_id,
                            cell_para_index: cp_idx,
                            char_offset,
                            is_para_end: false,
                        });
                        col_height += advance;
                        char_offset += 1;
                    }
                }

                // 문단의 마지막 줄이면 마지막 글자에 is_para_end 표시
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
        //    total = col[0].w + col[0].s + col[1].w + col[1].s + ... + col[n-1].w
        let total_cols_width: f64 = if columns.is_empty() {
            0.0
        } else {
            columns.iter().map(|c| c.col_width).sum::<f64>()
                + columns[..columns.len() - 1]
                    .iter()
                    .map(|c| c.col_spacing)
                    .sum::<f64>()
        };

        // 열이 셀보다 넓으면 첫 열이 오른쪽 가장자리에서 시작하도록 클램핑
        let right_aligned = inner_area.x + inner_area.width - total_cols_width;
        let cols_x_start = match vertical_align {
            VerticalAlign::Top => right_aligned,
            VerticalAlign::Center => {
                let centered = inner_area.x + (inner_area.width - total_cols_width) / 2.0;
                centered.min(right_aligned)
            }
            VerticalAlign::Bottom => inner_area.x.min(right_aligned),
        };

        // Q4-D2 first activation lane. Every target check, exact-source shape,
        // geometry projection, ID preview, node build, and sidecar build happens
        // before either the frame or cell tree is mutated. Any `None`/`Err`
        // falls through to the byte-stable legacy per-character loop below.
        let bounded_commit = (|| -> Option<BoundedVerticalHwp5TableCellCommit> {
            if !self.profile.get().native_hwp5_layout()
                || text_direction != 2
                || table_cell_count != 1
                || paragraphs.len() != 1
                || composed_paras.len() != 1
                || composed_paras[0].lines.len() != 1
                || composed_paras[0].lines[0].runs.len() != 1
                || columns.len() != 1
                || chars.is_empty()
                || !paragraphs[0].controls.is_empty()
                || !paragraphs[0].range_tags.is_empty()
            {
                return None;
            }
            let source_run = &composed_paras[0].lines[0].runs[0];
            if source_run.text.is_empty()
                || source_run.char_overlap.is_some()
                || source_run.footnote_marker.is_some()
                || source_run.display_text.is_some()
                || source_run.lang_index != 0
                || source_run.text.chars().count() != chars.len()
            {
                return None;
            }
            let pure_cjk_upright = source_run.text.chars().all(|character| {
                matches!(
                    u32::from(character),
                    0x1100..=0x11ff
                        | 0x3130..=0x318f
                        | 0x3400..=0x4dbf
                        | 0x4e00..=0x9fff
                        | 0xac00..=0xd7af
                        | 0xf900..=0xfaff
                )
            });
            if !pure_cjk_upright
                || chars.iter().any(|character| {
                    character.char_style_id != source_run.char_style_id
                        || character.lang_index != source_run.lang_index
                })
            {
                return None;
            }
            let resolved = styles.char_styles.get(source_run.char_style_id as usize)?;
            if resolved.bold
                || resolved.italic
                || !matches!(resolved.underline, crate::model::style::UnderlineType::None)
                || resolved.strikethrough
                || resolved.border_fill_id != 0
                || resolved.outline_type != 0
                || resolved.shadow_type != 0
                || resolved.emboss
                || resolved.engrave
                || resolved.superscript
                || resolved.subscript
                || resolved.font_position_for_lang(source_run.lang_index) != 0
                || resolved.emphasis_dot != 0
                || resolved
                    .letter_spacing_for_lang(source_run.lang_index)
                    .abs()
                    > 1.0e-9
                || (resolved.ratio_for_lang(source_run.lang_index) - 1.0).abs() > 1.0e-9
            {
                return None;
            }

            let column = &columns[0];
            if column.start_idx != 0 || column.end_idx != chars.len() {
                return None;
            }
            let col_x = cols_x_start + total_cols_width - column.col_width;
            let free_space = (inner_area.height - column.total_height).max(0.0);
            let y_start = inner_area.y
                + match column.alignment {
                    Alignment::Center | Alignment::Distribute => free_space / 2.0,
                    Alignment::Right => free_space,
                    _ => 0.0,
                };
            let origin = VerticalPoint {
                x: col_x + column.col_width / 2.0,
                y: y_start,
            };
            let legacy_bbox = VerticalRect {
                x: col_x + (column.col_width - chars[0].style.font_size) / 2.0,
                y: y_start,
                width: chars[0].style.font_size,
                height: column.total_height,
            };
            let fallback_geometry = VerticalLegacyGeometry {
                bbox: legacy_bbox,
                next_inline_origin: VerticalPoint {
                    x: origin.x,
                    y: y_start + column.total_height,
                },
                next_column_origin: VerticalPoint {
                    x: origin.x - column.col_width,
                    y: y_start,
                },
            };
            let context = self.vertical_shaping_context_snapshot()?;
            let certified = Arc::new(
                context
                    .prepare_dormant(VerticalShapingContextRequest {
                        attempt_id: 4969,
                        slot: ExactFontSlot::new(source_run.char_style_id, source_run.lang_index),
                        text: &source_run.text,
                        intent: TypedVerticalIntent::vertical_rl(VerticalLatinOrientation::Upright),
                        font_size_px: chars[0].style.font_size,
                        origin,
                        column_pitch_px: column.col_width,
                        fallback_geometry,
                        script: Some("Hang"),
                        language: Some("ko"),
                        features: &[],
                        variations: &[],
                    })
                    .ok()?,
            );
            if certified.certificate().font_source_sha256() != NOTO_SANS_KR_REGULAR_SHA256 {
                return None;
            }
            let geometry = certified.transaction().line_geometry();
            if !Arc::ptr_eq(geometry, certified.transaction().bbox_geometry())
                || !Arc::ptr_eq(geometry, certified.transaction().next_origin_geometry())
                || geometry.glyphs.len() != chars.len()
            {
                return None;
            }
            let mut expected_ranges = Vec::with_capacity(chars.len());
            let mut byte_start = 0usize;
            for character in source_run.text.chars() {
                let byte_end = byte_start.checked_add(character.len_utf8())?;
                expected_ranges.push(byte_start..byte_end);
                byte_start = byte_end;
            }
            if geometry
                .glyphs
                .iter()
                .zip(&expected_ranges)
                .any(|(glyph, expected)| glyph.cluster_utf8_range != *expected)
            {
                return None;
            }
            let inside = |rect: VerticalRect| {
                let epsilon = 0.5;
                rect.x >= inner_area.x - epsilon
                    && rect.y >= inner_area.y - epsilon
                    && rect.x + rect.width <= inner_area.x + inner_area.width + epsilon
                    && rect.y + rect.height <= inner_area.y + inner_area.height + epsilon
            };
            if !inside(geometry.bbox)
                || geometry.glyphs.iter().any(|glyph| !inside(glyph.bbox))
                || geometry.next_inline_origin.y > inner_area.y + inner_area.height + 0.5
                || geometry.next_inline_origin.x < inner_area.x - 0.5
                || geometry.next_inline_origin.x > inner_area.x + inner_area.width + 0.5
                || geometry.next_column_origin.x < inner_area.x - 0.5
                || geometry.next_column_origin.x > inner_area.x + inner_area.width + 0.5
            {
                return None;
            }

            let node_count = u32::try_from(geometry.glyphs.len().checked_add(1)?).ok()?;
            let first_node_id = tree.preview_node_ids(node_count).ok()?;
            let baseline = geometry
                .glyphs
                .first()
                .map(|glyph| glyph.origin.y - geometry.bbox.y)
                .unwrap_or(0.0);
            let mut line_node = RenderNode::new(
                first_node_id,
                RenderNodeType::TextLine(TextLineNode::new(geometry.inline_advance_px, baseline)),
                BoundingBox::new(
                    geometry.bbox.x,
                    geometry.bbox.y,
                    geometry.bbox.width,
                    geometry.bbox.height,
                ),
            );
            let cell_context = if let Some(ref context) = enclosing_cell_ctx {
                let mut context = context.clone();
                if let Some(last) = context.path.last_mut() {
                    last.cell_index = cell_idx;
                    last.cell_para_index = 0;
                    last.text_direction = text_direction;
                }
                Some(context)
            } else {
                table_meta.map(|(para_index, control_index)| CellContext {
                    in_textbox: false,
                    parent_para_index: para_index,
                    path: vec![CellPathEntry {
                        control_index,
                        cell_index: cell_idx,
                        cell_para_index: 0,
                        text_direction,
                    }],
                })
            };
            for (index, (character, glyph)) in chars.iter().zip(&geometry.glyphs).enumerate() {
                let run_id =
                    first_node_id.checked_add(u32::try_from(index).ok()?.checked_add(1)?)?;
                line_node.children.push(RenderNode::new(
                    run_id,
                    RenderNodeType::TextRun(TextRunNode {
                        text: character.ch.to_string(),
                        style: character.style.clone(),
                        char_shape_id: Some(character.char_style_id),
                        para_shape_id: Some(character.para_style_id),
                        section_index: Some(section_index),
                        para_index: Some(character.cell_para_index),
                        char_start: Some(character.char_offset),
                        cell_context: cell_context.clone(),
                        is_para_end: character.is_para_end,
                        is_line_break_end: false,
                        rotation: 0.0,
                        is_vertical: true,
                        char_overlap: None,
                        border_fill_id: 0,
                        baseline: glyph.origin.y - glyph.bbox.y,
                        field_marker: FieldMarkerType::None,
                        layout_positions: None,
                        display_text: None,
                    }),
                    BoundingBox::new(
                        glyph.bbox.x,
                        glyph.bbox.y,
                        glyph.bbox.width,
                        glyph.bbox.height,
                    ),
                ));
            }
            let sidecar = Arc::new(BoundedVerticalHwp5TableCellSidecar::new(
                first_node_id,
                certified,
                &source_run.text,
            ));
            Some(BoundedVerticalHwp5TableCellCommit {
                first_node_id,
                node_count,
                line_node,
                sidecar,
            })
        })();
        if let Some(commit) = bounded_commit {
            if commit_bounded_vertical_hwp5_table_cell(tree, cell_node, commit).is_ok() {
                return;
            }
        }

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
                // [hwpx-cowork] 2026-12-09 C1: 그리기 꼴·전진·가로 폭은 글상자와 같은 `vertical_glyph`(한/글 실측).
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

                let line_id = tree.next_id();
                let mut line_node = RenderNode::new(
                    line_id,
                    RenderNodeType::TextLine(TextLineNode::new(advance, advance * 0.85)),
                    BoundingBox::new(char_x, draw_y, char_width, advance),
                );

                let run_id = tree.next_id();
                // [hwpx-cowork] Vertical shade spans the column's logical width,
                // including a small character sharing a column with a larger one.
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
                        cell_context: if let Some(ref ctx) = enclosing_cell_ctx {
                            let mut new_ctx = ctx.clone();
                            if let Some(last) = new_ctx.path.last_mut() {
                                last.cell_index = cell_idx;
                                last.cell_para_index = ci.cell_para_index;
                                last.text_direction = text_direction;
                            }
                            Some(new_ctx)
                        } else {
                            table_meta.map(|(pi, ctrl_ci)| CellContext {
                                in_textbox: false,
                                parent_para_index: pi,
                                path: vec![CellPathEntry {
                                    control_index: ctrl_ci,
                                    cell_index: cell_idx,
                                    cell_para_index: ci.cell_para_index,
                                    text_direction: 0,
                                }],
                            })
                        },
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
                cell_node.children.push(line_node);

                char_y += advance;
            }

            col_x -= col.col_spacing;
        }
    }

    /// [hwpx-cowork] X2 flow0: 위치는 본문 배치에서, 편집 경로는 원래 칸에서 받는다.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn layout_fixed_cell_child(
        &self,
        tree: &mut PageLayoutContext,
        parent: &mut RenderNode,
        child: &Control,
        (x, y): (f64, f64),
        section: usize,
        styles: &ResolvedStyleSet,
        outline: u16,
        bin_data: &[BinDataContent],
        context: &CellContext,
        control: usize,
    ) {
        let Some((owner, ancestors)) = context.path.split_last() else { return; };
        match child {
            Control::Table(table) => {
                let mut nested_context = context.clone();
                nested_context.path.push(CellPathEntry {
                    control_index: control,
                    cell_index: 0,
                    cell_para_index: 0,
                    text_direction: 0,
                });
                let meta = nested_context.nested_table_meta();
                let (body_x, body_y, width, height) = self.current_body_area.get();
                let body = LayoutRect { x: body_x, y: body_y, width, height };
                let previous = self.fixed_cell_rowbreak_table.replace(Some(table.as_ref() as *const _ as usize));
                self.layout_table(
                    tree, parent, table, section, styles, outline, &body, y, bin_data, 1,
                    meta, Alignment::Left, Some(nested_context), 0.0, 0.0, None,
                    None, None, false, 0.0, Some((Some(x), y)),
                    Self::standalone_table_char_border_fill(None, table, styles),
                );
                self.fixed_cell_rowbreak_table.set(previous);
            }
            Control::Picture(picture) => {
                let area = LayoutRect {
                    x,
                    y,
                    width: hwpunit_to_px(picture.common.width as i32, self.dpi),
                    height: hwpunit_to_px(picture.common.height as i32, self.dpi),
                };
                let mut placed = picture.clone();
                placed.common.horizontal_offset = 0;
                placed.common.vertical_offset = 0;
                placed.common.horz_align = crate::model::shape::HorzAlign::Left;
                placed.common.vert_align = crate::model::shape::VertAlign::Top;
                self.layout_picture(tree, parent, &placed, &area, bin_data, Alignment::Left,
                    Some(section), Some(context.parent_para_index), Some(control), Some(context), styles);
            }
            Control::Shape(shape) => {
                let area = LayoutRect { x, y, width: 0.0, height: 0.0 };
                let cell_indices = (
                    section,
                    context.parent_para_index,
                    owner.control_index,
                    owner.cell_index,
                    owner.cell_para_index,
                    control,
                );
                self.layout_cell_shape_with_parent_path(
                    tree, parent, shape, &area, y, Alignment::Left, 0, styles, bin_data,
                    false, Some(cell_indices), ancestors, Some((x, y)),
                );
            }
            Control::Equation(equation) => {
                self.layout_fixed_cell_equation(tree, parent, equation, x, y, section, context, control);
            }
            _ => {}
        }
    }

    /// [hwpx-cowork] X2 flow0: 칸 소유 수식을 본문 배치 위치로 그린다.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn layout_fixed_cell_equation(
        &self,
        tree: &mut PageLayoutContext,
        parent: &mut RenderNode,
        equation: &crate::model::control::Equation,
        x: f64,
        y: f64,
        section_index: usize,
        context: &CellContext,
        control: usize,
    ) {
        let Some(owner) = context.path.last() else { return; };
        let box_origin = LayoutRect { x, y, width: 0.0, height: 0.0 };
        let previous = self.nested_float_frame.replace(None);
        self.layout_cell_flow_equation(tree, parent, equation, &box_origin, y, false,
            section_index, Some(context.parent_para_index), control, owner.cell_index, owner.cell_para_index);
        self.nested_float_frame.set(previous);
    }

    /// 테이블 셀 내 도형(Shape) 컨트롤을 레이아웃한다.
    #[allow(clippy::too_many_arguments)]
    /// [hwpx-cowork] 칸 안 쪽·종이 기준 개체의 쪽 좌표 원점 — 한/글은 칸을 벗어나 본문 영역·용지에
    /// 놓는다(`float_placement::nested_float_escapes_to_page`). 쪽 문맥(본문 영역)이 없으면 `None`.
    pub(crate) fn nested_cell_page_float_origin(
        &self,
        common: &crate::model::shape::CommonObjAttr,
        width: f64,
        height: f64,
    ) -> Option<(f64, f64)> {
        if !crate::renderer::float_placement::nested_float_escapes_to_page(common)
            || self.nested_float_frame.get().is_none()
        {
            return None;
        }
        let (bx, by, bw, bh) = self.current_body_area.get();
        let paper_w = self.current_paper_width.get();
        let paper_h = self.current_page_height.get();
        if bh <= 0.0 || paper_w <= 0.0 || paper_h <= 0.0 {
            return None;
        }
        let body = LayoutRect { x: bx, y: by, width: bw, height: bh };
        let paper = LayoutRect { x: 0.0, y: 0.0, width: paper_w, height: paper_h };
        Some(crate::renderer::float_placement::nested_page_float_origin(
            common, width, height, &body, &paper, self.dpi,
        ))
    }

    /// [hwpx-cowork] 칸 안 문단 기준 떠 있는 개체의 가로 원점(잉크 왼끝) — `vendor/README.md` 72 의
    /// 한/글 규칙(`nested_float_origin_x`, 바깥 여백 포함). 칸 문맥이 아니면 `None`.
    pub(crate) fn nested_cell_float_x(
        &self,
        common: &crate::model::shape::CommonObjAttr,
        width: f64,
    ) -> Option<f64> {
        let frame = self.nested_float_frame.get()?;
        crate::renderer::float_placement::nested_float_origin_x(
            common,
            width,
            hwpunit_to_px(i32::from(common.margin.left), self.dpi),
            hwpunit_to_px(i32::from(common.margin.right), self.dpi),
            &frame,
            self.dpi,
        )
    }

    /// 글상자/중첩 표 경로까지 가진 셀 도형을 레이아웃한다.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn layout_cell_shape_with_parent_path(
        &self,
        tree: &mut PageLayoutContext,
        cell_node: &mut RenderNode,
        shape: &crate::model::shape::ShapeObject,
        inner_area: &LayoutRect,
        para_y: f64,
        para_alignment: Alignment,
        para_shape_id: u16,
        styles: &ResolvedStyleSet,
        bin_data_content: &[BinDataContent],
        clamp_header_negative_para_offset: bool,
        table_cell_ctx: Option<(usize, usize, usize, usize, usize, usize)>,
        parent_cell_path: &[CellPathEntry],
        // [hwpx-cowork] 호출자가 이미 정한 자리(개체 왼쪽 위). 글상자 안 표 칸이 쓴다.
        position_override: Option<(f64, f64)>,
    ) {
        let child_common = shape.common();

        let child_w = hwpunit_to_px(child_common.width as i32, self.dpi);
        let child_h = hwpunit_to_px(child_common.height as i32, self.dpi);

        let (child_x, child_y) = if let Some(origin) = position_override {
            origin
        } else if child_common.treat_as_char {
            // 인라인: 문단 정렬에 따라 배치
            let x = match para_alignment {
                Alignment::Center | Alignment::Distribute => {
                    inner_area.x + (inner_area.width - child_w).max(0.0) / 2.0
                }
                Alignment::Right => inner_area.x + (inner_area.width - child_w).max(0.0),
                _ => inner_area.x,
            };
            (x, para_y)
        } else if let Some(origin) = self.nested_cell_page_float_origin(child_common, child_w, child_h)
        {
            // [hwpx-cowork] 쪽·종이 기준 칸 안 도형은 칸을 벗어나 쪽 좌표에 놓인다(한/글 실측).
            origin
        } else if let Some(nested_x) = self.nested_cell_float_x(child_common, child_w) {
            // [hwpx-cowork] 칸 안 문단 기준 도형 — 가로는 칸 그릇 규칙(바깥 여백·종이 = 칸 상자),
            // 세로는 문단 위 + 바깥 위 여백 + 오프셋. 음수 오프셋이 칸 글 영역 위로 내보내면 한/글은
            // 글 영역 위끝에 붙인다(재저장본은 오프셋을 0 으로 고쳐 씀, 회귀 시험 v-offset--1000).
            use crate::model::shape::{VertAlign, VertRelTo};
            let mut vertical_offset = child_common.vertical_offset as i32;
            if clamp_header_negative_para_offset
                && matches!(child_common.vert_rel_to, VertRelTo::Para)
                && matches!(child_common.vert_align, VertAlign::Top | VertAlign::Inside)
                && vertical_offset < 0
            {
                vertical_offset = 0;
            }
            let v_offset = hwpunit_to_px(vertical_offset, self.dpi);
            let m_top = hwpunit_to_px(i32::from(child_common.margin.top), self.dpi);
            let m_bottom = hwpunit_to_px(i32::from(child_common.margin.bottom), self.dpi);
            let ref_y = para_y;
            let ref_h = (inner_area.y + inner_area.height - para_y).max(0.0);
            let y = match child_common.vert_align {
                VertAlign::Bottom | VertAlign::Outside => {
                    ref_y + ref_h - child_h - m_bottom - v_offset
                }
                VertAlign::Center => ref_y + (ref_h - child_h) / 2.0 + v_offset,
                _ => {
                    let y = ref_y + m_top + v_offset;
                    if v_offset < 0.0 {
                        y.max(inner_area.y.min(ref_y + m_top))
                    } else {
                        y
                    }
                }
            };
            (nested_x, y)
        } else {
            // 셀 내 비-TAC 도형: horz_align/vert_align 속성 기반 배치
            use crate::model::shape::{HorzAlign, HorzRelTo, VertAlign, VertRelTo};
            let h_offset = hwpunit_to_px(child_common.horizontal_offset as i32, self.dpi);
            let mut vertical_offset = child_common.vertical_offset as i32;
            // 한컴은 머리말 안의 문단 기준 글상자에서 음수 `문단 내 위`를 0처럼 배치한다.
            if clamp_header_negative_para_offset
                && matches!(child_common.vert_rel_to, VertRelTo::Para)
                && matches!(child_common.vert_align, VertAlign::Top | VertAlign::Inside)
                && vertical_offset < 0
            {
                vertical_offset = 0;
            }
            let v_offset = hwpunit_to_px(vertical_offset, self.dpi);
            // 셀은 개체의 소유 경로다. PAPER/PAGE 정렬의 기준 영역까지 셀로
            // 바꾸면 용지에 붙인 글상자가 셀의 이동·크기에 따라 잘못 이동한다.
            let (body_x, body_y, body_w, body_h) = self.current_body_area.get();
            let (ref_x, ref_w) = match child_common.horz_rel_to {
                HorzRelTo::Paper => (0.0, self.current_paper_width.get()),
                HorzRelTo::Page => (body_x, body_w),
                // 문단 기준 도형에는 문단 좌우 여백만 반영한다.
                // 첫 줄 들여쓰기는 떠 있는 도형의 기준 원점에 포함하지 않는다.
                HorzRelTo::Para => {
                    let para_style = styles.para_styles.get(para_shape_id as usize);
                    let left = para_style.map_or(0.0, |style| style.margin_left);
                    let right = para_style.map_or(0.0, |style| style.margin_right);
                    (inner_area.x + left, inner_area.width - left - right)
                }
                HorzRelTo::Column => (inner_area.x, inner_area.width),
            };
            let x = match child_common.horz_align {
                HorzAlign::Right | HorzAlign::Outside => ref_x + ref_w - child_w - h_offset,
                HorzAlign::Center => ref_x + (ref_w - child_w) / 2.0 + h_offset,
                _ => ref_x + h_offset,
            };
            let (ref_y, ref_h) = match child_common.vert_rel_to {
                VertRelTo::Paper => (0.0, self.current_page_height.get()),
                VertRelTo::Page => (body_y, body_h),
                VertRelTo::Para => (para_y, (inner_area.y + inner_area.height - para_y).max(0.0)),
            };
            let y = match child_common.vert_align {
                VertAlign::Bottom | VertAlign::Outside => ref_y + ref_h - child_h - v_offset,
                VertAlign::Center => ref_y + (ref_h - child_h) / 2.0 + v_offset,
                _ => ref_y + v_offset,
            };
            (x, y)
        };

        let empty_map = std::collections::HashMap::new();
        // [Task #1138] table_cell_ctx 가 Some 일 때 layout_shape_object 에
        // section_index/outer_para_idx/inner_control_idx 를 셀 컨텍스트에서 추출하여 전달.
        let (sec_idx, outer_para_idx, inner_ctrl_idx, shape_table_cell_ref) = match table_cell_ctx {
            Some((sec, outer_para, outer_table_ci, cell_i, cell_para_i, inner_ci)) => (
                sec,
                outer_para,
                inner_ci,
                Some((cell_i, cell_para_i, outer_table_ci)),
            ),
            None => (0, 0, 0, None),
        };
        let children_before = cell_node.children.len();
        self.layout_shape_object(
            tree,
            cell_node,
            shape,
            child_x,
            child_y,
            child_w,
            child_h,
            sec_idx,
            outer_para_idx,
            inner_ctrl_idx,
            styles,
            bin_data_content,
            &empty_map,
            parent_cell_path,
            shape_table_cell_ref,
            false,
        );
        // Cell-local paint order is settled after all paragraphs are assembled.
        // BehindText must move below even the text emitted before its anchor.
        if !child_common.treat_as_char {
            let stable_index = table_cell_ctx
                .map(|(_, _, _, _, cell_para_i, inner_ci)| {
                    Self::object_stable_index(cell_para_i, inner_ci)
                })
                .unwrap_or(0);
            let layer = RenderLayerInfo::new(
                Some(child_common.text_wrap),
                child_common.z_order,
                stable_index,
            );
            for child in cell_node.children.iter_mut().skip(children_before) {
                child.set_layer(layer);
                child.cell_frame_paint =
                    crate::model::border_paint::is_cell_frame_attributes(child_common);
            }
        }
    }

    /// TextBox 내부에 포함된 표를 레이아웃한다.
    /// enclosing_ctx: (section_index, body_para_index, 상위 경로, 표의 컨트롤 인덱스)
    pub(crate) fn layout_embedded_table(
        &self,
        tree: &mut PageLayoutContext,
        parent: &mut RenderNode,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        container: &LayoutRect,
        y_start: f64,
        enclosing_ctx: Option<(usize, usize, &[CellPathEntry], usize)>,
        bin_data_content: &[BinDataContent],
        host_alignment: Alignment,
        inline_x: Option<f64>,
    ) -> f64 {
        if table.cells.is_empty() {
            return y_start;
        }
        self.paint_embedded_table(tree, parent, table, styles, container, y_start, enclosing_ctx, bin_data_content, host_alignment, inline_x)
    }
}
