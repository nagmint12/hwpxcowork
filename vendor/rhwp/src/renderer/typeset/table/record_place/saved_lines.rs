//! [hwpx-cowork] 2026-12-25 저장된 줄로 보는 물음: 쪽·종이 기준 표가 파일을 저장할 때 이 쪽에 있었는가.
//!
//! 한/글은 쪽을 다시 조판할지를 표를 놓기 **전** 앵커 줄의 자리로 묻는데, 파일의 줄은 다시 조판한 **뒤**의 자리라 앵커가 더 아래에 있다. 표를 놓기 전의 자리는
//! 표가 앞 글을 내린 만큼을 빼야 나온다.
//!
//! 판정은 하나다. 이 쪽의 줄을 앞 줄에 이어 하나씩 세우며, 그 자리를 이미 놓인 개체만으로 깎은 결과와 이 표까지 넣어 깎은 결과를 줄 짓기와 같은 셈(`LayoutFrame::carve`,
//! 줄 조각 깎기)으로 낸다. 둘이 처음 갈리는 줄에서 저장 줄이 앞의 것과 같으면 표는 이 쪽에 없었고, 아니면 있었다. 줄 사이의 틈·표 옆의 좁은 줄·폭이 모자라 건너뛴
//! 어울림·글자처럼 개체가 든 줄·다른 개체의 띠가 모두 이 한 물음에 든다.
use crate::renderer::layout_frame::FrameExclusion;
use crate::renderer::typeset::TypesetState;

impl TypesetState {
    /// 이 단에 이미 놓여 문단 `para_idx` 의 줄을 막는 것 모두(쪽 절대 HU).
    pub(super) fn placed_exclusions(&self, para_idx: usize) -> Vec<FrameExclusion> {
        let column = self.inline_flow_column();
        let mut out: Vec<FrameExclusion> = self.placement_list.line_exclusions().collect();
        out.extend(self.saved_side_exclusions());
        let hu = |px: f64| crate::renderer::px_to_hwpunit(px, self.layout.dpi);
        let across = hu(column.x)..hu(column.x + column.width);
        let zones = self.visible_float_exclusions.iter().filter(|zone| zone.para_index != para_idx && !self.is_free_record_host(zone.para_index));
        for zone in zones.chain(&self.page_anchored_bands) {
            out.push(FrameExclusion {
                more: false,
                horizontal: across.clone(),
                vertical: hu(column.y + zone.top)..hu(column.y + zone.bottom),
                policy: crate::renderer::layout_frame::FrameExclusionPolicy::BothSides,
            });
        }
        out
    }
}

