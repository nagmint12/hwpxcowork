//! 줄 값 자체를 한/글과 견주는 일은 `list_layout/tests` 와 판정 도구가 한다. 여기서는 미룬 입력마다 화면이 읽는 기록이 '지금 글로 처음부터 잰 것'과
//! 같은지, 쪽을 나눈 뒤 아무것도 남지 않는지를 본다.
use super::*;
use crate::model::paragraph::LineSeg;
use crate::model::shape::{Caption, CaptionDirection};
use crate::renderer::list_layout::NestedTable;

const LONG: &str = "가나다라마바사 아자차카타파하 가나다라마바사 아자차카타파하 가나다라마바사 아자차카타파하 가나다라마바사 아자차카타파하 ";

fn number(json: &str, key: &str) -> usize {
    serde_json::from_str::<serde_json::Value>(json).unwrap()[key].as_u64().unwrap() as usize
}
/// 칸 셋(한 열)이 든 글자처럼 표. 셋째 칸은 문단이 둘이다. 저장했다 다시 연 뒤 새 길을 켠 것이다.
fn opened(caption: Option<CaptionDirection>) -> (DocumentCore, usize, usize) {
    let mut core = DocumentCore::new_empty();
    core.create_blank_document_native().unwrap();
    let made = core.create_table_native(0, 0, 0, 3, 1).unwrap();
    let (para, control) = (number(&made, "paraIdx"), number(&made, "controlIdx"));
    for (cell, text) in ["가나다", LONG, "라마바"].iter().enumerate() {
        core.insert_text_in_cell_native(0, para, control, cell, 0, 0, text).unwrap();
    }
    core.split_paragraph_in_cell_native(0, para, control, 2, 0, 2, None).unwrap();
    let Control::Table(table) = &mut core.document.sections[0].paragraphs[para].controls[control] else {
        panic!("표가 아니다");
    };
    table.common.treat_as_char = true;
    if let Some(direction) = caption {
        let paragraphs = vec![table.cells[0].paragraphs[0].clone()];
        let width = if matches!(direction, CaptionDirection::Left | CaptionDirection::Right) { 9_000 } else { 8_504 };
        table.caption = Some(Caption { direction, paragraphs, spacing: 850, width, ..Default::default() });
    }
    for p in table.cells.iter_mut().flat_map(|cell| &mut cell.paragraphs) {
        p.line_segs.iter_mut().for_each(|seg| seg.tag &= !LineSeg::TAG_IMPLEMENTATION_PROPERTY);
    }
    let mut core = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
    core.paginate_if_needed();
    assert!(core.measured_sections[0].get_measured_table(para, control).is_some_and(|measured| measured.whole.is_some()));
    (core, para, control)
}
fn shown(core: &DocumentCore, para: usize, control: usize) -> NestedTable {
    let of = |tables: &[MeasuredTable]| {
        let table = tables.iter().find(|t| (t.para_index, t.control_index) == (para, control)).unwrap();
        table.whole.as_ref().unwrap().table.clone()
    };
    let paint = of(&core.measured_tables[0]);
    assert_eq!(paint, of(&core.measured_sections[0].tables), "쪽 나눔과 그리기가 같은 기록을 본다");
    paint
}
/// 지금 글로 표를 처음부터 잰 것.
fn fresh(core: &DocumentCore, para: usize, control: usize) -> NestedTable {
    let tables = core.record_host(0, para).unwrap();
    tables.get(0, control).unwrap().1.whole.table.clone()
}
fn lists(table: &NestedTable) -> Vec<Arc<ListPiece>> {
    table.record.contents.iter().map(|content| content.list.clone()).collect()
}
fn typed(core: &mut DocumentCore, para: usize, control: usize, at: (usize, usize, usize), text: &str) -> bool {
    let made = core.insert_text_in_cell_native_deferred_pagination(0, para, control, at.0, at.1, at.2, text).unwrap();
    serde_json::from_str::<serde_json::Value>(&made).unwrap()["cellFlowChanged"].as_bool().unwrap()
}

/// 줄이 바뀌는 입력·지우기·바꾸기·다른 칸과 둘째 문단으로 옮긴 입력: 걸음마다 화면의 칸은 모두 지금 글의 줄이고 상자는 그대로다. Enter 와 쪽
/// 나눔 뒤에는 처음부터 잰 표 그대로다.
#[test]
fn a_cell_typed_with_pagination_put_off_is_shown_with_its_new_lines() {
    let (mut core, para, control) = opened(None);
    let before = shown(&core, para, control);
    let same = |core: &DocumentCore| {
        let now = shown(core, para, control);
        assert_eq!(lists(&now), lists(&fresh(core, para, control)));
        assert_eq!((&now.record.piece, now.frame), (&before.record.piece, before.frame), "상자는 쪽을 나눌 때까지 그대로다");
    };
    assert!(typed(&mut core, para, control, (0, 0, 3), LONG));
    same(&core);
    assert!(lists(&shown(&core, para, control))[0].lines.len() > 1);
    // 캐럿이 읽는 그림에도 새 줄이 있다: 줄 끝의 캐럿이 첫 줄보다 아래다.
    let y = |at: usize| {
        let made = core.get_cursor_rect_in_cell_native(0, para, control, 0, 0, at).unwrap();
        serde_json::from_str::<serde_json::Value>(&made).unwrap()["y"].as_f64().unwrap()
    };
    assert!(y(3 + LONG.chars().count() - 1) > y(0));
    // 이어서 한 글자: 줄이 안 바뀌면 '그대로'라고 답한다.
    assert!(!typed(&mut core, para, control, (0, 0, 3 + LONG.chars().count()), "나"));
    same(&core);
    assert!(typed(&mut core, para, control, (2, 1, 1), LONG));
    same(&core);
    core.replace_text_in_cell_native_deferred_pagination(0, para, control, 1, 0, 0, 8, "짧게").unwrap();
    same(&core);
    core.delete_text_in_cell_native_deferred_pagination(0, para, control, 0, 0, 3, LONG.chars().count() + 1).unwrap();
    same(&core);
    let rows = |table: &NestedTable| flow(Some(&lists(table)[0]), 0);
    assert_eq!(rows(&shown(&core, para, control)), rows(&before), "지우면 처음 줄로 돌아온다");
    core.flush_deferred_pagination();
    assert_eq!(shown(&core, para, control), fresh(&core, para, control));
    assert!(typed(&mut core, para, control, (0, 0, 0), LONG));
    core.split_paragraph_in_cell_native(0, para, control, 0, 0, 5, None).unwrap();
    assert_eq!(shown(&core, para, control), fresh(&core, para, control));
}

/// 캡션도 새 줄로 보이고, 위 캡션이 자라면 표가 그만큼 내려간다 — 처음부터 잰 틀과 같다.
#[test]
fn a_caption_typed_with_pagination_put_off_moves_its_table() {
    use CaptionDirection::{Bottom, Left, Top};
    for direction in [Top, Bottom, Left] {
        let (mut core, para, control) = opened(Some(direction));
        let before = shown(&core, para, control);
        let cell = TABLE_CAPTION_CELL_SENTINEL;
        assert!(typed(&mut core, para, control, (cell, 0, 3), LONG), "{direction:?}");
        let now = shown(&core, para, control);
        assert_eq!(now, fresh(&core, para, control), "{direction:?}");
        assert_eq!(now.frame != before.frame, matches!(direction, Top));
        core.delete_text_in_cell_native_deferred_pagination(0, para, control, cell, 0, 3, LONG.chars().count()).unwrap();
        assert_eq!(shown(&core, para, control), before);
    }
}

/// 무엇이 바뀌었는지 모르는 동안에는 칸 하나만 바꿔 넣지 않고 그 표를 지금 글로 통째로 다시 짠다. 본문 문단 수가 측정과 다르면 번호가 밀려 다른 표일 수
/// 있으므로 손대지 않는다.
#[test]
fn a_record_that_cannot_be_trusted_is_made_again_from_the_table() {
    let (mut core, para, control) = opened(None);
    let before = shown(&core, para, control);
    core.mark_section_dirty(0);
    assert!(typed(&mut core, para, control, (0, 0, 3), LONG));
    assert_eq!(shown(&core, para, control), fresh(&core, para, control));
    assert_ne!(shown(&core, para, control), before);

    let (mut core, para, control) = opened(None);
    core.mark_section_dirty(0);
    core.document.sections[0].paragraphs.push(Default::default());
    assert!(typed(&mut core, para, control, (0, 0, 3), LONG));
    assert_eq!(shown(&core, para, control), before);
}
