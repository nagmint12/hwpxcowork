//! [hwpx-cowork] 2026-12-25 앞 쪽에서 밀려 다음 쪽 맨 위에 놓인 표·그림 아래로 글이 이어지는 자리.
//! 기대값은 모두 한/글 2022 가 저장한 시험지의 줄 자리(HU)다: x10_defer·x14_mix,
//! y1_full(`…/review/s6789/cause5/w`), u2_heads·s1_edge(`…/review/s5f/loss/json`), z2_far·x1_one·q1_note(`…/review/s5f/loss3/json`),
//! a1_far·a2_note(`…/review/s5f/loss5/json`), g1_tail·g8_long·g9_last·g2_jump·g3_widow·g5_three·d1_wo·c1_note2(`…/review/cause-s5f/json`),
//! z5_owner·z6_grown(`…/review/cause-loss/json`), k5_zone(`…/review/s5g/qS5g-m2-body/json`), n2_obj(`…/review/s5g/fix11/json`),
//! r16-0(`…/review/s6789/again2/new/hw/ed_r16_rand_표지움`). 본문 높이 65,762 · 글줄 1,100 + 880.
use crate::document_core::DocumentCore;
use crate::model::control::Control;
use crate::model::paragraph::{LineSeg, Paragraph};
use crate::model::shape::{TextWrap, VertRelTo};
use crate::model::style::LineSpacingType;
use crate::model::table::TablePageBreak;
use crate::renderer::render_tree::{RenderNode, RenderNodeType};

const BODY: i32 = 65_762;
const LINE: i32 = 1_100;
const STEP: i32 = 1_980;
const PNG: &[u8] = &[
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 4, 0, 0, 0, 181, 28, 12, 2, 0, 0, 0, 11, 73,
    68, 65, 84, 120, 218, 99, 252, 255, 31, 0, 3, 3, 2, 0, 239, 191, 151, 217, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
];

/// (쪽, 단 위끝에서 잰 줄 위끝)
type Spot = (usize, i32);

enum Kind {
    Text,
    /// 나누지 않는 한 칸짜리 자리차지 표. 글 앵커인가.
    Table { height: u32, words: bool },
    Picture { height: u32 },
}
struct Part {
    kind: Kind,
    lines: Vec<Spot>,
    /// 문단 위·아래 간격.
    spacing: (i32, i32),
    /// 첫 줄에 단 각주의 줄 수. 0 이면 각주가 없다.
    note: usize,
    /// 줄 사이 거리.
    pitch: i32,
    /// 외톨이줄 보호.
    widow: bool,
}

/// 한 쪽에 이어지는 줄 `count` 개.
fn run(page: usize, top: i32, count: i32) -> Vec<Spot> {
    (0..count).map(|line| (page, top + line * STEP)).collect()
}
fn text(lines: Vec<Spot>) -> Part {
    Part { kind: Kind::Text, lines, spacing: (0, 0), note: 0, pitch: STEP, widow: false }
}
fn spaced(before: i32, after: i32, lines: Vec<Spot>) -> Part {
    Part { spacing: (before, after), ..text(lines) }
}
/// 첫 쪽의 앞 글 스무 줄(0…37,620). 다음 문단은 39,600 에서 시작한다.
fn lead() -> Vec<Part> {
    run(0, 0, 20).into_iter().map(|line| text(vec![line])).collect()
}
fn table(height: u32, words: bool, line: Spot) -> Part {
    Part { kind: Kind::Table { height, words }, ..text(vec![line]) }
}
fn picture(height: u32, line: Spot) -> Part {
    Part { kind: Kind::Picture { height }, ..text(vec![line]) }
}
/// 앞 줄들 뒤에 넘길 개체, 그 아래 문단, 다음 쪽의 한 줄 문단 여섯.
fn below(mut parts: Vec<Part>, object: Part, part: Part, tail: i32) -> Vec<Part> {
    parts.extend([object, part]);
    parts.extend(run(2, tail, 6).into_iter().map(|line| text(vec![line])));
    parts
}

/// HWPX 로 저장했다 다시 연 문서. `stored` 면 문단마다 한/글의 줄 자리를 저장 줄로 싣고, 아니면 저장 줄이 없다.
fn open(parts: &[Part], stored: bool) -> DocumentCore {
    open_from(crate::parser::FileFormat::Hwpx, parts, stored)
}
/// `source` 가 HWP 면 다시 연 문서가 'HWP 에서 바꾼 HWPX' 로 읽혀 저장된 쪽 경계를 믿는 규칙이 HWPX 원본과 다르다.
fn open_from(source: crate::parser::FileFormat, parts: &[Part], stored: bool) -> DocumentCore {
    let mut core = DocumentCore::new_empty();
    core.create_blank_document_native().unwrap();
    let control = |core: &mut DocumentCore, kind: &Kind| -> Option<Control> {
        match kind {
            Kind::Text => return None,
            Kind::Table { .. } => core.create_table_native(0, 0, 0, 1, 1).unwrap(),
            Kind::Picture { height } => {
                core.insert_picture_native(0, 0, 0, &[], PNG, 30_000, *height, 1, 1, "png", "그림", None, None).unwrap()
            }
        };
        let is_object = |c: &Control| matches!(c, Control::Table(_) | Control::Picture(_));
        let host = core.document.sections[0].paragraphs.iter_mut().find(|p| p.controls.iter().any(is_object)).unwrap();
        let at = host.controls.iter().position(is_object).unwrap();
        let mut control = host.controls.remove(at);
        let common = match &mut control {
            Control::Table(table) => {
                let Kind::Table { height, .. } = kind else { unreachable!() };
                table.page_break = TablePageBreak::None;
                table.cells[0].height = *height;
                table.row_sizes = vec![1];
                table.common.height = *height;
                (table.outer_margin_top, table.outer_margin_bottom) = (0, 0);
                &mut table.common
            }
            Control::Picture(picture) => &mut picture.common,
            _ => unreachable!(),
        };
        common.treat_as_char = false;
        common.flow_with_text = true;
        common.allow_overlap = false;
        common.text_wrap = TextWrap::TopAndBottom;
        common.vert_rel_to = VertRelTo::Para;
        (common.vertical_offset, common.horizontal_offset) = (0, 0);
        common.margin = Default::default();
        Some(control)
    };
    let objects: Vec<Option<Control>> = parts.iter().map(|part| control(&mut core, &part.kind)).collect();

    // 바탕 문서를 새로 떠서 글자 11pt · 줄 간격 180% · 본문 높이 65,762 로 맞춘다.
    let mut blank = DocumentCore::new_empty();
    blank.create_blank_document_native().unwrap();
    let first = blank.document.sections[0].paragraphs[0].clone();
    blank.insert_footnote_native(0, 0, 0).unwrap();
    let is_note = |control: &&Control| matches!(control, Control::Footnote(_));
    let note = blank.document.sections[0].paragraphs[0].controls.iter().find(is_note).unwrap().clone();
    let document = &mut core.document;
    for shape in &mut document.doc_info.char_shapes {
        shape.base_size = LINE;
    }
    for shape in &mut document.doc_info.para_shapes {
        shape.line_spacing_type = LineSpacingType::Percent;
        (shape.line_spacing, shape.line_spacing_v2) = (180, 180);
        (shape.spacing_before, shape.spacing_after) = (0, 0);
    }
    let shapes: Vec<u16> = parts
        .iter()
        .map(|part| {
            let list = &mut document.doc_info.para_shapes;
            let mut shape = list[usize::from(first.para_shape_id)].clone();
            // 문단 모양은 두 배 값으로 적는다.
            (shape.spacing_before, shape.spacing_after) = (part.spacing.0 * 2, part.spacing.1 * 2);
            let percent = part.pitch * 100 / LINE;
            (shape.line_spacing, shape.line_spacing_v2) = (percent, percent as _);
            shape.attr1 = (shape.attr1 & !(1 << 16)) | (u32::from(part.widow) << 16);
            let key = |s: &crate::model::style::ParaShape| (s.spacing_before, s.spacing_after, s.line_spacing, s.attr1);
            let same = |s: &&mut crate::model::style::ParaShape| key(s) == key(&shape);
            if part.spacing == (0, 0) && part.pitch == STEP && !part.widow {
                return first.para_shape_id;
            }
            if let Some(at) = list.iter_mut().position(|s| same(&s)) {
                return at as u16;
            }
            list.push(shape);
            (list.len() - 1) as u16
        })
        .collect();
    let section = &mut document.sections[0];
    let page = &mut section.section_def.page_def;
    page.margin_top = page.height - page.margin_header - page.margin_footer - page.margin_bottom - BODY as u32;
    let page = page.clone();
    section.paragraphs = parts
        .iter()
        .zip(objects)
        .enumerate()
        .map(|(index, (part, object))| {
            let mut para = if index == 0 { first.clone() } else { Paragraph::new_empty_like(&first) };
            for control in &mut para.controls {
                if let Control::SectionDef(def) = control {
                    def.page_def = page.clone();
                }
            }
            para.para_shape_id = shapes[index];
            if !matches!(part.kind, Kind::Table { words: false, .. } | Kind::Picture { .. }) {
                write(&mut para, 0, "줄", part.lines.len());
            }
            if part.note > 0 {
                // 둘째 글자 앞의 각주 부호 하나(여덟 자리).
                let mut note = note.clone();
                let Control::Footnote(body) = &mut note else { unreachable!() };
                let end = body.paragraphs[0].text.chars().count();
                write(&mut body.paragraphs[0], end, "각주", part.note);
                save_rows(&mut body.paragraphs[0], (0..part.note).map(|line| line as i32 * STEP), STEP);
                para.controls.push(note);
                para.ctrl_data_records.push(None);
                para.char_offsets.iter_mut().skip(1).for_each(|at| *at += 8);
                para.char_count += 8;
            }
            save_rows(&mut para, part.lines.iter().map(|spot| spot.1).filter(|_| stored), part.pitch);
            if let Some(object) = object {
                para.controls.push(object);
                para.ctrl_data_records.push(None);
            }
            para
        })
        .collect();
    core.source_format = source;
    let bytes = core.export_hwpx_native().unwrap();
    let core = DocumentCore::from_bytes(&bytes).unwrap();
    for (para, part) in core.document.sections[0].paragraphs.iter().zip(parts) {
        assert_eq!(para.keeps_file_lines(), stored);
        let rows = para.tops_in_file();
        assert!(!stored || rows.iter().eq(part.lines.iter().map(|spot| &spot.1)), "{rows:?}");
        let shape = &core.document.doc_info.para_shapes[usize::from(para.para_shape_id)];
        assert_eq!((shape.attr1 >> 16) & 1, u32::from(part.widow), "외톨이줄 보호");
    }
    core
}
/// `at` 번째 글자 앞에 줄 나눔으로 갈린 `count` 줄을 넣는다.
fn write(para: &mut Paragraph, at: usize, word: &str, count: usize) {
    let lines: Vec<String> = (0..count).map(|line| format!("{word}{line}")).collect();
    para.insert_text_at(at, &lines.join("\n"));
}
/// 줄 나눔마다 저장 줄 하나. `tops` 가 비면 저장 줄이 없다.
fn save_rows(para: &mut Paragraph, tops: impl Iterator<Item = i32>, pitch: i32) {
    let breaks = para.text.chars().enumerate().filter(|(_, c)| *c == '\n').map(|(at, _)| para.char_offsets[at + 1]);
    let starts: Vec<u32> = std::iter::once(0).chain(breaks).collect();
    let rows = tops.zip(starts).map(|(vertical_pos, text_start)| LineSeg {
        text_start,
        vertical_pos,
        line_height: LINE,
        text_height: LINE,
        baseline_distance: 935,
        line_spacing: pitch - LINE,
        segment_width: 42_520,
        tag: LineSeg::TAG_SINGLE_SEGMENT_LINE,
        ..Default::default()
    });
    let rows = rows.collect();
    para.replace_line_segs(rows);
}

/// 문단마다 그린 줄(쪽, 자리)과 통째 표(쪽, 자리).
fn painted(core: &DocumentCore, count: usize) -> (Vec<Vec<Spot>>, Vec<Spot>) {
    fn walk(node: &RenderNode, page: usize, top: f64, lines: &mut [Vec<Spot>], tables: &mut Vec<Spot>) {
        let spot = (page, ((node.bbox.y - top) * 75.0).round() as i32);
        match &node.node_type {
            RenderNodeType::Table(_) => return tables.push(spot),
            RenderNodeType::TextLine(line) => {
                if let Some(para) = line.para_index {
                    // 각주 글의 문단 번호는 본문 밖이다.
                    if let Some(lines) = lines.get_mut(para) {
                        lines.push(spot);
                    }
                }
                return;
            }
            _ => {}
        }
        node.children.iter().for_each(|child| walk(child, page, top, lines, tables));
    }
    let (mut lines, mut tables) = (vec![Vec::new(); count], Vec::new());
    for page in 0..core.page_count() as usize {
        let top = core.pagination[0].pages[page].layout.body_area.y;
        walk(&core.build_page_render_tree(page as u32).unwrap().root, page, top, &mut lines, &mut tables);
    }
    (lines, tables)
}

pub(super) fn settled(mut core: DocumentCore) -> DocumentCore {
    core.paginate_if_needed();
    core
}

/// 한/글로 잰 시험지 파일의 문단마다 그린 줄.
fn fixture_lines(name: &str) -> Vec<Vec<Spot>> {
    let path = format!("{}/tests/fixtures/carried-float/{name}.hwpx", env!("CARGO_MANIFEST_DIR"));
    let core = settled(DocumentCore::from_bytes(&std::fs::read(path).unwrap()).unwrap());
    painted(&core, core.document.sections[0].paragraphs.len()).0
}
/// 저장 줄이 있는 판과 없는 판 모두 한/글의 자리에 그리고, 본문 아래끝을 넘거나 겹친 줄이 없다.
fn assert_drawn(name: &str, parts: Vec<Part>, tables: &[Spot]) {
    assert_drawn_when(&[true, false], name, parts, tables);
}
fn assert_drawn_when(saved: &[bool], name: &str, parts: Vec<Part>, tables: &[Spot]) {
    use crate::parser::FileFormat::{Hwp, Hwpx};
    let sources = [Hwpx, Hwp].into_iter().flat_map(|source| saved.iter().map(move |stored| (source, *stored)));
    for (source, stored) in sources {
        let core = settled(open_from(source, &parts, stored));
        let (lines, drawn_tables) = painted(&core, parts.len());
        let case = format!("{name}, {source:?}, 저장 줄 {}", if stored { "있음" } else { "없음" });
        let near = |a: &Spot, b: &Spot| a.0 == b.0 && (a.1 - b.1).abs() <= 8;
        let mut all: Vec<Spot> = lines.iter().flatten().copied().collect();
        all.sort_unstable();
        for line in &all {
            assert!(line.1 + LINE <= BODY + 8, "{case}: 본문 아래끝을 넘은 줄 {line:?}");
        }
        for pair in all.windows(2) {
            assert!(pair[0].0 != pair[1].0 || pair[1].1 - pair[0].1 >= LINE - 8, "{case}: 겹친 줄 {pair:?}");
        }
        for (para, part) in parts.iter().enumerate() {
            let (drawn, expected) = (&lines[para], &part.lines);
            let same = drawn.len() == expected.len() && drawn.iter().zip(expected).all(|(a, b)| near(a, b));
            assert!(same, "{case}: 문단 {para}\n 그림 {drawn:?}\n 한/글 {expected:?}");
        }
        assert_eq!(drawn_tables.len(), tables.len(), "{case}: 표 {drawn_tables:?}");
        for (drawn, expected) in drawn_tables.iter().zip(tables) {
            assert!(near(drawn, expected), "{case}: 표 {drawn:?} ↔ 한/글 {expected:?}");
        }
    }
}

/// 다음 쪽 맨 위의 표가 차지한 높이만큼 글이 덜 들어간다 — 빼지 않으면 글이 본문 아래끝을 지나 종이 밖까지 간다.
#[test]
fn text_below_a_carried_table_stops_at_the_body_bottom() {
    for words in [true, false] {
        let mut parts = lead();
        parts.push(table(56_000, words, (0, 39_600)));
        parts.push(text([run(0, 41_580, 12), run(1, 56_000, 5), run(2, 0, 2)].concat()));
        parts.extend(run(2, 3_960, 6).into_iter().map(|line| text(vec![line])));
        assert_drawn("표 56,000", parts, &[(1, 0)]);

        let mut parts = lead();
        parts.push(table(39_200, words, (0, 39_600)));
        parts.push(text([run(0, 41_580, 12), run(1, 39_200, 13), run(2, 0, 13)].concat()));
        parts.push(text(run(2, 25_740, 1)));
        assert_drawn("표 39,200", parts, &[(1, 0)]);
    }
}

/// 표가 쪽을 채워 한 줄도 안 들면 그 쪽에는 글을 두지 않는다. 한 줄이 들면 한 줄만 둔다.
#[test]
fn a_page_filled_by_carried_tables_holds_no_text() {
    let mut parts = lead();
    parts.push(table(64_700, true, (0, 39_600)));
    parts.push(text([run(0, 41_580, 12), run(2, 0, 22)].concat()));
    parts.push(text(run(2, 43_560, 1)));
    assert_drawn("표 64,700", parts, &[(1, 0)]);

    let mut parts = lead();
    parts.push(table(63_800, true, (0, 39_600)));
    parts.push(text([run(0, 41_580, 12), run(1, 63_800, 1), run(2, 0, 21)].concat()));
    parts.push(text(run(2, 41_580, 1)));
    assert_drawn("표 63,800", parts, &[(1, 0)]);
}

/// 앞 간격은 넘어온 표에 묻힌다: 앞 간격까지 더하면 안 드는 자리에서도 줄이 들면 표 바로 아래에 둔다. 쪽 맨 위에서는 앞 간격만큼 내려간다.
#[test]
fn spacing_before_does_not_push_a_line_off_the_page_of_a_carried_table() {
    let lead = || -> Vec<Part> { run(0, 0, 32).into_iter().map(|line| text(vec![line])).collect() };
    let tail = |parts: &mut Vec<Part>, top| parts.extend(run(2, top, 6).into_iter().map(|line| text(vec![line])));

    // u2_heads h3 — 앞 간격 1,000 인 제목 한 줄.
    let mut parts = lead();
    parts.push(table(63_900, true, (0, 63_360)));
    parts.push(spaced(1_000, 0, run(1, 63_900, 1)));
    tail(&mut parts, 0);
    assert_drawn("제목 한 줄", parts, &[(1, 0)]);

    // s1_edge d — 앞 400 · 뒤 600, 여덟 줄.
    let mut parts = lead();
    parts.push(table(64_500, true, (0, 63_360)));
    parts.push(spaced(400, 600, [run(1, 64_500, 1), run(2, 0, 7)].concat()));
    tail(&mut parts, 14_460);
    assert_drawn("여덟 줄", parts, &[(1, 0)]);

    // s1_edge f — 앞 2,500 · 뒤 1,500 인 한 줄 문단 다섯.
    let mut parts = lead();
    parts.push(table(62_162, true, (0, 63_360)));
    parts.extend([(1, 62_162), (2, 2_500), (2, 8_480), (2, 14_460), (2, 20_440)].map(|line| spaced(2_500, 1_500, vec![line])));
    tail(&mut parts, 23_920);
    assert_drawn("큰 앞 간격", parts, &[(1, 0)]);

    // s1_edge n — 그림 64,700 에 앞 400 · 뒤 600, 여덟 줄: 한 줄도 안 든다.
    let mut parts = lead();
    parts.push(picture(64_700, (0, 63_360)));
    parts.push(spaced(400, 600, run(2, 400, 8)));
    tail(&mut parts, 16_840);
    assert_drawn("그림 아래", parts, &[]);
}

/// 저장 줄이 다음 쪽 그림 아래의 자리로 되감기면 그 줄은 이 쪽의 것이 아니다.
#[test]
fn a_line_saved_below_a_carried_picture_belongs_to_the_next_page() {
    let mut parts = lead();
    parts.push(picture(50_000, (0, 39_600)));
    parts.push(text([run(0, 41_580, 12), run(1, 50_000, 7)].concat()));
    parts.push(text(run(1, 63_860, 1)));
    assert_drawn("그림 50,000", parts, &[]);
}

/// 표와 쪽 끝 사이에 다른 문단이 있어도 이어진 줄은 표 바로 아래에 그린다 — 문단 첫 줄의 저장 자리는 앞 쪽의 것이다.
#[test]
fn lines_of_a_later_paragraph_continue_right_below_the_carried_table() {
    let mut parts = lead();
    parts.push(table(39_200, true, (0, 39_600)));
    parts.extend(run(0, 41_580, 9).into_iter().map(|line| text(vec![line])));
    parts.push(text([run(0, 59_400, 3), run(1, 39_200, 2)].concat()));
    parts.push(text(run(1, 43_160, 2)));
    assert_drawn("표와 쪽 끝 사이 문단", parts, &[(1, 0)]);

    // w3_mix 30 — 앞 300 · 뒤 300 인 앵커, 앞 400 · 뒤 600 인 여섯 줄. 앵커의 뒤 간격은 앵커 쪽의 것이라 표 아래에는 없다(종전 60,603).
    let mut parts: Vec<Part> = run(0, 0, 31).into_iter().map(|line| text(vec![line])).collect();
    parts.push(Part { spacing: (300, 300), ..table(60_303, true, (0, 61_680)) });
    parts.push(spaced(400, 600, [run(0, 64_360, 1), run(1, 60_303, 3), run(2, 0, 2)].concat()));
    parts.push(spaced(400, 600, run(2, 4_960, 3)));
    parts.extend(run(2, 11_500, 5).into_iter().map(|line| text(vec![line])));
    assert_drawn("앵커의 뒤 간격", parts, &[(1, 0)]);
}

/// 앵커와 떨어져 있는 문단이 넘어온 그림 바로 아래에서 시작한다. 앞 쪽의 글이 본문 끝에 걸쳐 끝나 앞 간격 몫을 미리 덜지 못한 꼴이다 — 쪽 나눔이 앞 간격을
/// 0 으로 정해도 그리기가 제 셈으로 문단 위를 앞 간격만큼 올려 글이 그림 위에 겹쳤다(63,162).
#[test]
fn a_heading_starts_right_below_a_carried_picture_far_from_its_anchor() {
    // z2_far pa900c1100sb1000d500 — 그림 앵커의 뒤 간격 900, 글 여덟 줄, 앞 간격 1,000 인 제목.
    for object in [picture, |height, line| table(height, true, line)] {
        let mut parts: Vec<Part> = run(0, 0, 24).into_iter().map(|line| text(vec![line])).collect();
        parts.push(Part { spacing: (0, 900), ..object(64_162, (0, 47_520)) });
        parts.extend(run(0, 50_400, 8).into_iter().map(|line| text(vec![line])));
        parts.push(spaced(1_000, 0, run(1, 64_162, 1)));
        parts.extend(run(2, 0, 4).into_iter().map(|line| text(vec![line])));
        let tables = if matches!(parts[24].kind, Kind::Table { .. }) { vec![(1, 0)] } else { Vec::new() };
        assert_drawn("앵커와 떨어진 제목", parts, &tables);
    }
}

/// 여러 줄 문단도 앞 간격이 개체 띠에 묻힌다 — 앞 간격을 더해 셈하면 마지막 줄이 다음 쪽으로 가고 뒤 글이 한 줄씩 밀린다.
#[test]
fn every_line_that_fits_below_the_carried_object_stays_with_it() {
    // a1_far pn2k2·tn2k2 sb1000d500a300 — 앵커의 뒤 간격 300, 글 여덟 줄, 앞 간격 1,000 인 두 줄 문단.
    for object in [picture, |height, line| table(height, true, line)] {
        let mut parts: Vec<Part> = run(0, 0, 24).into_iter().map(|line| text(vec![line])).collect();
        parts.push(Part { spacing: (0, 300), ..object(62_182, (0, 47_520)) });
        parts.extend(run(0, 49_800, 8).into_iter().map(|line| text(vec![line])));
        parts.push(spaced(1_000, 0, run(1, 62_182, 2)));
        parts.extend(run(2, 0, 4).into_iter().map(|line| text(vec![line])));
        let tables = if matches!(parts[24].kind, Kind::Table { .. }) { vec![(1, 0)] } else { Vec::new() };
        assert_drawn("두 줄 문단", parts, &tables);
    }
}

/// 넘어온 개체 아래에 줄 높이보다 꼭 1HU 더 남으면 그 줄은 그 쪽에 둔다. 저장 줄이 없는 문서에서 그 1HU 를 두 번 빼면 다음 쪽으로 간다.
#[test]
fn a_line_with_one_unit_to_spare_stays_below_the_carried_object() {
    let lead = || -> Vec<Part> { run(0, 0, 32).into_iter().map(|line| text(vec![line])).collect() };
    // x1_one tsb0d1 · psb0d1.
    let parts = below(lead(), table(64_661, true, (0, 63_360)), text(run(1, 64_661, 1)), 0);
    assert_drawn("표 64,661", parts, &[(1, 0)]);
    let parts = below(lead(), picture(64_661, (0, 63_360)), text(run(1, 64_661, 1)), 0);
    assert_drawn("그림 64,661", parts, &[]);
}

/// 앞 쪽 끝 줄의 각주는 넘어온 개체 아래에 드는 줄까지만 싣고 나머지는 그다음 쪽으로 간다. 통째로 등록하면 각주가 개체에 겹치고, 개체 아래에 들 본문 줄이
/// 그 쪽을 건너뛴다.
#[test]
fn a_note_takes_only_the_room_left_below_the_carried_object() {
    // q1_note tsb400d300 · a2_note tn3r2300·tn3r3700(sb 400, 줄 간격 100%). 쪽마다 잡은 각주 자리: 0·0·2,517 / 0·0·6,477 / 0·2,517·4,497.
    let last = |lines: i32| -> Vec<Spot> { (0..lines).map(|line| (2, line * LINE)).collect() };
    for (top, rows, kept, notes, expected) in [
        (64_362, 1, 1, 1, vec![vec![], vec![], vec![0..1]]),
        (63_462, 2, 2, 3, vec![vec![], vec![], vec![0..3]]),
        (62_062, 1, 4, 3, vec![vec![], vec![0..1], vec![1..3]]),
    ] {
        for object in [picture, |height, line| table(height, true, line)] {
            let lead: Vec<Part> = run(0, 0, 31).into_iter().map(|line| text(vec![line])).collect();
            let on_page = (0..rows).map(|line| (1, top + line * LINE));
            let lines = [(0, 63_760)].into_iter().chain(on_page).chain(last(kept)).collect();
            let object = object(top as u32, (0, 61_380));
            let tables = if matches!(object.kind, Kind::Table { .. }) { vec![(1, 0)] } else { Vec::new() };
            let parts = below(lead, object, Part { note: notes, pitch: LINE, ..spaced(400, 0, lines) }, kept * LINE);
            let core = open(&parts, true);
            let on = |page: &crate::renderer::pagination::PageContent| {
                page.footnotes.iter().map(|note| note.fragment.map_or(0..notes, |f| f.start_line..f.end_line)).collect::<Vec<_>>()
            };
            let shown: Vec<_> = core.pagination[0].pages.iter().map(on).collect();
            assert_eq!(shown, expected, "{top}");
            assert_drawn_when(&[true], "각주 든 문단", parts, &tables);
        }
    }
}

/// 그림 아래에 한 줄만 드는 각주 든 문단. 첫 줄이 앵커 쪽의 본문 아래끝을 넘어 남거나 각주가 그림 쪽 자리를 먼저 차지하면 나머지 줄과 뒤 글이 한 줄씩 어긋난다.
#[test]
fn a_noted_line_below_the_carried_picture_leaves_the_other_lines_where_hangul_puts_them() {
    // w2_mix 0 — 줄 간격 130%, 앞 간격 200, 여섯 줄, 그림 64,461.
    let mut parts: Vec<Part> = run(0, 0, 32).into_iter().map(|line| text(vec![line])).collect();
    parts.push(picture(64_461, (0, 63_360)));
    let lines: Vec<Spot> = [(1, 64_461)].into_iter().chain((0..5).map(|line| (2, line * 1_432))).collect();
    parts.push(Part { note: 1, pitch: 1_432, ..spaced(200, 0, lines) });
    assert_drawn("각주 든 첫 줄", parts, &[]);
}

/// 넘어온 개체 아래에 저장된 문단은 앵커 쪽의 꼬리가 아니다 — 붙들면 문단이 본문 아래로, 길면 종이 밖으로 나간다.
#[test]
fn a_paragraph_saved_below_a_carried_object_is_not_kept_on_the_anchor_page() {
    let lead = |rows| -> Vec<Part> { run(0, 0, rows).into_iter().map(|line| text(vec![line])).collect() };
    for object in [picture, |height, line| table(height, true, line)] {
        // g1_tail n1d1·n6d1, g8_long n30.
        for (height, rows) in [(64_661, 1), (54_761, 6), (7_241, 30)] {
            let parts = below(lead(32), object(height as u32, (0, 63_360)), text(run(1, height, rows)), 0);
            let tables = if matches!(parts[32].kind, Kind::Table { .. }) { vec![(1, 0)] } else { Vec::new() };
            assert_drawn("통째", parts, &tables);
        }
        // g9_last s63800n2·s64470n2 — 끝 줄만 개체 아래.
        for height in [63_800, 64_470] {
            let lines = vec![(0, 63_360), (1, height)];
            let parts = below(lead(31), object(height as u32, (0, 61_380)), text(lines), 0);
            let tables = if matches!(parts[31].kind, Kind::Table { .. }) { vec![(1, 0)] } else { Vec::new() };
            assert_drawn("끝 줄만", parts, &tables);
        }
    }
}

/// 같은 문단의 줄이 넘어온 개체 아래로 뛰어 저장됐으면 그 줄은 앵커 쪽의 것이 아니다.
#[test]
fn a_line_that_jumps_below_the_carried_object_leaves_the_anchor_page() {
    for object in [picture, |height, line| table(height, true, line)] {
        // g2_jump s64470n3·s64661n5.
        for (height, rest) in [(64_470, 1), (64_661, 3)] {
            let lead: Vec<Part> = run(0, 0, 31).into_iter().map(|line| text(vec![line])).collect();
            let lines = [vec![(0, 63_360), (1, height)], run(2, 0, rest)].concat();
            let parts = below(lead, object(height as u32, (0, 61_380)), text(lines), rest * STEP);
            let tables = if matches!(parts[31].kind, Kind::Table { .. }) { vec![(1, 0)] } else { Vec::new() };
            assert_drawn("뛴 줄", parts, &tables);
        }
    }
    // c1_note2 tr1400앞4n1@1 — 앞 문단의 네 줄 각주로 좁아진 앵커 쪽, 앞 간격 400 · 줄 간격 160% · 첫 줄에 한 줄 각주인 열 줄 문단.
    let mut parts: Vec<Part> = run(0, 0, 26).into_iter().map(|line| text(vec![line])).collect();
    parts.push(Part { note: 4, ..text(vec![(0, 51_480)]) });
    let lines = [(0, 55_840), (1, 64_362)].into_iter().chain((0..8).map(|line| (2, line * 1_760))).collect();
    let parts = below(parts, table(64_362, true, (0, 53_460)), Part { note: 1, pitch: 1_760, ..spaced(400, 0, lines) }, 14_080);
    assert_drawn_when(&[true], "각주 든 뛴 줄", parts, &[(1, 0)]);
}

/// 앞 글에 Enter 를 쳐 줄 자리가 함께 밀려도, 넘어온 개체 아래에 한 줄만 들면 남은 줄은 다음 쪽 맨 위로 간다. 옛 걸음(63,360 다음 63,800)을 쪽 안의 줄 간격으로 믿으면 둘째·셋째 줄이
/// 440 만 떨어져 겹쳐 그려지고 그대로 저장된다. 한/글 2022 가 같은 손질을 새로 지은 문서에서 뒤 문단은 넷째 쪽에 있다(`g9_last` 3).
#[test]
fn lines_that_crossed_a_page_do_not_pile_up_after_an_enter_above() {
    let lead: Vec<Part> = run(0, 0, 30).into_iter().map(|line| text(vec![line])).collect();
    let lines = vec![(0, 61_380), (0, 63_360), (1, 63_800)];
    let parts = below(lead, table(63_800, true, (0, 59_400)), text(lines), 0);
    let mut core = settled(open(&parts, true));
    core.split_paragraph_native(0, 1, 0, None).unwrap();
    core.paginate_if_needed();
    let saved = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
    for (what, core) in [("화면", core), ("다시 연 것", settled(saved))] {
        let (lines, _) = painted(&core, parts.len() + 1);
        let near = |own: &[Spot], wanted: &[Spot]| own.len() == wanted.len() && own.iter().zip(wanted).all(|(a, b)| a.0 == b.0 && (a.1 - b.1).abs() <= 8);
        assert!(near(&lines[32], &[(0, 63_360), (1, 63_800), (2, 0)]), "{what} {:?}", lines[32]);
        assert!(near(&lines[33], &[(2, STEP)]), "{what} {:?}", lines[33]);
    }
}

/// 넘어온 개체 아래에서 끊기는 외톨이줄 보호 문단은 다음 쪽에 한 줄만 남기지 않는다. 첫 조각이 두 줄이면 당기지 않는다.
#[test]
fn a_protected_paragraph_below_a_carried_object_leaves_two_lines_for_the_next_page() {
    let lead = |rows| -> Vec<Part> { run(0, 0, rows).into_iter().map(|line| text(vec![line])).collect() };
    for object in [picture, |height, line| table(height, true, line)] {
        // d1_wo h60562 sb1300·sb600, g3_widow sb0 n4세줄·n4한줄, g5_three sb0 n3두줄: (개체, 앞 간격, 개체 아래 줄, 그다음 쪽 줄).
        for (height, before, here, rest) in [(60_562, 1_300, 2, 2), (60_562, 600, 2, 2), (60_562, 0, 2, 2), (64_000, 0, 1, 3), (62_562, 0, 2, 1)] {
            let lines = [run(1, height, here), run(2, 0, rest)].concat();
            let part = Part { widow: true, ..spaced(before, 0, lines) };
            let parts = below(lead(32), object(height as u32, (0, 63_360)), part, rest * STEP);
            let tables = if matches!(parts[32].kind, Kind::Table { .. }) { vec![(1, 0)] } else { Vec::new() };
            assert_drawn(&format!("보호 문단 {height}·{before}"), parts, &tables);
        }
        // g3_widow n6두줄뒤 — 앵커 쪽 두 줄, 개체 아래 두 줄(셋이 들지만), 그다음 쪽 두 줄.
        let lines = [run(0, 61_380, 2), run(1, 60_562, 2), run(2, 0, 2)].concat();
        let parts = below(lead(30), object(60_562, (0, 59_400)), Part { widow: true, ..text(lines) }, 2 * STEP);
        let tables = if matches!(parts[30].kind, Kind::Table { .. }) { vec![(1, 0)] } else { Vec::new() };
        assert_drawn("이어진 보호 문단", parts, &tables);
    }
}

/// 그림과 표가 한 쪽 맨 위에 겹쳐 놓이면 글은 뒤에 그린 표 아래에서 이어진다 — 더 큰 그림까지 빼고 줄을 세면 한/글이 스물네 줄을 두는 쪽을 열여덟 줄에서 끊는다.
#[test]
fn text_below_a_picture_and_a_table_on_one_page_top_is_not_cut_short() {
    let lines = fixture_lines("picture-over-table");
    let below = lines[28].iter().filter(|spot| spot.0 == lines[28][0].0 + 1).count();
    assert_eq!((lines[28].len(), below), (25, 24), "{:?}", lines[28]);
    assert_eq!(lines[29][0].0, lines[28][0].0 + 2, "다음 문단은 그다음 쪽에서 시작한다");
}

/// 앞 쪽 끝에서 넘어온 그림 아래까지 이어져 그 쪽을 꽉 채운 문단은 두 쪽에 나눠 그린다. 두 쪽의 저장 줄을 한 상자로 묶으면 쪽 예산이 그만큼 부풀어 문단이 통째로
/// 앞 쪽에 놓인다.
#[test]
fn a_paragraph_that_fills_the_page_below_a_carried_picture_is_split_between_the_pages() {
    let lead = |rows| -> Vec<Part> { run(0, 0, rows).into_iter().map(|line| text(vec![line])).collect() };
    // z5_owner a-pic·e-pic-one, 반례 d-pic-short(그림 아래가 한 줄 비어 뒤 문단이 그 쪽에 든다)·c-table.
    let parts = below(lead(26), picture(30_000, (0, 51_480)), text([run(0, 53_460, 6), run(1, 30_000, 18)].concat()), 0);
    assert_drawn("a-pic", parts, &[]);
    let parts = below(lead(31), picture(30_000, (0, 61_380)), text([run(0, 63_360, 1), run(1, 30_000, 18)].concat()), 0);
    assert_drawn("e-pic-one", parts, &[]);
    let mut parts = lead(26);
    parts.extend([picture(30_000, (0, 51_480)), text([run(0, 53_460, 6), run(1, 30_000, 17)].concat()), text(run(1, 63_660, 1))]);
    parts.extend(run(2, 0, 6).into_iter().map(|line| text(vec![line])));
    assert_drawn("d-pic-short", parts, &[]);
    let parts = below(lead(26), table(56_000, true, (0, 51_480)), text([run(0, 53_460, 6), run(1, 56_000, 5)].concat()), 0);
    assert_drawn("c-table", parts, &[(1, 0)]);
}

/// 저장 줄이 없는 문서에서 엔진이 지은 줄의 누적 좌표는 저장된 자리가 아니다 — 앞 표를 선언 높이로 센 그 자리를 믿으면 안 드는 글자처럼 표가 본문 아래로 넘친다.
#[test]
fn an_inline_table_below_a_table_grown_past_its_declared_height_moves_to_the_next_page() {
    // z6_grown(저장 줄 없음): 글자처럼 표(그림) 다음 문단의 자리. 표가 다음 쪽 맨 위면 6,880, 이 쪽에 들면(b-para-21) 0.
    let lines = fixture_lines("grown-table-above-inline");
    for (case, start, after, expected) in [
        ("a-page-21", 83, 107, 6_880),
        ("a-page-22", 168, 193, 6_880),
        ("b-para-22", 197, 222, 6_880),
        ("b-para-21", 111, 135, 0),
        ("c-tac-22", 226, 252, 6_880),
        ("d-pic-21", 256, 280, 6_880),
    ] {
        let (page, top) = lines[after][0];
        assert!(page == lines[start][0].0 + 1 && (top - expected).abs() <= 8, "{case}: 그림 {:?} ↔ 한/글 (다음 쪽, {expected})", (page, top));
    }
}

/// 띠 뒤 첫 문단이 한/글과 같은 쪽의 띠 아래에서 시작하고, 그다음 문단의 줄도 같은 자리인가. 사례 = (이름, 첫 문단, 띠의 첫 문단, 띠 뒤 첫 문단, 그 쪽, 다음 문단의 줄).
/// 쪽은 사례의 첫 문단에서 센다. 자리는 띠 뒤 첫 문단과 같은 쪽이면 그 줄에서, 다음 쪽이면 쪽 위에서 잰다.
fn assert_text_after_bands(fixture: &str, cases: &[(&str, usize, usize, usize, usize, &[Spot])]) {
    let lines = fixture_lines(fixture);
    for (case, start, band, after, page, next) in cases {
        let first = lines[*start][0].0;
        let (at, top) = lines[*after][0];
        assert_eq!(at - first, *page, "{case}: 띠 뒤 첫 문단의 쪽");
        let band_end = lines[*band..*after].iter().flatten().filter(|line| line.0 == at).map(|line| line.1 + LINE).max();
        match band_end {
            Some(end) => assert!(top >= end && top + LINE <= BODY, "{case}: 띠 뒤 첫 줄 {top} — 띠의 글 끝 {end}, 본문 끝 {BODY}"),
            None => assert!(top.abs() <= 8, "{case}: 다음 쪽의 첫 줄 {top}"),
        }
        let shown: Vec<Spot> = lines[after + 1].iter().map(|line| (line.0 - first, if line.0 == at { line.1 - top } else { line.1 })).collect();
        let same = shown.len() == next.len() && shown.iter().zip(*next).all(|(a, b)| a.0 == b.0 && (a.1 - b.1).abs() <= 8);
        assert!(same, "{case}: 그림 {shown:?} ↔ 한/글 {next:?}");
    }
}

/// 다음 단에서 놓으려고 기다리는 개체는 뒤 글이 짧아 단을 안 넘겼어도 그 띠의 다음 단에 놓인다. 남긴 채 한 단이 되면 쪽 넘김이 저를 끝없이 되불러 문서를 못 열었다.
#[test]
fn an_object_waiting_for_the_next_column_is_placed_before_its_band_ends() {
    let page_top: [Spot; 3] = [(1, 0), (1, STEP), (1, 2 * STEP)];
    assert_text_after_bands("band-short-text-saved", &[
        ("10", 1, 10, 26, 0, &page_top),
        ("15", 32, 41, 51, 0, &[(0, STEP), (0, 2 * STEP), (1, 0)]),
        ("37", 57, 71, 81, 1, &[(1, STEP), (1, 2 * STEP), (1, 3 * STEP)]),
        ("38", 87, 101, 111, 0, &page_top),
    ]);
}

/// 띠 아래에서 안 들어 다음 쪽으로 넘어간 표는 그 쪽 맨 위에 통째로 놓인다. 앞 쪽 띠의 위끝을 뺀 예산으로 나누면 다음 쪽에 한 행만 두고 나머지를 그다음 쪽으로 보낸다.
#[test]
fn a_table_moved_from_below_a_band_uses_the_whole_next_page() {
    let lines = fixture_lines("band-then-table-saved");
    // 표(네 행 8,000)의 문단은 첫 문단 다음 열아홉째, 그 뒤 문단은 스무째.
    for (case, start) in [("9", 1), ("11", 27)] {
        let first = lines[start][0].0;
        for line in 0..4 {
            let (page, top) = lines[start + 20 + line][0];
            let expected = 8_000 + line as i32 * STEP;
            assert!(page == first + 1 && (top - expected).abs() <= 8, "{case}: 표 뒤 {line}째 문단 {:?} ↔ 한/글 (다음 쪽, {expected})", (page, top));
        }
    }
}
