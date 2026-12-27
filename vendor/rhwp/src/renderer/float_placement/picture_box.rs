//! 그림의 여백·캡션 상자와 호스트 줄이 공유하는 물리 점유.

use super::Picture;

#[derive(Clone, Copy)]
pub(crate) struct PictureOuterBox {
    pub width: f64,
    pub height: f64,
    pub margin_left: f64,
    pub margin_top: f64,
    pub caption_left: f64,
    pub caption_top: f64,
}

/// #6596의 상자 계약: 바깥 여백을 포함해 정렬하고 잉크는 그 안쪽에 놓는다.
/// 실제 그림 크기는 호출자가 확정한 회전·표시 프레임을 그대로 받는다.
///
/// [hwpx-cowork] 2026-11-26 R5A: 상자는 쪽 나눔과 같은 공통 차지 상자(occupied_box — `object_alignment::OccupiedBox::picture`).
/// 글자처럼 그림은 줄이 바깥 여백을 따로 세므로 여백을 뺀다(종전과 같음).
pub(crate) fn picture_outer_box(
    picture: &Picture,
    width: f64,
    height: f64,
    caption_height: f64,
    dpi: f64,
) -> PictureOuterBox {
    let occupied =
        crate::renderer::object_alignment::OccupiedBox::picture(picture, width, height, caption_height, dpi);
    let occupied = if picture.common.treat_as_char {
        occupied.without_margin()
    } else {
        occupied
    };
    PictureOuterBox {
        width: occupied.outer_width(),
        height: occupied.outer_height(),
        margin_left: occupied.margin.left,
        margin_top: occupied.margin.top,
        caption_left: occupied.caption.left,
        caption_top: occupied.caption.top,
    }
}

