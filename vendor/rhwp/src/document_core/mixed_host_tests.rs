//! [hwpx-cowork] 2026-12-26 글·글자처럼 표·문단 기준 '자리 차지' 표가 한 문단에 든 꼴.
//! 기대값은 한/글 2022(12.0.0.3146)가 연 시험지 p1_plan 의 PDF 다.
//! 문단마다 표지 `QNNNNZ` 를 글에 넣어 두었고, 표의 칸에도 하나씩 있다.
use crate::document_core::DocumentCore;
use crate::renderer::render_tree::{RenderNode, RenderNodeType};
use std::collections::BTreeMap;

const FRESH: &[u8] = include_bytes!("../../tests/fixtures/mixed-host/plan.hwpx");
const SAVED: &[u8] = include_bytes!("../../tests/fixtures/mixed-host/plan-saved.hwpx");
/// 사례 · 표지 · 쪽(0부터) · 글 바탕선 y(96dpi px)
const HANGUL: &str = include_str!("../../tests/fixtures/mixed-host/plan-hangul.tsv");
/// 떠 있는 표가 든 글자만 21pt 인 두 문단.
const TALL_FRESH: &[u8] = include_bytes!("../../tests/fixtures/mixed-host/tall-anchor.hwpx");
const TALL_SAVED: &[u8] = include_bytes!("../../tests/fixtures/mixed-host/tall-anchor-saved.hwpx");
const TALL_HANGUL: &str = include_str!("../../tests/fixtures/mixed-host/tall-anchor-hangul.tsv");

/// 표지마다 (쪽, 글자를 그리는 바탕선 y). 한 표지가 두 런에 나뉘어 있어도 읽는다. 같은 표지가 두 번 나오면 시험을 멈춘다.
/// 글자 상자의 위끝으로 재지 않는다 — 상자는 옛 길에서는 글자만큼, 새 길에서는 줄만큼 높다(바탕선은 같다).
fn marks(core: &DocumentCore) -> BTreeMap<u32, (u32, f64)> {
    fn walk(node: &RenderNode, text: &mut String, bases: &mut Vec<f64>) {
        if let RenderNodeType::TextRun(run) = &node.node_type {
            for c in run.text.chars().filter(|c| c.is_ascii_alphanumeric()) {
                text.push(c);
                bases.push(node.bbox.y + run.baseline);
            }
        }
        node.children.iter().for_each(|child| walk(child, text, bases));
    }
    let mut out = BTreeMap::new();
    for page in 0..core.page_count() {
        let (mut text, mut bases) = (String::new(), Vec::new());
        walk(&core.build_page_render_tree(page).unwrap().root, &mut text, &mut bases);
        for (at, _) in text.match_indices('Q') {
            let Some(mark) = text.get(at + 1..at + 6).filter(|mark| mark.ends_with('Z')) else { continue };
            let previous = out.insert(mark[..4].parse().unwrap(), (page, bases[at]));
            assert!(previous.is_none(), "표지 Q{mark} 가 두 번 그려졌다");
        }
    }
    out
}

fn assert_places(name: &str, bytes: &[u8], hangul: &str, count: usize) {
    let core = DocumentCore::from_bytes(bytes).unwrap();
    let found = marks(&core);
    let mut wrong = Vec::new();
    let mut seen = 0;
    for line in hangul.lines().filter(|line| !line.starts_with('#')) {
        let field: Vec<&str> = line.split('\t').collect();
        let (mark, page, base): (u32, u32, f64) = (field[1].parse().unwrap(), field[2].parse().unwrap(), field[3].parse().unwrap());
        seen += 1;
        match found.get(&mark) {
            Some(&(at, drawn)) if at == page && (drawn - base).abs() <= 3.0 => {}
            other => wrong.push(format!("{} Q{mark}: {other:?} ↔ 쪽 {page} {base}", field[0])),
        }
    }
    assert_eq!((seen, wrong), (count, Vec::new()), "{name}");
}

/// 표와 같은 줄에 앉은 글도 그려지고, 앵커 줄보다 앞의 줄은 떠 있는 표 위에 남으며, 뒤 문단은 마지막 줄에서 잇는다. 저장 줄이 있는 문서도 같다.
/// 종전에는 저장 줄 없는 문단은 `앞 글`이, 한/글이 저장한 문단은 `표 옆 글`이 그려지지 않았고 뒤 문단이 표에 겹쳤다.
#[test]
fn text_beside_an_inline_table_survives_a_float_in_the_same_paragraph() {
    assert_places("저장 줄 없음", FRESH, HANGUL, 154);
    assert_places("한/글이 저장", SAVED, HANGUL, 154);
}

/// 떠 있는 표의 앵커 글자가 글보다 크면 그 글자의 높이와 간격이 줄에 든다(한/글: 21pt 앵커 옆 11pt 글줄 2100 + 1680, 글자처럼 표가 든 줄 2300 + 1680).
#[test]
fn the_letter_that_anchors_the_float_counts_in_its_line() {
    assert_places("저장 줄 없음", TALL_FRESH, TALL_HANGUL, 22);
    assert_places("한/글이 저장", TALL_SAVED, TALL_HANGUL, 22);
}

/// 글자처럼 표 뒤에서 넘친 공백은 둘까지 앞 줄 끝에 걸고 셋째부터 다음 줄에 둔다. 자료는 upstream 표본 `issue10183/anchor_line_inline_float.hwpx` 문단 7
/// (`[떠 있는 표][공백][글자처럼 표][공백 4]가. …`)이고, 한/글 2022 의 둘째 줄은 원시 자리 19(= 셋째 공백), 줄 자리 31,085 · 43,048, 표 위끝 491.9px 이다.
#[test]
fn the_third_space_after_an_inline_table_opens_the_next_line() {
    let core = DocumentCore::from_bytes(include_bytes!("../../tests/fixtures/mixed-host/spaces-after-table.hwpx")).unwrap();
    fn walk(node: &RenderNode, lines: &mut Vec<(f64, String)>, tables: &mut Vec<f64>) {
        match &node.node_type {
            RenderNodeType::TextRun(run) if run.para_index == Some(7) && run.cell_context.is_none() => match lines.last_mut() {
                Some((y, text)) if (*y - node.bbox.y).abs() < 1.0 => text.push_str(&run.text),
                _ => lines.push((node.bbox.y, run.text.clone())),
            },
            RenderNodeType::Table(table) if table.para_index == Some(7) => tables.push(node.bbox.y),
            _ => {}
        }
        node.children.iter().for_each(|child| walk(child, lines, tables));
    }
    let (mut lines, mut tables) = (Vec::new(), Vec::new());
    walk(&core.build_page_render_tree(0).unwrap().root, &mut lines, &mut tables);
    let last = lines.last().unwrap();
    assert!(last.1.starts_with("  가."), "{lines:?}");
    assert!((last.0 - 649.5).abs() < 1.0, "{lines:?}");
    assert!(tables.iter().any(|top| (top - 491.907).abs() < 0.2), "{tables:?}");
}


/// 두 단에서 글·표가 섞인 문단이 단을 넘어 이어지고 각주 부호가 넘어간 줄에 있으면, 각주는 그 줄이 놓인 둘째 단 아래에 선다. 아직 짓지 않은 줄의 각주를
/// 지은 끝 줄의 것으로 세면 첫 단에 실린다(한/글 2022: 각주 글 `Q0744Z` 가 둘째 쪽 x 404.7, 틀리면 113.4).
#[test]
fn a_note_goes_to_the_column_its_line_moves_to() {
    let core = DocumentCore::from_bytes(include_bytes!("../../tests/fixtures/mixed-host/note-next-column.hwpx")).unwrap();
    fn walk(node: &RenderNode, found: &mut Vec<(String, f64)>) {
        if let RenderNodeType::TextRun(run) = &node.node_type {
            found.push((run.text.clone(), node.bbox.x));
        }
        node.children.iter().for_each(|child| walk(child, found));
    }
    let mut found = Vec::new();
    walk(&core.build_page_render_tree(1).unwrap().root, &mut found);
    let x = |mark: &str| found.iter().filter(|(text, _)| text.contains(mark)).map(|(_, x)| *x).collect::<Vec<_>>();
    assert_eq!(core.page_count(), 3);
    for (mark, hangul) in [("0744", 404.7), ("0745", 404.7), ("0730", 113.4)] {
        assert!(matches!(x(mark)[..], [x] if (x - hangul).abs() < 1.0), "Q{mark}: {:?} ↔ {hangul}", x(mark));
    }
}
