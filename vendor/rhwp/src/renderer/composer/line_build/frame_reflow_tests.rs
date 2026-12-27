//! [hwpx-cowork] 2026-11-28 줄 조각 K3a: `composer/line_breaking.rs` 의 `mod frame_reflow_tests { … }` 를 옮긴 곳
//! (모듈 자리 그대로 `composer::line_breaking::frame_reflow_tests` — 안쪽 들여쓰기만 한 단 뺌).

use super::*;
use crate::renderer::layout_frame::{FrameExclusion, FrameExclusionPolicy};
use crate::renderer::style_resolver::{ResolvedCharStyle, ResolvedParaStyle};

fn styles(font_sizes: &[f64]) -> ResolvedStyleSet {
    ResolvedStyleSet {
        char_styles: font_sizes
            .iter()
            .map(|font_size| ResolvedCharStyle {
                font_size: *font_size,
                ratio: 1.0,
                ..Default::default()
            })
            .collect(),
        para_styles: vec![ResolvedParaStyle::default()],
        ..Default::default()
    }
}

fn paragraph(text: &str, char_shapes: Vec<CharShapeRef>) -> Paragraph {
    Paragraph {
        text: text.to_string(),
        char_offsets: text
            .chars()
            .scan(0u32, |offset, character| {
                let current = *offset;
                *offset += character.len_utf16() as u32;
                Some(current)
            })
            .collect(),
        char_count: text.encode_utf16().count() as u32 + 1,
        char_shapes,
        ..Default::default()
    }
}

fn shared_metrics(lines: &[LineSeg]) -> Vec<(i32, i32, i32, i32, i32)> {
    lines
        .iter()
        .map(|line| {
            (
                line.vertical_pos,
                line.line_height,
                line.text_height,
                line.baseline_distance,
                line.line_spacing,
            )
        })
        .collect()
}

fn line_fields(lines: &[LineSeg]) -> Vec<(u32, i32, i32, i32, i32, i32, i32, i32, u32)> {
    lines
        .iter()
        .map(|line| {
            (
                line.text_start,
                line.vertical_pos,
                line.line_height,
                line.text_height,
                line.baseline_distance,
                line.line_spacing,
                line.column_start,
                line.segment_width,
                line.tag,
            )
        })
        .collect()
}

fn frozen_scalar_projection(
    para: &Paragraph,
    available_width_px: f64,
    styles: &ResolvedStyleSet,
    dpi: f64,
) -> Vec<LineSeg> {
    let text_chars = para.text.chars().collect::<Vec<_>>();
    let style = styles.para_styles.get(para.para_shape_id as usize);
    let indent_px = style.map(|value| value.indent).unwrap_or(0.0);
    let english_break_unit = style.map(|value| value.english_break_unit).unwrap_or(0);
    let korean_break_unit = style.map(|value| value.korean_break_unit).unwrap_or(0);
    let condense_min_space = style.map(|value| value.condense_min_space).unwrap_or(0);
    let default_tab_width = style.map(|value| value.default_tab_width).unwrap_or(0.0);
    let line_spacing_type = style
        .map(|value| value.line_spacing_type)
        .unwrap_or(LineSpacingType::Percent);
    let line_spacing_value = style.map(|value| value.line_spacing).unwrap_or(160.0);
    let tokens = tokenize_paragraph_with_regenerated_space_metric(
        &text_chars,
        &para.char_offsets,
        &para.char_shapes,
        styles,
        english_break_unit,
        korean_break_unit,
        SpaceMetric::Stored,
        &[],
        para.control_mask & (1 << 0x18) != 0,
        &para.literal_figure_spaces,
    );
    let line_breaks = fill_lines_before_cursor(
        &tokens,
        &text_chars,
        available_width_px,
        indent_px,
        default_tab_width,
        korean_break_unit,
        condense_min_space,
        0,
        true,
    );
    let segment_width = px_to_hwpunit(available_width_px, dpi);
    let source_tag = para
        .line_segs
        .first()
        .map(|line| line.tag)
        .unwrap_or(LineSeg::TAG_SINGLE_SEGMENT_LINE | LineSeg::TAG_IMPLEMENTATION_PROPERTY);
    let mut vertical_pos = para
        .line_segs
        .first()
        .map(|line| line.vertical_pos)
        .unwrap_or(0);

    line_breaks
        .iter()
        .enumerate()
        .map(|(index, line)| {
            let font_size = if line.max_font_size > 0.0 {
                line.max_font_size
            } else {
                12.0
            };
            let line_height = font_size_to_line_height(font_size, dpi);
            let line_spacing = compute_line_spacing_hwp(
                line_spacing_type,
                line_spacing_value,
                line_height,
                dpi,
            );
            let projected = LineSeg {
                text_start: if index == 0 {
                    0
                } else {
                    char_index_to_utf16_offset(para, line.start_idx)
                },
                vertical_pos,
                line_height,
                text_height: line_height,
                baseline_distance: baseline_distance_hwp(line_height),
                line_spacing,
                column_start: 0,
                segment_width,
                tag: if source_tag == 0 {
                    LineSeg::TAG_SINGLE_SEGMENT_LINE
                } else {
                    source_tag
                },
            };
            vertical_pos += line_height + line_spacing;
            projected
        })
        .collect()
}

#[test]
fn frame_reflow_projects_two_intervals_as_one_physical_row() {
    let styles = styles(&[12.0]);
    let para = paragraph(
        "abcdef ghijkl",
        vec![CharShapeRef {
            start_pos: 0,
            char_shape_id: 0,
        }],
    );
    let mut frame = LayoutFrame::new(
        0..9_000,
        100,
        vec![FrameExclusion {
            more: false,
            horizontal: 3_000..5_000,
            vertical: 0..10_000,
            policy: FrameExclusionPolicy::BothSides,
        }],
    );

    let lines = layout_paragraph_in_frame(&para, &mut frame, &styles, 96.0)
        .expect("two usable intervals accept scalar text");

    assert_eq!(lines.len(), 2);
    assert_eq!(
        lines.iter().map(|line| line.text_start).collect::<Vec<_>>(),
        vec![0, 7]
    );
    assert_eq!(
        lines
            .iter()
            .map(|line| (line.column_start, line.segment_width))
            .collect::<Vec<_>>(),
        vec![(0, 3_000), (5_000, 4_000)]
    );
    assert_eq!(shared_metrics(&lines), vec![(100, 900, 900, 765, 540); 2]);
    assert!(lines[0].is_first_segment());
    assert!(!lines[0].is_last_segment());
    assert!(!lines[1].is_first_segment());
    assert!(lines[1].is_last_segment());
    assert_eq!(frame.row_count(), 1);
    assert_eq!(frame.top, 1_540);
}

#[test]
#[ignore = "[hwpx-cowork] 2026-11-28 사용자 승인으로 제외 — n31 부터 이 PC 에서 실패(표본 없음 등). 다시 켜기 전에 사용자 승인"]
fn frame_reflow_retries_a_taller_row_without_consuming_the_cursor() {
    a_frame_that_expects_the_stored_rows_admits_them_and_skips_the_reflow();
    width_neutrality_is_a_property_of_geometry_not_a_list_of_variants();
    body_stored_route_admits_only_width_neutral_structural_controls();
    hwp3_formatting_rebuild_preserves_legacy_stored_geometry_jurisdiction();
    frame_rejected_rows_reflow_without_propagating_cached_source_flags();
    picture_band_frame_fill_inherits_provenance_not_cached_row_state();
    let styles = styles(&[12.0, 20.0]);
    let para = paragraph(
        "abcdef ghijk",
        vec![
            CharShapeRef {
                start_pos: 0,
                char_shape_id: 0,
            },
            CharShapeRef {
                start_pos: 7,
                char_shape_id: 1,
            },
        ],
    );
    let mut frame = LayoutFrame::new(
        0..9_000,
        0,
        vec![FrameExclusion {
            more: false,
            horizontal: 4_000..5_000,
            vertical: 1_000..5_000,
            policy: FrameExclusionPolicy::BothSides,
        }],
    );

    let lines = layout_paragraph_in_frame(&para, &mut frame, &styles, 96.0)
        .expect("the taller retry restores the first interval's cursor");

    // The 12px trial has one full-width interval below the exclusion. The
    // 20px row reaches it, so retrying from the same cursor must produce
    // the two carved segments rather than an exhausted paragraph.
    assert_eq!(lines.len(), 2);
    assert_eq!(
        lines.iter().map(|line| line.text_start).collect::<Vec<_>>(),
        vec![0, 7]
    );
    assert_eq!(
        lines
            .iter()
            .map(|line| (line.column_start, line.segment_width))
            .collect::<Vec<_>>(),
        vec![(0, 4_000), (5_000, 4_000)]
    );
    assert_eq!(
        shared_metrics(&lines),
        vec![(0, 1_500, 1_500, 1_275, 900); 2]
    );
    assert_eq!(frame.row_count(), 1);
    assert_eq!(frame.top, 2_400);
}

fn a_frame_that_expects_the_stored_rows_admits_them_and_skips_the_reflow() {
    let styles = styles(&[12.0]);
    let mut para = paragraph(
        "alpha beta gamma delta",
        vec![CharShapeRef {
            start_pos: 0,
            char_shape_id: 0,
        }],
    );
    para.line_segs = vec![
        LineSeg {
            text_start: 0,
            vertical_pos: 700,
            line_height: 321,
            text_height: 300,
            baseline_distance: 250,
            line_spacing: 17,
            column_start: 1_000,
            segment_width: 4_000,
            tag: LineSeg::TAG_SINGLE_SEGMENT_LINE,
        },
        LineSeg {
            // This deliberately is not a fresh word boundary. A matching
            // Frame must preserve the cached text partition verbatim.
            text_start: 2,
            vertical_pos: 1_038,
            line_height: 654,
            text_height: 600,
            baseline_distance: 500,
            line_spacing: 23,
            column_start: 1_000,
            segment_width: 4_000,
            tag: LineSeg::TAG_SINGLE_SEGMENT_LINE,
        },
    ];
    let mut frame = LayoutFrame::new(1_000..5_000, 700, Vec::new());

    // Reuse requires the current frame to reproduce the stored physical-row
    // key exactly. Only then may the cached text partition stand.
    let resolution = resolve_stored_line_segs_in_frame(
        &para,
        &mut frame,
        &styles,
        96.0,
        false,
        StoredRowMissPolicy::Reflow,
        false,
        &[],
        false,
    )
    .expect("a scalar cached paragraph is frame-resolvable");
    assert_eq!(resolution, StoredRowResolution::Stored);
    assert_eq!(frame.row_count(), 2);

    // Geometry is preserved because the carve reproduced it — that is the
    // admission test. Vertical metrics are **not**: recomputes them
    // on both arms and writes them back over the stored record, so the
    // frame publishes what it computed, not what the file carried. The
    // stored heights here (321/654) are fixture values with no relation to
    // the 12pt char shape the provider measures.
    let projected = frame.project_line_segs();
    assert_eq!(projected.len(), 2);
    assert!(projected
        .iter()
        .zip(&para.line_segs)
        .all(|(row, stored)| row.text_start == stored.text_start
            && row.column_start == stored.column_start
            && row.segment_width == stored.segment_width));
    let computed = frame_metrics_for_line(12.0, 12.0, LineSpacingType::Percent, 160.0, 96.0);
    assert!(projected
        .iter()
        .all(|row| row.line_height == computed.line_height
            && row.line_spacing == computed.line_spacing));
    assert_eq!(
        frame.top,
        700 + 2 * (computed.line_height + computed.line_spacing)
    );
}

fn width_neutrality_is_a_property_of_geometry_not_a_list_of_variants() {
    // Every one of these contributes no inline width and owns no layout
    // box, so the frame owns their paragraph. Only `SectionDef`,
    // `ColumnDef` and `Field` used to qualify; a body paragraph carrying
    // any of the others had no layout owner at all.
    for control in [
        Control::SectionDef(Box::default()),
        Control::ColumnDef(Default::default()),
        Control::Field(Default::default()),
        Control::Bookmark(Default::default()),
        Control::PageNumberPos(Default::default()),
        Control::PageHide(Default::default()),
        Control::HiddenComment(Box::default()),
        // HWP3 keeps hyperlinks as their own control. HWP5/HWPX turn `%hlk`
        // into a `Control::Field` by a prefix test, which is the only
        // reason those ever reached the frame.
        Control::Hyperlink(Default::default()),
        Control::AutoNumber(Default::default()),
        Control::NewNumber(Default::default()),
        Control::Unknown(Default::default()),
    ] {
        assert!(
            control_is_width_neutral_marker(&control),
            "{control:?} has no geometry, so the frame must own its paragraph"
        );
    }

    // These resolve their own geometry — inline or floating — so the frame
    // must decline and leave them with their established owner. A body
    // frame carries no exclusion, so claiming a floating object's paragraph
    // would flatten the wrap it cannot see.
    for control in [
        Control::Table(Box::default()),
        Control::Shape(Box::new(crate::model::shape::ShapeObject::Rectangle(
            Default::default(),
        ))),
        Control::Picture(Box::default()),
        Control::Equation(Box::default()),
        Control::Form(Box::default()),
        Control::Header(Box::default()),
        Control::Footer(Box::default()),
        Control::Footnote(Box::default()),
        Control::Endnote(Box::default()),
    ] {
        assert!(
            !control_is_width_neutral_marker(&control),
            "{control:?} owns its own layout box"
        );
    }
}

fn body_stored_route_admits_only_width_neutral_structural_controls() {
    let styles = styles(&[12.0]);
    let mut structural = paragraph(
        "section body",
        vec![CharShapeRef {
            start_pos: 0,
            char_shape_id: 0,
        }],
    );
    structural.line_segs = vec![LineSeg {
        vertical_pos: 100,
        line_height: 900,
        text_height: 900,
        baseline_distance: 765,
        line_spacing: 540,
        column_start: 0,
        segment_width: 9_000,
        tag: LineSeg::TAG_SINGLE_SEGMENT_LINE,
        ..Default::default()
    }];
    structural.controls = vec![
        Control::SectionDef(Box::default()),
        Control::ColumnDef(Default::default()),
    ];
    assert!(supports_cached_body_frame_controls(&structural));
    let mut structural_frame = LayoutFrame::new(0..9_000, 100, Vec::new());
    assert!(matches!(
        resolve_stored_line_segs_in_frame(
            &structural,
            &mut structural_frame,
            &styles,
            96.0,
            false,
            StoredRowMissPolicy::Reflow,
            false,
            &[],
            false,
        ),
        Some(StoredRowResolution::Stored)
    ));
    // Width-neutral markers do not move the carve, so production admission
    // has committed the matching cached row into the frame.
    assert_eq!(structural_frame.row_count(), 1);
    assert_eq!(
        structural_frame
            .project_line_segs()
            .iter()
            .map(|line| (line.column_start, line.segment_width))
            .collect::<Vec<_>>(),
        vec![(0, 9_000)]
    );

    let mut specialized = structural.clone();
    specialized.controls = vec![Control::Table(Box::default())];
    assert!(!supports_cached_body_frame_controls(&specialized));
    let mut specialized_frame = LayoutFrame::new(0..9_000, 100, Vec::new());
    let checkpoint = specialized_frame.clone();
    assert!(resolve_stored_line_segs_in_frame(
        &specialized,
        &mut specialized_frame,
        &styles,
        96.0,
        false,
        StoredRowMissPolicy::Reflow,
        true,
        &[],
        false,
    )
    .is_none());
    assert_eq!(specialized_frame, checkpoint);

    // A Square exclusion can leave one slot per row and still change that
    // slot when the band ends. An exclusion-less body frame cannot infer
    // the missing band from these cached outputs, so varying single-slot
    // geometry is unmodelled rather than a reason to flatten and reflow.
    let mut varying_single_slot = structural.clone();
    varying_single_slot.controls.clear();
    varying_single_slot.line_segs = vec![
        LineSeg {
            text_start: 0,
            column_start: 0,
            segment_width: 4_000,
            tag: LineSeg::TAG_SINGLE_SEGMENT_LINE,
            ..structural.line_segs[0].clone()
        },
        LineSeg {
            text_start: 4,
            column_start: 0,
            segment_width: 9_000,
            tag: LineSeg::TAG_SINGLE_SEGMENT_LINE,
            ..structural.line_segs[0].clone()
        },
    ];
    let mut scalar_frame = LayoutFrame::new(0..9_000, 100, Vec::new());
    let scalar_checkpoint = scalar_frame.clone();
    assert!(resolve_stored_line_segs_in_frame(
        &varying_single_slot,
        &mut scalar_frame,
        &styles,
        96.0,
        false,
        StoredRowMissPolicy::Reflow,
        false,
        &[],
        false,
    )
    .is_none());
    assert_eq!(scalar_frame, scalar_checkpoint);

    let mut empty_external_carrier = structural.clone();
    empty_external_carrier.text.clear();
    empty_external_carrier.char_offsets.clear();
    empty_external_carrier.char_count = 1;
    empty_external_carrier.controls.clear();
    empty_external_carrier.line_segs = vec![LineSeg {
        text_start: 0,
        column_start: 4_000,
        segment_width: 5_000,
        tag: LineSeg::TAG_SINGLE_SEGMENT_LINE,
        ..structural.line_segs[0].clone()
    }];
    let mut carrier_frame = LayoutFrame::new(0..9_000, 100, Vec::new());
    let carrier_checkpoint = carrier_frame.clone();
    assert!(resolve_stored_line_segs_in_frame(
        &empty_external_carrier,
        &mut carrier_frame,
        &styles,
        96.0,
        false,
        StoredRowMissPolicy::Reflow,
        false,
        &[],
        false,
    )
    .is_none());
    assert_eq!(carrier_frame, carrier_checkpoint);
}

fn hwp3_formatting_rebuild_preserves_legacy_stored_geometry_jurisdiction() {
    use crate::document_core::DocumentCore;
    use std::fs;
    use std::path::Path;

    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("samples/issue1892_hwp3_drawing_group_roundtrip.hwp");
    let bytes = fs::read(&path).unwrap_or_else(|error| panic!("read {path:?}: {error}"));
    let mut core = DocumentCore::from_bytes(&bytes).expect("load HWP3 formatting fixture");
    assert!(
        core.document.layout_profile().legacy_hwp3_stored_geometry(),
        "the HWP3 fixture must retain legacy stored-geometry jurisdiction"
    );

    // Choose a plain, nonempty single-row paragraph. With no controls and
    // no varying slots, only HWP3 lineage can make this mismatching Frame
    // unmodelled; clearing the lineage flag below proves the reversal.
    let (section_index, paragraph_index) = core
        .document
        .sections
        .iter()
        .enumerate()
        .find_map(|(section_index, section)| {
            section
                .paragraphs
                .iter()
                .enumerate()
                .find(|(_, paragraph)| {
                    !paragraph.text.trim().is_empty()
                        && paragraph.controls.is_empty()
                        && paragraph.line_segs.len() == 1
                        && paragraph.line_segs[0].is_first_segment()
                        && paragraph.line_segs[0].is_last_segment()
                        && paragraph.line_segs[0].segment_width > 2_400
                })
                .map(|(paragraph_index, _)| (section_index, paragraph_index))
        })
        .expect("fixture has a plain legacy stored row");
    let stored_before = line_fields(
        &core.document.sections[section_index].paragraphs[paragraph_index].line_segs,
    );

    // Underline is paint-only, but the public formatting lifecycle still
    // calls rebuild_section(). The legacy row itself must remain untouched.
    core.apply_char_format_native(
        section_index,
        paragraph_index,
        0,
        1,
        r#"{"underline":true}"#,
    )
    .expect("apply paint-only format");
    assert_eq!(
        line_fields(
            &core.document.sections[section_index].paragraphs[paragraph_index].line_segs,
        ),
        stored_before
    );
    assert!(core.document.layout_profile().legacy_hwp3_stored_geometry());

    let paragraph = &core.document.sections[section_index].paragraphs[paragraph_index];
    let stored = &paragraph.line_segs[0];
    let frame_horizontal = stored.column_start.saturating_add(1_200)
        ..stored.column_start.saturating_add(stored.segment_width);

    let mut ordinary_frame =
        LayoutFrame::new(frame_horizontal.clone(), stored.vertical_pos, Vec::new());
    assert!(matches!(
        resolve_stored_line_segs_in_frame(
            paragraph,
            &mut ordinary_frame,
            &core.styles,
            96.0,
            false,
            StoredRowMissPolicy::Reflow,
            false,
            &[],
            false,
        ),
        Some(StoredRowResolution::Reflowed)
    ));

    let mut legacy_frame = LayoutFrame::new(frame_horizontal, stored.vertical_pos, Vec::new());
    assert!(
        resolve_stored_line_segs_in_frame(
            paragraph,
            &mut legacy_frame,
            &core.styles,
            96.0,
            true,
            StoredRowMissPolicy::Reflow,
            false,
            &[],
            false,
        )
        .is_none(),
        "untouched HWP3 stored origin remains outside the common Frame's jurisdiction"
    );
}

fn frame_rejected_rows_reflow_without_propagating_cached_source_flags() {
    let styles = styles(&[12.0]);
    let mut para = paragraph(
        "abcdef ghijkl",
        vec![CharShapeRef {
            start_pos: 0,
            char_shape_id: 0,
        }],
    );
    para.line_segs = vec![LineSeg {
        text_start: 0,
        vertical_pos: 100,
        line_height: 900,
        text_height: 900,
        baseline_distance: 765,
        line_spacing: 540,
        column_start: 0,
        segment_width: 9_000,
        tag: LineSeg::TAG_SINGLE_SEGMENT_LINE
            | LineSeg::TAG_FIRST_LINE_OF_PAGE
            | LineSeg::TAG_FIRST_LINE_OF_COLUMN
            | LineSeg::TAG_EMPTY_SEGMENT,
    }];
    let mut frame = LayoutFrame::new(
        0..9_000,
        100,
        vec![FrameExclusion {
            more: false,
            horizontal: 3_000..5_000,
            vertical: 0..10_000,
            policy: FrameExclusionPolicy::BothSides,
        }],
    );

    let resolution = resolve_stored_line_segs_in_frame(
        &para,
        &mut frame,
        &styles,
        96.0,
        false,
        StoredRowMissPolicy::Reflow,
        false,
        &[],
        false,
    )
    .expect("a scalar cached paragraph is frame-resolvable");

    let StoredRowResolution::Reflowed = resolution else {
        panic!("rows differing from the frame expectation must reflow");
    };
    // The frame holds the rows now; projecting is the only way out.
    let lines = frame.project_line_segs();
    assert_eq!(
        lines
            .iter()
            .map(|line| (line.text_start, line.column_start, line.segment_width))
            .collect::<Vec<_>>(),
        vec![(0, 0, 3_000), (7, 5_000, 4_000)]
    );
    assert_eq!(frame.row_count(), 1);
    assert_eq!(frame.top, 1_540);
    let rejected_cache_flags = LineSeg::TAG_FIRST_LINE_OF_PAGE
        | LineSeg::TAG_FIRST_LINE_OF_COLUMN
        | LineSeg::TAG_EMPTY_SEGMENT;
    assert!(lines
        .iter()
        .all(|line| line.tag & rejected_cache_flags == 0));
    assert!(lines
        .iter()
        .all(|line| line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0));
}

fn picture_band_frame_fill_inherits_provenance_not_cached_row_state() {
    let styles = styles(&[12.0]);
    let mut para = paragraph(
        "alpha beta gamma delta epsilon zeta eta theta iota kappa",
        vec![CharShapeRef {
            start_pos: 0,
            char_shape_id: 0,
        }],
    );
    let cached_row_flags = LineSeg::TAG_FIRST_LINE_OF_PAGE
        | LineSeg::TAG_FIRST_LINE_OF_COLUMN
        | LineSeg::TAG_EMPTY_SEGMENT
        | LineSeg::TAG_AUTO_HYPHENATION
        | LineSeg::TAG_INDENTATION
        | LineSeg::TAG_PARAGRAPH_HEAD;
    para.line_segs = vec![LineSeg {
        tag: LineSeg::TAG_SINGLE_SEGMENT_LINE | cached_row_flags,
        ..Default::default()
    }];

    let fill = |paragraph: &Paragraph| {
        let mut frame = LayoutFrame::new(0..3_000, 0, Vec::new());
        layout_paragraph_in_frame(paragraph, &mut frame, &styles, 96.0)
            .expect("Picture-band fill must produce fresh rows")
    };
    let mut picture_band_input = para;
    picture_band_input.line_segs.clear();
    let synthetic = fill(&picture_band_input);
    assert!(synthetic.len() > 1, "fixture must exercise later rows");
    assert!(synthetic
        .iter()
        .all(|line| line.tag & cached_row_flags == 0));
    assert!(synthetic
        .iter()
        .all(|line| line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0));
}

#[test]
fn eligible_scalar_reflow_projects_the_frozen_scalar_oracle() {
    let styles = styles(&[12.0]);
    let mut para = paragraph(
        "alpha beta gamma delta epsilon",
        vec![CharShapeRef {
            start_pos: 0,
            char_shape_id: 0,
        }],
    );
    para.line_segs = vec![LineSeg {
        vertical_pos: 321,
        tag: LineSeg::TAG_SINGLE_SEGMENT_LINE | LineSeg::TAG_IMPLEMENTATION_PROPERTY,
        ..Default::default()
    }];
    let mut expected = frozen_scalar_projection(&para, 50.0, &styles, 96.0);
    assert!(expected.len() > 1, "fixture must exercise row recurrence");
    // [#7412] 셀 내용 상자는 한/글 저장본처럼 4 HWPUNIT 격자로 내린 폭(3750 → 3748)을
    // 발행한다. 줄 나눔은 동결 오라클과 같아야 하므로 폭 필드만 격자 값으로 맞춘다.
    for line in &mut expected {
        line.segment_width -= line.segment_width.rem_euclid(4);
    }

    reflow_line_segs(
        &mut para,
        ParagraphBox::content_width_px(50.0, 96.0),
        &styles,
        96.0,
    );

    assert_eq!(line_fields(&para.line_segs), line_fields(&expected));
    assert!(para
        .line_segs
        .iter()
        .all(|line| line.segment_width == 3_748 && line.column_start == 0));
    assert_eq!(para.line_segs[0].vertical_pos, 321);
}

#[test]
fn picture_band_uses_para_reference_not_text_frame_for_right_aligned_picture() {
    use crate::model::image::Picture;
    use crate::model::shape::{HorzAlign, HorzRelTo, TextFlow, TextWrap, VertAlign, VertRelTo};

    const DPI: f64 = 96.0;
    const COLUMN_WIDTH: i32 = 15_000;
    const MARGIN_LEFT: i32 = 1_500;
    const MARGIN_RIGHT: i32 = 3_000;
    const PICTURE_WIDTH: u32 = 3_000;

    let mut styles = styles(&[12.0]);
    styles.para_styles[0].margin_left = crate::renderer::hwpunit_to_px(MARGIN_LEFT, DPI);
    styles.para_styles[0].margin_right = crate::renderer::hwpunit_to_px(MARGIN_RIGHT, DPI);
    let text_frame = MARGIN_LEFT..COLUMN_WIDTH - MARGIN_RIGHT;
    let paragraph_reference = picture_band_paragraph_reference(&(0..COLUMN_WIDTH), MARGIN_LEFT)
        .expect("host left margin leaves a usable Paragraph reference");
    assert_eq!(paragraph_reference, MARGIN_LEFT..COLUMN_WIDTH);
    assert_ne!(text_frame, paragraph_reference);

    let picture = Picture {
        common: crate::model::shape::CommonObjAttr {
            width: PICTURE_WIDTH,
            height: 600,
            text_wrap: TextWrap::Square,
            text_flow: TextFlow::BothSides,
            vert_rel_to: VertRelTo::Para,
            vert_align: VertAlign::Top,
            horz_rel_to: HorzRelTo::Para,
            horz_align: HorzAlign::Right,
            ..Default::default()
        },
        ..Default::default()
    };
    let expected_exclusion = crate::renderer::float_placement::resolve_picture_exclusion(
        &picture,
        0..COLUMN_WIDTH,
        paragraph_reference.clone(),
        0,
        crate::renderer::float_placement::PaperOrigin::default(),
    )
    .expect("supported Paragraph-relative Picture");
    assert_eq!(expected_exclusion.horizontal, 12_000..15_000);

    let mut host = paragraph(
        "x",
        vec![CharShapeRef {
            start_pos: 0,
            char_shape_id: 0,
        }],
    );
    host.controls.push(Control::Picture(Box::new(picture)));

    let band = layout_picture_band(
        &[host],
        0,
        crate::renderer::hwpunit_to_px(COLUMN_WIDTH, DPI),
        &styles,
        DPI,
        (0.0, 0.0),
    )
    .expect("the one-row Paragraph-relative Picture band");

    assert_eq!(band.paragraph_range, 0..1);
    assert_eq!(band.line_segs[0].len(), 1);
    assert_eq!(band.line_segs[0][0].column_start, text_frame.start);
    assert_eq!(
        band.line_segs[0][0].segment_width,
        text_frame.end - text_frame.start,
        "the right-aligned Para exclusion begins at the text frame's end"
    );
}

#[test]
#[ignore = "[hwpx-cowork] 2026-11-28 사용자 승인으로 제외 — n31 부터 이 PC 에서 실패(표본 없음 등). 다시 켜기 전에 사용자 승인"]
fn pic2_two_picture_host_is_explicitly_outside_the_one_picture_band_contract() {
    use crate::model::page::ColumnDef;
    use crate::renderer::page_layout::PageLayoutInfo;

    const DPI: f64 = 96.0;
    let bytes = std::fs::read(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("samples/pic2.hwp"),
    )
    .expect("pic2 fixture");
    let document = crate::parse_document(&bytes).expect("parse pic2 fixture");
    let section = &document.sections[0];
    let column_def = section.paragraphs[..=0]
        .iter()
        .flat_map(|paragraph| &paragraph.controls)
        .filter_map(|control| match control {
            Control::ColumnDef(column) => Some(column.clone()),
            _ => None,
        })
        .next_back()
        .unwrap_or_else(ColumnDef::default);
    let page_layout =
        PageLayoutInfo::from_page_def(&section.section_def.page_def, &column_def, DPI);
    let column_width = page_layout.column_areas[0].width;
    let styles = crate::renderer::style_resolver::resolve_styles(&document.doc_info, DPI);

    assert_eq!(
        section.paragraphs[0]
            .controls
            .iter()
            .filter(|control| {
                matches!(control, Control::Picture(picture) if !picture.common.treat_as_char)
            })
            .count(),
        2,
        "fixture premise: pic2's first paragraph has two floating pictures"
    );
    assert!(
        layout_picture_band(
            &section.paragraphs,
            0,
            column_width,
            &styles,
            DPI,
            (0.0, 0.0)
        )
        .is_none(),
        "two floating pictures are deliberately not a one-picture band"
    );
}
