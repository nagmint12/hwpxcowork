//! 수식의 내용 폭과 좌우 바깥 여백을 분리해 같은 점유 폭을 공유한다.

use crate::model::control::Equation;
use crate::model::shape::CaptionDirection;

#[derive(Clone, Copy)]
pub(crate) struct InlineEquationHorizontalMetrics {
    pub content_width_hwp: i32,
    pub margin_left_hwp: i32,
    pub margin_right_hwp: i32,
    /// [hwpx-cowork] 2026-12-28 왼쪽·오른쪽 캡션의 폭 + 간격(한/글 2022 시험지 `x11_rel` 왼캡션·오른캡션: 수식 또는 뒤 글이 그만큼 오른쪽이다).
    pub caption_left_hwp: i32,
    pub caption_right_hwp: i32,
}

impl InlineEquationHorizontalMetrics {
    pub fn occupied_width_hwp(self) -> i32 {
        self.content_width_hwp
            .saturating_add(self.margin_left_hwp)
            .saturating_add(self.margin_right_hwp)
            .saturating_add(self.caption_left_hwp)
            .saturating_add(self.caption_right_hwp)
    }

    pub fn content_origin_x(self, flow_origin_x: f64, dpi: f64) -> f64 {
        flow_origin_x + crate::renderer::hwpunit_to_px(self.margin_left_hwp + self.caption_left_hwp, dpi)
    }

    /// [hwpx-cowork] 2026-12-28 줄이 준 폭 `seat`(px) 안에서 수식의 왼쪽 끝. 줄 단위 수식은 그 폭의 가운데다.
    pub fn origin_in_seat(self, equation: &Equation, flow_origin_x: f64, seat: f64, dpi: f64) -> f64 {
        if equation.takes_whole_line() {
            return flow_origin_x + (seat - crate::renderer::hwpunit_to_px(self.content_width_hwp, dpi)).max(0.0) / 2.0;
        }
        self.content_origin_x(flow_origin_x, dpi)
    }
}

pub(crate) fn horizontal_metrics(equation: &Equation) -> InlineEquationHorizontalMetrics {
    let margin = &equation.common.margin;
    let beside = |side| {
        let caption = equation.caption.as_ref().filter(|caption| equation.common.treat_as_char && caption.direction == side);
        crate::renderer::composer::tac_caption_extra_width_hu(caption)
    };
    InlineEquationHorizontalMetrics {
        content_width_hwp: super::flow_width_hwp(equation) as i32,
        margin_left_hwp: if equation.common.treat_as_char {
            i32::from(margin.left)
        } else {
            0
        },
        margin_right_hwp: if equation.common.treat_as_char {
            i32::from(margin.right)
        } else {
            0
        },
        caption_left_hwp: beside(CaptionDirection::Left),
        caption_right_hwp: beside(CaptionDirection::Right),
    }
}
