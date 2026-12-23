//! 저장 줄이 없는 인라인 호스트를 측정·배치의 같은 프레임에 연결한다.

use super::{line_breaking, Control, Paragraph};

pub(super) fn supports_uncached_inline_host(para: &Paragraph) -> bool {
    if !crate::renderer::para_has_no_stored_line_segs(para) {
        return false;
    }
    let mut has_inline_object = false;
    for control in &para.controls {
        match control {
            Control::Equation(equation) if equation.common.treat_as_char => {
                has_inline_object = true;
            }
            Control::Picture(picture) if picture.common.treat_as_char => {
                has_inline_object = true;
            }
            marker if line_breaking::control_is_width_neutral_marker(marker) => {}
            //
            Control::Header(_) | Control::Footer(_) => {}
            // 줄 폭을 바꾸지 않는 부동 그림·도형은 자기 상자만 부동 개체 소유자가 배치한다.
            // 사양하면 같은 문단의 글자처럼 개체가 이 프레임의 줄 높이를 잃는다(#8271).
            float if line_breaking::control_is_line_width_neutral_float_object(float) => {}
            // 어울림 도형은 줄이 아예 없을 때만 받는다. 구현 태그 줄이 있으면 밴드 소유자
            // (`layout_picture_band`)가 깎은 줄이다 — 밴드 없는 이 프레임이 다시 채우면 전폭이
            // 된다(#8399).
            shape
                if para.line_segs.is_empty()
                    && line_breaking::control_is_float_shape_beside_text(shape) => {}
            // 표·폭을 바꾸는 부동 개체·중첩 흐름은 각각의 기존 소유권 계약을 따른다.
            _ => return false,
        }
    }
    has_inline_object
}

/// [hwpx-cowork] 2026-12-22 ups093b: 저장 줄이 표 줄 하나뿐인데 표 앞에 보이는 글이 있어, 다시 짜면 표가 다음 줄로 가는 문단 — 저장 줄은
/// 글이 없던 때의 것이다(rhwp 0.9.3 56353e8389, #8801). 다시 지은 줄이 '글줄들 + 표 줄'일 때만 바꾼다. 한/글 2022 issue8801 prefix-30:
/// 저장 한 줄 4401(61883) → 글줄 4401·6321, 표 줄은 다음 쪽 0. 종전에는 글을 표 위에 겹쳐 한 쪽에 두었다.
pub(crate) fn reflow_overfull_terminal_inline_table(
    para: &mut Paragraph,
    paragraph_box: &crate::renderer::layout_frame::ParagraphBox,
    styles: &crate::renderer::style_resolver::ResolvedStyleSet,
    dpi: f64,
) -> bool {
    use crate::model::paragraph::LineSeg;
    let [stored] = para.line_segs.as_slice() else {
        return false;
    };
    let [Control::Table(table)] = para.controls.as_slice() else {
        return false;
    };
    let extent = paragraph_box.effective();
    if !table.common.treat_as_char
        || table.caption.is_some()
        || para.text.trim().is_empty()
        || para.stored_text_partition_is_dirty()
        || para.cell_format_vpos_dirty
        || stored.text_start != 0
        || stored.line_height <= 0
        || stored.vertical_pos < 0
        || stored.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        || stored.column_start != extent.start
        || (stored.segment_width - extent.end.saturating_sub(extent.start)).abs() > 4
        || para.control_text_positions().first() != Some(&para.text.chars().count())
    {
        return false;
    }
    let Some(&table_start) = para.control_utf16_positions().first() else {
        return false;
    };
    let mut trial = para.clone();
    trial.invalidate_layout_inputs();
    line_breaking::reflow_line_segs(&mut trial, paragraph_box.clone(), styles, dpi);
    if trial.line_segs.len() <= 1
        || trial
            .line_segs
            .last()
            .is_none_or(|line| line.text_start != table_start)
    {
        return false;
    }
    *para = trial;
    true
}
