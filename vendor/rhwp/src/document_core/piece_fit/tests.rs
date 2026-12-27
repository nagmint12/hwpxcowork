use super::*;
use crate::document_core::DocumentCore;
use crate::renderer::render_tree::{RenderNode, RenderNodeType};
use crate::model::shape::{TextWrap, VertRelTo};
use crate::model::table::TablePageBreak;

/// 여러 쪽에 걸친 떠 있는 표(문단 6)와 뒤 글.
fn long_float() -> DocumentCore {
    floats(&[(6, 110)])
}
/// 떠 있는 표(문단, 행 수)들이 든 글. 고친 바로 뒤의 화면에 표가 다 보이고, 마무리한 쪽은 처음부터 짠 쪽과 같아야 한다.
fn floats(tables: &[(usize, u16)]) -> DocumentCore {
    const LINE: &str = "여러 쪽에 걸친 표의 앞뒤 글이 쪽을 채우게 넣는 시험 글입니다. ";
    let mut core = DocumentCore::new_empty();
    core.create_blank_document_native().unwrap();
    core.insert_text_native(0, 0, 0, &LINE.repeat(3)).unwrap();
    for index in 1..90 {
        let end = core.document.sections[0].paragraphs[index - 1].text.chars().count();
        core.split_paragraph_native(0, index - 1, end, None).unwrap();
        core.insert_text_native(0, index, 0, &LINE.repeat(3)).unwrap();
    }
    for (para, rows) in tables {
        core.create_table_native(0, *para, 0, *rows, 3).unwrap();
        let Some(Control::Table(table)) = core.document.sections[0].paragraphs[*para].controls.last_mut() else { unreachable!() };
        table.common.treat_as_char = false;
        table.common.flow_with_text = true;
        table.common.text_wrap = TextWrap::TopAndBottom;
        table.common.vert_rel_to = VertRelTo::Para;
        table.page_break = TablePageBreak::RowBreak;
        for (index, cell) in table.cells.iter_mut().enumerate() {
            cell.paragraphs[0].insert_text_at(0, &format!("칸{index}"));
        }
    }
    core.recompose_section(0);
    core.paginate();
    core.set_typeset_tail_deferral(true);
    core
}
fn host(core: &DocumentCore) -> (usize, usize) {
    let found = core.document.sections[0].paragraphs.iter().enumerate().find_map(|(para, host)| {
        host.controls.iter().position(|c| matches!(c, Control::Table(_))).map(|control| (para, control))
    });
    found.unwrap()
}
/// 표를 놓은 조각마다의 (쪽, 행).
fn pieces(core: &DocumentCore) -> Vec<(usize, Vec<usize>)> {
    let at = host(core);
    let columns = core.pagination[0].pages.iter().enumerate().flat_map(|(page, content)| content.column_contents.iter().map(move |column| (page, column)));
    let rows = |piece: &crate::renderer::pagination::PlacedPiece| piece.record.piece.rows.iter().map(|row| usize::from(row.row)).collect();
    columns.filter_map(|(page, column)| Some((page, rows(column.placement_records.get(&at)?.piece.as_ref()?)))).collect()
}
/// 조각들이 싣는 행(쪽 끝에서 잘린 행은 한 번).
fn shown_rows(core: &DocumentCore) -> Vec<usize> {
    // 세로로 합친 칸이 쪽 끝에 걸리면 그 칸의 행이 모두 두 조각에 든다.
    pieces(core).into_iter().flat_map(|(_, rows)| rows).collect::<BTreeSet<_>>().into_iter().collect()
}
/// 표 칸에 적어 둔 번호(`칸12` 의 12) — 그린 것과 문서의 것. 조각의 꼴을 몰라도 칸마다 한 번씩 그렸는지 안다(좁은 칸에서는 한 번호가 여러 줄이다).
fn cell_numbers(core: &DocumentCore) -> (Vec<usize>, Vec<usize>) {
    fn drawn(node: &RenderNode, in_table: bool, out: &mut String) {
        let inside = in_table || matches!(node.node_type, RenderNodeType::Table(_));
        if let RenderNodeType::TextRun(run) = &node.node_type {
            out.extend(run.text.chars().filter(|c| in_table && !c.is_whitespace()));
        }
        node.children.iter().for_each(|child| drawn(child, inside, out));
    }
    let sorted = |text: &str| {
        let mut own: Vec<usize> = text.split('칸').skip(1).map(|number| number.parse().unwrap()).collect();
        own.sort_unstable();
        own
    };
    let mut shown = String::new();
    for page in 0..core.page_count() {
        drawn(&core.build_page_render_tree(page).unwrap().root, false, &mut shown);
    }
    let (para, control) = host(core);
    let Control::Table(table) = &core.document.sections[0].paragraphs[para].controls[control] else { unreachable!() };
    let written: Vec<&str> = table.cells.iter().flat_map(|cell| &cell.paragraphs).map(|p| p.text.as_str()).collect();
    (sorted(&shown), sorted(&written.concat()))
}
fn trees(core: &DocumentCore) -> Vec<String> {
    (0..core.page_count()).map(|page| core.build_page_render_tree(page).unwrap().root.to_json()).collect()
}

/// 각주·용지로 쪽 나눔을 미룬 채 표의 구조를 바꿔도 모든 쪽을 그리고, 행마다 한 조각이 싣고, 마무리하면 처음부터 짠 것과 같다. 고치기 전에는 없는 행을
/// 가리키는 조각을 그리다 멈췄다.
#[test]
fn a_split_float_follows_structure_edits_while_pagination_waits() {
    type Edit = (&'static str, fn(&mut DocumentCore, usize, usize));
    let states: [Edit; 2] = [
        ("각주", |core, para, _| {
            core.insert_footnote_native(0, para - 1, 0).unwrap();
        }),
        ("용지", |core, _, _| {
            core.set_page_def_native(0, r#"{"marginLeft":9000}"#).unwrap();
        }),
    ];
    let edits: [Edit; 7] = [
        ("끝 행", |core, p, c| {
            for row in (100..110).rev() {
                core.delete_table_row_native(0, p, c, row).unwrap();
            }
        }),
        ("첫 행", |core, p, c| {
            core.delete_table_row_native(0, p, c, 0).unwrap();
        }),
        ("넣기", |core, p, c| {
            core.insert_table_row_native(0, p, c, 109, true).unwrap();
        }),
        ("합침", |core, p, c| {
            core.merge_table_cells_native(0, p, c, 0, 0, 109, 2).unwrap();
        }),
        ("나눔", |core, p, c| {
            core.split_table_cell_into_native(0, p, c, 50, 0, 3, 2, true, false).unwrap();
        }),
        ("바꿈", |core, p, c| {
            core.transpose_table_cells_in_place_native(0, p, c).unwrap();
        }),
        ("표 앞 각주", |core, p, _| {
            core.insert_footnote_native(0, p, 0).unwrap();
        }),
    ];
    for (state, wait) in states {
        for (name, edit) in edits {
            let mut core = long_float();
            let (para, control) = host(&core);
            assert!(shown_rows(&core).len() == 110 && core.page_count() >= 8, "{} {}", shown_rows(&core).len(), core.page_count());
            wait(&mut core, para, control);
            assert!(core.typeset_tail_pending(), "{state}");
            edit(&mut core, para, control);
            trees(&core);
            let (para, control) = host(&core);
            let Control::Table(table) = &core.document.sections[0].paragraphs[para].controls[control] else { unreachable!() };
            assert_eq!(shown_rows(&core), (0..usize::from(table.row_count)).collect::<Vec<_>>(), "{state} {name}");
            let (shown, written) = cell_numbers(&core);
            assert_eq!(shown, written, "{state} {name}");
            core.flush_typeset_tail();
            let done = trees(&core);
            core.recompose_section(0);
            core.measured_sections.clear();
            core.paginate();
            core.flush_typeset_tail();
            assert!(done == trees(&core), "{state} {name}: 마무리한 쪽이 처음부터 짠 쪽과 다르다");
        }
    }
}

/// 쪽 나눔을 미룬 채 표를 지우거나 행을 거의 다 지우고 바로 되돌리면, 마저 짜기 전에도 행이 지우기 전의 그 조각들에 놓인다. 맞추며 뺀 조각을 두지 않으면
/// 표는 돌아왔는데 어느 쪽에도 안 보이거나(표 지움), 돌아온 행이 모두 한 조각에 몰려 쪽 밖으로 나간다(행 지움).
#[test]
fn undoing_an_edit_while_pagination_waits_puts_the_pieces_back() {
    type Edit = (&'static str, fn(&mut DocumentCore, usize, usize));
    let edits: [Edit; 3] = [
        ("표 지움", |core, p, c| {
            core.delete_table_control_native(0, p, c).unwrap();
        }),
        ("행 지움", |core, p, c| {
            for row in (1..110).rev() {
                core.delete_table_row_native(0, p, c, row).unwrap();
            }
        }),
        ("표 앞 각주와 앞 행들", |core, p, c| {
            core.insert_footnote_native(0, p, 0).unwrap();
            let (p, c) = (host(core).0, host(core).1.max(c));
            for _ in 0..60 {
                core.delete_table_row_native(0, p, c, 0).unwrap();
            }
        }),
    ];
    for (name, edit) in edits {
        let mut core = long_float();
        let (para, control) = host(&core);
        core.insert_footnote_native(0, para - 1, 0).unwrap();
        assert!(core.typeset_tail_pending(), "{name}");
        let before = pieces(&core);
        assert!(before.len() >= 3, "{name} {}", before.len());
        let saved = core.save_snapshot_native();
        edit(&mut core, para, control);
        core.restore_snapshot_native(saved).unwrap();
        let (shown, written) = cell_numbers(&core);
        assert_eq!(shown, written, "{name}");
        assert_eq!(written.len(), 330, "{name}");
        trees(&core);
        core.flush_typeset_tail();
        assert!(core.interactive_layout.laid.is_empty(), "{name}");
        let done = trees(&core);
        core.recompose_section(0);
        core.measured_sections.clear();
        core.paginate();
        core.flush_typeset_tail();
        assert!(done == trees(&core), "{name}: 마무리한 쪽이 처음부터 짠 쪽과 다르다");
    }
}

/// 쪽 나눔을 미룬 채 표를 지워도 그 문단은 표가 시작하던 쪽에 있다 — 편집기는 지운 자리에 바로 캐럿을 놓는다. 표만 든 문단은 쪽 목록에 표 항목으로만
/// 있어, 그 항목을 빼면 마저 짤 때까지 캐럿을 못 놓았다. 거기에 표를 다시 만들면 바로 보인다.
#[test]
fn the_caret_stays_where_a_table_was_deleted_while_pagination_waits() {
    let page = |core: &DocumentCore, para| {
        let caret = core.get_cursor_rect_native(0, para, 0).unwrap_or_else(|error| panic!("{error}"));
        crate::document_core::helpers::json_u32(&caret, "pageIndex").unwrap()
    };
    let waits: [fn(&mut DocumentCore, usize); 2] = [
        |core, para| drop(core.insert_footnote_native(0, para - 1, 0).unwrap()),
        |core, _| drop(core.set_page_def_native(0, r#"{"marginLeft":9000}"#).unwrap()),
    ];
    for wait in waits {
        let mut core = long_float();
        let (para, control) = host(&core);
        wait(&mut core, para);
        assert!(core.typeset_tail_pending());
        let first = core.find_pages_for_paragraph(0, para).unwrap()[0];
        core.delete_table_control_native(0, para, control).unwrap();
        trees(&core);
        assert_eq!(page(&core, para), first);
        core.create_table_native(0, para, 0, 4, 2).unwrap();
        assert_eq!(host(&core), (para, 0));
        let caret = core.get_cursor_rect_in_cell_native(0, para, 0, 7, 0, 0).unwrap();
        assert_eq!(crate::document_core::helpers::json_u32(&caret, "pageIndex").unwrap(), first);
        core.flush_typeset_tail();
        trees(&core);
        page(&core, para);
    }
}

/// 용지를 바꾸고 되돌린 뒤 본문에 표를 만들면 보던 쪽에 바로 보인다. 이때 쪽 목록은 두 문단 앞 번호를 들고 있다 — 그 번호의 문단에 표가 없거나 다른
/// 표가 있다고 항목을 빼면 긴 표만 있던 쪽이 비어, 보는 쪽을 새로 짜지 못하고 낡은 쪽이 남았다.
#[test]
fn a_table_made_while_pagination_waits_shows_on_the_page_in_view() {
    const TABLES: [&[(usize, u16)]; 2] = [&[(8, 280)], &[(6, 1), (8, 280)]];
    for tables in TABLES {
        let mut core = floats(tables);
        let view = |core: &mut DocumentCore| {
            for page in 0..3 {
                core.prepare_format_page(page);
                core.build_page_render_tree(page).unwrap();
            }
        };
        view(&mut core);
        core.set_page_def_native(0, r#"{"marginLeft":9000}"#).unwrap();
        let saved = core.save_snapshot_native();
        core.insert_text_native(0, 2, 0, "가").unwrap();
        core.restore_snapshot_native(saved).unwrap();
        view(&mut core);
        assert!(core.typeset_tail_pending(), "{tables:?}");
        let texts: Vec<_> = core.pagination[0].pages[3].column_contents.iter().flat_map(|c| &c.items).filter(|item| table_of(item).is_none()).collect();
        assert!(texts.is_empty(), "{tables:?}: 넷째 쪽은 긴 표만 싣는다 {texts:?}");

        core.create_table_native(0, 2, 0, 3, 2).unwrap();
        view(&mut core);
        assert_eq!(core.find_pages_for_paragraph(0, 2).ok(), Some(vec![0]), "{tables:?}");
        core.get_cursor_rect_in_cell_native(0, 2, 0, 5, 0, 0).unwrap();
        // 마무리하면 긴 표는 두 문단 뒤에 모든 행이 있다.
        core.flush_typeset_tail();
        assert!(core.interactive_layout.displaced.is_empty());
        trees(&core);
        let (long, rows) = *tables.last().unwrap();
        let columns = core.pagination[0].pages.iter().flat_map(|page| &page.column_contents);
        let last = columns.filter_map(|column| column.placement_records.get(&(long + 2, 0))?.piece.as_ref()).last();
        assert_eq!(last.and_then(|piece| Some(piece.record.piece.rows.last()?.row + 1)), Some(rows), "{tables:?}");
    }
}

/// 쪽 나눔이 밀린 동안 긴 표의 행을 지워 표 조각만 있던 쪽이 비어도, 이어서 용지를 바꾸거나 본문에 표를 만들면 보던 쪽을 새로 짠다. 빈 쪽에서 문단을 못
/// 찾아 그만두면 옛 여백이 남고 새 표가 안 보였다.
#[test]
fn a_page_emptied_by_deleted_rows_is_laid_out_again() {
    let waits: [fn(&mut DocumentCore); 2] = [
        |core| drop(core.insert_footnote_native(0, 7, 0).unwrap()),
        |core| drop(core.set_page_def_native(0, r#"{"marginLeft":7000}"#).unwrap()),
    ];
    for (wait, keep) in waits.into_iter().zip([200, 60]) {
        // 표는 문단 8 에 있고 여러 쪽에 걸친다. 셋째 쪽부터 하나 걸러 보며 고친다 — 보던 쪽이 비거나, 보던 쪽 뒤가 빈다.
        let shown = |core: &DocumentCore| {
            let pages = core.pagination[0].pages.iter().enumerate();
            let on = |page: &crate::renderer::pagination::PageContent| page.column_contents.iter().flat_map(|c| &c.items).any(|item| table_of(item) == Some((8, 0)));
            pages.filter(|(_, page)| on(page)).map(|(at, _)| at).collect::<Vec<_>>()
        };
        let all = shown(&floats(&[(8, 280)]));
        assert!(all.len() >= 5, "{all:?}");
        for &at in all[2..].iter().step_by(2) {
            let mut core = floats(&[(8, 280)]);
            let mut view = |core: &mut DocumentCore| {
                core.prepare_format_page(at as u32);
                core.build_page_render_tree(at as u32).unwrap();
                core.pagination[0].pages[at].layout.body_area.x
            };
            view(&mut core);
            wait(&mut core);
            let before = view(&mut core);
            for row in (keep..280).rev() {
                core.delete_table_row_native(0, 8, 0, row).unwrap();
            }
            assert!(core.typeset_tail_pending());
            assert_eq!(view(&mut core), before);
            core.set_page_def_native(0, r#"{"marginLeft":14000}"#).unwrap();
            assert!(core.typeset_tail_pending());
            assert!(view(&mut core) > before + 50.0, "{keep}행 남김, {at}쪽: 옛 여백 그대로");
            // 행은 모두 어느 쪽엔가 보인다.
            trees(&core);
            assert!((0..keep as usize).all(|row| shown_rows(&core).contains(&row)));
            core.flush_typeset_tail();
            trees(&core);
        }
    }
}

