//! [hwpx-cowork] 2026-11-28 단 K3c: `composer/line_breaking.rs` 의 `mod utf16_offset_tests { … }` 를 옮긴 곳
//! (모듈 자리 그대로 `composer::line_breaking::utf16_offset_tests` — 안쪽 들여쓰기만 한 단 뺌).

use super::*;

// [hwpx-cowork] Independent Hancom PDF: a header/footer anchor uses the
// control run's font box, while the blank row after Shift+Enter uses its
// own ending character shape. Neither row inherits the other's maximum.
#[test]
fn asan_header_footer_anchor_and_terminal_empty_row_keep_separate_fonts() {
    let mut styles = ResolvedStyleSet::default();
    styles.char_styles.push(Default::default());
    styles.char_styles.push(Default::default());
    styles.char_styles[0].font_size = 20.0 * 96.0 / 72.0;
    styles.char_styles[1].font_size = 10.0 * 96.0 / 72.0;
    for control in [Control::Header(Box::default()), Control::Footer(Box::default())] {
        let mut para = Paragraph {
            text: "MARK\n".to_string(),
            char_offsets: vec![8, 9, 10, 11, 12],
            char_count: 14,
            char_shapes: vec![
                CharShapeRef { start_pos: 0, char_shape_id: 0 },
                CharShapeRef { start_pos: 8, char_shape_id: 1 },
            ],
            controls: vec![control],
            ..Default::default()
        };
        reflow_line_segs(&mut para, ParagraphBox::content_width_px(500.0, 96.0), &styles, 96.0);
        assert_eq!(para.line_segs.len(), 2);
        assert_eq!(para.line_segs[0].line_height, 2000);
        assert_eq!(para.line_segs[0].baseline_distance, 1700);
        assert_eq!(para.line_segs[1].line_height, 1000);
        assert_eq!(para.line_segs[1].baseline_distance, 850);
    }
}

#[test]
fn asan_terminal_empty_frame_row_uses_break_character_font() {
    let mut styles = ResolvedStyleSet::default();
    styles.char_styles.push(Default::default());
    styles.char_styles[0].font_size = 10.0 * 96.0 / 72.0;
    let mut para = Paragraph {
        text: "MARK\n".to_string(),
        char_shapes: vec![CharShapeRef { start_pos: 0, char_shape_id: 0 }],
        ..Default::default()
    };
    reflow_line_segs(&mut para, ParagraphBox::content_width_px(500.0, 96.0), &styles, 96.0);
    assert_eq!(para.line_segs.len(), 2);
    assert_eq!(para.line_segs[1].line_height, 1000);
    assert_eq!(para.line_segs[1].baseline_distance, 850);
}

#[test]
fn trailing_physical_line_preserves_control_stream_end_offset() {
    let mut para = Paragraph {
        text: "가\n".to_string(),
        // visible text 앞에 16 UTF-16 unit의 control stream gap이 있다.
        char_offsets: vec![16, 17],
        char_count: 19,
        ..Default::default()
    };

    reflow_line_segs(
        &mut para,
        ParagraphBox::content_width_px(500.0, 96.0),
        &ResolvedStyleSet::default(),
        96.0,
    );

    assert_eq!(para.line_segs.len(), 2);
    assert_eq!(para.line_segs[1].text_start, 18);
}

#[test]
fn missing_char_offsets_count_supplementary_unicode_as_utf16_units() {
    let para = Paragraph {
        text: "😀\n".to_string(),
        ..Default::default()
    };

    assert_eq!(char_index_to_utf16_offset(&para, 2), 3);
}
