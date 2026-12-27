//! [hwpx-cowork] 2026-12-26 열기만 해도 글이나 표가 안 보이던 꼴 — 글상자에서 다음 상자로 넘어간 글로 잘못 알던 것, 글자처럼 표 줄 뒤의 그림 줄. 자료는 모두 지은 시험지를 한/글 2022 가 다시
//! 저장한 파일이고, 기대값은 그 파일에 한/글이 적은 자리(HU)다: `close_rows_saved`(= q6_seg)·`linked_saved`(= k1_link),
//! `close-rows-short-box-saved`(= q7_short)(`…/runs/s5i/link`), `table-then-picture-saved`(= t42_break)·`picture-line-then-bullet-saved`(= t47_bullet)(`…/runs/s5i/r41`),
//! `caption-table-then-pictures-saved`(= g_C)(`…/review/s5i/qS5i-4-note`), `five-pages-of-text-saved`(= t1_text)(`…/runs/s5i/fix11/note`),
//! `table-break-picture-saved`·`-fresh`(= z1_line, 한/글이 다시 저장한 판과 저장 줄 없이 지은 판. 기대값은 한/글 PDF 의 px)(`…/runs/s5i/fix31`).
use super::carried_float_tests::settled;
use crate::document_core::DocumentCore;
use crate::model::control::Control;
use crate::model::shape::{RectangleShape, ShapeObject};
use crate::renderer::render_tree::{RenderNode, RenderNodeType};

fn open(name: &str) -> DocumentCore {
    let path = format!("{}/tests/fixtures/lost-text/{name}.hwpx", env!("CARGO_MANIFEST_DIR"));
    DocumentCore::from_bytes(&std::fs::read(path).unwrap()).unwrap()
}
/// 저장해 다시 연 두 판(HWPX·HWP).
fn saved(core: &DocumentCore) -> [(&'static str, DocumentCore); 2] {
    let open = |bytes: Vec<u8>| DocumentCore::from_bytes(&bytes).unwrap();
    [("HWPX", open(core.export_hwpx_native().unwrap())), ("HWP", open(core.export_hwp_with_adapter().unwrap()))]
}

/// 그린 글상자 하나. 자리는 상자의 위끝에서 잰 HU 다.
#[derive(Debug, Clone, PartialEq)]
struct Drawn {
    page: u32,
    text: String,
    tables: Vec<i32>,
    /// 상자에 바로 든 줄의 (글, 자리).
    lines: Vec<(String, i32)>,
}
fn words(node: &RenderNode, out: &mut String) {
    if let RenderNodeType::TextRun(run) = &node.node_type {
        out.push_str(&run.text);
    }
    node.children.iter().for_each(|child| words(child, out));
}
fn boxes(core: &DocumentCore) -> Vec<Drawn> {
    fn walk(node: &RenderNode, page: u32, out: &mut Vec<Drawn>) {
        if matches!(node.node_type, RenderNodeType::TextBox) {
            let mut own = Drawn { page, text: String::new(), tables: Vec::new(), lines: Vec::new() };
            words(node, &mut own.text);
            for child in &node.children {
                let top = ((child.bbox.y - node.bbox.y) * 75.0).round() as i32;
                match &child.node_type {
                    RenderNodeType::Table(_) => own.tables.push(top),
                    RenderNodeType::TextLine(_) => {
                        let mut line = String::new();
                        words(child, &mut line);
                        own.lines.push((line, top));
                    }
                    _ => {}
                }
            }
            return out.push(own);
        }
        node.children.iter().for_each(|child| walk(child, page, out));
    }
    let mut out = Vec::new();
    for page in 0..core.page_count() {
        walk(&core.build_page_render_tree(page).unwrap().root, page, &mut out);
    }
    out
}
/// 본문에 앵커한 글상자들.
fn rects(core: &DocumentCore) -> Vec<&RectangleShape> {
    let controls = core.document.sections[0].paragraphs.iter().flat_map(|para| &para.controls);
    controls
        .filter_map(|control| match control {
            Control::Shape(shape) => match shape.as_ref() {
                ShapeObject::Rectangle(rect) if rect.drawing.text_box.is_some() => Some(rect),
                _ => None,
            },
            _ => None,
        })
        .collect()
}
fn links(core: &DocumentCore) -> Vec<(u32, u32)> {
    let link = |rect: &&RectangleShape| rect.drawing.text_box.as_ref().unwrap().list_link().map_or((0, 0), |link| (link.id, link.next));
    rects(core).iter().map(link).collect()
}

/// 줄 간격이 글자보다 낮은 문단(80%, 고정 9pt) 뒤의 줄은 넘치지 않아도 앞 줄 아래끝보다 위에 있다. 연결된 글상자가 다음 상자로 넘긴 글로 잘못 알아, 폭이 다른 줄(홀로 선 표의
/// 폭 0, 어울림 표 옆의 좁은 줄)부터 끝까지 안 그렸다.
#[test]
fn rows_closer_than_a_line_do_not_hide_the_rest_of_a_text_box() {
    // 쪽마다 표의 자리와 마지막 '뒤' 줄의 자리(글상자 마디는 안 여백 안쪽이다). 마지막 상자만 가운데 맞춤이라 (20,000 − 566 − 6,860) / 2 만큼 내려가 있다.
    const HANGUL: [(&[i32], i32); 10] = [
        (&[880], 4880),
        (&[880], 6860),
        (&[880], 5760),
        (&[900], 4900),
        (&[1100], 5100),
        (&[1980], 5980),
        (&[880], 6820),
        (&[880], 2860),
        (&[1980, 3980], 5980),
        (&[880], 5760),
    ];
    let look = |core: &DocumentCore, what: &str| {
        let made = boxes(core);
        assert_eq!(made.len(), HANGUL.len(), "{what}");
        for (own, (page, (tables, last))) in made.iter().zip(HANGUL.iter().enumerate()) {
            let down = if page == 9 { 6287 } else { 0 };
            // 이어 선 두 표의 둘째는 20(0.3px) 위에 그린다(전부터 그랬다).
            let near = |a: i32, b: i32| (a - b - down).abs() <= 20;
            assert_eq!(own.tables.len(), tables.len(), "{what} {}쪽: {own:?}", page + 1);
            assert!(own.tables.iter().zip(*tables).all(|(a, b)| near(*a, *b)), "{what} {}쪽 표: {own:?}", page + 1);
            assert!(own.lines.iter().any(|(text, top)| text.starts_with('뒤') && near(*top, *last)), "{what} {}쪽 글: {own:?}", page + 1);
        }
    };
    let core = open("close_rows_saved");
    look(&core, "연 화면");
    for (what, again) in saved(&core) {
        look(&again, what);
    }
}

/// 되살린 글까지 담게 상자도 자란다. 같은 시험지의 상자 높이를 3,000 으로 줄여 한/글이 다시 저장한 파일이고, 기대값은 그 `curSz` 다.
#[test]
fn a_text_box_with_rows_closer_than_a_line_grows_to_its_text() {
    let heights: Vec<u32> = rects(&open("close-rows-short-box-saved")).iter().map(|rect| rect.common.height).collect();
    assert_eq!(heights, [6546, 8526, 7426, 6566, 6766, 7646, 8486, 5446, 7646, 7426]);
}

/// 연결된 글상자는 앞 상자의 목록에 글이 모두 있고, 다음 상자로 넘어간 문단은 줄 자리가 0 으로 되돌아간다. 저장본에도 연결 번호를 적는다 — 0 을 적으면 한/글이 넘어갔던 글을 앞
/// 상자로 되돌린다. 예전 판이 0 으로 저장한 파일은 한/글처럼 첫 상자에 모두 그린다
/// (`record_tables/tests/links.rs` 의 `a_file_that_lost_its_links_shows_all_the_text_in_the_first_box`).
#[test]
fn linked_text_boxes_keep_their_numbers_and_share_the_text() {
    let look = |core: &DocumentCore, what: &str| {
        let made = boxes(core);
        // (쪽, 앞 상자의 첫 글과 표의 수, 뒤 상자의 첫 글) — 한/글이 줄 자리를 0 부터 다시 센 문단.
        for (page, first, tables, second) in [(1, "첫 문단", 0, "셋째 문단"), (3, "표 앞", 1, "넘어갈 문단"), (4, "앞", 1, "넘어갈 문단")] {
            let own: Vec<_> = made.iter().filter(|own| own.page == page).collect();
            assert_eq!(own.len(), 2, "{what} {page}쪽 {own:?}");
            assert!(own[0].text.starts_with(first) && own[1].text.starts_with(second), "{what} {page}쪽 {own:?}");
            assert!(!own[0].text.contains(second), "{what} {page}쪽: 넘어간 글을 두 번 그렸다 {own:?}");
            assert_eq!((own[0].tables.len(), own[1].tables.len()), (tables, 0), "{what} {page}쪽");
        }
        // 연결 없는 상자의 글은 모두 제 상자에 있다.
        let last: Vec<_> = made.iter().filter(|own| own.page == 5 && !own.text.is_empty()).collect();
        assert!(last.len() == 1 && last[0].text.contains("넷째 문단"), "{what} {last:?}");
    };
    let core = open("linked_saved");
    look(&core, "연 화면");
    let numbers = links(&core);
    assert_eq!(numbers.iter().filter(|link| link.1 != 0).count(), 4);
    for (what, again) in saved(&core) {
        assert_eq!(links(&again), numbers, "{what}");
        look(&again, what);
    }
}

/// 최상위 문단마다 처음 그린 줄의 (쪽, 본문 위끝에서 잰 자리).
fn first_lines(core: &DocumentCore) -> Vec<Option<(usize, i32)>> {
    fn walk(node: &RenderNode, page: usize, top: f64, out: &mut [Option<(usize, i32)>]) {
        match &node.node_type {
            RenderNodeType::Table(_) => return,
            RenderNodeType::TextLine(line) => {
                // 캡션 글의 문단 번호는 본문 밖이다.
                if line.caption_owner.is_none() {
                    if let Some(first) = line.para_index.and_then(|para| out.get_mut(para)) {
                        first.get_or_insert((page, ((node.bbox.y - top) * 75.0).round() as i32));
                    }
                }
                return;
            }
            _ => {}
        }
        node.children.iter().for_each(|child| walk(child, page, top, out));
    }
    let mut out = vec![None; core.document.sections[0].paragraphs.len()];
    for page in 0..core.page_count() as usize {
        let top = core.pagination[0].pages[page].layout.body_area.y;
        walk(&core.build_page_render_tree(page as u32).unwrap().root, page, top, &mut out);
    }
    out
}

/// 글자처럼 표 줄 다음에 글자처럼 그림 줄이 오는 문단은 그림 줄까지 쓴다. 표 줄의 끝까지만 세어 뒤 글이 그림 위에 겹쳤고, 쪽 끝에서는 종이 밖에 그려졌다
/// (공개 `issue10087` 의 문단 425·426: 한/글 61,951).
#[test]
fn text_below_an_inline_picture_line_that_follows_an_inline_table_line() {
    let lines = first_lines(&settled(open("table-then-picture-saved")));
    // (사례, 뒤 글의 첫 문단, 한/글의 자리). b 는 전에도 맞던 대조군이다.
    for (case, after, expected) in [
        ("a-cap", 6, 27_530),
        ("b-nocap", 15, 25_680),
        ("c-cap-tall-pic", 24, 37_530),
        ("d-cap-short-pic", 33, 32_530),
        ("f-cap-two-pics", 51, 32_410),
        ("h-page-end", 75, 57_410),
    ] {
        for line in 0..4 {
            let (top, expected) = (lines[after + line].unwrap().1, expected + line as i32 * 1_980);
            assert!((top - expected).abs() <= 8, "{case}: 뒤 문장 {} 이 {top}, 한/글 {expected}", line + 1);
        }
    }
}

/// 그림 줄은 제 줄만큼 나아간다. 문단의 첫 줄(표 줄)만큼 나아가 글머리표 문단이 표와 그림의 차이만큼 아래에, 이 시험지에서는 종이 밖에 그려졌다(67,472).
#[test]
fn a_picture_line_advances_by_its_own_height() {
    let lines = first_lines(&settled(open("picture-line-then-bullet-saved")));
    let (page, top) = lines[3].unwrap();
    assert!(page == 1 && (top - 55_195).abs() <= 8, "그림 {:?} ↔ 한/글 (1, 55,195)", (page, top));
}

/// 앞 글에서 엔터를 쳐 끝 줄이 다음 쪽으로 밀리면 뒤 문단은 그 줄 바로 아래에 이어진다. 뒤 문단의 저장 자리가 0(옛 쪽의 첫 줄)이라 쪽을 하나 더 열어, 밀린 한두 줄만 든 쪽이 남았다
/// (사례 열 가운데 셋). 기대값은 같은 손질을 한 글을 한/글 2022 가 줄 없이 새로 지은 자리다: '뒤 문장 4.' 의 (사례의 첫 쪽에서 센 쪽, HU).
#[test]
fn lines_pushed_off_a_page_do_not_keep_a_page_to_themselves() {
    const HANGUL: [(usize, usize, i32); 10] = [
        (18, 1, 1_980),
        (39, 1, 5_940),
        (62, 1, 7_920),
        (87, 1, 11_880),
        (114, 1, 15_840),
        (143, 1, 21_720),
        (174, 1, 28_600),
        (207, 1, 28_600),
        (242, 1, 40_330),
        (279, 1, 40_330),
    ];
    let mut core = settled(open("caption-table-then-pictures-saved"));
    // 사례의 첫 문단(쪽 나눔). 뒤 사례부터 고쳐 앞 번호를 지킨다.
    let starts = [1, 19, 39, 61, 85, 111, 139, 169, 201, 235];
    for start in starts.into_iter().rev() {
        core.split_paragraph_native(0, start + 2, 0, None).unwrap();
    }
    let lines = first_lines(&core);
    for (case, (para, page, expected)) in HANGUL.into_iter().enumerate() {
        let first = lines[starts[case] + case].unwrap().0;
        let own = lines[para].unwrap();
        // 여섯째는 그림 줄 하나가 한/글보다 뒤 쪽에 앉아 뒤 글이 그만큼 아래다(고치기 전과 같음) — 쪽만 본다.
        assert!(own.0 - first == page && (case == 5 || (own.1 - expected).abs() <= 8), "사례 {}: {own:?}(첫 쪽 {first}) ↔ 한/글 ({page}, {expected})", case + 1);
    }
}

/// 글만 있는 문서도 같다 — 둘째 쪽에서 엔터를 한 번 치면 셋째 쪽 끝 줄 하나가 밀리고, 뒤 쪽들은 그만큼 내려간 채 이어진다. 전에는 밀린 한 줄만 든 쪽이 생겼다(6쪽). 내려온 쪽의 끝에서는 저장된
/// 자리가 본문 안이라도 줄을 더 두지 않는다. 기대값은 같은 손질을 한 글을 한/글 2022 가 새로 지은 쪽마다의 줄 수다.
#[test]
fn a_line_pushed_off_a_text_page_moves_the_pages_below_by_one_line() {
    let mut core = settled(open("five-pages-of-text-saved"));
    let third = core.document.sections[0].paragraphs.iter().position(|para| para.text.starts_with("문단 2 ")).unwrap();
    core.split_paragraph_native(0, third + 1, 0, None).unwrap();
    fn count(node: &RenderNode) -> usize {
        match &node.node_type {
            RenderNodeType::FootnoteArea => 0,
            RenderNodeType::TextLine(_) => 1,
            _ => node.children.iter().map(count).sum(),
        }
    }
    let lines: Vec<usize> = (0..core.page_count()).map(|page| count(&core.build_page_render_tree(page).unwrap().root)).collect();
    assert_eq!(lines, [1, 44, 44, 44, 20]);
}

/// 한 문단의 글자처럼 표 / 줄 바꿈 / 글자처럼 그림(캡션·가운데 정렬·각주 번호·여럿): 저장 줄이 없으면 표 줄을 글자 높이로 세어 그림과 뒤 글이 66 ~ 133px 올라가 표를 덮었다.
#[test]
fn a_picture_line_below_an_inline_table_line_does_not_cover_the_table() {
    fn walk(node: &RenderNode, token: &str, base: &mut Option<f64>, pictures: &mut Vec<f64>) {
        match &node.node_type {
            RenderNodeType::Image(_) => pictures.push(node.bbox.y),
            RenderNodeType::TextLine(line) if base.is_none() => {
                let mut text = String::new();
                words(node, &mut text);
                if text.contains(token) {
                    *base = Some(node.bbox.y + line.baseline);
                }
            }
            _ => {}
        }
        node.children.iter().for_each(|child| walk(child, token, base, pictures));
    }
    let record = format!("{}/tests/fixtures/lost-text/table-break-picture.txt", env!("CARGO_MANIFEST_DIR"));
    let record = std::fs::read_to_string(record).unwrap();
    let fresh = open("table-break-picture-fresh");
    let again = saved(&fresh);
    let plates = [("한/글 저장", &open("table-break-picture-saved")), ("저장 줄 없음", &fresh), (again[0].0, &again[0].1), (again[1].0, &again[1].1)];
    for (plate, core) in plates {
        for row in record.lines() {
            let parts: Vec<&str> = row.split(' ').collect();
            let hangul: Vec<f64> = parts[3..].iter().map(|part| part.parse().unwrap()).collect();
            let (mut base, mut pictures) = (None, Vec::new());
            walk(&core.build_page_render_tree(parts[2].parse().unwrap()).unwrap().root, parts[1], &mut base, &mut pictures);
            pictures.sort_by(f64::total_cmp);
            // 수식 줄은 수식의 높이를 다르게 세어 2px 낮다(이 일과 따로).
            let slack = if parts[0].contains("수식") { 2.5 } else { 1.2 };
            let base = base.unwrap_or_else(|| panic!("{plate} {}: 뒤 글이 한/글의 쪽에 없다", parts[0]));
            assert!((base - hangul[0]).abs() <= slack, "{plate} {}: 뒤 글 {base} ↔ 한/글 {}", parts[0], hangul[0]);
            let same = pictures.len() == hangul.len() - 1 && pictures.iter().zip(&hangul[1..]).all(|(own, hangul)| (own - hangul).abs() <= 1.2);
            assert!(same, "{plate} {}: 그림 {pictures:?} ↔ 한/글 {:?}", parts[0], &hangul[1..]);
        }
    }
}
