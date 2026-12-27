//! 계산 빈 호스트의 표와 다음 글줄이 실제 점유하는 상자로 흐름을 결정한다.

use super::TypesetState;
use crate::model::paragraph::Paragraph;
use crate::renderer::float_placement::FloatPushedFirstLine;
use crate::renderer::typeset::paragraph::metrics::FormattedParagraph;

impl TypesetState {
    pub(in crate::renderer::typeset) fn resolve_computed_float_first_line(
        &mut self,
        para_index: usize,
        fmt: &FormattedParagraph,
        dpi: f64,
    ) {
        let height = fmt
            .line_heights
            .first()
            .copied()
            .unwrap_or(fmt.height_for_fit);
        if !height.is_finite() || height <= 0.0 {
            return;
        }
        let start = self.data.current_height + fmt.spacing_before;
        let mut line_top = start;
        let mut handled = false;
        let listed = self.listed_bands(para_index, dpi);
        // 앞 간격은 글줄의 잉크 상자가 아니다. 자연 줄 원점을 먼저 정하고,
        // 그 상자만 표와 겹칠 때 옮긴다. 표 위에 들어가는 줄은 그대로 둔다.
        // 여러 밴드가 순서 없이 등록돼도 앞 밴드로 이동한 결과를 다시 확인한다.
        loop {
            let previous = line_top;
            for zone in &self.data.visible_float_exclusions {
                if zone.para_index >= para_index || !zone.computed_first_line {
                    continue;
                }
                handled = true;
                if let Some(after_clear) = zone.picture_before_after_clear {
                    // [hwpx-cowork]. 같은 1HU 경계를 측정과 그림 배치에 쓴다.
                    let before = if after_clear { fmt.spacing_before } else { 0.0 };
                    let start = line_top - before;
                    let hu = |px: f64| (px * crate::renderer::HWPUNIT_PER_INCH / dpi).round() as i32;
                    if hu(start) < hu(zone.bottom) && hu(start + height) > hu(zone.top) {
                        line_top = zone.bottom + before;
                    }
                } else if line_top < zone.bottom && line_top + height > zone.top {
                    line_top = zone.bottom;
                }
            }
            for &(top, bottom) in &listed {
                if line_top < bottom && line_top + height > top {
                    line_top = bottom;
                }
            }
            if line_top == previous {
                break;
            }
        }
        if handled || line_top > start + 0.5 {
            let origin = line_top - fmt.spacing_before;
            self.data.current_height = origin;
            self.data.float_pushed_line_spacings.insert(
                para_index,
                FloatPushedFirstLine {
                    origin: Some(origin),
                    spacing_before: fmt.spacing_before,
                },
            );
        }
    }

    /// [hwpx-cowork] 2026-12-27 앞 문단의 자리차지 개체가 이 단에서 줄을 막는 띠(단 위끝에서 px). 줄은 쪽 배치 목록 전체를 피한다. 줄 계획이 놓은 그림의 띠는
    /// 목록에만 있어, 계획을 못 짓는 문단(수식이 든 글 따위)이 그 그림 위에 겹쳤다(공개 문서 실전 통합 2024 미주 12: 빈 앵커 + 그림 11,694 뒤의 수식 문단 — 한/글은 그림 아래끝).
    fn listed_bands(&self, para_index: usize, dpi: f64) -> Vec<(f64, f64)> {
        let column = self.inline_flow_column();
        let hu = |px: f64| crate::renderer::px_to_hwpunit(px, dpi);
        // 띠는 이 단과 가로로 겹칠 때만(다단의 다른 단 개체 띠는 이 줄을 막지 않는다).
        let across = hu(column.x)..hu(column.x + column.width);
        let to_column = |y: i32| crate::renderer::hwpunit_to_px(y, dpi) - column.y;
        let entries = self.data.placement_list.entries().iter();
        entries
            .filter(|entry| entry.para_index < para_index && entry.wrap == crate::renderer::page_placement_list::PlacedWrap::TopAndBottom)
            .filter_map(|entry| {
                let line = entry.line.as_ref().filter(|line| line.horizontal.start < across.end && across.start < line.horizontal.end)?;
                let end = entry.object_box.map_or(line.vertical.end, |own| line.vertical.start.saturating_add(own.height));
                Some((to_column(line.vertical.start), to_column(end)))
            })
            .collect()
    }

    /// [hwpx-cowork] 2026-11-26 R8fix-2: 계획 밖 표 문단(저장 줄 없는 빈 앵커 + 표)의 앵커 줄도 앞 계산 빈 호스트가 남긴 띠
    /// (`computed_first_line` — 글 문단은 `resolve_computed_float_first_line` 이 소비)에 걸리면 띠 아래로 간다(쪽 배치
    /// 목록의 앞 개체 띠). 표 문단 길의 `apply_visible_float_exclusions` 는 그 띠를 건너뛰어(계산 호스트의 첫 줄 계약) 앵커 줄이 앞
    /// 문단 앵커 줄 바로 뒤에 남고 뒤 표가 앞 표 위에 겹쳤다. 민 시작은 배치에도 넘긴다(`page_band_flow_starts`).
    /// 한/글 2022 값 r8fix ob-empty-empty: 빈 앵커 + 표 A(오프셋 1300, 3280..11280) 뒤 빈 앵커 줄 11280·표 B 12580·뒤 글 16580.
    pub(in crate::renderer::typeset) fn push_empty_anchor_line_below_computed_bands(
        &mut self,
        para_index: usize,
        para: &Paragraph,
        fmt: &FormattedParagraph,
    ) {
        // 저장 줄 있는 빈 앵커도 같다 — 계산 빈 호스트 띠는 저장 줄 빈 앵커 + 오프셋 표(`resolve_stored_offset_host`)도 남긴다.
        // [hwpx-cowork] 2026-11-27 개체 조각 2a G2: 여기서는 공백뿐 문단도 '빈 앵커'로 본다 — 입구 판정(공백 = 글, e4topbottom 한/글 기준값)과
        // 갈리는 옛 판정이다. 경계 — 제거 조건 = 줄 조각 2-b(빈 앵커 한 판정 `line_pieces::empty_anchor_line_stays` 로 합침).
        if !para.text.trim().is_empty() {
            return;
        }
        let height = fmt.line_heights.first().copied().unwrap_or(fmt.height_for_fit);
        if !height.is_finite() || height <= 0.0 {
            return;
        }
        let start = self.data.current_height + fmt.spacing_before;
        let mut line_top = start;
        // [hwpx-cowork] 2026-12-02 개체 속성 감사: 앞 문단 자리차지 개체가 쪽 배치 목록에 남긴 줄 띠(기록과 줄 상자 겹침 — 줄 짓기 계획이 놓은 빈
        // 앵커 개체 등, `object_records` 의 `set_line`)도 이 빈 앵커 줄이 피한다 — 줄 자리·가로 조각 깎기는 목록 전체로 앵커 줄을 짓고 그 줄에
        // 개체를 놓는다(단 하나 채우기 → 차수별 개체 놓기). 한/글 2022 실측(objprops num-textbox-shape-eq: 빈 앵커 자리차지 글상자 216.4..336.5px 다음
        // 표 문단 — 표 336px 에서 시작, 종전 엔진은 띠를 안 보고 242.6px 에 겹쳐 놓음 −93.5px). 글 문단은 계획이 같은 띠를 이미 읽는다.
        let dpi = self.data.layout.dpi;
        let listed = self.listed_bands(para_index, dpi);
        loop {
            let previous = line_top;
            for zone in &self.data.visible_float_exclusions {
                if zone.para_index < para_index
                    && zone.computed_first_line
                    && zone.picture_before_after_clear.is_none()
                    && line_top < zone.bottom
                    && line_top + height > zone.top
                {
                    line_top = zone.bottom;
                }
            }
            for &(top, bottom) in &listed {
                if line_top < bottom && line_top + height > top {
                    line_top = bottom;
                }
            }
            if line_top == previous {
                break;
            }
        }
        // [hwpx-cowork] 2026-12-22 ups093: 앞 쪽에서 이어진 자리차지 표의 끝 조각 바로 뒤 빈 앵커 줄은 띠 아래끝에 놓이고 앞 간격은 띠에 묻힌다.
        // 이 문단 표의 세로 기준은 '줄 위끝 − 앞 간격'이므로 표 위끝 = 띠 끝 + max(세로 오프셋 − 앞 간격, 0) + 바깥 위 여백이다.
        // 한/글 2022 줄 기록 19건(앞 표 통째 17·나뉜 표 2) 모두 이 값이다(issue8732 문단 826: 띠 끝 17616 − 1000 + 1089 + 283 = 17988).
        // 오프셋이 앞 간격보다 작으면 표가 앞 띠 위로 올라가지 않게 묻히는 몫을 오프셋까지로 둔다.
        // 새 길로 놓은 표의 흐름 끝에는 그 몫이 이미 빠져 있다(`place_record_paragraph`).
        let follows_split_table = !para.controls.is_empty()
            && self.follows_record_table().is_none()
            && matches!(
                self.data.current_items.last(),
                Some(crate::renderer::pagination::PageItem::PartialTable { para_index: owner, is_continuation: true, .. })
                    if owner.checked_add(1) == Some(para_index)
            );
        if follows_split_table && fmt.spacing_before > 0.5 && line_top <= start + 0.5 {
            let mut floats = para.controls.iter().filter_map(|control| match control {
                crate::model::control::Control::Table(table)
                    if crate::renderer::float_placement::is_para_topbottom_float(&table.common) =>
                {
                    Some(crate::renderer::float_placement::signed_hwpunit(table.common.vertical_offset))
                }
                _ => None,
            });
            if let (Some(offset), None) = (floats.next(), floats.next()) {
                let absorbed = fmt
                    .spacing_before
                    .min(crate::renderer::hwpunit_to_px(offset.max(0), dpi));
                if absorbed > 0.5 {
                    let origin = (self.data.current_height - absorbed).max(0.0);
                    self.align_flow_to(origin);
                    self.data.page_band_flow_starts.insert(para_index, origin);
                }
            }
            return;
        }
        if line_top > start + 0.5 {
            let origin = line_top - fmt.spacing_before;
            self.align_flow_to(origin);
            self.data.page_band_flow_starts.insert(para_index, origin);
        }
    }
}
