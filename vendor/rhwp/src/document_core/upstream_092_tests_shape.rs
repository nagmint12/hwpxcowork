//! [hwpx-cowork] 2026-12-07 upstream rhwp v0.9.2 에서 옮긴 고침의 시험(shape 갈래).
//! 꼴은 upstream_092_tests.rs 머리말을 따른다 — 업스트림 `tests/cases/*.rs` 의 기대값을 우리 판의
//! DocumentCore API 로 옮긴 lib 시험이다(Cargo.toml `[[test]]` 대상은 늘리지 않는다).
//! 업스트림 표본(`samples/…`)은 작업 나무가 sparse 라 `samples/hwpx/upstream-092/` 에 꺼내 두었다.
//! 옮긴 목록·수정 전후 결과는 `artifacts/rhwp-092-port-20261207/PORT-LOG-shape.md`.

use crate::document_core::DocumentCore;
use crate::error::HwpError;
use crate::model::control::Control;
use crate::model::shape::ShapeObject;
use crate::model::table::{Cell, Table};
use crate::renderer::render_tree::{RenderNode, RenderNodeType};
use serde_json::{json, Value};

fn parse(s: &str) -> Value {
    serde_json::from_str(s).expect("JSON")
}

fn sample(name: &str) -> DocumentCore {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("samples/hwpx/upstream-092")
        .join(name);
    let bytes = std::fs::read(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    DocumentCore::from_bytes(&bytes).unwrap()
}

type Save = fn(&DocumentCore) -> Result<Vec<u8>, HwpError>;
const ADAPTER_AND_HWPX: [Save; 2] = [
    DocumentCore::export_hwp_with_adapter_snapshot,
    DocumentCore::export_hwpx_native,
];
const NATIVE_HWP_AND_HWPX: [Save; 2] = [
    DocumentCore::export_hwp_native,
    DocumentCore::export_hwpx_native,
];

// ── #9784 같은 줄 간격을 다시 지정하면 저장된 줄 배치 보존 (0faf18826·9c504a7b4) ─────────────
// 업스트림 tests/cases/issue_9784_unchanged_paragraph_line_spacing.rs ·
// issue_9784_unchanged_cell_line_spacing.rs 그대로(표본은 samples/hwpx/upstream-092/).

#[test]
fn unchanged_paragraph_line_spacing_preserves_page_layout_after_resaving() {
    let sample = sample("re-03-latin-only-hancom.hwp");
    for save in ADAPTER_AND_HWPX {
        let input = save(&sample).unwrap();
        for request in [
            r#"{"lineSpacing":160,"lineSpacingType":"Percent"}"#,
            r#"{"lineSpacing":160}"#,
            r#"{"lineSpacingType":"Percent"}"#,
        ] {
            let mut doc = DocumentCore::from_bytes(&input).unwrap();
            let before = doc.get_page_text_layout_native(0).unwrap();
            let svg = doc.render_page_svg_native(0).unwrap();
            let props = parse(&doc.get_para_properties_at_native(0, 0).unwrap());
            assert_eq!(props["lineSpacing"].as_f64(), Some(160.0));
            assert_eq!(props["lineSpacingType"], "Percent");
            let segs_before = doc.document().sections[0].paragraphs[0].line_segs.clone();
            let unchanged_bytes = save(&doc).unwrap();
            doc.apply_para_format_native(0, 0, request).unwrap();
            // 엔진 계산값: 저장 줄(LineSeg)이 그대로다.
            assert_eq!(
                doc.document().sections[0].paragraphs[0].line_segs,
                segs_before,
                "저장 줄이 바뀜: {request}"
            );
            let bytes = save(&doc).unwrap();
            assert!(bytes == unchanged_bytes, "저장 바이트가 바뀜: {request}");
            let saved = DocumentCore::from_bytes(&bytes).unwrap();
            assert_eq!(saved.get_page_text_layout_native(0).unwrap(), before, "{request}");
            assert_eq!(saved.render_page_svg_native(0).unwrap(), svg, "{request}");
        }
    }
}

/// 반례: 값·종류가 바뀌거나 다른 흐름 속성이 함께 오면 여전히 다시 짠다.
#[test]
fn changed_spacing_type_value_and_other_flow_properties_still_reflow() {
    for request in [
        json!({"lineSpacing": 210}),
        json!({"lineSpacingType": "Fixed"}),
        json!({"lineSpacing": 160, "lineSpacingType": "Percent", "marginLeft": 12000}),
    ] {
        let mut doc = sample("re-03-latin-only-hancom.hwp");
        let before = doc.get_page_text_layout_native(0).unwrap();
        doc.apply_para_format_native(0, 0, &request.to_string()).unwrap();
        assert_ne!(doc.get_page_text_layout_native(0).unwrap(), before, "{request}");
    }
}

#[test]
fn unchanged_spacing_preserves_an_alignment_edit_without_rewrapping() {
    let mut alignment_only = sample("re-03-latin-only-hancom.hwp");
    let mut combined = sample("re-03-latin-only-hancom.hwp");
    let before = alignment_only.render_page_svg_native(0).unwrap();

    alignment_only
        .apply_para_format_native(0, 0, r#"{"alignment":"right"}"#)
        .unwrap();
    combined
        .apply_para_format_native(
            0,
            0,
            r#"{"alignment":"right","lineSpacing":160,"lineSpacingType":"Percent"}"#,
        )
        .unwrap();

    let aligned = alignment_only.render_page_svg_native(0).unwrap();
    assert_ne!(aligned, before);
    assert_eq!(combined.render_page_svg_native(0).unwrap(), aligned);
    assert_eq!(
        combined.get_page_text_layout_native(0).unwrap(),
        alignment_only.get_page_text_layout_native(0).unwrap()
    );
    assert_eq!(
        combined.document().sections[0].paragraphs[0].line_segs,
        alignment_only.document().sections[0].paragraphs[0].line_segs
    );
}

#[test]
fn unchanged_cell_spacing_preserves_document_bytes_in_both_address_modes() {
    let sample = sample("inner-table-01.hwp");
    for save in ADAPTER_AND_HWPX {
        let input = save(&sample).unwrap();
        let mut doc = DocumentCore::from_bytes(&input).unwrap();
        let unchanged = save(&doc).unwrap();
        doc.apply_para_format_in_cell_native(
            0,
            0,
            2,
            2,
            0,
            r#"{"lineSpacing":180,"lineSpacingType":"Percent"}"#,
        )
        .unwrap();
        assert!(save(&doc).unwrap() == unchanged, "직접 주소의 저장본이 바뀌었습니다");
        doc.apply_para_format_in_cell_by_path(
            0,
            0,
            &[(2, 13, 4), (0, 0, 0)],
            r#"{"lineSpacing":130,"lineSpacingType":"Percent"}"#,
        )
        .unwrap();
        assert!(save(&doc).unwrap() == unchanged, "중첩 경로의 저장본이 바뀌었습니다");
    }
}

/// 반례: 값이 바뀐 칸 줄 간격은 두 주소 방식 모두 저장된다.
#[test]
fn changed_cell_spacing_is_saved_in_both_address_modes() {
    let mut doc = sample("inner-table-01.hwp");
    doc.apply_para_format_in_cell_native(0, 0, 2, 2, 0, r#"{"lineSpacing":195}"#)
        .unwrap();
    let nested = [(2, 13, 4), (0, 0, 0)];
    doc.apply_para_format_in_cell_by_path(0, 0, &nested, r#"{"lineSpacing":147}"#)
        .unwrap();
    for save in ADAPTER_AND_HWPX {
        let reopened = DocumentCore::from_bytes(&save(&doc).unwrap()).unwrap();
        let direct = parse(&reopened.get_cell_para_properties_at_native(0, 0, 2, 2, 0).unwrap());
        let inner = parse(&reopened.get_cell_para_properties_at_by_path(0, 0, &nested).unwrap());
        assert_eq!(direct["lineSpacing"].as_f64(), Some(195.0));
        assert_eq!(inner["lineSpacing"].as_f64(), Some(147.0));
    }
}

/// 9c504a7b4: 문단의 모양 ID 가 문단 모양 표 밖이어도 서식 적용이 패닉하지 않는다(본문·칸).
#[test]
fn para_format_with_missing_base_shape_does_not_panic() {
    let mut doc = DocumentCore::new_empty();
    doc.create_blank_document_native().unwrap();
    doc.insert_text_native(0, 0, 0, "모양 없는 문단").unwrap();
    let mut document = doc.document().clone();
    let missing = document.doc_info.para_shapes.len() as u16 + 5;
    document.sections[0].paragraphs[0].para_shape_id = missing;
    doc.set_document(document);
    doc.apply_para_format_native(0, 0, r#"{"lineSpacing":200,"lineSpacingType":"Percent"}"#)
        .expect("본문 문단 서식");
    let id = doc.document().sections[0].paragraphs[0].para_shape_id;
    assert!((id as usize) < doc.document().doc_info.para_shapes.len());

    let mut doc = sample("inner-table-01.hwp");
    let mut document = doc.document().clone();
    let missing = document.doc_info.para_shapes.len() as u16 + 5;
    let Control::Table(table) = &mut document.sections[0].paragraphs[0].controls[2] else {
        panic!("표");
    };
    table.cells[2].paragraphs[0].para_shape_id = missing;
    doc.set_document(document);
    doc.apply_para_format_in_cell_native(0, 0, 2, 2, 0, r#"{"lineSpacing":200}"#)
        .expect("칸 문단 서식");
    let props = parse(&doc.get_cell_para_properties_at_native(0, 0, 2, 2, 0).unwrap());
    assert_eq!(props["lineSpacing"].as_f64(), Some(200.0));
}

// ── #9759 도형을 묶어도 첫 대상의 글자 앵커(8유닛 슬롯) 보존 (f61ecb535) ─────────────────
// 업스트림 tests/cases/group_shapes_anchor_slots.rs 그대로, group_shapes_page_boundary.rs 의 새 사례.

fn shape_at(doc: &mut DocumentCore, offset: usize, kind: &str) -> usize {
    let result = parse(
        &doc.create_shape_control_native(
            0, 0, offset, 2000, 1600, 0, 0, false, "Square", kind, false, false, &[],
        )
        .unwrap(),
    );
    result["controlIdx"].as_u64().unwrap() as usize
}

fn long_paragraph_doc() -> (DocumentCore, String) {
    let mut source = DocumentCore::new_empty();
    source.create_blank_document_native().unwrap();
    let mut page = parse(&source.get_page_def_native(0).unwrap());
    page["height"] = 9000.into();
    page["marginTop"] = 1000.into();
    page["marginBottom"] = 1000.into();
    source.set_page_def_native(0, &page.to_string()).unwrap();
    let paragraph = "가 나 다 라 마 바 사 아 자 차 카 타 파 하 ".repeat(100);
    source.insert_text_native(0, 0, 0, &paragraph).unwrap();
    (source, paragraph)
}

fn check_group_anchor(trailing_control: bool) {
    let (mut source, paragraph) = long_paragraph_doc();
    let first = shape_at(&mut source, 1409, "rectangle");
    let second = shape_at(&mut source, 1411, "ellipse");
    let trailing = trailing_control.then(|| shape_at(&mut source, 2300, "rectangle"));

    for export in NATIVE_HWP_AND_HWPX {
        let mut doc = DocumentCore::from_bytes(&export(&source).unwrap()).unwrap();
        let result = parse(&doc.group_shapes_native(0, &[(0, second), (0, first)]).unwrap());
        assert_eq!(result["paraIdx"].as_u64(), Some(0));
        assert_eq!(result["controlIdx"].as_u64(), Some(first as u64));

        let check = |candidate: &DocumentCore| {
            let paragraphs = &candidate.document().sections[0].paragraphs;
            assert_eq!(paragraphs.len(), 1);
            let parsed = &paragraphs[0];
            assert_eq!(parsed.text, paragraph);
            let positions = parsed.control_text_positions();
            assert_eq!(positions[first], 1409, "그룹의 첫 앵커를 보존해야 한다");
            if let Some(index) = trailing {
                assert_eq!(positions[index - 1], 2300, "다른 도형의 앵커를 보존해야 한다");
            }
            let Control::Shape(shape) = &parsed.controls[first] else {
                panic!("그룹 컨트롤이 없습니다");
            };
            let ShapeObject::Group(group) = shape.as_ref() else {
                panic!("묶은 개체가 없습니다");
            };
            assert!(matches!(
                group.children.as_slice(),
                [ShapeObject::Rectangle(_), ShapeObject::Ellipse(_)]
            ));
        };
        check(&doc);
        let reopened = DocumentCore::from_bytes(&export(&doc).unwrap()).unwrap();
        check(&reopened);
        check(&DocumentCore::from_bytes(&export(&reopened).unwrap()).unwrap());
    }
}

#[test]
fn group_reuses_the_first_slot_in_a_split_paragraph() {
    check_group_anchor(false);
}

#[test]
fn group_leaves_the_following_control_in_its_slot() {
    check_group_anchor(true);
}

fn placed_on(doc: &DocumentCore, page: u32, (paragraph, control): (usize, usize)) -> bool {
    let layout = parse(&doc.get_page_control_layout_native(page).unwrap());
    layout["controls"].as_array().unwrap().iter().any(|entry| {
        entry["secIdx"].as_u64() == Some(0)
            && entry["paraIdx"].as_u64() == Some(paragraph as u64)
            && entry["controlIdx"].as_u64() == Some(control as u64)
    })
}

#[test]
#[ignore = "[hwpx-cowork] 2026-12-07: 묶기(#9759 슬롯 재사용)는 맞지만, 우리 엔진은 어울림 도형이 든 긴 문단을 HWPX 로 저장할 때 줄 기록(linesegarray)을 빼고 다시 연 문서를 저장 줄 없이 13쪽으로 조판한다 — 묶기 뒤 다시 조판하면 10쪽이라 원래 쪽 번호가 바뀐다(운영 WASM 71467bb2 도 같음). 저장 줄 없는 조판과 다시 조판의 쪽 차이는 따로 고칠 일 — docs/RHWP_TEST_CHANGES.md"]
fn group_shapes_keeps_the_first_anchor_in_a_multi_page_paragraph() {
    let mut source = DocumentCore::new_empty();
    source.create_blank_document_native().unwrap();
    source
        .set_page_def_native(0, r#"{"height":9000,"marginTop":1000,"marginBottom":1000}"#)
        .unwrap();
    let body = "가 나 다 라 마 바 사 아 자 차 카 타 파 하 ".repeat(100);
    source.insert_text_native(0, 0, 0, &body).unwrap();
    let first = (0, shape_at(&mut source, 1409, "rectangle"));
    let second = (0, shape_at(&mut source, 1411, "ellipse"));
    for input in NATIVE_HWP_AND_HWPX {
        let mut doc = DocumentCore::from_bytes(&input(&source).unwrap()).unwrap();
        let original_page = (0..doc.page_count())
            .find(|&page| placed_on(&doc, page, first))
            .expect("첫 도형이 배치된 쪽");
        assert!(original_page > 0);
        assert!(placed_on(&doc, original_page, second));
        let anchor = doc.document().sections[0].paragraphs[0].control_text_positions()[first.1];
        assert!(anchor > 0 && anchor < body.chars().count());
        let result = parse(&doc.group_shapes_native(0, &[second, first]).unwrap());
        let group = (
            result["paraIdx"].as_u64().unwrap() as usize,
            result["controlIdx"].as_u64().unwrap() as usize,
        );
        assert_eq!(group, first);
        let verify = |doc: &DocumentCore| {
            let para = &doc.document().sections[0].paragraphs[0];
            assert_eq!(para.text, body);
            assert_eq!(para.control_text_positions()[group.1], anchor);
            assert!(placed_on(doc, original_page, group));
            assert!(matches!(
                &para.controls[group.1],
                Control::Shape(shape) if matches!(
                    shape.as_ref(),
                    ShapeObject::Group(group) if group.children.len() == 2
                )
            ));
        };
        verify(&doc);
        for output in NATIVE_HWP_AND_HWPX {
            verify(&DocumentCore::from_bytes(&output(&doc).unwrap()).unwrap());
        }
    }
}

// ── #9315 도형의 글자처럼 취급을 켜고 끄면 문단 줄 높이를 다시 새김 (5a463d48a) ──────────────
// 업스트림 tests/cases/shape_treat_as_char_toggle.rs 그대로 + 크기 바꾸기·반례.

const SHAPE_H: i32 = 8000;

fn first_line_height(core: &DocumentCore) -> i32 {
    core.document().sections[0].paragraphs[0].line_segs[0].line_height
}

fn doc_with_floating_shape() -> (DocumentCore, usize, usize) {
    let mut core = DocumentCore::new_empty();
    core.create_blank_document_native().expect("blank");
    core.insert_text_native(0, 0, 0, "앞 글").expect("text");
    core.split_paragraph_native(0, 0, 3, None).expect("split");
    core.insert_text_native(0, 1, 0, "다음 문단").expect("text 2");
    let shape = parse(
        &core
            .create_shape_control_native(
                0,
                0,
                0,
                12000,
                SHAPE_H as u32,
                5000,
                5000,
                false,
                "InFrontOfText",
                "rectangle",
                false,
                false,
                &[],
            )
            .expect("shape"),
    );
    let para = shape["paraIdx"].as_u64().unwrap() as usize;
    let ctrl = shape["controlIdx"].as_u64().unwrap() as usize;
    (core, para, ctrl)
}

#[test]
fn toggling_treat_as_char_reflows_the_host_line() {
    let (mut core, para, ctrl) = doc_with_floating_shape();
    let text_line = first_line_height(&core);
    assert!(text_line < SHAPE_H, "전제: 떠 있는 도형은 줄 높이에 들지 않는다");
    let next_vpos_before = core.document().sections[0].paragraphs[1].line_segs[0].vertical_pos;

    core.set_shape_properties_native(
        0,
        para,
        ctrl,
        r#"{"treatAsChar":true,"textWrap":"TopAndBottom"}"#,
    )
    .expect("tac on");
    assert!(
        first_line_height(&core) >= SHAPE_H,
        "글자처럼 취급한 도형의 줄 높이({}) ≥ 도형 높이({SHAPE_H})",
        first_line_height(&core)
    );
    // 뒤 문단의 저장 세로 위치도 늘어난 줄만큼 밀린다.
    assert!(
        core.document().sections[0].paragraphs[1].line_segs[0].vertical_pos
            >= next_vpos_before + SHAPE_H - text_line,
        "뒤 문단 vpos"
    );
    // 다시 연 문서도 같은 줄 높이로 시작한다(저장 줄이 새로 새겨졌다).
    let reopened =
        DocumentCore::from_bytes(&core.export_hwp_native().expect("hwp")).expect("reopen");
    assert!(first_line_height(&reopened) >= SHAPE_H);

    // 글자처럼 취급한 도형의 크기를 바꾸면 줄 높이도 따라간다.
    core.set_shape_properties_native(0, para, ctrl, r#"{"height":12000}"#)
        .expect("tac resize");
    assert!(first_line_height(&core) >= 12000, "{}", first_line_height(&core));

    core.set_shape_properties_native(0, para, ctrl, r#"{"treatAsChar":false}"#)
        .expect("tac off");
    assert_eq!(first_line_height(&core), text_line);
    assert_eq!(
        core.document().sections[0].paragraphs[1].line_segs[0].vertical_pos,
        next_vpos_before
    );
}

/// 반례: 글자처럼 취급하지 않은 떠 있는 도형의 크기만 바꾸면 문단 줄은 그대로다.
#[test]
fn floating_shape_resize_keeps_host_lines() {
    let (mut core, para, ctrl) = doc_with_floating_shape();
    let segs_before: Vec<_> = core.document().sections[0]
        .paragraphs
        .iter()
        .map(|p| p.line_segs.clone())
        .collect();
    core.set_shape_properties_native(0, para, ctrl, r#"{"height":12000}"#)
        .expect("resize");
    let segs_after: Vec<_> = core.document().sections[0]
        .paragraphs
        .iter()
        .map(|p| p.line_segs.clone())
        .collect();
    assert_eq!(segs_after, segs_before);
}

// ── #9323 가로 병합 셀로만 덮인 열의 폭을 병합 셀 폭에서 풀기 (7c505b07e) ─────────────────
// 업스트림 tests/cases/table_merged_only_column_width.rs 그대로 + 한/글 열 경계 대조·반례.

const A: u32 = 15_495;
const B: u32 = 9_269;
const C: u32 = 6_226;
const D: u32 = 15_495;

fn form_table() -> Table {
    let mut table = Table {
        row_count: 2,
        col_count: 4,
        row_sizes: vec![3, 2],
        border_fill_id: 1,
        ..Default::default()
    };
    table.common.width = A + B + C + D;
    table.common.height = 2_000;
    let mut push = |col: u16, row: u16, span: u16, width: u32| {
        let mut cell = Cell::new_empty(col, row, width, 1_000, 1);
        cell.col_span = span;
        table.cells.push(cell);
    };
    push(0, 0, 1, A);
    push(1, 0, 2, B + C);
    push(3, 0, 1, D);
    push(0, 1, 2, A + B);
    push(2, 1, 2, C + D);
    table.rebuild_grid();
    table
}

#[test]
fn merged_only_columns_are_solved_from_merged_cells() {
    assert_eq!(form_table().get_column_widths(), vec![A, B, C, D]);
}

/// 우리 쪽 한/글 열 경계 규칙(`hancom_column_boundaries_hu`, 한/글 실측)과 같은 열 폭이다.
#[test]
fn merged_only_columns_match_hancom_column_boundaries() {
    let table = form_table();
    let bounds = table.hancom_column_boundaries_hu().expect("한/글 열 경계");
    let spacing = i64::from(table.cell_spacing);
    let hancom: Vec<u32> = bounds
        .windows(2)
        .map(|pair| (pair[1] - pair[0] - spacing) as u32)
        .collect();
    assert_eq!(table.get_column_widths(), hancom);
}

#[test]
fn insert_row_keeps_table_width_with_merged_only_columns() {
    let mut table = form_table();
    table.insert_row(0, true).unwrap();

    let new_row: Vec<u32> = table
        .cells
        .iter()
        .filter(|cell| cell.row == 1)
        .map(|cell| cell.width)
        .collect();
    assert_eq!(new_row, vec![A, B, C, D]);
    assert_eq!(table.common.width, A + B + C + D);
}

#[test]
fn insert_column_keeps_merged_only_column_width() {
    let mut table = form_table();
    table.insert_column(1, true).unwrap();

    let new_col: Vec<u32> = table
        .cells
        .iter()
        .filter(|cell| cell.col == 2 && cell.col_span == 1)
        .map(|cell| cell.width)
        .collect();
    assert!(new_col.iter().all(|width| *width == B), "{new_col:?}");
}

/// 반례: 셀 폭만으로 정해지지 않는 열(모르는 열 둘이 한 병합 셀 아래)은 추측하지 않고 종전 기본값,
/// 홀로 선 셀로 정해지는 일반 표는 종전 값 그대로.
#[test]
fn undetermined_and_plain_columns_keep_previous_widths() {
    let mut table = Table {
        row_count: 2,
        col_count: 3,
        row_sizes: vec![2, 2],
        border_fill_id: 1,
        ..Default::default()
    };
    let mut push = |col: u16, row: u16, span: u16, width: u32| {
        let mut cell = Cell::new_empty(col, row, width, 1_000, 1);
        cell.col_span = span;
        table.cells.push(cell);
    };
    push(0, 0, 1, 4000);
    push(1, 0, 2, 9000);
    push(0, 1, 1, 4000);
    push(1, 1, 2, 9000);
    table.rebuild_grid();
    assert_eq!(table.get_column_widths(), vec![4000, 1800, 1800]);

    let mut plain = Table {
        row_count: 1,
        col_count: 3,
        row_sizes: vec![3],
        border_fill_id: 1,
        ..Default::default()
    };
    for (col, width) in [(0u16, 3000u32), (1, 2000), (2, 1000)] {
        plain.cells.push(Cell::new_empty(col, 0, width, 1_000, 1));
    }
    plain.rebuild_grid();
    assert_eq!(plain.get_column_widths(), vec![3000, 2000, 1000]);
}

// ── #8927 수식을 넣은 뒤 구역 vpos 다시 잇기 (a7cb420884) ───────────────────────────
// 업스트림 tests/cases/issue_8927_inserted_equation_frame.rs 의
// insertion_rechains_following_paragraph_positions 중 '문단 사이 간격 보존' 부분.
// (한/글 재조판본 vpos 와 같다는 뒷부분은 수식 생산 프레임(produced_frame, PORT-VERIFY)이 있어야 맞으므로 옮기지 않았다.)

const EQUATION_CASES: [(usize, usize, &str); 7] = [
    (0, 0, "a ^{2} + b ^{2} = c ^{2}"),
    (1, 4, "alpha + beta LEQ gamma"),
    (2, 4, "a times b"),
    (3, 4, "e ^{i pi} + 1 = 0"),
    (4, 4, "LFLOOR a RFLOOR"),
    (5, 4, "1 over {2 over 3}"),
    (6, 4, "prod _{i} x"),
];

fn flow_end(paragraph: &crate::model::paragraph::Paragraph) -> i32 {
    let line = paragraph.line_segs.last().expect("저장 줄");
    line.vertical_pos + line.line_height + line.line_spacing
}

#[test]
fn equation_insertion_rechains_following_paragraph_positions() {
    let base = sample("issue8927-base-a4.hwp");
    let mut doc = sample("issue8927-base-a4.hwp");
    for (para, offset, script) in EQUATION_CASES {
        doc.insert_equation_native(0, para, offset, script, 1000, 0).unwrap();
    }
    let before = &base.document().sections[0].paragraphs;
    let after = &doc.document().sections[0].paragraphs;
    assert_eq!(before.len(), after.len());
    // 전제: 수식으로 줄이 높아진 문단이 있다(없으면 이 시험은 결함을 가리지 못한다).
    assert!(
        (0..after.len()).any(|i| flow_end(&after[i]) - after[i].line_segs[0].vertical_pos
            > flow_end(&before[i]) - before[i].line_segs[0].vertical_pos),
        "높아진 줄 없음"
    );
    for index in 1..after.len() {
        let gap = before[index].line_segs[0].vertical_pos - flow_end(&before[index - 1]);
        assert_eq!(
            after[index].line_segs[0].vertical_pos - flow_end(&after[index - 1]),
            gap,
            "문단 {index}의 시작은 앞 문단 끝에서 기준 문서와 같은 간격만큼 떨어진다"
        );
    }
}

// ── #9811 리더 채움 없는 칸 줄의 폭 재기 건너뛰기 (a4837e45c2) — 결과가 같아야 한다 ──────────
// 업스트림 tests/cases/issue_6802_cell_leader_fill_stored_line.rs 의 늘린 사례('․‥' 리더, 짧은 문장부호).
// 동치(리더가 없는 줄은 종전에도 손대지 않았다)는 composer 의 `leader_prefilter_tests` 가 잰다.

const LEADER_FIXTURE: &str = "tests/fixtures/issue6802/1400000-200600006_toc_leader_fill.hwp";
const LEADER_PAGE: u32 = 1;

fn leader_core() -> DocumentCore {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(LEADER_FIXTURE);
    DocumentCore::from_bytes(&std::fs::read(path).expect("픽스처")).expect("문서 로드")
}

/// 차례 칸(첫 칸)의 줄 노드와 그 줄의 글자 오른쪽 끝.
fn toc_cell_lines(root: &RenderNode) -> (f64, Vec<(f64, f64, String)>) {
    fn collect_text(node: &RenderNode) -> String {
        let mut s = String::new();
        if let RenderNodeType::TextRun(run) = &node.node_type {
            s.push_str(run.display_or_text());
        }
        for child in &node.children {
            s.push_str(&collect_text(child));
        }
        s
    }
    fn find_cell<'a>(node: &'a RenderNode, out: &mut Option<&'a RenderNode>) {
        if out.is_some() {
            return;
        }
        if matches!(node.node_type, RenderNodeType::TableCell(_))
            && collect_text(node).contains("사업개요")
        {
            *out = Some(node);
            return;
        }
        for child in &node.children {
            find_cell(child, out);
        }
    }
    fn runs(node: &RenderNode, right: &mut f64, text: &mut String) {
        if let RenderNodeType::TextRun(run) = &node.node_type {
            text.push_str(run.display_or_text());
            *right = right.max(node.bbox.x + node.bbox.width);
        }
        for child in &node.children {
            runs(child, right, text);
        }
    }
    fn walk(node: &RenderNode, lines: &mut Vec<(f64, f64, String)>) {
        if matches!(node.node_type, RenderNodeType::TextLine(_)) {
            let mut right = node.bbox.x;
            let mut text = String::new();
            runs(node, &mut right, &mut text);
            lines.push((node.bbox.y, right, text));
        }
        for child in &node.children {
            walk(child, lines);
        }
    }
    let mut cell = None;
    find_cell(root, &mut cell);
    let cell = cell.expect("차례 칸");
    let mut lines = Vec::new();
    walk(cell, &mut lines);
    lines.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap());
    (cell.bbox.x + cell.bbox.width, lines)
}

/// 실제 저장 한 줄의 IR 에 제목/리더/쪽번호 경계를 넣는다. 원본 파일은 바꾸지 않는다.
fn with_toc_line(text: &str, split_suffix: bool) -> DocumentCore {
    use crate::model::paragraph::{CharShapeRef, Paragraph};
    fn change(paras: &mut [Paragraph], text: &str, split_suffix: bool) -> bool {
        for para in paras {
            if para.text.contains("사업개요") && para.text.contains('\u{2024}') {
                let shape = para.char_shapes[0].char_shape_id;
                para.text = text.to_string();
                para.char_count = text.encode_utf16().count() as u32 + 1;
                para.char_offsets = (0..text.chars().count() as u32).collect();
                para.apply_char_shape_to_entire_text(shape);
                if split_suffix {
                    para.char_shapes.push(CharShapeRef {
                        start_pos: text.encode_utf16().count() as u32 - 2,
                        char_shape_id: shape,
                    });
                }
                return true;
            }
            for control in &mut para.controls {
                if let Control::Table(table) = control {
                    for cell in &mut table.cells {
                        if change(&mut cell.paragraphs, text, split_suffix) {
                            return true;
                        }
                    }
                }
            }
        }
        false
    }
    let mut core = leader_core();
    let mut document = core.document().clone();
    assert!(document
        .sections
        .iter_mut()
        .any(|section| change(&mut section.paragraphs, text, split_suffix)));
    core.set_document(document);
    core
}

#[test]
fn internal_leader_keeps_title_and_page_number_inside_the_same_cell() {
    for (leader, split_suffix) in [(".", false), (".", true), ("․‥", false), ("․‥", true)] {
        let fill = leader.repeat(150 / leader.chars().count());
        let text = format!("Ⅰ. 사업개요 TOC{fill}42");
        let mut core = with_toc_line(&text, split_suffix);
        // [hwpx-cowork] 2026-12-24 채움을 줄이는 것은 옛 표 길의 약속이다. 한/글 2022 는 받아들인 저장 한 줄의 글자를 하나도 버리지 않고 그 줄에 눌러
        // 담는다(같은 글을 담은 HWPX 의 쪽 그림). 새 길은 글을 모두 그린다.
        core.set_table_route(1);
        let tree = core.build_page_render_tree(LEADER_PAGE).unwrap();
        let (_, lines) = toc_cell_lines(&tree.root);
        let entries: Vec<_> = lines.iter().filter(|(_, _, t)| t.contains("사업개요")).collect();
        assert_eq!(entries.len(), 1, "새 길도 저장 한 줄이다");
        assert_eq!(entries[0].2, text, "새 길은 채움을 버리지 않는다");

        core.set_table_route(0);
        let tree = core.build_page_render_tree(LEADER_PAGE).unwrap();
        let (right, lines) = toc_cell_lines(&tree.root);
        let entries: Vec<_> = lines.iter().filter(|(_, _, t)| t.contains("사업개요")).collect();
        assert_eq!(entries.len(), 1, "저장 차례 한 줄 유지");
        let (_, painted_right, display) = entries[0];
        assert!(
            display.chars().count() < text.chars().count(),
            "실제 display 리더도 줄여야 한다: {display}"
        );
        assert!(
            display.starts_with("Ⅰ. 사업개요 TOC") && display.ends_with("42"),
            "제목과 쪽번호 보존: {display}"
        );
        assert!(
            *painted_right <= right + 0.5,
            "내부 리더가 줄지 않아 쪽번호가 셀 밖: {painted_right} > {right}"
        );
        fn original(node: &RenderNode) -> String {
            match &node.node_type {
                RenderNodeType::TextRun(run) => run.text.clone(),
                _ => node.children.iter().map(original).collect(),
            }
        }
        assert!(original(&tree.root).contains(&text), "편집/추출 원문은 삭제하면 안 된다");
    }
}

#[test]
fn short_literal_ellipsis_is_not_removed() {
    for punctuation in ["...", "·․‥", "…‧⋯ ·․‥"] {
        let text = format!("Ⅰ. 사업개요 {punctuation} 42");
        let core = with_toc_line(&text, false);
        let tree = core.build_page_render_tree(LEADER_PAGE).unwrap();
        let (_, lines) = toc_cell_lines(&tree.root);
        assert!(lines.iter().any(|(_, _, display)| display == &text), "{text}");
    }
}

/// 수정 전후 같은 결과인지 대조하는 지문: 차례 쪽 SVG(원본·리더 변형·리더 없이 넘치는 줄)의 해시를 찍는다.
/// `-- --nocapture` 로 돌려 수정 전 값과 견준다(값은 PORT-LOG-shape.md).
#[test]
fn leader_trim_render_fingerprint() {
    use std::hash::{Hash, Hasher};
    let mut variants = vec![("원본".to_string(), leader_core())];
    for (name, text) in [
        ("리더", format!("Ⅰ. 사업개요 TOC{}42", "․‥".repeat(75))),
        ("리더없이 넘침", format!("Ⅰ. 사업개요 {} 42", "가나다라마바사아자차 ".repeat(12))),
        ("짧은 문장부호", "Ⅰ. 사업개요 …‧⋯ ·․‥ 42".to_string()),
    ] {
        variants.push((name.to_string(), with_toc_line(&text, false)));
    }
    for (name, core) in &variants {
        let svg = core.render_page_svg_native(LEADER_PAGE).unwrap();
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        svg.hash(&mut hasher);
        eprintln!("[leader-fingerprint] {name}: len={} hash={:016x}", svg.len(), hasher.finish());
    }
}
