//! [hwpx-cowork] 2026-12-27 표와 한 문단인 자리차지 그림·글상자·도형(`stacked.rs`)의 자리. 자료는 한/글 2022(12.0.0.3146)가 다시 저장한 시험지이고, 기대값(`*.marks.txt`)은 한/글이 낸 PDF 에서 읽은 것이다: 글에 넣은
//! 표지마다 '쪽:x,바탕선', 그림마다 'I 쪽:x,y,너비,높이'(96dpi px, 쪽은 0부터). 손질한 기록은 같은 손질을 한/글에서 직접 하고 저장한 것의 PDF 다.
use super::hangul_tests::opened;
use crate::document_core::DocumentCore;
use crate::model::control::Control;
use crate::renderer::render_tree::{RenderNode, RenderNodeType};
use std::collections::HashMap;

fn record(name: &str) -> String {
    std::fs::read_to_string(format!("{}/samples/hwpx/record-floats/{name}", env!("CARGO_MANIFEST_DIR"))).unwrap()
}

#[derive(Default)]
struct Drawn {
    /// 표지 → (쪽, 바탕선).
    marks: HashMap<String, (usize, f64)>,
    /// (쪽, x, y, 너비, 높이).
    images: Vec<(usize, [f64; 4])>,
}

fn drawn(core: &DocumentCore) -> Drawn {
    fn walk(node: &RenderNode, page: usize, letters: &mut Vec<(char, f64)>, out: &mut Drawn) {
        match &node.node_type {
            RenderNodeType::TextRun(run) => letters.extend(run.text.chars().filter(|c| !c.is_whitespace()).map(|c| (c, node.bbox.y + run.baseline))),
            RenderNodeType::Image(_) => out.images.push((page, [node.bbox.x, node.bbox.y, node.bbox.width, node.bbox.height])),
            _ => {}
        }
        node.children.iter().for_each(|child| walk(child, page, letters, out));
    }
    let mut out = Drawn::default();
    for page in 0..core.page_count() {
        let mut letters = Vec::new();
        walk(&core.build_page_render_tree(page).unwrap().root, page as usize, &mut letters, &mut out);
        for (at, window) in letters.windows(6).enumerate() {
            if window[0].0 == 'Q' && window[5].0 == 'Z' && window[1..5].iter().all(|(c, _)| c.is_ascii_digit()) {
                out.marks.entry(window.iter().map(|(c, _)| *c).collect()).or_insert((page as usize, letters[at].1));
            }
        }
    }
    out
}

/// 화면이나 다시 연 문서를 한/글 기록과 견준다. `skip` = 전부터 다른 사례(까닭은 부르는 자리에).
fn assert_marks(core: &DocumentCore, name: &str, when: &str, skip: &[&str]) {
    let (own, mut case, mut wrong, mut seen) = (drawn(core), "", Vec::new(), 0);
    let record = record(&format!("{name}.marks.txt"));
    for row in record.lines() {
        let (head, at) = row.split_once(' ').unwrap();
        let numbers = |text: &str| text.split([':', ',']).map(|part| part.parse::<f64>().unwrap()).collect::<Vec<_>>();
        match head {
            "pages" => assert_eq!(core.page_count().to_string(), at, "{name} {when}: 쪽 수"),
            "case" => case = at,
            _ if skip.contains(&case) => {}
            "I" => {
                let wanted = numbers(at);
                let near = |image: &(usize, [f64; 4])| image.0 as f64 == wanted[0] && image.1.iter().zip(&wanted[1..]).all(|(a, b)| (a - b).abs() <= 3.0);
                if !own.images.iter().any(near) {
                    wrong.push(format!("{case} 그림 한/글 {at}"));
                }
                seen += 1;
            }
            mark => {
                let wanted = numbers(at);
                let found = own.marks.get(mark);
                if !found.is_some_and(|found| found.0 as f64 == wanted[0] && (found.1 - wanted[2]).abs() <= 3.0) {
                    wrong.push(format!("{case} {mark} {found:?} 한/글 {at}"));
                }
                seen += 1;
            }
        }
    }
    assert!(wrong.is_empty(), "{name} {when}: {} / {seen}\n{}", wrong.len(), wrong.join("\n"));
    assert!(seen > 700, "{name} {when}: 견준 것 {seen}");
}

/// 사례마다 손질 하나씩, 뒤 사례부터. 값은 (첫 문단, 손질할 표의 (문단, 그 문단에서 몇째 표, 글자처럼인가)).
fn edited(change: impl Fn(&mut DocumentCore, usize, Option<(usize, usize, bool)>)) -> [(&'static str, DocumentCore); 2] {
    let mut core = opened("mixed_many");
    for row in record("mixed_many.cases.txt").lines().rev() {
        let parts: Vec<&str> = row.split(' ').collect();
        let table = parts[2].parse::<usize>().ok().map(|para| {
            let nth: usize = parts[3].parse().unwrap();
            let controls = &core.document.sections[0].paragraphs[para].controls;
            let control = controls.iter().enumerate().filter(|(_, control)| matches!(control, Control::Table(_))).nth(nth).unwrap().0;
            (para, control, parts[4] == "1")
        });
        change(&mut core, parts[1].parse().unwrap(), table);
    }
    core.paginate_if_needed();
    let mut again = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
    again.paginate_if_needed();
    [("화면", core), ("다시 연 문서", again)]
}

/// 어울림 그림이 섞인 문단은 아직 옛 길이라 글자처럼 표가 14px 높다(운영과 같다).
const SIDE_PICTURE: &[&str] = &["GTp"];

/// 한 문단에 떠 있는 표·글자처럼 표·그림·글상자·도형·수식·차트가 셋 넘게 섞인 쉰 사례를 연 그대로. 자리차지 그림·글상자·도형이 든 문단은 표가 그 위에 겹쳐 놓였다.
#[test]
fn objects_mixed_with_tables_stand_where_hangul_puts_them() {
    assert_marks(&opened("mixed_many"), "mixed_many", "연 문서", SIDE_PICTURE);
}

/// 그 사례마다 앞 문단 끝에서 Enter 한 번. 화면에서 뒤 글이 글자처럼 표 위로 74~101px 올라왔고, 저장했다 다시 열면 또 다른 자리였다.
#[test]
fn an_enter_before_mixed_objects_keeps_the_next_line_below_them() {
    for (when, core) in &edited(|core, first, _| drop(core.split_paragraph_native(0, first, core.document.sections[0].paragraphs[first].text.chars().count(), None).unwrap())) {
        assert_marks(core, "mixed_many_enter", when, SIDE_PICTURE);
    }
}

/// 그 사례마다 표 하나에 행 하나.
#[test]
fn a_row_added_beside_mixed_objects_moves_them_like_hangul() {
    let grow = |core: &mut DocumentCore, _, table: Option<(usize, usize, bool)>| {
        if let Some((para, control, _)) = table {
            core.insert_table_row_native(0, para, control, 0, true).unwrap();
        }
    };
    for (when, core) in &edited(grow) {
        assert_marks(core, "mixed_many_row", when, SIDE_PICTURE);
    }
}

/// 그 사례마다 표 하나의 '글자처럼 취급'을 뒤집는다. 떠 있는 표를 글자처럼으로 바꾸면 두 표가 뒤 글 위에 겹쳤고 화면과 다시 연 것이 서로 달랐다.
#[test]
fn a_table_switched_in_or_out_of_the_line_beside_objects_is_placed_anew() {
    let flip = |core: &mut DocumentCore, _, table: Option<(usize, usize, bool)>| {
        if let Some((para, control, inline)) = table {
            core.set_table_properties_native(0, para, control, &format!(r#"{{"treatAsChar":{}}}"#, !inline)).unwrap();
        }
    };
    // 누름틀·책갈피가 앞에 선 줄과 수식 줄의 몇 px 은 이 고침과 상관없이 전부터 다르다.
    let skip = [SIDE_PICTURE, &["fFTp", "FnTmpf", "FTe"]].concat();
    for (when, core) in &edited(flip) {
        assert_marks(core, "mixed_many_place", when, &skip);
    }
}

/// 여백까지 40px 이하인 떠 있는 표와 한 문단인 글자처럼 그림은 표 바로 아래의 줄에 앉는다. 그리기가 표 높이를 한 번 더해 그림이 다음 줄에 겹쳤다. 한/글이 저장한 줄은 1,848 과 19,458.
#[test]
fn an_inline_picture_under_a_low_floating_table_stays_in_its_row() {
    let core = opened("low_table_pics");
    let top = core.pagination[0].pages[0].layout.body_area.y;
    let tops: Vec<i32> = drawn(&core).images.iter().map(|image| ((image.1[1] - top) * 75.0).round() as i32).collect();
    assert_eq!(tops.len(), 2);
    assert!((tops[0] - 1_848).abs() <= 10 && (tops[1] - 19_458).abs() <= 10, "{tops:?}");
}

/// 떠 있는 표를 둔 빈 문단에 글자처럼 그림 둘을 더해 줄이 둘이 되면 줄마다 하나씩이다(한/글 2022: 떠 있는 표 아래 4,730 과 그 다음 줄, 가로 자리는 둘 다 줄의 처음). 산 화면에서 그림 둘이 셋째 줄에 나란히 놓여 둘째가 종이 밖으로 나갔다.
#[test]
fn two_wide_pictures_added_beside_a_float_take_a_row_each() {
    const PNG: &[u8] = &[
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 4, 0, 0, 0, 0xb5, 0x1c, 0x0c, 2, 0, 0, 0, 0x0b, 0x49, 0x44, 0x41, 0x54, 0x78, 0xda, 0x63, 0x64, 0xf8,
        0xcf, 0x50, 0x0f, 0, 0x03, 0x86, 0x01, 0x80, 0x5a, 0x34, 0x7d, 0x6b, 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ];
    let mut core = DocumentCore::new_empty();
    core.create_blank_document_native().unwrap();
    core.insert_text_native(0, 0, 0, "첫 문단").unwrap();
    core.split_paragraph_native(0, 0, 4, None).unwrap();
    core.create_table_native(0, 1, 0, 2, 2).unwrap();
    let host = core.document.sections[0].paragraphs.iter().position(|para| !para.controls.is_empty() && matches!(para.controls[0], Control::Table(_))).unwrap();
    for name in ["하나", "둘"] {
        core.insert_picture_native(0, host, 0, &[(0, 0, 0)], PNG, 22_680, 6_000, 1, 1, "png", name, None, None).unwrap();
        let control = core.document.sections[0].paragraphs[host].controls.len() - 1;
        core.set_picture_properties_native(0, host, control, r#"{"treatAsChar":true}"#).unwrap();
    }
    core.paginate_if_needed();
    let area = core.pagination[0].pages[0].layout.body_area.clone();
    let at = |image: &(usize, [f64; 4])| (((image.1[0] - area.x) * 75.0).round() as i32, ((image.1[1] - area.y) * 75.0).round() as i32);
    let own: Vec<(i32, i32)> = drawn(&core).images.iter().map(at).collect();
    let [first, second] = own.as_slice() else { panic!("그림 둘: {own:?}") };
    assert!(first.0.abs() <= 10 && second.0.abs() <= 10, "{own:?}");
    assert!((first.1 - 4_730).abs() <= 10 && (second.1 - 11_330).abs() <= 10, "{own:?}");
}
