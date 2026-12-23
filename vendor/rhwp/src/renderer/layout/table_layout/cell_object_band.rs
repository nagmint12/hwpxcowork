//! [hwpx-cowork] 2026-11-28 구조 정리 K5b: 칸 안 개체 띠(개체 — 칸 문단의 개체 차지·중첩 표 높이·
//! 자리차지 쌓임 띠·중첩 개체 아래끝). `table_layout.rs` 에서 몸통 그대로 옮겼다(결과 그대로 — 바꾼 글자는 보이는 범위와 `super::` 한 단).
use super::*;

impl LayoutEngine {
    pub(crate) fn calc_cell_controls_height(
        &self,
        cell: &crate::model::table::Cell,
        styles: &ResolvedStyleSet,
    ) -> f64 {
        let measurer = super::super::super::height_measurer::HeightMeasurer::new(self.dpi)
            .with_hwp3_variant(self.profile.get().hwp3_layout())
            .with_stored_geometry_policy(self.profile.get().stored_geometry_policy())
            .with_native_hwp5(self.profile.get().hwp5_stored_pagination_layout())
            .with_hwpx_stored_layout(self.profile.get().hwpx_stored_layout())
            .with_render_normalization(self.render_normalization_overlay());
        if let Some(spacing) = self.section_column_spacing_hu.get() {
            measurer.set_section_column_spacing_hu(spacing);
        }
        measurer.cell_controls_height(&cell.paragraphs, styles, 0, 0.0)
    }

    /// [hwpx-cowork] 2026-11-04 측정 결과를 받지 못한 표(중첩 자리)를 본문과 같은 측정기로 잰다.
    pub(crate) fn measure_table_for_layout(
        &self,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        depth: usize,
    ) -> MeasuredTable {
        super::super::super::height_measurer::HeightMeasurer::new(self.dpi)
            .with_hwp3_variant(self.profile.get().hwp3_layout())
            .with_legacy_hwp3_stored_geometry(self.profile.get().legacy_hwp3_stored_geometry())
            .with_native_hwp5(self.profile.get().hwp5_stored_pagination_layout())
            .with_hwpx_stored_layout(self.profile.get().hwpx_stored_layout())
            .with_session_edited(self.profile.get().session_edited())
            .with_render_normalization(self.render_normalization_overlay())
            .measure_table_at_depth(table, styles, depth)
    }

    /// 중첩 표의 총 높이를 계산한다 (행 높이 합 + cell_spacing).
    /// MeasuredCell.line_heights에서 중첩 표가 추가 줄로 포함될 때의 높이와 일관되게 계산.
    pub(crate) fn calc_nested_table_height(
        &self,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> f64 {
        if let Some(measured) =
            crate::renderer::composer::measured_reflow_inline_table(table, styles, self.dpi)
        {
            // [hwpx-cowork] 2026-11-09 펼친 투명 래퍼는 외곽 프레임(래퍼 안 여백)까지 셀 안 높이로 센다.
            return crate::renderer::composer::measured_inline_table_whole_height(
                table, &measured, styles, self.dpi,
            )
                + hwpunit_to_px(table.outer_margin_top as i32, self.dpi)
                + hwpunit_to_px(table.outer_margin_bottom as i32, self.dpi);
        }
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
        let mt = self.measure_table_for_layout(table, styles, 1);
        self.resolve_row_heights(
            table,
            table.col_count as usize,
            table.row_count as usize,
            Some(&mt),
            styles,
            true,
        )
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

    /// [hwpx-cowork] 칸 문단이 품은 문단 기준 자리차지 표 중 첫 줄과 겹치는 것의 띠 아래 끝
    /// (문단 위에서 잰 px). 띠 = 세로 오프셋 + 바깥 위여백 + 위 캡션 + 표 높이 + 바깥 아래여백 + 아래 캡션.
    /// 표가 첫 줄보다 아래에서 시작하면 그 줄은 비키지 않는다 — `None`.
    /// [hwpx-cowork] 2026-12-02 위·아래 캡션 몫을 띠에 넣는다 — 한/글은 칸 목록 조판(목록 조판)도 본문과 같은 차지 상자(occupied_box:
    /// 바깥 여백 + 위/아래 캡션(간격 + 줄) + 몸)로 줄을 띠 아래로 민다(기록과 줄 상자 겹침). 한/글 2022 실측(운영 문서 mx5pxlyqffa22b 사본을
    /// 한/글이 다시 저장한 줄 기록, `artifacts/caption-overlap-20261202/`): 아래 캡션 중첩 표(조판 높이 28065) 뒤 같은 문단 글줄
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

    /// [hwpx-cowork] 2026-11-26 R7B: 칸 문단이 품은 문단 기준 위아래(자리차지) 그림·도형이 첫 줄과 겹칠 때 그 띠의
    /// 아래 끝(문단 위에서 잰 px) — 가로로 겹치는 개체는 쌓인다(측정 `HeightMeasurer::stacked_band_height` 와 같은 셈).
    /// 칸 안 글도 본문과 같은 규칙(겹침 피하기 — 걸린 줄을 띠 아래로)을 따른다 — 시험지
    /// r7bcell(한/글 2022 값): 글 앵커 첫 줄 0 → 그림 아래 6000·12000, 그림 둘은
    /// 4000 으로 쌓이고 글 8000. 첫 개체가 첫 줄 아래에서 시작하면(세로 오프셋 ≥ 줄 높이) 첫 줄은 비키지 않는다 — `None`.
    pub(crate) fn cell_host_object_band_bottom(
        &self,
        para: &Paragraph,
        composed: &ComposedParagraph,
        cell_width_hu: u32,
        reference_width_hu: i64,
    ) -> Option<f64> {
        let line_h = hwpunit_to_px(composed.lines.first()?.line_height, self.dpi);
        let (band, top) = self.cell_topbottom_stacked_band(para, cell_width_hu, reference_width_hu)?;
        (top < line_h).then_some(band)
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

    /// 시각적 표 높이와 별개인 문단 흐름 전진량. 측정과 실제 배치가 공유한다.
    pub(super) fn nested_table_flow_advance(
        &self,
        table: &crate::model::table::Table,
        para: &Paragraph,
        height: f64,
    ) -> Option<f64> {
        if self.nested_table_is_overlay(table) {
            return None;
        }
        // [hwpx-cowork] 칸을 벗어난 쪽·종이 기준 표는 칸 흐름을 밀지 않는다.
        if crate::renderer::float_placement::nested_float_escapes_to_page(&table.common) {
            return None;
        }
        // [hwpx-cowork] 글 앞/글 뒤 표는 칸 안 흐름을 밀지 않는다 — 한/글은 다음 문단을 기준 문단
        // 글 바로 뒤에 둔다(칸 안 시험지: 표 높이만큼 내려가던 다음 문단이 한 줄씩 어긋났다).
        if !table.common.treat_as_char
            && matches!(
                table.common.text_wrap,
                TextWrap::InFrontOfText | TextWrap::BehindText
            )
        {
            return None;
        }
        // [#5702] 어울림 표는 앵커 줄만 전진한다. 저장 줄이 없으면 표 높이를 쓴다.
        let anchor_height =
            crate::renderer::float_placement::stored_nested_wrap_anchor_height_hu(table, para)
                .map(|height| hwpunit_to_px(height, self.dpi));
        Some(anchor_height.unwrap_or(height))
    }

    /// 저장 사다리를 재사용할 수 없는 완전한 셀의 중첩 표 원점과 점유 하단.
    /// 줄의 점유 공간과 글자의 가시성은 별개다. 빈 문단도 구성된 줄 높이만큼
    /// 전진하며, 이 결과에서 높이를 재고 같은 원점에 실제 표를 배치한다.
    pub(super) fn sequential_nested_cell_layout(
        &self,
        composed_paras: &[ComposedParagraph],
        paragraphs: &[Paragraph],
        styles: &ResolvedStyleSet,
    ) -> Option<SequentialNestedCellLayout> {
        if let Some(flow) = self.reflow_block_cell_flow_composed(paragraphs, composed_paras, styles)
        {
            return Some(SequentialNestedCellLayout {
                origins: flow
                    .origins
                    .iter()
                    .map(|origins| {
                        origins
                            .iter()
                            .map(|origin| origin.map(|origin| origin.top))
                            .collect()
                    })
                    .collect(),
                bottom: flow.bottom,
                paragraph_origins: Some(flow.paragraph_origins.clone()),
                reflowed: Some(flow),
            });
        }
        if let Some(flow) = crate::renderer::float_placement::stored_block_cell_flow(
            paragraphs,
            styles,
            self.dpi,
            |table| self.calc_nested_table_height(table, styles),
        ) {
            return Some(SequentialNestedCellLayout {
                origins: flow.origins,
                bottom: flow.bottom,
                paragraph_origins: Some(flow.paragraph_origins),
                reflowed: None,
            });
        }
        if composed_paras.len() != paragraphs.len()
            || crate::renderer::cell_vpos_ladder_is_intact(paragraphs)
            || paragraphs
                .iter()
                .any(crate::renderer::para_has_no_stored_line_segs)
            || !paragraphs
                .iter()
                .any(|p| p.controls.iter().any(|c| matches!(c, Control::Table(_))))
        {
            return None;
        }
        let mut layout = SequentialNestedCellLayout {
            origins: paragraphs
                .iter()
                .map(|p| vec![None; p.controls.len()])
                .collect(),
            bottom: 0.0,
            paragraph_origins: None,
            reflowed: None,
        };
        let mut flow_y = 0.0;
        for (pidx, (para, composed)) in paragraphs.iter().zip(composed_paras).enumerate() {
            let style = styles.para_styles.get(para.para_shape_id as usize);
            let has_flow_block_table = para.controls.iter().any(|c| {
                matches!(c, Control::Table(t)
                    if !t.common.treat_as_char && !self.nested_table_is_overlay(t))
            });
            let spacing_before = if pidx > 0 && !has_flow_block_table {
                style.map_or(0.0, |s| s.spacing_before)
            } else {
                0.0
            };
            let paragraph_top = flow_y + spacing_before;
            // 배경 객체는 흐름을 밀지 않아도 그 호스트 줄은 공간을 점유한다.
            // 자리차지 표만 아래 group_advance가 줄 공간을 대신한다.
            if !has_flow_block_table {
                flow_y += self.calc_para_lines_height(
                    &composed.lines,
                    para,
                    false,
                    true,
                    pidx,
                    paragraphs.len(),
                    style,
                    styles,
                );
            }
            let para_top_hu = para.line_segs.first().map_or(0, |s| s.vertical_pos);
            for group in crate::renderer::float_placement::nested_table_groups(
                para,
                self.profile.get().hwpx_stored_layout(),
            ) {
                let line_top = group.line.map_or(0.0, |line| {
                    hwpunit_to_px(
                        para.line_segs[line]
                            .vertical_pos
                            .saturating_sub(para_top_hu),
                        self.dpi,
                    )
                });
                let group_top = paragraph_top + line_top;
                let mut group_advance = 0.0_f64;
                for ci in group.controls {
                    let Control::Table(table) = &para.controls[ci] else {
                        continue;
                    };
                    let origin = group_top
                        + if group.side_by_side {
                            0.0
                        } else {
                            group_advance
                        };
                    layout.origins[pidx][ci] = Some(origin);
                    let height = self.calc_nested_table_height(table, styles)
                        + if pidx + 1 == paragraphs.len() {
                            para_relative_float_table_lead(table, self.dpi)
                        } else {
                            0.0
                        };
                    layout.bottom = layout.bottom.max(origin + height);
                    if let Some(advance) = self.nested_table_flow_advance(table, para, height) {
                        group_advance = if group.side_by_side {
                            group_advance.max(advance)
                        } else {
                            group_advance + advance
                        };
                        flow_y = flow_y.max(group_top + group_advance);
                    }
                }
            }
            if crate::renderer::float_placement::whitespace_follows_block_table(para) {
                // 표 뒤의 실제 공백 줄은 개체의 빈 앵커가 아니다.
                // 유닛 생산과 같은 구성 글줄의 높이를 측정 흐름도 소비한다.
                flow_y += self.calc_para_lines_height(
                    &composed.lines,
                    para,
                    false,
                    !crate::renderer::para_has_no_stored_line_segs(para),
                    pidx,
                    paragraphs.len(),
                    style,
                    styles,
                );
                layout.bottom = layout.bottom.max(flow_y);
            }
            // [#7872] 저장 host 줄이 자란 표를 담지 못하면 그 줄은 재조판 줄이다 — 줄 뒤
            // 간격을 저장 줄 없는 host 와 같은 글자 크기 기준 값으로 전진한다. 측정
            // (`outgrown_absorbed_nested_tables_height`)이 같은 값으로 바꿔 센다.
            if pidx + 1 < paragraphs.len() {
                let occupied = para
                    .controls
                    .iter()
                    .filter_map(|control| match control {
                        Control::Table(table) if table.common.treat_as_char => {
                            Some(self.calc_nested_table_height(table, styles))
                        }
                        _ => None,
                    })
                    .fold(0.0f64, f64::max);
                if crate::renderer::height_measurer::stored_tac_table_host_line_outgrown(
                    para, occupied, self.dpi,
                ) {
                    if let Some(spacing) =
                        crate::renderer::height_measurer::reflowed_tac_table_host_trailing_spacing_px(
                            para, styles, self.dpi,
                        )
                    {
                        flow_y += spacing;
                    }
                }
            }
        }
        Some(layout)
    }

    /// 셀 내 중첩 표가 실제로 차지하는 하단 위치를 계산한다.
    ///
    /// 일부 HWP/HWPX는 중첩 표 문단의 LINE_SEG.line_height에 내부 표의 실제
    /// 높이를 반영하지 않는다. 렌더링/측정은 해당 문단의 vertical_pos에 중첩 표
    /// 측정 높이를 더한 값을 셀 콘텐츠 끝점 후보로 사용한다.
    pub(crate) fn calc_nested_controls_bottom_height(
        &self,
        composed_paras: &[ComposedParagraph],
        paragraphs: &[Paragraph],
        styles: &ResolvedStyleSet,
    ) -> f64 {
        if let Some(layout) = self.sequential_nested_cell_layout(composed_paras, paragraphs, styles)
        {
            return layout.bottom;
        }
        // [#4533] `para_top + nested_h` 는 "중첩 표가 앵커 문단 아래로 흐른다"는
        // 가정이다. 앵커 줄이 셀 하단에 있고 표가 셀 상단에 절대배치되는 서식
        // 문서(기장군 20420347: para_top 740.9 + 601.8 = 1342.6 vs 선언 794.1)
        // 에서는 이 가정이 셀을 548px 부풀려 후속 문단을 쪽 밖으로 민다.
        // 호스트 **뒤에** 저장 사다리가 이어지면(뒤 문단 저장 vpos 존재) 그
        // 사다리가 흐름-표 높이까지 이미 증명하므로 사다리 끝점으로 캡한다.
        // 호스트가 마지막 문단이면 기존 휴리스틱 유지(lh 미반영 문서의 원 목적).
        let native_hwp5 = self.profile.get().hwp5_stored_pagination_layout();
        let ladder_end: f64 = if native_hwp5
            && paragraphs
                .iter()
                .all(|p| !crate::renderer::para_has_no_stored_line_segs(p))
        {
            paragraphs
                .iter()
                .flat_map(|p| p.line_segs.iter())
                .map(|s| hwpunit_to_px(s.vertical_pos.saturating_add(s.line_height), self.dpi))
                .fold(0.0f64, f64::max)
        } else {
            0.0
        };
        // 앞 문단의 흐름 중첩 표 끝. 뒤 호스트의 저장 갭이 그 표의 띠인지 가린다.
        let prior_nested_end = std::cell::Cell::new(0.0f64);
        // 저장 줄이 하나도 없는 셀은 vpos 사다리가 없어 아래 `para_top` 이 전부 0 이 된다 —
        // 뒤 문단의 중첩 표가 앞 글줄 높이를 잃고 셀 위에서 재어져 칸이 표 바닥보다
        // 낮아진다. 측정(`height_measurer` NO_LS 가산 경로: 글 합 + 중첩 표)과 같게 앞
        // 문단들의 조판 줄 높이 누적을 문단 시작점으로 쓴다.
        let unstored_para_tops: Option<Vec<f64>> = (paragraphs.len() > 1
            && paragraphs
                .iter()
                .all(crate::renderer::para_has_no_stored_line_segs))
        .then(|| {
            let count = paragraphs.len();
            let mut top = 0.0;
            composed_paras
                .iter()
                .zip(paragraphs.iter())
                .enumerate()
                .map(|(pidx, (comp, para))| {
                    let start = top;
                    let frame_paragraph = comp.paragraph_with_frame_geometry(para);
                    let para = frame_paragraph.as_ref();
                    top += self.calc_para_lines_height(
                        &comp.lines,
                        para,
                        self.profile.get().hwp3_layout()
                            && para.line_segs.is_empty()
                            && !para.text.is_empty(),
                        !para.line_segs.is_empty(),
                        pidx,
                        count,
                        styles.para_styles.get(para.para_shape_id as usize),
                        styles,
                    );
                    start
                })
                .collect()
        });
        paragraphs
            .iter()
            .enumerate()
            .map(|(pidx, p)| {
                // [#6697 후속] 문단 기준 어울림 중첩 표의 `vertOffset` 리드는 렌더
                // (`nested_y`)와 흐름 계상(`cell_units_uncached`)이 이미 싣는데, 세로
                // 정렬용 콘텐츠 높이가 그 몫을 모르면 표는 리드만큼 내려가고 콘텐츠
                // 블록은 제자리라 `valign=Center` 칸의 아래 여백만 리드만큼 줄어든다
                // (재현 문서 `valign=Center` 칸: 한/글 위/아래 여백 95/67px, rhwp
                // 123.6/37.3px — 표 자체 위치는 한/글과 일치). 흐름 계상과 **같은
                // 조건**(호스트가 칸의 마지막 문단)으로 싣는다 — 뒤 형제 문단이 있을 때
                // 그 몫을 싣지 않는 계약(59043 `□ 편익`)은 그대로다.
                let host_is_cell_last_para = pidx + 1 == paragraphs.len();
                // [#7066] 저장 줄별 그룹은 측정(`height_measurer::cell_nested_controls_bottom`)
                // 과 **같은 함수**로 낸다. 한 줄에 나란히 놓인 표는 그 줄이 합이 아니라
                // 최댓값만 차지하므로, 합산하면 정렬용 콘텐츠 높이가 칸보다 커져 여유가
                // `0` 으로 깎이고 `Center`·`Bottom` 이 상단정렬로 무너진다.
                let groups = crate::renderer::float_placement::nested_table_groups(
                    p,
                    self.profile.get().hwpx_stored_layout(),
                );
                let heights: Vec<f64> = p
                    .controls
                    .iter()
                    .map(|ctrl| {
                        if let Control::Table(t) = ctrl {
                            self.calc_nested_table_height(t, styles)
                                + if host_is_cell_last_para {
                                    para_relative_float_table_lead(t, self.dpi)
                                } else {
                                    0.0
                                }
                        } else {
                            0.0
                        }
                    })
                    .collect();
                let para_top_hu = p.line_segs.first().map_or(0, |s| s.vertical_pos);
                let stored_line_lead =
                    crate::renderer::float_placement::nested_overlay_stored_line_lead(
                        p,
                        pidx,
                        styles
                            .para_styles
                            .get(p.para_shape_id as usize)
                            .map_or(0.0, |s| s.spacing_before),
                        self.dpi,
                    );
                let mut nested_h = 0.0f64;
                for group in groups {
                    let height = crate::renderer::float_placement::nested_group_occupied_height(
                        p,
                        &group,
                        &heights,
                        stored_line_lead,
                        self.dpi,
                    );
                    let top = if let Some(line) = group.line {
                        let seg = &p.line_segs[line];
                        hwpunit_to_px(seg.vertical_pos.saturating_sub(para_top_hu), self.dpi)
                    } else {
                        0.0
                    };
                    nested_h = nested_h.max(top + height);
                }
                if nested_h <= 0.0 {
                    0.0
                } else {
                    let para_top = unstored_para_tops
                        .as_ref()
                        .and_then(|tops| tops.get(pidx).copied())
                        .unwrap_or_else(|| {
                            p.line_segs
                                .first()
                                .map(|s| hwpunit_to_px(s.vertical_pos, self.dpi))
                                .unwrap_or(0.0)
                        });
                    let candidate = para_top + nested_h;
                    // 절대배치의 직접 증거는 "표의 공간이 호스트 줄 **위**에 이미
                    // 예약됨"이다 — 직전 저장 줄 끝→호스트 vpos 갭이 표 높이만큼
                    // 벌어진다(기장군 612 vs 표 598 · 수면 작성례 563 vs 536.5 —
                    // 호스트가 셀 마지막 문단인 변형도 같은 식으로 갈린다). 흐름형
                    // (lh 미흡수 포함)은 직전 갭이 평범한 줄간격이라 배제되고,
                    // 호스트가 셀 첫 문단이면(49308 조각 셀) 직전 줄이 없어 배제된다.
                    let prev_end = crate::renderer::float_placement::nested_host_gap_start(
                        paragraphs,
                        pidx,
                        para_top,
                        prior_nested_end.get(),
                        self.dpi,
                    );
                    let gap_before = para_top - prev_end;
                    // 쪽을 넘는 거대 중첩 표는 셀 사다리가 조각-국소라 표를
                    // 기술하지 못한다(49308: nested_h 2664 vs ladder_end 122 —
                    // 캡하면 쪽수 70->69 로 한글 71쪽에서 멀어짐). 표가 사다리
                    // 안에 들어갈 때만 절대배치 캡을 허용한다.
                    let anchored_not_flowing = ladder_end > 0.0
                        && nested_h <= ladder_end
                        && prev_end.is_finite()
                        && gap_before >= nested_h * 0.85;
                    let bottom = if anchored_not_flowing {
                        candidate.min(ladder_end)
                    } else {
                        candidate
                    };
                    // [#8686] 측정(`height_measurer`)과 같은 저장 호스트 배제 띠 끝.
                    let bottom = if (self.profile.get().hwp5_stored_pagination_layout()
                        || self.profile.get().hwpx_stored_layout())
                        && !self.profile.get().session_edited()
                    {
                        let spacing_before = styles
                            .para_styles
                            .get(p.para_shape_id as usize)
                            .map_or(0.0, |s| s.spacing_before);
                        p.controls
                            .iter()
                            .enumerate()
                            .filter_map(|(ci, ctrl)| {
                                let Control::Table(nested) = ctrl else {
                                    return None;
                                };
                                if self
                                    .render_normalization
                                    .borrow()
                                    .table_text_reflowed(nested)
                                {
                                    return None;
                                }
                                crate::renderer::float_placement::stored_host_exclusion_bottom(
                                    p,
                                    &paragraphs[pidx + 1..],
                                    nested,
                                    ci,
                                    para_top - spacing_before,
                                    para_top,
                                    self.nested_table_body_height(nested, styles),
                                    self.dpi,
                                )
                            })
                            .fold(bottom, f64::max)
                    } else {
                        bottom
                    };
                    prior_nested_end.set(prior_nested_end.get().max(bottom));
                    bottom
                }
            })
            .fold(0.0f64, f64::max)
    }
}
