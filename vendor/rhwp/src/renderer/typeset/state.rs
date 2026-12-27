//! 조판 상태의 조회 입력과 확정 결과 반영 경계.
//! inline 흐름, 문단 fit의 1회성 보정 소비와 일반 전체/분할 배치 반영을 소유한다.
//! 지연 표 큐의 인출·복원과 배치 후 vpos 반영도 이 경계에서 수행한다.
//! 빈 호스트 float의 예산 조회와 항목·lane·흐름 확정도 담당한다.
//! 표 문단의 비표 개체 조회 입력과 항목·흐름 확정도 담당한다.
//! 배치 후 TAC 높이 보정의 사다리 상태와 최종 높이 확정도 담당한다.
//! 데코레이션 host 텍스트는 trim 상태를 바꾸지 않고 항목/전진량만 반영한다.
//! 장식 표의 Shape 발행과 이어받기 예약/현재 단 컷·앵커 확정도 담당한다.
//! 일반 표 배치 전 float 배타 영역 소비와 배치 후 지연 판단의 페이지 관측도 담당한다.
//! 표 소유 문단의 진입 진단·배타 영역 소비 후 너비·배치 전 흐름 관측도 담당한다.
//! 상태 데이터는 private이며 관측면에는 DerefMut을 제공하지 않는다.

use super::controls::host_wrap::StoredHostBand;
use super::controls::wrap_match::WrapBand;
use super::inline_flow::plan::InlineFlowInput;

use crate::model::paragraph::Paragraph;
use crate::renderer::inline_flow::InlineFlowPlan;
use crate::renderer::page_layout::LayoutRect;
use crate::renderer::pagination::PageItem;

impl TypesetState {
    pub(super) fn following_wrap_active(&self) -> bool {
        self.data.wrap_around_cs >= 0
    }

    pub(super) fn following_wrap_is_derived(&self) -> bool {
        self.data.wrap_around_derived_band
    }

    pub(super) fn following_wrap_layout(&self) -> &crate::renderer::page_layout::PageLayoutInfo {
        &self.data.layout
    }

    pub(super) fn following_wrap_column_width(&self) -> f64 {
        self.data
            .layout
            .column_areas
            .get(self.data.current_column as usize)
            .map(|area| area.width)
            .unwrap_or(self.data.layout.body_area.width)
    }

    /// 밴드 종료 후 호출한다. 빈 단에서는 가용 높이 진단을 실행하지 않는다.
    pub(super) fn wrap_tail_needs_advance(&self, suffix_height: f64) -> bool {
        !self.data.current_items.is_empty()
            && self.data.current_height + suffix_height > self.available_height() + 0.5
    }

    /// 저장 어울림 자격을 비운 뒤 밴드 바닥을 흐름 높이에 반영한다.
    /// 뒤따르는 fit은 종료 후의 높이/예산을 다시 조회해야 한다.
    pub(super) fn end_following_wrap(&mut self) {
        self.data.wrap_around_cs = -1;
        self.data.wrap_around_sw = -1;
        self.data.wrap_around_any_seg = false;
        self.data.wrap_around_derived_band = false;
        self.close_square_band();
    }

    /// 밴드를 닫고, 그 바닥이 다음 문단의 시작을 내렸으면 배치도 같은 시작을 쓴다.
    pub(super) fn end_following_wrap_before(&mut self, para_idx: usize) {
        let before = self.data.current_height;
        self.end_following_wrap();
        let after = self.data.current_height;
        if after > before + 0.5 {
            self.data.page_band_flow_starts.insert(para_idx, after);
        }
    }

    /// 꼬리 항목 → 높이 전진 → 사다리 dirty 순서를 보존한다. 쪽 전환은 호출자 책임이다.
    #[track_caller]
    pub(super) fn commit_wrap_tail(
        &mut self,
        para_idx: usize,
        wrap_prefix_len: usize,
        end_line: usize,
        suffix_height: f64,
        content_height: f64,
        last_line_spacing: Option<f64>,
    ) {
        self.record_paragraph_content_bottom(
            (para_idx, end_line),
            content_height,
            suffix_height,
            last_line_spacing,
        );
        let item = PageItem::PartialParagraph {
            para_index: para_idx,
            start_line: wrap_prefix_len,
            end_line,
        };
        self.note_flow_top(&item);
        self.data.current_items.push(item);
        self.trace_last_item();
        self.data.current_height += suffix_height;
    }

    /// 저장 끝점으로 밴드를 먼저 늘린 뒤 표의 첫 조각 소유 단에 기록한다.
    pub(super) fn commit_wrap_absorption(
        &mut self,
        absorption: super::controls::wrap_absorption::WrapAbsorption,
    ) {
        if let Some(source_offset_px) = absorption.source_offset_px {
            self.extend_square_band_to_source_bottom(source_offset_px);
        }
        self.record_wrap_around_para(absorption.paragraph);
    }

    /// Square 표 옆으로 흐른 문단이 표보다 아래까지 이어지면, 그 저장 좌표의 마지막
    /// 줄까지 배제 밴드를 확장한다. 표 자체만 예약하면 전폭 복귀 뒤의 fit 경로가 그
    /// 텍스트 높이를 잃어 뒤쪽 본문을 과도하게 같은 쪽에 배치한다.
    fn extend_square_band_to_source_bottom(&mut self, source_offset_px: f64) {
        if source_offset_px <= 0.0 {
            return;
        }
        if let Some(top) = self.data.square_band_top {
            self.data.square_band_bottom = self.data.square_band_bottom.max(top + source_offset_px);
            let pen = top + source_offset_px;
            self.data.square_band_source_pen = Some(
                self.data
                    .square_band_source_pen
                    .map_or(pen, |current| current.max(pen)),
            );
        }
    }

    /// [Task #1745] 흡수된 어울림 문단 기록 — 다쪽 분할 표는 첫 fragment column 에 소급.
    ///
    /// 한글은 어울림 문단을 anchor 표의 시작 쪽(첫 fragment) 옆 wrap 띠에 배치한다.
    /// RowBreak 분할 표는 흡수 시점에 첫 fragment column 이 이미 flush 되어 있으므로,
    /// 현재 column 에 anchor 의 첫 fragment(비연속 PartialTable/Table)가 없으면
    /// `pages` 에서 찾아 그 column 의 wrap_around_paras 에 push 한다.
    fn record_wrap_around_para(&mut self, wrap_para: crate::renderer::pagination::WrapAroundPara) {
        let anchor = wrap_para.table_para_index;
        let is_first_fragment = |it: &PageItem| match it {
            PageItem::Table { para_index, .. } => *para_index == anchor,
            PageItem::PartialTable {
                para_index,
                is_continuation,
                ..
            } => *para_index == anchor && !*is_continuation,
            _ => false,
        };
        if !self.data.current_items.iter().any(is_first_fragment) {
            for page in self.data.pages.iter_mut() {
                for col in page.column_contents.iter_mut() {
                    if col.items.iter().any(is_first_fragment) {
                        col.wrap_around_paras.push(wrap_para);
                        return;
                    }
                }
            }
        }
        self.data.current_column_wrap_around_paras.push(wrap_para);
    }

    /// 열린 Square 배제 밴드 안에서 다음 본문이 시작할 흐름 펜.
    /// 흡수한 옆 문단의 끝과 현재 흐름 중 아래쪽이며, 표 바닥에 닿으면 밴드 밖이다.
    pub(super) fn square_band_lane_pen(&self) -> Option<f64> {
        self.data.square_band_top?;
        let pen = self
            .data
            .square_band_source_pen
            .map_or(self.data.current_height, |pen| {
                pen.max(self.data.current_height)
            });
        (pen + 0.5 < self.data.square_band_bottom).then_some(pen)
    }

    /// 밴드 안 차선의 펜에서 문단을 시작한다. 배치도 같은 시작을 소비한다.
    pub(super) fn start_paragraph_at_band_pen(&mut self, para_idx: usize, pen: f64) {
        self.data.current_height = pen;
        self.data.page_band_flow_starts.insert(para_idx, pen);
    }

    /// 활성 여부를 확인한 후, 상태 변경 없는 매칭 구간에서만 사용하는 관측값.
    pub(super) fn following_wrap_band(&self) -> WrapBand {
        WrapBand {
            cs: self.data.wrap_around_cs,
            sw: self.data.wrap_around_sw,
            anchor_para: self.data.wrap_around_table_para,
            any_seg: self.data.wrap_around_any_seg,
        }
    }

    pub(super) fn register_following_wrap_anchor(
        &mut self,
        para_idx: usize,
        anchor: crate::renderer::pagination::WrapAnchorRef,
    ) {
        self.data
            .current_column_wrap_anchors
            .insert(para_idx, anchor);
    }

    pub(super) fn host_wrap_column_width_hu(&self) -> i32 {
        self.data.layout.column_width_hu()
    }

    pub(super) fn host_wrap_needs_derived_lane(&self) -> bool {
        self.data.wrap_around_cs < 0
    }

    pub(super) fn arm_stored_host_wrap(&mut self, para_idx: usize, band: StoredHostBand) {
        self.data.wrap_around_cs = band.anchor_cs;
        self.data.wrap_around_sw = band.anchor_sw;
        self.data.wrap_around_table_para = para_idx;
        self.data.wrap_around_any_seg = true;
        self.data.wrap_around_derived_band = false;
    }

    pub(super) fn register_host_wrap_anchor(
        &mut self,
        para_idx: usize,
        anchor: crate::renderer::pagination::WrapAnchorRef,
    ) {
        self.data
            .current_column_wrap_anchors
            .insert(para_idx, anchor);
    }

    pub(super) fn arm_derived_host_wrap(&mut self, para_idx: usize, lane: i32) {
        self.data.wrap_around_cs = 0;
        self.data.wrap_around_sw = lane;
        self.data.wrap_around_table_para = para_idx;
        self.data.wrap_around_any_seg = false;
        self.data.wrap_around_derived_band = true;
    }

    /// 기존 배타 영역을 소비한 뒤 그 시점의 가용 단 너비를 반환한다.
    pub(super) fn prepare_table_paragraph_column(
        &mut self,
        para_index: usize,
        absorbed_spacing_before: f64,
        anchor_line_height: f64,
    ) -> f64 {
        let before = self.data.current_height;
        self.apply_visible_float_exclusions_absorbing(0.0, absorbed_spacing_before, None);
        // [hwpx-cowork] 2026-12-22 ups093: 앞 문단의 쪽·종이 기준 자리차지 띠는 표 문단의 앵커 줄도 민다(기록과 줄 상자 겹침은 줄의 주인을 가리지
        // 않는다). 종전에는 글 문단만 피해 표가 그림 띠 위에 놓이고 뒤가 모두 당겨졌다. 한/글 2022 실측 제주 관광교육 계획
        // 문단 720·831·840: 앵커 줄 = 띠 아래끝(31482·31847·27030). 이 문단 자신의 띠(고정 칸 자식)는 첫 조각을 밀지 않는다.
        self.push_table_anchor_below_page_bands(para_index, anchor_line_height);
        // [hwpx-cowork] 2026-11-26 R8fix: 줄 고리 계획이 놓은 앞 문단 자리차지 표의 띠(`register_planned_own_table`)가 이 문단의 앵커
        // 줄을 띠 아래로 밀었으면 그 시작을 배치에도 넘긴다 — 쪽·종이 띠와 같은 계약(`page_band_flow_starts`, 그리기가
        //
        // 앵커 줄 63280, 표 B 다음 쪽 0).
        let after = self.data.current_height;
        if after > before + 0.5
            && self.data.visible_float_exclusions.iter().any(|zone| {
                (zone.bottom - after).abs() <= 0.5 && self.data.inline_flow_plans.contains_key(&zone.para_index)
            })
        {
            self.data.page_band_flow_starts.insert(para_index, after);
        }
        self.data
            .layout
            .column_areas
            .get(self.data.current_column as usize)
            .map(|a| a.width)
            .unwrap_or(self.data.layout.body_area.width)
    }

    /// [hwpx-cowork] 2026-12-22 ups093: `prepare_table_paragraph_column` 의 쪽·종이 기준 띠 몫 — 글 문단의
    /// `apply_visible_float_exclusions_absorbing` 과 같은 걸림 판정(앵커 줄 상자)과 같은 시작 기록을 쓴다.
    fn push_table_anchor_below_page_bands(&mut self, para_index: usize, anchor_line_height: f64) {
        let start = self.data.current_height;
        let mut top = start;
        for zone in &self.data.page_anchored_bands {
            if zone.para_index < para_index
                && top < zone.bottom - 0.5
                && top + anchor_line_height.max(0.5) > zone.top + 0.5
            {
                top = zone.bottom;
            }
        }
        if top > start + 0.5 {
            self.data.current_height = top;
            self.data.page_band_flow_starts.insert(para_index, top);
        }
    }

    pub(super) fn has_fragment_queued_table_footnotes(
        &self,
        para_idx: usize,
        ctrl_idx: usize,
    ) -> bool {
        self.data
            .fragment_queued_table_footnotes
            .contains(&(para_idx, ctrl_idx))
    }

    /// hide_empty_line 경로에 진입했을 때만 페이지별 횟수를 초기화한다.
    pub(super) fn begin_empty_paragraph_page(&mut self) {
        // [hwpx-cowork] 2026-12-27 '빈 줄 감추기'의 둘까지는 단마다 센다(한/글 2022 시험지 `h1_cols`: 두 단의 끝에 빈 줄 둘씩이면 넷 다 감춘다). 쪽마다 세면 첫 단에서 둘을 감춘 뒤 둘째 단의 빈 줄이 다음 쪽을 열었다(공개 문서
        // `issue7826` 문단 48·49: 9 → 10쪽). 떠 있는 종류를 켠 문서만.
        let current_page_idx = (self.data.pages.len(), self.data.current_column);
        if current_page_idx != self.data.hidden_empty_page_idx {
            self.data.hidden_empty_lines = 0;
            self.data.hidden_empty_page_idx = current_page_idx;
        }
    }

    /// [hwpx-cowork] 2026-12-27 '빈 줄 감추기'는 글자가 하나도 없는 문단만 감춘다 — 빈칸만 든 문단은 글이다(한/글 2022 기록: 공개 문서 117개에서 쪽 끝에 감춰진 문단 309개가 모두 글자 없음,
    /// 빈칸만 든 것 0). 저장 자리를 따르는 문서는 종전 그대로다.
    pub(super) fn keeps_blank_text(&self, para: &Paragraph) -> bool {
        para.text.chars().any(|c| !c.is_control())
    }

    /// [hwpx-cowork] 2026-12-26 '빈 줄 감추기'를 켠 구역에서, 이 단에 안 드는 이 빈 문단을 높이 없이 이 쪽에 두는가 — 한 쪽에 둘까지다(`paragraph/empty.rs hide_overflowing_empty` 와 같은 규칙).
    pub(super) fn hides_overflowing_empty_line(&mut self, para: &Paragraph) -> bool {
        if !self.data.hide_empty_line || !para.controls.is_empty() || self.keeps_blank_text(para) || para.text.chars().any(|c| !c.is_control() && !c.is_whitespace()) {
            return false;
        }
        self.begin_empty_paragraph_page();
        !self.data.current_items.is_empty() && self.data.hidden_empty_lines < 2
    }

pub(super) fn hide_empty_paragraph_with_storage<S: crate::storage::Storage>(
        &mut self,
        para_idx: usize,
        storage: &S,
    ) -> Result<(), S::Error> {
        storage.insert_set(&mut self.data.hidden_empty_paras, para_idx)?;

        Ok(())
    }

    pub(super) fn commit_counted_hidden_paragraph_with_storage<S: crate::storage::Storage>(
        &mut self,
        para_idx: usize,
        storage: &S,
    ) -> Result<(), S::Error> {
        self.data.hidden_empty_lines += 1;
        storage.insert_set(&mut self.data.hidden_empty_paras, para_idx)?;
        // height=0 으로 page 진행 — fit 분기에서 추가 처리하지 않음
        self.note_flow_top(&PageItem::FullParagraph { para_index: para_idx });
        storage.push(
            &mut self.data.current_items,
            PageItem::FullParagraph {
                para_index: para_idx,
            },
        )?;
        self.trace_last_item();

        Ok(())
    }

    /// 통째로 놓은 문단의 높이만큼 흐름이 나아간다.
    pub(super) fn advance_past_paragraph(&mut self, height: f64) {
        self.data.current_height += height;
    }
    /// 문단 조각을 이 단에 놓는다. `end` = 이 조각 뒤에 이어질 줄.
    #[track_caller]
    pub(super) fn commit_paragraph_fragment_with_storage<S: crate::storage::Storage>(
        &mut self,
        para_index: usize,
        end: usize,
        fragment: super::paragraph::ParagraphFragment,
        storage: &S,
    ) -> Result<(), S::Error> {
        self.record_paragraph_content_bottom_with_storage(
            (para_index, end),
            fragment.content_height,
            fragment.height,
            fragment.last_line_spacing,
            storage,
        )?;
        self.append_item_with_storage(fragment.item, storage)?;
        self.data.current_height += fragment.height;
        Ok(())
    }

    pub(super) fn inline_flow_column(&self) -> LayoutRect {
        self.column_frame(self.data.current_column)
    }

    /// 지금 영역의 `index` 번째 단.
    pub(super) fn column_frame(&self, index: u16) -> LayoutRect {
        let layout = self
            .data
            .current_zone_layout
            .as_ref()
            .unwrap_or(&self.data.layout);
        let mut column = layout
            .column_areas
            .get(index as usize)
            .copied()
            .unwrap_or(layout.body_area);
        column.y += self.data.current_zone_y_offset;
        column.height = (column.height - self.data.current_zone_y_offset).max(0.0);
        column
    }

    /// [hwpx-cowork] 2026-12-27 지금 놓는 개체가 기대는 (쪽, 종이). 미주 안에서는 둘 다 이 단의 첫 미주부터 본문 아래끝까지, 가로는 본문 폭이다(한/글 2022 조판 회귀 A 미주 120:
    /// 종이 왼쪽 = 본문 왼쪽, 쪽·종이 위 = 첫 미주 줄, 가운데 = 그 틀의 가운데, 아래 = 본문 아래끝).
    pub(in crate::renderer::typeset) fn object_sheets(&self) -> (crate::renderer::page_layout::LayoutRect, crate::renderer::page_layout::LayoutRect) {
        use crate::renderer::page_layout::LayoutRect;
        let layout = &self.data.layout;
        let body = layout.body_area;
        let Some((at, start)) = self.data.endnote_top else {
            return (body, LayoutRect { x: 0.0, y: 0.0, width: layout.page_width, height: layout.page_height });
        };
        let here = at == (self.data.pages.len(), self.data.current_column);
        let top = self.inline_flow_column().y + if here { start } else { 0.0 };
        let own = LayoutRect { y: top, height: (body.y + body.height - top).max(0.0), ..body };
        (own, own)
    }

    /// 지금 흐름부터 미주다.
    pub(in crate::renderer::typeset) fn start_endnote_area(&mut self) {
        self.data.endnote_top = Some(((self.data.pages.len(), self.data.current_column), self.data.current_height));
    }

    pub(super) fn inline_flow_input(&self, start: f64, preceding: bool) -> InlineFlowInput<'_> {
        InlineFlowInput {
            column: self.inline_flow_column(),
            sheets: self.object_sheets(),
            start,
            exclusions: preceding.then_some(&self.data.placement_list),
            visible_float_exclusions: preceding.then_some(&self.data.visible_float_exclusions),
            page_bands: preceding.then_some(&self.data.page_anchored_bands),
            reflow_stored_text: false,
            line_grid: 0,
            stored_float_host: false,
            left_behind: Vec::new(),
            empty_anchor_host: false,
            host_text_only: false,
            any_head: false,
            // [hwpx-cowork] 2026-11-30: 한계 늘림 몫의 원료(쪽 배치의 꼬리말 영역 — `object_limit_extension_px`).
            footer_area_height: self.data.layout.footer_area.height,
            taken_below: if preceding { (self.inline_flow_column().height - self.object_height()).max(0.0) } else { 0.0 },
        }
    }

    pub(super) fn commit_inline_flow_with_storage<S: crate::storage::Storage>(
        &mut self,
        para_index: usize,
        para: &Paragraph,
        plan: InlineFlowPlan,
        storage: &S,
    ) -> Result<(), S::Error> {
        for item in &plan.floating_shapes {
            if let Some(exclusion) = &item.exclusion {
                let exclusion = crate::storage::try_clone(exclusion, storage)?;
                // [hwpx-cowork] R4A P1: 계획이 확정한 도형의 자리를 쪽 배치 목록에 끼운다(겹침 피하기는 계획 밖 — 기존 자리).
                if let Some(common) = para
                    .controls
                    .get(item.control)
                    .and_then(crate::renderer::page_placement_list::control_common)
                {
                    self.data.placement_list.place_with_storage(
                        para_index,
                        item.control,
                        common,
                        exclusion,
                        false,
                        false,
                        storage,
                    )?;
                }
            }
            storage.insert_map(
                &mut self.data.paragraph_float_placements,
                (para_index, item.control),
                item.placement,
            )?;
            self.note_flow_top(&PageItem::Shape { para_index, control_index: item.control });
            storage.push(
                &mut self.data.current_items,
                PageItem::Shape {
                    para_index,
                    control_index: item.control,
                },
            )?;
        }
        self.note_flow_top(&PageItem::FullParagraph { para_index });
        storage.push(
            &mut self.data.current_items,
            PageItem::FullParagraph { para_index },
        )?;
        self.data.current_height = plan.end;
        self.data.inline_box_flow_bottom = self.data.inline_box_flow_bottom.max(plan.end);
        storage.insert_map(&mut self.data.inline_flow_plans, para_index, plan)?;

        Ok(())
    }

    /// [hwpx-cowork] 2026-12-01 K9e 줄 범위: 줄 고리가 두 단에 나눈 계획의 이 단 몫을 확정한다 — 쪽 항목은 줄 범위
    /// (`PartialParagraph`), 계획은 이 단 기록(`inline_flow_plans` — 그리기가 `line_range` 의 줄만 그림), 흐름은 그 몫의 끝.
    /// 글 계획만(개체·도형 없는 계획 — 부르는 쪽이 가름).
    pub(super) fn commit_inline_flow_rows_with_storage<S: crate::storage::Storage>(
        &mut self,
        para_index: usize,
        _para: &Paragraph,
        plan: InlineFlowPlan,
        start_line: usize,
        end_line: usize,
        storage: &S,
    ) -> Result<(), S::Error> {
        self.note_flow_top(&PageItem::PartialParagraph { para_index, start_line, end_line });
        storage.push(
            &mut self.data.current_items,
            PageItem::PartialParagraph { para_index, start_line, end_line },
        )?;
        self.data.current_height = plan.end;
        self.data.inline_box_flow_bottom = self.data.inline_box_flow_bottom.max(plan.end);
        storage.insert_map(&mut self.data.inline_flow_plans, para_index, plan)?;
        Ok(())
    }

}

mod commands;
mod computed_float_line;
mod data;
pub(super) mod band_fill;
pub(super) mod finalize;
mod footnote_frames;
mod notes;
mod object_records;
pub(super) use notes::ColumnNoteFit;
pub(super) use notes::note_list_accepts;
mod paragraph_fragment;
pub(super) mod record_notes;
pub(super) mod record_queue;
mod frames_behind; // [hwpx-cowork] 2026-12-27
mod saved_sides;
mod transition;
mod whole_float_successor;
// [hwpx-cowork] 2026-11-26: 흐름 관계 판정·다시 조판 기록(구역 고리·문단 흐름이 쓴다).
pub(super) use data::{PageBandRecord, PageBandVerdict, ReflowSnapshotPages};

#[derive(Clone, serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub(super) struct TypesetState {
    data: Revised<data::StateView>,
}

impl std::ops::Deref for TypesetState {
    type Target = data::StateView;
    fn deref(&self) -> &Self::Target {
        &self.data
    }
}

impl TypesetState {
    /// [hwpx-cowork] 2026-11-20 끝 조각 간격·문단 원점처럼 뒤 문단을 보고 확정할 보류가 남았는가(체크포인트 판정용).
    pub(in crate::renderer::typeset) fn has_pending_origin_or_terminal_gap(&self) -> bool {
        self.data.pending_table_terminal_gap.is_some()
            || self.data.page_start_pile_picture.is_some()
    }

}

/// 쓰기 접근마다 프로세스 전역에서 새 세대를 받는 값.
///
/// 상태의 쓰기는 모두 `DerefMut`를 거치므로 세대가 같은 두 시점의 내용은 같다.
/// 복제본도 다음 쓰기에서 다른 세대를 받으므로 서로의 세대와 겹치지 않는다.
#[derive(Clone)]
struct Revised<T> {
    value: T,
    revision: u64,
}

static NEXT_STATE_REVISION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

fn next_state_revision() -> u64 {
    NEXT_STATE_REVISION.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
}

impl<T> Revised<T> {
    fn new(value: T) -> Self {
        Self {
            value,
            revision: next_state_revision(),
        }
    }
}

// [hwpx-cowork] 2026-12-22 조판 묶음: 세대 번호는 받은 엔진이 새로 매긴다.
impl<T: serde::Serialize> serde::Serialize for Revised<T> {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.value.serialize(serializer)
    }
}

impl<'de, T: serde::Deserialize<'de>> serde::Deserialize<'de> for Revised<T> {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        T::deserialize(deserializer).map(Self::new)
    }
}

impl<T> std::ops::Deref for Revised<T> {
    type Target = T;
    fn deref(&self) -> &T {
        &self.value
    }
}

impl<T> std::ops::DerefMut for Revised<T> {
    fn deref_mut(&mut self) -> &mut T {
        self.revision = next_state_revision();
        &mut self.value
    }
}
