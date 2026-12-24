use super::*;
use crate::model::control::Bookmark;
use crate::model::table::Table;

#[test]
fn test_paragraph_default() {
    let para = Paragraph::default();
    assert_eq!(para.char_count, 0);
    assert!(para.text.is_empty());
    assert!(para.controls.is_empty());
}

#[test]
fn test_line_seg_flags() {
    let seg = LineSeg {
        tag: 0x03,
        ..Default::default()
    };
    assert!(seg.is_first_line_of_page());
    assert!(seg.is_first_line_of_column());
}

#[test]
fn test_column_break_type() {
    assert_eq!(ColumnBreakType::default(), ColumnBreakType::None);
}

#[test]
fn test_insert_text_at_middle() {
    let mut para = Paragraph {
        text: "안녕세계".to_string(),
        char_count: 4,
        char_offsets: vec![0, 1, 2, 3],
        char_shapes: vec![CharShapeRef {
            start_pos: 0,
            char_shape_id: 1,
        }],
        line_segs: vec![LineSeg {
            text_start: 0,
            ..Default::default()
        }],
        ..Default::default()
    };
    para.insert_text_at(2, "하");
    assert_eq!(para.text, "안녕하세계");
    assert_eq!(para.char_count, 5);
    assert_eq!(para.char_offsets, vec![0, 1, 2, 3, 4]);
}

#[test]
fn test_insert_text_at_beginning() {
    let mut para = Paragraph {
        text: "세계".to_string(),
        char_count: 2,
        char_offsets: vec![0, 1],
        char_shapes: vec![CharShapeRef {
            start_pos: 0,
            char_shape_id: 1,
        }],
        line_segs: vec![LineSeg {
            text_start: 0,
            ..Default::default()
        }],
        ..Default::default()
    };
    para.insert_text_at(0, "안녕");
    assert_eq!(para.text, "안녕세계");
    assert_eq!(para.char_count, 4);
    assert_eq!(para.char_offsets, vec![0, 1, 2, 3]);

    // The virtual caret after a trailing inline picture is beyond text.len().
    // Its stream slot must stay before the inserted text and its origin index.
    let mut after_picture = Paragraph {
        text: "가".to_string(),
        char_count: 10,
        char_offsets: vec![0],
        controls: vec![make_picture_control()],
        ..Default::default()
    };
    let copied = Paragraph {
        text: "나\u{00A0}".to_string(),
        text_element_origins: Some(vec![1]),
        ..Default::default()
    };
    after_picture.insert_clipboard_text_at(2, &copied);
    assert_eq!(after_picture.text, "가나\u{00A0}");
    assert_eq!(after_picture.char_offsets, vec![0, 9, 10]);
    assert_eq!(after_picture.resolved_text_element_origins(), vec![2]);
}

#[test]
fn test_insert_text_at_end() {
    let mut para = Paragraph {
        text: "안녕".to_string(),
        char_count: 2,
        char_offsets: vec![0, 1],
        char_shapes: vec![CharShapeRef {
            start_pos: 0,
            char_shape_id: 1,
        }],
        line_segs: vec![LineSeg {
            text_start: 0,
            ..Default::default()
        }],
        ..Default::default()
    };
    para.insert_text_at(2, "세계");
    assert_eq!(para.text, "안녕세계");
    assert_eq!(para.char_count, 4);
    assert_eq!(para.char_offsets, vec![0, 1, 2, 3]);
}

#[test]
fn test_insert_text_char_shapes_shift() {
    let mut para = Paragraph {
        text: "AB".to_string(),
        char_count: 2,
        char_offsets: vec![0, 1],
        char_shapes: vec![
            CharShapeRef {
                start_pos: 0,
                char_shape_id: 1,
            },
            CharShapeRef {
                start_pos: 1,
                char_shape_id: 2,
            },
        ],
        line_segs: vec![LineSeg {
            text_start: 0,
            ..Default::default()
        }],
        ..Default::default()
    };
    // 'A'와 'B' 사이에 'X' 삽입
    para.insert_text_at(1, "X");
    assert_eq!(para.text, "AXB");
    // start_pos=0은 변경 없음, start_pos=1은 2로 시프트
    assert_eq!(para.char_shapes[0].start_pos, 0);
    assert_eq!(para.char_shapes[1].start_pos, 2);
}

#[test]
fn test_insert_text_line_segs_shift() {
    let mut para = Paragraph {
        text: "Hello\nWorld".to_string(),
        char_count: 11,
        char_offsets: (0..11).collect(),
        char_shapes: vec![CharShapeRef {
            start_pos: 0,
            char_shape_id: 1,
        }],
        line_segs: vec![
            LineSeg {
                text_start: 0,
                ..Default::default()
            },
            LineSeg {
                text_start: 6,
                ..Default::default()
            },
        ],
        ..Default::default()
    };
    // 위치 3에 "XX" 삽입 → "HelXXlo\nWorld"
    para.insert_text_at(3, "XX");
    assert_eq!(para.text, "HelXXlo\nWorld");
    // 두 번째 줄의 text_start=6이 8로 시프트
    assert_eq!(para.line_segs[0].text_start, 0);
    assert_eq!(para.line_segs[1].text_start, 8);
}

#[test]
fn test_insert_text_empty() {
    let mut para = Paragraph {
        text: "AB".to_string(),
        char_count: 2,
        char_offsets: vec![0, 1],
        ..Default::default()
    };
    para.insert_text_at(1, "");
    assert_eq!(para.text, "AB");
    assert_eq!(para.char_count, 2);

    // A zero-length copied text must also preserve legacy source provenance.
    let mut legacy = Paragraph {
        text: "A\u{00A0}B".to_string(),
        char_count: 4,
        char_offsets: vec![0, 1, 2],
        control_mask: 1u32 << 30,
        ..Default::default()
    };
    let before = legacy.resolved_text_element_origins();
    assert_eq!(legacy.insert_clipboard_text_at(1, &Paragraph::default()), 1);
    assert_eq!(legacy.resolved_text_element_origins(), before);
    assert_eq!(legacy.text_element_origins, None);
}

#[test]
fn test_insert_line_break() {
    let mut para = Paragraph {
        text: "가나다".to_string(),
        char_count: 3,
        char_offsets: vec![0, 1, 2],
        char_shapes: vec![CharShapeRef {
            start_pos: 0,
            char_shape_id: 1,
        }],
        line_segs: vec![LineSeg {
            text_start: 0,
            ..Default::default()
        }],
        ..Default::default()
    };
    // Shift+Enter: 줄바꿈 문자 '\n' 삽입
    para.insert_text_at(1, "\n");
    assert_eq!(para.text, "가\n나다");
    assert_eq!(para.char_count, 4);
    // 줄바꿈은 문단 분리가 아니므로 같은 문단에 남아야 함
    assert!(para.text.contains('\n'));
}

#[test]
fn test_delete_text_at_middle() {
    let mut para = Paragraph {
        text: "안녕하세계".to_string(),
        char_count: 5,
        char_offsets: vec![0, 1, 2, 3, 4],
        char_shapes: vec![CharShapeRef {
            start_pos: 0,
            char_shape_id: 1,
        }],
        line_segs: vec![LineSeg {
            text_start: 0,
            ..Default::default()
        }],
        ..Default::default()
    };
    let deleted = para.delete_text_at(2, 1); // '하' 삭제
    assert_eq!(deleted, 1);
    assert_eq!(para.text, "안녕세계");
    assert_eq!(para.char_count, 4);
    assert_eq!(para.char_offsets, vec![0, 1, 2, 3]);
}

#[test]
fn test_delete_text_at_beginning() {
    let mut para = Paragraph {
        text: "안녕세계".to_string(),
        char_count: 4,
        char_offsets: vec![0, 1, 2, 3],
        char_shapes: vec![CharShapeRef {
            start_pos: 0,
            char_shape_id: 1,
        }],
        line_segs: vec![LineSeg {
            text_start: 0,
            ..Default::default()
        }],
        ..Default::default()
    };
    let deleted = para.delete_text_at(0, 2); // '안녕' 삭제
    assert_eq!(deleted, 2);
    assert_eq!(para.text, "세계");
    assert_eq!(para.char_count, 2);
    assert_eq!(para.char_offsets, vec![0, 1]);
}

#[test]
fn test_delete_text_at_end() {
    let mut para = Paragraph {
        text: "안녕세계".to_string(),
        char_count: 4,
        char_offsets: vec![0, 1, 2, 3],
        char_shapes: vec![CharShapeRef {
            start_pos: 0,
            char_shape_id: 1,
        }],
        line_segs: vec![LineSeg {
            text_start: 0,
            ..Default::default()
        }],
        ..Default::default()
    };
    let deleted = para.delete_text_at(3, 1); // '계' 삭제
    assert_eq!(deleted, 1);
    assert_eq!(para.text, "안녕세");
    assert_eq!(para.char_count, 3);
    assert_eq!(para.char_offsets, vec![0, 1, 2]);
}

#[test]
fn test_delete_text_char_shapes_shift() {
    let mut para = Paragraph {
        text: "AXB".to_string(),
        char_count: 3,
        char_offsets: vec![0, 1, 2],
        char_shapes: vec![
            CharShapeRef {
                start_pos: 0,
                char_shape_id: 1,
            },
            CharShapeRef {
                start_pos: 2,
                char_shape_id: 2,
            },
        ],
        line_segs: vec![LineSeg {
            text_start: 0,
            ..Default::default()
        }],
        ..Default::default()
    };
    // 'X' 삭제 (위치 1)
    para.delete_text_at(1, 1);
    assert_eq!(para.text, "AB");
    // start_pos=0은 변경 없음, start_pos=2는 1로 시프트
    assert_eq!(para.char_shapes[0].start_pos, 0);
    assert_eq!(para.char_shapes[1].start_pos, 1);
}

#[test]
fn test_delete_text_preserves_right_char_shape_at_collapsed_boundary() {
    let mut para = Paragraph {
        text: "ABCDEFGH".to_string(),
        char_count: 8,
        char_offsets: (0..8).collect(),
        char_shapes: vec![
            CharShapeRef {
                start_pos: 0,
                char_shape_id: 10,
            },
            CharShapeRef {
                start_pos: 2,
                char_shape_id: 99,
            },
            CharShapeRef {
                start_pos: 5,
                char_shape_id: 20,
            },
        ],
        ..Default::default()
    };

    // 가운데의 별도 서식 런("CDE")을 지우면 오른쪽 원문("FGH")의 서식이
    // 삭제 경계로 이동해 보존되어야 한다.
    assert_eq!(para.delete_text_at(2, 3), 3);
    assert_eq!(para.text, "ABFGH");
    assert_eq!(para.char_shape_id_at(1), Some(10));
    assert_eq!(para.char_shape_id_at(2), Some(20));
    assert_eq!(para.char_shape_id_at(4), Some(20));
    let refs: Vec<_> = para
        .char_shapes
        .iter()
        .map(|shape| (shape.start_pos, shape.char_shape_id))
        .collect();
    assert_eq!(refs, vec![(0, 10), (2, 20)]);
}

#[test]
fn test_delete_text_to_end_keeps_leftmost_collapsed_char_shape() {
    let mut para = Paragraph {
        text: "ABCDEFGH".to_string(),
        char_count: 8,
        char_offsets: (0..8).collect(),
        char_shapes: vec![
            CharShapeRef {
                start_pos: 0,
                char_shape_id: 10,
            },
            CharShapeRef {
                start_pos: 2,
                char_shape_id: 99,
            },
            CharShapeRef {
                start_pos: 5,
                char_shape_id: 20,
            },
        ],
        ..Default::default()
    };

    // 오른쪽 원문이 없는 끝 삭제는 기존처럼 첫 경계를 남긴다.
    assert_eq!(para.delete_text_at(2, 6), 6);
    assert_eq!(para.text, "AB");
    let refs: Vec<_> = para
        .char_shapes
        .iter()
        .map(|shape| (shape.start_pos, shape.char_shape_id))
        .collect();
    assert_eq!(refs, vec![(0, 10), (2, 99)]);
}

#[test]
fn test_delete_text_line_segs_shift() {
    let mut para = Paragraph {
        text: "HelXXlo\nWorld".to_string(),
        char_count: 13,
        char_offsets: (0..13).collect(),
        char_shapes: vec![CharShapeRef {
            start_pos: 0,
            char_shape_id: 1,
        }],
        line_segs: vec![
            LineSeg {
                text_start: 0,
                ..Default::default()
            },
            LineSeg {
                text_start: 8,
                ..Default::default()
            },
        ],
        ..Default::default()
    };
    // 위치 3에서 2글자("XX") 삭제 → "Hello\nWorld"
    para.delete_text_at(3, 2);
    assert_eq!(para.text, "Hello\nWorld");
    assert_eq!(para.line_segs[0].text_start, 0);
    assert_eq!(para.line_segs[1].text_start, 6);
}

#[test]
fn test_delete_text_empty_range() {
    let mut para = Paragraph {
        text: "AB".to_string(),
        char_count: 2,
        char_offsets: vec![0, 1],
        ..Default::default()
    };
    let deleted = para.delete_text_at(1, 0);
    assert_eq!(deleted, 0);
    assert_eq!(para.text, "AB");
    assert_eq!(para.char_count, 2);
}

// === split_at 테스트 ===

#[test]
fn test_split_at_middle() {
    let mut para = Paragraph {
        text: "안녕하세요".to_string(),
        char_count: 6, // 5 + 1
        char_offsets: vec![0, 1, 2, 3, 4],
        char_shapes: vec![CharShapeRef {
            start_pos: 0,
            char_shape_id: 1,
        }],
        line_segs: vec![LineSeg {
            text_start: 0,
            ..Default::default()
        }],
        ..Default::default()
    };

    let new_para = para.split_at(2);

    // 원래 문단: "안녕"
    assert_eq!(para.text, "안녕");
    assert_eq!(para.char_offsets, vec![0, 1]);
    assert_eq!(para.char_shapes[0].start_pos, 0);
    assert_eq!(para.char_shapes[0].char_shape_id, 1);

    // 새 문단: "하세요"
    assert_eq!(new_para.text, "하세요");
    assert_eq!(new_para.char_offsets, vec![0, 1, 2]);
    assert_eq!(new_para.char_shapes[0].start_pos, 0);
    assert_eq!(new_para.char_shapes[0].char_shape_id, 1);

    split_publishes_fresh_rows_without_old_suffix_or_source_positions();
}

fn split_publishes_fresh_rows_without_old_suffix_or_source_positions() {
    let mut para = Paragraph {
        text: "abcd".to_string(),
        char_count: 5,
        char_offsets: vec![0, 1, 2, 3],
        line_segs: vec![LineSeg::default(), LineSeg::default()],
        layout_only_fill_lines: 1,
        source_line_seg_vertical_pos: Some(vec![10, 20]),
        ..Default::default()
    };

    let new_para = para.split_at(2);
    assert_eq!(para.line_segs.len(), 1);
    assert_eq!(para.serializable_line_segs().len(), 1);
    assert_eq!(para.layout_only_fill_lines, 0);
    assert!(para.source_line_seg_vertical_pos.is_none());
    assert_eq!(new_para.serializable_line_segs().len(), 1);
}

#[test]
fn test_split_at_beginning() {
    let mut para = Paragraph {
        text: "ABC".to_string(),
        char_count: 4,
        char_offsets: vec![0, 1, 2],
        char_shapes: vec![CharShapeRef {
            start_pos: 0,
            char_shape_id: 1,
        }],
        line_segs: vec![LineSeg {
            text_start: 0,
            ..Default::default()
        }],
        ..Default::default()
    };

    let new_para = para.split_at(0);

    assert_eq!(para.text, "");
    assert_eq!(para.char_offsets.len(), 0);

    assert_eq!(new_para.text, "ABC");
    assert_eq!(new_para.char_offsets, vec![0, 1, 2]);
}

#[test]
fn test_split_at_end() {
    let mut para = Paragraph {
        text: "ABC".to_string(),
        char_count: 4,
        char_offsets: vec![0, 1, 2],
        char_shapes: vec![CharShapeRef {
            start_pos: 0,
            char_shape_id: 1,
        }],
        line_segs: vec![LineSeg {
            text_start: 0,
            ..Default::default()
        }],
        ..Default::default()
    };

    let new_para = para.split_at(3);

    assert_eq!(para.text, "ABC");
    assert_eq!(new_para.text, "");
}

#[test]
fn test_split_at_preserves_char_shapes() {
    let mut para = Paragraph {
        text: "AABBB".to_string(),
        char_count: 6,
        char_offsets: vec![0, 1, 2, 3, 4],
        char_shapes: vec![
            CharShapeRef {
                start_pos: 0,
                char_shape_id: 1,
            },
            CharShapeRef {
                start_pos: 2,
                char_shape_id: 2,
            },
        ],
        line_segs: vec![LineSeg {
            text_start: 0,
            ..Default::default()
        }],
        ..Default::default()
    };

    // 위치 2에서 분리 → "AA" / "BBB"
    let new_para = para.split_at(2);

    // 원래: style 1만 유지
    assert_eq!(para.char_shapes.len(), 1);
    assert_eq!(para.char_shapes[0].char_shape_id, 1);

    // 새 문단: style 2 (pos 0)
    assert_eq!(new_para.char_shapes.len(), 1);
    assert_eq!(new_para.char_shapes[0].start_pos, 0);
    assert_eq!(new_para.char_shapes[0].char_shape_id, 2);
}

#[test]
fn test_split_at_preserves_para_shape() {
    let mut para = Paragraph {
        text: "ABCD".to_string(),
        char_count: 5,
        char_offsets: vec![0, 1, 2, 3],
        char_shapes: vec![CharShapeRef {
            start_pos: 0,
            char_shape_id: 1,
        }],
        para_shape_id: 42,
        style_id: 3,
        line_segs: vec![LineSeg {
            text_start: 0,
            ..Default::default()
        }],
        ..Default::default()
    };

    let new_para = para.split_at(2);
    assert_eq!(new_para.para_shape_id, 42);
    assert_eq!(new_para.style_id, 3);
}

// === merge_from 테스트 ===

#[test]
fn test_merge_from_basic() {
    let mut para1 = Paragraph {
        text: "안녕".to_string(),
        char_count: 3,
        char_offsets: vec![0, 1],
        char_shapes: vec![CharShapeRef {
            start_pos: 0,
            char_shape_id: 1,
        }],
        line_segs: vec![LineSeg {
            text_start: 0,
            ..Default::default()
        }],
        ..Default::default()
    };

    let para2 = Paragraph {
        text: "하세요".to_string(),
        char_count: 4,
        char_offsets: vec![0, 1, 2],
        char_shapes: vec![CharShapeRef {
            start_pos: 0,
            char_shape_id: 1,
        }],
        line_segs: vec![LineSeg {
            text_start: 0,
            ..Default::default()
        }],
        ..Default::default()
    };

    let merge_pos = para1.merge_from(&para2);

    assert_eq!(merge_pos, 2); // 원래 "안녕"의 길이
    assert_eq!(para1.text, "안녕하세요");
    assert_eq!(para1.char_offsets, vec![0, 1, 2, 3, 4]);

    #[cfg(feature = "pdf-import")]
    {
        use crate::parser::pdf::allocation::Allocation;
        use pdf_oxide::import_limits::{ImportBudget, PdfImportLimits};

        // Storage contract only: no renderer, saved line metadata, or system fonts.
        // Padding 128 tab records needs more than the small request's entire budget.
        for incoming in [false, true] {
            for limit in [512, 65_536] {
                let tabs = Paragraph {
                    text: "\t".repeat(128),
                    tab_extended: vec![[1200, 0, 0x0100, 0, 0, 0, 9]],
                    ..Default::default()
                };
                let plain = Paragraph {
                    text: "x".into(),
                    ..Default::default()
                };
                let (mut left, right) = if incoming {
                    (plain, tabs)
                } else {
                    (tabs, plain)
                };
                let budget = ImportBudget::new(PdfImportLimits {
                    decoded_bytes: limit,
                    ..Default::default()
                })
                .unwrap();
                let result = left.merge_from_with_storage(&right, &Allocation(&budget));
                if limit == 512 {
                    assert!(result.is_err(), "tab growth must consume request storage");
                } else {
                    assert!(result.is_ok());
                    assert_eq!(left.tab_extended.len(), 128);
                    assert_eq!(left.tab_extended[0], [1200, 0, 0x0100, 0, 0, 0, 9]);
                    assert!(left.tab_extended[1..]
                        .iter()
                        .all(|tab| *tab == TAB_EXT_PLACEHOLDER));
                }
            }
        }

        // Leading-definition parallel records obey the same request budget.
        for limit in [512, 65_536] {
            let mut paragraph = Paragraph {
                text: "x".into(),
                char_offsets: vec![1024],
                controls: (0..128)
                    .map(|_| Control::Header(Default::default()))
                    .collect(),
                ..Default::default()
            };
            // Isolate the parallel-record allocation: controls already have capacity.
            paragraph.controls.reserve(1);
            let budget = ImportBudget::new(PdfImportLimits {
                decoded_bytes: limit,
                ..Default::default()
            })
            .unwrap();
            let result = paragraph.insert_leading_definition(
                0,
                Control::ColumnDef(Default::default()),
                &Allocation(&budget),
            );
            if limit == 512 {
                assert!(
                    result.is_err(),
                    "parallel control records must consume request storage"
                );
                assert_eq!(paragraph.char_offsets, [1024]);
                assert_eq!(paragraph.controls.len(), 128);
                assert!(paragraph.ctrl_data_records.is_empty());
            } else {
                assert!(result.is_ok());
                assert_eq!(paragraph.char_offsets, [1032]);
                assert_eq!(paragraph.controls.len(), 129);
                assert_eq!(paragraph.ctrl_data_records.len(), 129);
                assert!(matches!(paragraph.controls[0], Control::ColumnDef(_)));
                assert!(paragraph.ctrl_data_records.iter().all(Option::is_none));
            }
        }
    }

    merge_publishes_fresh_rows_without_old_suffix_or_source_positions();
}

fn merge_publishes_fresh_rows_without_old_suffix_or_source_positions() {
    let mut first = Paragraph {
        text: "ab".to_string(),
        char_count: 3,
        char_offsets: vec![0, 1],
        line_segs: vec![LineSeg::default(), LineSeg::default()],
        layout_only_fill_lines: 1,
        source_line_seg_vertical_pos: Some(vec![10, 20]),
        ..Default::default()
    };
    let second = Paragraph {
        text: "cd".to_string(),
        char_count: 3,
        char_offsets: vec![0, 1],
        ..Default::default()
    };

    first.merge_from(&second);
    assert_eq!(first.line_segs.len(), 1);
    assert_eq!(first.serializable_line_segs().len(), 1);
    assert_eq!(first.layout_only_fill_lines, 0);
    assert!(first.source_line_seg_vertical_pos.is_none());
}

#[test]
fn test_merge_from_different_styles() {
    let mut para1 = Paragraph {
        text: "AA".to_string(),
        char_count: 3,
        char_offsets: vec![0, 1],
        char_shapes: vec![CharShapeRef {
            start_pos: 0,
            char_shape_id: 1,
        }],
        line_segs: vec![LineSeg {
            text_start: 0,
            ..Default::default()
        }],
        ..Default::default()
    };

    let para2 = Paragraph {
        text: "BB".to_string(),
        char_count: 3,
        char_offsets: vec![0, 1],
        char_shapes: vec![CharShapeRef {
            start_pos: 0,
            char_shape_id: 2,
        }],
        line_segs: vec![LineSeg {
            text_start: 0,
            ..Default::default()
        }],
        ..Default::default()
    };

    para1.merge_from(&para2);

    assert_eq!(para1.text, "AABB");
    // char_shapes: style 1 at 0, style 2 at 2
    assert_eq!(para1.char_shapes.len(), 2);
    assert_eq!(para1.char_shapes[0].char_shape_id, 1);
    assert_eq!(para1.char_shapes[1].start_pos, 2);
    assert_eq!(para1.char_shapes[1].char_shape_id, 2);
}

#[test]
fn test_merge_from_empty() {
    let mut para1 = Paragraph {
        text: "안녕".to_string(),
        char_count: 3,
        char_offsets: vec![0, 1],
        char_shapes: vec![CharShapeRef {
            start_pos: 0,
            char_shape_id: 1,
        }],
        line_segs: vec![LineSeg {
            text_start: 0,
            ..Default::default()
        }],
        ..Default::default()
    };

    let para2 = Paragraph::default();

    let merge_pos = para1.merge_from(&para2);
    assert_eq!(merge_pos, 2);
    assert_eq!(para1.text, "안녕");
}

/// 그림 컨트롤 테스트 헬퍼 (treat_as_char=true 인라인)
fn make_picture_control() -> Control {
    use crate::model::image::Picture;
    use crate::model::shape::CommonObjAttr;
    Control::Picture(Box::new(Picture {
        common: CommonObjAttr {
            treat_as_char: true,
            width: 5000,
            height: 5000,
            ..Default::default()
        },
        ..Default::default()
    }))
}

#[test]
fn test_merge_from_empty_text_with_control() {
    // copy_control_native가 만드는 text="" + controls=[Picture] 문단 병합 (#1323)
    let mut para1 = Paragraph {
        text: "안녕".to_string(),
        char_count: 3,
        char_offsets: vec![0, 1],
        char_shapes: vec![CharShapeRef {
            start_pos: 0,
            char_shape_id: 1,
        }],
        line_segs: vec![LineSeg {
            text_start: 0,
            ..Default::default()
        }],
        has_para_text: true,
        ..Default::default()
    };

    let pic_para = Paragraph {
        text: String::new(),
        char_count: 9, // 확장 제어문자(8) + 문단끝(1)
        control_mask: 1u32 << 0x000B,
        controls: vec![make_picture_control()],
        ctrl_data_records: vec![None],
        has_para_text: true,
        ..Default::default()
    };

    let merge_pos = para1.merge_from(&pic_para);

    assert_eq!(merge_pos, 2, "병합 지점은 원래 텍스트 길이");
    assert_eq!(para1.text, "안녕", "텍스트는 불변");
    assert_eq!(
        para1.controls.len(),
        1,
        "그림 컨트롤이 병합되어야 한다 (#1323)"
    );
    assert_eq!(
        para1.char_count, 11,
        "char_count = 텍스트(2) + 컨트롤(8) + 문단끝(1)"
    );
    assert_ne!(
        para1.control_mask & (1u32 << 0x000B),
        0,
        "control_mask 병합"
    );
    assert!(para1.has_para_text);
}

#[test]
fn test_merge_from_text_only_control_mask_bits() {
    // other 문단이 controls는 없고 tab/개행만 가진 경우에도 control_mask의
    // 텍스트 기반 비트(0x9=tab, 0xA=개행)가 병합 결과에 반영돼야 한다.
    let mut para1 = Paragraph {
        text: "안녕".to_string(),
        char_count: 3,
        char_offsets: vec![0, 1],
        has_para_text: true,
        ..Default::default()
    };

    let tab_para = Paragraph {
        text: "\t뒤".to_string(),
        char_count: 3,
        char_offsets: vec![0, 1],
        control_mask: 1u32 << 0x0009,
        has_para_text: true,
        ..Default::default()
    };

    para1.merge_from(&tab_para);

    assert_ne!(
        para1.control_mask & (1u32 << 0x0009),
        0,
        "controls가 없는 other의 tab 비트도 control_mask에 반영돼야 한다"
    );
}

#[test]
fn test_merge_from_control_then_right_half() {
    // 셀 paste 3단 흐름 재현: split_at → merge(컨트롤 문단) → merge(right_half)
    let mut para = Paragraph {
        text: "ABCD".to_string(),
        char_count: 5,
        char_offsets: vec![0, 1, 2, 3],
        char_shapes: vec![CharShapeRef {
            start_pos: 0,
            char_shape_id: 1,
        }],
        line_segs: vec![LineSeg {
            text_start: 0,
            ..Default::default()
        }],
        has_para_text: true,
        ..Default::default()
    };

    let right_half = para.split_at(2);

    let pic_para = Paragraph {
        text: String::new(),
        char_count: 9,
        control_mask: 1u32 << 0x000B,
        controls: vec![make_picture_control()],
        ctrl_data_records: vec![None],
        has_para_text: true,
        ..Default::default()
    };
    para.merge_from(&pic_para);
    para.merge_from(&right_half);

    assert_eq!(para.text, "ABCD");
    assert_eq!(para.controls.len(), 1);
    assert_eq!(
        para.control_text_positions(),
        vec![2],
        "컨트롤은 병합 지점(커서 위치)에 복원되어야 한다"
    );
    assert_eq!(
        para.char_offsets,
        vec![0, 1, 10, 11],
        "right_half 텍스트는 컨트롤 갭(8유닛) 뒤로 인코딩"
    );
    assert_eq!(
        para.char_count, 13,
        "char_count = 텍스트(4) + 컨트롤(8) + 문단끝(1)"
    );
}

#[test]
fn test_merge_from_ctrl_data_alignment() {
    // ctrl_data_records[i] ↔ controls[i] 인덱스 정렬 유지
    let mut para1 = Paragraph {
        text: "A".to_string(),
        char_count: 10,        // 1 + 8 + 1
        char_offsets: vec![8], // 선두 갭 8 = 컨트롤 1개
        controls: vec![make_picture_control()],
        ctrl_data_records: vec![], // 레코드 없음 (길이 < controls)
        has_para_text: true,
        ..Default::default()
    };

    let para2 = Paragraph {
        text: String::new(),
        char_count: 9,
        controls: vec![make_picture_control()],
        ctrl_data_records: vec![Some(vec![1, 2, 3])],
        has_para_text: true,
        ..Default::default()
    };

    para1.merge_from(&para2);

    assert_eq!(para1.controls.len(), 2);
    assert_eq!(
        para1.ctrl_data_records,
        vec![None, Some(vec![1, 2, 3])],
        "self는 None 패딩, other의 CTRL_DATA는 인덱스 정렬 유지"
    );
}

#[test]
fn test_merge_from_text_with_mid_control() {
    // 양쪽 모두 중간 갭 컨트롤 보유 → 위치 보존
    let mut para1 = Paragraph {
        text: "AB".to_string(),
        char_count: 11,           // 2 + 8 + 1
        char_offsets: vec![0, 9], // A(0) [컨트롤 갭 8] B(9)
        controls: vec![make_picture_control()],
        has_para_text: true,
        ..Default::default()
    };

    let para2 = Paragraph {
        text: "CD".to_string(),
        char_count: 11,
        char_offsets: vec![0, 9], // C(0) [컨트롤 갭 8] D(9)
        controls: vec![make_picture_control()],
        has_para_text: true,
        ..Default::default()
    };

    para1.merge_from(&para2);

    assert_eq!(para1.text, "ABCD");
    assert_eq!(para1.controls.len(), 2);
    assert_eq!(para1.char_offsets, vec![0, 9, 10, 19]);
    assert_eq!(
        para1.control_text_positions(),
        vec![1, 3],
        "양쪽 중간 컨트롤 위치가 보존되어야 한다"
    );
    assert_eq!(para1.char_count, 21, "4 + 16 + 1");
}

#[test]
fn test_merge_from_field_ranges_ctrl_offset() {
    // other의 field_ranges.control_idx가 병합된 controls 인덱스로 보정되는지
    let mut para1 = Paragraph {
        text: "AB".to_string(),
        char_count: 11,
        char_offsets: vec![0, 9],
        controls: vec![make_picture_control()],
        has_para_text: true,
        ..Default::default()
    };

    let para2 = Paragraph {
        text: "CD".to_string(),
        char_count: 11,
        char_offsets: vec![0, 9],
        controls: vec![make_picture_control()],
        field_ranges: vec![FieldRange {
            start_char_idx: 0,
            end_char_idx: 1,
            control_idx: 0,
            ..Default::default()
        }],
        has_para_text: true,
        ..Default::default()
    };

    para1.merge_from(&para2);

    assert_eq!(para1.field_ranges.len(), 1);
    assert_eq!(
        para1.field_ranges[0].control_idx, 1,
        "control_idx는 병합 전 self.controls.len()만큼 보정"
    );
    assert_eq!(para1.field_ranges[0].start_char_idx, 2);
    assert_eq!(para1.field_ranges[0].end_char_idx, 3);
}

#[test]
fn test_split_and_merge_roundtrip() {
    let mut para = Paragraph {
        text: "안녕하세요".to_string(),
        char_count: 6,
        char_offsets: vec![0, 1, 2, 3, 4],
        char_shapes: vec![CharShapeRef {
            start_pos: 0,
            char_shape_id: 1,
        }],
        line_segs: vec![LineSeg {
            text_start: 0,
            ..Default::default()
        }],
        ..Default::default()
    };

    // 분리 후 재병합 → 원본 텍스트 복원
    let new_para = para.split_at(2);
    assert_eq!(para.text, "안녕");
    assert_eq!(new_para.text, "하세요");

    para.merge_from(&new_para);
    assert_eq!(para.text, "안녕하세요");
    assert_eq!(para.char_offsets, vec![0, 1, 2, 3, 4]);
}

#[test]
fn test_undo_split_moves_merged_clickhere_field_to_restored_paragraph() {
    // 문단 병합 뒤 undo가 split_at(병합 지점)을 호출하는 경로를 재현한다.
    // 두 번째 문단의 Field와 FieldRange는 복원된 새 문단에 함께 남아야 한다.
    let mut merged = Paragraph {
        text: "AB".to_string(),
        char_count: 3,
        char_offsets: vec![0, 1],
        has_para_text: true,
        ..Default::default()
    };
    let field_paragraph = Paragraph {
        text: "CD".to_string(),
        char_count: 11,
        // Field 하나가 첫 텍스트 앞의 8 code unit을 점유한다.
        char_offsets: vec![8, 9],
        controls: vec![Control::Field(crate::model::control::Field {
            field_type: crate::model::control::FieldType::ClickHere,
            ..Default::default()
        })],
        ctrl_data_records: vec![Some(vec![0x24, 0x17])],
        field_ranges: vec![FieldRange {
            start_char_idx: 0,
            end_char_idx: 2,
            control_idx: 0,
            ..Default::default()
        }],
        has_para_text: true,
        ..Default::default()
    };

    let merge_pos = merged.merge_from(&field_paragraph);
    assert_eq!(merge_pos, 2);

    let restored = merged.split_at(merge_pos);

    assert!(merged.field_ranges.is_empty());
    assert!(merged.controls.is_empty());
    assert_eq!(restored.text, "CD");
    assert!(matches!(restored.controls.as_slice(), [Control::Field(_)]));
    assert_eq!(restored.ctrl_data_records, vec![Some(vec![0x24, 0x17])]);
    assert_eq!(
        restored
            .field_ranges
            .iter()
            .map(|range| (range.start_char_idx, range.end_char_idx, range.control_idx))
            .collect::<Vec<_>>(),
        vec![(0, 2, 0)]
    );
    assert_ne!(restored.control_mask & (1 << 0x0003), 0);
    assert_ne!(restored.control_mask & (1 << 0x0004), 0);
}

#[test]
fn test_split_moves_field_with_range_without_consuming_visible_offset() {
    let mut para = Paragraph {
        text: "AABB".to_string(),
        char_count: 13,
        char_offsets: vec![0, 1, 2, 3],
        controls: vec![Control::Field(crate::model::control::Field {
            field_type: crate::model::control::FieldType::ClickHere,
            ..Default::default()
        })],
        field_ranges: vec![FieldRange {
            start_char_idx: 2,
            end_char_idx: 4,
            control_idx: 0,
            ..Default::default()
        }],
        has_para_text: true,
        ..Default::default()
    };

    // Field는 새 문단으로 이관되지만, split offset 2는 보이는 "AA" 뒤여야 한다.
    let restored = para.split_at(2);

    assert_eq!(para.text, "AA");
    assert!(para.controls.is_empty());
    assert!(para.field_ranges.is_empty());
    assert_eq!(restored.text, "BB");
    assert!(matches!(restored.controls.as_slice(), [Control::Field(_)]));
    assert_eq!(
        restored
            .field_ranges
            .iter()
            .map(|range| (range.start_char_idx, range.end_char_idx, range.control_idx))
            .collect::<Vec<_>>(),
        vec![(0, 2, 0)]
    );
}

#[test]
fn test_merge_undo_restores_second_paragraph_meta() {
    // 병합 undo 는 split_at 으로 문단을 되살리는데, 새 문단의 메타데이터는 앞 문단에서
    // 상속되므로 사라진 문단의 원래 값을 재현할 수 없다. capture_meta/apply_meta 로
    // 되돌린다 (Task #2342).
    let mut first = Paragraph {
        text: "AB".to_string(),
        char_count: 3,
        char_offsets: vec![0, 1],
        para_shape_id: 10,
        style_id: 1,
        raw_header_extra: vec![0, 0, 0, 0, 0, 0, 0xAA, 0xAA, 0xAA, 0xAA],
        has_para_text: true,
        ..Default::default()
    };
    let second = Paragraph {
        text: "C\tD".to_string(),
        char_count: 4,
        char_offsets: vec![0, 1, 2],
        para_shape_id: 20,
        style_id: 5,
        column_type: ColumnBreakType::Page,
        raw_break_type: 0x04,
        numbering_restart: Some(NumberingRestart::NewStart(7)),
        raw_header_extra: vec![0, 0, 0, 0, 0, 0, 0xBB, 0xBB, 0xBB, 0xBB],
        tab_extended: vec![[100, 0, 0x0200, 0, 0, 0, 9]],
        has_para_text: true,
        ..Default::default()
    };
    let meta = second.capture_meta();

    let merge_pos = first.merge_from(&second);
    let mut restored = first.split_at(merge_pos);

    // apply_meta 이전: split_at 의 Enter 시맨틱대로 앞 문단 값을 상속한다.
    assert_eq!(restored.para_shape_id, 10);
    assert_eq!(restored.style_id, 1);

    restored.apply_meta(meta);

    assert_eq!(restored.text, "C\tD");
    assert_eq!(restored.para_shape_id, 20);
    assert_eq!(restored.style_id, 5);
    assert_eq!(restored.column_type, ColumnBreakType::Page);
    assert_eq!(restored.raw_break_type, 0x04);
    assert_eq!(
        restored.numbering_restart,
        Some(NumberingRestart::NewStart(7))
    );
    assert_eq!(
        restored.raw_header_extra,
        vec![0, 0, 0, 0, 0, 0, 0xBB, 0xBB, 0xBB, 0xBB]
    );
    assert_eq!(restored.tab_extended, vec![[100, 0, 0x0200, 0, 0, 0, 9]]);

    // 앞 문단은 자기 값을 유지한다.
    assert_eq!(first.para_shape_id, 10);
    assert_eq!(
        first.raw_header_extra,
        vec![0, 0, 0, 0, 0, 0, 0xAA, 0xAA, 0xAA, 0xAA]
    );
}

#[test]
fn test_char_shape_id_at() {
    let para = Paragraph {
        text: "ABCDE".to_string(),
        char_offsets: vec![0, 1, 2, 3, 4],
        char_shapes: vec![
            CharShapeRef {
                start_pos: 0,
                char_shape_id: 10,
            },
            CharShapeRef {
                start_pos: 2,
                char_shape_id: 20,
            },
        ],
        ..Default::default()
    };
    assert_eq!(para.char_shape_id_at(0), Some(10));
    assert_eq!(para.char_shape_id_at(1), Some(10));
    assert_eq!(para.char_shape_id_at(2), Some(20));
    assert_eq!(para.char_shape_id_at(4), Some(20));
}

#[test]
fn test_apply_char_shape_range_full() {
    // 전체 범위 적용
    let mut para = Paragraph {
        text: "ABCDE".to_string(),
        char_offsets: vec![0, 1, 2, 3, 4],
        char_shapes: vec![CharShapeRef {
            start_pos: 0,
            char_shape_id: 10,
        }],
        ..Default::default()
    };
    para.apply_char_shape_range(0, 5, 99);
    assert_eq!(para.char_shapes.len(), 1);
    assert_eq!(para.char_shapes[0].char_shape_id, 99);
    assert_eq!(para.char_shapes[0].start_pos, 0);
}

#[test]
fn test_apply_char_shape_range_left_partial() {
    // 왼쪽 부분만 변경: [0,2) → 99, [2,5) → 10 유지
    let mut para = Paragraph {
        text: "ABCDE".to_string(),
        char_offsets: vec![0, 1, 2, 3, 4],
        char_shapes: vec![CharShapeRef {
            start_pos: 0,
            char_shape_id: 10,
        }],
        ..Default::default()
    };
    para.apply_char_shape_range(0, 2, 99);
    assert_eq!(para.char_shapes.len(), 2);
    assert_eq!(para.char_shapes[0].char_shape_id, 99);
    assert_eq!(para.char_shapes[0].start_pos, 0);
    assert_eq!(para.char_shapes[1].char_shape_id, 10);
    assert_eq!(para.char_shapes[1].start_pos, 2);
}

#[test]
fn test_apply_char_shape_range_right_partial() {
    // 오른쪽 부분만 변경: [0,2) → 10 유지, [2,5) → 99
    let mut para = Paragraph {
        text: "ABCDE".to_string(),
        char_offsets: vec![0, 1, 2, 3, 4],
        char_shapes: vec![CharShapeRef {
            start_pos: 0,
            char_shape_id: 10,
        }],
        ..Default::default()
    };
    para.apply_char_shape_range(2, 5, 99);
    assert_eq!(para.char_shapes.len(), 2);
    assert_eq!(para.char_shapes[0].char_shape_id, 10);
    assert_eq!(para.char_shapes[0].start_pos, 0);
    assert_eq!(para.char_shapes[1].char_shape_id, 99);
    assert_eq!(para.char_shapes[1].start_pos, 2);
}

#[test]
fn test_apply_char_shape_range_seeds_empty_shape_refs() {
    // 표 셀처럼 텍스트/오프셋은 있지만 글자 모양 ref가 비어 있는 문단도
    // 범위 서식을 적용할 수 있어야 한다.
    let mut para = Paragraph {
        text: "ABCDE".to_string(),
        char_offsets: vec![0, 1, 2, 3, 4],
        char_shapes: vec![],
        ..Default::default()
    };

    para.apply_char_shape_range(1, 4, 99);

    assert_eq!(para.char_shapes.len(), 3);
    assert_eq!(para.char_shapes[0].char_shape_id, 0);
    assert_eq!(para.char_shapes[0].start_pos, 0);
    assert_eq!(para.char_shapes[1].char_shape_id, 99);
    assert_eq!(para.char_shapes[1].start_pos, 1);
    assert_eq!(para.char_shapes[2].char_shape_id, 0);
    assert_eq!(para.char_shapes[2].start_pos, 4);
}

#[test]
fn test_apply_char_shape_range_middle() {
    // 중간 부분 변경: [1,3) → 99
    let mut para = Paragraph {
        text: "ABCDE".to_string(),
        char_offsets: vec![0, 1, 2, 3, 4],
        char_shapes: vec![CharShapeRef {
            start_pos: 0,
            char_shape_id: 10,
        }],
        ..Default::default()
    };
    para.apply_char_shape_range(1, 3, 99);
    assert_eq!(para.char_shapes.len(), 3);
    assert_eq!(para.char_shapes[0].char_shape_id, 10);
    assert_eq!(para.char_shapes[0].start_pos, 0);
    assert_eq!(para.char_shapes[1].char_shape_id, 99);
    assert_eq!(para.char_shapes[1].start_pos, 1);
    assert_eq!(para.char_shapes[2].char_shape_id, 10);
    assert_eq!(para.char_shapes[2].start_pos, 3);
}

#[test]
fn test_apply_char_shape_range_multi_segment() {
    // 여러 세그먼트에 걸쳐 적용
    let mut para = Paragraph {
        text: "ABCDE".to_string(),
        char_offsets: vec![0, 1, 2, 3, 4],
        char_shapes: vec![
            CharShapeRef {
                start_pos: 0,
                char_shape_id: 10,
            },
            CharShapeRef {
                start_pos: 2,
                char_shape_id: 20,
            },
            CharShapeRef {
                start_pos: 4,
                char_shape_id: 30,
            },
        ],
        ..Default::default()
    };
    // [1,4) 범위에 99 적용 → 10 + 20 일부 + 30 앞부분
    para.apply_char_shape_range(1, 4, 99);
    assert_eq!(para.char_shapes.len(), 3);
    assert_eq!(para.char_shapes[0].char_shape_id, 10);
    assert_eq!(para.char_shapes[0].start_pos, 0);
    assert_eq!(para.char_shapes[1].char_shape_id, 99);
    assert_eq!(para.char_shapes[1].start_pos, 1);
    assert_eq!(para.char_shapes[2].char_shape_id, 30);
    assert_eq!(para.char_shapes[2].start_pos, 4);
}

#[test]
fn test_apply_char_shape_range_merge_same_id() {
    // 같은 ID로 적용하면 병합됨
    let mut para = Paragraph {
        text: "ABCDE".to_string(),
        char_offsets: vec![0, 1, 2, 3, 4],
        char_shapes: vec![
            CharShapeRef {
                start_pos: 0,
                char_shape_id: 10,
            },
            CharShapeRef {
                start_pos: 2,
                char_shape_id: 20,
            },
        ],
        ..Default::default()
    };
    // [2,5) 범위에 10 적용 → 전체가 10으로 병합
    para.apply_char_shape_range(2, 5, 10);
    assert_eq!(para.char_shapes.len(), 1);
    assert_eq!(para.char_shapes[0].char_shape_id, 10);
}

#[test]
fn test_apply_char_shape_after_sequential_insert() {
    // 새 문서에서 문자를 하나씩 입력한 후 중간에 숫자를 삽입하고 윗첨자 적용하는 시나리오
    let mut para = Paragraph {
        text: String::new(),
        char_offsets: vec![],
        char_shapes: vec![CharShapeRef {
            start_pos: 0,
            char_shape_id: 10,
        }],
        ..Default::default()
    };

    // 한글 문자 7개 순차 입력: "가나다라마바사"
    for (i, ch) in "가나다라마바사".chars().enumerate() {
        para.insert_text_at(i, &ch.to_string());
    }
    assert_eq!(para.text, "가나다라마바사");
    assert_eq!(para.char_offsets.len(), 7);

    // 위치 2에 "123" 삽입 → "가나123다라마바사"
    para.insert_text_at(2, "1");
    para.insert_text_at(3, "2");
    para.insert_text_at(4, "3");
    assert_eq!(para.text, "가나123다라마바사");
    assert_eq!(para.char_offsets.len(), 10);

    // "123" (chars 2-5)에 윗첨자 적용
    para.apply_char_shape_range(2, 5, 99);

    // 결과: [원본(0), 윗첨자(2), 원본(5)] 3개 세그먼트
    eprintln!("char_shapes count: {}", para.char_shapes.len());
    for (i, cs) in para.char_shapes.iter().enumerate() {
        eprintln!("  [{}] pos={} id={}", i, cs.start_pos, cs.char_shape_id);
    }
    assert_eq!(
        para.char_shapes.len(),
        3,
        "should have 3 segments: original, superscript, original"
    );
    assert_eq!(para.char_shapes[0].char_shape_id, 10); // 가나
    assert_eq!(para.char_shapes[0].start_pos, 0);
    assert_eq!(para.char_shapes[1].char_shape_id, 99); // 123
    assert_eq!(para.char_shapes[1].start_pos, 2);
    assert_eq!(para.char_shapes[2].char_shape_id, 10); // 다라마바사
    assert_eq!(para.char_shapes[2].start_pos, 5);
}

#[test]
fn test_control_text_positions_empty() {
    let para = Paragraph::default();
    assert_eq!(para.control_text_positions(), Vec::<usize>::new());
}

#[test]
fn test_control_text_positions_no_offsets_inline_sequential() {
    let para = Paragraph {
        text: String::new(),
        char_offsets: vec![],
        controls: vec![
            Control::Table(Box::<Table>::default()),
            Control::Table(Box::<Table>::default()),
        ],
        ..Default::default()
    };
    // 인라인 컨트롤 2개: 첫 번째 push 0 후 pos += 1, 두 번째 push 1
    assert_eq!(para.control_text_positions(), vec![0, 1]);
}

#[test]
fn test_control_text_positions_gap_between_chars() {
    // text = "AB", char_offsets = [0, 9] → 'A'(width 1) 와 'B' 사이 8 unit 갭 = inline ctrl 1개
    let para = Paragraph {
        text: "AB".to_string(),
        char_offsets: vec![0, 9],
        controls: vec![Control::Table(Box::<Table>::default())],
        ..Default::default()
    };
    // controls[0] = 'A' 다음 character index 1
    assert_eq!(para.control_text_positions(), vec![1]);
}

#[test]
fn test_control_utf16_positions_reconstructs_a_shared_control_gap() {
    // Two controls share the visible-text boundary before B. The raw stream
    // has their distinct 8-unit control slots at 1 and 9 before B at 17.
    let para = Paragraph {
        text: "AB".to_string(),
        char_offsets: vec![0, 17],
        controls: vec![
            Control::Table(Box::<Table>::default()),
            Control::Table(Box::<Table>::default()),
        ],
        ..Default::default()
    };

    assert_eq!(para.control_text_positions(), vec![1, 1]);
    assert_eq!(para.control_utf16_positions(), vec![1, 9]);
}

#[test]
fn test_control_text_positions_gap_before() {
    // text = "A", char_offsets = [8] → 'A' 앞에 8 unit 갭 = inline ctrl 1개
    let para = Paragraph {
        text: "A".to_string(),
        char_offsets: vec![8],
        controls: vec![Control::Table(Box::<Table>::default())],
        ..Default::default()
    };
    // controls[0] = 'A' 이전 character index 0
    assert_eq!(para.control_text_positions(), vec![0]);
}

#[test]
fn test_control_text_positions_surrogate_pair_char_width() {
    // text = "🎉A": '🎉'(U+1F389, surrogate pair, UTF-16 width=2) + 'A'(width=1)
    // char_offsets = [0, 17] → 사이 gap = 17 - 0 - 2(surrogate width) = 15 = inline ctrl 1개
    // controls 2 개로 width 분기 boundary 검증:
    //   - width=2 정상: gap=15, n_ctrls=1, push position 1, fill last position chars.len()=2 → [1, 2]
    //   - width=1 버그: gap=16, n_ctrls=2, push position 1 두 번 → [1, 1] (다른 결과)
    let para = Paragraph {
        text: "🎉A".to_string(),
        char_offsets: vec![0, 17],
        controls: vec![
            Control::Table(Box::<Table>::default()),
            Control::Table(Box::<Table>::default()),
        ],
        ..Default::default()
    };
    assert_eq!(para.control_text_positions(), vec![1, 2]);
}

#[test]
fn test_control_text_positions_no_offsets_non_inline_skipped() {
    // `char_offsets` 비어있는 폴백 경로에서 비인라인 컨트롤 (Bookmark) 은 pos 증가시키지 않음.
    // [Bookmark, Table, Bookmark] →
    //   - Bookmark: push pos=0, 비인라인이라 pos 유지 (0)
    //   - Table:    push pos=0, 인라인이라 pos += 1 (= 1)
    //   - Bookmark: push pos=1, 비인라인이라 pos 유지
    // 결과: [0, 0, 1]
    let para = Paragraph {
        text: String::new(),
        char_offsets: vec![],
        controls: vec![
            Control::Bookmark(Bookmark::default()),
            Control::Table(Box::<Table>::default()),
            Control::Bookmark(Bookmark::default()),
        ],
        ..Default::default()
    };
    assert_eq!(para.control_text_positions(), vec![0, 0, 1]);
}

#[test]
fn test_utf16_pos_to_char_idx_empty_offsets() {
    // char_offsets 가 비어있으면 unwrap_or(char_offsets.len()) = 0 반환.
    let para = Paragraph::default();
    assert_eq!(para.utf16_pos_to_char_idx(0), 0);
    assert_eq!(para.utf16_pos_to_char_idx(100), 0);
}

#[test]
fn test_utf16_pos_to_char_idx_zero_returns_first() {
    // utf16_pos = 0 → 첫 entry (offsets[0] = 0 >= 0) 의 인덱스 0.
    let para = Paragraph {
        text: "ABC".to_string(),
        char_offsets: vec![0, 1, 2],
        ..Default::default()
    };
    assert_eq!(para.utf16_pos_to_char_idx(0), 0);
}

#[test]
fn test_utf16_pos_to_char_idx_exact_match() {
    // offsets 안의 정확한 값일 때 해당 인덱스 반환.
    let para = Paragraph {
        text: "ABC".to_string(),
        char_offsets: vec![0, 1, 2],
        ..Default::default()
    };
    assert_eq!(para.utf16_pos_to_char_idx(1), 1);
    assert_eq!(para.utf16_pos_to_char_idx(2), 2);
}

#[test]
fn test_utf16_pos_to_char_idx_between_offsets() {
    // offsets 사이 값일 때 첫 entry >= utf16_pos 인 인덱스 반환.
    // offsets = [0, 1, 3] (2번째 codepoint 는 SMP) → utf16_pos=2 는 첫
    // entry >=2 인 3 의 인덱스 2.
    let para = Paragraph {
        text: "A🎉".to_string(),
        char_offsets: vec![0, 1, 3],
        ..Default::default()
    };
    assert_eq!(para.utf16_pos_to_char_idx(2), 2);
}

#[test]
fn test_utf16_pos_to_char_idx_beyond_end_returns_len() {
    // utf16_pos 가 모든 entry 보다 크면 char_offsets.len() (텍스트 끝).
    let para = Paragraph {
        text: "ABC".to_string(),
        char_offsets: vec![0, 1, 2],
        ..Default::default()
    };
    assert_eq!(para.utf16_pos_to_char_idx(3), 3);
    assert_eq!(para.utf16_pos_to_char_idx(100), 3);
}

#[test]
fn test_utf16_pos_to_char_idx_surrogate_pair_midpoint() {
    // text = "🎉A" → offsets = [0, 2] (🎉 가 UTF-16 width=2). utf16_pos=1
    // (surrogate pair 의 low half) 도 첫 entry >=1 인 2 의 인덱스 1 반환 —
    // 다음 codepoint 시작 위치로 정규화.
    let para = Paragraph {
        text: "🎉A".to_string(),
        char_offsets: vec![0, 2],
        ..Default::default()
    };
    assert_eq!(para.utf16_pos_to_char_idx(0), 0);
    assert_eq!(para.utf16_pos_to_char_idx(1), 1);
    assert_eq!(para.utf16_pos_to_char_idx(2), 1);
    assert_eq!(para.utf16_pos_to_char_idx(3), 2); // beyond end
}

#[test]
fn shift_for_inline_control_insert_moves_line_starts_too() {
    // [#4347] 줄 시작(`text_start`)도 char_offsets 와 같은 UTF-16 좌표계다. 함께 밀지 않으면
    // 저장된 줄 나눔만 8 만큼 어긋난 채 남고, 그 문단을 다시 조판하는 순간 값이 튄다 —
    // 원인이 삽입이 아닌 곳(그림 배치 토글)에서 찾아진다.
    let mut para = Paragraph {
        text: "0123456789".to_string(),
        char_offsets: (0..10).collect(),
        char_count: 10,
        line_segs: vec![
            LineSeg {
                text_start: 0,
                ..Default::default()
            },
            LineSeg {
                text_start: 4,
                ..Default::default()
            },
        ],
        ..Default::default()
    };

    para.shift_for_inline_control_insert(0, 0);

    // 첫 줄은 문단 시작에 고정한다 — 넣은 컨트롤이 그 줄에 든다.
    assert_eq!(para.line_segs[0].text_start, 0);
    // 뒤 줄은 char_offsets 와 같은 만큼 밀린다.
    assert_eq!(para.line_segs[1].text_start, 12);
    assert_eq!(para.char_offsets[4], 12);
}

#[test]
fn shift_for_inline_control_insert_leaves_earlier_lines_alone() {
    // 삽입 지점 **앞** 줄은 그대로다. 뒤 줄만 밀린다.
    let mut para = Paragraph {
        text: "0123456789".to_string(),
        char_offsets: (0..10).collect(),
        char_count: 10,
        line_segs: vec![
            LineSeg {
                text_start: 0,
                ..Default::default()
            },
            LineSeg {
                text_start: 4,
                ..Default::default()
            },
            LineSeg {
                text_start: 8,
                ..Default::default()
            },
        ],
        ..Default::default()
    };

    para.shift_for_inline_control_insert(0, 6);

    assert_eq!(para.line_segs[0].text_start, 0);
    assert_eq!(para.line_segs[1].text_start, 4);
    assert_eq!(para.line_segs[2].text_start, 16);
}

// [hwpx-cowork] 2026-12-14 한/글 2022 실측: 형광펜이 칠한 글을 모두 지우면 형광펜 짝도 없어진다(빈 짝을 남기지 않음).
fn markpen_para(marks: &[(usize, bool)]) -> Paragraph {
    Paragraph {
        text: "가나다라".to_string(),
        char_count: 4,
        char_offsets: vec![0, 1, 2, 3],
        char_shapes: vec![CharShapeRef { start_pos: 0, char_shape_id: 1 }],
        markpen_marks: marks
            .iter()
            .map(|&(at, open)| MarkpenMark {
                char_idx: at,
                color: open.then(|| "#FFFF00".to_string()),
                utf16_pos: Some(at as u32),
            })
            .collect(),
        ..Default::default()
    }
}

#[test]
fn deleting_all_highlighted_text_drops_the_markpen_pair() {
    // '나다'에 형광펜 — 그 둘을 지우면 짝이 사라진다(지운 범위가 형광펜보다 넓어도)
    for (from, count) in [(1, 2), (0, 3), (1, 3), (0, 4)] {
        let mut para = markpen_para(&[(1, true), (3, false)]);
        para.delete_text_at(from, count);
        assert!(para.markpen_marks.is_empty(), "{from}+{count}: {:?}", para.markpen_marks);
    }
    // 일부만 지우면 남은 글에 그대로
    let mut para = markpen_para(&[(1, true), (3, false)]);
    para.delete_text_at(1, 1);
    assert_eq!(para.markpen_marks.iter().map(|m| m.utf16_pos).collect::<Vec<_>>(), [Some(1), Some(2)]);
    // 형광펜 밖 글만 지우면 자리만 당긴다
    let mut para = markpen_para(&[(1, true), (3, false)]);
    para.delete_text_at(0, 1);
    assert_eq!(para.markpen_marks.iter().map(|m| m.utf16_pos).collect::<Vec<_>>(), [Some(0), Some(2)]);
    // 처음부터 빈 짝(원본 그대로)은 다른 글을 지워도 남긴다 — 이 지우기가 만든 빈 짝만 뺀다
    let mut para = markpen_para(&[(2, true), (2, false), (3, true), (4, false)]);
    para.delete_text_at(3, 1);
    assert_eq!(para.markpen_marks.iter().map(|m| (m.utf16_pos, m.color.is_some())).collect::<Vec<_>>(),
        [(Some(2), true), (Some(2), false)]);
}

// [hwpx-cowork] 2026-12-15 문단 합치기 되돌리기 — '가나[새 번호]다라' 문단을 앞 문단에 합쳤다가 합친 자리에서 다시 가르면
// [새 번호] 부호는 그 글(뒤 문단)과 함께 돌아가야 한다. 예전에는 '옮기는 개체'가 아니라 앞 문단 끝에 남았다
// (한/글 2022 대조 codes_hangul_all p7 끝 Delete 뒤 되돌리기 — artifacts/caret-codes-20261215/save-cmp).
#[test]
fn test_merge_then_split_returns_code_after_split_point() {
    use crate::model::control::NewNumber;
    let mut front = Paragraph {
        text: "AB".to_string(),
        char_count: 3,
        char_offsets: vec![0, 1],
        char_shapes: vec![CharShapeRef { start_pos: 0, char_shape_id: 1 }],
        ..Default::default()
    };
    // '가나' 뒤(UTF-16 2..10)에 [새 번호] 부호, 그 뒤 '다라'
    let back = Paragraph {
        text: "가나다라".to_string(),
        char_count: 13,
        char_offsets: vec![0, 1, 10, 11],
        char_shapes: vec![CharShapeRef { start_pos: 0, char_shape_id: 1 }],
        controls: vec![Control::NewNumber(NewNumber::default())],
        ..Default::default()
    };
    assert_eq!(back.control_text_positions(), vec![2]);
    let at = front.merge_from(&back);
    assert_eq!(at, 2);
    assert_eq!(front.text, "AB가나다라");
    assert_eq!(front.control_text_positions(), vec![4]);

    let restored = front.split_at(at);
    assert_eq!(front.text, "AB");
    assert!(front.controls.is_empty(), "앞 문단에 부호가 남으면 안 된다");
    assert_eq!(restored.text, "가나다라");
    assert_eq!(restored.controls.len(), 1);
    assert!(matches!(restored.controls[0], Control::NewNumber(_)));
    assert_eq!(restored.control_text_positions(), vec![2]);
}

// 반례: 나누는 자리 앞 글자 사이의 부호는 앞 문단에 남는다
#[test]
fn test_split_keeps_code_before_split_point() {
    use crate::model::control::NewNumber;
    let mut para = Paragraph {
        text: "가나다라".to_string(),
        char_count: 13,
        char_offsets: vec![0, 9, 10, 11],
        char_shapes: vec![CharShapeRef { start_pos: 0, char_shape_id: 1 }],
        controls: vec![Control::NewNumber(NewNumber::default())],
        ..Default::default()
    };
    assert_eq!(para.control_text_positions(), vec![1]);
    let tail = para.split_at(3);
    assert_eq!(para.text, "가나다");
    assert_eq!(para.controls.len(), 1);
    assert_eq!(tail.text, "라");
    assert!(tail.controls.is_empty());
}

// [hwpx-cowork] 2026-12-15 메모·누름틀 안 Enter(필드가 두 문단에 걸침) 뒤 합치면 다시 한 문단 안 필드다
// (한/글 2022 대조 codes_hangul_all p7 메모 안·p11 빈 누름틀 안 Enter → Ctrl+Z — artifacts/caret-codes-20261215/save-cmp r5).
fn split_field_pair(field_type: FieldType, front_text: &str, back_text: &str, end_at: usize) -> (Paragraph, Paragraph) {
    use crate::model::control::Field;
    let n = front_text.chars().count();
    let front = Paragraph {
        text: front_text.to_string(),
        char_count: n as u32 + 8 + 1,
        char_offsets: (0..n as u32).collect(),
        char_shapes: vec![CharShapeRef { start_pos: 0, char_shape_id: 1 }],
        // 시작 표지는 앞 문단 끝 틈(같은 문단 field_ranges 없음)
        controls: vec![Control::Field(Field { field_type, field_id: 77, ..Default::default() })],
        ..Default::default()
    };
    let m = back_text.chars().count() as u32;
    let back = Paragraph {
        text: back_text.to_string(),
        char_count: m + 8 + 1,
        char_offsets: (0..m).map(|i| if (i as usize) < end_at { i } else { i + 8 }).collect(),
        char_shapes: vec![CharShapeRef { start_pos: 0, char_shape_id: 1 }],
        orphan_field_ends: vec![OrphanFieldEnd { char_idx: end_at, begin_id_ref: 77, field_id: 78, begin_ctrl_id: 0, memo_index: 0 }],
        ..Default::default()
    };
    (front, back)
}

#[test]
fn test_merge_rejoins_memo_split_by_enter() {
    let (mut front, back) = split_field_pair(FieldType::Memo, "가나", "마바다라", 2);
    assert_eq!(front.control_text_positions(), vec![2]);
    let count_before = front.char_count + back.char_count - 1;
    front.merge_from(&back);
    assert_eq!(front.text, "가나마바다라");
    assert!(front.orphan_field_ends.is_empty(), "끝 표지는 다단락 끝으로 남지 않는다");
    assert_eq!(front.field_ranges.len(), 1);
    let r = &front.field_ranges[0];
    assert_eq!((r.start_char_idx, r.end_char_idx, r.control_idx, r.end_field_id), (2, 4, 0, 78));
    assert_eq!(front.char_count, count_before, "두 표지의 칸 수는 그대로");
}

#[test]
fn test_merge_rejoins_empty_click_here_split_by_enter() {
    let (mut front, back) = split_field_pair(FieldType::ClickHere, "가나", "다라", 0);
    front.merge_from(&back);
    assert!(front.orphan_field_ends.is_empty());
    let r = &front.field_ranges[0];
    assert_eq!((r.start_char_idx, r.end_char_idx, r.inner_slot_count), (2, 2, 0));
}

// 하이퍼링크·계산식·책갈피·사용자 정보·메일 머지도 Enter 로 걸치고(한/글 2022 실측 save-cmp out/h-fields.json p25~p43 k4) 합치면 다시 잇는다
#[test]
fn test_merge_rejoins_other_fields_split_by_enter() {
    for ft in [FieldType::Hyperlink, FieldType::Formula, FieldType::Bookmark, FieldType::UserInfo, FieldType::MailMerge] {
        let (mut front, back) = split_field_pair(ft, "가나마", "바다라", 1);
        front.merge_from(&back);
        assert!(front.orphan_field_ends.is_empty(), "{ft:?}");
        let r = &front.field_ranges[0];
        assert_eq!((r.start_char_idx, r.end_char_idx), (3, 4), "{ft:?}");
    }
}

// 반례: 다른 필드 id 의 다단락 끝이나 걸치지 않는 필드(차례 등)는 잇지 않는다
#[test]
fn test_merge_keeps_unrelated_orphan_field_end() {
    let (mut front, mut back) = split_field_pair(FieldType::Memo, "가나", "마바다라", 2);
    back.orphan_field_ends[0].begin_id_ref = 99;
    front.merge_from(&back);
    assert!(front.field_ranges.is_empty());
    assert_eq!(front.orphan_field_ends.len(), 1);

    let (mut front, back) = split_field_pair(FieldType::TableOfContents, "가나", "마바다라", 2);
    front.merge_from(&back);
    assert!(front.field_ranges.is_empty());
    assert_eq!(front.orphan_field_ends.len(), 1);
}

/// [hwpx-cowork] 모델에 싣지 않은 개체의 자리는 편집을 따라간다 — 앞에 넣은 글만큼 밀리고, 앞에서 나누면 새 문단으로 가고, 둘러싼 글을 지우면
/// 함께 지워진다.
#[test]
fn an_unread_object_follows_the_text_around_it() {
    let unread = |at| UnreadObject { at, char_shape_id: 0, control: Control::Bookmark(Default::default()) };
    let paragraph = || {
        let mut p = Paragraph { char_shapes: vec![CharShapeRef { start_pos: 0, char_shape_id: 0 }], ..Paragraph::new_empty() };
        p.insert_text_at(0, "가나다라");
        p.unread_objects = vec![unread(2)];
        p
    };
    let at = |p: &Paragraph| p.unread_objects.iter().map(|o| o.at).collect::<Vec<_>>();

    let mut p = paragraph();
    p.insert_text_at(1, "마마마");
    assert_eq!(at(&p), [5]);
    p.insert_text_at(7, "바");
    assert_eq!(at(&p), [5]);
    p.delete_text_at(0, 1);
    assert_eq!(at(&p), [4]);
    p.delete_text_at(3, 2);
    assert!(at(&p).is_empty());

    for (split, stays, goes) in [(1, vec![], vec![1]), (2, vec![], vec![0]), (3, vec![2], vec![]), (4, vec![2], vec![])] {
        let mut front = paragraph();
        let mut back = front.split_at(split);
        assert_eq!((at(&front), at(&back)), (stays, goes), "{split}");
        front.merge_from(&back);
        assert_eq!(at(&front), [2], "{split}");
        back.unread_objects.clear();
    }
}

/// 한/글 실측 `st7_edit` 의 여섯 줄 문단: 줄 시작 0·25·49·72·96·119, 글 128자. `rows` = 지금까지 남은 파일 줄 수.
fn six_rows(rows: Option<u32>) -> Paragraph {
    let mut p = Paragraph::default();
    p.insert_text_at(0, &"가".repeat(128));
    p.line_segs = [0, 25, 49, 72, 96, 119]
        .map(|text_start| LineSeg { text_start, line_height: 1500, tag: LineSeg::TAG_SINGLE_SEGMENT_LINE, ..Default::default() })
        .to_vec();
    p.file_rows = rows;
    p
}

/// [hwpx-cowork] 편집 뒤에도 저장 줄로 남는 앞줄 수는 한/글이 남긴 수와 같다(`st7_edit__M`·`v7_short__S4` 의 E·U 편집 — 넣기·지우기, 줄 가운데·
/// 첫 글자·문단 처음과 끝). 앞서 남은 수보다 늘지 않는다.
#[test]
fn an_edit_keeps_the_file_rows_well_above_it() {
    let typed = |at: usize| {
        let mut p = six_rows(None);
        p.insert_text_at(at, "가");
        p.file_rows
    };
    assert_eq!([80, 72, 95, 10, 123, 30, 0, 25].map(typed), [2, 1, 2, 0, 4, 0, 0, 0].map(Some));
    let erased = |at: usize, count: usize| {
        let mut p = six_rows(None);
        p.delete_text_at(at, count);
        p.file_rows
    };
    assert_eq!([(80, 1), (72, 1), (71, 1), (80, 48)].map(|(at, count)| erased(at, count)), [2, 1, 1, 2].map(Some));
    let mut p = six_rows(Some(1));
    p.insert_text_at(123, "가");
    assert_eq!(p.file_rows, Some(1));
    // 글을 고치지 않는 되풀이는 값을 바꾸지 않는다.
    assert_eq!(six_rows(None).clone().file_rows, None);
}

/// [hwpx-cowork] 줄을 갈아 끼우면 값과 끝 자리가 그대로인 앞줄만 파일의 것이다. 세로 자리는 다시 매기는 값이라 견주지 않는다.
#[test]
fn new_rows_keep_only_the_file_rows_they_repeat() {
    let kept = |rows: Option<u32>, change: fn(&mut Vec<LineSeg>)| {
        let mut p = six_rows(rows);
        let mut next = p.line_segs.clone();
        next.iter_mut().for_each(|seg| seg.vertical_pos += 700);
        change(&mut next);
        p.replace_line_segs(next);
        p.file_rows
    };
    assert_eq!(kept(Some(2), |next| next[2].line_height = 1000), Some(2));
    assert_eq!(kept(Some(2), |next| next[1].line_height = 1000), Some(1));
    // 둘째 줄의 시작은 같아도 끝이 달라졌다.
    assert_eq!(kept(Some(2), |next| next[2].text_start = 48), Some(1));
    assert_eq!(kept(Some(4), |next| next.truncate(3)), Some(2));
    // 글을 고치지 않고 줄만 새로 지은 것(문단 모양·폭)은 하나도 안 남는다.
    assert_eq!(kept(None, |_| ()), Some(0));

    let mut front = six_rows(None);
    let back = front.split_at(80);
    assert_eq!((front.file_rows, back.file_rows), (Some(0), Some(0)));
    front.merge_from(&back);
    assert_eq!(front.file_rows, Some(0));
    assert_eq!(Paragraph::new_empty().file_rows, Some(0));
}

#[test]
fn file_segments_are_counted_by_physical_rows() {
    let mut p = six_rows(None);
    // 둘째 줄은 조각 둘.
    p.line_segs[1].tag &= !LineSeg::TAG_LAST_SEGMENT;
    p.line_segs[2].tag &= !LineSeg::TAG_FIRST_SEGMENT;
    assert_eq!(p.physical_rows().collect::<Vec<_>>(), [0..1, 1..3, 3..4, 4..5, 5..6]);
    let count = |rows| Paragraph { file_rows: rows, ..p.clone() }.file_segment_count();
    assert_eq!([None, Some(0), Some(1), Some(2), Some(9)].map(count), [6, 0, 1, 3, 6]);
}
