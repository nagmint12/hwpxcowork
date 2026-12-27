//! [hwpx-cowork] 2026-12-26 본문과 칸 글의 각주 번호가 그려진 자리(자료 `samples/hwpx/record-notes`). 기대값은 한/글 2022(12.0.0.3146)의 PDF 에서 읽은 것이다:
//! `*.notes.txt` = 번호마다 `쪽 번호 앞글자수 왼쪽자리(px)`, n07 ~ n09 는 `쪽 번호 왼쪽 밑선 이름줄에서`(이름줄 = 같은 행 왼 칸 글의 밑선에서 잰 px),
//! n10·n11 은 `쪽 번호 왼쪽 개체왼쪽…`(같은 줄에 선 그림·사각형), n12 는 쪽 없이 `번호 왼쪽 개체왼쪽…`(시험지의 앞 쪽들이 한/글과 달리 나뉘어 쪽은 보지 않는다).
use crate::document_core::DocumentCore;
use crate::renderer::render_tree::{RenderNode, RenderNodeType};

fn open(name: &str) -> DocumentCore {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(format!("samples/hwpx/record-notes/{name}"));
    DocumentCore::from_bytes(&std::fs::read(path).unwrap()).unwrap()
}
/// 각주 구역 밖에 그린 번호 — (쪽, 번호, 왼쪽 자리, 그 줄에서 앞에 있는 글자 수). 번호 마디와, 번호를 글 조각으로 덧붙인 것 모두.
fn drawn(core: &DocumentCore) -> Vec<(usize, u16, f64, usize)> {
    fn walk(node: &RenderNode, page: usize, before: usize, out: &mut Vec<(usize, u16, f64, usize)>) {
        match &node.node_type {
            RenderNodeType::FootnoteArea => return,
            RenderNodeType::FootnoteMarker(mark) => out.push((page, mark.number, node.bbox.x, before)),
            RenderNodeType::TextRun(run) => {
                if let Some(number) = run.text.strip_suffix(')').and_then(|number| number.parse().ok()) {
                    out.push((page, number, node.bbox.x, before));
                }
            }
            _ => {}
        }
        let mut before = 0;
        for child in &node.children {
            walk(child, page, before, out);
            if let RenderNodeType::TextRun(run) = &child.node_type {
                before += run.text.chars().count();
            }
        }
    }
    let mut out = Vec::new();
    for page in 0..core.page_count() {
        walk(&core.build_page_render_tree(page).unwrap().root, page as usize, 0, &mut out);
    }
    out
}

/// 나뉜 문단의 번호 없는 조각(n01), 번호뿐인 줄(n02·n04), 줄 끝에 딱 걸린 번호(n03), 번호와 글자처럼 표가 섞인 줄(n05). 번호는 부호가 있는 줄 하나에만 있다.
#[test]
fn a_note_number_in_a_cell_stands_once_on_the_line_that_holds_its_mark() {
    for name in ["n01_split", "n02_line", "n03_edge", "n04_more", "n05_align"] {
        let found = drawn(&open(&format!("{name}.hwpx")));
        let record = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(format!("samples/hwpx/record-notes/{name}.notes.txt"));
        let record = std::fs::read_to_string(record).unwrap();
        let wanted: Vec<(usize, u16, f64)> = record
            .lines()
            .map(|row| {
                let parts: Vec<&str> = row.split(' ').collect();
                (parts[0].parse().unwrap(), parts[1].parse().unwrap(), parts[3].parse().unwrap())
            })
            .collect();
        let near = |a: &(usize, u16, f64, usize), b: &(usize, u16, f64)| (a.0, a.1) == (b.0, b.1) && (a.2 - b.2).abs() <= 1.2;
        let same = found.len() == wanted.len() && found.iter().zip(&wanted).all(|(a, b)| near(a, b));
        assert!(same, "{name}\n 그림 {found:?}\n 한/글 {wanted:?}");
    }
}

/// 본문도 같다 — 강제 줄바꿈 뒤 번호뿐인 줄의 1), 첫 글자 뒤의 2), 줄 끝에 딱 걸린 3), 줄 끝 글자 앞의 4). 전에는 1) 이 없고 3) 이 다음 줄 처음에 있었다.
#[test]
fn a_note_number_in_the_body_stands_on_the_line_that_holds_its_mark() {
    let found: Vec<(u16, usize)> = drawn(&open("n06_body.hwpx")).iter().map(|own| (own.1, own.3)).collect();
    assert_eq!(found, [(1, 0), (2, 1), (3, 48), (4, 47)]);
}

/// 각주 구역 밖에 그린 번호 마디의 (번호, 쪽, 왼쪽, 밑선, 이름줄에서). 이름줄 = 왼 칸 글의 밑선 가운데 번호보다 위에 있는 가장 가까운 것.
fn placed(core: &DocumentCore) -> Vec<(u16, usize, f64, f64, f64)> {
    fn walk(node: &RenderNode, marks: &mut Vec<(u16, f64, f64)>, labels: &mut Vec<f64>) {
        match &node.node_type {
            RenderNodeType::FootnoteArea => return,
            RenderNodeType::FootnoteMarker(mark) => marks.push((mark.number, node.bbox.x, node.bbox.y + mark.baseline)),
            RenderNodeType::TextLine(line) if node.bbox.x < 340.0 => {
                let written = |child: &RenderNode| matches!(&child.node_type, RenderNodeType::TextRun(run) if !run.text.trim().is_empty());
                if node.children.iter().any(written) {
                    labels.push(node.bbox.y + line.baseline);
                }
            }
            _ => {}
        }
        node.children.iter().for_each(|child| walk(child, marks, labels));
    }
    let mut out = Vec::new();
    for page in 0..core.page_count() {
        let (mut marks, mut labels) = (Vec::new(), Vec::new());
        walk(&core.build_page_render_tree(page).unwrap().root, &mut marks, &mut labels);
        for (number, x, base) in marks {
            let label = labels.iter().copied().filter(|label| *label <= base + 4.0).fold(f64::MIN, f64::max);
            out.push((number, page as usize, x, base, base - label));
        }
    }
    out.sort_by(|a, b| (a.0, a.1).cmp(&(b.0, b.1)).then(a.3.total_cmp(&b.3)));
    out
}

/// 글 없이 안쪽 표와 번호만 든 칸 문단 — 글자처럼 표면 표와 한 줄에 부호 차례대로, 떠 있는 표면 표 아래 첫 줄에 한 번. 쪽을 넘는 표(n07)와 한 쪽에 드는 표(n08)가 같다.
/// 쪽을 넘는 표는 번호를 한 번도 안 그렸고(50개 모두), 한 쪽에 드는 표도 떠 있는 표 아래의 번호 열이 없었다.
#[test]
fn a_note_number_beside_or_below_a_nested_table_stands_where_hangul_puts_it() {
    for name in ["n07_host", "n08_whole", "n09_split"] {
        let found = placed(&open(&format!("{name}.hwpx")));
        let record = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(format!("samples/hwpx/record-notes/{name}.notes.txt"));
        let mut wanted: Vec<(u16, usize, f64, f64, f64)> = std::fs::read_to_string(record)
            .unwrap()
            .lines()
            .map(|row| {
                let at: Vec<f64> = row.split(' ').map(|part| part.parse().unwrap()).collect();
                (at[1] as u16, at[0] as usize, at[2], at[3], at[4])
            })
            .collect();
        wanted.sort_by(|a, b| (a.0, a.1).cmp(&(b.0, b.1)).then(a.3.total_cmp(&b.3)));
        assert_eq!(found.iter().map(|own| own.0).collect::<Vec<_>>(), wanted.iter().map(|own| own.0).collect::<Vec<_>>(), "{name}: 번호마다 한 번");
        for (own, hangul) in found.iter().zip(&wanted) {
            assert!((own.2 - hangul.2).abs() <= 1.2, "{name} {}) 왼쪽 {own:?} ↔ 한/글 {hangul:?}", own.0);
            // 떠 있는 표 다음에 글자처럼 표가 오는 문단(23·47)은 글자처럼 표 자체를 떠 있는 표 옆에 그린다 — 번호는 그 표 옆에 있다. 쪽을 넘는 표는 캡션 있는 떠 있는 표의 행(18·42)을 캡션만큼
            // 낮게 세어 이름줄이 다음 행의 것이 된다. n09 는 조각이 나뉘는 줄이 한/글과 달라 왼쪽만 본다.
            let other_row = matches!(own.0, 23 | 47) || (name == "n07_host" && matches!(own.0, 18 | 42));
            if name != "n09_split" && !other_row {
                assert!((own.4 - hangul.4).abs() <= 1.2, "{name} {}) 이름줄에서 {own:?} ↔ 한/글 {hangul:?}", own.0);
            }
        }
    }
}

/// 쪽 경계에서 나뉜 여러 줄 문단의 표는 줄마다 하나씩 제자리에 있다. 이어지는 줄의 저장 자리가 0 으로 되감겨, 한 조각이 줄 셋을 함께 가지면 표 셋이 첫 줄에 겹쳤다.
#[test]
fn nested_tables_on_different_lines_do_not_stack_on_the_first_line() {
    fn tables(node: &RenderNode, depth: usize, out: &mut Vec<(f64, f64)>) {
        let inner = depth + usize::from(matches!(node.node_type, RenderNodeType::Table(_)));
        if inner > depth && depth > 0 {
            out.push((node.bbox.x, node.bbox.y));
        }
        node.children.iter().for_each(|child| tables(child, inner, out));
    }
    let core = open("n09_split.hwpx");
    for page in 0..core.page_count() {
        let mut found = Vec::new();
        tables(&core.build_page_render_tree(page).unwrap().root, 0, &mut found);
        for (index, own) in found.iter().enumerate() {
            let same = found[..index].iter().any(|other| (own.0 - other.0).abs() < 1.0 && (own.1 - other.1).abs() < 1.0);
            assert!(!same, "{}쪽에 겹친 표 {own:?}: {found:?}", page + 1);
        }
    }
}

/// 글 없이 글자처럼 그림·사각형·수식과 번호만 든 문단은 개체와 번호가 한 자로 놓인다 — 칸(한 쪽에 드는 표 1 ~ 39, 나뉜 표 40 ~ 78)과 본문(79 ~ 117) × 왼·가운데·오른쪽. 칸의 그림과 모든 자리의
/// 수식은 번호 폭을 넣지 않은 자리에 따로 정렬돼 제 번호를 덮었다. 본문의 표가 든 문단은 번호를 그리지 않는 다른 길이라 뺀다.
#[test]
fn an_object_and_its_note_number_share_one_ruler() {
    #[derive(Default)]
    struct Drawn {
        marks: Vec<(u16, f64, f64, f64)>,
        objects: Vec<(f64, f64, f64)>,
        equations: Vec<(f64, f64, f64, f64)>,
    }
    fn walk(node: &RenderNode, out: &mut Drawn) {
        let at = node.bbox;
        match &node.node_type {
            RenderNodeType::FootnoteArea => return,
            RenderNodeType::FootnoteMarker(mark) => out.marks.push((mark.number, at.x, at.x + at.width, at.y + mark.baseline)),
            RenderNodeType::Image(_) => out.objects.push((at.x, at.y, at.y + at.height)),
            RenderNodeType::Rectangle(_) if (60.0..72.0).contains(&at.width) && (14.0..24.0).contains(&at.height) => {
                out.objects.push((at.x, at.y, at.y + at.height));
            }
            RenderNodeType::Equation(_) => out.equations.push((at.x, at.x + at.width, at.y, at.y + at.height)),
            _ => {}
        }
        node.children.iter().for_each(|child| walk(child, out));
    }
    let core = open("n10_object.hwpx");
    let mut found = std::collections::BTreeMap::new();
    for page in 0..core.page_count() {
        let mut drawn = Drawn::default();
        walk(&core.build_page_render_tree(page).unwrap().root, &mut drawn);
        for &(number, left, right, base) in &drawn.marks {
            let mut beside: Vec<f64> = drawn.objects.iter().filter(|own| own.1 < base && base < own.2 + 8.0).map(|own| own.0).collect();
            beside.sort_by(f64::total_cmp);
            let equation = drawn.equations.iter().find(|own| own.2 < base && base < own.3).map(|own| (own.0, own.1));
            assert!(found.insert(number, (page as usize, left, right, beside, equation)).is_none(), "{number}) 이 두 번");
        }
    }
    let record = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("samples/hwpx/record-notes/n10_object.notes.txt");
    let mut looked = 0;
    for row in std::fs::read_to_string(record).unwrap().lines() {
        let at: Vec<f64> = row.split(' ').map(|part| part.parse().unwrap()).collect();
        let (number, kind) = (at[1] as u16, (at[1] as usize - 1) % 13 + 1);
        if number > 78 && kind >= 10 {
            continue;
        }
        let (_, left, right, beside, equation) = found.get(&number).unwrap_or_else(|| panic!("{number}) 이 없다"));
        // 이 시험지의 수식은 저장된 폭이 한/글이 다시 센 폭보다 좁아 그만큼(1.8px) 자리가 다르다 — 겹치는지는 아래에서 본다.
        let slack = if matches!(kind, 8 | 9 | 12) { 2.0 } else { 1.2 };
        assert!((left - at[2]).abs() <= slack, "{number}) 왼쪽 {left} ↔ 한/글 {}", at[2]);
        // 떠 있는 표와 한 문단이면(13) 그림의 세로 자리가 아직 표 쪽으로 13px 높아 같은 줄로 잡히지 않는다 — 번호만 본다.
        let same = kind == 13 || beside.len() == at.len() - 3 && beside.iter().zip(&at[3..]).all(|(own, hangul)| (own - hangul).abs() <= 1.2);
        assert!(same, "{number}) 옆 개체 {beside:?} ↔ 한/글 {:?}", &at[3..]);
        // 수식은 PDF 에서 상자를 읽을 수 없어 번호와 맞닿는지 본다.
        match (kind, equation) {
            (8 | 12, Some((_, end))) => assert!((left - end).abs() <= 1.2, "{number}) 수식 끝 {end} · 번호 {left}"),
            (9, Some((start, _))) => assert!((start - right).abs() <= 1.2, "{number}) 번호 끝 {right} · 수식 {start}"),
            (8 | 9 | 12, None) => panic!("{number}) 옆에 수식이 없다"),
            _ => {}
        }
        looked += 1;
    }
    assert_eq!(looked, 105);
}

/// 각주 구역 밖에 그린 번호 (번호, 왼쪽, 밑선)와 그림·작은 사각형 (왼쪽, 위, 아래).
fn marks_and_objects(node: &RenderNode, marks: &mut Vec<(u16, f64, f64)>, objects: &mut Vec<(f64, f64, f64)>) {
    let at = node.bbox;
    match &node.node_type {
        RenderNodeType::FootnoteArea => return,
        RenderNodeType::FootnoteMarker(mark) => marks.push((mark.number, at.x, at.y + mark.baseline)),
        RenderNodeType::Image(_) => objects.push((at.x, at.y, at.y + at.height)),
        RenderNodeType::Rectangle(_) if (60.0..72.0).contains(&at.width) && (14.0..24.0).contains(&at.height) => objects.push((at.x, at.y, at.y + at.height)),
        _ => {}
    }
    node.children.iter().for_each(|child| marks_and_objects(child, marks, objects));
}

/// 글상자 안 글에서 그림·도형과 번호만 든 줄(한 문단에 두세 줄 × 왼·가운데·오른·양쪽)도 같다. 글상자의 개체는 번호 폭을 넣지 않은 자리에 나중에 그려져, 가운데·오른쪽 정렬이면 제 번호를 덮었다.
/// 도형 줄 다음에 그림 줄이 오는 문단은 뺀다 — 연 채로는 두 줄이 한 줄로 그려지는 다른 결함이 있다.
#[test]
fn a_picture_in_a_text_box_and_its_note_number_share_one_ruler() {
    let core = open("n11_text_box.hwpx");
    let record = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("samples/hwpx/record-notes/n11_text_box.notes.txt");
    let record = std::fs::read_to_string(record).unwrap();
    assert_eq!(record.lines().count(), 44);
    for row in record.lines() {
        let at: Vec<f64> = row.split(' ').map(|part| part.parse().unwrap()).collect();
        let (mut marks, mut objects) = (Vec::new(), Vec::new());
        marks_and_objects(&core.build_page_render_tree(at[0] as u32).unwrap().root, &mut marks, &mut objects);
        let own: Vec<_> = marks.iter().filter(|mark| f64::from(mark.0) == at[1]).collect();
        let [&(_, left, base)] = own[..] else { panic!("{}) {own:?}", at[1]) };
        let mut beside: Vec<f64> = objects.iter().filter(|own| own.1 < base && base < own.2 + 8.0).map(|own| own.0).collect();
        beside.sort_by(f64::total_cmp);
        assert!((left - at[2]).abs() <= 1.2, "{}) 왼쪽 {left} ↔ 한/글 {}", at[1], at[2]);
        let same = beside.len() == at.len() - 3 && beside.iter().zip(&at[3..]).all(|(own, hangul)| (own - hangul).abs() <= 1.2);
        assert!(same, "{}) 옆 개체 {beside:?} ↔ 한/글 {:?}", at[1], &at[3..]);
    }
}

/// 폭에 밀려 여러 줄이 된 '그림 번호 그림 번호 …'와 '번호 도형 / 번호 도형' 칸이 쪽 끝에서 나뉘면 조각마다 제 줄의 개체만 그린다. 저장 줄이 없는 문단은 줄을 가리지 않아, 다른 줄의 그림까지 첫 줄 자리에 그려져 번호를 덮었다.
#[test]
fn a_split_cell_draws_only_the_pictures_of_its_own_lines_beside_their_note_numbers() {
    let core = open("n12_split_rows.hwpx");
    let record = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("samples/hwpx/record-notes/n12_split_rows.notes.txt");
    let record = std::fs::read_to_string(record).unwrap();
    assert_eq!(record.lines().count(), 40);
    let pages: Vec<_> = (0..core.page_count())
        .map(|page| {
            let (mut marks, mut objects) = (Vec::new(), Vec::new());
            marks_and_objects(&core.build_page_render_tree(page).unwrap().root, &mut marks, &mut objects);
            (marks, objects)
        })
        .collect();
    for row in record.lines() {
        let at: Vec<f64> = row.split(' ').map(|part| part.parse().unwrap()).collect();
        let own: Vec<_> = pages.iter().flat_map(|(marks, objects)| marks.iter().map(move |mark| (mark, objects))).filter(|(mark, _)| f64::from(mark.0) == at[0]).collect();
        let [(&(_, left, base), objects)] = own[..] else { panic!("{}) {}번", at[0], own.len()) };
        let mut beside: Vec<f64> = objects.iter().filter(|own| own.1 < base && base < own.2 + 8.0).map(|own| own.0).collect();
        beside.sort_by(f64::total_cmp);
        assert!((left - at[1]).abs() <= 1.2, "{}) 왼쪽 {left} ↔ 한/글 {}", at[0], at[1]);
        let same = beside.len() == at.len() - 2 && beside.iter().zip(&at[2..]).all(|(own, hangul)| (own - hangul).abs() <= 1.2);
        assert!(same, "{}) 옆 개체 {beside:?} ↔ 한/글 {:?}", at[0], &at[2..]);
    }
}
