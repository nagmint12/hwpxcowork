//! 그림 앵커 조회는 원본 번호와 문자 축을 보존하는 전폭 채움이다.

use crate::model::{control::Control, paragraph::Paragraph};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum FramePurpose {
    Body,
    PictureAnchor,
    /// [hwpx-cowork] X1: 글상자 격자 혼합 줄의 개체를 원시 슬롯으로 채운다.
    TextboxGrid,
    /// [hwpx-cowork] 2026-11-26 R4P2: 자기 떠 있는 개체가 있는 글 문단(`inline_flow::supports_float_host`) — 본문과 같은
    /// 채움이고 받는 문단만 다르다(떠 있는 개체는 글자 토큰이 없고 줄 조각 배제로만 줄을 막는다).
    FloatHost,
    /// [hwpx-cowork] 2026-12-25 새 길로 놓은 표가 있는 단의 글줄(`build_line::fill_record_rows`) — 받는 문단을 부르는 쪽이 이미 가렸다.
    RecordRows,
}

/// 선두 Endnote의 표시 prefix만 별도 점유로 전달한다.
/// 중간 번호나 다른 nested flow의 소유를 이 조회로 가져오지 않는다.
pub(super) fn admits(paragraph: &Paragraph) -> bool {
    if paragraph.text.is_empty() {
        return false;
    }
    let positions = paragraph.control_text_positions();
    let mut floating_pictures = 0;
    for (index, control) in paragraph.controls.iter().enumerate() {
        match control {
            Control::Picture(picture) if !picture.common.treat_as_char => {
                floating_pictures += 1;
            }
            Control::Picture(picture) if picture.common.treat_as_char => {}
            Control::Equation(equation) if equation.common.treat_as_char => {}
            Control::Endnote(_) if positions.get(index) == Some(&0) => {}
            other if super::line_breaking::control_is_width_neutral_marker(other) => {}
            _ => return false,
        }
    }
    floating_pictures == 1
}
