//! Measured TopAndBottom textbox bands for body flow, including lower-page boxes.
//!
//! Floating-object overlap permission does not cancel a TopAndBottom flow band.
//! InFrontOfText labels and decorations remain on the normal paint-only path.

use super::{
    Control, HorzRelTo, ShapeObject,
    TextWrap, VertAlign, VertRelTo,
};

pub(super) fn is_fixed_flow_textbox(control: &Control) -> bool {
    let Control::Shape(shape) = control else {
        return false;
    };
    let ShapeObject::Rectangle(rectangle) = shape.as_ref() else {
        return false;
    };
    let common = shape.common();
    !common.treat_as_char
        && matches!(common.text_wrap, TextWrap::TopAndBottom)
        && matches!(common.horz_rel_to, HorzRelTo::Paper | HorzRelTo::Page)
        && matches!(common.vert_rel_to, VertRelTo::Paper | VertRelTo::Page)
        && matches!(common.layout_vert_align(), VertAlign::Top)
        && rectangle.drawing.shape_attr.rotation_angle == 0
        && rectangle.drawing.shape_attr.render_b.abs() <= 1e-6
        && rectangle.drawing.shape_attr.render_c.abs() <= 1e-6
        // The renderer supplies a minimum stroke even when stored width is zero.
        && rectangle.drawing.border_line.attr & 0x3f != 0
        && rectangle.drawing.text_box.is_some()
}

