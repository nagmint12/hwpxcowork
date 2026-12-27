//! 한 줄 소유 그림·도형의 상자를 공통 글줄 기준선에 맞춘다.

use super::{tac_object_box_height_px, tac_object_outer_margins_px, tac_picture_outer_margins_px};
use crate::model::{control::Control, image::Picture, paragraph::Paragraph, shape::ShapeObject};
use crate::renderer::style_resolver::ResolvedStyleSet;
use crate::renderer::{hwpunit_to_px, layout::LayoutEngine};

impl LayoutEngine {
    /// [hwpx-cowork] 2026-11-26 R6C: 줄 위 덧붙임(px) — 줄 격자가 정하는 값. 한/글은 글자처럼 개체를
    /// `문단 위 + vertpos + 기준선 + 줄 − 개체 기준점`에 놓고, 줄 맞히기(캐럿 자리: 줄 위 = vertpos)와 글자도 같은
    /// 자리를 쓴다(한/글 2022 쪽 그림 잉크: r6cgrid 격자 줄 글자 +7px = 550HU, r6cvpos 고정 3000 기준·위·가운데·아래 152·142·145·148px =
    /// 991·159·399·638HU). 줄 위끝(vpos)·줄 높이·다음 줄 전진은 바꾸지 않는다 — 덧붙임은 줄 안 내용의 자리다.
    /// 값의 출처: 격자 조판이 지은 줄(`grid_spacing` 이 있는 구성)은 그 조판이 정한 값, 한/글 저장 줄은 같은 식(`grid::line_cell`)을
    /// 저장 줄 높이·간격·기준선과 구역 격자로, 엔진이 지었으나 격자를 맞추지 않은 줄은 격자 없이(호환 adjustVertPosOfLine 몫만).
    /// 본문 단만(표 칸·글상자·머리말·각주는 확인 안 함).
    pub(super) fn line_top_extra_px(
        &self,
        composed: &crate::renderer::composer::ComposedParagraph,
        para: Option<&Paragraph>,
        style: Option<&crate::renderer::style_resolver::ResolvedParaStyle>,
        styles: &ResolvedStyleSet,
        comp_line: &crate::renderer::composer::ComposedLine,
        line_idx: usize,
    ) -> f64 {
        use crate::renderer::typeset::paragraph::grid::{LineGridLine, LineGridRule};
        if composed.grid_spacing.is_some() {
            return composed
                .line_top_extra
                .get(line_idx)
                .map_or(0.0, |&extra| hwpunit_to_px(extra, self.dpi));
        }
        let Some(style) = style else {
            return 0.0;
        };
        let stored = para.is_some_and(|p| {
            !p.lines_are_built()
                && p.line_segs.get(line_idx).is_some_and(|seg| {
                    !seg.is_built()
                        && seg.line_height == comp_line.line_height
                        && seg.line_spacing == comp_line.line_spacing
                })
        });
        let grid = if stored { self.section_line_grid_hu() } else { 0 };
        let rule = LineGridRule::for_paragraph(grid, styles.flow_options, Some(style));
        if rule.is_inert() || comp_line.line_height <= 0 {
            return 0.0;
        }
        // [hwpx-cowork] 2026-11-28 줄 메트릭 K8: 줄 메트릭 들머리(K5m)로 — 결과 그대로.
        let cell = crate::renderer::composer::line_spacing::advance(
            rule,
            LineGridLine::of_style(
                comp_line.line_height,
                comp_line.line_spacing,
                comp_line.baseline_distance,
                style,
                self.dpi,
            ),
        );
        hwpunit_to_px(cell.top_extra, self.dpi)
    }

    /// [hwpx-cowork] X2: caret line origin reads a grid origin even for an independent
    /// blank paragraph. Its existing line metrics feed `grid::line_cell`;
    /// the returned offset is for the caret, with no change to line advance.
    pub(super) fn standalone_empty_grid_offset(
        &self,
        para: Option<&Paragraph>,
        style: Option<&crate::renderer::style_resolver::ResolvedParaStyle>,
        flow: crate::model::compatibility::FlowOptions,
        height: f64,
        spacing: f64,
        baseline: f64,
    ) -> f64 {
        use crate::renderer::typeset::paragraph::grid::{LineGridLine, LineGridRule};

        let Some(style) = style else { return 0.0 };
        let rule = LineGridRule::for_paragraph(self.section_line_grid_hu(), flow, Some(style));
        if rule.grid <= 0
            || rule.adjust_vert_pos
            || height <= 0.0
            || !para.is_some_and(|p| p.text.is_empty() && p.controls.is_empty())
        {
            return 0.0;
        }
        let hu = |px| crate::renderer::px_to_hwpunit(px, self.dpi);
        let line = LineGridLine::of_style(hu(height), hu(spacing), hu(baseline), style, self.dpi);
        // [hwpx-cowork] 2026-11-28 줄 메트릭 K8: 줄 메트릭 들머리(K5m)로 — 결과 그대로.
        hwpunit_to_px(crate::renderer::composer::line_spacing::advance(rule, line).top_extra, self.dpi)
    }

    pub(in crate::renderer::layout) fn inline_picture_top(
        &self,
        para: Option<&Paragraph>,
        styles: &ResolvedStyleSet,
        line_offsets: &[(usize, f64, usize)],
        line_y: f64,
        baseline: f64,
        picture: &Picture,
    ) -> f64 {
        // 줄 구성에 제공한 상자로 정렬한다. Paper/Page 비율의 인쇄 크기로
        // 다시 계산하면 저장 줄의 기준선과 서로 다른 크기를 빼게 된다.
        let box_height = if styles.flow_options.bottom_object_baseline {
            hwpunit_to_px(
                crate::renderer::composer::inline_picture_occupied_size_hu(picture).1,
                self.dpi,
            )
        } else {
            self.inline_picture_box_height(picture)
        };
        let box_height = self.relative_picture_box(picture, baseline, box_height);
        self.inline_object_top(para, styles, line_offsets, line_y, baseline, box_height)
    }

    /// [hwpx-cowork] 2026-12-27 높이를 용지·쪽의 비율로 적은 그림의 상자. 본문의 그 줄은 열 때 풀린 높이로 다시 재므로(`raise_relative_picture_line`)
    /// 그림도 풀린 높이로 앉힌다 — 적힌 크기로 앉히면 그 차이의 85% 만큼 아래에 그려진다(공개 문서 p122.hwp: 2쪽 맨 위 132px 이 2,002px 로).
    /// 풀린 높이가 이 줄의 기준선 위에 들어가지 않으면 줄을 지은 크기 그대로다.
    fn relative_picture_box(&self, picture: &Picture, baseline: f64, occupied: f64) -> f64 {
        use crate::model::shape::SizeCriterion;
        let frame = match picture.common.height_criterion {
            _ if picture.common.auto_grow_base_height.is_some() => return occupied,
            SizeCriterion::Paper => self.current_page_height.get(),
            SizeCriterion::Page => self.current_body_area.get().3,
            _ => return occupied,
        };
        let extra = hwpunit_to_px(crate::renderer::composer::picture_flow_extra_height_hu(picture), self.dpi);
        let printed = frame * f64::from(picture.common.height) / 10_000.0 + extra;
        if printed > occupied && printed * super::TAC_OBJECT_ASCENT_RATIO <= baseline + 0.5 {
            printed
        } else {
            occupied
        }
    }

    pub(super) fn inline_shape_top(
        &self,
        para: Option<&Paragraph>,
        styles: &ResolvedStyleSet,
        line_offsets: &[(usize, f64, usize)],
        line_y: f64,
        baseline: f64,
        shape: &ShapeObject,
    ) -> f64 {
        let grown_box = self.inline_shape_box_height(shape);
        let top = self.inline_object_top(para, styles, line_offsets, line_y, baseline, grown_box);
        // [hwpx-cowork] 글상자 자동 늘림(`auto_grow_base_height`)은 한/글이 **아래로** 늘린다. 줄이 지정
        // 높이로 구성됐으면(표 칸·캡션·미주 등 — 줄 기준선 위에 늘어난 상자가 들어가지 않음) 지정 상자로
        // 기준선에 앉히고 늘어난 몫은 아래로 둔다. 한/글 2022 실측(조판 회귀 A 생성본 글자처럼 글상자 6000→7606,
        // 칸·캡션·미주): 상자 위 = 줄 위(190·277·272 ↔ 줄 188.8·276.4·271.4). 0.9.0 은 늘어난 상자로 맞춰
        // 상자가 줄 위로 18px 올라갔다. 본문처럼 줄이 늘어난 높이로 구성됐으면 종전 그대로다.
        let common = shape.common();
        if let Some(base) = common.auto_grow_base_height {
            if base < common.height && top < line_y - 0.5 {
                let grown_px = hwpunit_to_px(shape.flow_height_hu(), self.dpi);
                let base_px = hwpunit_to_px(base as i32, self.dpi);
                let base_box = (grown_box - (grown_px - base_px)).max(0.0);
                return self.inline_object_top(
                    para,
                    styles,
                    line_offsets,
                    line_y,
                    baseline,
                    base_box,
                );
            }
        }
        top
    }

    pub(super) fn inline_object_top(
        &self,
        para: Option<&Paragraph>,
        styles: &ResolvedStyleSet,
        line_offsets: &[(usize, f64, usize)],
        line_y: f64,
        baseline: f64,
        box_height: f64,
    ) -> f64 {
        // HWP 5.0 표 44의 줄 안 정렬점이다. 글꼴 기준인 상자의 어센트와
        // 실제 줄 기준선을 맞추며, 도형을 문단 top이나 상자 하단에 다시 붙이지 않는다.
        let alignment = para
            .and_then(|p| styles.para_styles.get(p.para_shape_id as usize))
            .map_or(0, |style| style.vertical_alignment);
        // [hwpx-cowork] X1: 글자처럼 개체 기준점. 기본 정렬에서는
        // 개체 하단 호환 비트가 차지 상자의 기준점을 85%에서 100%로 바꾼다.
        let ascent_ratio = if alignment == 0 && styles.flow_options.bottom_object_baseline {
            1.0
        } else {
            crate::renderer::composer::inline_picture_ascent_ratio(alignment)
        };
        let baseline = if baseline > 0.0 || styles.flow_options.bottom_object_baseline || alignment == 1 {
            baseline
        } else {
            // 기준선 없는 줄도 같은 줄에 소속한 개체 상자만 소비한다.
            let tallest = line_offsets
                .iter()
                .filter_map(|(_, _, control)| match para?.controls.get(*control)? {
                    Control::Picture(picture) => Some(self.inline_picture_box_height(picture)),
                    Control::Shape(shape) => Some(self.inline_shape_box_height(shape)),
                    _ => None,
                })
                .fold(box_height, f64::max);
            tallest * ascent_ratio
        };
        line_y + baseline - box_height * ascent_ratio
    }

    fn inline_shape_box_height(&self, shape: &ShapeObject) -> f64 {
        let (_, _, top, bottom) = tac_object_outer_margins_px(shape.common(), self.dpi);
        // [hwpx-cowork] 2026-11-25: 평행 그림자의 위·아래 몫도 차지 상자 — 줄 구성(`tac_shape_box_hu`)과 같은 값.
        let (_, _, shadow_t, shadow_b) = shape.shadow_extent_hu();
        tac_object_box_height_px(
            hwpunit_to_px(shape.flow_height_hu() + shadow_t + shadow_b, self.dpi),
            &crate::renderer::composer::shape_caption_for_layout(shape),
            self.dpi,
        ) + top
            + bottom
    }

    fn inline_picture_box_height(&self, picture: &Picture) -> f64 {
        let (_, height_hu) = crate::renderer::composer::inline_picture_size_hu(picture);
        let (_, _, top, bottom) = tac_picture_outer_margins_px(picture, self.dpi);
        tac_object_box_height_px(
            hwpunit_to_px(height_hu, self.dpi),
            &picture.caption,
            self.dpi,
        ) + top
            + bottom
    }
}
