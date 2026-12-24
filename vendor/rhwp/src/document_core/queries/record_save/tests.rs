//! 줄 값 자체를 한/글과 견주는 일은 `list_layout/tests` 와 판정 도구가 한다. 여기서는 기록이 파일에 그대로 실리는지, 안 고친 것은 그대로인지를 본다.
use super::*;
use crate::model::control::{Field, FieldType, GuideResidue};
use crate::model::paragraph::FieldRange;
use crate::model::shape::{Caption, CaptionDirection};
use crate::model::table::CellAsHangul;
use crate::model::Padding;
use crate::renderer::list_layout::{LineRec, ParaRec};

fn number(json: &str, key: &str) -> usize {
    serde_json::from_str::<serde_json::Value>(json).unwrap()[key].as_u64().unwrap() as usize
}
fn table_of(document: &Document, para: usize, control: usize) -> &Table {
    match &document.sections[0].paragraphs[para].controls[control] {
        Control::Table(table) => table,
        _ => panic!("표가 아니다"),
    }
}
fn table_at(core: &mut DocumentCore, para: usize, control: usize) -> &mut Table {
    table_mut(&mut core.document.sections[0].paragraphs[para], control).unwrap()
}
/// 칸마다 한 문단인 글자처럼 표(한 열) 하나. 저장했다 다시 연 것이라 칸 줄은 파일의 것이다.
fn opened(texts: &[&str], edit: impl FnOnce(&mut Table)) -> (DocumentCore, usize, usize) {
    let mut core = DocumentCore::new_empty();
    core.create_blank_document_native().unwrap();
    let made = core.create_table_native(0, 0, 0, texts.len() as u16, 1).unwrap();
    let (para, control) = (number(&made, "paraIdx"), number(&made, "controlIdx"));
    for (cell, text) in texts.iter().enumerate() {
        core.insert_text_in_cell_native(0, para, control, cell, 0, 0, text).unwrap();
    }
    let table = table_at(&mut core, para, control);
    table.common.treat_as_char = true;
    edit(table);
    // 엔진이 지었다는 표지를 떼면 줄이 파일에 실린다.
    for p in table.cells.iter_mut().flat_map(|cell| &mut cell.paragraphs) {
        p.line_segs.iter_mut().for_each(|seg| seg.tag &= !LineSeg::TAG_IMPLEMENTATION_PROPERTY);
    }
    let mut core = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
    core.set_table_route(1);
    assert!(core.laid_by_record(0, para, control));
    (core, para, control)
}
/// 지금 글로 짠 칸의 줄. 저장할 때 떼는 표지는 떼고.
fn laid(core: &DocumentCore, para: usize, control: usize) -> Vec<(u32, Vec<LineRec>)> {
    let tables = core.record_tables(0).unwrap();
    let whole = &tables.get(para, control).unwrap().as_ref().unwrap().whole;
    let lines = |list: &ListPiece| {
        let built = LineSeg::TAG_IMPLEMENTATION_PROPERTY;
        list.lines.iter().map(|line| LineRec { tag: line.tag & !built, ..*line }).collect()
    };
    whole.table.record.contents.iter().map(|content| (content.slot, lines(&content.list))).collect()
}
const LONG: &str = "가나다라마바사 아자차카타파하 가나다라마바사 아자차카타파하 가나다라마바사 아자차카타파하 가나다라마바사 아자차카타파하";

/// 고친 칸의 줄은 기록의 줄로 실리고, 다시 열어도 같은 줄이다. 저장본의 줄은 칸마다 위에서 0 부터 센다. HWPX 와 HWP 모두.
#[test]
fn an_edited_cell_is_saved_with_the_lines_of_its_record() {
    let (mut core, para, control) = opened(&["가나다", LONG], |_| {});
    core.insert_text_in_cell_native(0, para, control, 1, 0, 5, &LONG.repeat(3)).unwrap();
    core.split_paragraph_in_cell_native(0, para, control, 1, 0, 40, None).unwrap();
    let want = laid(&core, para, control);
    assert!(want[1].1.len() > 3);
    for bytes in [core.export_hwpx_native().unwrap(), core.export_hwp_with_adapter().unwrap()] {
        let mut again = DocumentCore::from_bytes(&bytes).unwrap();
        // 파일에 적힌 줄 = 기록의 줄.
        let cell = &table_of(&again.document, para, control).cells[1];
        let rows: Vec<_> = cell.paragraphs.iter().flat_map(|p| &p.line_segs).collect();
        assert_eq!(rows.len(), want[1].1.len());
        for (row, line) in rows.iter().zip(&want[1].1) {
            assert_eq!(
                (row.text_start, row.line_height, row.text_height, row.baseline_distance, row.line_spacing),
                (line.utf16, line.box_h, line.text_h, line.baseline, line.spacing)
            );
            assert_eq!((row.vertical_pos, row.column_start, row.segment_width, row.tag), (line.y, line.x, line.w, line.tag));
        }
        again.set_table_route(1);
        assert_eq!(laid(&again, para, control), want);
    }
}

/// 고치지 않은 표와, 고쳤더라도 옛 길인 표는 계획이 비어 있어 저장이 지금까지의 길을 지난다.
#[test]
fn nothing_is_written_for_a_table_with_the_lines_of_the_file() {
    let (mut core, para, control) = opened(&["가나다", LONG], |_| {});
    let on = core.export_hwpx_native().unwrap();
    for target in [SaveTarget::Hwpx, SaveTarget::Hwp] {
        assert!(core.record_writes(target).is_empty());
    }
    core.set_table_route(0);
    assert!(core.export_hwpx_native().unwrap() == on);
    core.insert_text_in_cell_native(0, para, control, 0, 0, 0, LONG).unwrap();
    assert!(core.record_writes(SaveTarget::Hwpx).is_empty());
}

/// 줄 하나만 고친 칸은 그 칸의 줄만 적는다. 원래 줄이 없던 문단은 HWPX 에 계속 줄을 적지 않는다.
#[test]
fn only_the_edited_cell_is_written_and_missing_lines_stay_missing() {
    let (mut core, para, control) = opened(&["가나다", LONG, "라마바"], |_| {});
    let p = &mut table_at(&mut core, para, control).cells[2].paragraphs[0];
    p.line_segs.iter_mut().for_each(|seg| seg.tag |= LineSeg::TAG_IMPLEMENTATION_PROPERTY);
    p.file_rows = Some(0);
    core.insert_text_in_cell_native(0, para, control, 1, 0, 5, "나").unwrap();
    let writes = core.record_writes(SaveTarget::Hwpx);
    let cells: Vec<_> = writes.tables.iter().flat_map(|write| &write.cells).map(|cell| cell.cell).collect();
    assert_eq!(cells, [1]);
}

/// 여는 단계가 파일의 줄을 낡았다고 새로 지은 문단은 줄이 있던 문단이다 — 고치지 않았어도 기록의 줄로 적고, 표 높이는 그대로 둔다.
#[test]
fn a_paragraph_rebuilt_at_load_is_saved_with_its_lines() {
    let (mut core, para, control) = opened(&["가나다", LONG], |_| {});
    let want = laid(&core, para, control);
    let p = &mut table_at(&mut core, para, control).cells[1].paragraphs[0];
    let file = p.take_file_lines();
    assert!(file.is_some());
    // 엔진이 지은 줄: 줄 수도 높이도 파일과 다르고 표지가 붙어 있다.
    p.replace_line_segs(vec![LineSeg { line_height: 500, text_height: 500, tag: LineSeg::TAG_MISSING_LINESEG_PLACEHOLDER, ..Default::default() }]);
    p.file_lines = file;
    let height = table_of(&core.document, para, control).common.height;
    for bytes in [core.export_hwpx_native().unwrap(), core.export_hwp_with_adapter().unwrap()] {
        let mut again = DocumentCore::from_bytes(&bytes).unwrap();
        let table = table_of(&again.document, para, control);
        assert_eq!((table.cells[1].paragraphs[0].line_segs.len(), table.common.height), (want[1].1.len(), height));
        again.set_table_route(1);
        assert_eq!(laid(&again, para, control), want);
    }
}

/// 저장하는 표 높이는 조각의 합이 아니라 첫 조각의 높이다 — 선언보다 작아져도(한/글 재저장본 `q02` p11: 선언 170,000 → 44,942).
#[test]
fn the_saved_height_is_the_height_of_the_first_piece() {
    let (mut core, para, control) = opened(&["가나다"], |table| table.common.height = 170_000);
    core.insert_text_in_cell_native(0, para, control, 0, 0, 1, "나").unwrap();
    let measured = core.measured_sections[0].tables.iter_mut().find(|t| t.para_index == para).unwrap();
    let mut first = (*measured.whole.as_ref().unwrap().table.record).clone();
    first.piece.h = 44_942;
    first.piece.more = true;
    let mut second = first.clone();
    (second.piece.k, second.piece.h, second.piece.more) = (1, 64_742, false);
    let pieces = [first, second];
    let shown: Vec<_> = pieces.iter().map(|record| Shown { page: None, record, caption: None }).collect();
    let mut out = Vec::new();
    let root = (0, para, control);
    Planner { drops_built: true, root, marked: false, out: &mut out }.table(
        table_of(&core.document, para, control),
        &shown,
        &mut Vec::new(),
    );
    assert_eq!(out[0].height, Some(44_942));
    let mut saved = core.document.clone();
    RecordWrites { drops_built: true, tables: out, ..Default::default() }.apply(&mut saved, &core);
    assert_eq!(table_of(&saved, para, control).common.height, 44_942);
}

/// 파일에 적혀 있던 안내 글은 세고, 열면서 넣은 안내 글은 세지 않는다. 파일에서 읽은 짧은 축의 문단은 그 축으로 적는다.
#[test]
fn saved_rows_count_only_the_guide_text_written_to_the_file() {
    let line = |utf16: u32| ShownLine::at(LineRec {
        utf16,
        y: 0,
        box_h: 1_000,
        text_h: 1_000,
        baseline: 850,
        spacing: 600,
        body: 1_000,
        top_extra: 0,
        x: 0,
        w: 10_000,
        tag: 393_216 | LineSeg::TAG_IMPLEMENTATION_PROPERTY,
    });
    let field = |residue: Option<GuideResidue>, command: &str| {
        Control::Field(Field { field_type: FieldType::ClickHere, guide_residue: residue, command: command.into(), ..Default::default() })
    };
    // 부호 8 + 안내 글 6 + 부호 8 + 글 4: 목록 축 14·22 은 안내 글 끝과 그 뒤 글의 처음이다.
    let guided = |control: Control| Paragraph {
        text: "가나다라".into(),
        char_offsets: vec![16, 17, 18, 19],
        char_count: 21,
        controls: vec![control],
        field_ranges: vec![FieldRange { control_idx: 0, ..Default::default() }],
        ..Default::default()
    };
    let residue = GuideResidue { text: "여기를 쓰".into(), char_shape_id: 0, ..Default::default() };
    let p = guided(field(Some(residue), ""));
    let starts = |p: &Paragraph, at: &[u32]| {
        let lines: Vec<_> = at.iter().map(|at| line(*at)).collect();
        let rows = saved_rows(p, &lines);
        assert!(rows.iter().all(|row| row.tag == 393_216));
        rows.iter().map(|row| row.text_start).collect::<Vec<_>>()
    };
    assert_eq!(axis_inserts(&p).iter().map(|at| (at.raw, at.units, at.in_file)).collect::<Vec<_>>(), [(8, 5, true)]);
    assert_eq!(starts(&p, &[0, 10, 22]), [0, 10, 22]);
    let p = Paragraph { text: "가나다라".into(), char_offsets: vec![8, 9, 10, 11], char_count: 13, hwpx_axis_shift: 8, ..Default::default() };
    assert_eq!(starts(&p, &[0, 10]), [0, 2]);
}

/// 여는 단계가 0 으로 읽은 음수 여백은 새 길 표를 저장할 때 파일의 꼴로 돌아간다. 꺼진 길에서는 지금처럼 0 이다.
#[test]
fn a_negative_cell_margin_goes_back_to_the_file() {
    let (mut core, para, control) = opened(&["가나다"], |_| {});
    let cell = &mut table_at(&mut core, para, control).cells[0];
    cell.set_apply_inner_margin(true);
    cell.padding = Padding { left: 100, right: 100, top: 0, bottom: 0 };
    cell.as_hangul = CellAsHangul { padding: Padding { top: -1, bottom: -5, ..Default::default() }, ..Default::default() };
    core.recompose_section(0);
    core.paginate();
    let want = laid(&core, para, control);
    let heights = |core: &DocumentCore| {
        core.record_tables(0).unwrap().get(para, control).unwrap().as_ref().unwrap().whole.table.record.piece.h
    };
    let height = heights(&core);
    for bytes in [core.export_hwpx_native().unwrap(), core.export_hwp_with_adapter().unwrap()] {
        let mut again = DocumentCore::from_bytes(&bytes).unwrap();
        let padding = table_of(&again.document, para, control).cells[0].hangul_padding();
        assert_eq!((padding.left, padding.top, padding.bottom), (100, -1, -5));
        again.set_table_route(1);
        assert_eq!((laid(&again, para, control), heights(&again)), (want.clone(), height));
    }
    core.set_table_route(0);
    let again = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
    let padding = table_of(&again.document, para, control).cells[0].hangul_padding();
    assert_eq!((padding.left, padding.top, padding.bottom), (100, 0, 0));
}

/// 캡션 글을 고치면 캡션의 줄도 기록의 것이고, 자란 표가 놓인 본문 줄과 뒤 문단의 자리도 함께 간다.
#[test]
fn a_caption_and_the_host_row_follow_the_record() {
    let (mut core, para, control) = opened(&["가나다"], |table| {
        table.caption = Some(Caption {
            direction: CaptionDirection::Bottom,
            width: 8_504,
            spacing: 850,
            paragraphs: vec![Paragraph { text: "가".into(), char_count: 2, char_offsets: vec![0], ..Default::default() }],
            ..Default::default()
        });
    });
    let whole = |core: &DocumentCore| {
        core.record_tables(0).unwrap().get(para, control).unwrap().as_ref().unwrap().whole.clone()
    };
    // 본문 줄이 표 높이를 담은 파일의 줄이 되게 맞춰 둔다.
    let (body, outer) = (whole(&core).table.record.piece.h, whole(&core).size.1);
    let row = |y: i32, height: i32| LineSeg {
        vertical_pos: y,
        line_height: height,
        text_height: height,
        baseline_distance: height * 85 / 100,
        line_spacing: 600,
        segment_width: 42_000,
        tag: 393_216,
        ..Default::default()
    };
    let paragraphs = &mut core.document.sections[0].paragraphs;
    paragraphs[para].line_segs = vec![row(0, outer)];
    paragraphs[para + 1].line_segs = vec![row(outer + 600, 1_000)];
    let table = table_at(&mut core, para, control);
    table.common.height = body as u32;
    // 캡션의 줄도 파일의 것이 되게.
    let caption = &mut table.caption.as_mut().unwrap().paragraphs[0];
    (caption.line_segs, caption.file_rows) = (vec![row(0, 1_000)], None);
    core.insert_text_in_cell_native(0, para, control, 0, 0, 1, LONG).unwrap();
    core.insert_text_in_cell_native(0, para, control, TABLE_CAPTION_CELL_SENTINEL, 0, 1, LONG).unwrap();
    let after = whole(&core);
    let mut saved = core.document.clone();
    let writes = core.record_writes(SaveTarget::Hwpx);
    assert!(writes.tables[0].cells.iter().any(|cell| cell.cell == TABLE_CAPTION_CELL_SENTINEL));
    writes.apply(&mut saved, &core);
    let table = table_of(&saved, para, control);
    assert_eq!(table.common.height as i32, after.table.record.piece.h);
    let caption: Vec<_> = table.caption.as_ref().unwrap().paragraphs[0].line_segs.iter().map(|s| (s.text_start, s.vertical_pos)).collect();
    let list = after.table.caption_list.as_ref().unwrap();
    assert_eq!(caption, list.lines.iter().map(|line| (line.utf16, line.y)).collect::<Vec<_>>());
    assert!(caption.len() > 1);
    let next = |document: &Document| document.sections[0].paragraphs[para + 1].line_segs[0].vertical_pos;
    let row = &saved.sections[0].paragraphs[para].line_segs[0];
    assert_eq!((row.line_height, row.text_height), (after.size.1, after.size.1));
    assert!(after.size.1 > outer);
    // 편집 중의 본문도 이미 같은 높이다(`the_live_host_row_…`).
    assert_eq!((next(&saved), next(&core.document)), (after.size.1 + 600, after.size.1 + 600));
}

/// 칸 글을 고치면 캡션 든 표도 화면의 본문 줄이 함께 자란다 — 저장본을 다시 연 화면과 같게. 꺼진 길은 지금처럼 그대로 둔다.
#[test]
fn the_live_host_row_of_a_captioned_table_grows_with_it() {
    let grown = |route: u16| {
        let (mut core, para, control) = opened(&["가나다"], |table| {
            table.caption = Some(Caption { direction: CaptionDirection::Left, width: 5_000, spacing: 850, ..Default::default() });
        });
        let whole = core.record_tables(0).unwrap().get(para, control).unwrap().as_ref().unwrap().whole.clone();
        let height = whole.size.1;
        let seg = LineSeg { line_height: height, text_height: height, baseline_distance: 900, tag: 393_216, ..Default::default() };
        core.document.sections[0].paragraphs[para].line_segs = vec![seg];
        table_at(&mut core, para, control).common.height = whole.table.record.piece.h as u32;
        core.set_table_route(route);
        core.insert_text_in_cell_native(0, para, control, 0, 0, 1, LONG).unwrap();
        (core.document.sections[0].paragraphs[para].line_segs[0].text_height - height, core, para, control)
    };
    let (delta, core, para, control) = grown(1);
    let now = core.record_tables(0).unwrap().get(para, control).unwrap().as_ref().unwrap().whole.size.1;
    let row = core.document.sections[0].paragraphs[para].line_segs[0].text_height;
    assert!(delta > 0 && row == now, "{delta} {row} {now}");
    assert_eq!(grown(0).0, 0);
}

/// 비율 줄 간격은 표가 든 줄의 높이로 정해진다(한/글 2022, 공개 문서 `issue8733` 의 160% 문단: 줄 21,882 → 간격 13,128). 그 값이던 줄만 새 높이의
/// 것으로 바꾸고, 다르게 적힌 간격은 그대로 둔다.
#[test]
fn the_host_row_keeps_its_percent_spacing() {
    let (core, para, control) = opened(&["가나다"], |_| {});
    let mut paragraphs = core.document.sections[0].paragraphs.clone();
    let spacing = |_: &Paragraph, height: i32| Some(height / 4 * 60 / 100 * 4);
    let Control::Table(table) = &paragraphs[para].controls[control] else { panic!("표가 아니다") };
    let around = i32::from(table.outer_margin_top) + i32::from(table.outer_margin_bottom);
    let old = table.common.height as i32 + around;
    let mut fit = |gap: i32| {
        let row = |y: i32, height: i32, line_spacing: i32| LineSeg {
            vertical_pos: y,
            line_height: height,
            text_height: height,
            line_spacing,
            tag: 393_216,
            ..Default::default()
        };
        paragraphs[para].line_segs = vec![row(0, old, gap)];
        paragraphs[para + 1].line_segs = vec![row(old + gap, 1_000, 600)];
        fit_host_row(&mut paragraphs, (para, control), 21_882 - around, 0, None, false, Shift::Saved, spacing).unwrap();
        (paragraphs[para].line_segs[0].line_spacing, paragraphs[para + 1].line_segs[0].vertical_pos)
    };
    let same = spacing(&core.document.sections[0].paragraphs[para], old).unwrap();
    assert_eq!(fit(same), (13_128, 21_882 + 13_128));
    assert_eq!(fit(same + 8), (same + 8, 21_882 + same + 8));
}

/// 표가 놓인 본문 문단에 글을 치면 표는 옛 길로 가고 그 줄도 끈 길의 높이로 지어진다. 그 글을 지우면 새 길로 돌아오고 줄은 기록의 높이가 된다. 옛 측정과 높이가
/// 다른 표(음수 여백)로 본다. 얹은 크기는 남지 않는다.
#[test]
fn an_edited_host_line_is_built_with_the_height_of_its_route() {
    let (mut core, para, control) = opened(&["가나다"], |_| {});
    let cell = &mut table_at(&mut core, para, control).cells[0];
    cell.set_apply_inner_margin(true);
    (cell.padding, cell.height) = (Padding::default(), 0);
    cell.as_hangul.padding = Padding { top: -100, bottom: -200, ..Default::default() };
    core.recompose_section(0);
    core.paginate();
    let whole = core.record_tables(0).unwrap().get(para, control).unwrap().as_ref().unwrap().whole.clone();
    assert_eq!(whole.table.record.piece.h, 700);
    // 표보다 작은 글자여야 줄 높이가 표의 것이다.
    for shape in &mut core.document.doc_info.char_shapes {
        shape.base_size = 100;
    }
    core.rebuild_resolved_styles();
    let row = |core: &DocumentCore| core.document.sections[0].paragraphs[para].line_segs.iter().map(|seg| seg.text_height).max().unwrap();
    core.insert_text_native(0, para, 0, "가").unwrap();
    let beside_text = row(&core);
    assert!(core.record_tables(0).unwrap().get(para, control).unwrap().is_err());
    assert!(table_of(&core.document, para, control).seat.get().is_none());
    core.delete_text_native(0, para, 0, 1).unwrap();
    let alone = row(&core);
    let now = core.record_tables(0).unwrap().get(para, control).unwrap().as_ref().unwrap().whole.size.1;
    assert!(table_of(&core.document, para, control).seat.get().is_none());
    assert_eq!(alone, now);
    core.set_table_route(0);
    core.insert_text_native(0, para, 0, "가").unwrap();
    let off = row(&core);
    assert_eq!(beside_text, off);
    assert!(off > alone, "{off} {alone}");
}

/// 새 길 표에서 흐름이 바뀌었는지는 새로 짠 칸으로 답한다. 끝 줄에 글자가 들어가도 줄이 늘지 않으면 그대로, 줄이 늘면 바뀐 것이다.
#[test]
fn deferred_typing_reports_the_flow_of_the_new_lines() {
    let (mut core, para, control) = opened(&["가나다", LONG], |_| {});
    let flow = |core: &mut DocumentCore, at: usize, text: &str| {
        let made = core.insert_text_in_cell_native_deferred_pagination(0, para, control, 1, 0, at, text).unwrap();
        serde_json::from_str::<serde_json::Value>(&made).unwrap()["cellFlowChanged"].as_bool().unwrap()
    };
    let end = LONG.chars().count();
    let before = laid(&core, para, control);
    assert!(!flow(&mut core, end, "가"));
    let starts = |lines: &[(u32, Vec<LineRec>)]| lines[1].1.iter().map(|line| line.utf16).collect::<Vec<_>>();
    assert_eq!(starts(&laid(&core, para, control)), starts(&before));
    assert!(flow(&mut core, end + 1, LONG));
    assert_ne!(starts(&laid(&core, para, control)), starts(&before));
}

/// 줄 하나만 견주는 자리에 쓰는 문단 몫. 놓이지 않은 문단(앞 조각이 빠짐)은 있던 줄을 둔다.
#[test]
fn a_paragraph_that_is_not_fully_placed_keeps_its_lines() {
    let list = ListPiece {
        piece: 0,
        paras: vec![ParaRec { para: 0, first_seg: 2, end: 5, more: false, lines: 0..0 }],
        lines: vec![],
        objects: vec![],
        used: 0,
        need: None,
    };
    assert!(placed_lines(std::iter::once((None, &list)), 0).is_none());
}

/// 행·열·칸 크기·병합·나누기·칸 간격을 고치는 명령은 모두 표에 '고침' 표시를 남기고 되돌리면 표시도 돌아온다. 저장본의 표 높이는 그때 화면의 것이다
/// (한/글이 다시 저장한 값과 같다 — 공개 문서 `issue6854` 행 지우기 18,535, `multi-table-001` 13,701). 열기만 한 표에는 없다.
#[test]
fn every_command_that_reshapes_a_table_says_so_and_undo_takes_it_back() {
    type Edit = fn(&mut DocumentCore, usize, usize);
    let edits: [(&str, Edit); 15] = [
        ("행 넣기", |d, p, c| _ = d.insert_table_row_native(0, p, c, 0, true).unwrap()),
        ("행 지우기", |d, p, c| _ = d.delete_table_row_native(0, p, c, 1).unwrap()),
        ("열 넣기", |d, p, c| _ = d.insert_table_column_native(0, p, c, 0, true).unwrap()),
        ("열 지우기", |d, p, c| _ = d.delete_table_column_native(0, p, c, 1).unwrap()),
        ("병합", |d, p, c| _ = d.merge_table_cells_native(0, p, c, 0, 0, 0, 1).unwrap()),
        ("병합 풀기", |d, p, c| {
            d.merge_table_cells_native(0, p, c, 0, 0, 0, 1).unwrap();
            table_at(d, p, c).reshaped = false;
            d.split_table_cell_native(0, p, c, 0, 0).unwrap();
        }),
        ("나누기", |d, p, c| _ = d.split_table_cell_into_native(0, p, c, 0, 0, 2, 2, false, false).unwrap()),
        ("범위 나누기", |d, p, c| _ = d.split_table_cells_in_range_native(0, p, c, 0, 0, 1, 1, 2, 1, false).unwrap()),
        ("폭·높이 끌기", |d, p, c| _ = d.resize_table_cells_native(0, p, c, r#"[{"cellIdx":0,"heightDelta":3000}]"#).unwrap()),
        ("한 줄 크기", |d, p, c| _ = d.resize_table_native(0, p, c, 0, 0, false, true, true).unwrap()),
        ("칸 하나 크기", |d, p, c| _ = d.resize_table_cell_native(0, p, c, 0, 0, false, true).unwrap()),
        ("열 폭", |d, p, c| _ = d.set_table_column_widths_native(0, p, c, vec![9_000, 15_000]).unwrap()),
        ("높이 같게", |d, p, c| {
            d.resize_table_cells_native(0, p, c, r#"[{"cellIdx":0,"heightDelta":3000}]"#).unwrap();
            table_at(d, p, c).reshaped = false;
            d.equalize_table_cell_sizes_native(0, p, c, (0, 0, 1, 1), crate::model::table::CellSizeAxis::Height).unwrap();
        }),
        ("칸 속성의 폭", |d, p, c| _ = d.set_cell_properties_native(0, p, c, 0, r#"{"height":9000}"#).unwrap()),
        ("칸 간격", |d, p, c| _ = d.set_table_properties_native(0, p, c, r#"{"cellSpacing":283}"#).unwrap()),
    ];
    let two = |table: &mut Table| table.insert_column(0, true).unwrap();
    for (name, edit) in edits {
        let (mut core, para, control) = opened(&["가나다", LONG, "마바사"], two);
        assert!(!table_of(&core.document, para, control).reshaped, "{name}: 열기만 했다");
        let before = core.save_snapshot_native();
        edit(&mut core, para, control);
        assert!(table_of(&core.document, para, control).reshaped, "{name}");
        // 저장본의 표 높이 = 화면의 높이.
        let tables = core.record_tables(0).unwrap();
        let want = tables.get(para, control).unwrap().as_ref().unwrap().whole.table.record.piece.h;
        let again = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
        assert_eq!(table_of(&again.document, para, control).common.height, want as u32, "{name}: 표 높이");
        core.restore_snapshot_native(before).unwrap();
        assert!(!table_of(&core.document, para, control).reshaped, "{name}: 되돌리기");
    }
}
