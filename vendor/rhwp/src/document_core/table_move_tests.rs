//! [hwpx-cowork] 2026-12-26 떠 있는 표를 끌어 다른 문단에 놓기와 되돌리기. 부호 하나는 글자 여덟 자리이므로 문단의 글자 수는 글 + 부호 × 8 + 끝 1 이다(HWP 5.0 사양 '문단 헤더'). 떠난 문단에서만 빼고 받은
//! 문단에 더하지 않으면 저장기가 부호 자리를 못 믿고 표를 글 뒤로 몰아 적었다 — 화면에서는 글 앞의 표가 다시 열면 글 뒤에 있었다.
use crate::document_core::DocumentCore;
use crate::model::control::Control;

const LAST: &str = "셋째 문단의 글";

/// 글 문단 셋. 셋째는 글 뒤에 글자처럼 표가 있고, 떠 있는 표 하나가 앞쪽에 있다. (문서, 떠 있는 표의 문단, 그 부호)
fn three_paragraphs() -> (DocumentCore, usize, usize) {
    let mut core = DocumentCore::new_empty();
    core.create_blank_document_native().unwrap();
    for (para, text) in ["첫 문단", "둘째 문단", LAST].into_iter().enumerate() {
        core.insert_text_native(0, para, 0, text).unwrap();
        if para < 2 {
            core.split_paragraph_native(0, para, text.chars().count(), None).unwrap();
        }
    }
    core.create_table_ex_native(0, 2, LAST.chars().count(), 1, 1, true, None, None).unwrap();
    core.create_table_ex_native(0, 0, 0, 1, 1, false, None, None).unwrap();
    let floats = |control: &Control| matches!(control, Control::Table(table) if !table.common.treat_as_char);
    let paragraphs = &core.document.sections[0].paragraphs;
    let para = paragraphs.iter().position(|para| para.controls.iter().any(floats)).unwrap();
    let control = paragraphs[para].controls.iter().position(floats).unwrap();
    (core, para, control)
}
/// 문단마다 (글, 부호의 글자 자리, 표가 글자처럼인가).
fn order(core: &DocumentCore) -> Vec<(String, Vec<(usize, bool)>)> {
    let row = |para: &crate::model::paragraph::Paragraph| {
        let at = para.controls.iter().zip(para.control_text_positions());
        let tables = at.filter_map(|(control, at)| if let Control::Table(table) = control { Some((at, table.common.treat_as_char)) } else { None });
        (para.text.clone(), tables.collect())
    };
    core.document.sections[0].paragraphs.iter().map(row).collect()
}
fn assert_kept(core: &DocumentCore, step: &str) {
    for (at, para) in core.document.sections[0].paragraphs.iter().enumerate() {
        let units = para.text.encode_utf16().count() + para.controls.len() * 8 + 1;
        assert_eq!(para.char_count as usize, units, "{step}: 문단 {at}({})", para.text);
    }
    for (kind, bytes) in [("hwpx", core.export_hwpx_native().unwrap()), ("hwp", core.export_hwp_native().unwrap())] {
        assert_eq!(order(&DocumentCore::from_bytes(&bytes).unwrap()), order(core), "{step}: {kind} 로 저장해 다시 연 차례");
    }
}

#[test]
fn a_dragged_table_keeps_its_place_before_the_text_when_saved() {
    let (mut core, para, control) = three_paragraphs();
    let before = order(&core);
    assert_kept(&core, "끌기 전");
    let last = core.document.sections[0].paragraphs.len() - 1;
    assert_eq!(core.document.sections[0].paragraphs[last].text, LAST);
    // 줄마다 1,000 + 600 — 셋째 문단의 첫 줄을 조금 지난 자리.
    let moved = core.move_table_offset_native(0, para, control, 500, 1_600 * (last - para) as i32 + 300).unwrap();
    let moved: serde_json::Value = serde_json::from_str(&moved).unwrap();
    let at = |key: &str| moved[key].as_u64().unwrap() as usize;
    assert_eq!((at("ppi"), at("ci")), (last, 0), "이 시험의 전제: 글 뒤에 글자처럼 표가 있는 문단에 놓였다");
    assert_eq!(order(&core)[last], (LAST.to_string(), vec![(0, false), (LAST.chars().count(), true)]));
    assert_kept(&core, "끈 뒤");
    let from = |key: &str| moved[key].as_i64().unwrap() as i32;
    core.restore_table_anchor_native(0, last, 0, at("fromPpi"), at("fromPos"), from("fromHorz"), from("fromVert")).unwrap();
    assert_eq!(order(&core), before, "되돌리면 끌기 전과 같다");
    assert_kept(&core, "되돌린 뒤");
}
