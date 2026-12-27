//! [hwpx-cowork] 2026-12-26 글·글자처럼 표·문단 기준 '자리 차지' 표가 한 문단에 든 꼴(`inline_flow::mixed_table_float_host`).
//! 기대값은 한/글 2022(12.0.0.3146)가 연 시험지 p1_plan 의 PDF 다.
//! 문단마다 표지 `QNNNNZ` 를 글에 넣어 두었고, 표의 칸에도 하나씩 있다.
use crate::document_core::DocumentCore;
use crate::model::control::Control;
use crate::renderer::inline_flow::mixed_table_float_host;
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

fn assert_places(name: &str, bytes: &[u8], hangul: &str, hosts: usize, count: usize) {
    let core = DocumentCore::from_bytes(bytes).unwrap();
    let mixed = core.document.sections[0].paragraphs.iter().filter(|para| mixed_table_float_host(para)).count();
    assert_eq!(mixed, hosts, "{name}");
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
    assert_places("저장 줄 없음", FRESH, HANGUL, 8, 154);
    // 파일에 줄이 있으면 글 없는 문단 둘도 같은 고리다.
    assert_places("한/글이 저장", SAVED, HANGUL, 10, 154);
}

/// 떠 있는 표의 앵커 글자가 글보다 크면 그 글자의 높이와 간격이 줄에 든다(한/글: 21pt 앵커 옆 11pt 글줄 2100 + 1680, 글자처럼 표가 든 줄 2300 + 1680).
#[test]
fn the_letter_that_anchors_the_float_counts_in_its_line() {
    assert_places("저장 줄 없음", TALL_FRESH, TALL_HANGUL, 2, 22);
    assert_places("한/글이 저장", TALL_SAVED, TALL_HANGUL, 2, 22);
}

/// 글자처럼 표 뒤에서 넘친 공백은 둘까지 앞 줄 끝에 걸고 셋째부터 다음 줄에 둔다. 자료는 upstream 표본 `issue10183/anchor_line_inline_float.hwpx` 문단 7
/// (`[떠 있는 표][공백][글자처럼 표][공백 4]가. …`)이고, 한/글 2022 의 둘째 줄은 원시 자리 19(= 셋째 공백), 줄 자리 31,085 · 43,048, 표 위끝 491.9px 이다.
#[test]
fn the_third_space_after_an_inline_table_opens_the_next_line() {
    let core = DocumentCore::from_bytes(include_bytes!("../../tests/fixtures/mixed-host/spaces-after-table.hwpx")).unwrap();
    assert!(mixed_table_float_host(&core.document.sections[0].paragraphs[7]));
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

/// 이 길로 보내지 않는 꼴: 보이는 글이 없음, 떠 있는 표가 없음, 글자처럼 표의 칸에 표가 있음.
#[test]
fn only_paragraphs_with_text_and_both_tables_are_planned_together() {
    let core = DocumentCore::from_bytes(FRESH).unwrap();
    let host = core.document.sections[0].paragraphs.iter().find(|para| mixed_table_float_host(para)).unwrap();
    let inline = |c: &Control| matches!(c, Control::Table(table) if table.common.treat_as_char);
    let mut silent = host.clone();
    silent.text = silent.text.chars().map(|c| if c == '\u{FFFC}' { c } else { ' ' }).collect();
    assert!(!mixed_table_float_host(&silent), "빈칸만 있는 문단");
    let mut alone = host.clone();
    alone.controls.retain(inline);
    assert!(!mixed_table_float_host(&alone));
    let mut nested = host.clone();
    let inner = host.controls.iter().find(|c| inline(c)).unwrap().clone();
    let Some(Control::Table(table)) = nested.controls.iter_mut().find(|c| inline(c)) else { panic!() };
    table.cells[0].paragraphs[0].controls.push(inner);
    assert!(!mixed_table_float_host(&nested));
}
