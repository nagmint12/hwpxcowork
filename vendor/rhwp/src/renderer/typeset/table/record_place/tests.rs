//! 칸·행의 나눔 자체를 한/글과 견주는 일은 `list_layout/tests` 와 판정 도구가 한다. 여기서는 쪽에 놓는 약속을 본다: 받은 A(단 끝 − 1 −
//! 문단 위끝), 조각이 이어지는 차례, 뒤 문단이 서는 자리, 미룬 입력의 줄, 고친 뒤 이어 조판 = 처음부터.
use crate::document_core::DocumentCore;
use crate::model::control::Control;
use crate::model::shape::{TextWrap, VertRelTo};
use crate::model::table::TablePageBreak;
use crate::renderer::pagination::{PageItem, PlacedPiece};
use std::sync::Arc;

mod free;
mod sheets;

const FLOATS: u16 = 1 | 2 | 4 | 8;

fn number(json: &str, key: &str) -> usize {
    serde_json::from_str::<serde_json::Value>(json).unwrap()[key].as_u64().unwrap() as usize
}

/// 글 문단, `rows` 행 한 열의 떠 있는 표만 든 빈 문단, 글 문단. 저장했다 다시 연 뒤 새 길을 켠 것이다.
fn opened(rows: u16, v_off: u32) -> (DocumentCore, usize, usize) {
    let mut core = DocumentCore::new_empty();
    core.create_blank_document_native().unwrap();
    core.insert_text_native(0, 0, 0, "앞 문단").unwrap();
    core.split_paragraph_native(0, 0, 4, None).unwrap();
    let made = core.create_table_native(0, 1, 0, rows, 1).unwrap();
    let (para, control) = (number(&made, "paraIdx"), number(&made, "controlIdx"));
    for cell in 0..usize::from(rows) {
        core.insert_text_in_cell_native(0, para, control, cell, 0, 0, &format!("행 {cell}")).unwrap();
    }
    let next = core.document.sections[0].paragraphs.len() - 1;
    if next == para {
        core.split_paragraph_native(0, para, 0, None).unwrap();
    }
    let Control::Table(table) = &mut core.document.sections[0].paragraphs[para].controls[control] else {
        panic!("표가 아니다");
    };
    table.common.treat_as_char = false;
    table.common.text_wrap = TextWrap::TopAndBottom;
    table.common.vert_rel_to = VertRelTo::Para;
    table.common.flow_with_text = true;
    table.common.allow_overlap = false;
    table.common.vertical_offset = v_off;
    table.page_break = TablePageBreak::RowBreak;
    let mut core = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
    core.paginate_if_needed();
    (core, para, control)
}

fn pieces(core: &DocumentCore, para: usize, control: usize) -> Vec<(usize, Arc<PlacedPiece>)> {
    let pages = core.pagination[0].pages.iter().enumerate();
    pages
        .flat_map(|(page, content)| content.column_contents.iter().map(move |column| (page, column)))
        .filter_map(|(page, column)| Some((page, column.placement_records.get(&(para, control))?.piece.clone()?)))
        .collect()
}
fn hu(core: &DocumentCore, px: f64) -> i32 {
    (px * 7200.0 / core.dpi).round() as i32
}

/// 단 끝을 넘는 표는 남은 높이만큼 담고 다음 쪽 맨 위부터 이어진다. 모든 행이 차례대로 한 번씩 놓인다.
#[test]
fn a_float_past_the_column_end_goes_on_at_the_top_of_the_next_pages() {
    let (core, para, control) = opened(120, 0);
    let placed = pieces(&core, para, control);
    assert!(placed.len() >= 3, "{}", placed.len());
    let area = core.pagination[0].pages[0].layout.column_areas[0];
    let height = hu(&core, area.height);
    let first = &placed[0].1;
    let margins = 2 * 283;
    // A = 단 끝 − 1 − 문단 위끝(차지 상자의 위끝).
    let own_top = first.frame.1 - 283;
    assert_eq!(first.budget, Some(height - 1 - own_top));
    let mut next_row = 0;
    for (at, (page, piece)) in placed.iter().enumerate() {
        assert_eq!((*page, piece.record.piece.k), (at, at as u32));
        assert_eq!(piece.record.piece.more, at + 1 < placed.len());
        assert!(piece.record.piece.h + margins <= piece.budget.unwrap() + 1);
        if at > 0 {
            assert_eq!((piece.frame.1, piece.budget), (283, Some(height - 1)), "이어지는 조각은 단 맨 위부터 단 전체를 받는다");
        }
        for row in &piece.record.piece.rows {
            assert_eq!(row.row, next_row);
            next_row += 1;
        }
    }
    assert_eq!(next_row, 120);
    // 뒤 문단은 마지막 조각의 쪽에 있다.
    let last = placed.last().unwrap().0;
    let holds = |page: usize| {
        core.pagination[0].pages[page].column_contents.iter().flat_map(|c| &c.items).any(|item| item.para_index() == para + 1)
    };
    assert!(holds(last) && !holds(last - 1));
}

/// 한 행도 못 드는 자리의 표는 다음 쪽 맨 위로 가고, 빈 앵커 줄과 뒤 문단은 앞 쪽에 남는다.
#[test]
fn a_float_that_cannot_start_here_waits_for_the_next_column() {
    let (mut core, para, control) = opened(3, 0);
    // 앞 글을 늘려 줄 하나 반쯤만 남긴다.
    let mut lines = 0;
    while pieces(&core, para + lines, control)[0].0 == 0 && lines < 80 {
        core.split_paragraph_native(0, 0, 0, None).unwrap();
        core.paginate_if_needed();
        lines += 1;
    }
    let placed = pieces(&core, para + lines, control);
    assert_eq!((placed.len(), placed[0].0), (1, 1));
    assert_eq!(placed[0].1.frame.1, 283);
    let page = |index: usize| {
        let items = core.pagination[0].pages[index].column_contents.iter().flat_map(|c| &c.items);
        items.map(PageItem::para_index).collect::<Vec<_>>()
    };
    assert!(page(0).contains(&(para + lines)) && page(1)[0] == para + lines, "{:?} {:?}", page(0), page(1));
}

/// 칸을 고친 뒤 이어 조판한 쪽은 처음부터 조판한 쪽과 같다. 키우고 줄여도 같다.
#[test]
fn an_edited_split_float_is_paged_like_a_fresh_one() {
    let (mut core, para, control) = opened(120, 0);
    let long = "가나다라마바사 아자차카타파하 ".repeat(12);
    let same = |core: &mut DocumentCore, what: &str| {
        core.paginate_if_needed();
        let now = pieces(core, para, control);
        core.paginate_if_needed();
        core.paginate_if_needed();
        assert_eq!(now, pieces(core, para, control), "{what}");
        now.len()
    };
    let before = same(&mut core, "연 그대로");
    for cell in [2, 60, 119] {
        core.insert_text_in_cell_native(0, para, control, cell, 0, 0, &long).unwrap();
        same(&mut core, "키움");
    }
    for cell in [2, 60, 119] {
        core.delete_text_in_cell_native(0, para, control, cell, 0, 0, long.chars().count()).unwrap();
        same(&mut core, "줄임");
    }
    assert_eq!(same(&mut core, "처음 글"), before);
}

/// 쪽 나눔을 미룬 입력: 쪽 조각의 기록에 새 줄이 바로 들어간다. 칸 상자는 쪽을 나눌 때까지 그대로다.
#[test]
fn a_typed_cell_of_a_placed_piece_shows_its_new_lines_at_once() {
    let (mut core, para, control) = opened(120, 0);
    let long = "가나다라마바사 아자차카타파하 ".repeat(12);
    let before = pieces(&core, para, control);
    let lines = |placed: &[(usize, Arc<PlacedPiece>)], cell: u32| -> usize {
        let of = |piece: &PlacedPiece| {
            let slots = &piece.record.piece.slots;
            let own = piece.record.contents.iter().filter(|c| slots[c.slot as usize].cell == cell);
            own.map(|c| c.list.lines.len()).sum::<usize>()
        };
        placed.iter().map(|(_, piece)| of(piece)).sum()
    };
    assert_eq!(lines(&before, 60), 1);
    core.insert_text_in_cell_native_deferred_pagination(0, para, control, 60, 0, 0, &long).unwrap();
    let now = pieces(&core, para, control);
    assert!(lines(&now, 60) > 1);
    let boxes = |placed: &[(usize, Arc<PlacedPiece>)]| placed.iter().map(|(p, piece)| (*p, piece.record.piece.clone())).collect::<Vec<_>>();
    assert_eq!(boxes(&now), boxes(&before));
}

/// 측정이 짜 둔 표에서 시작한 조각은, 어느 한도에서든 처음부터 짠 조각과 같다(이어 놓기까지).
#[test]
fn a_piece_taken_from_the_measured_table_equals_one_laid_from_scratch() {
    use crate::renderer::list_layout::{lay_page_piece, lay_table, TableOut};
    let (mut core, para, control) = opened(24, 0);
    let long = "가나다라마바사 아자차카타파하 ".repeat(9);
    for cell in [3, 4, 11, 17] {
        core.insert_text_in_cell_native(0, para, control, cell, 0, 0, &long).unwrap();
        core.split_paragraph_in_cell_native(0, para, control, cell, 0, 20, None).unwrap();
    }
    core.paginate_if_needed();
    let owner = &core.document.sections[0];
    let Control::Table(table) = &owner.paragraphs[para].controls[control] else { panic!() };
    let measured = core.measured_sections[0].get_measured_table(para, control).unwrap();
    let (whole, spec) = (measured.whole.as_deref().unwrap(), measured.spec.as_deref().unwrap());
    let styles = core.styles.for_lists();
    let cx = core.list_cx(&styles, owner);
    let mut cut = 0;
    for a in (500..whole.size.1 + 1_500).step_by(377) {
        let (mut mine, mut fresh) = (None, None);
        for step in 0..80 {
            let force = step > 0;
            let one = lay_page_piece(&cx, table, spec, whole, mine.as_ref(), Some(a), force);
            let two = lay_table(&cx, table, spec, fresh.as_ref(), Some(a), force);
            match (one, two) {
                (Ok(TableOut::NoFit), Ok(TableOut::NoFit)) => continue,
                (Ok(TableOut::Placed { w, h, table, next, need }), Ok(TableOut::Placed { w: w2, h: h2, table: t2, next: n2, need: d2 })) => {
                    assert_eq!((w, h, need, &table), (w2, h2, d2, &t2), "A {a} 조각 {step}");
                    assert_eq!(next, n2, "A {a} 조각 {step}");
                    cut += usize::from(next.is_some());
                    (mine, fresh) = (next, n2);
                }
                _ => panic!("A {a} 조각 {step}: 한쪽만 놓였다"),
            }
            if mine.is_none() {
                break;
            }
        }
    }
    assert!(cut > 50, "{cut}");
}

/// 표 문단에 넣은 글을 표 부호 뒤로 — 표는 첫 줄에 기댄다.
fn table_first(core: &mut DocumentCore, para: usize) {
    let host = &mut core.document.sections[0].paragraphs[para];
    if host.char_offsets.first() == Some(&0) {
        host.char_offsets.iter_mut().for_each(|at| *at += 8);
    }
}

/// 이 단에 남은 높이를 `left` HU 로 만들어 다시 연 문서. 표 문단의 글은 `text`.
fn reopened_with_room_below(text: &str, left: i32) -> (DocumentCore, usize, usize) {
    let (mut core, para, control) = opened(3, 0);
    if !text.is_empty() {
        core.insert_text_native(0, para, 0, text).unwrap();
        table_first(&mut core, para);
        core = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
        core.paginate_if_needed();
    }
    let own = pieces(&core, para, control)[0].1.clone();
    let height = hu(&core, core.pagination[0].pages[0].layout.column_areas[0].height);
    let bottom = own.frame.1 + own.record.piece.h + 283;
    core.document.sections[0].section_def.page_def.margin_bottom += (height - bottom - left) as u32;
    let mut core = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
    core.paginate_if_needed();
    (core, para, control)
}

/// 표는 들지만 제 표에 밀린 첫 줄이 이 단에 들지 않으면 표까지 거두고 문단째 다음 단으로 간다. 표 위에 폭 0 으로 남는 빈 앵커 줄은 밀리지 않아 표가
/// 그대로 있다. 한/글 2022 시험지 `r1_anchor` end-fit·end-fit-ind, `r2b_text` text-fit(아래에 322 남음).
#[test]
fn a_first_line_that_does_not_fit_below_its_table_takes_the_table_along() {
    for (text, left, page) in [("표 뒤 글", 322, 1), ("표 뒤 글", 4_000, 0), ("", 322, 0)] {
        let (core, para, control) = reopened_with_room_below(text, left);
        let placed = pieces(&core, para, control);
        assert_eq!((placed.len(), placed[0].0), (1, page), "{text} {left}");
        let owners = |page: usize| -> Vec<usize> {
            let items = core.pagination[0].pages.get(page).into_iter().flat_map(|p| &p.column_contents).flat_map(|c| &c.items);
            items.map(PageItem::para_index).collect()
        };
        assert_eq!(owners(0).contains(&para), page == 0, "{text} {left}");
        if page == 1 {
            assert_eq!(placed[0].1.frame.1, 283, "다음 단 맨 위");
            // 줄은 그 표 바로 아래다.
            let rows = core.pagination[0].pages[1].column_contents[0].inline_flow_plans.get(&para).and_then(|plan| plan.text_rows.clone()).unwrap();
            assert!((rows[0].vertical_pos - (placed[0].1.record.piece.h + 566)).abs() <= 2, "{rows:?}");
        }
    }
}

/// 글머리표는 줄 자리를 바꾸지 않고, 그 글자도 그려진다. 빈 글머리표 문단의 줄은 표 아래로 간다(한/글 2022 시험지 `r7_bullet`).
#[test]
fn a_bullet_host_keeps_its_marker_and_the_lines_of_a_plain_one() {
    for text in ["표에 기댄 글", ""] {
        let rows = |bullet: bool| {
            let (mut core, para, control) = opened(3, 0);
            if !text.is_empty() {
                core.insert_text_native(0, para, 0, text).unwrap();
            }
            if bullet {
                core.apply_para_format_native(0, para, r#"{"headType":"Bullet","numberingId":0}"#).unwrap();
            }
            core.paginate_if_needed();
            let page = pieces(&core, para, control)[0].0;
            let plan = core.pagination[0].pages[page].column_contents[0].inline_flow_plans.get(&para).cloned();
            let tree = core.build_page_tree(page as u32).unwrap().root.to_json();
            (plan.and_then(|plan| plan.text_rows), tree.contains('●'))
        };
        let ((own, drawn), (plain, _)) = (rows(true), rows(false));
        assert!(drawn, "{text}: 글머리표가 안 그려졌다");
        let own = own.expect("글머리표 문단의 줄");
        if text.is_empty() {
            assert!(own[0].vertical_pos > 0, "빈 글머리표 문단의 줄은 표 아래다: {own:?}");
        } else {
            let key = |rows: &[crate::model::paragraph::LineSeg]| rows.iter().map(|r| (r.vertical_pos, r.line_height, r.column_start)).collect::<Vec<_>>();
            assert_eq!(key(&own), key(&plain.unwrap()));
        }
    }
}

/// 되풀이하는 제목 행의 칸을 고치면, 쪽 나눔을 미룬 동안에도 뒤 쪽에 되풀이되는 띠까지 새 줄이다.
#[test]
fn a_typed_title_cell_shows_its_new_lines_on_every_page() {
    let (mut core, para, control) = opened(120, 0);
    let Control::Table(table) = &mut core.document.sections[0].paragraphs[para].controls[control] else { panic!() };
    table.repeat_header = true;
    table.cells[0].is_header = true;
    let mut core = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
    core.paginate_if_needed();
    let heads = |core: &DocumentCore| -> Vec<u32> {
        let placed = pieces(core, para, control);
        let last = |record: &crate::renderer::list_layout::TablePieceRecord| record.contents[0].list.paras.last().unwrap().end;
        placed.iter().filter_map(|(_, piece)| piece.record.header.as_deref()).map(last).collect()
    };
    let before = heads(&core);
    assert!(before.len() >= 2, "이 시험의 전제: 제목 행이 되풀이된다 {before:?}");
    core.insert_text_in_cell_native_deferred_pagination(0, para, control, 0, 0, 0, "제목 ").unwrap();
    assert_eq!(heads(&core), before.iter().map(|end| end + 3).collect::<Vec<_>>());
    let Control::Table(table) = &core.document.sections[0].paragraphs[para].controls[control] else { panic!() };
    assert!(pieces(&core, para, control).iter().all(|(_, piece)| piece.fits(table)));
}

/// 탭만 든 줄처럼 줄 계획을 못 짓는 문단도 줄이 그려지고 캐럿이 선다. 표 아래다(한/글 2022 시험지 `r1_anchor` t-tab: 9,960).
#[test]
fn a_host_without_a_line_plan_is_still_drawn_below_its_table() {
    let (mut core, para, control) = opened(3, 0);
    core.insert_text_native(0, para, 0, "\t").unwrap();
    core.paginate_if_needed();
    let caret: serde_json::Value = serde_json::from_str(&core.get_cursor_rect_native(0, para, 0).unwrap()).unwrap();
    let placed = pieces(&core, para, control);
    let area = core.pagination[0].pages[0].layout.column_areas[0];
    let bottom = area.y + (placed[0].1.frame.1 + placed[0].1.record.piece.h) as f64 * core.dpi / 7200.0;
    assert!(caret["y"].as_f64().unwrap() >= bottom, "{caret} · 표 아래끝 {bottom}");
}

/// 이 문서를 지금 쪽 나눔 그대로 저장 줄이 적힌 파일로 만들어 다시 연다. 저장기는 엔진이 지은 줄을 적지 않는다.
fn reopened_with_stored_lines(core: &mut DocumentCore) -> DocumentCore {
    let mut lines = std::collections::HashMap::new();
    for column in core.pagination[0].pages.iter().flat_map(|page| &page.column_contents) {
        for (para, plan) in &column.inline_flow_plans {
            for row in plan.text_rows.iter().flatten() {
                let top = hu(core, plan.start) + row.vertical_pos;
                lines.entry(*para).or_insert_with(Vec::new).push(crate::model::paragraph::LineSeg {
                    vertical_pos: top,
                    tag: crate::model::paragraph::LineSeg::TAG_SINGLE_SEGMENT_LINE,
                    ..row.clone()
                });
            }
        }
    }
    for (para, rows) in lines {
        core.document.sections[0].paragraphs[para].line_segs = rows;
    }
    let mut core = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
    core.paginate_if_needed();
    core
}

/// 표를 키우거나 줄이면 뒤 글의 저장 자리와 쪽 원점은 옛 표의 것이다 — 저장 줄이 없는 같은 문서와 같은 자리에서 쪽을 나눈다. 저장했다 다시 열어도 같다.
#[test]
fn pages_behind_a_resized_float_do_not_end_at_the_old_page_starts() {
    let (mut core, para, control) = opened(60, 0);
    let last = core.document.sections[0].paragraphs.len() - 1;
    for line in 0..90 {
        core.insert_text_native(0, last + line, 0, &format!("뒤 문단 {line}")).unwrap();
        let end = core.document.sections[0].paragraphs[last + line].text.chars().count();
        core.split_paragraph_native(0, last + line, end, None).unwrap();
    }
    core.paginate_if_needed();
    let mut plain = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
    plain.paginate_if_needed();
    let mut stored = reopened_with_stored_lines(&mut core);
    let real = |core: &DocumentCore| core.document.sections[0].paragraphs[last + 1].line_segs[0].is_file_line();
    assert!(real(&stored) && !real(&plain), "이 시험의 전제");
    let starts = |core: &DocumentCore| -> Vec<(usize, i32)> {
        let mut out = Vec::new();
        for column in core.pagination[0].pages.iter().flat_map(|page| &page.column_contents) {
            let first = column.items.iter().map(PageItem::para_index).find(|p| *p > para);
            if let Some((p, plan)) = first.and_then(|p| Some((p, column.inline_flow_plans.get(&p)?))) {
                out.push((p, hu(core, plan.start)));
            }
        }
        out
    };
    assert_eq!(starts(&stored), starts(&plain), "연 그대로");
    let before = starts(&plain);
    let long = "가나다라마바사 아자차카타파하 ".repeat(40);
    for grow in [true, false] {
        for core in [&mut stored, &mut plain] {
            if grow {
                core.insert_text_in_cell_native(0, para, control, 30, 0, 0, &long).unwrap();
            } else {
                for row in (3..23).rev() {
                    core.delete_table_row_native(0, para, control, row).unwrap();
                }
            }
            core.paginate_if_needed();
        }
        assert_ne!(starts(&plain), before, "이 시험의 전제: 뒤 글이 옮겨진다");
        assert_eq!(starts(&stored), starts(&plain), "키움 {grow}");
    }
}

/// 칸에 글이나 Enter 를 넣었다 그대로 거두면 연 그대로다 — 저장본에 화면의 표 높이나 새로 지은 줄을 적지 않는다(`issue2063`·`issue9673` 0/25).
#[test]
fn typing_and_deleting_the_same_text_saves_the_file_as_it_was() {
    let (mut core, para, control) = opened(60, 0);
    let mut core = reopened_with_stored_lines(&mut core);
    let saved = |core: &DocumentCore| {
        let saved = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
        format!("{:?}", saved.document.sections[0].paragraphs[para])
    };
    let before = saved(&core);
    let long = "가나다라마바사 아자차카타파하 ".repeat(20);
    core.insert_text_in_cell_native(0, para, control, 30, 0, 0, &long).unwrap();
    core.paginate_if_needed();
    assert_ne!(saved(&core), before, "이 시험의 전제");
    core.delete_text_in_cell_native(0, para, control, 30, 0, 0, long.chars().count()).unwrap();
    core.paginate_if_needed();
    assert_eq!(saved(&core), before);
    // 글 끝에 Enter 를 넣었다 합쳐도(편집기의 되돌리기) 같다. 글 가운데의 Enter 는 합친 뒤에도 글자 모양 자리가 하나 남아 연 그대로가 아니다.
    for _ in 0..3 {
        core.split_paragraph_in_cell_native(0, para, control, 30, 0, "행 30".chars().count(), None).unwrap();
    }
    core.paginate_if_needed();
    assert_ne!(saved(&core), before, "이 시험의 전제");
    for _ in 0..3 {
        core.merge_paragraph_in_cell_native(0, para, control, 30, 1).unwrap();
    }
    core.paginate_if_needed();
    assert_eq!(saved(&core), before);
}

/// 길을 따로 고르지 않고 연 문서(제품)에서도 그렇다. '파일에서 온 줄' 표지를 되돌리는 자리가 따로 고른 길만 읽어 기본값을 '모두 꺼짐'으로 보았다(공개 문서 `pr-1674`: 표 뒤 세 줄이 1 위로 적혔다).
#[test]
fn a_document_as_the_product_opens_it_is_saved_as_it_was_after_an_edit_taken_back() {
    let bytes = std::fs::read(format!("{}/samples/hwpx/pr-1674.hwpx", env!("CARGO_MANIFEST_DIR"))).unwrap();
    let opened = || DocumentCore::from_bytes(&bytes).unwrap();
    let mut core = opened();
    core.insert_text_in_cell_native(0, 1, 0, 0, 0, 0, "가").unwrap();
    core.delete_text_in_cell_native(0, 1, 0, 0, 0, 0, 1).unwrap();
    assert!(core.export_hwpx_native().unwrap() == opened().export_hwpx_native().unwrap());
}

/// 표 뒤 빈 줄의 높이에는 그 줄에 놓인 표 부호의 글자 모양도 든다(한/글 2022 저장 줄 지운 `pr-1674` 문단 27: 14pt 부호 + 11pt 끝 = 1,400).
#[test]
fn the_line_below_a_float_is_as_tall_as_the_code_of_its_table() {
    let (mut core, para, control) = opened(3, 0);
    let gap = |core: &DocumentCore| {
        let placed = pieces(core, para, control);
        placed[0].1.flow_after - placed[0].1.frame.1 - placed[0].1.record.piece.h
    };
    // 글이 있는 줄은 표 아래로 간다. 부호(8유닛)는 문단 맨 앞이다.
    core.insert_text_native(0, para, 0, "\t").unwrap();
    core.paginate_if_needed();
    let after = |core: &DocumentCore| {
        let plans = &core.pagination[0].pages[0].column_contents[0].inline_flow_plans;
        hu(core, plans.get(&(para + 1)).unwrap().start)
    };
    let (plain, above) = (after(&core), gap(&core));
    let host = &mut core.document.sections[0].paragraphs[para];
    let own = host.char_shapes[0].clone();
    let mut big = core.document.doc_info.char_shapes[own.char_shape_id as usize].clone();
    let had = big.base_size;
    big.base_size = had * 2;
    core.document.doc_info.char_shapes.push(big);
    let id = (core.document.doc_info.char_shapes.len() - 1) as u32;
    let host = &mut core.document.sections[0].paragraphs[para];
    host.char_shapes = vec![
        crate::model::paragraph::CharShapeRef { start_pos: 0, char_shape_id: id },
        crate::model::paragraph::CharShapeRef { start_pos: 8, ..own },
    ];
    host.line_segs.clear();
    let mut core = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
    core.paginate_if_needed();
    assert_eq!(gap(&core), above);
    assert!(after(&core) - plain >= had, "{plain} → {}", after(&core));
}

/// 문단의 첫 줄 위끝(단 위끝 기준 HU).
fn first_row_top(core: &DocumentCore, para: usize, plan: &crate::renderer::inline_flow::InlineFlowPlan) -> i32 {
    let before = core.styles.para_style(&core.document.sections[0].paragraphs[para]).spacing_before;
    hu(core, crate::renderer::typeset::inline_flow::row_top(plan, 0, plan.text_spacing_before.unwrap_or(before), core.dpi))
}

/// 본문 밖(가로 오프셋)에 놓인 표는 뒤 문단을 밀지 않는다(한/글 2022 조판 회귀 `A-fe48f44fbe05`).
#[test]
fn a_float_beside_the_column_does_not_push_the_next_paragraph() {
    let (mut core, para, control) = opened(3, 0);
    let after = |core: &DocumentCore| {
        let column = &core.pagination[0].pages[0].column_contents[0];
        column.inline_flow_plans.get(&(para + 1)).map(|plan| first_row_top(core, para + 1, plan)).unwrap()
    };
    let below = after(&core);
    let Control::Table(table) = &mut core.document.sections[0].paragraphs[para].controls[control] else { panic!("표가 아니다") };
    table.common.horizontal_offset = 70_000;
    let mut core = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
    core.paginate_if_needed();
    let placed = pieces(&core, para, control);
    assert_eq!(placed.len(), 1);
    // 앞 문단 한 줄, 앵커 줄 한 줄 다음이다. 표 위끝(바깥 여백 앞)이 앵커 줄의 위끝이다.
    let line = placed[0].1.frame.1 - 283;
    assert_eq!(after(&core), 2 * line);
    assert!(below > 2 * line, "이 시험의 전제: 겹치면 표 아래로 간다");
}

/// 표를 단 여러 줄 문단의 줄은 쪽 끝에서 한 줄씩 나뉜다. 각주·외톨이줄 보호·문단 보호가 걸려도 본문 밖에 놓이는 줄이 없다. 기대값은 한/글 2022
/// 시험지 `n04_lines`·`n05_keep`·`n07_keep3`: 끝 줄만 넘치면 앞줄도, 첫 줄만 남거나 문단 보호면 통째로 놓인 표까지 문단째 다음 쪽이다.
#[test]
fn lines_of_a_table_host_split_at_the_page_end_with_notes_and_protection() {
    // (보호, 줄 수, 표 아래에 드는 줄 수, 앞 쪽에 남는 줄 수). 앞 쪽에 0 줄이면 표도 다음 쪽이다(다음 쪽에는 한 줄이 더 든다).
    let cases = [
        ("", 6, 5, 5),
        ("widowOrphan", 6, 5, 4),
        ("widowOrphan", 3, 2, 0),
        ("widowOrphan", 2, 1, 0),
        ("widowOrphan", 6, 3, 3),
        ("keepLines", 3, 2, 0),
        ("keepLines", 3, 3, 3),
    ];
    for (keep, count, room, stay) in cases {
        let text = (1..=count).map(|at| format!("줄 {at}")).collect::<Vec<_>>().join("\n");
        let (mut core, para, control) = reopened_with_room_below(&text, 1_000 + 1_600 * (room - 1) + 300);
        if !keep.is_empty() {
            core.apply_para_format_native(0, para, &format!(r#"{{"{keep}":true}}"#)).unwrap();
            core.paginate_if_needed();
        }
        let name = format!("{keep} {count}줄 가운데 {room}줄 자리");
        let table = pieces(&core, para, control);
        assert_eq!((table.len(), table[0].0), (1, usize::from(stay == 0)), "{name}: 표의 쪽");
        let count = count as usize;
        let wanted = if stay == 0 { vec![(1, count)] } else { [(0, stay), (1, count - stay)].into_iter().filter(|part| part.1 > 0).collect() };
        assert_eq!(host_rows(&core, para, count), wanted, "{name}");
    }
}

/// 표를 단 문단의 각주는 제 줄이 놓인 쪽에 있고, 그 자리만큼 뒤 줄이 넘어간다. 표가 나뉘면 줄은 모두 마지막 조각 아래로 가고 각주도 그 쪽이다(`n04_lines` a·b·c).
#[test]
fn a_note_in_a_table_host_stays_with_its_line_and_takes_room_from_the_next() {
    let notes = |core: &DocumentCore| -> Vec<usize> {
        core.pagination[0].pages.iter().enumerate().flat_map(|(page, content)| content.footnotes.iter().map(move |_| page)).collect()
    };
    let text = (1..=8).map(|at| format!("줄 {at}")).collect::<Vec<_>>().join("\n");
    // 다섯 줄이 드는 자리: 둘째 줄의 각주는 앞 쪽에 있고 줄은 다섯보다 적게 남는다. 일곱째 줄의 각주는 다음 쪽이고 앞 쪽에는 다섯 줄이 그대로 남는다.
    for (line, page) in [(1, 0), (6, 1)] {
        let (mut core, para, control) = reopened_with_room_below(&text, 1_000 + 1_600 * 4 + 300);
        core.insert_footnote_native(0, para, 4 * line + 3).unwrap();
        core.paginate_if_needed();
        let table = pieces(&core, para, control);
        assert_eq!((table.len(), table[0].0), (1, 0), "{line}");
        let rows = host_rows(&core, para, 8);
        assert_eq!((rows.len(), notes(&core)), (2, vec![page]), "{line}: {rows:?}");
        assert!(if page == 0 { (2..5).contains(&rows[0].1) } else { rows[0].1 == 5 }, "{line}: {rows:?}");
        assert_eq!(rows[0].1 + rows[1].1, 8);
    }
    let (mut core, para, control) = opened(60, 0);
    core.insert_text_native(0, para, 0, &text).unwrap();
    table_first(&mut core, para);
    let mut core = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
    core.insert_footnote_native(0, para, 4 * 3 + 3).unwrap();
    core.paginate_if_needed();
    let last = pieces(&core, para, control).last().unwrap().0;
    assert!(last > 0);
    let rows = host_rows(&core, para, 8);
    assert!(rows[0].0 >= last && rows.iter().map(|part| part.1).sum::<usize>() == 8, "{rows:?}");
    assert_eq!(notes(&core).len(), 1);
}

/// 문단의 줄이 놓인 (쪽, 줄 수). 줄은 빠짐없이 차례대로 한 번씩이고, 모두 본문 안에 그려진다.
fn host_rows(core: &DocumentCore, para: usize, count: usize) -> Vec<(usize, usize)> {
    fn lines(node: &crate::renderer::render_tree::RenderNode, para: usize, out: &mut Vec<f64>) {
        use crate::renderer::render_tree::RenderNodeType;
        match &node.node_type {
            RenderNodeType::TextLine(line) => {
                if line.para_index == Some(para) {
                    out.push(node.bbox.y + node.bbox.height);
                }
            }
            RenderNodeType::Table(_) | RenderNodeType::FootnoteArea => {}
            _ => node.children.iter().for_each(|child| lines(child, para, out)),
        }
    }
    let mut out = Vec::new();
    for (page, content) in core.pagination[0].pages.iter().enumerate() {
        let mut drawn = Vec::new();
        lines(&core.build_page_render_tree(page as u32).unwrap().root, para, &mut drawn);
        let area = &content.layout.column_areas[0];
        let bottom = area.y + area.height;
        assert!(drawn.iter().all(|end| *end <= bottom + 0.5), "{page}쪽 본문 끝 {bottom} 밖의 줄: {drawn:?}");
        if !drawn.is_empty() {
            out.push((page, drawn.len()));
        }
    }
    assert_eq!(out.iter().map(|part| part.1).sum::<usize>(), count, "{out:?}");
    out
}

/// 대기열에서 이어 놓은 마지막 조각이 단을 거의 채우면 뒤 글은 다음 단이다. 조각 위로 올라가거나 본문 밖으로 나가지 않는다(한/글 2022 공개 문서 `issue10520` 저장 줄
/// 지운 판 문단 1218 → 1219: 마지막 조각 아래끝 63,812, 뒤 글은 다음 쪽 앞 간격 1,250).
#[test]
fn text_after_a_piece_that_fills_the_column_goes_on_to_the_next_one() {
    let (mut core, para, control) = opened(1, 500);
    core.apply_para_format_native(0, para + 1, r#"{"spacingBefore":1250}"#).unwrap();
    core.insert_text_native(0, para + 1, 0, "표 뒤 글").unwrap();
    // 행 높이의 배수로 남는 자리(1,098)보다 큰 줄.
    core.apply_char_format_native(0, para + 1, 0, 5, r#"{"fontSize":2000}"#).unwrap();
    let source = core.export_hwpx_native().unwrap();
    let mut moved_on = 0;
    for rows in 86..=106 {
        let mut core = DocumentCore::from_bytes(&source).unwrap();
        for _ in 1..rows {
            core.insert_table_row_native(0, para, control, 0, true).unwrap();
        }
        let mut core = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
        core.paginate_if_needed();
        let last = pieces(&core, para, control).last().cloned().unwrap();
        let row = host_rows(&core, para + 1, 1)[0].0;
        assert!(row >= last.0, "{rows}행: 글 {row}쪽, 마지막 조각 {}쪽", last.0);
        let plan = core.pagination[0].pages[row].column_contents[0].inline_flow_plans.get(&(para + 1)).cloned();
        let top = plan.map(|plan| first_row_top(&core, para + 1, &plan));
        if row == last.0 {
            // 앞 간격은 띠에 묻힌다 — 줄은 조각 바로 아래다.
            let bottom = last.1.frame.1 + last.1.record.piece.h + 283;
            assert!(top.is_some_and(|top| (top - bottom).abs() <= 8), "{rows}행: 줄 {top:?} 조각 {bottom}");
        } else {
            moved_on += 1;
        }
    }
    assert!(moved_on > 0, "이 시험의 전제: 조각이 단을 채우는 행 수가 있다");
}

/// 쪽 나눔이 읽는 사본에서도 새 길로 놓을 떠 있는 표의 칸은 원본이다 — 사본의 줄은 옛 길을 위해 다시 지은 것이라 같은 한도에서 다른 높이가 나온다. 옛 길로 가는 표는
/// 그대로 둔다(한/글 2022 공개 문서 `issue1891` 문단 212: 첫 조각 55,942, 사본으로 짜면 56,612).
#[test]
fn the_paging_copy_of_a_float_keeps_the_cells_of_the_document() {
    let (mut core, para, control) = opened(3, 0);
    let copied = |core: &DocumentCore| {
        let source = &core.document.sections[0].paragraphs;
        let mut copy = source.clone();
        let cell = |list: &mut Vec<crate::model::paragraph::Paragraph>| -> usize {
            let Control::Table(table) = &mut list[para].controls[control] else { panic!("표가 아니다") };
            let lines = &mut table.cells[0].paragraphs[0].line_segs;
            lines.push(crate::model::paragraph::LineSeg { line_height: 9_000, ..Default::default() });
            lines.len()
        };
        let added = cell(&mut copy);
        if let Some(tables) = core.record_tables(0) {
            tables.restore_float_cells(source, &mut copy);
        }
        let lines = |list: &[crate::model::paragraph::Paragraph]| match &list[para].controls[control] {
            Control::Table(table) => table.cells[0].paragraphs[0].line_segs.len(),
            _ => 0,
        };
        (lines(&copy), lines(source), added)
    };
    let (kept, own, _) = copied(&core);
    assert_eq!(kept, own);
}

/// 저장된 때 쪽 맨 위에 있던 표 문단이, 앞 표가 자라 앞 문단의 줄과 같은 쪽에 오면 표는 그 줄 아래다. 저장된 자리(쪽 맨 위)에 두면 앞 글 위에 얹힌다(공개 문서
/// `rowbreak-problem-pages` 1/2/0 에 행 하나: 문단 11 의 떠 있는 표와 글자처럼 표가 문단 10 의 줄 위, 한/글 2022 는 그 아래).
#[test]
fn a_stored_table_position_over_the_text_before_it_is_not_used() {
    let mut met = 0;
    for fill in 0..12 {
        let (mut core, para, control) = opened(60, 0);
        let last = core.document.sections[0].paragraphs.len() - 1;
        let filler = 24 + fill;
        for line in 0..filler {
            core.insert_text_native(0, last + line, 0, &format!("뒤 문단 {line}")).unwrap();
            let end = core.document.sections[0].paragraphs[last + line].text.chars().count();
            core.split_paragraph_native(0, last + line, end, None).unwrap();
        }
        let made = core.create_table_native(0, last + filler, 0, 1, 1).unwrap();
        let (host, index) = (number(&made, "paraIdx"), number(&made, "controlIdx"));
        let own = &mut core.document.sections[0].paragraphs[host];
        let Control::Table(table) = &mut own.controls[index] else { panic!("표가 아니다") };
        table.common.treat_as_char = true;
        let mut float = table.clone();
        float.common.treat_as_char = false;
        float.common.text_wrap = TextWrap::TopAndBottom;
        float.common.vert_rel_to = VertRelTo::Para;
        float.common.flow_with_text = true;
        float.common.vertical_offset = 0;
        own.controls.push(Control::Table(float));
        let mut core = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
        core.paginate_if_needed();
        // 떠 있는 표가 위, 글자처럼 표의 줄이 그 아래인 문단의 저장 줄(한/글이 적는 꼴).
        let own = &mut core.document.sections[0].paragraphs[host];
        let Control::Table(float) = &own.controls[index] else { panic!("표가 아니다") };
        let height = float.common.height as i32 + 2 * 283;
        own.line_segs = vec![crate::model::paragraph::LineSeg {
            vertical_pos: height,
            line_height: height,
            text_height: height,
            baseline_distance: height * 85 / 100,
            line_spacing: 600,
            segment_width: 42_520,
            tag: crate::model::paragraph::LineSeg::TAG_SINGLE_SEGMENT_LINE,
            ..Default::default()
        }];
        let mut core = reopened_with_stored_lines(&mut core);
        let opens = |core: &DocumentCore| {
            let columns = core.pagination[0].pages.iter().flat_map(|page| &page.column_contents);
            columns.filter_map(|column| column.items.first()).any(|item| item.para_index() == host)
        };
        if !opens(&core) {
            continue;
        }
        for _ in 0..3 {
            core.insert_table_row_native(0, para, control, 30, true).unwrap();
        }
        core.paginate_if_needed();
        for page in core.pagination[0].pages.iter().flat_map(|page| &page.column_contents) {
            let Some(at) = page.items.iter().position(|item| item.para_index() == host) else { continue };
            let Some(before) = at.checked_sub(1).and_then(|at| page.inline_flow_plans.get(&page.items[at].para_index())) else { continue };
            let row = before.text_rows.as_ref().unwrap().last().unwrap();
            let bottom = hu(&core, before.end) - row.line_spacing;
            // 두 표가 한 문단이어도 새 길이 놓으므로 조각의 기록에서 읽는다(표 틀의 위끝).
            let floats = page.placement_records.iter().filter(|(key, record)| key.0 == host && record.piece.is_some());
            for top in floats.filter_map(|(_, record)| Some(record.piece.as_ref()?.frame.1)) {
                assert!(top >= bottom - 8, "앞 글 {filler}: 표 {top} 이 앞 줄 아래끝 {bottom} 위");
                met += 1;
            }
        }
    }
    assert!(met > 0, "이 시험의 전제: 쪽 맨 위의 표 문단이 앞 글과 같은 쪽에 온다");
}

/// 칸 안에 표가 든 표를 단 문단의 글도 보통 표를 단 문단처럼 한 줄씩 나뉜다. 줄 계획이 이런 문단을 받지 않으면 글이 통째로 놓여 본문 밖으로 나간다(9단계와 6단계를 함께
/// 켰을 때만 드러난다).
#[test]
fn lines_of_a_host_whose_table_holds_a_table_split_at_the_page_end() {
    let text = (1..=60).map(|at| format!("줄 {at}")).collect::<Vec<_>>().join("\n");
    let (mut core, para, control) = opened(3, 0);
    core.insert_text_native(0, para, 0, &text).unwrap();
    table_first(&mut core, para);
    let made = core.create_table_native(0, core.document.sections[0].paragraphs.len() - 1, 0, 1, 1).unwrap();
    let (at, index) = (number(&made, "paraIdx"), number(&made, "controlIdx"));
    let Control::Table(mut inner) = core.document.sections[0].paragraphs[at].controls[index].clone() else { panic!("표가 아니다") };
    inner.common.treat_as_char = true;
    let Control::Table(table) = &mut core.document.sections[0].paragraphs[para].controls[control] else { panic!("표가 아니다") };
    let host = &mut table.cells[0].paragraphs[0];
    host.text.clear();
    host.char_offsets.clear();
    host.char_count = 9;
    host.line_segs.clear();
    host.controls = vec![Control::Table(inner)];
    let mut core = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
    core.paginate_if_needed();
    assert_eq!(pieces(&core, para, control).len(), 1, "이 시험의 전제: 새 길로 놓인다");
    let Control::Table(table) = &core.document.sections[0].paragraphs[para].controls[control] else { panic!("표가 아니다") };
    assert!(table.cells[0].paragraphs[0].controls.iter().any(|c| matches!(c, Control::Table(_))), "이 시험의 전제");
    let rows = host_rows(&core, para, 60);
    assert!(rows.len() == 2 && rows[0].0 == 0 && rows[0].1 > 20, "{rows:?}");
}

/// 한 문단에 떠 있는 표가 몇 쪽 치가 들어도 차례대로 한 쪽씩 놓인다. 기다린 단까지 세어 멈추면 남은 표가 모두 한 쪽의 종이 밖에 놓인다(한/글 2022 시험지 `u9`~`u20`: 나누지 않는
/// 반 쪽 표 n 개 = n 쪽, 뒤 문단은 첫 쪽). 대기열을 비우는 고리의 한도(128 단)도 넘는다.
#[test]
fn floats_of_one_paragraph_wait_their_turn_however_many_pages_it_takes() {
    for count in [12, 140] {
        let (mut core, para, control) = opened(3, 0);
        let host = &mut core.document.sections[0].paragraphs[para];
        let Control::Table(table) = &mut host.controls[control] else { panic!("표가 아니다") };
        table.page_break = TablePageBreak::None;
        table.cells.iter_mut().for_each(|cell| cell.height = 12_000);
        table.common.height = 36_000;
        let table = host.controls[control].clone();
        host.controls.extend(std::iter::repeat_n(table, count - 1));
        host.char_count += 8 * (count as u32 - 1);
        let mut core = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
        core.paginate_if_needed();
        let height = hu(&core, core.pagination[0].pages[0].layout.column_areas[0].height);
        assert_eq!(core.pagination[0].pages.len(), count);
        for index in 0..count {
            let placed = pieces(&core, para, control + index);
            assert_eq!((placed.len(), placed[0].0), (1, index), "{count}개 가운데 {index}");
            let own = &placed[0].1;
            assert!(own.frame.1 + own.record.piece.h <= height, "{count}개 가운데 {index}: {:?}", own.frame);
        }
        let first = &core.pagination[0].pages[0].column_contents[0].items;
        assert!(first.iter().any(|item| item.para_index() == para + 1), "뒤 문단은 첫 쪽이다");
    }
}

/// 떠 있는 표가 저장된 때보다 커서 뒤 글이 저장된 쪽 나눔보다 먼저 차면, 넘친 줄로 연 쪽을 옛 쪽 원점(저장 자리 0)에서 또 끝내지 않는다. 저장 줄이 없는 같은 문서와 같은 자리에서 쪽을
/// 나누고 모든 줄이 본문 안에 있다(시험지 `w02_text` 표 나누기 → 저장 → 다시 열기: 한/글 2022 5쪽 ↔ 넘친 한 줄만 든 쪽이 하나 더).
#[test]
fn a_page_opened_by_overflow_does_not_end_at_the_page_start_it_already_passed() {
    let starts = |core: &DocumentCore| -> Vec<(usize, usize)> {
        let columns = core.pagination[0].pages.iter().flat_map(|page| &page.column_contents);
        let first = |item: &PageItem| match item {
            PageItem::PartialParagraph { para_index, start_line, .. } => (*para_index, *start_line),
            item => (item.para_index(), 0),
        };
        columns.filter_map(|column| column.items.first().map(first)).collect()
    };
    // 옛 쪽은 문단 사이에서, 새 쪽은 문단 가운데 줄에서 열린 것.
    let mut inside = 0;
    for (pad, grown) in (0..4).flat_map(|pad| [12, 60].map(|grown| (pad, grown))) {
        let (mut core, para, control) = opened(20, 0);
        for _ in 0..pad {
            core.split_paragraph_native(0, 0, 0, None).unwrap();
        }
        let para = para + pad;
        let last = core.document.sections[0].paragraphs.len() - 1;
        let text = "여러 줄에 걸치는 뒤 문단의 글이다. ".repeat(6);
        for line in 0..40 {
            core.insert_text_native(0, last + line, 0, &text).unwrap();
            let end = core.document.sections[0].paragraphs[last + line].text.chars().count();
            core.split_paragraph_native(0, last + line, end, None).unwrap();
        }
        let mut core = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
        core.paginate_if_needed();
        assert_eq!(pieces(&core, para, control).len(), 1, "이 시험의 전제");
        let small = starts(&core);
        // 지금 쪽 나눔 그대로의 저장 줄. 모든 줄의 걸음은 1,600 이다.
        let mut stored = std::collections::BTreeMap::<usize, Vec<crate::model::paragraph::LineSeg>>::new();
        for (page, content) in core.pagination[0].pages.iter().enumerate() {
            let column = &content.column_contents[0];
            let mut top = if page == 0 { hu(&core, column.inline_flow_plans.get(&last).unwrap().start) } else { 0 };
            for item in &column.items {
                let at = item.para_index();
                let lines = &core.document.sections[0].paragraphs[at].line_segs;
                let rows = match item {
                    PageItem::PartialParagraph { start_line, end_line, .. } => *start_line..*end_line,
                    PageItem::FullParagraph { .. } if at >= last => 0..lines.len(),
                    _ => continue,
                };
                for row in rows {
                    let tag = crate::model::paragraph::LineSeg::TAG_SINGLE_SEGMENT_LINE;
                    stored.entry(at).or_default().push(crate::model::paragraph::LineSeg { vertical_pos: top, tag, ..lines[row].clone() });
                    top += 1_600;
                }
            }
        }
        core.insert_text_in_cell_native(0, para, control, 9, 0, 0, &"가나다라마바사 ".repeat(grown)).unwrap();
        let open = |core: &DocumentCore| {
            let mut core = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
            core.paginate_if_needed();
            core
        };
        let plain = open(&core);
        for (at, lines) in stored {
            core.document.sections[0].paragraphs[at].line_segs = lines;
        }
        let stored = open(&core);
        let real = |core: &DocumentCore| core.document.sections[0].paragraphs[last + 1].line_segs[0].is_file_line();
        assert!(real(&stored) && !real(&plain), "이 시험의 전제");
        assert_eq!(starts(&stored), starts(&plain), "앞 {pad} · 키움 {grown}: 표가 작던 때 {small:?}");
        inside += usize::from(small[1].1 == 0 && starts(&plain)[1].1 > 0);
        for at in last..last + 40 {
            host_rows(&stored, at, stored.document.sections[0].paragraphs[at].line_segs.len());
        }
    }
    assert!(inside > 0, "이 시험의 전제");
}

/// 쪽 아래에서 잘린 글 앞 표의 남은 행은 다음 쪽 위쪽에 다른 표가 있어도 모두 그린다. 겹치는 행을 빼면 그 글이 어느 쪽에도 없다(공개 문서 `issue4514` 표 0/217 을 고쳐 저장한 것).
#[test]
fn rows_of_an_overlay_table_left_for_the_next_page_are_drawn_over_a_table_there() {
    let (mut core, para, control) = opened(8, 0);
    let host = &mut core.document.sections[0].paragraphs[para];
    let Control::Table(table) = &mut host.controls[control] else { panic!("표가 아니다") };
    table.common.text_wrap = TextWrap::InFrontOfText;
    table.cells.iter_mut().for_each(|cell| cell.height = 3_000);
    table.common.height = 24_000;
    for _ in 0..32 {
        core.split_paragraph_native(0, 0, 0, None).unwrap();
    }
    // 표가 시작한 쪽을 채우고 다음 쪽 둘째 줄에 표 하나.
    let after = para + 33;
    for _ in 0..12 {
        core.split_paragraph_native(0, after, 0, None).unwrap();
    }
    let made = core.create_table_native(0, after + 11, 0, 1, 1).unwrap();
    let own = number(&made, "paraIdx");
    let mut core = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
    core.paginate_if_needed();
    let tree = |page: u32| core.build_page_render_tree(page).unwrap().root.to_json();
    // 글은 낱말마다 갈려 그려진다 — 행마다 하나인 '행'을 센다.
    let drawn = |page: u32| tree(page).matches("행").count();
    let (first, next) = (drawn(0), drawn(1));
    assert!(first > 0 && first < 6, "이 시험의 전제: 표가 쪽 아래에서 잘린다 {first} {next}");
    let items = &core.pagination[0].pages[1].column_contents[0].items;
    assert!(items.iter().any(|item| item.para_index() == own), "이 시험의 전제: 다음 쪽에 표가 있다");
    assert_eq!(first + next, 8, "안 그려진 행이 있다: {first} + {next}");
}

/// `core` 를 저장했다 다시 연 것(새 길 켬).
fn reopened(core: &DocumentCore) -> DocumentCore {
    let mut core = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
    core.paginate_if_needed();
    core
}
fn stored_line(top: i32, width: i32) -> crate::model::paragraph::LineSeg {
    crate::model::paragraph::LineSeg {
        vertical_pos: top,
        line_height: 1_000,
        text_height: 1_000,
        baseline_distance: 850,
        line_spacing: 600,
        segment_width: width,
        tag: crate::model::paragraph::LineSeg::TAG_SINGLE_SEGMENT_LINE,
        ..Default::default()
    }
}
/// 문단이 놓인 (쪽, 첫 줄 위끝).
fn seat(core: &DocumentCore, at: usize) -> (usize, i32) {
    let pages = core.pagination[0].pages.iter().enumerate();
    let found = pages.filter_map(|(page, content)| {
        let plan = content.column_contents[0].inline_flow_plans.get(&at)?;
        Some((page, hu(core, plan.start) + plan.text_rows.as_ref()?.first()?.vertical_pos))
    });
    let mut found = found;
    found.next().unwrap_or_else(|| panic!("문단 {at} 의 줄이 없다"))
}

/// 저장된 때보다 본문이 아래에 놓여(앞 표의 높이가 저장 줄에 없다) 떠 있는 표가 다음 쪽으로 넘치면(통째 또는 나뉘어), 표가 앞 쪽에서 끝났던 때 새 쪽을 열던 뒤 문단은 표 바로 아래에
/// 이어진다. 옛 쪽 원점을 따르면 표만 든 쪽이 하나 생긴다(시험지 `w05_two` 앞 문단에 200자: 한/글 2022 문단 43 이 7,800 · `w19_mix` 표에 Enter 열넷: 24,802).
#[test]
fn text_goes_on_below_a_table_pushed_out_of_its_old_page() {
    for (count, rows) in [(36usize, 3u16), (32, 12)] {
        let (mut core, first, _) = opened(3, 0);
        let last = core.document.sections[0].paragraphs.len() - 1;
        for line in 0..count {
            core.insert_text_native(0, last + line, 0, &format!("사이 문단 {line}")).unwrap();
            let end = core.document.sections[0].paragraphs[last + line].text.chars().count();
            core.split_paragraph_native(0, last + line, end, None).unwrap();
        }
        let host = last + count;
        core.insert_text_native(0, host, 0, "표 뒤 문단").unwrap();
        let (other, at, _) = opened(rows, 0);
        let paragraphs = &mut core.document.sections[0].paragraphs;
        paragraphs.insert(host, other.document.sections[0].paragraphs[at].clone());
        // 첫 표(4,412)와 둘째 표가 앞 쪽에 드는 때의 저장 줄.
        paragraphs[0].line_segs = vec![stored_line(0, 42_520)];
        paragraphs[first].line_segs = vec![stored_line(1_600, 0)];
        for line in 0..count {
            paragraphs[last + line].line_segs = vec![stored_line(1_600 * (line as i32 + 1) + 4_412, 42_520)];
        }
        paragraphs[host].line_segs = vec![stored_line(1_600 * (count as i32 + 1) + 4_412, 0)];
        paragraphs[host + 1].line_segs = vec![stored_line(0, 42_520)];
        let mut core = reopened(&core);
        // 앞에 두 문단을 넣어 표를 다음 쪽으로 넘긴다.
        for _ in 0..2 {
            core.split_paragraph_native(0, last, 0, None).unwrap();
        }
        core.paginate_if_needed();
        let host = host + 2;
        for core in [&core, &reopened(&core)] {
            let placed = pieces(core, host, 0);
            let own = placed.last().unwrap();
            assert_eq!(own.0, 1, "{rows}행 이 시험의 전제: 표가 다음 쪽으로 넘친다");
            let (page, top) = seat(core, host + 1);
            let bottom = own.1.frame.1 + own.1.record.piece.h + 283;
            assert!(page == 1 && (top - bottom).abs() <= 2, "{rows}행: 뒤 문단 {page}쪽 {top}, 표 아래끝 {bottom}");
            assert_eq!(core.pagination[0].pages.len(), 2);
        }
    }
}

/// 통째로 다음 쪽에 간 표가 연 단에서 뒤 문단은 저장된 자리가 맞든 어긋나든 표 바로 아래에 선다. 고치지 않은 문서라 단은 저장된 쪽을 떠나지 않는다(`edited_flow`) — 앞 쪽이 저장된
/// 때보다 가라앉아 있다고 떠나면 한/글과 맞던 뒤 쪽들이 밀린다(한/글 2022 기록: 공개 125문서에서 그렇게 읽던 15곳 가운데 12곳이 저장 자리 = 실제 자리).
#[test]
fn text_below_a_table_that_opens_a_page_follows_the_table_wherever_it_was_stored() {
    for off in [0, 6_000] {
        let count = 37usize;
        let (mut core, first, _) = opened(3, 0);
        let last = core.document.sections[0].paragraphs.len() - 1;
        for line in 0..count {
            core.insert_text_native(0, last + line, 0, &format!("사이 문단 {line}")).unwrap();
            let end = core.document.sections[0].paragraphs[last + line].text.chars().count();
            core.split_paragraph_native(0, last + line, end, None).unwrap();
        }
        let host = last + count;
        core.insert_text_native(0, host, 0, "표 뒤 문단").unwrap();
        let (other, at, _) = opened(3, 0);
        let paragraphs = &mut core.document.sections[0].paragraphs;
        paragraphs.insert(host, other.document.sections[0].paragraphs[at].clone());
        // 첫 표의 높이가 빠진 저장 줄 — 앞 쪽의 글이 모두 저장 자리보다 아래에 놓인다.
        paragraphs[0].line_segs = vec![stored_line(0, 42_520)];
        paragraphs[first].line_segs = vec![stored_line(1_600, 0)];
        for line in 0..count {
            paragraphs[last + line].line_segs = vec![stored_line(1_600 * (line as i32 + 1), 42_520)];
        }
        paragraphs[host].line_segs = vec![stored_line(1_600 * (count as i32 + 1), 0)];
        paragraphs[host + 1].line_segs = vec![stored_line(0, 42_520)];
        let own = pieces(&reopened(&core), host, 0)[0].clone();
        assert_eq!(own.0, 1, "이 시험의 전제: 표가 통째로 다음 쪽에 있다");
        let bottom = own.1.frame.1 + own.1.record.piece.h + 283;
        core.document.sections[0].paragraphs[host + 1].line_segs = vec![stored_line(bottom + off, 42_520)];
        crate::renderer::layout_trace_log::start();
        let core = reopened(&core);
        let events = crate::renderer::layout_trace_log::finish();
        let moved = events.iter().any(|event| event.op == "movedByFloat" && event.pi == Some(host + 1));
        assert!(!moved, "어긋남 {off}: 연 그대로인 문서의 단은 저장된 쪽을 떠나지 않는다");
        let (page, top) = seat(&core, host + 1);
        assert!(page == 1 && (top - bottom).abs() <= 2, "어긋남 {off}: {page}쪽 {top}, 표 아래끝 {bottom}");
    }
}

/// 앞 문단을 합치거나 지운 편집은 뒤 앵커 줄과 글 줄의 저장 자리를 줄어든 만큼 아래로 틀리게 적는다. 앞 문단 끝에 이어지지 않고 더 아래에 적힌 줄은 다른 조판의 것이라 표는 앞 글 바로
/// 아래에 놓인다(시험지 `w01`: 앵커 44,560 으로 적힘, 한/글 2022 28,720).
#[test]
fn a_table_below_merged_paragraphs_follows_the_text() {
    for wrong in [5_940, 0] {
        let (mut core, para, control) = opened(4, 0);
        for _ in 0..6 {
            core.split_paragraph_native(0, 0, 0, None).unwrap();
        }
        let host = para + 6;
        for line in 0..4 {
            core.insert_text_native(0, host + 1 + line, 0, &format!("뒤 문단 {line}")).unwrap();
            let end = core.document.sections[0].paragraphs[host + 1 + line].text.chars().count();
            core.split_paragraph_native(0, host + 1 + line, end, None).unwrap();
        }
        core.paginate_if_needed();
        let plain = reopened(&core);
        let height = pieces(&plain, host, control)[0].1.record.piece.h + 566;
        let paragraphs = &mut core.document.sections[0].paragraphs;
        for at in 0..host {
            paragraphs[at].line_segs = vec![stored_line(at as i32 * 1_600, 42_520)];
        }
        let anchor = host as i32 * 1_600;
        paragraphs[host].line_segs = vec![stored_line(anchor + wrong, 0)];
        for line in 0..4 {
            paragraphs[host + 1 + line].line_segs = vec![stored_line(anchor + wrong + height + line as i32 * 1_600, 42_520)];
        }
        let core = reopened(&core);
        let own = pieces(&core, host, control)[0].1.clone();
        assert_eq!(own.frame.1, anchor + 283, "틀린 몫 {wrong}");
        assert_eq!(own.frame, pieces(&plain, host, control)[0].1.frame);
        for line in 0..4 {
            let (now, other) = (seat(&core, host + 1 + line), seat(&plain, host + 1 + line));
            assert!(now.0 == other.0 && (now.1 - other.1).abs() <= 2, "틀린 몫 {wrong}, 뒤 문단 {line}: {now:?} ↔ {other:?}");
        }
    }
}

/// 쪽에서 잘린 글 앞 표의 행은 선언 높이를 두 조각이 나눠 갖는다: 첫 몫 = 내용과 쪽 끝 − 100 가운데 큰 것, 나머지 = 선언 − 첫 몫. 내용이 다 들고 남은 선언이 1,280 이하면 그 행은 이
/// 쪽에서 닫힌다(한/글 2022 기록 `issue4514` 0/578: 63,849 + 9,059 = 72,908, 0/294: 7,159 로 닫힘).
#[test]
fn a_cut_row_of_an_overlay_table_shares_its_declared_height() {
    let cut = |over: i32, lines: usize| {
        let (mut core, para, control) = opened(3, 0);
        for _ in 0..20 {
            core.split_paragraph_native(0, 0, 0, None).unwrap();
        }
        let host = para + 20;
        for line in 1..lines {
            core.split_paragraph_in_cell_native(0, host, control, 1, 0, 0, None).unwrap();
            assert!(line > 0);
        }
        core.paginate_if_needed();
        let Control::Table(table) = &mut core.document.sections[0].paragraphs[host].controls[control] else { panic!("표가 아니다") };
        table.common.text_wrap = TextWrap::InFrontOfText;
        table.cells[0].height = 3_000;
        let first = 3_000;
        // 둘째 행이 이 쪽에서 받을 수 있는 높이: 단 끝 − 1 − 문단 위끝 − 바깥 여백 − 첫 행 − 100.
        let height = (core.pagination[0].pages[0].layout.column_areas[0].height * 7200.0 / core.dpi).round() as i32;
        let band = height - 1 - host as i32 * 1_600 - 566 - first - 100;
        table.cells[1].height = (band + over) as u32;
        table.common.height = (first + band + over + table.cells[2].height as i32) as u32;
        let core = reopened(&core);
        // 조각마다 (행, 이 조각에서의 높이).
        let rows = |piece: &PlacedPiece| {
            let own = &piece.record.piece;
            (0..own.rows.len()).map(|at| (own.rows[at].row, own.rows.get(at + 1).map_or(own.h, |next| next.y) - own.rows[at].y)).collect::<Vec<_>>()
        };
        let pieces: Vec<_> = pieces(&core, host, control).iter().map(|(_, piece)| rows(piece)).collect();
        (band, pieces)
    };
    // 글이 두 쪽에 나뉜다.
    let (band, pieces) = cut(20_000, 30);
    let (own, rest) = (*pieces[0].last().unwrap(), pieces[1][0]);
    assert!(own.0 == 1 && (own.1 - band).abs() <= 3, "{pieces:?} ↔ {band}");
    assert!(rest.0 == 1 && (rest.1 - 20_000).abs() <= 3, "{pieces:?}");
    // 글은 다 들고 선언만 조금 넘친다.
    let (band, pieces) = cut(900, 1);
    let own = *pieces[0].last().unwrap();
    assert!(own.0 == 1 && (own.1 - band).abs() <= 3, "{pieces:?} ↔ {band}");
    assert_eq!(pieces[1][0].0, 2, "다음 쪽은 다음 행부터다");
}
