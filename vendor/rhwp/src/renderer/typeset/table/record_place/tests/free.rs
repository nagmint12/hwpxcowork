//! [hwpx-cowork] 2026-12-25 6종 표를 고친 뒤: 이어 짠 쪽 = 처음부터 짠 쪽, 되돌리면 처음으로, 저장했다 열어도 같다, 쪽 나눔이 밀린 동안에도 지금 표를 그린다.
//! 놓이는 자리 자체는 한/글 기록과 견준다(`sheets.rs`). 여기의 대조군은 같은 엔진이 처음부터 짠 결과다.
use super::*;
use sheets::{drawn, Sheet, PLACES};

fn sheet(name: &str) -> DocumentCore {
    let path = format!("{}/tests/fixtures/free_tables/{name}.hwpx", env!("CARGO_MANIFEST_DIR"));
    let mut core = DocumentCore::from_bytes(&std::fs::read(path).unwrap()).unwrap();
    core.paginate_if_needed();
    core
}
/// 시험지 사례의 표가 달린 문단(첫 표).
fn host(name: &str, case: &str) -> usize {
    let path = format!("{}/tests/fixtures/free_tables/hangul.txt", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(path).unwrap();
    let mut lines = text.lines().skip_while(|line| !line.starts_with(&format!("C {name} {case} ")));
    lines.find_map(|line| line.strip_prefix("T ")).unwrap().split(' ').next().unwrap().parse().unwrap()
}
fn control(core: &DocumentCore, para: usize) -> usize {
    core.document.sections[0].paragraphs[para].controls.iter().position(|c| matches!(c, Control::Table(_))).unwrap()
}
fn fresh(core: &mut DocumentCore) -> Sheet {
    core.paginate_if_needed();
    core.paginate_if_needed();
    drawn(core)
}

/// 나뉜 어울림 · 제한 끔 · 쪽 기준(나뉨) · 같은 쪽 다시 조판 · 둘째 단에서 나뉨.
const CASES: [(&str, &str); 6] = [
    ("t1_side", "sp-cell"),
    ("t1_side", "sp-table-unl"),
    ("t3_neg", "page-split-unl"),
    ("t3_neg", "neg-tb-unl-early"),
    ("t5_rest", "keep-unl"),
    ("t4_cols", "tb-lim-split-wide"),
];

#[test]
fn an_edited_free_table_is_paged_like_a_fresh_one_and_goes_back() {
    let long = "가나다라마바사 아자차카타파하 ".repeat(20);
    for (name, case) in CASES {
        let mut core = sheet(name);
        let para = host(name, case);
        let control = control(&core, para);
        let before = drawn(&core);
        core.insert_text_in_cell_native(0, para, control, 0, 0, 0, &long).unwrap();
        core.paginate_if_needed();
        let grown = drawn(&core);
        assert!(grown != before, "{case}: 표가 그대로다");
        assert!(grown == fresh(&mut core), "{case}: 키운 뒤 이어 짠 쪽이 처음부터 짠 쪽과 다르다");
        let mut opened = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
        opened.paginate_if_needed();
        assert!(drawn(&opened) == grown, "{case}: 키운 저장본을 다시 열면 다르다");
        core.delete_text_in_cell_native(0, para, control, 0, 0, 0, long.chars().count()).unwrap();
        core.paginate_if_needed();
        assert!(drawn(&core) == before, "{case}: 도로 줄이면 처음과 다르다");
        assert!(fresh(&mut core) == before, "{case}: 줄인 뒤 처음부터");
    }
}

#[test]
fn a_free_table_changed_while_paging_waits_is_painted_as_it_is_now() {
    for (name, case) in CASES {
        let mut core = sheet(name);
        let para = host(name, case);
        let control = control(&core, para);
        core.set_typeset_tail_deferral(true);
        core.set_page_def_native(0, r#"{"marginLeft":9000}"#).unwrap();
        core.insert_table_row_native(0, para, control, 0, true).unwrap();
        core.insert_text_in_cell_native(0, para, control, 0, 0, 0, "고침").unwrap();
        core.insert_table_row_native(0, para, control, 0, true).unwrap();
        for page in 0..core.page_count() {
            core.build_page_render_tree(page).unwrap();
        }
        let stale = crate::renderer::list_layout::tallies().into_iter().find(|(name, _)| *name == "record_stale").unwrap().1;
        assert_eq!(stale, 0, "{case}");
        core.set_typeset_tail_deferral(false);
        core.paginate();
        let now = drawn(&core);
        assert!(now == fresh(&mut core), "{case}: 마저 짠 쪽이 처음부터 짠 쪽과 다르다");
    }
}

/// 앞 표가 자라 뒤 글이 밀리면 쪽 끝의 글자처럼 표는 저장 자리로는 들어도 지금 흐름으로 안 드니 다음 쪽이다. 고친 직후의 화면이 한/글이 연 저장본과 같다(`t12_tail` page-tb: 한/글
/// 다음 쪽 0. 전에는 본문 아래로 1,103 넘쳤다 — 공개 문서 `issue6778` 문단 50 의 꼴).
#[test]
fn an_inline_table_behind_a_grown_table_goes_to_the_next_page() {
    let mut core = DocumentCore::from_bytes(&sheet("t11_tail").export_hwpx_native().unwrap()).unwrap();
    core.paginate_if_needed();
    for case in ["sq-wide", "sq-unl", "page-tb"] {
        let para = host("t11_tail", case);
        let control = control(&core, para);
        for _ in 0..3 {
            core.split_paragraph_in_cell_native(0, para, control, 0, 0, 0, None).unwrap();
        }
    }
    core.paginate_if_needed();
    let mut saved = sheet("t12_tail");
    let (shown, opened) = (drawn(&core), drawn(&saved));
    assert!(shown.tables == opened.tables, "화면 {:?}\n저장본 {:?}", shown.tables, opened.tables);
    assert!(fresh(&mut saved).tables == opened.tables);
}

/// 글과 글자처럼 표가 한 문단에 들고 앞이나 옆에 6종 표가 있으면, 글을 쳐도 줄이 표를 덮지 않는다(공개 문서 `issue9673`: 쪽을 채운 조각 다음 문단에 한 글자만 쳐도 여섯 줄이 조각 위에
/// 겹쳤다). 화면 = 처음부터 짠 것 = 저장해 다시 연 것.
#[test]
fn text_typed_beside_an_inline_table_keeps_off_the_free_table() {
    let long = "표 뒤에 넣는 여러 줄 글입니다. 문단이 길어지도록 적습니다. ".repeat(5);
    for (name, case) in [("z1_after", "full-one"), ("z1_after", "r3-mid"), ("z1_after", "half-six"), ("z2_beside", "l-small"), ("z2_beside", "r-wide"), ("z3_cross", "l-mid-24")] {
        let mut core = sheet(name);
        let own = host(name, case);
        let inline = |para: &crate::model::paragraph::Paragraph| para.controls.iter().any(|c| matches!(c, Control::Table(t) if t.common.treat_as_char));
        let para = (own + 1..).find(|para| inline(&core.document.sections[0].paragraphs[*para])).unwrap();
        for text in [".", long.as_str()] {
            core.insert_text_native(0, para, 0, text).unwrap();
            core.paginate_if_needed();
        }
        let shown = drawn(&core);
        let pieces = &shown.tables[&(own, 0)];
        let hits = shown.lines[&para].iter().filter(|line| {
            let across = if name == "z1_after" { true } else { line.2 < pieces[0].1 + 16_000 - 12 && (pieces[0].1 == 0 || line.2 >= pieces[0].1) };
            across && pieces.iter().any(|piece| piece.0 == line.0 && line.1 + 1_100 > piece.2 + 12 && line.1 + 12 < piece.2 + piece.3)
        });
        assert_eq!(hits.count(), 0, "{case}: 글이 표를 덮는다 {:?} ↔ {pieces:?}", shown.lines[&para]);
        assert!(shown == fresh(&mut core), "{case}: 처음부터 짠 쪽과 다르다");
        let mut opened = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
        opened.paginate_if_needed();
        assert!(drawn(&opened) == shown, "{case}: 저장해 다시 열면 다르다");
    }
}

/// 줄 고리가 앉힌 글자처럼 사각형과 그림은 제 줄이 있는 쪽에 한 번만 그린다(한/글 2022 기록, `z3_cross` — 쪽은 0 부터).
#[test]
fn inline_objects_of_a_paragraph_that_crosses_pages_are_painted_where_hangul_puts_them() {
    fn walk(node: &serde_json::Value, kind: &str, inside: bool, out: &mut Vec<[f64; 4]>) {
        let own = node["type"].as_str().unwrap_or_default();
        let at = |key: &str| node["bbox"][key].as_f64().unwrap_or_default();
        if own == kind && !inside {
            out.push([at("x"), at("y"), at("w"), at("h")]);
        }
        for child in node["children"].as_array().into_iter().flatten() {
            walk(child, kind, inside || own == "Table", out);
        }
    }
    let core = sheet("z3_cross");
    let hu = |px: f64| (px * 75.0).round() as i32;
    for (case, kind, page, x, y) in [("l-rect-24", "Rect", 17, 31_068, 57_420), ("l-rect-28", "Rect", 20, 34_236, 0), ("l-pics-24", "Image", 21, 35_052, 57_420), ("l-pics-28", "Image", 24, 16_000, 1_980)] {
        let mut found = Vec::new();
        for at in page - 1..=page + 1 {
            let tree: serde_json::Value = serde_json::from_str(&core.build_page_render_tree(at).unwrap().root.to_json()).unwrap();
            let body = core.pagination[0].pages[at as usize].layout.body_area;
            let mut nodes = Vec::new();
            walk(&tree, kind, false, &mut nodes);
            let sized = nodes.into_iter().filter(|n| (hu(n[2]) - 5_000).abs() < 40 && (hu(n[3]) - 2_000).abs() < 40);
            found.extend(sized.map(|n| (at, hu(n[0] - body.x), hu(n[1] - body.y))));
        }
        let near = |spot: &(u32, i32, i32)| spot.0 == page && (spot.1 - x).abs() <= 12 && (spot.2 - y).abs() <= 12;
        assert!(found.len() == 1 && near(&found[0]), "{case}: 한/글 ({page}, {x}, {y}) 엔진 {found:?}");
    }
}

/// 표를 키워 저장한 파일에서, 저장 자리는 쪽 끝이지만 지금은 쪽 가운데인 빈 문단을 쪽의 꼬리로 거두지 않는다(공개 문서 `issue8842`: 빈 문단 둘과 뒤 글이 같은 자리에 겹쳤다).
#[test]
fn an_empty_paragraph_saved_at_a_page_end_keeps_its_line_when_it_moves_to_the_middle() {
    let (host, para) = (329, 340);
    let mut core = sheet("o4_page");
    let control = control(&core, host);
    let length = core.document.sections[0].paragraphs[para].text.chars().count();
    core.delete_text_native(0, para, 0, length).unwrap();
    for _ in 0..9 {
        core.split_paragraph_in_cell_native(0, host, control, 0, 0, 0, None).unwrap();
    }
    core.paginate_if_needed();
    let shown = drawn(&core);
    let mut opened = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
    opened.paginate_if_needed();
    let opened = drawn(&opened);
    assert_eq!(opened.lines[&para], shown.lines[&para]);
    assert_eq!(opened.lines[&(para + 1)], shown.lines[&(para + 1)]);
    assert!(opened.lines[&para][0].1 + 1_100 < opened.lines[&(para + 1)][0].1);
}

/// 한/글이 저장한 시험지에서 표나 글이 늘어난 뒤의 줄 자리를 한/글 2022 가 놓은 것과 견준다(`edits.txt`). 저장된 쪽의 바닥·원점을 이제 없는 자리에서 믿으면 넘친 한두 줄만 든 쪽이 생기거나, 줄이
/// 본문 아래에 서거나, 빈 줄이 사라진다. 화면과 저장해 다시 연 것이 모두 같아야 한다.
/// 뒤의 여섯은 어울림 옆에서 편집이 단 폭으로 지은 줄(문단에는 한 줄, 화면은 두 줄)과 두 단이다: 다음 단으로 이어지는 조각 옆의 문단, 옛 띠의 틈이 남은 문단, 단 바닥의 끝 줄, 다음 단을 기다리는 표.
/// 그 뒤 다섯은 표가 한 줄이 못 되게 자란 쪽의 끝(드는 빈 줄, 외톨이줄 보호 문단)과 저장(넘어온 짧은 조각 아래 첫 문단, 글이 없는 옆 조각, 편집이 지은 줄과 높이가 다른 줄)이다.
#[test]
fn text_after_a_grown_free_table_stands_where_hangul_puts_it() {
    let path = format!("{}/tests/fixtures/free_tables/edits.txt", env!("CARGO_MANIFEST_DIR"));
    let answers = std::fs::read_to_string(path).unwrap();
    type Lines = Vec<(usize, Vec<(i32, i32)>)>;
    let mut edits: Vec<(Vec<&str>, Lines)> = Vec::new();
    for line in answers.lines().filter(|line| !line.starts_with('#')) {
        let parts: Vec<&str> = line.split(' ').collect();
        if parts[0] == "E" {
            edits.push((parts[1..].to_vec(), Vec::new()));
            continue;
        }
        let spot = |text: &&str| text.split_once(',').map(|(page, y)| (page.parse().unwrap(), y.parse().unwrap())).unwrap();
        edits.last_mut().unwrap().1.push((parts[1].parse().unwrap(), parts[2..].iter().map(spot).collect()));
    }
    assert_eq!(edits.len(), 32);
    let mut wrong: Vec<String> = Vec::new();
    for (edit, want) in &edits {
        let [name, case, kind, para, times, first, _] = edit[..] else { panic!("{edit:?}") };
        let (para, times, first): (usize, usize, usize) = (para.parse().unwrap(), times.parse().unwrap(), first.parse().unwrap());
        let mut core = sheet(name);
        if kind == "cell" {
            let control = control(&core, para);
            for _ in 0..times {
                core.split_paragraph_in_cell_native(0, para, control, 0, 0, 0, None).unwrap();
            }
        } else {
            core.insert_text_native(0, para, 0, &"표 안에 넣는 여러 줄 글입니다. 칸이 자라도록 길게 적습니다. ".repeat(times)).unwrap();
        }
        core.paginate_if_needed();
        let shown = drawn(&core);
        assert!(shown == fresh(&mut core), "{name} {case}: 처음부터 짠 쪽과 다르다");
        let mut opened = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
        opened.paginate_if_needed();
        for (how, sheet) in [("화면", &shown), ("다시 연 것", &drawn(&opened))] {
            let base = sheet.lines[&first][0].0;
            for (at, spots) in want {
                // 글자처럼 표만 든 줄은 글줄 마디가 없다.
                let Some(got) = sheet.lines.get(at) else {
                    if !sheet.tables.contains_key(&(*at, 0)) {
                        wrong.push(format!("{name} {case} {how}: 문단 {at} 줄이 없다"));
                    }
                    continue;
                };
                let mut lines: Vec<(i32, i32)> = got.iter().map(|line| (line.0 - base, line.1)).collect();
                lines.dedup_by(|a, b| a.0 == b.0 && (a.1 - b.1).abs() <= 12);
                if lines.len() != spots.len() || lines.iter().zip(spots).any(|(a, b)| a.0 != b.0 || (a.1 - b.1).abs() > 12) {
                    wrong.push(format!("{name} {case} {how}: 문단 {at} 한/글 {spots:?} 엔진 {lines:?}"));
                }
            }
        }
    }
    assert!(wrong.is_empty(), "다름 {}\n{}", wrong.len(), wrong.iter().take(20).cloned().collect::<Vec<_>>().join("\n"));
}
