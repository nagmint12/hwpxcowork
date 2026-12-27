//! 새 길 표의 칸 안 각주(9b). 기대값은 한/글 2022 `q13_notes`·`q17_notes2`와 `n01_notes`·`n02_anchor` 의 규칙이다: 표는 제 칸의 각주로 밀리지도
//! 줄지도 않고, 각주는 **앵커 줄이 놓인 쪽부터** 그 줄과 표 조각 아래 남은 자리만큼 줄 단위로 놓이고, 나머지는 다음 쪽 각주 영역으로 간다. 이어지는 조각은 넘어온
//! 각주가 있어도 단 전체를 받는다.
use super::*;
use crate::model::footnote::Footnote;
use crate::renderer::pagination::{PageItem, PlacedPiece};
use crate::renderer::render_tree::{RenderNode, RenderNodeType};

/// `at` 번째 문단에 `rows`×2 표가 있고, 그 칸(`(칸, 각주 줄 수)`)에 각주가 든 문서. `float` 이면 쪽에서 나뉘는 자리차지 표다.
fn noted(at: usize, rows: u16, float: bool, notes: &[(usize, usize)]) -> DocumentCore {
    noted_tall(at, rows, 0, float, notes)
}
/// 같은 문서에서 행마다 적어도 `height`(0 이면 만든 그대로). 높은 행은 쪽 끝에 각주가 들 자리를 남긴다.
fn noted_tall(at: usize, rows: u16, height: u32, float: bool, notes: &[(usize, usize)]) -> DocumentCore {
    let mut core = with_inline_table(at, rows);
    let line = {
        let mut line = Paragraph { controls: Vec::new(), ..core.document.sections[0].paragraphs[0].clone() };
        line.insert_text_at(0, "각주");
        line.line_segs.clear();
        line
    };
    let paragraphs = &mut core.document.sections[0].paragraphs;
    let after = Paragraph { controls: Vec::new(), ..paragraphs[0].clone() };
    paragraphs.extend(std::iter::repeat_n(after, 60));
    let table = inline_tables(paragraphs).next().unwrap();
    if height > 0 {
        table.cells.iter_mut().for_each(|cell| cell.height = height);
        table.common.height = height * u32::from(rows);
    }
    for (number, (cell, lines)) in notes.iter().enumerate() {
        let host = &mut table.cells[*cell].paragraphs[0];
        let note = Footnote { number: number as u16 + 1, paragraphs: vec![line.clone(); *lines], ..Default::default() };
        host.controls.push(Control::Footnote(Box::new(note)));
        host.char_count += 8;
    }
    if float {
        table.common.treat_as_char = false;
        table.common.text_wrap = crate::model::shape::TextWrap::TopAndBottom;
        table.common.vert_rel_to = crate::model::shape::VertRelTo::Para;
        (table.common.flow_with_text, table.common.allow_overlap) = (true, false);
        // 높은 행은 행 사이에서만 나눈다(HWPX `TABLE`). 셀 단위 나눔은 빈 행도 쪽 끝까지 채워 자리가 남지 않는다.
        use crate::model::table::TablePageBreak::{CellBreak, RowBreak};
        table.page_break = if height > 0 { CellBreak } else { RowBreak };
    }
    core.recompose_section(0);
    core.paginate();
    core
}
/// 쪽마다 그려진 본문 표의 아래끝과 각주 글의 위끝.
fn painted(core: &DocumentCore) -> Vec<(Option<f64>, Option<f64>)> {
    fn find(node: &RenderNode, table: &mut Option<f64>, notes: &mut Option<f64>) {
        match node.node_type {
            RenderNodeType::Table(_) => *table = Some(node.bbox.y + node.bbox.height),
            RenderNodeType::FootnoteArea => {
                let top = node.children.iter().map(|child| child.bbox.y).fold(f64::INFINITY, f64::min);
                *notes = top.is_finite().then_some(top);
            }
            _ => node.children.iter().for_each(|child| find(child, table, notes)),
        }
    }
    let page = |page| {
        let (mut table, mut notes) = (None, None);
        find(&core.build_page_render_tree(page).unwrap().root, &mut table, &mut notes);
        (table, notes)
    };
    (0..core.page_count()).map(page).collect()
}
/// 각주 줄이 번호와 줄 차례대로 빠짐없이 한 번씩 놓였는지 보고, 놓인 (쪽, 번호, 줄 수)를 돌려준다.
fn placed_notes(core: &DocumentCore, notes: &[(usize, usize)], name: &str) -> Vec<(usize, usize, usize)> {
    let mut out = Vec::new();
    let mut next = (0, 0);
    for (page, content) in core.pagination[0].pages.iter().enumerate() {
        for note in &content.footnotes {
            let all = notes[next.0].1;
            let (start, end) = note.fragment.map_or((0, all), |f| (f.start_line, f.end_line));
            assert_eq!((usize::from(note.number), start), (next.0 + 1, next.1), "{name}");
            assert!(start < end && end <= all, "{name}");
            out.push((page, next.0 + 1, end - start));
            next = if end == all { (next.0 + 1, 0) } else { (next.0, end) };
        }
    }
    assert_eq!(next, (notes.len(), 0), "{name}: 놓이지 않은 각주가 있다");
    out
}
fn pieces(core: &DocumentCore) -> Vec<(usize, std::sync::Arc<PlacedPiece>)> {
    let pages = core.pagination[0].pages.iter().enumerate();
    let columns = pages.flat_map(|(page, content)| content.column_contents.iter().map(move |column| (page, column)));
    columns.flat_map(|(page, column)| column.placement_records.values().filter_map(move |r| Some((page, r.piece.clone()?)))).collect()
}

#[test]
fn notes_of_a_new_table_take_only_the_room_left_below_it() {
    reset_tallies();
    let (mut whole, mut cut) = (0, 0);
    for at in 20..70 {
        let notes = [(0, 10)];
        let core = noted(at, 1, false, &notes);
        let name = format!("{at}");
        let pages = painted(&core);
        assert_eq!(assert_joined(&core, &name), 1);
        let page = pages.iter().position(|(table, _)| table.is_some()).unwrap();
        // 표는 제 칸의 각주 때문에 다른 쪽으로 가지 않는다.
        assert_eq!(painted(&noted(at, 1, false, &[])).iter().position(|(table, _)| table.is_some()), Some(page), "{name}");
        let (bottom, top) = pages[page];
        assert!(top.is_none_or(|top| top >= bottom.unwrap() - 0.5), "{name}: 표 아래끝 {bottom:?}, 각주 {top:?}");
        let placed = placed_notes(&core, &notes, &name);
        assert!(placed[0].0 == page || placed[0].0 == page + 1, "{name}: {placed:?}");
        if placed.len() > 1 { cut += 1 } else { whole += 1 }
    }
    assert!(whole > 0 && cut > 0, "통째 {whole}, 나뉨 {cut}");
    reset_tallies();
}

/// 여러 쪽에 나뉘는 표: 조각은 각주가 없을 때와 같고, 각주는 조각 아래 남은 자리에 차례대로 이어진다. 부호가 뒤 조각에 있어도 첫 조각의 쪽부터다.
#[test]
fn notes_of_a_split_table_never_shrink_its_pieces() {
    reset_tallies();
    let (mut first_page, mut later, mut cut) = (0, 0, 0);
    let low = [&[(0, 3)][..], &[(150, 3)], &[(0, 3), (150, 3)], &[(3, 25), (90, 2)]].map(|notes| (80, 0, notes));
    // 둘째 조각의 행에만 각주가 있는 표도(`q17` b).
    let tall = [&[(0, 3)][..], &[(17, 3)], &[(4, 3), (8, 3)], &[(3, 25), (12, 2)]].map(|notes| (10, 9_000, notes));
    for at in 5..60 {
        for (rows, height, notes) in low.into_iter().chain(tall) {
            let name = format!("{at} {rows}행 {height} {notes:?}");
            let core = noted_tall(at, rows, height, true, notes);
            let pages = painted(&core);
            assert_eq!(assert_joined(&core, &name), 1);
            let (own, bare) = (pieces(&core), pieces(&noted_tall(at, rows, height, true, &[])));
            assert!(own.len() >= 2, "{name}");
            let shape = |all: &[(usize, std::sync::Arc<PlacedPiece>)]| {
                all.iter().map(|(page, p)| (*page, p.budget, p.frame, p.record.piece.h, p.record.piece.rows.len())).collect::<Vec<_>>()
            };
            assert_eq!(shape(&own), shape(&bare), "{name}");
            for (page, (table, top)) in pages.into_iter().enumerate() {
                if let (Some(bottom), Some(top)) = (table, top) {
                    assert!(top >= bottom - 0.5, "{name}: {}쪽 표 아래끝 {bottom}, 각주 {top}", page + 1);
                }
            }
            let placed = placed_notes(&core, notes, &name);
            // 표만 다음 쪽으로 넘긴 앵커 줄은 앞 쪽에 남고 각주는 그 줄부터다.
            assert!(placed[0].0 + 1 >= own[0].0, "{name}");
            if placed[0].0 <= own[0].0 { first_page += 1 } else { later += 1 }
            cut += usize::from(placed.len() > notes.len());
        }
    }
    assert!(first_page > 0 && later > 0 && cut > 0, "첫 조각 쪽 {first_page}, 뒤 쪽 {later}, 나뉨 {cut}");
    reset_tallies();
}

/// 각주의 주인은 앵커 줄이다. 글이 든 줄은 나뉜 표에 밀려 뒤 쪽으로 가고(`n02_anchor` a·g), 표만 다음 쪽으로 넘긴 줄은 앞 쪽에 남는다(d·e). 각주는 늘 그 줄의 쪽부터다.
#[test]
fn notes_start_on_the_page_of_the_line_that_holds_the_table() {
    reset_tallies();
    let notes = [(0, 3)];
    let (mut behind, mut ahead, mut there) = (0, 0, 0);
    for at in 5..60 {
        for (text, rows, height) in [("앵커 글", 10, 9_000), ("앵커 글", 3, 15_000), ("", 3, 15_000)] {
            let name = format!("{at} {text:?} {rows}행 {height}");
            let mut core = noted_tall(at, rows, height, true, &notes);
            let host = core.document.sections[0].paragraphs.iter().position(has_table).unwrap();
            if !text.is_empty() {
                core.insert_text_native(0, host, 0, text).unwrap();
                core.paginate_if_needed();
            }
            let line = core.pagination[0].pages.iter().position(|page| {
                let mut items = page.column_contents.iter().flat_map(|column| &column.items);
                items.any(|item| matches!(item, PageItem::FullParagraph { para_index } | PageItem::PartialParagraph { para_index, .. } if *para_index == host))
            });
            let table = pieces(&core)[0].0;
            // 표 위끝에 폭 0 으로 남는 빈 앵커 줄은 쪽 항목이 없다 — 표 첫 조각의 쪽이다.
            let line = line.unwrap_or(table);
            let placed = placed_notes(&core, &notes, &name);
            let pages = painted(&core);
            assert!(placed[0].0 >= line, "{name}: 줄 {line}, 각주 {placed:?}");
            // 줄의 쪽을 건너뛰면 그 사이 쪽은 표가 다 채워 각주 한 줄(구분선 몫과 함께 2,517HU)도 못 드는 쪽이다.
            for page in line + 1..placed[0].0 {
                let body = &core.pagination[0].pages[page].layout.body_area;
                let bottom = pages[page].0.expect("표 없는 쪽을 건너뛰었다");
                assert!(bottom + 2_517.0 / 75.0 > body.y + body.height, "{name}: {}쪽에 자리가 있다", page + 1);
            }
            behind += usize::from(line > table);
            ahead += usize::from(line < table);
            there += usize::from(placed[0].0 == line && line != table);
            for (page, (table, top)) in pages.into_iter().enumerate() {
                assert!(top.zip(table).is_none_or(|(top, bottom)| top >= bottom - 0.5), "{name}: {}쪽", page + 1);
            }
        }
    }
    assert!(behind > 0 && ahead > 0 && there > 0, "줄이 뒤 {behind}, 줄이 앞 {ahead}, 그 줄의 쪽에 놓임 {there}");
    reset_tallies();
}

/// 표를 단 문단의 글에 달린 각주도 앵커 줄의 것이다: 칸 각주와 부호 차례대로 놓이고, 글줄만이 아니라 표 조각도 피한다(공개 간장 문서 90·94쪽은 각주가 표를 덮었다).
#[test]
fn a_note_in_the_text_beside_a_table_keeps_below_its_piece() {
    reset_tallies();
    let notes = [(0, 3), (usize::MAX, 4)];
    let mut same_page = 0;
    for at in 5..60 {
        for (rows, height, v_off) in [(80, 0, 2_000), (10, 9_000, 2_000), (10, 9_000, 0)] {
            let name = format!("{at} {rows}행 {height} 오프셋 {v_off}");
            let mut core = noted_tall(at, rows, height, true, &notes[..1]);
            let paragraphs = &mut core.document.sections[0].paragraphs;
            let line = Paragraph { char_count: 1, ..Default::default() };
            let line = { let mut line = Paragraph { char_shapes: paragraphs[0].char_shapes.clone(), ..line }; line.insert_text_at(0, "본문 각주"); line };
            let host = paragraphs.iter().position(has_table).unwrap();
            paragraphs[host].insert_text_at(0, "앵커 글");
            for control in &mut paragraphs[host].controls {
                if let Control::Table(table) = control {
                    table.common.vertical_offset = v_off;
                }
            }
            let note = Footnote { number: 2, paragraphs: vec![line; notes[1].1], ..Default::default() };
            paragraphs[host].controls.push(Control::Footnote(Box::new(note)));
            paragraphs[host].char_count += 8;
            core.recompose_section(0);
            core.paginate();
            let pages = painted(&core);
            let placed = placed_notes(&core, &notes, &name);
            for (page, (table, top)) in pages.into_iter().enumerate() {
                assert!(top.zip(table).is_none_or(|(top, bottom)| top >= bottom - 0.5), "{name}: {}쪽 {table:?} {top:?}", page + 1);
            }
            let first = pieces(&core)[0].0;
            same_page += usize::from(placed.iter().any(|note| note.0 == first && note.1 == 2));
        }
    }
    assert!(same_page > 0);
    reset_tallies();
}

/// 글과 한 줄에 놓인 글자처럼 표의 각주도 사라지지 않는다. 표 혼자인 문단의 각주는 두 번 놓이지 않는다.
#[test]
fn notes_of_a_table_inside_a_text_line_are_not_lost() {
    reset_tallies();
    let notes = [(0, 3)];
    for (before, after) in [("", ""), ("앞 글 ", " 뒤 글"), ("앞 글 ", " 뒤 글이 길어 다음 줄로 이어지는 문단 가나다라마바사 아자차카타파하 가나다라마바사 아자차카타파하")] {
        let name = format!("{before:?} {after:?}");
        let mut core = noted(12, 3, false, &notes);
        let paragraphs = &mut core.document.sections[0].paragraphs;
        let host = paragraphs.iter().position(has_table).unwrap();
        // 글과 한 줄에 서는 좁은 표(한/글 2022 `n02_anchor` l). 표의 부호가 글 **가운데**에 있어야 줄 고리가 문단을 통째로 놓는다.
        for table in inline_tables(paragraphs) {
            table.cells.iter_mut().for_each(|cell| cell.width = 5_000);
            table.common.width = 10_000;
        }
        if !before.is_empty() {
            let own = &mut paragraphs[host];
            own.controls.retain(|c| matches!(c, Control::Table(_)));
            let (ahead, all) = (before.chars().count() as u32, (before.chars().count() + after.chars().count()) as u32);
            own.text = format!("{before}{after}");
            own.char_offsets = (0..all).map(|at| if at < ahead { at } else { at + 8 }).collect();
            own.char_count = all + 9;
            own.line_segs.clear();
            assert_eq!(own.control_text_positions(), [ahead as usize], "{name}");
        }
        // 저장 줄이 없는 파일로 연 문서에서 사라졌다.
        let mut core = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
        core.paginate_if_needed();
        let table = core.document.sections[0].paragraphs[host].controls.iter().position(|c| matches!(c, Control::Table(_))).unwrap();
        assert_eq!(core.document.sections[0].paragraphs[host].control_text_positions()[table], before.chars().count(), "{name}");
        let placed = placed_notes(&core, &notes, &name);
        let line = core.pagination[0].pages.iter().position(|page| {
            page.column_contents.iter().flat_map(|column| &column.items).any(|item| item.para_index() == host)
        });
        assert_eq!(Some(placed[0].0), line, "{name}: {placed:?}");
    }
    reset_tallies();
}

/// 본문이 표에서 끝나도 남은 각주는 쪽을 더 열어 놓는다. 고친 뒤 이어 짠 것은 처음부터 짠 것과 같다.
#[test]
fn notes_left_at_the_end_of_the_text_still_get_a_page() {
    reset_tallies();
    let notes = [(0, 90)];
    let mut core = noted(5, 4, true, &notes);
    let last = core.document.sections[0].paragraphs.iter().position(has_table).unwrap();
    let control = core.document.sections[0].paragraphs[last].controls.iter().position(|c| matches!(c, Control::Table(_))).unwrap();
    core.document.sections[0].paragraphs.truncate(last + 1);
    core.rebuild_derived_state();
    let placed = placed_notes(&core, &notes, "문서 끝");
    assert!(placed.len() >= 3 && placed.windows(2).all(|w| w[1].0 == w[0].0 + 1), "{placed:?}");
    for text in ["가나다라 ", "마바사아 자차카타 "] {
        core.insert_text_in_cell_native(0, last, control, 1, 0, 0, &text.repeat(20)).unwrap();
        core.paginate_if_needed();
        let now = trees(&core);
        assert!(now == trees(&core), "이어 짠 것 ≠ 처음부터");
        placed_notes(&core, &notes, "고친 뒤");
    }
    reset_tallies();
}

/// 나뉜 표의 남은 조각이 기다리는 동안 쪽 나누기 문단이 오면 조각을 먼저 놓고 각주를 그 아래에 놓는다. 각주를 먼저 비우려 들면 조각도 각주도 안 놓인 빈 쪽만 한도까지 열린다
/// (세 쪽 문서가 131쪽. 한/글 2022 시험지 `k1`: 3쪽 = 각주 없는 `k4`).
#[test]
fn a_page_break_after_a_split_table_does_not_open_empty_pages_for_its_notes() {
    let pages = |notes: &[(usize, usize)]| {
        let mut core = noted(1, 60, true, notes);
        let paragraphs = &mut core.document.sections[0].paragraphs;
        let host = paragraphs.iter().position(|p| p.controls.iter().any(|c| matches!(c, Control::Table(_)))).unwrap();
        paragraphs[host + 1].column_type = crate::model::paragraph::ColumnBreakType::Page;
        // 오프셋이 있으면 앵커 줄이 표 위에 있고 남은 조각은 대기열에서 다음 쪽을 기다린다.
        let table = paragraphs[host].controls.iter_mut().find_map(|c| if let Control::Table(table) = c { Some(table) } else { None });
        table.unwrap().common.vertical_offset = 588;
        core.recompose_section(0);
        core.paginate();
        core.paginate_if_needed();
        assert!(pieces(&core).len() > 1, "이 시험의 전제: 나뉜다");
        placed_notes(&core, notes, "쪽 나누기");
        core.pagination[0].pages.len()
    };
    let bare = pages(&[]);
    assert!(bare < 10, "{bare}");
    assert_eq!(pages(&[(5, 1)]), bare);
    // 남는 자리보다 긴 각주는 제 쪽을 더 쓴다.
    let long = pages(&[(5, 100)]);
    assert!(long > bare && long < bare + 6, "{bare} → {long}");
}

/// 앞 쪽에서 넘어온 긴 각주를 나눌 때 줄마다 높이를 재지 않는다. 쪽마다 남은 줄을 하나씩 재면 시간이 줄 수의 세제곱으로 는다(400줄 34초).
#[test]
fn a_long_waiting_note_is_cut_with_a_few_measurements() {
    use crate::renderer::pagination::FootnoteFragment;
    let core = noted(1, 1, true, &[(0, 400)]);
    let mut table = None;
    for paragraph in &core.document.sections[0].paragraphs {
        table = table.or_else(|| paragraph.controls.iter().find_map(|c| if let Control::Table(table) = c { Some(table) } else { None }));
    }
    let Some(Control::Footnote(note)) = table.unwrap().cells[0].paragraphs[0].controls.first() else { panic!("각주가 아니다") };
    let layout = crate::renderer::layout::LayoutEngine::new(core.dpi);
    let lines = layout.compose_note_lines(&note.paragraphs, &core.styles, 600.0, None);
    let text = (note.paragraphs.as_slice(), lines.as_slice());
    let part = |start_line, end_line| FootnoteFragment {
        start_line,
        end_line,
        draw_separator: true,
        draw_number: false,
        defer_floats_from: None,
        carry_floats_from: None,
        float_cut: None,
    };
    let height = |part| layout.note_lines_content_height(text, &core.styles, 600.0, Some(part), 0.0, false);
    let room = height(part(10, 45));
    let asked = std::cell::Cell::new(0);
    let fits = |height: f64| {
        asked.set(asked.get() + 1);
        height <= room + 0.01
    };
    let split = layout.split_waiting_note(text, Some(part(10, 400)), false, &core.styles, 600.0, &fits).unwrap();
    assert_eq!((split.0.start_line, split.0.end_line, split.2.start_line, split.2.end_line), (10, 45, 45, 400));
    assert_eq!((split.1, split.3), (room, height(part(45, 400))));
    assert!(asked.get() < 20, "{}번 쟀다", asked.get());
}
