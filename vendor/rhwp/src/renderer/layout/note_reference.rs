//! 참조 번호의 선두 슬롯을 일반 문단과 control-only 표 호스트가 공유한다.

use super::text_measurement::resolved_to_text_style;
use super::*;

pub(super) type Reference = (u16, String, TextStyle, usize, f64);

/// [hwpx-cowork] A marker at a run boundary belongs to the UTF-16 position of
/// its control, even when the following run provides the drawing anchor.
pub(super) fn control_style(
    para: Option<&Paragraph>,
    styles: &ResolvedStyleSet,
    control_index: usize,
    fallback: &TextStyle,
) -> TextStyle {
    let source_shape = para.and_then(|para| {
        let pos = *para.control_utf16_positions().get(control_index)?;
        para.char_shapes
            .iter()
            .rfind(|shape| shape.start_pos <= pos)
            .map(|shape| shape.char_shape_id)
    });
    source_shape.map_or_else(|| fallback.clone(), |id| resolved_to_text_style(styles, id, 1))
}

pub(super) fn reference(
    control: Option<&Control>,
    number: u16,
    style: TextStyle,
    control_index: usize,
) -> Reference {
    let text = paragraph_layout::note_marker_text_from_control(control, number);
    // [hwpx-cowork] 2022 COM marker font-size/metrics are shared with paint.
    let marker_style = crate::renderer::footnote_marker_text_style(&style);
    let width = estimate_text_width_exact(&text, &marker_style);
    (number, text, style, control_index, width)
}

/// [hwpx-cowork] 2026-12-01 줄·틀: 본문 각주·미주 표지 하나의 전진 폭(px) — 그리기(`reference`)와 줄 채우기(composer
/// `push_note_marker_controls`)가 이 한 셈을 읽는다. 글자 모양은 그리기처럼 표지 자리의 글자 모양(`control_style`).
/// 근거: 한/글 2022 는 표지 폭만큼 줄을 채운다(사용자 문서 mwu2xx1g9127bb 구역 3 문단 74·215, 합성 notew5).
pub(crate) fn note_marker_advance_px(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    control_index: usize,
) -> Option<f64> {
    let control = para.controls.get(control_index)?;
    let number = match control {
        Control::Footnote(note) => note.number,
        Control::Endnote(note) => note.number,
        _ => return None,
    };
    let style = control_style(Some(para), styles, control_index, &TextStyle::default());
    Some(reference(Some(control), number, style, control_index).4)
}

/// [hwpx-cowork] 2026-12-23 목록 조판의 표지 폭: 줄이지 않은 글자 크기의 4HU 격자로 잰 폭의 0.75배(한/글 2022 실측 q21·q29 — 10pt 의 `1)` 는
/// (552 + 320) × 0.75 = 654 이고, 0.75배 크기로 재면 652 다). 부호가 놓인 글자 모양이 첨자면 첨자로 줄인 글자의 폭에서 센다(실측 `q65`: 위 첨자
/// 10pt `1)` = (352 + 204) × 0.75 = 417, 아래 첨자도 같음, 자간은 안 붙음). 그리기와 본문 줄 채움은 위의 셈 그대로다.
pub(crate) fn note_marker_list_advance_px(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    control_index: usize,
) -> Option<f64> {
    let control = para.controls.get(control_index)?;
    let number = match control {
        Control::Footnote(note) => note.number,
        Control::Endnote(note) => note.number,
        _ => return None,
    };
    let style = control_style(Some(para), styles, control_index, &TextStyle::default());
    let mut marker = crate::renderer::footnote_marker_text_style(&style);
    marker.font_size /= crate::renderer::FOOTNOTE_MARKER_FONT_SCALE;
    (marker.superscript, marker.subscript) = (style.superscript, style.subscript);
    let text = paragraph_layout::note_marker_text_from_control(Some(control), number);
    Some(estimate_text_width_exact(&text, &marker) * crate::renderer::FOOTNOTE_MARKER_FONT_SCALE)
}

pub(super) fn leading(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    line_start: usize,
) -> Vec<Reference> {
    let positions = para.control_text_positions();
    para.controls
        .iter()
        .enumerate()
        .filter_map(|(index, control)| {
            let number = match control {
                Control::Footnote(note) => note.number,
                Control::Endnote(note) => note.number,
                _ => return None,
            };
            let position = if para.text.is_empty() {
                0
            } else {
                *positions.get(index)?
            };
            if position != line_start {
                return None;
            }
            let style_id = para
                .char_shapes
                .first()
                .map_or(0, |shape| shape.char_shape_id);
            let style = resolved_to_text_style(styles, style_id, 0);
            Some(reference(Some(control), number, style, index))
        })
        .collect()
}

pub(super) fn before_table(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    table_index: usize,
) -> Vec<Reference> {
    let Some(owner) = control_line_seg_index(para, table_index) else {
        return Vec::new();
    };
    let previous_table = para.controls.iter().take(table_index).rposition(
        |control| matches!(control, Control::Table(table) if table.common.treat_as_char),
    );
    leading(para, styles, 0)
        .into_iter()
        .filter(|reference| {
            reference.3 < table_index
                && previous_table.is_none_or(|index| reference.3 > index)
                && control_line_seg_index(para, reference.3) == Some(owner)
        })
        .collect()
}

pub(super) fn append(
    tree: &mut PageLayoutContext,
    parent: &mut RenderNode,
    references: &[Reference],
    origin: (f64, f64),
    line: (f64, f64),
    owner: (usize, usize),
) {
    let mut x = origin.0;
    for (number, text, style, control_index, width) in references {
        parent.children.push(RenderNode::new(
            tree.next_id(),
            RenderNodeType::FootnoteMarker(FootnoteMarkerNode {
                number: *number,
                text: text.clone(),
                base_font_size: style.font_size,
                baseline: FootnoteMarkerNode::reference_baseline(style.font_size, line.1),
                font_family: style.font_family.clone(),
                color: style.color,
                section_index: owner.0,
                para_index: owner.1,
                control_index: *control_index,
            }),
            BoundingBox::new(x, origin.1, *width, line.0),
        ));
        x += width;
    }
}
