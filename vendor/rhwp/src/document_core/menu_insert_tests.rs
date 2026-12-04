//! [hwpx-cowork] 2026-12-03 한/글 2022 입력 메뉴 대조(감사 `artifacts/menu-parity-20261202/audit/edit-view-insert.md`)
//! — 표 칸 자리의 책갈피·수식(D2①·D8), 하이퍼링크 앞 책갈피 지우기(D2②), 개체가 든 문단의 하이퍼링크(D3).
//! 모두 저장(HWPX) → 다시 열기까지 본다.

use crate::document_core::hyperlink::HyperlinkTarget;
use crate::document_core::DocumentCore;
use crate::model::control::{Control, FieldType};

fn json(s: &str) -> serde_json::Value {
    serde_json::from_str(s).expect("JSON")
}

/// 본문 문단 0 = "본문첫문단", 문단 1 에 2×2 표, 칸 0 첫 문단 = "칸글자". (표 문단, 표 컨트롤) 을 돌려준다.
fn core_with_table() -> (DocumentCore, usize, usize) {
    let mut core = DocumentCore::new_empty();
    core.create_blank_document_native().unwrap();
    core.insert_text_native(0, 0, 0, "본문첫문단").unwrap();
    core.split_paragraph_native(0, 0, 5, None).unwrap();
    let t = json(&core.create_table_native(0, 1, 0, 2, 2).unwrap());
    let tp = t["paraIdx"].as_u64().unwrap() as usize;
    let tc = t["controlIdx"].as_u64().unwrap() as usize;
    core.insert_text_in_cell_native(0, tp, tc, 0, 0, 0, "칸글자").unwrap();
    (core, tp, tc)
}

fn reopen(core: &DocumentCore) -> DocumentCore {
    let bytes = core.export_hwpx_native().expect("HWPX 저장");
    DocumentCore::from_bytes(&bytes).expect("다시 열기")
}

fn cell_para(core: &DocumentCore, tp: usize, tc: usize) -> &crate::model::paragraph::Paragraph {
    let Control::Table(t) = &core.document.sections[0].paragraphs[tp].controls[tc] else {
        panic!("표가 아님")
    };
    &t.cells[0].paragraphs[0]
}

fn count_bookmarks(p: &crate::model::paragraph::Paragraph) -> usize {
    p.controls.iter().filter(|c| matches!(c, Control::Bookmark(_))).count()
}

#[test]
fn bookmark_by_path_goes_into_cell_and_survives_save() {
    let (mut core, tp, tc) = core_with_table();
    let r = core
        .add_bookmark_by_path_native(0, tp, &[(tc, 0, 0)], 1, "칸책갈피")
        .unwrap();
    assert!(r.contains("\"ok\":true"), "{r}");
    assert_eq!(count_bookmarks(cell_para(&core, tp, tc)), 1, "칸 문단에 들어가야 한다");
    assert_eq!(
        count_bookmarks(&core.document.sections[0].paragraphs[0]),
        0,
        "본문 같은 번호 문단에 들어가면 안 된다(D2①)"
    );
    let list = json(&core.get_bookmarks_native().unwrap());
    let bm = &list[0];
    assert_eq!(bm["name"], "칸책갈피");
    assert_eq!(bm["nested"], true);
    assert_eq!(bm["path"], serde_json::json!([[tc, 0, 0]]));
    assert_eq!(bm["innerCharPos"], 1);

    let mut again = reopen(&core);
    let list = json(&again.get_bookmarks_native().unwrap());
    assert_eq!(list[0]["name"], "칸책갈피", "저장·다시 열기 뒤에도 칸 안");
    assert_eq!(list[0]["path"], serde_json::json!([[tc, 0, 0]]));
    let ctrl = list[0]["ctrlIdx"].as_u64().unwrap() as usize;

    // 이름 바꾸기·지우기도 경로판으로
    let r = again
        .rename_bookmark_by_path_native(0, tp, &[(tc, 0, 0)], ctrl, "새이름")
        .unwrap();
    assert!(r.contains("\"ok\":true"), "{r}");
    let r = again
        .delete_bookmark_by_path_native(0, tp, &[(tc, 0, 0)], ctrl)
        .unwrap();
    assert!(r.contains("\"ok\":true"), "{r}");
    assert_eq!(json(&again.get_bookmarks_native().unwrap()), serde_json::json!([]));
    let text_after = cell_para(&again, tp, tc).text.clone();
    assert_eq!(text_after, "칸글자", "책갈피를 지워도 칸 글은 그대로");
    let third = reopen(&again);
    assert_eq!(cell_para(&third, tp, tc).text, "칸글자");
    assert_eq!(count_bookmarks(cell_para(&third, tp, tc)), 0);
}

#[test]
fn delete_bookmark_after_hyperlink_in_same_paragraph() {
    let mut core = DocumentCore::new_empty();
    core.create_blank_document_native().unwrap();
    core.insert_text_native(0, 0, 0, "링크와책갈피").unwrap();
    core.insert_hyperlink_native(&HyperlinkTarget::body(0, 0), 0, 2, "https://example.com")
        .unwrap();
    let r = core.add_bookmark_native(0, 0, 4, "bm").unwrap();
    assert!(r.contains("\"ok\":true"), "{r}");
    let ctrl = core.document.sections[0].paragraphs[0]
        .controls
        .iter()
        .position(|c| matches!(c, Control::Bookmark(_)))
        .unwrap();
    // 종전: '책갈피의 원시 슬롯 위치를 확인할 수 없습니다'(감사 D2②)
    let r = core.delete_bookmark_native(0, 0, ctrl).unwrap();
    assert!(r.contains("\"ok\":true"), "{r}");
    let p = &core.document.sections[0].paragraphs[0];
    assert_eq!(count_bookmarks(p), 0);
    assert_eq!(p.text, "링크와책갈피");
    assert_eq!(
        (p.field_ranges[0].start_char_idx, p.field_ranges[0].end_char_idx),
        (0, 2),
        "링크 범위는 그대로"
    );
    let again = reopen(&core);
    let p = &again.document.sections[0].paragraphs[0];
    assert_eq!(p.text, "링크와책갈피");
    assert_eq!(count_bookmarks(p), 0);
    assert_eq!(
        (p.field_ranges[0].start_char_idx, p.field_ranges[0].end_char_idx),
        (0, 2)
    );
}

#[test]
fn hyperlink_in_paragraph_with_footnote_and_bookmark() {
    let mut core = DocumentCore::new_empty();
    core.create_blank_document_native().unwrap();
    core.insert_text_native(0, 0, 0, "가나다라마바").unwrap();
    // 각주(글자 4 앞)·책갈피(글자 1 앞)가 든 문단 — 종전에는 링크를 아예 못 넣었다(감사 D3)
    core.insert_footnote_native(0, 0, 4).unwrap();
    assert!(core.add_bookmark_native(0, 0, 1, "bm").unwrap().contains("\"ok\":true"));
    let target = HyperlinkTarget::body(0, 0);
    // 개체와 겹치지 않는 링크 · 각주를 안에 품은 링크 · 끝 틈에 각주가 오는 링크
    core.insert_hyperlink_native(&target, 2, 3, "https://a.example").unwrap();
    core.insert_hyperlink_native(&target, 3, 5, "https://b.example").unwrap();
    let links = core.hyperlinks_native(&target).unwrap();
    assert_eq!(links.len(), 2);

    let again = reopen(&core);
    let p = &again.document.sections[0].paragraphs[0];
    assert_eq!(p.text.trim_end(), "가나다라마바");
    let mut ranges: Vec<(usize, usize, usize)> = p
        .field_ranges
        .iter()
        .filter(|r| matches!(&p.controls[r.control_idx], Control::Field(f) if f.field_type == FieldType::Hyperlink))
        .map(|r| (r.start_char_idx, r.end_char_idx, r.inner_slot_count))
        .collect();
    ranges.sort();
    assert_eq!(ranges, vec![(2, 3, 0), (3, 5, 1)], "링크 범위·안쪽 각주 수가 저장·다시 열기에서 그대로");
    assert_eq!(
        p.controls.iter().filter(|c| matches!(c, Control::Footnote(_))).count(),
        1
    );
    assert_eq!(count_bookmarks(p), 1);
    // 다시 연 문서에서도 그 문단의 링크를 고칠 수 있다(각주를 품은 링크 지우기 포함)
    let mut again = again;
    let links = again.hyperlinks_native(&target).unwrap();
    let inner = links.iter().find(|l| l.start == 3).unwrap().field_id;
    again.remove_hyperlink_native(&target, inner).unwrap();
    let third = reopen(&again);
    let p = &third.document.sections[0].paragraphs[0];
    assert_eq!(p.text.trim_end(), "가나다라마바");
    assert_eq!(third.hyperlinks_native(&target).unwrap().len(), 1);
    assert_eq!(
        p.controls.iter().filter(|c| matches!(c, Control::Footnote(_))).count(),
        1,
        "링크를 지워도 각주는 남는다"
    );
}

#[test]
fn equation_by_path_in_cell_edits_and_survives_save() {
    let (mut core, tp, tc) = core_with_table();
    let r = json(
        &core
            .insert_equation_by_path_native(0, tp, &[(tc, 0, 0)], 1, "", 1000, 0)
            .unwrap(),
    );
    assert_eq!(r["ok"], true);
    assert_eq!(r["paraIdx"].as_u64().unwrap() as usize, tp);
    let ci = r["controlIdx"].as_u64().unwrap() as usize;
    assert!(matches!(cell_para(&core, tp, tc).controls[ci], Control::Equation(_)));
    assert!(
        !core.document.sections[0].paragraphs[0]
            .controls
            .iter()
            .any(|c| matches!(c, Control::Equation(_))),
        "본문 문단에 들어가면 안 된다(D8)"
    );
    core.set_equation_properties_by_path_native(0, tp, &[(tc, 0, 0)], ci, r#"{"script":"a over b"}"#)
        .unwrap();
    let props = json(
        &core
            .get_equation_properties_by_path_native(0, tp, &[(tc, 0, 0)], ci)
            .unwrap(),
    );
    assert_eq!(props["script"], "a over b");
    let again = reopen(&core);
    let p = cell_para(&again, tp, tc);
    assert_eq!(p.text, "칸글자");
    let eq = p
        .controls
        .iter()
        .find_map(|c| match c {
            Control::Equation(e) => Some(e),
            _ => None,
        })
        .expect("다시 연 뒤에도 칸 안 수식");
    assert_eq!(eq.script, "a over b");
}
