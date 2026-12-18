//! [hwpx-cowork] 2026-12-07 upstream rhwp v0.9.2 에서 옮긴 고침의 시험.
//! 업스트림 `tests/cases/*.rs` 의 기대값을 그대로 옮기되, 우리 판의 API·자료 구조에 맞춰 lib 시험으로 둔다
//! (Cargo.toml `[[test]]` 대상을 늘리지 않으려고 — 그건 사용자 승인 사항).
//! 검토·판정 기록은 `artifacts/rhwp-092-review-20261207/`, 옮긴 목록은 `artifacts/rhwp-092-port-20261207/.

use crate::document_core::DocumentCore;
use serde_json::Value;

fn json(s: &str) -> Value {
    serde_json::from_str(s).expect("JSON")
}

// ── #9657 묶기 대상 중복 주소 ──────────────────────────────────────────────
// 업스트림 tests/cases/group_shapes_duplicate_target.rs 그대로.
#[test]
fn group_shapes_rejects_duplicate_addresses_without_removing_neighbors() {
    let mut doc = DocumentCore::new_empty();
    doc.create_blank_document_native().unwrap();
    doc.insert_text_native(0, 0, 0, "Three shapes").unwrap();
    let mut add_shape = |character, kind| {
        let result = doc
            .create_shape_control_native(
                0, 0, character, 3000, 2000, 0, 1500, true, "Square", kind, false, false, &[],
            )
            .unwrap();
        (0usize, json(&result)["controlIdx"].as_u64().unwrap() as usize)
    };
    let first = add_shape(0, "rectangle");
    let second = add_shape(1, "line");
    let neighbor = add_shape(2, "ellipse");

    let before = doc.export_hwp_native().unwrap();
    let layout_before = doc.get_page_control_layout_native(0).unwrap();
    assert_ne!(first, second);
    assert_ne!(second, neighbor);
    for targets in [&[first, first][..], &[first, second, first][..]] {
        let error = doc.group_shapes_native(0, targets).unwrap_err();
        assert!(error.to_string().contains("중복"), "{error}");
        assert_eq!(doc.export_hwp_native().unwrap(), before);
        assert_eq!(doc.get_page_control_layout_native(0).unwrap(), layout_before);
    }
}

// ── #9195·#9200 컨트롤을 넣거나 지우는 편집의 누름틀 번호·활성 주소 ─────────────────
// 업스트림 tests/cases/control_edit_keeps_field_ranges.rs 그대로(HwpDocument → DocumentCore).
fn reopen_both(doc: &DocumentCore) -> Vec<DocumentCore> {
    [doc.export_hwp_native().unwrap(), doc.export_hwpx_native().unwrap()]
        .iter()
        .map(|bytes| DocumentCore::from_bytes(bytes).unwrap())
        .collect()
}

/// 본문 누름틀의 (이름, 안내문).
fn click_here(doc: &DocumentCore) -> Vec<(String, String)> {
    let fields: Vec<Value> = serde_json::from_str(&doc.get_field_list_json()).unwrap();
    fields
        .iter()
        .filter(|f| f["fieldType"] == "clickhere")
        .map(|f| {
            (
                f["name"].as_str().unwrap_or_default().to_string(),
                f["guide"].as_str().unwrap_or_default().to_string(),
            )
        })
        .collect()
}

fn assert_field_kept(doc: &DocumentCore) {
    let expected = vec![("남을 필드".to_string(), "안내문".to_string())];
    assert_eq!(click_here(doc), expected, "편집 중");
    for reopened in reopen_both(doc) {
        assert_eq!(click_here(&reopened), expected, "저장 뒤");
    }
}

fn doc_with_field(text: &str, field_at: usize) -> DocumentCore {
    let mut doc = DocumentCore::new_empty();
    doc.create_blank_document_native().unwrap();
    doc.insert_text_native(0, 0, 0, text).unwrap();
    doc.insert_click_here_field_at(0, 0, field_at, "안내문", "메모", "남을 필드", true)
        .unwrap();
    doc
}

#[test]
fn deleting_a_footnote_keeps_the_following_field() {
    let mut doc = doc_with_field("앞 각주 뒤", 5);
    doc.insert_footnote_native(0, 0, 1).unwrap();
    assert_eq!(click_here(&doc).len(), 1);
    let footnote = doc.document().sections[0].paragraphs[0]
        .controls
        .iter()
        .position(|c| matches!(c, crate::model::control::Control::Footnote(_)))
        .unwrap();
    doc.delete_footnote_native(0, 0, footnote).unwrap();
    assert_field_kept(&doc);
}

#[test]
fn page_hide_on_and_off_keeps_the_field() {
    let mut doc = doc_with_field("감추기 문단", 2);
    doc.set_page_hide_native(0, 0, true, false, false, false, false, false)
        .unwrap();
    assert_field_kept(&doc);
    doc.set_page_hide_native(0, 0, false, false, false, false, false, false)
        .unwrap();
    assert_field_kept(&doc);
}

fn assert_page_hide_keeps_active_field(hide: bool) {
    let mut doc = doc_with_field("앞  뒤", 2);
    doc.set_field_value_by_name("남을 필드", "AB").unwrap();
    if !hide {
        doc.set_page_hide_native(0, 0, true, false, false, false, false, false)
            .unwrap();
    }
    let fields: Vec<Value> = serde_json::from_str(&doc.get_field_list_json()).unwrap();
    let field = fields.iter().find(|field| field["name"] == "남을 필드").unwrap();
    let end = field["endCharIdx"].as_u64().unwrap() as usize;
    assert!(doc.set_active_field(0, 0, end));
    doc.set_page_hide_native(0, 0, hide, false, false, false, false, false)
        .unwrap();
    // 전환 뒤 다시 활성화하지 않아도 끝 입력은 같은 누름틀에 속한다.
    doc.insert_text_native(0, 0, end, "C").unwrap();

    let reopened = reopen_both(&doc);
    for current in std::iter::once(&doc).chain(reopened.iter()) {
        let field: Value =
            serde_json::from_str(&current.get_field_value_by_name("남을 필드").unwrap()).unwrap();
        assert_eq!(field["value"], "ABC");
        assert_eq!(current.document().sections[0].paragraphs[0].text, "앞 ABC 뒤");
    }
}

#[test]
fn enabling_page_hide_keeps_typing_in_the_active_field() {
    assert_page_hide_keeps_active_field(true);
}

#[test]
fn disabling_page_hide_keeps_typing_in_the_active_field() {
    assert_page_hide_keeps_active_field(false);
}
