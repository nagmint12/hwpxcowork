//! [hwpx-cowork] 2026-12-25 한/글 2022 가 저장한 시험지를 그대로 열어 그 기록과 견준다(자료 `samples/hwpx/record-floats`). 기대값은 모두 한/글 2022(12.0.0.3146)에서 읽은
//! 것이다: `*.lines.txt` = 문단마다 본문 줄의 쪽:세로 자리(HU, 단 위끝 기준), `*.words.txt` = 글에 넣은 표지가 보이는 쪽(PDF).
use crate::document_core::DocumentCore;
use crate::renderer::render_tree::{RenderNode, RenderNodeType};
use std::collections::BTreeMap;

fn material(name: &str) -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("samples/hwpx/record-floats").join(name)
}
pub(super) fn opened(name: &str) -> DocumentCore {
    let mut core = DocumentCore::from_bytes(&std::fs::read(material(&format!("{name}.hwpx"))).unwrap()).unwrap();
    core.paginate_if_needed();
    core
}
/// 문단마다 본문에 그린 줄(쪽, 단 위끝에서 잰 HU). 본문 아래끝을 넘은 글줄은 따로 센다.
pub(super) fn body_lines(core: &DocumentCore) -> (BTreeMap<usize, Vec<(usize, i32)>>, Vec<(usize, usize)>) {
    fn walk(node: &RenderNode, page: usize, area: (f64, f64), out: &mut BTreeMap<usize, Vec<(usize, i32)>>, over: &mut Vec<(usize, usize)>) {
        match &node.node_type {
            RenderNodeType::Table(_) | RenderNodeType::FootnoteArea | RenderNodeType::Header | RenderNodeType::Footer | RenderNodeType::MasterPage => {}
            RenderNodeType::TextLine(line) => {
                let Some(para) = line.para_index else { return };
                out.entry(para).or_default().push((page, ((node.bbox.y - area.0) * 75.0).round() as i32));
                let words = node.children.iter().any(|run| matches!(&run.node_type, RenderNodeType::TextRun(run) if !run.text.trim().is_empty()));
                if words && node.bbox.y + node.bbox.height > area.1 + 0.5 {
                    over.push((page, para));
                }
            }
            _ => node.children.iter().for_each(|child| walk(child, page, area, out, over)),
        }
    }
    let (mut out, mut over) = (BTreeMap::new(), Vec::new());
    for page in 0..core.page_count() as usize {
        let area = core.pagination[0].pages[page].layout.body_area;
        walk(&core.build_page_render_tree(page as u32).unwrap().root, page, (area.y, area.y + area.height), &mut out, &mut over);
    }
    (out, over)
}
/// 글줄을 한/글 기록과 견준다. `skip` = 전부터 다른 문단(까닭은 부르는 자리에).
pub(super) fn assert_lines(name: &str, skip: &[std::ops::Range<usize>]) {
    let record = std::fs::read_to_string(material(&format!("{name}.lines.txt"))).unwrap();
    let core = opened(name);
    let (lines, over) = body_lines(&core);
    assert!(over.is_empty(), "{name}: 본문 아래끝을 넘은 글줄 (쪽, 문단) {over:?}");
    let mut seen = 0;
    for row in record.lines() {
        let mut parts = row.split(' ');
        let para: usize = parts.next().unwrap().parse().unwrap();
        let wanted: Vec<(usize, i32)> = parts
            .filter_map(|part| part.split_once(':'))
            .map(|(page, top)| (page.parse().unwrap(), top.parse().unwrap()))
            .collect();
        let source = &core.document.sections[0].paragraphs[para];
        if skip.iter().any(|range| range.contains(&para)) || !source.controls.is_empty() {
            continue;
        }
        let drawn = lines.get(&para).cloned().unwrap_or_default();
        let same = drawn.len() == wanted.len() && drawn.iter().zip(&wanted).all(|(a, b)| a.0 == b.0 && (a.1 - b.1).abs() <= 40);
        assert!(same, "{name} 문단 {para}\n 그림 {drawn:?}\n 한/글 {wanted:?}");
        seen += 1;
    }
    assert!(seen > 30, "{name}: 견준 문단 {seen}");
}
/// 표지마다 보이는 쪽을 한/글과 견준다. 각주와 칸 글도 든다.
fn assert_words(name: &str) {
    assert_words_of(&opened(name), name);
}
fn assert_words_of(core: &DocumentCore, name: &str) {
    fn text(node: &RenderNode, out: &mut String) {
        if let RenderNodeType::TextRun(run) = &node.node_type {
            out.extend(run.text.chars().filter(|c| !c.is_whitespace()));
        }
        node.children.iter().for_each(|child| text(child, out));
    }
    let record = std::fs::read_to_string(material(&format!("{name}.words.txt"))).unwrap();
    let pages: Vec<String> = (0..core.page_count())
        .map(|page| {
            let mut out = String::new();
            text(&core.build_page_render_tree(page).unwrap().root, &mut out);
            out
        })
        .collect();
    let mut wrong = Vec::new();
    for row in record.lines() {
        let (word, page) = row.split_once(' ').unwrap();
        let page: usize = page.parse().unwrap();
        if word == "pages" {
            assert_eq!(pages.len(), page, "{name}: 쪽 수");
            continue;
        }
        let found: Vec<usize> = pages.iter().enumerate().filter(|(_, text)| text.contains(word)).map(|(page, _)| page).collect();
        if found != [page] {
            wrong.push((word, found, page));
        }
    }
    assert!(wrong.is_empty(), "{name}: (표지, 그린 쪽, 한/글) {wrong:?}");
}

/// 나뉜 떠 있는 표 뒤에 자리가 남았어도 한/글이 문단 보호·다음 문단과 함께로 넘긴 문단은 그 쪽 원점을 따른다. 버리면 문단이 표 아래에 몰려 종이 밖까지 간다(스물두 줄 가운데 다섯).
#[test]
fn a_protected_paragraph_after_a_split_float_keeps_its_stored_page() {
    assert_lines("x05_origin", &[]);
}

/// 앞 단에서 이어 온 떠 있는 표뿐인 단에서는 문단 보호도 다음 문단과 함께도 걸리지 않는다 — 그 문단이 단의 첫 문단이다.
#[test]
fn the_first_paragraph_below_a_carried_float_is_not_kept_together() {
    assert_lines("x01_passed", &[]);
    assert_words("j07_one");
}

/// '다음 문단과 함께'가 이어지다 문단 보호 문단으로 끝나면, 그 문단이 통째로 들지 않을 때 연쇄가 함께 넘어간다. 넘어온 표 아래에서는 연쇄가 단의 첫 줄이라 남고 보호 문단만 또 넘어간다.
#[test]
fn a_chain_kept_with_a_protected_paragraph_moves_when_that_paragraph_does_not_fit() {
    assert_words("e03_chain");
}

/// 표를 키워 저장한 문서: 앵커 줄은 옮겨졌지만 문단 보호 문단은 여전히 통째 다음 쪽이다. 아홉 행 표에 세 행을 넣으면 한/글이 열두 행으로 저장한 `x05_origin` 의 첫 사례와 같은 문서다
/// (표 16,161 + 16,800, 문단 27 이 다음 쪽 0 부터 서른세 줄, 그다음 문단은 또 다음 쪽 0).
#[test]
fn a_protected_paragraph_moves_whole_after_the_float_grew() {
    let mut core = opened("y01_keep");
    for _ in 0..3 {
        core.insert_table_row_native(0, 116, 0, 8, true).unwrap();
    }
    let mut core = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
    core.paginate_if_needed();
    let (lines, over) = body_lines(&core);
    assert!(over.is_empty(), "{over:?}");
    let near = |a: (usize, i32), b: (usize, i32)| a.0 == b.0 && (a.1 - b.1).abs() <= 40;
    assert!(near(lines[&116][0], (20, 16_800)), "앵커 {:?}", lines[&116]);
    let own = &lines[&117];
    assert!(own.len() == 33 && own.iter().enumerate().all(|(row, line)| near(*line, (21, row as i32 * 1_980))), "{own:?}");
    assert!(near(lines[&118][0], (22, 0)), "뒤 문단 {:?}", lines[&118]);
}

/// 빈 앵커 줄도 '선 줄'이다. 쪽 맨 위 빈 앵커 표와 뒤 보호 문단의 저장 자리가 모두 0 이어도(문단 25~28) 뒤 문단은 다음 쪽의 원점이다.
#[test]
fn an_empty_anchor_line_counts_as_a_line_of_the_column() {
    assert_lines("y01_keep", &[]);
}

/// 줄 격자를 켠 구역의 앵커 줄은 앞 줄에서 격자 한 칸 아래에 이어진다. 떨어진 것으로 보면 뒤 글이 한 줄씩 올라간다.
#[test]
fn an_anchor_on_a_line_grid_is_joined_to_the_line_above() {
    assert_lines("x03_grid", &[]);
}

/// 자리가 모자라 다음 쪽으로 밀린 표·그림 아래로 이어진 글은 본문 안에서 끊긴다.
#[test]
fn text_below_a_carried_float_stops_at_the_body_bottom() {
    assert_lines("x10_defer", &[]);
    assert_lines("y1_full", &[]);
}

/// 저장된 첫 줄이 다음 쪽을 기다리는 표들의 아래끝이면 문단은 그 쪽에서 시작한다.
#[test]
fn a_paragraph_stored_below_waiting_tables_starts_on_their_page() {
    assert_lines("x09_after", &[]);
    assert_words("e02_keepnext");
}

/// 앞 쪽에서 넘어온 본문 각주는 그 쪽 맨 위에 놓을 표 아래에 드는 줄만 실린다.
#[test]
fn a_carried_body_note_stands_below_the_table_that_opens_the_page() {
    assert_words("e09_note");
}

/// 앞 표의 칸 각주가 아직 다 실리지 않았으면 뒤 문단의 각주는 그 뒤에 선다. 먼저 실으면 그 쪽의 본문 한 줄이 밀린다.
#[test]
fn a_body_note_waits_behind_the_cell_notes_before_it() {
    assert_words("c05_two_long");
}

/// 각주가 가득 찬 쪽마다 한 줄씩 놓인 본문은 각주에 겹치지 않고, 저장 자리가 같은 두 줄도 다른 쪽의 줄이다. 한 줄도 안 드는 쪽에는 본문이 없다.
#[test]
fn body_lines_between_pages_full_of_notes_stay_on_their_pages() {
    assert_words("c06_tac");
    assert_words("c13_split");
    assert_words("f04_cell150");
}

/// 각주 든 표의 행을 지운 문서: 각주가 자리를 달리 차지해 줄이 넘친 단 뒤에서 옛 쪽 원점을 또 따르면 한 줄만 든 쪽이 생긴다. 고친 화면도, 저장했다 다시 연 문서도 한/글과 같다.
#[test]
fn a_page_opened_by_a_line_the_notes_pushed_out_goes_on_past_the_old_page_start() {
    let mut core = opened("c02_eight");
    let first = |p: &crate::model::paragraph::Paragraph| p.controls.iter().position(|c| matches!(c, crate::model::control::Control::Table(_)));
    let (para, control) = core.document.sections[0].paragraphs.iter().enumerate().find_map(|(at, p)| Some((at, first(p)?))).unwrap();
    let crate::model::control::Control::Table(table) = &core.document.sections[0].paragraphs[para].controls[control] else { unreachable!() };
    for _ in 0..(table.row_count - 2).min(12) {
        core.delete_table_row_native(0, para, control, 1).unwrap();
    }
    core.paginate_if_needed();
    assert_words_of(&core, "c02_eight_row_removed");
    let mut again = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
    again.paginate_if_needed();
    assert_words_of(&again, "c02_eight_row_removed");
}

/// 앞 쪽이 넘쳐 저장된 쪽의 가운데 줄로 열린 단은 이미 한 쪽 늦다 — 다음 원점에서 또 넘기면 넘친 몇 줄만 든 쪽이 하나 는다. 쪽 수는 한/글 2022 의 것이다.
#[test]
fn a_page_already_running_behind_is_not_cut_short_at_the_next_stored_origin() {
    for (name, pages) in [("a05_all", 8), ("c01_sect", 12)] {
        assert_eq!(opened(name).page_count(), pages, "{name}");
    }
}

/// 저장 줄이 없는 시험지의 사례마다 문단 줄과 글자처럼 표의 위끝을 한/글이 지은 자리와 견준다(`*.cases.txt`: `# 사례` 아래 `문단 쪽:자리[ 표[부호 차례]]`). 쪽은 그 사례의 첫 문단에서 센다.
fn assert_cases(name: &str, skip: &[&str]) {
    fn tables(node: &RenderNode, page: usize, top: f64, out: &mut BTreeMap<(usize, usize), (usize, i32)>) {
        if let RenderNodeType::Table(table) = &node.node_type {
            if let (Some(para), Some(control)) = (table.para_index, table.control_index) {
                out.entry((para, control)).or_insert((page, ((node.bbox.y - top) * 75.0).round() as i32));
            }
            return;
        }
        node.children.iter().for_each(|child| tables(child, page, top, out));
    }
    let record = std::fs::read_to_string(material(&format!("{name}.cases.txt"))).unwrap();
    let core = opened(name);
    let (lines, over) = body_lines(&core);
    assert!(over.is_empty(), "{name}: 본문 아래끝을 넘은 글줄 {over:?}");
    let mut tops = BTreeMap::new();
    for page in 0..core.page_count() as usize {
        let top = core.pagination[0].pages[page].layout.body_area.y;
        tables(&core.build_page_render_tree(page as u32).unwrap().root, page, top, &mut tops);
    }
    let (mut case, mut first, mut seen, mut wrong) = ("", None, 0, Vec::new());
    for row in record.lines() {
        if let Some(name) = row.strip_prefix("# ") {
            (case, first) = (name, None);
            continue;
        }
        if skip.contains(&case) {
            continue;
        }
        let parts: Vec<&str> = row.split(' ').collect();
        let para: usize = parts[0].parse().unwrap();
        let (page, top) = parts[1].split_once(':').unwrap();
        let (page, top): (usize, i32) = (page.parse().unwrap(), top.parse().unwrap());
        // `표` = 그 문단의 첫 표, `표1` = 부호 차례 1 의 표.
        let drawn = match parts.get(2).map(|table| table.trim_start_matches('표')) {
            None => lines.get(&para).and_then(|own| own.first()).copied(),
            Some("") => tops.range((para, 0)..=(para, usize::MAX)).next().map(|(_, top)| *top),
            Some(control) => tops.get(&(para, control.parse().unwrap())).copied(),
        };
        let from = *first.get_or_insert(drawn.map_or(0, |drawn| drawn.0));
        if !drawn.is_some_and(|drawn| drawn.0 == from + page && (drawn.1 - top).abs() <= 40) {
            wrong.push((case, para, drawn.map(|drawn| (drawn.0 as i64 - from as i64, drawn.1)), (page, top)));
        }
        seen += 1;
    }
    assert!(wrong.is_empty() && seen > 15, "{name}: 견준 {seen}, (사례, 문단, 그림, 한/글) {:?}", &wrong[..wrong.len().min(12)]);
}

/// 떠 있는 표의 띠에 밀린 글자처럼 표는 띠 아래끝 + 제 앞 간격에 선다. 새 길 표 뒤의 흐름은 앵커 줄 끝이라, 쪽 나눔이 센 자리를 그리기가 안 쓰면 앞 표 위에 통째로 덮인다.
#[test]
fn an_inline_table_stands_below_the_band_of_the_float_before_it() {
    assert_cases("n3_voff", &[]);
    // 글 있는 어울림 표 문단이 앞 표의 띠를 피하지 않는 것(어울림표+글)과 어울림 표 뒤 6px 은 옛 길에도 있는 다른 결함이다.
    assert_cases("p1_next", &["어울림표+글", "어울림빈앵커표"]);
}

/// 한 문단의 그림과 표(옛 길)가 다음 쪽 맨 위로 넘어간 뒤 거기서 기다리던 뒤 문단의 표는 그 아래에 선다 — 대기열은 하나다. 나뉜 표의 나머지 조각은 밀리지 않고 맨 위에 겹쳐 놓인다
/// (`p2_queue` 옛+나뉜표, `p4_split` 옛+나뉜표이어짐). 새 길 표가 먼저이고 옛 길 개체가 나중인 차례의 겹침은 아직 남아 있다.
#[test]
fn a_whole_float_waits_below_the_object_carried_with_it() {
    assert_cases("p2_queue", &["새통표+옛"]);
    assert_cases("p3_end", &[]);
    assert_cases("p4_split", &["새+옛+글30"]);
    assert_cases("p5_more", &["넘긴통표+넘긴그림"]);
}

/// 글 없는 한 문단의 떠 있는 표와 글자처럼 표: 글자처럼 표의 줄은 떠 있는 표의 차지 상자 바로 아래(앞 간격은 묻힌다)이고 다음 문단은 그 줄의 끝에서 이어진다. 옛 길은 떠 있는 표의 바깥 위
/// 여백을 빠뜨리고 다음 문단을 줄 하나만큼 위에 두어 글자처럼 표에 겹쳤다. 줄이 표 위에 남는 것(세로4000)·표만 다음 쪽으로 가거나 나뉘는 것·캡션은 아직 옛 길이다.
#[test]
fn inline_tables_stand_below_the_float_of_their_own_paragraph() {
    assert_cases("q1_host", &["세로4000", "표가다음쪽", "표가나뉨", "캡션아래"]);
}

/// 한/글이 저장한 문서에서 다음 쪽으로 넘어간 그림·표 아래에 적힌 문단(문단 보호·다음 문단과 함께)은 자리가 남은 앞 쪽이 아니라 그 쪽에서 시작한다. 기다리는 표만 세고 그림을 세지 않으면
/// 문단이 앞 쪽에 이어져 종이 밖까지 갔다.
#[test]
fn a_paragraph_stored_below_a_carried_picture_starts_on_its_page() {
    assert_cases("q3_wait", &[]);
}
