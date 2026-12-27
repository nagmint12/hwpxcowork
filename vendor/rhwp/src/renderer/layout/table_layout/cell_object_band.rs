//! [hwpx-cowork] 2026-11-28 구조 정리 K5b: 칸 안 개체 띠(개체 — 칸 문단의 개체 차지·중첩 표 높이·
//! 자리차지 쌓임 띠·중첩 개체 아래끝). `table_layout.rs` 에서 몸통 그대로 옮겼다(결과 그대로 — 바꾼 글자는 보이는 범위와 `super::` 한 단).
use super::*;

impl LayoutEngine {
    /// 중첩 표의 총 높이를 계산한다 (행 높이 합 + cell_spacing).
    /// MeasuredCell.line_heights에서 중첩 표가 추가 줄로 포함될 때의 높이와 일관되게 계산.
    pub(crate) fn calc_nested_table_height(
        &self,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> f64 {
        self.nested_table_body_height(table, styles)
            + hwpunit_to_px(table.outer_margin_top as i32, self.dpi)
            + hwpunit_to_px(table.outer_margin_bottom as i32, self.dpi)
    }

    /// Physical body size; the placement plan owns outer margins separately.
    pub(super) fn nested_table_body_height(
        &self,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> f64 {
        // 같은 중첩 표의 높이를 분할 판정마다 다시 묻는다. 행 높이 해석 전체를 다시
        // 하지 않도록 표 단위로 한 번만 계산한다(`cell_units_cache` 와 같은 수명).
        let key = (
            table as *const crate::model::table::Table as usize,
            styles as *const ResolvedStyleSet as usize,
        );
        if let Some(&height) = self.nested_table_body_height_cache.borrow().get(&key) {
            return height;
        }
        let height = self.nested_table_body_height_uncached(table, styles);
        self.nested_table_body_height_cache
            .borrow_mut()
            .insert(key, height);
        height
    }

    // [hwpx-cowork]. 글상자 문단도 같은 행과 바깥 칸 간격을 사용한다.
    pub(in crate::renderer::layout) fn nested_table_body_height_uncached(
        &self,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> f64 {
        let row_count = table.row_count as usize;
        let row_heights = self.nested_table_painted_row_heights(table, styles);
        let cell_spacing = hwpunit_to_px(table.cell_spacing as i32, self.dpi);
        row_heights.iter().sum::<f64>() + cell_spacing * (row_count + 1) as f64
    }

    /// [hwpx-cowork] 2026-11-04 그리기(`layout_table`)와 같은 측정 행 높이 — 띠 높이와 실제 표가 같아야 한다.
    /// [hwpx-cowork] 2026-12-02 칸 안 표의 본체 높이(`nested_table_body_height`)와 칸 유닛의 자식 컷 높이
    /// (`nested_cut_height` 의 온전한 행)가 이 행 높이 하나를 읽는다 — 컷 쪽은 측정 없는 대체 셈
    /// (`resolve_row_heights(…, None, …)`)으로 행을 다시 재서, 저장 줄 없는 합친 칸의 [표 + 글] 글줄을 빠뜨린 옛 행
    /// (측정기 2-b 가 2026-12-02 에 고친 것)을 계속 썼다. 그래서 바깥 칸의 내용 유닛이 그린 표보다 글 한 줄 짧아
    /// 세로 가운데·아래 정렬 칸의 내용이 그 반·전부만큼 아래로 밀려 칸 바닥을 넘었다. 한/글 2022 재저장
    /// (시험지 `scripts/layout-probe-sets/cellvalign.mjs` c-span·b-span): 행이 내용에 맞게 자라 내용 위 = 칸 위 + 안 여백,
    /// 칸 글줄 vertpos 12846 — 엔진 13396(+550, 가운데)·고친 뒤 같은 값.
    pub(crate) fn nested_table_painted_row_heights(
        &self,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> Vec<f64> {
        self.own_measured(table, styles).row_heights
    }

    /// [hwpx-cowork] 2026-12-02 중첩 표의 위·아래 캡션 몫(px) = 캡션 간격 + 캡션 줄 높이, 옆 캡션·캡션 없음은 0.
    /// 한/글 차지 상자(occupied_box — `object_alignment::ObjectBox` 의 `caption_top`·`caption_bottom`)와 같은 몫이다.
    /// 칸 측정(`reflow_block_child_height` → `reflow_block_cell` 의 띠)과 그리기 띠(`cell_host_topbottom_band_bottom`)가
    /// 이 값 하나를 읽는다 — 종전에는 측정만 캡션을 세어 행은 캡션만큼 컸는데 글은 캡션 위에 그려졌다.
    pub(in crate::renderer::layout) fn nested_table_caption_flow_px(
        &self,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> f64 {
        table.caption.as_ref().map_or(0.0, |caption| {
            super::caption_flow_extra(
                &table.caption,
                self.calculate_caption_height(&table.caption, styles),
                hwpunit_to_px(caption.spacing as i32, self.dpi),
            )
        })
    }

    /// [hwpx-cowork] 2026-12-26 문단이 품은 떠 있는 표의 아래끝(문단 위에서 잰 px) = 세로 오프셋 + 바깥 여백 + 표 + 위·아래 캡션. 글상자의 세로 정렬이 쓰는
    /// 내용 높이에 든다(한/글 2022 시험지 `t01_tb` — 자리차지·어울림·글 앞 모두). 쪽·종이 기준과 본문 제한을 끈 표는 글상자가 아니라 본문이 놓으므로 안 센다.
    pub(crate) fn floating_table_bottom(
        &self,
        para: &Paragraph,
        styles: &ResolvedStyleSet,
    ) -> Option<f64> {
        let bottoms = para.controls.iter().filter_map(|ctrl| match ctrl {
            Control::Table(t)
                if !t.common.treat_as_char
                    && t.common.flow_with_text
                    && matches!(t.common.vert_rel_to, VertRelTo::Para) =>
            {
                // `calc_nested_table_height` 는 위아래 바깥 여백까지 든 값이다.
                Some(
                    crate::renderer::float_placement::nested_float_vertical_offset(&t.common, self.dpi)
                        + self.calc_nested_table_height(t, styles)
                        + self.nested_table_caption_flow_px(t, styles),
                )
            }
            _ => None,
        });
        bottoms.reduce(f64::max)
    }

    /// [hwpx-cowork] 칸 문단이 품은 문단 기준 자리차지 표 중 첫 줄과 겹치는 것의 띠 아래 끝
    /// (문단 위에서 잰 px). 띠 = 세로 오프셋 + 바깥 위여백 + 위 캡션 + 표 높이 + 바깥 아래여백 + 아래 캡션.
    /// 표가 첫 줄보다 아래에서 시작하면 그 줄은 비키지 않는다 — `None`.
    /// [hwpx-cowork] 2026-12-02 위·아래 캡션 몫을 띠에 넣는다 — 한/글은 칸 목록 조판(목록 조판)도 본문과 같은 차지 상자(occupied_box:
    /// 바깥 여백 + 위/아래 캡션(간격 + 줄) + 몸)로 줄을 띠 아래로 민다(기록과 줄 상자 겹침). 한/글 2022 실측(운영 문서 mx5pxlyqffa22b 사본을
    /// 한/글이 다시 저장한 줄 기록): 아래 캡션 중첩 표(조판 높이 28065) 뒤 같은 문단 글줄
    /// vertpos 29914 = 283 + 28065 + 283 + (캡션 간격 283 + 캡션 줄 1000). 옆 캡션 표 둘은 9023 = 8457 + 566, 19468 = 18902 + 566
    /// (옆 캡션은 높이에 없음). 종전 띠는 캡션을 빼 글이 아래 캡션 줄과 같은 y 에 겹쳤다(−1283HU).
    pub(crate) fn cell_host_topbottom_band_bottom(
        &self,
        para: &Paragraph,
        composed: &ComposedParagraph,
        styles: &ResolvedStyleSet,
    ) -> Option<f64> {
        let line_h = hwpunit_to_px(composed.lines.first()?.line_height, self.dpi);
        para.controls
            .iter()
            .filter_map(|ctrl| match ctrl {
                Control::Table(t)
                    if !t.common.treat_as_char
                        && t.common.text_wrap == TextWrap::TopAndBottom
                        && matches!(t.common.vert_rel_to, VertRelTo::Para)
                        && !self.nested_table_is_overlay(t) =>
                {
                    let top = para_relative_float_table_lead(t, self.dpi);
                    (top < line_h).then(|| {
                        top + self.calc_nested_table_height(t, styles)
                            + self.nested_table_caption_flow_px(t, styles)
                    })
                }
                _ => None,
            })
            .reduce(f64::max)
    }

    /// [hwpx-cowork] 2026-11-26 R8C: 칸 문단의 문단 기준 위아래 그림·도형 띠 — (쌓은 띠 아래끝, 가장 위 개체의 윗끝) px,
    /// 문단 위(앞 간격 전)에서 잰다. 측정 `HeightMeasurer::stacked_band_height` 와 같은 쌓기. 개체가 없으면 `None`.
    pub(crate) fn cell_topbottom_stacked_band(
        &self,
        para: &Paragraph,
        cell_width_hu: u32,
        reference_width_hu: i64,
    ) -> Option<(f64, f64)> {
        let mut bands: Vec<(i64, i64, f64, f64)> = Vec::new();
        let mut first_top = f64::INFINITY;
        for ctrl in &para.controls {
            if !matches!(ctrl, Control::Picture(_) | Control::Shape(_)) {
                continue;
            }
            let Some(common) =
                crate::renderer::float_placement::cell_flow_object_common_within(ctrl, Some(cell_width_hu))
            else {
                continue;
            };
            // [hwpx-cowork] 2026-11-26 R8C-2: 옆 자리 없는 어울림 개체도 위아래처럼 줄을 민다(`list_object_blocks_lines`, r8csq).
            if !crate::renderer::float_placement::list_object_blocks_lines(common, reference_width_hu) {
                continue;
            }
            // [hwpx-cowork] 2026-12-02 위아래 개체의 띠 = 차지 상자(위/아래 캡션 포함, occupied_box) — 측정
            // `HeightMeasurer::paragraph_flow_band_height` 와 같은 값. 종전 몫은 캡션을 빼 칸·글상자 안 [그림 + 아래 캡션 + 글]의
            // 글이 캡션 줄 자리에 놓였다(한/글 2022 재저장 시험지 audit-anchor c-pic-text-bottom 글 8416 ↔ 6564, t-pic 같음).
            let height = if common.text_wrap == TextWrap::TopAndBottom {
                self.non_inline_control_flow_height_of(ctrl, common)
            } else {
                hwpunit_to_px(
                    topbottom_flow_vertical_offset_hu(common)
                        + i32::from(common.margin.top)
                        + common.height as i32
                        + i32::from(common.margin.bottom),
                    self.dpi,
                )
            };
            if height <= 0.0 {
                continue;
            }
            let top = hwpunit_to_px(topbottom_flow_vertical_offset_hu(common), self.dpi);
            first_top = first_top.min(top);
            let (left, right, _) = crate::renderer::height_measurer::HeightMeasurer::object_horizontal_band(
                common,
                reference_width_hu,
                height,
            );
            bands.push((left, right, top.min(height), height));
        }
        if bands.is_empty() {
            return None;
        }
        Some((
            crate::renderer::height_measurer::HeightMeasurer::placed_band_height(&bands),
            first_top,
        ))
    }

    pub(super) fn nested_table_is_overlay(&self, table: &crate::model::table::Table) -> bool {
        crate::renderer::float_placement::nested_table_is_overlay(table)
    }

}
