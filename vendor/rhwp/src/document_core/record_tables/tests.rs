//! 새 길의 측정·앉히기·그리기가 한 값을 쓰는지 보는 일관성 시험. 한/글 값과 견주는 일은 `list_layout/tests` 와 판정 도구가 한다.
use crate::document_core::DocumentCore;
use crate::model::control::Control;
use crate::model::header_footer::Header;
use crate::model::paragraph::Paragraph;
use crate::model::table::Table;
use crate::renderer::height_measurer::{HeightMeasurer, MeasuredTable};
use crate::renderer::list_layout::{reset_tallies, tallies, TableRoute};
use crate::renderer::pagination::PageItem;

/// 받침은 새 길을 끈 채로 돌려준다 — 끈 결과가 대조군이고, 시험이 문서를 고친 뒤 켜면 처음부터 다시 짠다(이미 켜져 있으면 아무 일도 하지 않는다).
fn sample(name: &str) -> DocumentCore {
    let path = format!("{}/samples/hwpx/{name}", env!("CARGO_MANIFEST_DIR"));
    let mut core = DocumentCore::from_bytes(&std::fs::read(path).unwrap()).unwrap();
    core.set_table_route(0);
    core
}
fn trees(core: &DocumentCore) -> Vec<String> {
    (0..core.page_count()).map(|page| core.build_page_render_tree(page).unwrap().root.to_json()).collect()
}
fn stats(core: &DocumentCore) -> serde_json::Value {
    serde_json::from_str(&core.table_route_stats()).unwrap()
}
/// 그린 표 = 새 길로 보낸 표이고, 0 이어야 하는 셈이 모두 0 이다. 보낸 표의 수를 돌려준다.
fn assert_joined(core: &DocumentCore, name: &str) -> u64 {
    let stats = stats(core);
    assert_eq!(stats["painted"], stats["record"], "{name}");
    for zero in tallies().iter().map(|(zero, _)| *zero).chain(["cell_count_split", "inline_split", "route_split"]) {
        assert_eq!(stats[zero], 0, "{name} {zero}");
    }
    stats["record"].as_u64().unwrap()
}
fn inline_tables(paragraphs: &mut [Paragraph]) -> impl Iterator<Item = &mut Table> {
    paragraphs.iter_mut().flat_map(|p| &mut p.controls).filter_map(|c| match c {
        Control::Table(table) if table.common.treat_as_char => Some(&mut **table),
        _ => None,
    })
}
/// 본문 `at` 번째 문단이 글자처럼 표(`rows`×2)인 문서.
fn with_inline_table(at: usize, rows: u16) -> DocumentCore {
    let mut core = DocumentCore::new_empty();
    core.set_table_route(0);
    core.create_blank_document_native().unwrap();
    let made: serde_json::Value = serde_json::from_str(&core.create_table_native(0, 0, 0, rows, 2).unwrap()).unwrap();
    let from = made["paraIdx"].as_u64().unwrap() as usize;
    let paragraphs = &mut core.document.sections[0].paragraphs;
    inline_or_make(&mut paragraphs[from]);
    assert!(from <= at);
    for _ in from..at {
        paragraphs.insert(from, Paragraph { controls: Vec::new(), ..paragraphs[from].clone() });
    }
    assert_eq!(paragraphs.iter().position(has_table), Some(at));
    core.recompose_section(0);
    core.paginate();
    core
}
fn has_table(p: &Paragraph) -> bool {
    p.controls.iter().any(|c| matches!(c, Control::Table(_)))
}
fn inline_or_make(host: &mut Paragraph) {
    for control in &mut host.controls {
        if let Control::Table(table) = control {
            table.common.treat_as_char = true;
        }
    }
}

/// 새 길로 짠 표의 자리와 뒤 글은 파일의 선언 높이를 한 번도 읽지 않는다 — 선언 높이를 틀리게 적어도 모든 쪽이 같다. 그린 표는 보낸 표와 같고,
/// 스위치를 끄면 처음 쪽으로 돌아온다.
#[test]
fn a_wrong_declared_height_moves_nothing_of_a_new_table() {
    for name in ["2026_oss_rst.hwpx", "business_overview.hwpx", "hcar-001.hwpx", "exam_social-p1.hwpx", "footnote-01.hwpx"] {
        reset_tallies();
        let mut core = sample(name);
        let off = trees(&core);
        core.set_table_route(1);
        let on = trees(&core);
        assert!(assert_joined(&core, name) > 0, "{name}");

        let mut wrong = sample(name);
        for (index, section) in wrong.document.sections.iter_mut().enumerate() {
            for (para, host) in section.paragraphs.iter_mut().enumerate() {
                for (control, owned) in host.controls.iter_mut().enumerate() {
                    let record = core.measured_sections[index].get_measured_table(para, control);
                    if let (Control::Table(table), true) = (owned, record.is_some_and(MeasuredTable::is_record)) {
                        table.common.height += 3_000;
                    }
                }
            }
        }
        wrong.set_table_route(1);
        assert!(trees(&wrong) == on, "{name}");

        core.set_table_route(0);
        assert!(trees(&core) == off, "{name}");
    }
    reset_tallies();
}

/// 머리말 문단의 번호는 본문과 겹친다. 같은 번호에 다른 표가 있어도 머리말은 제 표를 옛 길로, 본문은 제 기록으로 그린다.
#[test]
fn a_header_table_with_the_same_address_keeps_its_own_cells() {
    reset_tallies();
    let mut core = with_inline_table(2, 3);
    let mut other = with_inline_table(2, 5);
    let header = Header { paragraphs: std::mem::take(&mut other.document.sections[0].paragraphs), ..Default::default() };
    core.document.sections[0].paragraphs[0].controls.push(Control::Header(Box::new(header)));
    core.recompose_section(0);
    core.paginate();
    let rows = |core: &DocumentCore| {
        let tree = core.build_page_render_tree(0).unwrap();
        let mut rows = Vec::new();
        let mut left = vec![&tree.root];
        while let Some(node) = left.pop() {
            if let crate::renderer::render_tree::RenderNodeType::Table(table) = &node.node_type {
                rows.push((table.row_count, node.children.len()));
            }
            left.extend(&node.children);
        }
        rows.sort_unstable();
        rows
    };
    let off = rows(&core);
    assert_eq!(off.iter().map(|(rows, _)| *rows).collect::<Vec<_>>(), [3, 5]);
    core.set_table_route(1);
    let on = rows(&core);
    assert_eq!(on.iter().map(|(rows, _)| *rows).collect::<Vec<_>>(), [3, 5]);
    // 머리말의 표는 마디 수까지 그대로다.
    assert_eq!(on[1], off[1]);
    assert_eq!(assert_joined(&core, "머리말"), 1);
    reset_tallies();
}

/// 위·아래 캡션의 글 높이와 간격은 옛 측정과 같은 칸에 든다: 간격은 `total_height` 에만. 표만의 높이는 `cumulative_heights` 의 끝이다. 크기는 쪽
/// 나눔이 끝나면 표에서 사라진다.
#[test]
fn a_measured_record_fills_the_old_fields() {
    use crate::model::shape::{Caption, CaptionDirection};
    for direction in [None, Some(CaptionDirection::Top), Some(CaptionDirection::Bottom), Some(CaptionDirection::Left)] {
        let mut core = with_inline_table(1, 3);
        for table in inline_tables(&mut core.document.sections[0].paragraphs) {
            table.caption = direction.map(|direction| Caption {
                direction,
                width: 8_504,
                spacing: 850,
                paragraphs: vec![Paragraph { text: "가".into(), char_count: 2, char_offsets: vec![0], ..Default::default() }],
                ..Default::default()
            });
        }
        core.recompose_section(0);
        core.paginate();
        let old = core.measured_sections[0].tables[0].clone();
        core.set_table_route(1);
        let new = &core.measured_sections[0].tables[0];
        assert!(new.is_record() && !old.is_record());
        let px = |hu: i32| crate::renderer::hwpunit_to_px(hu, core.dpi);
        let near = |a: f64, b: f64| assert!((a - b).abs() < 1e-6, "{direction:?} {a} {b}");
        near(new.cumulative_heights[3], px(new.whole.as_ref().unwrap().table.record.piece.h));
        assert_eq!(new.row_heights.len(), 3);
        let upright = matches!(direction, Some(CaptionDirection::Top | CaptionDirection::Bottom));
        assert_eq!((new.caption_height > 0.0, old.caption_height > 0.0), (upright, upright));
        let gap = if upright { px(850) } else { 0.0 };
        near(new.total_height, new.cumulative_heights[3] + new.caption_height + gap);
        near(old.total_height, old.cumulative_heights[3] + old.caption_height + gap);
        assert_eq!((new.repeat_header, new.has_header_cells), (old.repeat_header, old.has_header_cells));
        assert_eq!((new.cell_spacing, new.page_break), (old.cell_spacing, old.page_break));
        assert_eq!((&new.row_block_start, &new.row_block_end), (&old.row_block_start, &old.row_block_end));
        assert!(inline_tables(&mut core.document.sections[0].paragraphs).all(|table| table.seat.get().is_none()));
    }
}

/// 칸에 그림을 넣어 길이 바뀐 표는 앞 길의 행 높이를 하한으로 붙들지 않는다.
#[test]
fn rows_of_the_other_route_are_no_floor() {
    let core = with_inline_table(1, 2);
    let old = &core.measured_sections[0].tables[0];
    let mut tall = old.clone();
    tall.row_heights.iter_mut().for_each(|height| *height += 40.0);
    let floored = |now: TableRoute, before: TableRoute| {
        let mut now = MeasuredTable { route: now, ..old.clone() };
        let before = MeasuredTable { route: before, ..tall.clone() };
        HeightMeasurer::floor_rows_to_prev_with_storage(&mut now, &before, 0.0, &crate::storage::Unbounded)
            .unwrap_or_else(|never| match never {});
        now.row_heights == tall.row_heights
    };
    let (legacy, record) = (TableRoute::default(), TableRoute::Record(1));
    assert!(floored(legacy, legacy));
    assert!(!floored(legacy, record) && !floored(record, legacy) && !floored(record, record));
}

/// 새 길에서 넘어온 표에는 하한이 없고, 없는 것은 편집 내내(행 수가 바뀌어도) 이어진다. 처음부터 옛 길인 표의 하한은 전과 같다.
#[test]
fn a_table_from_the_new_route_never_takes_a_grown_row_as_its_floor() {
    let core = with_inline_table(1, 2);
    let old = &core.measured_sections[0].tables[0];
    let made = |route: TableRoute, rows: &[f64]| MeasuredTable { route, row_heights: rows.to_vec(), baseline_row_heights: None, ..old.clone() };
    let steps = |first: MeasuredTable, rows: &[&[f64]]| {
        rows.iter().fold((first, Vec::new()), |(before, mut seen), rows| {
            let mut now = made(TableRoute::default(), rows);
            HeightMeasurer::floor_rows_to_prev_with_storage(&mut now, &before, 0.0, &crate::storage::Unbounded)
                .unwrap_or_else(|never| match never {});
            seen.push(now.row_heights.clone());
            (now, seen)
        }).1
    };
    // 그림 넣음 → 줄임 → 또 줄임 → 행 넣음 → 또 줄임.
    let rows: [&[f64]; 5] = [&[400.0, 20.0], &[84.0, 20.0], &[40.0, 20.0], &[40.0, 20.0, 20.0], &[25.0, 20.0, 20.0]];
    assert_eq!(steps(made(TableRoute::Record(1), &[21.0, 20.0]), &rows), rows);
    // 쪽 나눔을 미룬 동안 길이 바뀐 표에는 높이만 남긴 빈 측정이 있다.
    let gone = MeasuredTable { baseline_row_heights: Some(Vec::new()), ..made(TableRoute::default(), &[]) };
    assert_eq!(steps(gone, &rows), rows);
    let kept = steps(made(TableRoute::default(), &[60.0, 20.0]), &rows[..3]);
    assert_eq!(kept, [[400.0, 20.0], [84.0, 20.0], [60.0, 20.0]]);
}

/// 글자처럼 표는 쪽을 넘어 나뉘지 않는다. 새 길의 표가 조각으로 나오면 셈에 드러난다(조각에는 기록이 없어 `route_mixed` 는 못 본다).
#[test]
fn a_new_inline_table_that_comes_out_in_pieces_is_counted() {
    let mut core = with_inline_table(1, 2);
    let piece = PageItem::PartialTable {
        para_index: 1,
        control_index: core.document.sections[0].paragraphs[1].controls.iter().position(|c| matches!(c, Control::Table(_))).unwrap(),
        start_row: 0,
        end_row: 1,
        is_continuation: false,
        start_cut: Vec::new(),
        end_cut: Vec::new(),
        is_block_split: false,
        start_cut_is_block: false,
        row_cursor_is_nested: false,
        end_row_height_override: None,
        start_row_height_override: None,
        straddle_row_relief: Vec::new(),
        straddle_page_bands: Vec::new(),
        fragment_row_heights: None,
        fragment_block_frames: Vec::new(),
        end_row_owns_stored_frame: false,
    };
    let split = |core: &mut DocumentCore| {
        let items = &mut core.pagination[0].pages[0].column_contents[0].items;
        items.extend([piece.clone(), piece.clone()]);
        let found = stats(core)["inline_split"].as_u64().unwrap();
        found
    };
    assert_eq!(split(&mut core), 0);
    core.set_table_route(1);
    assert_eq!(stats(&core)["inline_split"], 0);
    assert_eq!(split(&mut core), 1);
}

/// 엔진이 문서를 열 때 지은 줄(구현 태그)에는 옛 길로 잰 표 높이가 들어 있다. 새 길에서는 새 높이로 바뀌고 — 줄어드는 것도 — 뒤 줄들이 같은 만큼
/// 옮겨 간다. 파일의 줄은 늘어날 때만 바뀐다(줄어든 저장 줄은 한/글도 받아들인다). px 를 오가며 생긴 1HU 차이는 그대로 둔다.
#[test]
fn a_line_the_engine_built_follows_the_new_height() {
    use crate::model::paragraph::LineSeg;
    let name = "business_overview.hwpx";
    let hosts: Vec<(usize, i32)> = {
        let mut core = sample(name);
        core.set_table_route(1);
        let tables = &core.measured_sections[0].tables;
        let host = |para: usize| &core.document.sections[0].paragraphs[para];
        tables
            .iter()
            .filter(|t| t.is_record() && host(t.para_index).line_segs.len() == 1)
            .map(|t| (t.para_index, t.whole.as_ref().unwrap().size.1))
            .collect()
    };
    assert!(!hosts.is_empty());
    let line_after = |change: i32, tag: u32| {
        let mut core = sample(name);
        for (para, height) in &hosts {
            let line = &mut core.document.sections[0].paragraphs[*para].line_segs[0];
            (line.line_height, line.text_height) = (height + change, height + change);
            line.baseline_distance = (height + change) * 85 / 100;
            line.tag = line.tag & !LineSeg::TAG_IMPLEMENTATION_PROPERTY | tag;
        }
        core.recompose_section(0);
        core.set_table_route(1);
        let shown = core.section_render_paragraphs(0);
        hosts.iter().map(|(para, height)| shown[*para].line_segs[0].line_height - height).collect::<Vec<_>>()
    };
    let engine = LineSeg::TAG_IMPLEMENTATION_PROPERTY;
    let all = |value: i32| vec![value; hosts.len()];
    assert_eq!(line_after(-600, engine), all(0));
    assert_eq!(line_after(600, engine), all(0));
    assert_eq!(line_after(1, engine), all(1));
    assert_eq!(line_after(-600, 0), all(0));
    assert_eq!(line_after(600, 0), all(600));
}

/// 칸에 표를 넣으면 표 전체가 옛 길로 가고, 빼면 새 길로 돌아와 처음 쪽과 같다. 바뀐 문단만 다시 재는 길로 한다.
#[test]
fn a_table_goes_to_the_other_route_and_comes_back() {
    let mut core = with_inline_table(1, 3);
    core.set_table_route(1);
    let first = trees(&core);
    let inner = Control::Table(Box::new(inline_tables(&mut core.document.sections[0].paragraphs).next().unwrap().clone()));
    let put = |core: &mut DocumentCore, control: Option<Control>| {
        let cell = &mut inline_tables(&mut core.document.sections[0].paragraphs).next().unwrap().cells[0].paragraphs[0];
        cell.controls = control.into_iter().collect();
        core.recompose_paragraph(0, 1);
        assert!(core.dirty_paragraphs[0].as_ref().is_some_and(|bits| bits[1] && !bits[0]));
        core.paginate();
        core.measured_sections[0].tables[0].is_record()
    };
    assert!(!put(&mut core, Some(inner)));
    assert!(trees(&core) != first);
    assert_eq!(stats(&core)["route"]["nested_table"], 1);
    assert!(put(&mut core, None));
    assert!(trees(&core) == first);
}

/// [hwpx-cowork] 2026-12-24 표가 자라고 줄 때 표의 줄을 쪽을 나누기 전에 맞추면 쪽을 한 번만 나누고, 쪽 그림·저장 바이트는 나눈 뒤에 맞춰 다시 나눈 것과 같다.
#[test]
fn a_grown_table_is_seated_before_the_pages_are_cut() {
    use crate::document_core::tac_host_rows::SYNCED_LATE;
    let edited = |name: &str, late: bool| {
        SYNCED_LATE.set((late, 0));
        let mut core = sample(name);
        core.convert_to_editable_native().unwrap();
        core.set_table_route(1);
        let host = core.document.sections[0].paragraphs.iter().enumerate().find_map(|(para, host)| {
            let laid = |control: &usize| core.measured_sections[0].get_measured_table(para, *control).is_some_and(MeasuredTable::is_record);
            Some((para, (0..host.controls.len()).find(laid)?))
        });
        let (para, control) = host.unwrap();
        let mut seen = Vec::new();
        for _ in 0..3 {
            core.split_paragraph_in_cell_native(0, para, control, 0, 0, 0, None).unwrap();
            seen.push((trees(&core), core.export_hwpx_native().unwrap()));
        }
        core.merge_paragraph_in_cell_native(0, para, control, 0, 1).unwrap();
        seen.push((trees(&core), core.export_hwpx_native().unwrap()));
        let again = SYNCED_LATE.get().1;
        SYNCED_LATE.set((false, 0));
        (seen, again)
    };
    let mut cut_twice = 0;
    for name in ["2026_oss_rst.hwpx", "business_overview.hwpx", "hcar-001.hwpx", "footnote-01.hwpx"] {
        let (ahead, again) = edited(name, false);
        assert_eq!(again, 0, "{name}");
        let (late, again) = edited(name, true);
        cut_twice += again;
        for (step, (ahead, late)) in ahead.iter().zip(&late).enumerate() {
            assert!(ahead.0 == late.0, "{name} {step} 쪽");
            assert!(ahead.1 == late.1, "{name} {step} 저장");
        }
    }
    assert!(cut_twice >= 4, "{cut_twice}");
}

// ── 쪽 나눔을 미룬 동안의 표 고치기 ──────────────────────────────
const LINE: &str = "앞선 편집의 쪽 나눔이 밀린 채 표를 고친 결과가 바로 짠 결과와 같은지 보려고 여러 줄에 걸치게 넣는 시험 글입니다. ";
const MIDDLE: usize = 90;

/// 여덟 쪽이 넘는 구역의 `MIDDLE` 번 문단에 글자처럼 표(4×3)가 있는 문서. 표 바로 뒤 문단에도 하나 더 있다.
fn long_with_tables() -> DocumentCore {
    static FILE: std::sync::LazyLock<Vec<u8>> = std::sync::LazyLock::new(made_long);
    let mut core = DocumentCore::from_bytes(&FILE).unwrap();
    core.set_table_route(1);
    assert!(core.page_count() >= 8, "{}쪽", core.page_count());
    assert_eq!(stats(&core)["record"], 2);
    core
}
fn made_long() -> Vec<u8> {
    let mut core = DocumentCore::new_empty();
    core.create_blank_document_native().unwrap();
    core.insert_text_native(0, 0, 0, &LINE.repeat(3)).unwrap();
    for index in 1..150 {
        let end = core.document.sections[0].paragraphs[index - 1].text.chars().count();
        core.split_paragraph_native(0, index - 1, end, None).unwrap();
        core.insert_text_native(0, index, 0, &LINE.repeat(3)).unwrap();
    }
    let mut made = with_inline_table(0, 4);
    let mut host = made.document.sections[0].paragraphs.swap_remove(0);
    let Some(Control::Table(table)) = host.controls.iter_mut().find(|c| matches!(c, Control::Table(_))) else { panic!() };
    for (index, cell) in table.cells.iter_mut().enumerate() {
        let mut p = core.document.sections[0].paragraphs[index].clone();
        p.line_segs.clear();
        cell.paragraphs = vec![p; 1 + index % 2];
    }
    for at in [MIDDLE, MIDDLE + 1] {
        core.document.sections[0].paragraphs.insert(at, host.clone());
    }
    core.rebuild_derived_state();
    core.export_hwpx_native().unwrap()
}
/// 앞선 미룸 — 편집기에서 쪽 나눔을 미루는 것들.
fn put_off(core: &mut DocumentCore, how: &str) {
    match how {
        "없음" => {}
        "용지" => {
            core.set_page_def_native(0, r#"{"marginLeft":9000}"#).unwrap();
        }
        "범위 서식" => {
            core.apply_body_range_format((0, 0, 0), (0, 140, 0), r#"{"bold":true}"#, 3, Some(false)).unwrap();
        }
        "각주" => {
            core.insert_footnote_native(0, 10, 3).unwrap();
        }
        _ => unreachable!(),
    }
}
type Edit = (&'static str, fn(&mut DocumentCore, usize, usize));
/// 표의 구조를 바꾸는 명령들(구역 0, 문단, 부호).
const EDITS: &[Edit] = &[
    ("행 둘 지우기", |c, p, t| {
        c.delete_table_row_native(0, p, t, 3).unwrap();
        c.delete_table_row_native(0, p, t, 2).unwrap();
    }),
    ("행 넣기", |c, p, t| drop(c.insert_table_row_native(0, p, t, 1, true).unwrap())),
    ("열 지우기", |c, p, t| drop(c.delete_table_column_native(0, p, t, 1).unwrap())),
    ("열 넣기", |c, p, t| drop(c.insert_table_column_native(0, p, t, 0, true).unwrap())),
    ("셀 합치기", |c, p, t| drop(c.merge_table_cells_native(0, p, t, 0, 0, 3, 1).unwrap())),
    ("셀 나누기", |c, p, t| drop(c.split_table_cell_into_native(0, p, t, 1, 0, 3, 4, true, false).unwrap())),
    ("줄 칸 바꾸기", |c, p, t| drop(c.transpose_table_cells_in_place_native(0, p, t).unwrap())),
    ("칸에서 Enter", |c, p, t| drop(c.split_paragraph_in_cell_native(0, p, t, 0, 0, 5, None).unwrap())),
    ("칸 문단 합치기", |c, p, t| drop(c.merge_paragraph_in_cell_native(0, p, t, 1, 1).unwrap())),
    ("칸에 여러 문단 붙이기", |c, p, t| {
        c.copy_selection_in_cell_native(0, p, t, 1, 0, 0, 1, 9).unwrap();
        c.paste_internal_in_cell_native(0, p, t, 2, 0, 3).unwrap();
    }),
    ("칸에 글", |c, p, t| drop(c.insert_text_in_cell_native_deferred_pagination(0, p, t, 0, 0, 2, &LINE.repeat(2)).unwrap())),
    ("칸 글 지우기", |c, p, t| drop(c.delete_text_in_cell_native_deferred_pagination(0, p, t, 0, 0, 0, 40).unwrap())),
    ("표 나누기", |c, p, t| drop(c.split_table_native(0, p, t, 2).unwrap())),
    ("뒤 문단에 표 붙이기", |c, p, t| {
        c.copy_control_native(0, p, &[], t).unwrap();
        c.paste_control_native(0, p + 3, 0).unwrap();
    }),
    ("표를 품은 범위 지우기", |c, p, _| drop(c.delete_range_native(0, p - 1, 0, p + 1, 0, None).unwrap())),
    ("표 지우기", |c, p, t| drop(c.delete_table_control_native(0, p, t).unwrap())),
    ("앞 문단에서 Enter", |c, p, _| drop(c.split_paragraph_native(0, p - 1, 4, None).unwrap())),
    ("앞 문단 합치기", |c, p, _| drop(c.merge_paragraph_native(0, p - 1).unwrap())),
    ("되돌리기", |c, p, t| {
        let id = c.save_snapshot_native();
        c.delete_table_row_native(0, p, t, 3).unwrap();
        c.restore_snapshot_native(id).unwrap();
        c.delete_table_row_native(0, p, t, 0).unwrap();
    }),
];
fn table_at(core: &DocumentCore) -> (usize, usize) {
    let paragraphs = &core.document.sections[0].paragraphs;
    let para = paragraphs.iter().position(has_table).unwrap();
    (para, paragraphs[para].controls.iter().position(|c| matches!(c, Control::Table(_))).unwrap())
}

/// 편집기가 부르는 차례 그대로: 표의 쪽을 본 뒤 앞선 미룸이 있는 채(와 없는 채)로 표를 고치고, 바로 캐럿과 모든 쪽을 묻는다. 멈추지 않고, 화면의 기록은
/// 지금 표를 처음부터 잰 것이며, 마저 짠 뒤에는 미루지 않고 바로 짠 문서와 모든 쪽이 같다.
#[test]
fn a_table_edited_while_the_pages_are_put_off_is_drawn_as_it_is_now() {
    for before in ["없음", "용지", "범위 서식", "각주"] {
        for (name, edit) in EDITS {
            let name = format!("{before} 뒤 {name}");
            let (mut direct, mut edited) = (long_with_tables(), long_with_tables());
            edited.set_typeset_tail_deferral(true);
            let (para, control) = table_at(&edited);
            let caret = edited.get_cursor_rect_in_cell_native(0, para, control, 0, 0, 0).unwrap();
            let page = serde_json::from_str::<serde_json::Value>(&caret).unwrap()["pageIndex"].as_u64().unwrap() as u32;
            edited.prepare_format_page(page);
            reset_tallies();
            for core in [&mut direct, &mut edited] {
                put_off(core, before);
                edit(core, para, control);
            }
            if edited.document.sections[0].paragraphs.get(para).is_some_and(has_table) {
                edited.get_cursor_rect_in_cell_native(0, para, control, 0, 0, 0).unwrap();
            }
            trees(&edited);
            assert_eq!(tallies().iter().find(|(name, _)| *name == "record_stale").unwrap().1, 0, "{name}: 낡은 기록이 그리기까지 왔다");
            for t in edited.measured_tables[0].iter().filter(|t| t.is_record()) {
                let now = edited.record_host(0, t.para_index).unwrap();
                let now = now.get(0, t.control_index).unwrap().as_ref().unwrap();
                assert!(t.whole.as_ref() == Some(&now.whole), "{name}: 화면의 기록이 지금 표의 것이 아니다");
            }
            edited.flush_deferred_pagination();
            edited.flush_typeset_tail();
            direct.flush_deferred_pagination();
            assert_eq!(edited.page_count(), direct.page_count(), "{name}");
            for (page, (ours, theirs)) in trees(&edited).iter().zip(&trees(&direct)).enumerate() {
                assert!(ours == theirs, "{name}: {page}쪽이 바로 짠 문서와 다르다");
            }
        }
    }
    reset_tallies();
}

/// 본문 문단 `para` 의 첫 표 상자(쪽, 위끝, 아래끝)와, 같은 쪽에서 그 표 뒤 문단의 글이 시작하는 가장 위 자리.
fn table_and_text_below(core: &DocumentCore, para: usize) -> (usize, f64, f64, f64) {
    fn walk(node: &serde_json::Value, para: usize, table: &mut Option<(f64, f64)>, below: &mut f64) {
        let (y, h) = (node["bbox"]["y"].as_f64().unwrap_or(0.0), node["bbox"]["h"].as_f64().unwrap_or(0.0));
        let at = node["pi"].as_u64().map(|pi| pi as usize);
        match node["type"].as_str() {
            Some("Table") => {
                if at == Some(para) && table.is_none() {
                    *table = Some((y, y + h));
                }
                return;
            }
            // 머리말·꼬리말·각주·바탕쪽의 글도 문단 번호를 지닌다.
            Some("Header" | "Footer" | "FootnoteArea" | "Footnote" | "MasterPage" | "PageBg") => return,
            Some("TextLine") if at.is_some_and(|at| at > para) => *below = below.min(y),
            _ => {}
        }
        node["children"].as_array().into_iter().flatten().for_each(|child| walk(child, para, table, below));
    }
    for (page, tree) in trees(core).iter().enumerate() {
        let (mut table, mut below) = (None, f64::INFINITY);
        walk(&serde_json::from_str(tree).unwrap(), para, &mut table, &mut below);
        if let Some((top, bottom)) = table {
            return (page, top, bottom, below);
        }
    }
    panic!("{para} 문단의 표가 안 그려졌다");
}

/// 구역 전체를 다시 재는 동안(용지를 바꾼 직후) 표를 고치고 이어서 본문 문단이 늘거나 줄어도, 마저 짠 결과는 그 문서를 처음부터 짠 것과 같다. 새 길로
/// 남는 표와 옛 길로 바뀌는 표를 모두 본다. 옛 길로 바뀐 표의 빈 측정을 다시 쓰면 표가 줄마다 최소 높이로 눌리고, 자란 표를 잊으면 뒤 글이 겹친다.
#[test]
fn a_table_changed_before_the_body_paragraphs_move_is_measured_again() {
    const CHANGES: &[Edit] = &[
        ("세로쓰기", |c, p, t| drop(c.set_cell_properties_native(0, p, t, 0, r#"{"textDirection":1}"#).unwrap())),
        ("수식", |c, p, t| drop(c.insert_equation_by_path_native(0, p, &[(t, 0, 0)], 0, "a over b", 4000, 0).unwrap())),
        ("안쪽 표", |c, p, t| {
            c.paste_html_in_cell_native(0, p, t, 0, 0, 0, "<table><tr><td>가</td></tr><tr><td>나</td></tr></table>").unwrap();
        }),
        ("칸에 긴 글", |c, p, t| drop(c.insert_text_in_cell_native(0, p, t, 0, 0, 2, &LINE.repeat(6)).unwrap())),
        ("행 넣기", |c, p, t| drop(c.insert_table_row_native(0, p, t, 1, true).unwrap())),
    ];
    let ends: [(&str, fn(&mut DocumentCore, usize)); 4] = [
        ("없음", |_, _| {}),
        ("뒤에서 Enter", |core, para| drop(core.split_paragraph_native(0, para + 3, 0, None).unwrap())),
        ("뒤 문단 합치기", |core, para| drop(core.merge_paragraph_native(0, para + 4).unwrap())),
        ("앞에서 Enter", |core, para| drop(core.split_paragraph_native(0, para - 1, 4, None).unwrap())),
    ];
    for before in ["용지", "각주"] {
        for (change, edit) in CHANGES {
            for (end, finish) in ends {
                let name = format!("{before} → {change} → {end}");
                let mut core = long_with_tables();
                core.set_typeset_tail_deferral(true);
                let (para, control) = table_at(&core);
                put_off(&mut core, before);
                edit(&mut core, para, control);
                finish(&mut core, para);
                core.flush_deferred_pagination();
                core.flush_typeset_tail();
                assert!(core.interactive_layout.unseated.is_empty() && core.interactive_layout.touched.is_empty(), "{name}");
                let host = para + usize::from(end == "앞에서 Enter");
                let (made, (page, top, bottom, below)) = (trees(&core), table_and_text_below(&core, host));
                assert!(below >= bottom - 0.5, "{name}: {page}쪽 표 {top}~{bottom} 인데 뒤 글이 {below} 에서 시작한다");
                core.set_table_route(0);
                core.set_table_route(1);
                let (_, fresh_top, fresh_bottom, _) = table_and_text_below(&core, host);
                assert!(((bottom - top) - (fresh_bottom - fresh_top)).abs() < 0.2, "{name}: 표 높이 {} · 처음부터 {}", bottom - top, fresh_bottom - fresh_top);
                assert!(made == trees(&core), "{name}: 처음부터 짠 문서와 다르다");
            }
        }
    }
    reset_tallies();
}

/// 공개 표본 `mel-001.hwp` 의 첫 쪽 표(본문 문단 8)를 새 길로 연 것.
fn first_table_of_mel() -> (DocumentCore, usize, usize) {
    let mut core = sample("hancom-hwp/mel-001.hwp");
    core.set_table_route(1);
    core.set_typeset_tail_deferral(true);
    assert!(core.measured_tables[0].iter().any(|t| t.para_index == 8 && t.control_index == 0 && t.is_record()));
    (core, 8, 0)
}
fn settle(core: &mut DocumentCore) {
    core.flush_deferred_pagination();
    core.flush_typeset_tail();
}
/// 두 자리(쪽, 표 위끝·아래끝, 뒤 글)가 같은가.
fn same_place(a: (usize, f64, f64, f64), b: (usize, f64, f64, f64)) -> bool {
    a.0 == b.0 && (a.1 - b.1).abs() < 0.5 && (a.2 - b.2).abs() < 0.5 && (a.3 - b.3).abs() < 0.5
}
/// 화면과, 저장해 다시 연 것(줄 값이 파일에 어떻게 적혔는지)이 모두 `first` 와 같다.
fn assert_came_back(core: &DocumentCore, para: usize, first: (usize, f64, f64, f64), name: &str) {
    let back = table_and_text_below(core, para);
    assert!(same_place(back, first), "{name}: 처음 {first:?} → {back:?}");
    for route in [0, 1] {
        let mut saved = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
        saved.set_table_route(route);
        let reopened = table_and_text_below(&saved, para);
        assert!(same_place(reopened, first), "{name}, 저장본(길 {route}): 처음 {first:?} → {reopened:?}");
    }
}

/// 캡션을 늘렸다가 도로 줄이면 뒤 글이 처음 자리로 돌아온다. 화면도, 저장해 다시 연 것도. 줄 때 표의 줄을 못 알아보면 늘어난 만큼 빈자리가 남는다.
#[test]
fn text_below_a_table_comes_back_when_its_caption_shrinks() {
    const CAPTION: usize = crate::document_core::TABLE_CAPTION_CELL_SENTINEL;
    for rest in [true, false] {
        let name = format!("캡션 Enter 넷 → 합치기, 사이에 쉼 {rest}");
        let (mut core, para, control) = first_table_of_mel();
        core.set_table_properties_native(0, para, control, r#"{"hasCaption":true,"captionDirection":3}"#).unwrap();
        settle(&mut core);
        let first = table_and_text_below(&core, para);
        assert!(first.3.is_finite() && first.3 >= first.2, "{name}: 뒤 글이 같은 쪽의 표 아래에 있어야 한다 {first:?}");
        (0..4).for_each(|_| drop(core.split_paragraph_in_cell_native(0, para, control, CAPTION, 0, 0, None).unwrap()));
        if rest {
            settle(&mut core);
            let grown = table_and_text_below(&core, para);
            assert!(grown.3 > first.3 + 30.0, "{name}: {first:?} → {grown:?}");
        }
        (0..4).for_each(|_| drop(core.merge_paragraph_in_cell_native(0, para, control, CAPTION, 1).unwrap()));
        settle(&mut core);
        assert_came_back(&core, para, first, &name);
    }
    reset_tallies();
}

/// 표를 고쳤다가 그 반대로 고치면 뒤 글이 처음 자리로 돌아온다. 걸음마다 쪽 나눔을 끝내든 이어서 하든 같다.
#[test]
fn text_below_a_table_comes_back_after_an_edit_and_its_reverse() {
    let rows = |c: &DocumentCore, p: usize, t: usize| match &c.document.sections[0].paragraphs[p].controls[t] {
        Control::Table(table) => table.row_count,
        _ => unreachable!(),
    };
    for what in ["첫 행 뒤 두 행", "끝에 두 행", "칸 글", "칸 Enter"] {
        for rest in [true, false] {
            let name = format!("{what}, 사이에 쉼 {rest}");
            let (mut core, para, control) = first_table_of_mel();
            settle(&mut core);
            let first = table_and_text_below(&core, para);
            assert!(first.3.is_finite() && first.3 >= first.2, "{name}: 뒤 글이 같은 쪽의 표 아래에 있어야 한다 {first:?}");
            let last = rows(&core, para, control);
            match what {
                "첫 행 뒤 두 행" => (0..2).for_each(|_| drop(core.insert_table_row_native(0, para, control, 0, true).unwrap())),
                "끝에 두 행" => (0..2).for_each(|_| drop(core.insert_table_row_native(0, para, control, last - 1, true).unwrap())),
                "칸 글" => drop(core.insert_text_in_cell_native(0, para, control, 0, 0, 0, &LINE.repeat(3)).unwrap()),
                _ => (0..4).for_each(|_| drop(core.split_paragraph_in_cell_native(0, para, control, 0, 0, 0, None).unwrap())),
            }
            if rest {
                settle(&mut core);
            }
            match what {
                "첫 행 뒤 두 행" => (0..2).for_each(|_| drop(core.delete_table_row_native(0, para, control, 1).unwrap())),
                "끝에 두 행" => (0..2).for_each(|_| drop(core.delete_table_row_native(0, para, control, last).unwrap())),
                "칸 글" => drop(core.delete_text_in_cell_native(0, para, control, 0, 0, 0, LINE.repeat(3).chars().count()).unwrap()),
                _ => (0..4).for_each(|_| drop(core.merge_paragraph_in_cell_native(0, para, control, 0, 1).unwrap())),
            }
            settle(&mut core);
            assert_came_back(&core, para, first, &name);
        }
    }
    reset_tallies();
}

/// 글이나 다른 개체와 한 문단인 표는 칸 글자를 키우거나 행을 넣어도 끈 길과 같은 자리에 놓인다. 칸 글자 크기는 구역 전체를 다시 재는 손질이라 줄 맞춤의 후보를
/// 따로 고르는데, 거기 이런 표가 끼면 `hwpx-01` 0/3/1 이 275px 뛴다.
#[test]
fn a_table_sharing_its_paragraph_is_placed_as_on_the_old_route() {
    let run = |route: u16, what: &str| {
        let mut core = sample("hancom-hwp/hwpx-01.hwp");
        core.set_table_route(route);
        core.set_typeset_tail_deferral(true);
        settle(&mut core);
        let first = table_and_text_below(&core, 3);
        match what {
            "큰 글자" => {
                let len = match &core.document.sections[0].paragraphs[3].controls[1] {
                    Control::Table(table) => table.cells[0].paragraphs[0].text.chars().count(),
                    _ => unreachable!(),
                };
                drop(core.apply_char_format_in_cell_native(0, 3, 1, 0, 0, 0, len, r#"{"fontSize":3000}"#).unwrap());
            }
            _ => (0..3).for_each(|_| drop(core.insert_table_row_native(0, 3, 1, 0, true).unwrap())),
        }
        settle(&mut core);
        (first, table_and_text_below(&core, 3))
    };
    for what in ["큰 글자", "세 행"] {
        let (old, new) = (run(0, what), run(1, what));
        assert!(new.1 .2 - new.1 .1 > new.0 .2 - new.0 .1 + 5.0, "{what}: 표가 자라야 한다 {new:?}");
        assert!(same_place(old.0, new.0) && same_place(old.1, new.1), "{what}: 끈 길 {old:?}, 새 길 {new:?}");
    }
    reset_tallies();
}

/// 기록을 다시 짜지 못한 채 그리기까지 와도 멈추지 않는다: 앞 표의 기록은 읽지 않고 옛 길로 그리며, 그런 일이 있었다고 센다.
#[test]
fn a_record_of_the_table_before_the_edit_is_not_drawn() {
    let mut core = long_with_tables();
    let (para, control) = table_at(&core);
    let shape: fn(&mut Table) = |table| {
        table.delete_row(3).unwrap();
        table.delete_row(2).unwrap();
    };
    let paragraphs: fn(&mut Table) = |table| {
        let own = table.cells[0].paragraphs[0].clone();
        table.cells[0].paragraphs.push(own);
    };
    for change in [paragraphs, shape] {
        let Control::Table(table) = &mut core.document.sections[0].paragraphs[para].controls[control] else { panic!() };
        change(table);
        core.invalidate_page_tree_cache();
        reset_tallies();
        let caret = core.get_cursor_rect_in_cell_native(0, para, control, 0, 0, 0).unwrap();
        assert!(caret.contains("pageIndex"), "{caret}");
        trees(&core);
        let stale = tallies().iter().find(|(name, _)| *name == "record_stale").unwrap().1;
        assert!(stale > 0);
        assert!(!core.record_addresses_moved());
        // 고친 줄을 적을 때도 앞 표의 기록을 읽지 않는다.
        core.export_hwpx_native().unwrap();
    }
    reset_tallies();
}

/// 문단이 하나도 없는 칸은 HWPX 파서만 메운다. HWP5 는 빈 목록을 그대로 준다 — 그런 표는 옛 길로 열리고 그려진다.
#[test]
fn a_cell_without_paragraphs_opens_in_the_old_way() {
    let mut core = with_inline_table(1, 3);
    let table = inline_tables(&mut core.document.sections[0].paragraphs).next().unwrap();
    table.cells[1].paragraphs.clear();
    table.common.attr |= 1; // HWP5 의 글자처럼 비트
    table.attr |= 1;
    table.raw_ctrl_data.clear();
    let mut core = DocumentCore::from_bytes(&core.export_hwp_native().unwrap()).unwrap();
    let empty = |core: &mut DocumentCore| {
        inline_tables(&mut core.document.sections[0].paragraphs).next().unwrap().cells.iter().filter(|c| c.paragraphs.is_empty()).count()
    };
    assert_eq!(empty(&mut core), 1, "이 시험의 전제");
    core.set_table_route(0);
    let off = trees(&core);
    core.set_table_route(1);
    assert!(trees(&core) == off);
    assert_eq!(stats(&core)["record"], 0);
}

/// 칸의 글자 크기·문단 간격을 바꾸면 구역 전체를 다시 재기도 한다. 그때도 표가 놓인 줄과 뒤 문단의 저장 자리는 칸에서 Enter 를 친 것처럼 표를 따라간다.
#[test]
fn the_line_of_a_table_follows_a_cell_whose_format_was_changed() {
    type Format = fn(&mut DocumentCore, (usize, usize, usize), usize);
    let formats: [Format; 2] = [
        |core, (para, control, cell), end| drop(core.apply_char_format_in_cell_native(0, para, control, cell, 0, 0, end, r#"{"fontSize":4000}"#).unwrap()),
        |core, (para, control, cell), _| drop(core.apply_para_format_in_cell_native(0, para, control, cell, 0, r#"{"spacingBefore":6000}"#).unwrap()),
    ];
    let mut followed = 0;
    for name in ["2026_oss_rst.hwpx", "business_overview.hwpx", "hcar-001.hwpx", "footnote-01.hwpx"] {
        for format in formats {
            let mut core = sample(name);
            core.convert_to_editable_native().unwrap();
            core.set_table_route(1);
            // 표가 제 줄 하나를 차지하고 뒤 문단이 바로 이어지는 자리.
            let paragraphs = &core.document.sections[0].paragraphs;
            let found = paragraphs.iter().enumerate().find_map(|(para, host)| {
                let (control, table) = host.controls.iter().enumerate().find_map(|(at, c)| match c {
                    Control::Table(table) if core.laid_by_record(0, para, at) => Some((at, table)),
                    _ => None,
                })?;
                let own = table.common.height as i32 + i32::from(table.outer_margin_top) + i32::from(table.outer_margin_bottom);
                let next = paragraphs.get(para + 1)?.line_segs.first()?;
                let line = host.line_segs.first().filter(|line| host.line_segs.len() == 1 && line.text_height == own && next.vertical_pos > line.vertical_pos)?;
                let cell = table.cells.iter().position(|cell| !cell.paragraphs[0].text.is_empty())?;
                Some((para, control, cell, (line.text_height, next.vertical_pos)))
            });
            let Some((para, control, cell, before)) = found else { continue };
            let tall = |core: &DocumentCore| core.measured_sections[0].get_measured_table(para, control).unwrap().whole.as_ref().unwrap().size.1;
            let was = tall(&core);
            let end = core.document.sections[0].paragraphs[para].controls[control..].iter().find_map(|c| match c {
                Control::Table(table) => Some(table.cells[cell].paragraphs[0].text.chars().count()),
                _ => None,
            });
            format(&mut core, (para, control, cell), end.unwrap());
            let grown = tall(&core) - was;
            let paragraphs = &core.document.sections[0].paragraphs;
            let (line, next) = (paragraphs[para].line_segs[0].text_height, paragraphs[para + 1].line_segs[0].vertical_pos);
            assert!(grown > 100, "{name}: 표가 안 자랐다");
            assert!((line - before.0 - grown).abs() <= 15, "{name}: 표 {grown}, 줄 {} → {line}", before.0);
            assert!(next - before.1 >= grown - 15, "{name}: 표 {grown}, 뒤 문단 {} → {next}", before.1);
            followed += 1;
        }
    }
    assert!(followed >= 4, "{followed}");
}

/// 단 폭에 맞춰 펴서 그린 표를 고치는 명령은 그린 폭에서 시작한다. 첫 열 경계를 조금 끌면 그만큼만 움직이고, 끈 길로 그린 표는 적힌 폭 그대로다.
#[test]
fn a_table_spread_to_its_column_is_resized_from_the_width_on_the_page() {
    for route in [1, 0] {
        let mut made = with_inline_table(1, 2);
        for table in inline_tables(&mut made.document.sections[0].paragraphs) {
            table.common.width_criterion = crate::model::shape::SizeCriterion::Column;
            for cell in &mut table.cells {
                cell.width = 4_000;
            }
            table.common.width = 8_000;
        }
        let mut core = DocumentCore::from_bytes(&made.export_hwpx_native().unwrap()).unwrap();
        core.set_table_route(route);
        let (para, control) = table_at(&core);
        let widths = |core: &DocumentCore| {
            let Control::Table(table) = &core.document.sections[0].paragraphs[para].controls[control] else { panic!() };
            let shown = |cell: &crate::model::table::Cell| if route == 0 { cell.width } else { cell.hangul_width() };
            table.cells.iter().map(shown).collect::<Vec<_>>()
        };
        let before = widths(&core);
        assert_eq!(before[0] > 30_000, route == 1, "{before:?}");
        core.resize_table_cells_native(0, para, control, r#"[{"cellIdx":0,"widthDelta":300},{"cellIdx":1,"widthDelta":-300},{"cellIdx":2,"widthDelta":300},{"cellIdx":3,"widthDelta":-300}]"#).unwrap();
        let after = widths(&core);
        assert_eq!(after, [before[0] + 300, before[1] - 300, before[2] + 300, before[3] - 300], "{before:?}");
        let again = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
        if route == 1 {
            assert_eq!(widths(&again), after);
        }
    }
}
