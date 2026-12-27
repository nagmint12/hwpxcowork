//! [hwpx-cowork] 2026-12-26 표의 모양을 바꾼 뒤의 화면과 저장.
//! 기대값은 모두 한/글 2022(12.0.0.3146)의 기록이다 — `hz`·`hz3`(셀 영역)
use crate::document_core::DocumentCore;
use crate::model::control::Control;
use crate::model::table::{Table, TableZone};

type Area = [u16; 4];
type Edit = fn(&mut DocumentCore, usize, usize);

/// 6행×4열, 칸마다 '행열' 글이 든 표. (문서, 표의 문단, 컨트롤 번호)
fn six_by_four() -> (DocumentCore, usize, usize) {
    let mut core = DocumentCore::new_empty();
    core.create_blank_document_native().unwrap();
    core.create_table_native(0, 0, 0, 6, 4).unwrap();
    let is_table = |c: &Control| matches!(c, Control::Table(_));
    let paragraphs = &core.document.sections[0].paragraphs;
    let para = paragraphs.iter().position(|p| p.controls.iter().any(is_table)).unwrap();
    let control = paragraphs[para].controls.iter().position(is_table).unwrap();
    for cell in 0..24 {
        core.insert_text_in_cell_native(0, para, control, cell, 0, 0, &format!("{}{}", cell / 4, cell % 4)).unwrap();
    }
    (core, para, control)
}
fn table_mut(core: &mut DocumentCore, para: usize, control: usize) -> &mut Table {
    let Control::Table(table) = &mut core.document.sections[0].paragraphs[para].controls[control] else { panic!() };
    table
}
/// 영역 `[시작 행, 시작 열, 끝 행, 끝 열]`.
fn set_zones(core: &mut DocumentCore, para: usize, control: usize, areas: &[Area]) {
    let zone = |&[start_row, start_col, end_row, end_col]: &Area| TableZone { start_row, start_col, end_row, end_col, border_fill_id: 1 };
    table_mut(core, para, control).zones = areas.iter().map(zone).collect();
}
fn areas(table: &Table) -> Vec<Area> {
    table.zones.iter().map(|z| [z.start_row, z.start_col, z.end_row, z.end_col]).collect()
}
fn only_table(core: &DocumentCore) -> &Table {
    let controls = core.document.sections[0].paragraphs.iter().flat_map(|p| &p.controls);
    controls.into_iter().find_map(|c| if let Control::Table(table) = c { Some(&**table) } else { None }).unwrap()
}
fn words(table: &Table) -> String {
    let text = |cell: &crate::model::table::Cell| cell.paragraphs.iter().map(|p| p.text.as_str()).collect::<String>();
    table.cells.iter().map(text).collect()
}
/// 저장한 HWPX 에 적힌 (행 수, 영역들).
fn written(core: &DocumentCore) -> (u16, Vec<Area>) {
    let bytes = core.export_hwpx_native().unwrap();
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(&bytes)).unwrap();
    let mut xml = String::new();
    std::io::Read::read_to_string(&mut zip.by_name("Contents/section0.xml").unwrap(), &mut xml).unwrap();
    let number = |tag: &str, name: &str| -> u16 {
        let value = tag.split(&format!(" {name}=\"")).nth(1).unwrap();
        value.split('"').next().unwrap().parse().unwrap()
    };
    let zone = |tag: &str| ["startRowAddr", "startColAddr", "endRowAddr", "endColAddr"].map(|name| number(tag, name));
    (number(xml.split("<hp:tbl").nth(1).unwrap(), "rowCnt"), xml.split("<hp:cellzone ").skip(1).map(|tag| zone(&format!(" {tag}"))).collect())
}
fn merge(core: &mut DocumentCore, para: usize, control: usize, [top, left, bottom, right]: Area) {
    core.merge_table_cells_native(0, para, control, top, left, bottom, right).unwrap();
}

/// 셀 영역이 있는 표의 행들을 합쳐도 저장된다. 영역은 합치고 나서 넣는다 — 이미 어긋난 채 저장된 문서도 저장이 막히면 안 된다.
/// 한/글은 시작이나 끝 주소에 칸이 없는 영역을 버리고, 영역과 같은 자리를 합치면 끝 주소가 합친 칸이 된다.
#[test]
fn merging_the_rows_of_a_cell_zone_still_saves() {
    const ZONE: Area = [2, 1, 3, 2];
    let cases: [(Area, u16, &[Area], &[Area]); 9] = [
        ([0, 0, 5, 3], 1, &[ZONE], &[]),
        ([1, 0, 4, 3], 3, &[ZONE], &[]),
        ([1, 0, 2, 3], 5, &[ZONE], &[]),
        ([3, 0, 4, 3], 5, &[ZONE], &[]),
        ([1, 0, 3, 3], 4, &[ZONE], &[]),
        ([0, 0, 1, 3], 5, &[ZONE], &[[1, 1, 2, 2]]),
        ([4, 0, 5, 3], 5, &[ZONE], &[ZONE]),
        ([2, 0, 3, 3], 5, &[[2, 0, 3, 3]], &[[2, 0, 2, 0]]),
        ([2, 0, 4, 3], 4, &[[1, 0, 4, 3], [2, 0, 4, 3]], &[[1, 0, 2, 0], [2, 0, 2, 0]]),
    ];
    for (area, rows, zones, expected) in cases {
        let (mut core, para, control) = six_by_four();
        let before = words(only_table(&core));
        merge(&mut core, para, control, area);
        set_zones(&mut core, para, control, zones);
        assert_eq!(written(&core), (rows, expected.to_vec()), "{area:?} 합침");
        let again = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
        // 다시 열면 합치기 전 행 격자까지 돌아온다(사이드카).
        assert_eq!((only_table(&again).row_count, words(only_table(&again))), (6, before), "{area:?} 합침");
    }
}

/// 행·열을 넣거나 지우고 칸을 합치거나 나누면 셀 영역도 따라간다. 안 따라가면 색이 다른 칸에 칠해진 채 저장된다.
#[test]
fn cell_zones_follow_table_edits() {
    const ZONE: Area = [2, 1, 3, 2];
    fn rows(d: &mut DocumentCore, p: usize, c: usize, at: &[u16]) {
        at.iter().for_each(|&row| _ = d.delete_table_row_native(0, p, c, row).unwrap());
    }
    fn split(d: &mut DocumentCore, p: usize, c: usize, row: u16, col: u16, (n, m): (u16, u16)) {
        d.split_table_cell_into_native(0, p, c, row, col, n, m, true, false).unwrap();
    }
    let cases: &[(&str, Edit, u16, &[Area])] = &[
        ("모두 합침", |d, p, c| merge(d, p, c, [0, 0, 5, 3]), 1, &[]),
        ("영역만 합침", |d, p, c| merge(d, p, c, ZONE), 6, &[[2, 1, 2, 1]]),
        ("감싸 합침", |d, p, c| merge(d, p, c, [1, 0, 4, 3]), 3, &[]),
        ("걸쳐 합침", |d, p, c| merge(d, p, c, [3, 0, 4, 1]), 6, &[]),
        ("영역 안 합침", |d, p, c| merge(d, p, c, [2, 1, 2, 2]), 6, &[ZONE]),
        ("영역 끝 합침", |d, p, c| merge(d, p, c, [3, 1, 3, 2]), 6, &[[2, 1, 3, 1]]),
        ("행1-2 합침", |d, p, c| merge(d, p, c, [1, 0, 2, 3]), 5, &[]),
        ("행3-4 합침", |d, p, c| merge(d, p, c, [3, 0, 4, 3]), 5, &[]),
        ("행1-3 합침", |d, p, c| merge(d, p, c, [1, 0, 3, 3]), 4, &[]),
        ("행0-1 합침", |d, p, c| merge(d, p, c, [0, 0, 1, 3]), 5, &[[1, 1, 2, 2]]),
        ("행4-5 합침", |d, p, c| merge(d, p, c, [4, 0, 5, 3]), 5, &[ZONE]),
        ("열0-1 합침", |d, p, c| merge(d, p, c, [0, 0, 5, 1]), 6, &[]),
        ("맨 위 행 넣기", |d, p, c| _ = d.insert_table_row_native(0, p, c, 0, false).unwrap(), 7, &[[3, 1, 4, 2]]),
        ("영역 앞 행 넣기", |d, p, c| _ = d.insert_table_row_native(0, p, c, 2, false).unwrap(), 7, &[[3, 1, 4, 2]]),
        ("영역 안 행 넣기", |d, p, c| _ = d.insert_table_row_native(0, p, c, 2, true).unwrap(), 7, &[[2, 1, 4, 2]]),
        ("영역 뒤 행 넣기", |d, p, c| _ = d.insert_table_row_native(0, p, c, 3, true).unwrap(), 7, &[ZONE]),
        ("맨 앞 열 넣기", |d, p, c| _ = d.insert_table_column_native(0, p, c, 0, false).unwrap(), 6, &[[2, 2, 3, 3]]),
        ("영역 앞 열 넣기", |d, p, c| _ = d.insert_table_column_native(0, p, c, 1, false).unwrap(), 6, &[[2, 2, 3, 3]]),
        ("영역 안 열 넣기", |d, p, c| _ = d.insert_table_column_native(0, p, c, 1, true).unwrap(), 6, &[[2, 1, 3, 3]]),
        ("영역 뒤 열 넣기", |d, p, c| _ = d.insert_table_column_native(0, p, c, 2, true).unwrap(), 6, &[ZONE]),
        ("행0 지움", |d, p, c| rows(d, p, c, &[0]), 5, &[[1, 1, 2, 2]]),
        ("행2 지움", |d, p, c| rows(d, p, c, &[2]), 5, &[[2, 1, 2, 2]]),
        ("행3 지움", |d, p, c| rows(d, p, c, &[3]), 5, &[[2, 1, 2, 2]]),
        ("행2 두 번 지움", |d, p, c| rows(d, p, c, &[2, 2]), 4, &[]),
        ("행0 네 번 지움", |d, p, c| rows(d, p, c, &[0; 4]), 2, &[]),
        ("행3 세 번 지움", |d, p, c| rows(d, p, c, &[3; 3]), 3, &[[2, 1, 2, 2]]),
        ("열0 지움", |d, p, c| _ = d.delete_table_column_native(0, p, c, 0).unwrap(), 6, &[[2, 0, 3, 1]]),
        ("열1 지움", |d, p, c| _ = d.delete_table_column_native(0, p, c, 1).unwrap(), 6, &[[2, 1, 3, 1]]),
        ("칸 나눔 2줄 r0", |d, p, c| split(d, p, c, 0, 0, (2, 1)), 7, &[[3, 1, 4, 2]]),
        ("칸 나눔 2줄 r2c1", |d, p, c| split(d, p, c, 2, 1, (2, 1)), 7, &[[2, 1, 4, 2]]),
        ("칸 나눔 2줄 r3c2", |d, p, c| split(d, p, c, 3, 2, (2, 1)), 7, &[[2, 1, 4, 2]]),
        ("칸 나눔 2줄 r3c0", |d, p, c| split(d, p, c, 3, 0, (2, 1)), 7, &[ZONE]),
        ("칸 나눔 2칸 r2c2", |d, p, c| split(d, p, c, 2, 2, (1, 2)), 6, &[ZONE]),
        ("칸 나눔 2칸 r0c0", |d, p, c| split(d, p, c, 0, 0, (1, 2)), 6, &[[2, 2, 3, 3]]),
        ("칸 나눔 2칸 r0c2", |d, p, c| split(d, p, c, 0, 2, (1, 2)), 6, &[ZONE]),
        ("영역만 합쳤다 나눔", |d, p, c| { merge(d, p, c, ZONE); split(d, p, c, 2, 1, (2, 2)) }, 6, &[ZONE]),
        ("영역만 합치고 행2 지움", |d, p, c| { merge(d, p, c, ZONE); rows(d, p, c, &[2]) }, 5, &[[2, 1, 2, 1]]),
        ("영역만 합치고 행3 앞 넣기", |d, p, c| { merge(d, p, c, ZONE); _ = d.insert_table_row_native(0, p, c, 3, false).unwrap() }, 7, &[[2, 1, 2, 1]]),
    ];
    for (name, edit, rows, expected) in cases {
        let (mut core, para, control) = six_by_four();
        set_zones(&mut core, para, control, &[ZONE]);
        edit(&mut core, para, control);
        assert_eq!(written(&core), (*rows, expected.to_vec()), "{name}");
        let again = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
        assert_eq!(areas(only_table(&again)), areas(only_table(&core)), "{name}: 다시 연 것");
    }
}

/// 표가 문단 끝 글자(30pt)보다 낮은 줄에서 칸 글을 늘렸다가 되돌리면 뒤 글이 파일의 자리로 돌아온다. 줄은 글자의 높이 3,000 아래로 줄지 않고, 늘어난 동안에도 간격은 글자의 것
/// 2,400 이다. 종전에는 늘릴 때 3,458HU 더 내려가고 되돌리면 800HU 위로 올라갔다. 자료는 한/글 2022 가 여섯 행 가운데 다섯을 지우고 저장한 문서다.
#[test]
fn an_inline_table_lower_than_its_letters_returns_to_its_place() {
    const DOC: &[u8] = include_bytes!("../../tests/fixtures/table-shape/low-table.hwpx");
    const TABLE: usize = 2;
    fn walk(node: &crate::renderer::render_tree::RenderNode, out: &mut (f64, std::collections::BTreeMap<usize, f64>)) {
        match &node.node_type {
            crate::renderer::render_tree::RenderNodeType::Table(_) => out.0 = node.bbox.y + node.bbox.height,
            crate::renderer::render_tree::RenderNodeType::TextLine(line) => {
                out.1.entry(line.para_index.unwrap_or(usize::MAX)).or_insert(node.bbox.y);
                node.children.iter().for_each(|child| walk(child, out));
            }
            _ => node.children.iter().for_each(|child| walk(child, out)),
        }
    }
    // 표의 아래끝과 뒤 세 문단의 위끝(본문 위끝에서).
    let drawn = |core: &DocumentCore| -> [i32; 4] {
        let mut out = (0.0, Default::default());
        walk(&core.build_page_render_tree(0).unwrap().root, &mut out);
        let hu = |y: f64| ((y - core.pagination[0].pages[0].layout.body_area.y) * 75.0).round() as i32;
        [hu(out.0), hu(out.1[&(TABLE + 1)]), hu(out.1[&(TABLE + 2)]), hu(out.1[&(TABLE + 3)])]
    };
    let mut core = DocumentCore::from_bytes(DOC).unwrap();
    core.convert_to_editable_native().unwrap();
    for (what, grow) in [("Enter 셋", true), ("도로 합침", false), ("다시 Enter 셋", true)] {
        for step in 0..3 {
            if grow {
                core.split_paragraph_in_cell_native(0, TABLE, 0, 0, 0, 0, None).unwrap();
            } else {
                core.merge_paragraph_in_cell_native(0, TABLE, 0, 0, 3 - step).unwrap();
            }
        }
        core.flush_deferred_pagination();
        let again = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
        for (which, core) in [("화면", &core), ("저장본", &again)] {
            let [bottom, below @ ..] = drawn(core);
            let first = if grow { bottom + 2_400 } else { 9_360 };
            assert!(!grow || bottom > 3_960 + 3_000, "{what}, {which}: 표가 글자보다 커진다 {bottom}");
            let near = below.iter().zip([first, first + 1_980, first + 3_960]).all(|(drawn, hangul)| (drawn - hangul).abs() <= 8);
            assert!(near, "{what}, {which}: 표 아래끝 {bottom}, 뒤 글 {below:?}");
        }
    }
}

/// 글자처럼 표의 행을 지워 저장한 문서를 다시 열면 뒤 쪽의 글까지 한/글과 같은 자리다. 표가 놓인 줄만 줄이고 뒤 쪽의 옛 원점을 두면 그 원점에서 쪽을 끝내 쪽 아래가 두 줄 비고
/// 뒤 글이 모두 어긋난다. 기대값은 한/글 2022 가 같은 두 행을 지운 뒤 적은 자리(시험지 `m8_rows`).
#[test]
fn a_document_reopened_after_deleting_rows_fills_its_pages() {
    const DOC: &[u8] = include_bytes!("../../tests/fixtures/table-shape/rows-then-pages.hwpx");
    const TABLE: usize = 2;
    let mut core = DocumentCore::from_bytes(DOC).unwrap();
    core.convert_to_editable_native().unwrap();
    [5, 4].iter().for_each(|row| _ = core.delete_table_row_native(0, TABLE, 0, *row).unwrap());
    core.flush_deferred_pagination();
    let again = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
    // 쪽마다 첫 글줄의 문단과 자리(본문 위끝에서).
    fn first(node: &crate::renderer::render_tree::RenderNode) -> Option<(usize, f64)> {
        match &node.node_type {
            crate::renderer::render_tree::RenderNodeType::TextLine(line) => line.para_index.map(|para| (para, node.bbox.y)),
            crate::renderer::render_tree::RenderNodeType::Table(_) => None,
            _ => node.children.iter().find_map(first),
        }
    }
    let starts: Vec<(usize, i32)> = (0..again.page_count())
        .filter_map(|page| {
            let (para, y) = first(&again.build_page_render_tree(page).unwrap().root)?;
            Some((para, ((y - again.pagination[0].pages[page as usize].layout.body_area.y) * 75.0).round() as i32))
        })
        .collect();
    assert_eq!(starts.iter().map(|(para, _)| *para).collect::<Vec<_>>(), [0, 1, 31, 64], "{starts:?}");
    assert!(starts.iter().all(|(_, y)| y.abs() <= 8), "{starts:?}");
}

/// 가운데·아래로 맞춘 글상자는 떠 있는 표까지 내용으로 센다. 글만 세면 표가 (표 끝 − 글 끝)의 절반이나 전부만큼 내려가 그려진다.
/// 한/글 쪽 그림(150dpi, 한 픽셀 48HU)에서 읽은 표 위끝을 상자 위끝에서 잰 값 — 상자 42,000×20,000, 표 24,000×6,000.
#[test]
fn the_vertical_alignment_of_a_text_box_counts_its_floating_tables() {
    use crate::model::paragraph::Paragraph;
    use crate::renderer::render_tree::{RenderNode, RenderNodeType};
    const DOC: &[u8] = include_bytes!("../../tests/fixtures/table-shape/textbox-tables.hwpx");
    // 쪽마다 하나: (꼴, 가운데, 아래). 쪽 기준 표와 본문 제한을 끈 표는 글상자 안에 안 놓이므로 뺀다.
    const KINDS: [Option<(&str, i32, i32)>; 13] = [
        Some(("앞 글·표·뒤 글", 7_440, 12_624)),
        Some(("표만", 7_008, 13_728)),
        Some(("오른 정렬 표만", 7_008, 13_728)),
        Some(("앞 글 뒤 표", 7_968, 13_728)),
        Some(("표 문단에 글", 5_472, 10_656)),
        Some(("세로 오프셋 2,500", 9_216, 13_728)),
        Some(("글 앞 표", 8_496, 13_728)),
        Some(("어울림 표", 7_968, 13_728)),
        Some(("글자처럼 표", 7_008, 11_712)),
        Some(("아래 캡션", 7_008, 11_760)),
        Some(("바깥 여백 850·1,700", 7_584, 12_000)),
        None,
        None,
    ];
    const BOX_TOP: i32 = 11_904;
    fn top_table(node: &RenderNode) -> Option<f64> {
        if matches!(node.node_type, RenderNodeType::Table(_)) { Some(node.bbox.y) } else { node.children.iter().find_map(top_table) }
    }
    fn forget_lines(paragraphs: &mut [Paragraph]) {
        for para in paragraphs {
            para.line_segs.clear();
            for control in &mut para.controls {
                match control {
                    Control::Table(table) => table.cells.iter_mut().for_each(|cell| forget_lines(&mut cell.paragraphs)),
                    Control::Shape(shape) => {
                        if let Some(text) = shape.drawing_mut().and_then(|drawing| drawing.text_box.as_mut()) {
                            forget_lines(&mut text.paragraphs);
                        }
                    }
                    _ => {}
                }
            }
        }
    }
    let saved = DocumentCore::from_bytes(DOC).unwrap();
    let mut bare = DocumentCore::from_bytes(DOC).unwrap();
    forget_lines(&mut bare.document.sections[0].paragraphs);
    let bare = DocumentCore::from_bytes(&bare.export_hwpx_native().unwrap()).unwrap();
    for (name, core) in [("저장 줄 있음", saved), ("저장 줄 없음", bare)] {
        let top = |page: usize| (top_table(&core.build_page_render_tree(page as u32).unwrap().root).unwrap() * 75.0).round() as i32 - BOX_TOP;
        for (at, kind) in KINDS.iter().enumerate() {
            let Some((kind, center, bottom)) = kind else { continue };
            for (align, page, expected) in [("가운데", 1 + at, center), ("아래", 14 + at, bottom)] {
                assert!((top(page) - expected).abs() <= 75, "{name}, {kind}, {align}: {} ↔ 한/글 {expected}", top(page));
            }
        }
        // 상자보다 큰 표는 옮기지 않는다.
        assert!((top(27) - 2_256).abs() <= 75, "{name}, 큰 표: {}", top(27));
    }
}

/// 표가 문단 글자(18pt)보다 크지 않은 줄에서 칸 글을 늘리면 줄은 자란 표의 높이가 되고 줄 간격은 글자 크기의 것 그대로다. 줄 높이의 비율로 다시 셈하면 뒤 글이 3,104HU 더
/// 내려가고 저장본에도 적힌다. 시험지 `y3_low` 의 alone·alone10 — 한/글이 저장한 문서의 첫 칸에 Enter 셋을 친 뒤 한/글의 자리(`hangul_edited.txt`).
#[test]
fn growing_a_low_inline_table_keeps_the_spacing_of_its_letters() {
    const DOC: &[u8] = include_bytes!("../../tests/fixtures/shared_tables/y3_low.hwpx");
    fn tops(node: &crate::renderer::render_tree::RenderNode, out: &mut std::collections::BTreeMap<usize, f64>) {
        if let crate::renderer::render_tree::RenderNodeType::TextLine(line) = &node.node_type {
            out.entry(line.para_index.unwrap_or(usize::MAX)).or_insert(node.bbox.y);
        }
        if !matches!(node.node_type, crate::renderer::render_tree::RenderNodeType::Table(_)) {
            node.children.iter().for_each(|child| tops(child, out));
        }
    }
    let mut core = DocumentCore::from_bytes(DOC).unwrap();
    core.convert_to_editable_native().unwrap();
    for table in [58, 52] {
        assert!(matches!(core.document.sections[0].paragraphs[table].controls[..], [Control::Table(_)]));
        for _ in 0..3 {
            core.split_paragraph_in_cell_native(0, table, 0, 0, 0, 0, None).unwrap();
        }
    }
    core.flush_deferred_pagination();
    let saved = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
    for (what, core) in [("화면", &core), ("저장본", &saved)] {
        for (table, page) in [(52, 9), (58, 10)] {
            let mut drawn = Default::default();
            tops(&core.build_page_render_tree(page).unwrap().root, &mut drawn);
            let top = core.pagination[0].pages[page as usize].layout.body_area.y;
            let below: Vec<i32> = (1..5).map(|at| ((drawn[&(table + at)] - top) * 75.0).round() as i32).collect();
            let near = below.iter().zip([10_024, 12_004, 13_984, 15_964]).all(|(drawn, hangul)| (drawn - hangul).abs() <= 8);
            assert!(near, "{what}, 문단 {table}: {below:?}");
            let row = &core.document.sections[0].paragraphs[table].line_segs[0];
            assert_eq!(row.line_spacing, 1_080, "{what}, 문단 {table}: 줄 간격");
        }
    }
}
