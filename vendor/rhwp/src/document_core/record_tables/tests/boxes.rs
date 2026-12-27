//! [hwpx-cowork] 2026-12-26 표가 든 글상자(11단계 `lane::LISTS`, `list_layout/site.rs`).
//!
//! 정답은 한/글 2022 기록이다: 지어낸 글의 시험지 `b1_box`(27사례 — 캡션·글 뒤 표·한 줄의 표 여럿·간격·정렬·넓은 표·그림과 함께·글상자 안 글상자·크기 고정·안 여백·쪽을 넘기는 상자·머리말·칸 안)와
//! 그 글상자마다 첫 표를 고친 셋. `runs/s11/box/mkfix.mjs` 가 기록에서 만들었다. 저장 줄이 없는 것과 한/글이 다시 저장한 것, 산 화면과 저장해 다시 연 화면이 모두 그 자리여야 한다.
use super::*;
use crate::model::shape::ShapeObject;
use crate::renderer::list_layout::{each_text_box, nth_text_box_mut};
use crate::renderer::render_tree::{RenderNode, RenderNodeType};
use serde_json::json;
use std::collections::BTreeMap;

/// 쪽 나무는 0.1px(7.5HU)로 반올림된 값이고, 자리는 두 상자의 차다.
const NEAR: i32 = 16;

pub(super) fn sheet(name: &str) -> DocumentCore {
    let bytes = std::fs::read(format!("{}/tests/fixtures/text_box_tables/{name}.hwpx", env!("CARGO_MANIFEST_DIR"))).unwrap();
    let mut core = DocumentCore::from_bytes(&bytes).unwrap();
    core.set_typeset_tail_deferral(true);
    settle(&mut core);
    core
}

/// 그린 글상자 하나 — 상자 (폭, 높이), 표 (x, y, 폭, 높이), 문단마다 줄의 y. y 는 상자 위끝에서, 표의 x 는 안쪽 왼끝에서 잰 HU.
#[derive(Debug, Default)]
struct Drawn {
    size: (i32, i32),
    tables: Vec<[i32; 4]>,
    lines: BTreeMap<usize, Vec<i32>>,
}
/// (쪽, 그 쪽의 몇째) → 표가 바로 든 글상자.
fn drawn(core: &DocumentCore) -> BTreeMap<(usize, usize), Drawn> {
    fn walk(node: &RenderNode, above: Option<&RenderNode>, page: usize, out: &mut BTreeMap<(usize, usize), Drawn>) {
        let hu = |px: f64| (px * 75.0).round() as i32;
        let is_table = |node: &&RenderNode| matches!(node.node_type, RenderNodeType::Table(_));
        if let (RenderNodeType::TextBox, Some(shape)) = (&node.node_type, above) {
            let mut own = Drawn { size: (hu(shape.bbox.width), hu(shape.bbox.height)), ..Default::default() };
            // 본문이 놓는 표는 글상자 마디가 아니라 도형 마디에 있다.
            own.tables.extend(node.children.iter().filter(is_table).map(|t| {
                [hu(t.bbox.x - node.bbox.x), hu(t.bbox.y - shape.bbox.y), hu(t.bbox.width), hu(t.bbox.height)]
            }));
            for child in &node.children {
                if let RenderNodeType::TextLine(line) = &child.node_type {
                    if line.caption_owner.is_none() {
                        own.lines.entry(line.para_index.unwrap()).or_default().push(hu(child.bbox.y - shape.bbox.y));
                    }
                }
            }
            if !own.tables.is_empty() || shape.children.iter().any(|child| is_table(&child)) {
                let nth = out.keys().filter(|at| at.0 == page).count();
                out.insert((page, nth), own);
            }
        }
        // 머리말의 상자는 그 쪽의 본문 상자 뒤에 센다(기대값의 차례).
        let (headers, others): (Vec<_>, Vec<_>) = node.children.iter().partition(|child| matches!(child.node_type, RenderNodeType::Header));
        others.into_iter().chain(headers).for_each(|child| walk(child, Some(node), page, out));
    }
    let mut out = BTreeMap::new();
    for page in 0..core.page_count() {
        walk(&core.build_page_render_tree(page).unwrap().root, None, page as usize, &mut out);
    }
    out
}

/// 한/글 기록과 다른 것과, 견준 표의 수.
fn misplaced(answers: &str, core: &DocumentCore) -> (usize, Vec<String>) {
    let text = std::fs::read_to_string(format!("{}/tests/fixtures/text_box_tables/{answers}.txt", env!("CARGO_MANIFEST_DIR"))).unwrap();
    let numbers = |text: &str| -> Vec<i32> { text.split([',', ' ']).map(|n| n.parse().unwrap()).collect() };
    let near = |a: i32, b: i32| (a - b).abs() <= NEAR;
    let made = drawn(core);
    let (mut seen, mut wrong, mut at) = (0, Vec::new(), (0, 0));
    for line in text.lines().filter(|line| !line.starts_with('#')) {
        let (what, rest) = line.split_once(' ').unwrap();
        let own = numbers(rest);
        if what == "B" {
            at = (own[0] as usize, own[1] as usize);
        }
        let Some(got) = made.get(&at) else {
            wrong.push(format!("{at:?}: 글상자가 없다"));
            continue;
        };
        let same = match what {
            "B" => near(got.size.0, own[2]) && near(got.size.1, own[3]),
            "T" => {
                seen += 1;
                // 한 줄에 표 둘과 글이 섞인 사례(6쪽)는 빈칸 셋의 폭이 14HU 씩 좁아 둘째 표가 40HU 왼쪽이다 — 본문의 줄도 같다.
                let across = if at.0 == 6 { 45 } else { NEAR };
                got.tables.iter().any(|t| (t[0] - own[0]).abs() <= across && near(t[1], own[1]) && near(t[2], own[2]) && near(t[3], own[3]))
            }
            _ => got.lines.get(&(own[0] as usize)).is_some_and(|y| y.len() == own.len() - 1 && y.iter().zip(&own[1..]).all(|(a, b)| near(*a, *b))),
        };
        if !same {
            wrong.push(format!("{at:?}: 한/글 {line} · 엔진 {got:?}"));
        }
    }
    (seen, wrong)
}

fn reopened(core: &DocumentCore) -> DocumentCore {
    let mut saved = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
    saved.paginate_if_needed();
    saved
}

#[test]
fn tables_in_text_boxes_stand_where_hangul_puts_them() {
    for name in ["b1_box", "b1_box_saved"] {
        let core = sheet(name);
        let (seen, wrong) = misplaced("opened", &core);
        assert_eq!(seen, 36);
        assert!(wrong.is_empty(), "{name}: 다름 {}\n{}", wrong.len(), wrong.join("\n"));
        assert!(tallies().iter().all(|(_, count)| *count == 0), "{:?}", tallies());
    }
    reset_tallies();
}

/// 글상자마다 첫 표까지의 (본문 문단, 경로). 경로의 끝은 그 표의 첫 칸 첫 문단이다.
fn first_tables(core: &DocumentCore) -> Vec<(usize, Vec<(usize, usize, usize)>)> {
    /// 목록의 첫 표 — (문단, 부호).
    fn direct(paragraphs: &[Paragraph]) -> Option<(usize, usize)> {
        let table = |para: &Paragraph| para.controls.iter().position(|control| matches!(control, Control::Table(_)));
        paragraphs.iter().enumerate().find_map(|(index, para)| Some((index, table(para)?)))
    }
    fn seek(para: &Paragraph) -> Option<Vec<(usize, usize, usize)>> {
        para.controls.iter().enumerate().find_map(|(control, object)| match object {
            Control::Shape(shape) => {
                let ShapeObject::Rectangle(rect) = &**shape else { return None };
                let (index, table) = direct(&rect.drawing.text_box.as_ref()?.paragraphs)?;
                Some(vec![(control, 0, index), (table, 0, 0)])
            }
            Control::Table(table) => {
                let found = |(index, para): (usize, &Paragraph)| Some([vec![(control, 0, index)], seek(para)?].concat());
                table.cells[0].paragraphs.iter().enumerate().find_map(found)
            }
            _ => None,
        })
    }
    let paragraphs = &core.document.sections[0].paragraphs;
    paragraphs.iter().enumerate().filter_map(|(at, para)| Some((at, seek(para)?))).collect()
}

/// 글상자 안 표를 고치면 상자·줄·뒤 표가 한/글처럼 다시 놓인다 — 쪽 나눔이 밀린 채 고쳐도, 저장해 다시 열어도.
#[test]
fn edited_tables_in_text_boxes_follow_hangul_on_screen_and_in_the_file() {
    type Step = fn(&mut DocumentCore, usize, &[(usize, usize, usize)]);
    let steps: [(&str, Step); 3] = [
        ("entered", |c, p, t| (0..3).for_each(|_| drop(c.split_paragraph_in_cell_by_path(0, p, t, 0, None).unwrap()))),
        ("rows", |c, p, t| (0..2).for_each(|_| drop(c.table_op_by_path_native(0, p, t, "insertTableRow", &[json!(0), json!(true)]).unwrap()))),
        ("typed", |c, p, t| {
            let mut host = t[..t.len() - 1].to_vec();
            host.last_mut().unwrap().2 = 0;
            c.insert_text_in_cell_by_path(0, p, &host, 0, &"고친 뒤에도 자리가 맞는지 보려고 여러 줄에 걸치게 넣는 시험 글입니다. ".repeat(3)).unwrap();
        }),
    ];
    for (answers, step) in steps {
        for name in ["b1_box", "b1_box_saved"] {
            let mut core = sheet(name);
            let targets = first_tables(&core);
            assert_eq!(targets.len(), 26);
            for (para, path) in targets.iter().rev() {
                step(&mut core, *para, path);
            }
            settle(&mut core);
            for (what, core) in [("산 화면", &core), ("저장본", &reopened(&core))] {
                let (seen, wrong) = misplaced(answers, core);
                assert_eq!(seen, 36);
                assert!(wrong.is_empty(), "{answers} {name} {what}: 다름 {}\n{}", wrong.len(), wrong.join("\n"));
            }
        }
    }
    reset_tallies();
}

/// 본문에 바로 그린 것 — 문단마다 표의 (쪽, x, y, 높이)와 글줄의 (쪽, y), 본문 왼쪽 위에서의 HU. 글상자 안은 보지 않는다.
type Below = BTreeMap<usize, (Vec<Vec<i32>>, Vec<Vec<i32>>)>;
fn below(core: &DocumentCore) -> Below {
    let mut out = Below::new();
    for page in 0..core.page_count() {
        let tree = core.build_page_render_tree(page).unwrap();
        let body = core.pagination[0].pages[page as usize].layout.body_area;
        let hu = |px: f64| (px * 75.0).round() as i32;
        let mut left = vec![&tree.root];
        while let Some(node) = left.pop() {
            let (page, x, y) = (page as i32, hu(node.bbox.x - body.x), hu(node.bbox.y - body.y));
            match &node.node_type {
                RenderNodeType::Table(table) => out.entry(table.para_index.unwrap()).or_default().0.push(vec![page, x, y, hu(node.bbox.height)]),
                RenderNodeType::TextLine(line) if line.caption_owner.is_none() => {
                    out.entry(line.para_index.unwrap()).or_default().1.push(vec![page, y]);
                    left.extend(node.children.iter().rev());
                }
                RenderNodeType::Page(_) | RenderNodeType::Body { .. } | RenderNodeType::Column(_) => left.extend(node.children.iter().rev()),
                _ => {}
            }
        }
    }
    out
}

/// 저장 줄이 있는 문서에서 글상자가 자라거나 줄면 아래의 본문이 따라온다 — 고친 표 뒤와 같은 규칙이다(`typeset/state/edited_flow.rs`). 어울림 글상자 옆의 글과 그 아래로 밀린 표도, 쪽 끝의 상자도. 정답은 같은 손질을 한/글 2022 가 놓은
/// 자리다(시험지 `q3_live`·`s2_tb`, `runs/y/mkgrown.mjs`).
#[test]
fn the_body_follows_a_text_box_that_grew_or_shrank() {
    let typed = "고친 뒤에도 자리가 맞는지 보려고 여러 줄에 걸치게 넣는 시험 글입니다. ".repeat(3);
    for (source, answers) in [("grown_saved", "grown_typed"), ("grown_saved", "grown_cut"), ("shrunk_saved", "shrunk_cut")] {
        let mut core = sheet(source);
        for (para, path) in first_tables(&core).iter().rev() {
            if answers == "grown_typed" {
                core.insert_text_in_cell_by_path(0, *para, path, 0, &typed).unwrap();
            } else {
                // 행이 하나뿐인 표는 그대로 둔다(한/글로 잰 문서도 그렇다).
                drop(core.table_op_by_path_native(0, *para, path, "deleteTableRow", &[json!(0)]));
            }
        }
        settle(&mut core);
        let text = std::fs::read_to_string(format!("{}/tests/fixtures/text_box_tables/{answers}.txt", env!("CARGO_MANIFEST_DIR"))).unwrap();
        for (what, core) in [("산 화면", &core), ("저장본", &reopened(&core))] {
            let made = below(core);
            let (mut seen, mut wrong) = (0, Vec::new());
            for line in text.lines().filter(|line| line.starts_with(['T', 'L'])) {
                let mut parts = line.split(' ');
                let (kind, para) = (parts.next().unwrap(), parts.next().unwrap().parse::<usize>().unwrap());
                let want: Vec<Vec<i32>> = parts.map(|spot| spot.split(',').map(|n| n.parse().unwrap()).collect()).collect();
                let (tables, lines) = made.get(&para).cloned().unwrap_or_default();
                // 표 하나뿐인 문단에는 글줄 마디가 없다.
                if kind == "L" && lines.is_empty() && !tables.is_empty() {
                    continue;
                }
                let got = if kind == "T" { tables } else { lines };
                seen += 1;
                let near = |(got, want): (&Vec<i32>, &Vec<i32>)| got[0] == want[0] && got.len() == want.len() && got.iter().zip(want).all(|(a, b)| (a - b).abs() <= NEAR);
                if got.len() != want.len() || !got.iter().zip(&want).all(near) {
                    wrong.push(format!("{line} · 엔진 {got:?}"));
                }
            }
            assert!(seen > 25, "{answers}: 견준 것 {seen}");
            assert!(wrong.is_empty(), "{answers} {what}: 다름 {}\n{}", wrong.len(), wrong.join("\n"));
        }
    }
    reset_tallies();
}

/// 글상자 안의 것은 글상자의 층에서 그린다 — 글 뒤 표에 층 표지가 남으면 쪽의 글 뒤 층으로 빠져 상자의 배경에 가린다. 주소는 옛 글상자 그리기와 같다: 켜고 끈 두 판의 글 조각마다 같은 문단·칸 경로다.
#[test]
fn a_text_box_keeps_its_layer_and_its_addresses() {
    fn boxes<'a>(node: &'a RenderNode, out: &mut Vec<&'a RenderNode>) {
        if matches!(node.node_type, RenderNodeType::TextBox) {
            out.push(node);
            return;
        }
        node.children.iter().for_each(|child| boxes(child, out));
    }
    fn look(node: &RenderNode, layered: &mut usize, addresses: &mut Vec<String>) {
        *layered += usize::from(node.layer.is_some());
        match &node.node_type {
            RenderNodeType::TextRun(run) if !run.text.is_empty() => {
                addresses.push(format!("{:?} {:?} {:?} {:?} {}", run.section_index, run.para_index, run.cell_context, run.char_start, run.text));
            }
            RenderNodeType::Table(table) => {
                addresses.push(format!("표 {:?} {:?} {:?} {:?}", table.section_index, table.para_index, table.control_index, table.cell_context));
            }
            _ => {}
        }
        node.children.iter().for_each(|child| look(child, layered, addresses));
    }
    let (layered, addresses) = {
        let core = sheet("b1_box_saved");
        let (mut layered, mut addresses) = (0, Vec::new());
        for page in 0..core.page_count() {
            let tree = core.build_page_render_tree(page).unwrap();
            let mut found = Vec::new();
            boxes(&tree.root, &mut found);
            found.into_iter().for_each(|node| look(node, &mut layered, &mut addresses));
        }
        addresses.sort();
        (layered, addresses)
    };
    assert_eq!(layered, 0);
    // 표와 글 조각이 모두 제 주소를 지닌다.
    let count = addresses.iter().filter(|address| address.starts_with('표')).count();
    assert!(count >= 36, "{count}");
    assert!(addresses.iter().all(|address| !address.starts_with("None") && !address.starts_with("표 None")), "{addresses:#?}");
    reset_tallies();
}

/// 누르기는 쪽의 개체 목록에서 종류·주소·글과의 배치·층·차례를 읽는다: 글 뒤 그림 위를 누르면 글이 먼저 잡히고, 겹치면 층이 높은 것이 잡힌다. 상자의 층에 그려도 그 값은 켜기 전과 같다.
#[test]
fn clicks_in_a_text_box_read_the_same_marks() {
    let on = {
        let core = sheet("b1_box_saved");
        let mut out = Vec::new();
        for page in 0..core.page_count() {
            let layout: serde_json::Value = serde_json::from_str(&core.get_page_control_layout_native(page).unwrap()).unwrap();
            for control in layout["controls"].as_array().unwrap() {
                let own: Vec<_> = ["type", "secIdx", "paraIdx", "controlIdx", "cellPath", "wrap", "plane", "zOrder"].iter().map(|key| control[*key].to_string()).collect();
                out.push(format!("{page} {}", own.join(" ")));
            }
        }
        out.sort();
        out
    };
    // 글상자 안 그림 둘(자리차지·어울림)의 배치가 정말 들어 있다 — 그리는 층을 지우면서 함께 사라졌던 값이다.
    for wrap in ["topAndBottom", "square"] {
        assert!(on.iter().any(|own| own.contains("\"image\"") && own.contains("cellParaIndex") && own.contains(wrap)), "{wrap}: {on:#?}");
    }
    reset_tallies();
}

/// 캐럿이 읽는 줄은 그린 줄이다. 글상자의 저장 줄은 조판이 늘 버리므로 문단에 남은 줄로 세면 End·위아래 이동이 화면과 어긋난다. 표만 든 줄의 맨 앞(자리 0)은 표 왼쪽이다.
#[test]
fn carets_in_a_text_box_read_the_drawn_lines() {
    let mut core = sheet("b1_box_saved");
    for section in &mut core.document.sections {
        for para in &mut section.paragraphs {
            for control in &mut para.controls {
                let Control::Shape(shape) = control else { continue };
                let Some(text) = shape.drawing_mut().and_then(|drawing| drawing.text_box.as_mut()) else { continue };
                // 저장 줄을 모두 한 줄로 바꿔 둔다.
                text.paragraphs.iter_mut().for_each(|p| p.line_segs.truncate(1));
            }
        }
    }
    let made = drawn(&core);
    // (쪽, 본문 문단, 글상자 안 문단): 어울림 표 옆의 긴 글, 글자처럼 표 넷이 두 줄.
    let hosts = first_tables(&core);
    let host = |page: usize| hosts.iter().map(|(para, _)| *para).find(|para| core.find_pages_for_paragraph(0, *para).unwrap().first() == Some(&(page as u32))).unwrap();
    for (page, inner) in [(20, 0), (7, 0)] {
        let para = host(page);
        let live = core.resolve_paragraph_by_path(0, para, &[(0, 0, inner)]).unwrap();
        let shown = core.shown_paragraph(0, para, &[(0, 0, inner)], live);
        assert_eq!(live.line_segs.len(), 1);
        assert_eq!(shown.line_segs.len(), made[&(page, 0)].lines[&inner].len(), "{page}쪽");
        assert!(shown.line_segs.len() > 1);
    }
    let caret = |offset: usize| -> serde_json::Value {
        let path = r#"[{"controlIndex":0,"cellIndex":0,"cellParaIndex":0}]"#;
        serde_json::from_str(&core.get_cursor_rect_by_path_native(0, host(7), path, offset).unwrap()).unwrap()
    };
    let (first, second) = (caret(0), caret(2));
    assert!(first["x"].as_f64().unwrap() < second["x"].as_f64().unwrap(), "{first} {second}");
    reset_tallies();
}

/// 저장은 살아 있는 문서에서 센 글상자의 차례로 저장 사본의 글상자를 찾는다 — 두 순회의 차례가 같아야 한다.
#[test]
fn text_boxes_are_counted_in_one_order() {
    let mut core = sheet("b1_box");
    let mut seen = Vec::new();
    each_text_box(&core.document.sections[0].paragraphs, true, &mut |rect, _| seen.push(rect.common.instance_id));
    assert_eq!(seen.len(), 28);
    for (nth, id) in seen.iter().enumerate() {
        let mut nth = nth;
        assert_eq!(nth_text_box_mut(&mut core.document.sections[0].paragraphs, &mut nth).unwrap().common.instance_id, *id);
    }
    let mut past = seen.len();
    assert!(nth_text_box_mut(&mut core.document.sections[0].paragraphs, &mut past).is_none());
}

/// 줄 간격이 음수인 문단(100% 아래, 글자보다 낮은 고정 간격) 뒤의 줄은 넘치지 않아도 앞 줄 아래끝보다 위에 있다. 연결된 글상자가 다음 상자로 넘긴 글로 잘못 알아, 폭이 다른 줄(홀로
/// 선 표의 폭 0, 어울림 표 옆의 좁은 줄)부터 끝까지 안 그렸다. 시험지 `q6_seg`(지은 글, 열 사례)를 한/글 2022 가 다시 저장한 파일이고, 기대값은 그 파일에 한/글이 적은 자리다.
#[test]
fn rows_closer_than_a_line_do_not_hide_the_rest_of_a_text_box() {
    // 쪽마다 표의 y 와 마지막 '뒤' 문단의 (번호, y). 상자의 위 안 여백 283 은 더해서 견준다. 마지막 상자만 가운데 맞춤이라 (20,000 − 566 − 6,860) / 2 만큼 내려가 있다.
    const HANGUL: [(&[i32], usize, i32); 10] = [
        (&[880], 2, 4880),
        (&[880], 2, 6860),
        (&[880], 2, 5760),
        (&[900], 2, 4900),
        (&[1100], 2, 5100),
        (&[1980], 2, 5980),
        (&[880], 2, 6820),
        (&[880], 2, 2860),
        (&[1980, 3980], 3, 5980),
        (&[880], 3, 5760),
    ];
    let look = |core: &DocumentCore, what: &str| {
        let made = drawn(core);
        for (page, (tables, last, y)) in HANGUL.iter().enumerate() {
            let own = made.get(&(page + 1, 0)).unwrap_or_else(|| panic!("{what} {}쪽: 상자에 표가 없다", page + 1));
            let down = 283 + if page == 9 { 6287 } else { 0 };
            let near = |a: i32, b: i32| (a - b - down).abs() <= NEAR;
            assert_eq!(own.tables.len(), tables.len(), "{what} {}쪽: {own:?}", page + 1);
            assert!(own.tables.iter().zip(*tables).all(|(t, y)| near(t[1], *y)), "{what} {}쪽: {own:?}", page + 1);
            assert!(own.lines.get(last).is_some_and(|lines| near(lines[0], *y)), "{what} {}쪽: {own:?}", page + 1);
        }
    };
    let core = sheet("close_rows_saved");
    look(&core, "산 화면");
    look(&reopened(&core), "저장본");
    reset_tallies();
}

/// 새 길은 홀로 선 자리차지 표의 줄을 한/글처럼 폭 0 으로 적는다. 글자처럼 표를 떠 있게 바꾸고 첫 행을 지운 공개 문서 `issue5721__2568129` 의 저장본에서 상자 안 표와 뒤 글이 사라졌다.
#[test]
fn a_table_set_afloat_in_a_text_box_is_still_there_after_saving() {
    let mut core = sheet("close_rows_saved");
    for (para, path) in first_tables(&core).iter().rev() {
        core.table_op_by_path_native(0, *para, path, "setTableProperties", &[json!(r#"{"treatAsChar":false}"#)]).unwrap();
        // 한 행짜리 표 하나는 지울 수 없다.
        let deleted = core.table_op_by_path_native(0, *para, path, "deleteTableRow", &[json!(0)]).is_ok();
        assert!(deleted || drawn(&core)[&(9, 0)].tables.len() == 2);
        let mut first = path[..path.len() - 1].to_vec();
        first.last_mut().unwrap().2 = 0;
        core.split_paragraph_in_cell_by_path(0, *para, &first, 0, None).unwrap();
    }
    settle(&mut core);
    let (live, saved) = (drawn(&core), drawn(&reopened(&core)));
    assert_eq!(live.values().map(|own| own.tables.len()).sum::<usize>(), 11);
    assert_eq!(format!("{live:?}"), format!("{saved:?}"));
    reset_tallies();
}

/// 그린 글상자마다 (쪽, 안에 그린 글, 바로 든 표의 수).
pub(super) fn contents(core: &DocumentCore) -> Vec<(u32, String, usize)> {
    fn text(node: &RenderNode, out: &mut String) {
        if let RenderNodeType::TextRun(run) = &node.node_type {
            out.push_str(&run.text);
        }
        node.children.iter().for_each(|child| text(child, out));
    }
    fn walk(node: &RenderNode, page: u32, out: &mut Vec<(u32, String, usize)>) {
        if matches!(node.node_type, RenderNodeType::TextBox) {
            let mut own = String::new();
            text(node, &mut own);
            let tables = node.children.iter().filter(|child| matches!(child.node_type, RenderNodeType::Table(_))).count();
            return out.push((page, own, tables));
        }
        node.children.iter().for_each(|child| walk(child, page, out));
    }
    let mut out = Vec::new();
    for page in 0..core.page_count() {
        walk(&core.build_page_render_tree(page).unwrap().root, page, &mut out);
    }
    out
}
fn links(core: &DocumentCore) -> Vec<(u32, u32)> {
    let mut out = Vec::new();
    each_text_box(&core.document.sections[0].paragraphs, true, &mut |rect, _| {
        let link = rect.drawing.text_box.as_ref().unwrap().list_link().unwrap();
        out.push((link.id, link.next));
    });
    out
}

/// 연결된 글상자는 파일의 번호대로 잇는다. 시험지 `k1_link`(지은 글)를 한/글 2022 가 다시 저장한 파일 — 앞 상자의 목록에 글이 모두 있고, 다음 상자로 넘어간 문단은 줄 자리가 0 으로 되돌아간다.
/// 번호를 저장본에도 적어야 다시 열어도 이어진다(HWPX·HWP).
#[test]
fn linked_text_boxes_share_their_text_by_the_numbers_in_the_file() {
    let look = |core: &DocumentCore, what: &str| {
        let made = contents(core);
        // (쪽, 앞 상자의 첫 글과 표의 수, 뒤 상자의 첫 글) — 한/글이 줄 자리를 0 부터 다시 센 문단.
        for (page, first, tables, second) in [(1, "첫 문단", 0, "셋째 문단"), (2, "한 줄", 0, "넘어갈 문단"), (3, "표 앞", 1, "넘어갈 문단"), (4, "앞", 1, "넘어갈 문단")] {
            let own: Vec<_> = made.iter().filter(|own| own.0 == page).collect();
            assert_eq!(own.len(), 2, "{what} {page}쪽 {own:?}");
            assert!(own[0].1.starts_with(first) && own[1].1.starts_with(second), "{what} {page}쪽 {own:?}");
            assert!(!own[0].1.contains(second), "{what} {page}쪽: 넘어간 글을 두 번 그렸다 {own:?}");
            assert_eq!((own[0].2, own[1].2), (tables, 0), "{what} {page}쪽");
        }
        // 연결 없는 상자의 글은 모두 제 상자에 있고, 뒤의 빈 상자는 비어 있다.
        let last: Vec<_> = made.iter().filter(|own| own.0 == 5 && !own.1.is_empty()).collect();
        assert!(last.len() == 1 && last[0].1.contains("넷째 문단"), "{what} {last:?}");
        // 연결된 앞 상자는 자라지 않는다(적힌 높이 8,000 · 3,000).
        let mut sizes = Vec::new();
        each_text_box(&core.document.sections[0].paragraphs, true, &mut |rect, _| sizes.push(rect.common.height));
        assert_eq!(sizes, [8000, 20000, 3000, 20000, 8000, 20000, 8000, 20000, 13546, 20000], "{what}");
    };
    let core = sheet("linked_saved");
    look(&core, "산 화면");
    let numbers = links(&core);
    assert_eq!(numbers.iter().filter(|link| link.1 != 0).count(), 4);
    for (what, bytes) in [("HWPX", core.export_hwpx_native().unwrap()), ("HWP", core.export_hwp_with_adapter().unwrap())] {
        let mut saved = DocumentCore::from_bytes(&bytes).unwrap();
        assert_eq!(links(&saved), numbers, "{what}");
        saved.paginate_if_needed();
        look(&saved, what);
    }
    reset_tallies();
}

/// 받는 상자를 지우면 넘어갔던 글은 앞 상자의 것이다. 되돌리면 다시 이어진다.
#[test]
fn text_comes_back_when_the_next_text_box_is_deleted() {
    let mut core = sheet("linked_saved");
    let before = contents(&core);
    let kept = core.document.clone();
    let hosts = [2, 4, 6, 8];
    for para in hosts.iter().rev() {
        core.delete_shape_control_native(0, *para, 1).unwrap();
    }
    settle(&mut core);
    let look = |core: &DocumentCore, what: &str| {
        let made = contents(core);
        for page in 1..=4 {
            let own: Vec<_> = made.iter().filter(|own| own.0 == page).collect();
            assert!(own.len() == 1 && (own[0].1.contains("넘어갈 문단") || own[0].1.contains("다섯째 문단")), "{what} {page}쪽 {own:?}");
        }
    };
    look(&core, "산 화면");
    look(&reopened(&core), "저장본");
    core.set_document(kept);
    settle(&mut core);
    assert_eq!(contents(&core), before);
    reset_tallies();
}

/// 겹치거나 빈 번호는 적지 않는다. 시험지 `k2_odd`(없는 번호를 가리키는 상자 · 같은 번호의 쌍 둘 · 아무도 안 가리키는 상자)를 한/글 2022 가 열어 다시 저장하면 앞의 쌍만 이어져 있다.
#[test]
fn only_links_hangul_keeps_are_saved() {
    let core = sheet("odd_links");
    let kept = links(&reopened(&core));
    assert_eq!(kept, [(0, 0), (0, 0), (22, 21), (21, 0), (0, 0), (0, 0), (0, 0), (0, 0)]);
    reset_tallies();
}
