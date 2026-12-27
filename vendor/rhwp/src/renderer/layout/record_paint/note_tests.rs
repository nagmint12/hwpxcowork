//! [hwpx-cowork] 2026-12-26 칸 글의 각주 번호가 그려진 자리(자료 `samples/hwpx/record-notes`). 기대값은 한/글 2022(12.0.0.3146)의 PDF 에서 읽은 것이다:
//! `*.notes.txt` = 번호마다 `쪽 번호 앞글자수 왼쪽자리(px)`.
use crate::document_core::DocumentCore;
use crate::renderer::render_tree::{RenderNode, RenderNodeType};

/// 각주 구역 밖에 그린 번호 — 번호 마디와, 번호를 글 조각으로 덧붙인 것 모두.
fn drawn(node: &RenderNode, page: usize, out: &mut Vec<(usize, u16, f64)>) {
    match &node.node_type {
        RenderNodeType::FootnoteArea => return,
        RenderNodeType::FootnoteMarker(mark) => out.push((page, mark.number, node.bbox.x)),
        RenderNodeType::TextRun(run) => {
            if let Some(number) = run.text.strip_suffix(')').and_then(|number| number.parse().ok()) {
                out.push((page, number, node.bbox.x));
            }
        }
        _ => {}
    }
    node.children.iter().for_each(|child| drawn(child, page, out));
}

/// 나뉜 문단의 번호 없는 조각(n01), 번호뿐인 줄(n02·n04), 줄 끝에 딱 걸린 번호(n03), 번호와 글자처럼 표가 섞인 줄의 차례·정렬(n05). 번호는 부호가 있는 줄 하나에만 있다.
#[test]
fn a_cell_note_number_stands_once_on_the_line_that_holds_its_mark() {
    let folder = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("samples/hwpx/record-notes");
    for name in ["n01_split", "n02_line", "n03_edge", "n04_more", "n05_align"] {
        let mut core = DocumentCore::from_bytes(&std::fs::read(folder.join(format!("{name}.hwpx"))).unwrap()).unwrap();
        core.paginate_if_needed();
        let mut found = Vec::new();
        for page in 0..core.page_count() {
            drawn(&core.build_page_render_tree(page).unwrap().root, page as usize, &mut found);
        }
        let record = std::fs::read_to_string(folder.join(format!("{name}.notes.txt"))).unwrap();
        let wanted: Vec<(usize, u16, f64)> = record
            .lines()
            .map(|row| {
                let parts: Vec<&str> = row.split(' ').collect();
                (parts[0].parse().unwrap(), parts[1].parse().unwrap(), parts[3].parse().unwrap())
            })
            .collect();
        let same = found.len() == wanted.len()
            && found.iter().zip(&wanted).all(|(a, b)| (a.0, a.1) == (b.0, b.1) && (a.2 - b.2).abs() <= 1.2);
        assert!(same, "{name}\n 그림 {found:?}\n 한/글 {wanted:?}");
    }
}

/// 번호뿐인 줄의 캐럿: 번호 앞은 번호의 왼쪽, 뒤는 오른쪽이고 둘 다 그 줄에 있다(시험지 n05 A·B — 줄바꿈 사이에 번호만 든 가운데·오른쪽 정렬 줄). 앞 자리를 못 찾으면 칸 맨 위로 간다.
#[test]
fn the_caret_stands_on_both_sides_of_a_note_number_alone_on_its_line() {
    let folder = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("samples/hwpx/record-notes");
    let mut core = DocumentCore::from_bytes(&std::fs::read(folder.join("n05_align.hwpx")).unwrap()).unwrap();
    core.paginate_if_needed();
    let holds_note = |p: &crate::model::paragraph::Paragraph| p.controls.iter().any(|c| matches!(c, crate::model::control::Control::Footnote(_)));
    let mut seen = 0;
    for (para, own) in core.document.sections[0].paragraphs.iter().enumerate() {
        for (control, object) in own.controls.iter().enumerate() {
            let crate::model::control::Control::Table(table) = object else { continue };
            for (cell, inside) in table.cells.iter().enumerate() {
                for (at, text) in inside.paragraphs.iter().enumerate().filter(|(_, p)| holds_note(p) && p.controls.len() == 1 && p.text.contains("\n\n")) {
                    let caret = |offset: usize| {
                        let rect: serde_json::Value =
                            serde_json::from_str(&core.get_cursor_rect_in_cell_native(0, para, control, cell, at, offset).unwrap()).unwrap();
                        (rect["x"].as_f64().unwrap(), rect["y"].as_f64().unwrap())
                    };
                    // `A1 글⏎번호⏎A3 글` — 번호는 두 줄바꿈 사이에 있다.
                    let end = text.text.chars().position(|c| c == '\n').unwrap() + 1;
                    let (first, before, after) = (caret(0), caret(end), caret(end + 1));
                    assert!(before.1 > first.1 + 10.0 && (before.1 - after.1).abs() < 0.5, "{para}: {first:?} {before:?} {after:?}");
                    assert!(after.0 > before.0 + 5.0, "{para}: {before:?} {after:?}");
                    seen += 1;
                }
            }
        }
    }
    assert!(seen > 0, "이 시험의 전제: 번호뿐인 줄이 있다");
}
