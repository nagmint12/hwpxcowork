//! [hwpx-cowork] 2026-12-25 고친 자리 뒤의 자리를 한/글 2022 와 견준다. 자료(`samples/hwpx/record-floats`)는 한/글 2022(12.0.0.3146)가 저장한 직접 지은 시험지이고, `*.edits.txt` = 부르는
//! 편집, `*.seats.txt` = 고친 내용을 줄 없이 한/글이 새로 지은 자리 — 사례마다 글에 넣은 표지의 (사례 첫 쪽에서 센 쪽, 단 위끝에서 잰 HU, PDF 의 글자 바탕선에서 셈).
use crate::document_core::DocumentCore;
use crate::renderer::render_tree::{RenderNode, RenderNodeType};
use std::collections::HashMap;

pub(super) fn material(name: &str) -> String {
    format!("{}/samples/hwpx/record-floats/{name}", env!("CARGO_MANIFEST_DIR"))
}
pub(super) fn opened(bytes: &[u8]) -> DocumentCore {
    let mut core = DocumentCore::from_bytes(bytes).unwrap();
    core.paginate_if_needed();
    core
}
/// `edits.txt` 의 편집을 차례대로 부른다. `insertText` 의 글은 줄바꿈이 없다.
fn edit(core: &mut DocumentCore, script: &str) {
    for row in script.lines().filter(|row| !row.is_empty()) {
        let parts: Vec<&str> = row.split('\t').collect();
        let at = |index: usize| parts[index].parse::<usize>().unwrap();
        match parts[0] {
            "insertText" => core.insert_text_native(at(1), at(2), at(3), parts[4]).map(drop),
            "deleteText" => core.delete_text_native(at(1), at(2), at(3), at(4)).map(drop),
            "deleteRange" => core.delete_range_native(at(1), at(2), at(3), at(4), at(5), None).map(drop),
            "insertTableRow" => core.insert_table_row_native(at(1), at(2), at(3), at(4) as u16, parts[5] == "true").map(drop),
            "deleteTableRow" => core.delete_table_row_native(at(1), at(2), at(3), at(4) as u16).map(drop),
            "deleteTableControl" => core.delete_table_control_native(at(1), at(2), at(3)).map(drop),
            "splitTable" => core.split_table_native(at(1), at(2), at(3), at(4) as u16).map(drop),
            "splitParagraph" => core.split_paragraph_native(at(1), at(2), at(3), None).map(drop),
            "splitParagraphInCell" => core.split_paragraph_in_cell_native(at(1), at(2), at(3), at(4), at(5), at(6), None).map(drop),
            other => panic!("모르는 편집 {other}"),
        }
        .unwrap();
    }
    core.paginate_if_needed();
}
/// 표지 → (쪽, 단 위끝에서 잰 글줄 위끝 HU). 각주에 든 것도 본다.
fn seats(core: &DocumentCore) -> HashMap<String, (usize, i32)> {
    fn runs(node: &RenderNode, out: &mut Vec<(char, f64)>) {
        if let RenderNodeType::TextRun(run) = &node.node_type {
            out.extend(run.text.chars().filter(|c| !c.is_whitespace()).map(|c| (c, node.bbox.y)));
        }
        node.children.iter().for_each(|child| runs(child, out));
    }
    let mut out = HashMap::new();
    for page in 0..core.page_count() {
        let mut text = Vec::new();
        runs(&core.build_page_render_tree(page).unwrap().root, &mut text);
        let top = core.pagination[0].pages[page as usize].layout.body_area.y;
        for (at, window) in text.windows(6).enumerate() {
            if window[0].0 == 'Q' && window[5].0 == 'Z' && window[1..5].iter().all(|(c, _)| c.is_ascii_digit()) {
                let word: String = window.iter().map(|(c, _)| *c).collect();
                out.entry(word).or_insert((page as usize, ((text[at].1 - top) * 75.0).round() as i32));
            }
        }
    }
    out
}
/// 고친 화면과, 저장했다 다시 연 문서를 한/글이 새로 지은 자리와 견준다.
fn assert_seats(document: &str, name: &str) {
    let mut core = opened(&std::fs::read(material(&format!("{document}.hwpx"))).unwrap());
    edit(&mut core, &std::fs::read_to_string(material(&format!("{name}.edits.txt"))).unwrap());
    let again = opened(&core.export_hwpx_native().unwrap());
    let record = std::fs::read_to_string(material(&format!("{name}.seats.txt"))).unwrap();
    for (when, core) in [("화면", &core), ("다시 연 문서", &again)] {
        let drawn = seats(core);
        let (mut case, mut first, mut wrong, mut seen) = ("", None, Vec::new(), 0);
        let own = |word: &str| drawn.get(word).copied();
        let mut rows = record.lines().peekable();
        while let Some(row) = rows.next() {
            if let Some(name) = row.strip_prefix("case ") {
                (case, first) = (name, None);
                // 사례의 첫 쪽: 그 사례 표지 가운데 가장 앞쪽.
                let words = record.lines().skip_while(|row| row.strip_prefix("case ") != Some(case)).skip(1).take_while(|row| !row.starts_with("case "));
                first = first.or(words.filter_map(|row| Some(own(row.split(' ').next()?)?.0)).min());
                continue;
            }
            let mut parts = row.split(' ');
            let (word, page, top) = (parts.next().unwrap(), parts.next().unwrap().parse::<usize>().unwrap(), parts.next().unwrap().parse::<i32>().unwrap());
            let found = own(word).map(|(at, y)| (at - first.unwrap(), y));
            // 한/글 값은 PDF 의 바탕선에서 되짚은 것이라 3px 까지 다르다.
            if !found.is_some_and(|(at, y)| at == page && (y - top).abs() <= 225) {
                wrong.push(format!("{case} {word} {found:?} ↔ 한/글 {page}:{top}"));
            }
            seen += 1;
        }
        assert!(seen > 100, "{name}: 견준 표지 {seen}");
        assert!(wrong.is_empty(), "{name} {when}: 다름 {} — {:?}", wrong.len(), &wrong[..wrong.len().min(4)]);
    }
}

/// 밀린 표 뒤의 문단 보호 문단을 앞 쪽에 들 만큼 줄이면 앞 쪽으로 온다. 저장된 첫 줄(다음 쪽 표들 아래)을 따르면 앞 쪽이 비고 한 쪽 늘었다.
#[test]
fn a_shortened_paragraph_comes_back_to_the_page_before_the_waiting_table() {
    assert_seats("h5_room", "h5_room_shorter");
}

/// 나뉜 표 앞의 문단 둘을 지워 표가 통째로 다음 쪽에 가면, 그 아래에 다 안 드는 '다음 문단과 함께' 연쇄와 문단 보호 문단은 연쇄째 다음 쪽이다. 저장된 줄로 읽으면 두 속성을 보지 않아
/// 글이 종이 밖까지 갔다.
#[test]
fn a_protected_chain_moves_on_when_the_table_before_it_came_whole() {
    assert_seats("a1_split", "a1_split_two_removed");
}

/// 떠 있는 표 바로 아래 자리차지 그림의 앵커 문단에 글을 치면 글줄은 표 아래, 그림은 다음 쪽에 남는다. 앵커 줄의 저장 자리는 편집이 표 높이를 빼고 다시 적어, 글과 그림이 표 위에
/// 겹쳤다(`r8-7`).
#[test]
fn text_typed_in_a_picture_anchor_stays_below_the_table_above_it() {
    assert_seats("r08_rand", "r08_rand_longer");
}

/// 떠 있는 표를 지우면 뒤 글의 저장 자리는 모두 옛 것이다 — 표에 밀려 다음 쪽에서 시작하던 문단도, 쪽 맨 위의 문단 위 간격도.
#[test]
fn text_after_a_removed_table_is_laid_from_the_place_it_left() {
    assert_seats("c1_push", "c1_push_table_removed");
}

/// 다음 쪽 맨 위를 기다리는 표가 자라면, 앞 쪽에서 시작해 그 표 아래로 이어지던 문단의 나뉜 자리도 다시 정한다(외톨이줄 보호 넉 줄이 앞 쪽 아래로 넘쳤다).
#[test]
fn a_paragraph_split_around_a_waiting_table_is_split_again_when_the_table_grows() {
    assert_seats("c1_push", "c1_push_cell_lines");
}

/// 나누지 않는 표가 본문보다 커서 단을 넘치면 그 아래에는 글이 없다. 다음 문단의 첫 줄 하나를 표 아래에 두어 종이 밖에 놓였다(`h3_big` 큰표둘: 1,066px 표).
#[test]
fn no_line_is_put_below_a_table_taller_than_the_page() {
    assert_seats("h3_big", "h3_big_text_above");
}

/// 나뉜 표의 나머지 바로 아래 문단의 앞 간격은 한 번만 묻힌다. 저장 자리가 흐름 끝과 우연히 같으면 그리기가 또 빼 글이 표 위로 올라갔다(`d1_notes` 각주뒤문단).
#[test]
fn the_space_before_a_paragraph_below_a_split_table_is_absorbed_once() {
    assert_seats("d1_notes", "d1_notes_table_split");
}

/// 고친 것을 그대로 거두면 저장된 자리로 돌아온다 — 넣었다 지운 뒤의 쪽과 자리가 연 그대로다.
#[test]
fn an_edit_taken_back_returns_to_the_stored_seats() {
    let bytes = std::fs::read(material("a1_split.hwpx")).unwrap();
    let plain = opened(&bytes);
    let mut core = opened(&bytes);
    let end = core.document.sections[0].paragraphs[3].text.chars().count();
    let long = "앞 문단을 여러 줄로 늘리는 글 ".repeat(12);
    core.insert_text_native(0, 3, end, &long).unwrap();
    core.paginate_if_needed();
    assert_ne!(seats(&core), seats(&plain), "이 시험의 전제: 뒤가 밀린다");
    core.delete_text_native(0, 3, end, long.chars().count()).unwrap();
    core.paginate_if_needed();
    assert_eq!(seats(&core), seats(&plain));
    let lines = |core: &DocumentCore| core.document.sections[0].paragraphs.iter().map(|p| p.file_vertical_pos.clone()).collect::<Vec<_>>();
    let (saved, first) = (lines(&opened(&core.export_hwpx_native().unwrap())), lines(&plain));
    // 다시 지은 문단 3 의 줄은 HWPX 에 싣지 않는다.
    assert!(saved.len() == first.len() && saved.iter().zip(&first).enumerate().all(|(at, (now, had))| if at == 3 { now.is_none() } else { now == had }), "저장본의 줄 자리 {saved:?}");
}

fn sample(prefix: &str) -> DocumentCore {
    let (dir, name) = prefix.rsplit_once('/').unwrap();
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(dir);
    let mut files = std::fs::read_dir(&dir).unwrap().map(|file| file.unwrap().path());
    let path = files.find(|path| path.file_name().is_some_and(|file| file.to_string_lossy().starts_with(name)) && path.extension().is_some_and(|e| e == "hwpx")).unwrap();
    opened(&std::fs::read(path).unwrap())
}
/// 본문 문단의 글줄 자리: (구역 첫 쪽에서 센 쪽, 단 위끝에서 잰 HU).
pub(super) fn lines_of(core: &DocumentCore, section: usize, para: usize) -> Vec<(usize, i32)> {
    fn walk(node: &RenderNode, para: usize, out: &mut Vec<f64>) {
        match &node.node_type {
            RenderNodeType::Table(_) | RenderNodeType::FootnoteArea | RenderNodeType::Header | RenderNodeType::Footer => {}
            RenderNodeType::TextLine(line) => out.extend((line.para_index == Some(para)).then_some(node.bbox.y)),
            _ => node.children.iter().for_each(|child| walk(child, para, out)),
        }
    }
    let before: usize = core.pagination[..section].iter().map(|result| result.pages.len()).sum();
    let mut out = Vec::new();
    for (page, content) in core.pagination[section].pages.iter().enumerate() {
        let mut found = Vec::new();
        walk(&core.build_page_render_tree((before + page) as u32).unwrap().root, para, &mut found);
        out.extend(found.into_iter().map(|y| (page, ((y - content.layout.body_area.y) * 75.0).round() as i32)));
    }
    out
}

/// 저장된 자리를 떠난 단에서는 저장된 첫 줄이 본문 안이라는 것도 근거가 아니다. 앞에 문단 하나를 넣으면 문단 82 의 첫 줄이 본문 아래끝(67,180)을 넘은 68,054 에 남고, 그 값을 적은
/// 저장본은 다시 열면 한 줄만 든 쪽이 생겼다. 한/글 2022: 다음 쪽 500·2,480, 뒤 문단 4,960·6,940.
#[test]
fn a_line_past_the_body_end_is_not_kept_by_its_old_place() {
    let mut core = sample("samples/hwpx/opengov/36388711");
    let end = core.document.sections[0].paragraphs[49].text.chars().count();
    core.split_paragraph_native(0, 49, end, None).unwrap();
    core.paginate_if_needed();
    let again = opened(&core.export_hwpx_native().unwrap());
    for core in [&core, &again] {
        let page = lines_of(core, 0, 81)[0].0 + 1;
        for (para, wanted) in [(82, [500, 2_480]), (83, [4_960, 6_940])] {
            let found = lines_of(core, 0, para);
            let same = found.len() == 2 && found.iter().zip(wanted).all(|(line, top)| line.0 == page && (line.1 - top).abs() <= 10);
            assert!(same, "문단 {para}: {found:?} ↔ 한/글 {page}쪽 {wanted:?}");
        }
    }
}

/// 쪽 맨 위에 저장된 문단에 글을 더 넣어도 그 쪽에서 시작한다 — 앞 쪽에 첫 줄이 안 들어 넘어간 것이라 줄이 늘었다고 돌아오지 않는다. 앞 쪽을 채운 나뉜 표 위에 첫 줄이 겹쳤다.
#[test]
fn a_paragraph_that_grew_still_opens_its_page() {
    let mut core = sample("samples/hwpx/record-floats/rowbreak_pages");
    let before = lines_of(&core, 1, 29);
    let end = core.document.sections[1].paragraphs[29].text.chars().count();
    core.insert_text_native(1, 29, end, &"여러 줄에 걸치게 넣는 시험 글입니다. ".repeat(8)).unwrap();
    core.paginate_if_needed();
    let after = lines_of(&core, 1, 29);
    assert!(before[0].1.abs() <= 10 && after.len() > before.len(), "이 시험의 전제: 쪽 맨 위에서 줄이 는다 {before:?} {after:?}");
    assert_eq!(after[0].0, before[0].0);
    // 한/글 2022: 0 · 2,560 · 5,120 …
    assert!(after.iter().enumerate().all(|(row, line)| (line.1 - row as i32 * 2_560).abs() <= 10), "{after:?}");
}

/// 떠 있는 표와 글자처럼 표가 한 문단에 든 공개 문서(1/11 → 12): 뒤 글은 글자처럼 표의 줄 아래에서 이어진다. 앞에서 Enter 하나를 쳐 그 문단이 쪽 가운데로 가도, 저장했다 다시 열어도 그렇다.
/// 기대값은 한/글 2022 가 저장한 줄(고치기 전)과, 고친 문서를 줄 없이 열어 새로 지은 줄이다. 뒤 글이 줄 하나 위로 가면 쪽마다 어긋나 나뉜 표(1/28)의 끝 조각에 다음 글이 겹쳤다.
#[test]
fn text_after_a_float_and_an_inline_table_goes_on_below_their_line() {
    let wanted: [(Option<(usize, usize)>, &[(usize, i32)]); 3] = [
        (None, &[(12, 16_833), (14, 21_751), (15, 24_951), (17, 31_962), (27, 33_677), (29, 0)]),
        (Some((9, 22)), &[(13, 21_633), (15, 26_551), (16, 29_751), (28, 59_387), (30, 41_101)]),
        (Some((2, 0)), &[(13, 19_233), (15, 24_151), (16, 27_351), (28, 59_387), (30, 41_101)]),
    ];
    for (split, wanted) in wanted {
        let mut core = sample("samples/hwpx/record-floats/rowbreak_pages");
        if let Some((para, at)) = split {
            core.split_paragraph_native(1, para, at, None).unwrap();
            core.paginate_if_needed();
        }
        let again = opened(&core.export_hwpx_native().unwrap());
        for core in [&core, &again] {
            for (para, top) in wanted {
                let found = lines_of(core, 1, *para);
                assert!((found[0].1 - top).abs() <= 40, "{split:?} 문단 {para}: {found:?} ↔ 한/글 {top}");
            }
        }
    }
}

/// 앞의 문단 하나를 지워도 나뉜 표(1/28)가 저장된 자리에서 그대로 나뉘면 그 뒤는 저장된 쪽 그대로다 — 표 뒤 문단은 다음 쪽 맨 위에 남는다(한/글 2022: 0 · 표 문단 둘을 지나 22,740). 표의 끝 조각 위에
/// 겹쳐 놓이던 것.
#[test]
fn the_page_after_a_table_split_where_it_was_stored_is_the_stored_one() {
    for gone in [22, 25] {
        let mut core = sample("samples/hwpx/record-floats/rowbreak_pages");
        let page = lines_of(&core, 1, 29)[0].0;
        core.delete_paragraph_native(1, gone).unwrap();
        core.paginate_if_needed();
        let again = opened(&core.export_hwpx_native().unwrap());
        for core in [&core, &again] {
            for (para, top) in [(28, 0), (31, 22_740)] {
                let found = lines_of(core, 1, para)[0];
                assert!(found.0 == page && (found.1 - top).abs() <= 40, "{gone} 문단 {para}: {found:?} ↔ 한/글 {top}");
            }
        }
    }
}

/// 떠 있는 표의 첫 칸에 Enter 하나를 치면 뒤가 칸 한 줄(1,740)만큼 내려간다 — 본문 한 줄보다 작아도 뒤 문단의 저장 자리는 옛 것이다. 저장도 놓인 자리를 적어야 다시 연 화면이 같다: 옛 자리로 적으면
/// 뒤의 떠 있는 표(1/5)만 그 자리로 되돌아갔다. 기대값은 한/글 2022 가 새로 지은 줄이다.
#[test]
fn a_table_grown_by_less_than_a_line_is_saved_where_the_rest_was_placed() {
    let mut core = sample("samples/hwpx/record-floats/rowbreak_pages");
    core.split_paragraph_in_cell_native(1, 2, 0, 0, 0, 0, None).unwrap();
    core.paginate_if_needed();
    let again = opened(&core.export_hwpx_native().unwrap());
    for core in [&core, &again] {
        for (para, top) in [(4, 51_545), (5, 54_745), (6, 7_950), (7, 51_961)] {
            let found = lines_of(core, 1, para)[0];
            assert!((found.1 - top).abs() <= 40, "문단 {para}: {found:?} ↔ 한/글 {top}");
        }
    }
}

/// 고친 화면과 저장했다 다시 연 문서의 본문 글줄을 한/글 2022 의 줄과 견준다. `*.edits.txt` = 부르는 편집(없으면 연 그대로), `*.lines.txt` = 고친 내용을 줄 없이 한/글이 새로 지어 저장한 것(연 그대로면 그
/// 시험지 자체)의 쪽 수와, 글이 있는 문단마다 줄 자리(단 위끝에서 HU).
fn assert_lines(document: &str, name: &str) {
    let mut core = opened(&std::fs::read(material(&format!("{document}.hwpx"))).unwrap());
    if let Ok(script) = std::fs::read_to_string(material(&format!("{name}.edits.txt"))) {
        edit(&mut core, &script);
    }
    let again = opened(&core.export_hwpx_native().unwrap());
    assert_drawn_lines(name, &[("화면", &core), ("다시 연 문서", &again)]);
}
fn assert_drawn_lines(name: &str, documents: &[(&str, &DocumentCore)]) {
    let record = std::fs::read_to_string(material(&format!("{name}.lines.txt"))).unwrap();
    for (when, core) in documents {
        let (mut drawn, mut wrong, mut seen, mut case) = (HashMap::<usize, Vec<i32>>::new(), Vec::new(), 0, "");
        for page in 0..core.page_count() {
            let mut stack = vec![(core.build_page_render_tree(page).unwrap().root, 0.0)];
            while let Some((node, top)) = stack.pop() {
                let top = if matches!(node.node_type, RenderNodeType::Column(_)) { node.bbox.y } else { top };
                match &node.node_type {
                    RenderNodeType::Table(_) | RenderNodeType::FootnoteArea | RenderNodeType::Header | RenderNodeType::Footer => {}
                    RenderNodeType::TextLine(line) => drawn.entry(line.para_index.unwrap_or(usize::MAX)).or_default().push(((node.bbox.y - top) * 75.0).round() as i32),
                    _ => stack.extend(node.children.into_iter().rev().map(|child| (child, top))),
                }
            }
        }
        for row in record.lines() {
            let (key, value) = row.split_once(' ').unwrap();
            match key {
                "pages" => assert_eq!(core.page_count().to_string(), value, "{name} {when}: 쪽 수"),
                "case" => case = value,
                para => {
                    let wanted: Vec<i32> = value.split(',').map(|top| top.parse().unwrap()).collect();
                    let found = drawn.get(&para.parse().unwrap()).cloned().unwrap_or_default();
                    // 글자처럼 개체와 한 줄에 든 글의 마디는 줄의 위끝이 아니라 제 글자의 위끝에 있다. 표만 든 줄에는 글줄 마디가 없다.
                    let near = |top: &i32| found.iter().any(|y| (y - top).abs() <= 60);
                    if !(near(&wanted[0]) || wanted.len() == 1 && found.iter().any(|y| *y > wanted[0] && *y < wanted[0] + 9_000 && core.document.sections[0].paragraphs[para.parse::<usize>().unwrap()].controls.iter().any(|c| crate::renderer::page_placement_list::control_common(c).is_some_and(|common| common.treat_as_char)))) {
                        wrong.push(format!("{case} 문단 {para}: {found:?} ↔ 한/글 {wanted:?}"));
                    }
                    seen += 1;
                }
            }
        }
        assert!(seen > 50, "{name}: 견준 문단 {seen}");
        assert!(wrong.is_empty(), "{name} {when}: 다름 {} — {:?}", wrong.len(), &wrong[..wrong.len().min(4)]);
    }
}

/// 글자처럼 표에 행을 넣고 지우면 표가 앉은 줄이 따라간다 — 표가 혼자든, 글이나 다른 표와 한 문단이든, 캡션이 달렸든. 화면의 뒤 글이 표에 덮이지 않고, 저장본을 다시 열어도 자란 만큼을 한 번 더 내리지
/// 않는다.
#[test]
fn a_row_follows_its_inline_table_when_table_rows_come_and_go() {
    assert_lines("u2_rows", "u2_rows_row");
    assert_lines("u2_rows", "u2_rows_cut");
}

/// 앞 줄은 앞 쪽에 남고 글자처럼 표의 줄만 다음 쪽으로 간 문단(한/글이 저장한 줄 63,360 · 0)을 열면 뒤 문단은 표의 줄 바로 아래다. 표의 줄 높이나 줄 간격을 두 번 세던 것.
#[test]
fn text_below_an_inline_table_that_went_on_to_the_next_page_follows_its_row() {
    assert_lines("u1_cross", "u1_cross");
}

/// 앞의 문단을 지워 자리가 나면 쪽 맨 위에 저장돼 있던 글자처럼 표가 앞 쪽으로 올라온다. 떠 있는 표와 한 문단인 글자처럼 표가 자라 다음 쪽으로 가면 그 줄의 자리도 그 쪽의 것이다.
#[test]
fn an_inline_table_that_opened_a_page_comes_back_when_there_is_room() {
    assert_lines("u3_after", "u3_after_del");
}

/// 앞 표에 행을 넣어 뒤가 밀린 떠 있는 그림. 글 없이 글자처럼 그림과 한 문단이면 뒤 글은 그림 위에 드는 줄만 위에, 나머지는 그림 아래에 둔다. 줄이 그림에 걸리는 문단은 줄째 그림 아래다.
#[test]
fn text_keeps_off_a_picture_that_shares_its_paragraph_with_an_inline_one() {
    assert_lines("u5_pic", "u5_pic_row");
}

/// 쪽 끝에서 감춘 빈 줄(구역의 '빈 줄 감추기')은 앞 쪽의 끝에 적는다. 다음 쪽 맨 위로 적으면 0 이 둘 이어져 다시 열 때 빈 줄 하나만 든 쪽이 생겼다.
#[test]
fn blank_lines_hidden_at_the_page_end_are_saved_there() {
    assert_lines("u4_hide", "u4_hide_row");
}

/// 쪽을 여는 줄의 자리는 문단 위 간격 그대로(1,000) 적는다. 그린 픽셀에서 읽은 999 로 적으면 다시 열 때 글자처럼 표가 앞 간격만큼 위에 놓였다(공개 문서, 표 0/2 에 행 하나: 한/글 2022 의 줄 1,000).
#[test]
fn a_page_origin_is_saved_as_the_space_before_it() {
    let mut core = sample("samples/hwpx/record-floats/rowbreak_pages");
    let rows = core.document.sections[0].paragraphs[2].controls.iter().find_map(|c| if let crate::model::control::Control::Table(t) = c { Some(t.row_count) } else { None }).unwrap();
    core.insert_table_row_native(0, 2, 0, rows - 1, true).unwrap();
    core.paginate_if_needed();
    let again = opened(&core.export_hwpx_native().unwrap());
    for (para, tops) in [(3, vec![500, 2_900, 5_300, 7_700]), (4, vec![10_600]), (5, vec![13_500]), (6, vec![1_000]), (7, vec![500])] {
        assert_eq!(again.document.sections[0].paragraphs[para].tops_in_file(), tops, "문단 {para}");
    }
}

/// 나뉜 떠 있는 표와 글자처럼 표가 한 문단이고, 글자처럼 표에 행을 넣어 그 줄이 떠 있는 표의 끝 조각 아래(뒤 쪽 맨 위)로 간 문단. 쪽 원점에 저장된 것은 줄이고 표는 두 쪽 앞에서 시작한다 — 다시 열 때 문단째 그
/// 쪽에서 시작시키면 표가 한 쪽 늦고 뒤가 41,100 내려갔다. 기대값은 한/글 2022 가 새로 지은 줄이다.
#[test]
fn a_line_pushed_past_its_own_split_table_does_not_open_the_page_for_the_table() {
    let mut core = sample("samples/hwpx/record-floats/rowbreak_pages");
    let table = |core: &DocumentCore| match &core.document.sections[1].paragraphs[28].controls[1] {
        crate::model::control::Control::Table(table) => table.row_count,
        _ => panic!("이 시험의 전제: 둘째 개체는 표다"),
    };
    let rows = table(&core);
    core.insert_table_row_native(1, 28, 1, rows - 1, true).unwrap();
    core.paginate_if_needed();
    let again = opened(&core.export_hwpx_native().unwrap());
    assert_eq!(again.document.sections[1].paragraphs[28].tops_in_file()[0], 500, "저장본의 줄");
    for core in [&core, &again] {
        for (para, top) in [(27, 33_677), (29, 14_252), (32, 36_992), (33, 40_552), (34, 48_252)] {
            let found = lines_of(core, 1, para)[0];
            assert!((found.1 - top).abs() <= 40, "문단 {para}: {found:?} ↔ 한/글 {top}");
        }
    }
}

/// 글자처럼 표·그림이 안 들어가 앞 줄만 앞 쪽에 남은 문단(한/글이 저장한 줄 63,360 · 4,600 · 글 1,100 다음이 0). 앞 줄의 `vertsize` 는 넘어간 개체의 높이다 — 그 높이로 재면 문단째 다음 쪽으로 가고, 거기서 저장된 쪽
/// 경계를 또 따라 앞 줄 하나만 든 쪽이 생겼다(공개 문서 `issue10298__nqf_framework_study` 2/92). 문단 보호로 함께 넘어간 것은 표가 제 줄(1,980)에 앉는다 — 앞 줄의 표 높이만큼 아래에 놓여 뒤 글을 덮던 것.
#[test]
fn a_line_left_before_an_object_is_measured_by_its_own_text() {
    assert_lines("v1_cross", "v1_cross");
}

/// 고친 자리 뒤의 쪽 끝과 떠 있는 표의 아래. 앞에 Enter 하나를 쳐 그림 글머리로 시작하는 줄이 본문 아래끝을 넘으면 다음 쪽으로 가고(1,178~1,678HU 넘친 채 앞 쪽에 남던 것), 떠 있는 표에 본문 한 줄보다 낮은 행을 넣거나
/// 칸에 Enter 를 쳐도 뒤 글은 표가 자란 만큼 내려간다(자란 만큼이 뒤 문단의 줄 간격에서 사라지던 것).
#[test]
fn text_after_an_edit_is_laid_without_the_old_lines_word() {
    assert_lines("v2_grow", "v2_grow_all");
}

/// 표의 칸에 Enter 를 쳐 저장한 파일. 뒤 문단의 쪽 원점이 표가 작던 때의 것이라 따르면 앞 쪽이 거의 빈 채 끝난다. 한/글 2022 는 저장된 원점과 상관없이 이어 놓는다.
#[test]
fn a_page_origin_left_from_before_an_edit_does_not_open_a_page() {
    let mut old = opened(&std::fs::read(material("v3_stale.hwpx")).unwrap());
    edit(&mut old, &std::fs::read_to_string(material("v3_stale_grown.edits.txt")).unwrap());
    assert_drawn_lines("v3_stale_grown", &[("옛 저장본", &opened(&old.export_hwpx_native().unwrap()))]);
}

/// 고치지 않은 문서의 떠 있는 표 뒤와, 떠 있는 표·글자처럼 표가 한 문단인 쪽 끝. 앞 간격이 있는 표 문단이 쪽을 열면 뒤의 글이 몇백 HU 위로 갔다(둘째 문단부터 500 — 이어 온 자리와 저장 자리가 같은데 저장 기준을 500 으로 잘못
/// 세움). 한 문단의 글자처럼 표의 줄이 떠 있는 표 아래에 안 들면 한/글은 문단째 다음 쪽으로 보낸다(줄 9,966 = 3,800 + 6,166) — 두 표가 겹치거나 떠 있는 표만 앞 쪽에 남던 것.
#[test]
fn text_after_a_float_that_opens_a_page_stands_where_it_was_stored() {
    assert_lines("v4_open", "v4_open");
}

/// 떠 있는 표와 글자처럼 표가 한 문단이고 표나 줄이 쪽 끝에 걸릴 때. 표가 행 사이에서 나뉘면 첫 조각은 이 쪽에 남고 줄은 나머지 조각 바로 아래(앞 간격은 묻힌다), 나누지 않는 표는 표만 다음 쪽으로 가고 줄은 이 쪽 제자리,
/// 표가 다 들고 줄만 안 들면 문단째 다음 쪽이다. 기대값은 한/글 2022 가 저장한 줄이다. 첫째 꼴까지 문단째 넘기던 것(35사례 가운데 일곱)과 뒤 글이 줄 하나 어긋나던 것.
#[test]
fn a_float_and_an_inline_table_of_one_paragraph_part_at_the_page_end_as_in_hangul() {
    assert_lines("x3_edge", "x3_edge");
}

/// 같은 시험지의 사례마다 바로 앞 문단에 글 100자. 두세 줄 내려가 나뉘지 않던 표가 나뉘거나 문단째 넘어간다. 떠 있는 표에 밀린 줄의 저장 자리가 본문을 넘은 것을 문단이 다음 쪽에서 시작한 증거로 읽어, 이 쪽에서 나뉠 표가 통째로
/// 다음 쪽으로 갔다(24줄5행TABLE: 줄 14,566, 한/글 2022 3,366).
#[test]
fn text_typed_above_a_mixed_paragraph_moves_it_as_in_hangul() {
    assert_lines("x3_edge", "x3_edge_above");
}

/// 사례 다섯에서 떠 있는 표를 반으로 가른 뒤(r16-3 은 여러 쪽 표 뒤 문단의 첫 줄이 다시 열 때 앞 쪽 바닥으로 가는 다른 결함이 남아 뺐다). 나뉜 표의 끝 조각 바로 뒤 문단이 자리차지 그림을 달고 있으면, 저장된 줄은 그림에 밀린 자리(51,966)다. 그 자리를 문단 위끝으로 읽으면 다시 열 때 이 쪽에 든 그림이 다음 쪽 맨 위로 가 뒤 글을 덮는다.
#[test]
fn a_picture_below_the_last_piece_of_a_table_stays_on_its_page_when_reopened() {
    assert_seats("r16_rand", "r16_rand_split");
}

/// 이어지는 문서 셋(한/글 2022 가 저장한 줄): 나뉜 표의 끝 조각 아래로 더 내려오는 넘어온 그림(`h01_pec` — 뒤 글이 그림 위에 놓여 5쪽이 4쪽이 되던 것), 글과 떠 있는 표와 글자처럼 표가 한 문단(`d02_mix`), 줄이 아직 남은
/// 나뉜 표에 뒤 문단의 앞 간격을 빌려주던 것(`d09_mix`).
#[test]
fn mixed_paragraphs_in_running_documents_stand_where_they_were_stored() {
    for name in ["h01_pec", "d02_mix", "d09_mix"] {
        let core = opened(&std::fs::read(material(&format!("{name}.hwpx"))).unwrap());
        assert_drawn_lines(name, &[("연 문서", &core)]);
    }
}

/// 앞에서 엔진이 높이를 덜 센 쪽에서도(문단 33 의 그림과 표는 아직 옛 길이라 한 쪽 앞에 놓인다) 저장된 쪽을 여는 줄에서 한/글이 저장한 쪽과 다시 만난다: 떠 있는 표 + 글자처럼 표인 문단 34 의 둘째 줄이 다음 쪽 0 이다. 두면 뒤 열 문단이
/// 앞 쪽으로 당겨졌다. 기대값은 한/글 2022 가 저장한 줄이다.
#[test]
fn a_mixed_paragraph_meets_the_stored_pages_again_at_its_own_page_opening_line() {
    let core = opened(&std::fs::read(material("d06_mix.hwpx")).unwrap());
    let page = lines_of(&core, 0, 35)[0].0;
    for (para, top) in [(35, 1_980), (36, 5_940), (37, 7_920), (38, 19_800), (40, 51_756), (42, 59_716), (43, 63_696)] {
        let found = lines_of(&core, 0, para)[0];
        assert!(found.0 == page && (found.1 - top).abs() <= 40, "문단 {para}: {found:?} ↔ 한/글 {top}");
    }
    let next = lines_of(&core, 0, 44)[0];
    assert!(next.0 == page + 1 && next.1.abs() <= 40, "문단 44: {next:?} ↔ 한/글 다음 쪽 0");
}

/// 고친 자리 뒤에서 글 한 줄 + 줄바꿈 + 글자처럼 표가 쪽을 넘을 때: 외톨이줄 보호면 문단째 다음 쪽, '다음 문단과 함께'면 첫 줄은 이 쪽에 남는다. 기대값은 같은 손질을 줄 없이 한/글 2022 가 지은 것이다.
#[test]
fn a_line_above_an_inline_table_keeps_the_paragraph_rules_after_an_edit() {
    let path = format!("{}/tests/fixtures/free_tables/k1_cross.hwpx", env!("CARGO_MANIFEST_DIR"));
    for (typed, para, wanted) in [(1815, 1840, [(0, 0), (0, 1_980)]), (1877, 1902, [(0, 61_380), (1, 0)])] {
        let mut core = opened(&std::fs::read(&path).unwrap());
        core.insert_text_native(0, typed, 0, "가").unwrap();
        core.paginate_if_needed();
        let again = opened(&core.export_hwpx_native().unwrap());
        for core in [&core, &again] {
            let found = lines_of(core, 0, para);
            let first = found[0].0;
            let same = found.iter().zip(wanted).all(|(line, (page, top))| line.0 - first == page && (line.1 - top).abs() <= 60);
            assert!(same && found.len() <= wanted.len(), "문단 {para}: {found:?} ↔ 한/글 {wanted:?}");
        }
    }
}
