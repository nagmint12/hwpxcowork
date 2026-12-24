//! 엔진 연결의 시험 — 문서 모델로 지은 작은 표를 진짜 줄 층으로 짠다. 값의 근거는 한/글 2022 실측(자리마다 시험지 이름)이다.
use super::super::facts::{cell_padding, list_axis};
use super::super::*;
use crate::model::control::{Bookmark, Control, Field, FieldType, GuideResidue};
use crate::model::image::Picture;
use crate::model::page::ColumnDef;
use crate::model::paragraph::{CharShapeRef, FieldRange, LineSeg, Paragraph};
use crate::model::shape::{TextWrap, VertRelTo};
use crate::model::style::HeadType;
use crate::model::table::{Cell, Table, TablePageBreak};
use crate::model::Padding;
use crate::renderer::style_resolver::{ResolvedCharStyle, ResolvedParaStyle, ResolvedStyleSet};
use std::sync::Arc;

const DPI: f64 = 96.0;
const PAD: i16 = 141;

/// 글자 모양 0 = 10pt, 1 = 30pt. 줄 간격 160% 라 10pt 한 줄의 걸음은 1,600 이다.
fn styles_of(para: ResolvedParaStyle) -> ResolvedStyleSet {
    let char_style = |points: f64| ResolvedCharStyle {
        font_size: points * DPI / 72.0,
        ratio: 1.0,
        ..Default::default()
    };
    ResolvedStyleSet {
        char_styles: vec![char_style(10.0), char_style(30.0)],
        para_styles: vec![para],
        ..Default::default()
    }
}
fn styles() -> ResolvedStyleSet {
    styles_of(ResolvedParaStyle::default())
}
fn cx(styles: &ResolvedStyleSet) -> ListCx<'_> {
    ListCx {
        styles,
        dpi: DPI,
        line_grid: 0,
        space_columns: 1_134,
        stored_lines: true,
        memo: None,
        depth: 0,
    }
}

fn text(text: &str) -> Paragraph {
    let mut at = 0;
    let char_offsets = text
        .chars()
        .map(|ch| {
            let offset = at;
            at += Paragraph::char_stream_len(ch);
            offset
        })
        .collect();
    Paragraph {
        text: text.into(),
        char_offsets,
        char_count: at + 1,
        char_shapes: vec![CharShapeRef {
            start_pos: 0,
            char_shape_id: 0,
        }],
        ..Default::default()
    }
}
/// 글자 `at` 앞에 부호 하나(8유닛)를 끼운다.
fn insert(para: &mut Paragraph, at: usize, control: Control) {
    for offset in &mut para.char_offsets[at..] {
        *offset += 8;
    }
    para.char_count += 8;
    para.controls.push(control);
}
fn picture(inline: bool, width: u32, height: u32) -> Control {
    let mut p = Picture::default();
    (p.common.width, p.common.height) = (width, height);
    p.common.treat_as_char = inline;
    p.common.text_wrap = TextWrap::TopAndBottom;
    p.common.vert_rel_to = VertRelTo::Para;
    p.common.horz_rel_to = crate::model::shape::HorzRelTo::Para;
    p.common.flow_with_text = true;
    Control::Picture(Box::new(p))
}
fn cell(row: u16, col: u16, paragraphs: Vec<Paragraph>) -> Cell {
    Cell {
        row,
        col,
        row_span: 1,
        col_span: 1,
        width: 20_000,
        height: 282,
        paragraphs,
        ..Default::default()
    }
}
/// 한 열짜리 CELL 나눔 표. 안쪽 폭은 20,000 − 282 를 4HU 로 내린 값이다.
fn table(cells: Vec<Vec<Paragraph>>) -> Table {
    let pad = Padding {
        left: PAD,
        right: PAD,
        top: PAD,
        bottom: PAD,
    };
    let mut t = Table {
        row_count: cells.len() as u16,
        col_count: 1,
        page_break: TablePageBreak::RowBreak,
        padding: pad,
        cells: cells
            .into_iter()
            .enumerate()
            .map(|(row, paras)| cell(row as u16, 0, paras))
            .collect(),
        ..Default::default()
    };
    t.common.vert_rel_to = VertRelTo::Para;
    t.common.flow_with_text = true;
    t
}
fn lay(cx: &ListCx<'_>, t: &Table, a: Option<Hu>) -> (Arc<TablePieceRecord>, Option<TableCarry>) {
    let spec = table_spec(t, cx.styles).unwrap();
    match lay_table(cx, t, &spec, None, a, false).unwrap() {
        TableOut::Placed { table, next, .. } => (table.record, next),
        TableOut::NoFit => panic!("첫 행도 못 둠"),
    }
}
/// 첫 칸 목록의 (문단, 글자 자리, y).
fn lines(record: &TablePieceRecord) -> Vec<(u32, u32, Hu)> {
    let list = &record.contents[0].list;
    list.paras
        .iter()
        .flat_map(|p| {
            list.lines[p.lines.start as usize..p.lines.end as usize]
                .iter()
                .map(|l| (p.para, l.utf16, l.y))
        })
        .collect()
}
/// 저장 줄 하나(온 폭). 값은 한/글이 적는 차례 그대로다.
fn seg(text_start: u32, height: i32) -> LineSeg {
    LineSeg {
        text_start,
        line_height: height,
        text_height: height,
        baseline_distance: height * 85 / 100,
        line_spacing: 600,
        segment_width: 19_716,
        tag: LineSeg::TAG_SINGLE_SEGMENT_LINE,
        ..Default::default()
    }
}

#[test]
fn a_table_of_text_is_laid_out_and_split_by_lines() {
    let styles = styles();
    let cx = cx(&styles);
    let t = table(vec![vec![text("가"), text("나"), text("다")]]);
    let (whole, next) = lay(&cx, &t, None);
    assert_eq!(lines(&whole), [(0, 0, 0), (1, 0, 1_600), (2, 0, 3_200)]);
    assert_eq!(
        (whole.piece.h, whole.piece.more, next.is_none()),
        (4_200 + 282, false, true)
    );
    let line = &whole.contents[0].list.lines[0];
    assert_eq!(
        (
            line.box_h,
            line.text_h,
            line.baseline,
            line.spacing,
            line.x,
            line.w
        ),
        (1_000, 1_000, 850, 600, 0, 19_716)
    );

    // 두 줄만 드는 한도: 여유 100 과 안 여백을 뺀 2,600 에 둘째 줄의 아래끝이 꼭 든다.
    let (first, next) = lay(&cx, &t, Some(2_600 + 282 + 100));
    assert_eq!(lines(&first).len(), 2);
    let spec = table_spec(&t, cx.styles).unwrap();
    let TableOut::Placed {
        table: rest,
        next: end,
        ..
    } = lay_table(&cx, &t, &spec, next.as_ref(), Some(50_000), true).unwrap()
    else {
        panic!("이어 놓기는 늘 놓인다")
    };
    assert_eq!(
        (lines(&rest.record), end.is_none()),
        (vec![(2, 0, 0)], true)
    );
    assert_eq!(lines(&lay(&cx, &t, Some(2_599 + 282 + 100)).0).len(), 1);
}

// 저장 줄은 줄 경계와 높이가 틀려도 그대로 받는다(한/글 실측 verify `*_stale_*`). 세로 자리는 읽지 않는다.
#[test]
fn stored_rows_keep_their_breaks_and_heights_but_not_their_y() {
    let styles = styles();
    let cx = cx(&styles);
    let mut p = text("가나다라마바사아자차카타");
    p.line_segs = vec![
        LineSeg {
            vertical_pos: 7_777,
            ..seg(0, 1_500)
        },
        LineSeg {
            vertical_pos: 9_999,
            ..seg(5, 1_000)
        },
    ];
    let stored = |p: &Paragraph| lines(&lay(&cx, &table(vec![vec![p.clone()]]), None).0);
    assert_eq!(stored(&p), [(0, 0, 0), (0, 5, 2_100)]);
    // 문서가 저장 줄을 버리는 문서면 모두 새로 짓는다.
    let fresh = ListCx { stored_lines: false, ..cx };
    assert_eq!(lines(&lay(&fresh, &table(vec![vec![p.clone()]]), None).0), [(0, 0, 0)]);
    // 번호 머리 문단도 버리고, 글머리표 문단은 받는다.
    let headed = |head_type: HeadType| {
        let styles = styles_of(ResolvedParaStyle { head_type, ..Default::default() });
        let list = lay(&self::cx(&styles), &table(vec![vec![p.clone()]]), None).0;
        lines(&list).len()
    };
    assert_eq!([HeadType::Number, HeadType::Outline, HeadType::Bullet].map(headed), [1, 1, 2]);
    // 폭이 하나라도 다르면 그 줄부터 새로 짓는다.
    p.line_segs[1].segment_width += 4;
    assert_eq!(stored(&p), [(0, 0, 0), (0, 5, 2_100)]);
    p.line_segs[0].segment_width += 4;
    assert_eq!(stored(&p), [(0, 0, 0)]);
    // 엔진이 만들어 넣은 줄과 고친 문단의 줄은 저장 줄이 아니다.
    p.line_segs = vec![seg(0, 1_500), seg(5, 1_000)];
    p.line_segs[1].tag |= LineSeg::TAG_IMPLEMENTATION_PROPERTY;
    assert_eq!(stored(&p), [(0, 0, 0)]);
    // 글자 가운데를 가리키는 줄에서 끊는다.
    let mut wide = text("가😀나다");
    wide.line_segs = vec![seg(0, 1_000), seg(2, 1_000)];
    assert_eq!(stored(&wide), [(0, 0, 0)]);
}

// 글자처럼 개체가 든 줄부터 문단 끝까지는 열 때 다시 짓는다(한/글 q24).
#[test]
fn stored_rows_stop_at_the_first_inline_object() {
    let styles = styles();
    let cx = cx(&styles);
    let mut p = text("가나다라마바");
    insert(&mut p, 4, picture(true, 1_000, 800));
    p.line_segs = vec![seg(0, 1_500), seg(3, 1_500), seg(13, 1_500)];
    let host = ListHost {
        kind: ListKind::TableCell,
        width: 19_718,
        pad_left: 141,
        pad_right: 141,
        limit: None,
        closed: true,
        may_reject: false,
    };
    let facts = |p: &Paragraph| para_facts(&cx, 0, p, &host, &InlineSizes::default(), true).unwrap();
    let made = facts(&p);
    assert_eq!(
        (made.stored.len(), made.stored[0].end, made.stored[0].last),
        (1, 3, false)
    );
    // 떠 있는 그림은 저장 줄을 막지 않는다.
    p.controls[0] = picture(false, 1_000, 800);
    let made = facts(&p);
    assert_eq!(
        made.stored
            .iter()
            .map(|l| (l.utf16, l.end))
            .collect::<Vec<_>>(),
        [(0, 3), (3, 13), (13, 14)]
    );
    assert_eq!(
        (made.objects[0].utf16, made.objects[0].size),
        (4, (1_000, 800))
    );
}

// 단 정의가 든 문단에서 1단이어도 묶음이 갈린다. 간격은 구역의 값(한/글 q23). 글 뒤에 있어도 같고(`rv9_band`) 첫 문단의 것은 아니다.
#[test]
fn a_repeated_column_definition_opens_a_new_band() {
    let styles = styles();
    let cx = cx(&styles);
    let columns = || {
        Control::ColumnDef(ColumnDef {
            column_count: 1,
            ..Default::default()
        })
    };
    let banded = |para: usize, at: usize| {
        let mut paras = vec![text("가"), text("나")];
        insert(&mut paras[para], at, columns());
        lines(&lay(&cx, &table(vec![paras]), None).0)[1].2
    };
    // 앞 묶음의 높이 1,000(끝 줄 간격은 빠진다) + 1,134.
    assert_eq!(banded(1, 0), 2_134);
    assert_eq!((banded(0, 0), banded(0, 1), banded(1, 1)), (1_600, 1_600, 2_134));
}

// 제 여백을 켠 칸의 음수 여백은 그대로 쓴다(한/글 공개 문서: 위아래 −1 이면 칸이 글보다 2 작다).
#[test]
fn a_cells_own_negative_padding_is_used_as_written() {
    let styles = styles();
    let cx = cx(&styles);
    let mut t = table(vec![vec![text("가")]]);
    t.cells[0].height = 100;
    t.cells[0].apply_inner_margin = true;
    t.cells[0].padding = Padding {
        left: 0,
        right: 0,
        top: -1,
        bottom: -1,
    };
    assert_eq!(cell_padding(&t.cells[0], &t).top, -1);
    assert_eq!(lay(&cx, &t, None).0.piece.h, 998);
    // HWPX 의 부호 없는 32비트 음수는 파서가 모델에 0 으로 두고 따로 적는다.
    (t.cells[0].padding, t.cells[0].as_hangul.padding) = (Padding::default(), t.cells[0].padding);
    assert_eq!(lay(&cx, &t, None).0.piece.h, 998);
    t.cells[0].apply_inner_margin = false;
    assert_eq!(lay(&cx, &t, None).0.piece.h, 1_282);
}

// 여는 단계가 고쳐 적은 칸 폭 대신 한/글이 쓰는 폭으로 짠다. 그 뒤 편집으로 폭이 바뀌면 바뀐 폭이다.
#[test]
fn a_width_changed_on_opening_is_read_the_hangul_way() {
    let styles = styles();
    let cx = cx(&styles);
    let mut t = table(vec![vec![text("가")]]);
    t.cells[0].as_hangul.width = Some((20_000, 21_000));
    assert_eq!(lay(&cx, &t, None).0.piece.w, 21_000);
    t.cells[0].width = 15_000;
    assert_eq!(lay(&cx, &t, None).0.piece.w, 15_000);
}

// 여는 단계가 낡은 줄로 보고 새로 지은 문단은 파일의 줄을 받는다. 다시 지으면 버린다.
#[test]
fn the_file_rows_outlive_the_opening_reflow() {
    let styles = styles();
    let cx = cx(&styles);
    let mut p = text("가나");
    p.line_segs = vec![seg(0, 1_000)];
    p.file_lines = Some(Box::new(crate::model::paragraph::FileLines {
        line_segs: vec![seg(0, 1_600)],
        axis_shift: 0,
        stale_at: None,
    }));
    let height = |p: &Paragraph| lay(&cx, &table(vec![vec![p.clone()]]), None).0.piece.h;
    assert_eq!(height(&p), 1_882);
    p.replace_line_segs(vec![seg(0, 1_000)]);
    assert_eq!(height(&p), 1_282);
}

// 편집 뒤에는 앞의 몇 줄만 파일의 것이다(한/글 README 7.4). 뒤의 낡은 줄은 깨져 있어도 앞줄을 버리게 하지 않는다. 여는 단계가 남긴 파일 줄이
// 있으면 그 줄을 통째로 읽는다.
#[test]
fn only_the_file_rows_of_an_edited_paragraph_are_stored_rows() {
    let styles = styles();
    let mut p = text("가나다라마바사아자차카타");
    let mut with = |rows: Option<u32>, starts: &[u32]| {
        p.line_segs = starts.iter().map(|at| seg(*at, 1_500)).collect();
        p.file_rows = rows;
        accepted(&p)
    };
    assert_eq!(with(None, &[0, 3, 6, 9]), [0, 3, 6, 9]);
    assert_eq!(with(Some(2), &[0, 3, 6, 9]), [0, 3]);
    assert_eq!(with(Some(2), &[0, 3, 6, 99]), [0, 3]);
    assert!(with(Some(0), &[0, 3, 6, 9]).is_empty());
    p.line_segs[3].tag |= LineSeg::TAG_IMPLEMENTATION_PROPERTY;
    p.file_rows = Some(1);
    assert_eq!(accepted(&p), [0]);
    // 남은 줄 수가 다르면 칸 목록의 기억도 다르다.
    let host = ListHost {
        kind: ListKind::TableCell,
        width: 19_718,
        pad_left: 141,
        pad_right: 141,
        limit: None,
        closed: true,
        may_reject: false,
    };
    let key = |rows| {
        let p = Paragraph { file_rows: rows, ..p.clone() };
        list_key(&cx(&styles), &[p], &host, false).unwrap()
    };
    assert!(key(Some(1)) != key(Some(2)) && key(None) != key(Some(0)));
    p.file_lines = Some(Box::new(crate::model::paragraph::FileLines {
        line_segs: [0, 5].map(|at| seg(at, 1_500)).to_vec(),
        axis_shift: 0,
        stale_at: None,
    }));
    p.file_rows = Some(0);
    assert_eq!(accepted(&p), [0, 5]);
}

// 새로 짓기 시작할 줄이 세 글자 이하이고 앞 줄에 붙을 수 있으면 한 줄씩 더 앞으로 간다(한/글 2022 실측 `v7_short` V01–V10).
#[test]
fn a_short_row_that_may_join_the_one_before_it_is_laid_out_again() {
    let styles = styles();
    let settled = |third: u32, marks: &[(usize, char)]| {
        let mut letters: Vec<char> = "가".repeat(130).chars().collect();
        for (at, ch) in marks {
            letters[*at] = *ch;
        }
        let mut p = text(&letters.into_iter().collect::<String>());
        p.line_segs = [0, 20, third, 50, 53, 73, 93].map(|at| seg(at, 1_500)).to_vec();
        p.insert_text_at(60, "가");
        settle_file_rows(&mut p, &styles);
        p.file_rows.unwrap()
    };
    assert_eq!(settled(40, &[(50, '(')]), 2);
    assert_eq!(settled(40, &[(51, ')')]), 2);
    assert_eq!(settled(40, &[(52, ')')]), 3);
    assert_eq!(settled(40, &[]), 3);
    assert_eq!(settled(47, &[(50, '('), (47, '(')]), 1);
    assert_eq!(settled(40, &[(51, '.')]), 2);
    assert_eq!(settled(40, &[(50, '$')]), 2);
    assert_eq!(settled(40, &[(50, ')')]), 3);
    assert_eq!(settled(40, &[(51, '(')]), 3);
}

#[test]
fn stored_rows_are_dropped_by_bit_three_of_the_track_change_flags() {
    use crate::model::document::{DocInfo, RawRecord};
    let keeps = |flags: Option<u32>| {
        let mut info = DocInfo::default();
        info.extra_records.extend(flags.map(|flags| RawRecord {
            tag_id: crate::parser::tags::HWPTAG_TRACKCHANGE,
            level: 1,
            data: flags.to_le_bytes().to_vec(),
        }));
        keeps_stored_lines(&info)
    };
    assert_eq!([Some(0), Some(48), Some(8), Some(56), None].map(keeps), [false, false, true, true, true]);
}

/// 저장 줄 1,500 짜리로 받은 줄들의 시작 글자. 새로 지은 줄은 1,000 이라 갈린다.
fn accepted(p: &Paragraph) -> Vec<u32> {
    let styles = styles();
    let record = lay(&cx(&styles), &table(vec![vec![p.clone()]]), None).0;
    record.contents[0].list.lines.iter().filter(|l| l.box_h == 1_500).map(|l| l.utf16).collect()
}

// 줄 경계가 이상해도 받는다: 같은 시작의 되풀이, 앞뒤가 바뀜, 0 이 아닌 첫 줄, 모두 0, '첫 조각' 표지가 한 줄만 빠짐, 끝 표지에서 시작하는 줄.
// 깨진 줄(문단 길이를 넘음, 부호 한가운데, '첫 조각' 표지가 하나도 없음)은 문단째 버린다(한/글 2022 실측 `stored7` st7_shape).
#[test]
fn odd_partitions_are_kept_and_broken_ones_drop_the_whole_paragraph() {
    let mut p = text("가나다라마바사아자차카타");
    let with = |p: &mut Paragraph, starts: &[u32]| {
        p.line_segs = starts.iter().map(|at| seg(*at, 1_500)).collect();
        accepted(p)
    };
    for starts in [&[0, 5, 5][..], &[0, 8, 4], &[3, 5], &[0, 0, 0], &[0, 5, 13]] {
        assert_eq!(with(&mut p, starts), starts, "{starts:?}");
    }
    assert!(with(&mut p, &[0, 5, 14]).is_empty());
    p.line_segs = vec![seg(0, 1_500), seg(5, 1_500)];
    p.line_segs[1].tag &= !LineSeg::TAG_FIRST_SEGMENT;
    assert_eq!(accepted(&p), [0, 5]);
    p.line_segs[0].tag &= !LineSeg::TAG_FIRST_SEGMENT;
    assert!(accepted(&p).is_empty());
    insert(&mut p, 4, Control::Bookmark(Bookmark::default()));
    assert_eq!(with(&mut p, &[0, 4]), [0, 4]);
    assert!(with(&mut p, &[0, 7]).is_empty());
}

// 번호가 새로 매겨진 부호가 든 줄의 앞 줄부터 버린다(한/글 2022 실측 `stored7` R02·R15·R16).
#[test]
fn a_renumbered_mark_drops_the_rows_from_the_one_before_it() {
    let mut p = text("가나다라마바사아자차카타");
    let rows = |stale_at: u32, p: &mut Paragraph| {
        p.file_lines = Some(Box::new(crate::model::paragraph::FileLines {
            line_segs: [0, 3, 6, 9].map(|at| seg(at, 1_500)).to_vec(),
            axis_shift: 0,
            stale_at: Some(stale_at),
        }));
        accepted(p)
    };
    assert_eq!([1, 4, 7, 11].map(|at| rows(at, &mut p)), [vec![], vec![], vec![0], vec![0, 3]]);
}

// 캡션에 저장된 틀 폭이 지금 폭과 다르면 캡션의 저장 줄을 통째로 버린다(한/글 2022 실측 `stored7` K05).
#[test]
fn a_caption_of_another_width_drops_its_stored_rows() {
    use crate::model::shape::{Caption, CaptionDirection};
    let styles = styles();
    let mut p = text("가");
    p.line_segs = vec![seg(0, 1_500)];
    p.line_segs[0].segment_width = 20_000;
    let mut t = table(vec![vec![text("가")]]);
    let mut size = |max_width: u32| {
        t.caption = Some(Caption {
            direction: CaptionDirection::Top,
            max_width,
            paragraphs: vec![p.clone()],
            ..Default::default()
        });
        lay_table(&cx(&styles), &t, &table_spec(&t, &styles).unwrap(), None, None, false).map(|out| match out {
            TableOut::Placed { h, .. } => h,
            TableOut::NoFit => 0,
        })
    };
    assert_eq!([size(20_000).unwrap(), size(19_000).unwrap()], [2_782, 2_282]);
}

// 여는 단계가 내용에 맞춰 올린 칸 높이 대신 파일에 적힌 높이로 행을 연다(한/글 `q24_storedobj_metric`: 2,500 ↔ 4,462).
#[test]
fn a_height_raised_on_opening_is_read_as_written() {
    let mut t = table(vec![vec![text("가")]]);
    t.cells[0].height = 4_462;
    t.cells[0].as_hangul.height = Some((4_462, 2_500));
    let declared = |t: &Table| table_spec(t, &styles()).unwrap().cells[0].decl_h;
    assert_eq!(declared(&t), 2_500);
    t.cells[0].height = 3_000;
    assert_eq!(declared(&t), 3_000);
}

// 글상자 높이 = 안 여백 + 글 목록의 사용 높이. 첫 문단의 위 간격도 들고, 저장 줄은 읽지 않으며, 크기를 고정하면 그대로다
// (한/글 공개 문서 `rowbreak-problem-pages`: 위 간격 500 까지 20,245 · 시험지 textbox_probe: 6,000 → 7,606).
#[test]
fn a_text_box_grows_by_the_same_list_layout() {
    use crate::model::shape::{RectangleShape, ShapeObject, TextBox};
    let styles = styles_of(ResolvedParaStyle { spacing_before: 500.0 * DPI / 7_200.0, ..Default::default() });
    let cx = cx(&styles);
    let mut shape = RectangleShape::default();
    (shape.common.width, shape.common.height, shape.common.treat_as_char) = (20_000, 1_000, true);
    let mut first = text("가");
    first.line_segs = vec![seg(0, 9_000)];
    shape.drawing.text_box = Some(TextBox {
        margin_left: 283,
        margin_right: 283,
        margin_top: 283,
        margin_bottom: 283,
        paragraphs: vec![first, text("나")],
        ..Default::default()
    });
    let size = |shape: &RectangleShape| {
        super::super::facts::inline_size(&cx, &Control::Shape(Box::new(ShapeObject::Rectangle(shape.clone()))))
    };
    // 500 + 1,000 + 600 + 500 + 1,000 + 안 여백 566.
    assert_eq!(size(&shape), (20_000, 4_166));
    // 여는 단계가 덜 늘려 둔 높이에서도 같다.
    (shape.common.auto_grow_base_height, shape.common.height) = (Some(1_000), 3_666);
    assert_eq!(size(&shape), (20_000, 4_166));
    (shape.common.auto_grow_base_height, shape.common.height) = (None, 5_000);
    assert_eq!(size(&shape), (20_000, 5_000));
    (shape.common.size_protect, shape.common.height) = (true, 1_000);
    assert_eq!(size(&shape), (20_000, 1_000));
}

// 파서가 모델에 싣지 않은 개체도 크기와 자리만큼 조판한다(한/글 `issue8483__report_hwp`: 글 앞 1×3,076 이 칸 높이를 정함).
#[test]
fn an_object_left_out_of_the_model_still_takes_its_place() {
    let styles = styles();
    let cx = cx(&styles);
    let mut p = text("가나");
    insert(&mut p, 1, Control::Bookmark(Bookmark::default()));
    let mut front = picture(false, 1, 3_076);
    if let Control::Picture(picture) = &mut front {
        picture.common.text_wrap = TextWrap::InFrontOfText;
    }
    p.unread_objects.push(crate::model::paragraph::UnreadObject {
        at: 1,
        char_shape_id: 0,
        control: front,
    });
    let record = lay(&cx, &table(vec![vec![p.clone()]]), None).0;
    let list = &record.contents[0].list;
    assert_eq!((list.used, list.objects.len(), list.objects[0].key.control), (3_076, 1, 0));
    // 8자리를 갖는다: 가 · 개체 · 책갈피 · 나.
    let own = list_axis(&p).unwrap();
    assert_eq!((own.char_offsets, own.char_count, own.controls.len()), (vec![0, 17], 19, 2));
}

// 두께 없는 선은 1 로 친다(공개 문서의 놓인 선 222개). 폭도 줄 채움에 든다.
#[test]
fn a_flat_line_shape_takes_one_unit() {
    use crate::model::shape::{LineShape, ShapeObject};
    let styles = styles();
    let mut shape = LineShape::default();
    (shape.common.width, shape.common.treat_as_char) = (5_000, true);
    let control = Control::Shape(Box::new(ShapeObject::Line(shape)));
    assert_eq!(super::super::facts::inline_size(&cx(&styles), &control), (5_000, 1));
}

// 자리차지 그림은 앵커 줄을 아래로 밀고 칸을 키운다. 빈 앵커 줄은 폭 0 으로 제자리에 남지만, 첫 줄을 들여쓰면 그림 아래로 간다(한/글 q25).
#[test]
fn an_indented_empty_anchor_goes_below_its_object() {
    let anchored = |indent: f64, own: &str| {
        let styles = styles_of(ResolvedParaStyle {
            indent,
            ..Default::default()
        });
        let mut p = text(own);
        insert(&mut p, 0, picture(false, 5_000, 3_000));
        let record = lay(&cx(&styles), &table(vec![vec![p]]), None).0;
        let list = &record.contents[0].list;
        (list.lines[0].y, list.lines[0].w, list.used)
    };
    assert_eq!(anchored(0.0, ""), (0, 0, 3_000));
    assert_eq!(anchored(-10.0, ""), (0, 0, 3_000));
    assert_eq!(anchored(0.02, ""), (3_000, 19_716, 4_000));
    assert_eq!(anchored(0.0, "가"), (3_000, 19_716, 4_000));

    // 앞 문단에서 연 필드를 닫는 부호가 있으면 빈 앵커가 아니다.
    let styles = styles();
    let mut p = text("");
    insert(&mut p, 0, picture(false, 5_000, 3_000));
    p.char_count += 8;
    p.orphan_field_ends.push(Default::default());
    let record = lay(&cx(&styles), &table(vec![vec![p]]), None).0;
    assert_eq!(record.contents[0].list.lines[0].y, 3_000);
}

// 안쪽 표는 같은 고리로 되풀이해 짜고, 조각 경계에서 이어진다.
#[test]
fn an_inner_table_is_laid_out_by_the_same_loops() {
    let styles = styles();
    let cx = cx(&styles);
    let mut inner = table(vec![vec![text("가"), text("나"), text("다"), text("라")]]);
    inner.cells[0].width = 10_000;
    inner.common.text_wrap = TextWrap::TopAndBottom;
    inner.common.horz_rel_to = crate::model::shape::HorzRelTo::Para;
    let mut p = text("");
    insert(&mut p, 0, Control::Table(Box::new(inner)));
    let t = table(vec![vec![p, text("끝")]]);
    let (whole, _) = lay(&cx, &t, None);
    let list = &whole.contents[0].list;
    let nested = list.objects[0].table.as_ref().unwrap();
    assert_eq!(
        (
            list.objects[0].h,
            nested.record.contents[0].list.lines.len()
        ),
        (5_800 + 282, 4)
    );
    // 뒤 글은 안쪽 표 아래.
    assert_eq!(list.lines.last().unwrap().y, 5_800 + 282);

    let (first, next) = lay(&cx, &t, Some(4_000));
    let object = &first.contents[0].list.objects[0];
    assert!(object.more && next.is_some());
    // 뒤 글은 모두 다음 조각으로 간다. 빈 앵커 줄은 폭 0 으로 이 조각에서 쓰였다.
    assert_eq!(lines(&first), [(0, 0, 0)]);
    let carry = &next.unwrap().lists[0].1;
    assert_eq!(
        (carry.start.map(|s| s.para), carry.queue.len()),
        (Some(1), 1)
    );
}

// 글자 단위 문단에서 폭 0 부호는 영문 낱말 가운데여도 줄 끝 자리다. 어절 단위에서는 아니다(한/글 q20·q28).
#[test]
fn a_zero_width_mark_splits_a_word_only_in_character_units() {
    let breaks = |unit: u8| {
        let styles = styles_of(ResolvedParaStyle {
            korean_break_unit: unit,
            ..Default::default()
        });
        let mut t = table(vec![vec![text("abcde fghijklmnopqrstuv")]]);
        t.cells[0].width = 282 + 5_100;
        insert(
            &mut t.cells[0].paragraphs[0],
            9,
            Control::Bookmark(Bookmark::default()),
        );
        lines(&lay(&cx(&styles), &t, None).0)[1].1
    };
    // 낱말 머리(6)로 되감는 대신 부호 뒤(17)에서 끊긴다 — 앞의 아홉 글자는 이 줄에 든다.
    assert_eq!(breaks(0), 6);
    assert!(breaks(1) >= 9, "{}", breaks(1));
}

// 글이 넘치면 뒤 개체째가 아니라 앞 낱말째 내려간다(어절 단위 — 한/글 q28). 글자 단위면 개체 앞에서 끊긴다.
#[test]
fn an_inline_object_sticks_to_its_word_in_word_units() {
    let second = |unit: u8| {
        let styles = styles_of(ResolvedParaStyle {
            korean_break_unit: unit,
            ..Default::default()
        });
        let mut t = table(vec![vec![text("가나다 라마바")]]);
        t.cells[0].width = 282 + 6_900;
        insert(&mut t.cells[0].paragraphs[0], 6, picture(true, 3_000, 800));
        lines(&lay(&cx(&styles), &t, None).0)[1].1
    };
    assert_eq!((second(0), second(1)), (4, 6));
}

// 개체만 든 줄의 높이는 개체 높이다. 줄 간격은 개체의 글자 모양으로 센다(한/글 q33: 그림 800 → 줄 800·간격 600).
#[test]
fn a_row_of_only_an_object_has_the_objects_height() {
    let styles = styles_of(ResolvedParaStyle {
        korean_break_unit: 1,
        ..Default::default()
    });
    let cx = cx(&styles);
    let mut p = text("가나");
    insert(&mut p, 1, picture(true, 19_716, 800));
    let record = lay(&cx, &table(vec![vec![p]]), None).0;
    let list = &record.contents[0].list;
    let rows: Vec<_> = list
        .lines
        .iter()
        .map(|l| (l.utf16, l.text_h, l.baseline, l.spacing))
        .collect();
    assert_eq!(
        rows,
        [
            (0, 1_000, 850, 600),
            (1, 800, 680, 600),
            (9, 1_000, 850, 600)
        ]
    );
    // 개체의 위끝 = 줄 위끝 + 기준선 − 차지 높이 × 85%.
    assert_eq!((list.objects[0].y, list.objects[0].h), (1_600, 800));
}

// 안 고친 누름틀의 안내 글은 글자로 조판한다. 글자 자리도 그 글을 품은 축이다(저장 줄이 그 축으로 적혀 있다).
#[test]
fn guide_text_taken_off_the_model_is_put_back_for_layout() {
    let mut p = text("가나");
    let field = Field {
        field_type: FieldType::ClickHere,
        guide_residue: Some(GuideResidue {
            text: "여기에".into(),
            char_shape_id: 1,
        }),
        ..Field::default()
    };
    insert(&mut p, 1, Control::Field(field));
    // 필드 끝 부호.
    p.char_offsets[1] += 8;
    p.char_count += 8;
    p.field_ranges.push(FieldRange {
        start_char_idx: 1,
        end_char_idx: 1,
        control_idx: 0,
        ..Default::default()
    });
    let out = list_axis(&p).unwrap();
    assert_eq!(
        (out.text.as_str(), &out.char_offsets[..]),
        ("가여기에나", &[0, 9, 10, 11, 20][..])
    );
    assert_eq!(out.char_count, p.char_count + 3);
    assert_eq!(
        (
            out.field_ranges[0].start_char_idx,
            out.field_ranges[0].end_char_idx
        ),
        (1, 4)
    );
    let shapes: Vec<_> = out
        .char_shapes
        .iter()
        .map(|s| (s.start_pos, s.char_shape_id))
        .collect();
    assert_eq!(shapes, [(0, 0), (9, 1), (12, 0)]);

    // 세 축: 목록(9–11 이 안내 글) · 모델 · 파일(적혀 있던 안내 글이라 목록과 같다).
    let inserts = axis_inserts(&p);
    let guide = AxisInsert { raw: 9, units: 3, chars: 3, control: 0, guide: true, in_file: true };
    assert_eq!(inserts, [guide]);
    assert_eq!([0, 9, 10, 12, 20].map(|at| to_model(&inserts, at)), [(0, None), (9, None), (9, Some((0, 1))), (9, None), (17, None)]);
    assert_eq!([0, 9, 17].map(|raw| to_axis(&inserts, raw)), [0, 9, 20]);
    assert_eq!([0, 9, 10, 12, 20].map(|at| to_file(&inserts, at)), [0, 9, 10, 12, 20]);

    if let Control::Field(field) = &mut p.controls[0] {
        field.guide_residue = None;
    }
    assert!(list_axis(&p).is_none());
    assert!(axis_inserts(&p).is_empty());
    // 열면서 넣은 글(안내 글·상호 참조 번호)은 파일에 안 적는다 — 그 한가운데서 시작하는 줄은 필드 자리로 모인다.
    if let Control::Field(field) = &mut p.controls[0] {
        field.layout_crossref_display = Some("12".into());
    }
    let inserts = axis_inserts(&p);
    assert_eq!(inserts, [AxisInsert { units: 2, chars: 2, guide: false, in_file: false, ..guide }]);
    assert_eq!([9, 10, 11, 19].map(|at| to_file(&inserts, at)), [9, 9, 9, 17]);
}

// 모델이 싣지 않은 개체와 안내 글이 섞여도 모든 글자의 자리가 사본과 맞고, 부호 차례도 되돌아온다.
#[test]
fn the_axes_meet_at_every_letter_of_the_copy() {
    let mut p = text("가나다라");
    for (at, control) in [(1, 0), (3, 1)] {
        let residue = GuideResidue { text: "여기😀".into(), char_shape_id: 1 };
        let guide_residue = (control == 0).then_some(residue);
        let layout_crossref_display = (control == 1).then(|| "7".to_string());
        let field = Field { field_type: FieldType::ClickHere, guide_residue, layout_crossref_display, ..Field::default() };
        insert(&mut p, at, Control::Field(field));
        p.char_offsets[at..].iter_mut().for_each(|offset| *offset += 8);
        p.char_count += 8;
        p.field_ranges.push(FieldRange { start_char_idx: at, end_char_idx: at, control_idx: control, ..Default::default() });
    }
    // 모델 축: 가 0 · 필드 1–16 · 나 17 · 다 18 · 필드 19–34 · 라 35. 개체 둘은 나 앞과 라 뒤.
    assert_eq!(p.char_offsets, [0, 17, 18, 35]);
    for at in [18, 36] {
        p.unread_objects.push(crate::model::paragraph::UnreadObject { at, char_shape_id: 0, control: picture(false, 1, 1) });
    }
    let (own, inserts) = (list_axis(&p).unwrap(), axis_inserts(&p));
    let kinds: Vec<_> = inserts.iter().map(|i| (i.raw, i.units, i.chars, i.control, i.in_file)).collect();
    assert_eq!(kinds, [(9, 4, 3, 0, true), (18, 8, 0, 1, false), (27, 1, 1, 1, false), (36, 8, 0, 3, false)]);
    let letters: Vec<u32> = own.text.chars().zip(&own.char_offsets).filter(|(ch, _)| "가나다라".contains(*ch)).map(|(_, at)| *at).collect();
    assert_eq!(letters.iter().map(|at| to_model(&inserts, *at)).collect::<Vec<_>>(), p.char_offsets.iter().map(|at| (*at, None)).collect::<Vec<_>>());
    assert_eq!(letters.iter().map(|at| to_file(&inserts, *at)).collect::<Vec<_>>(), [0, 21, 22, 39]);
    assert_eq!([0, 17, 35].map(|raw| to_axis(&inserts, raw)), [letters[0], letters[1], letters[3]]);
    // 사본의 부호: 필드 · 개체 · 필드 · 개체.
    assert_eq!([0, 1, 2, 3].map(|control| model_control(&inserts, control)), [Some(0), None, Some(1), None]);
}

// 긴 문단이 여러 조각에 걸치면 앞 조각이 지은 줄을 넘겨받는다. 넘겨받지 않고 지은 것과 같고, 글이 바뀌면 쓰지 않는다.
#[test]
fn a_long_paragraph_hands_its_rows_to_the_next_piece() {
    let styles = styles_of(ResolvedParaStyle { korean_break_unit: 1, ..Default::default() });
    let cx = cx(&styles);
    let mut t = table(vec![vec![text(&"가".repeat(200)), text("끝")]]);
    let spec = table_spec(&t, cx.styles).unwrap();
    let next = |t: &Table, carry: &TableCarry| match lay_table(&cx, t, &spec, Some(carry), Some(6_000), true).unwrap() {
        TableOut::Placed { table, next, .. } => (table.record, next),
        TableOut::NoFit => panic!("이어 놓기는 늘 놓인다"),
    };
    let (first, carry) = lay(&cx, &t, Some(6_000));
    let carry = carry.unwrap();
    assert!(carry.lists[0].1.built.0.is_some());
    assert!(first.contents[0].list.paras[0].more);
    let mut bare = carry.clone();
    bare.lists[0].1.built = Default::default();
    assert_eq!(next(&t, &carry), next(&t, &bare));

    t.cells[0].paragraphs[0] = text(&"나 ".repeat(200));
    assert_eq!(next(&t, &carry), next(&t, &bare));
}

// 줄바꿈으로 끝나는 문단에서 빈 끝 줄만 넘어가면 두 몫의 끝 자리가 같다. 이어지는지는 `more` 가 말한다.
#[test]
fn the_last_empty_row_of_a_paragraph_can_go_over_alone() {
    let styles = styles();
    let cx = cx(&styles);
    let t = table(vec![vec![text("가\n나\n")]]);
    let (first, carry) = lay(&cx, &t, Some(3_000));
    let spec = table_spec(&t, cx.styles).unwrap();
    let TableOut::Placed { table: last, next, .. } =
        lay_table(&cx, &t, &spec, carry.as_ref(), Some(9_000), true).unwrap()
    else {
        panic!("이어 놓기는 늘 놓인다")
    };
    assert!(next.is_none());
    let part = |record: &TablePieceRecord| {
        let para = &record.contents[0].list.paras[0];
        (para.end, para.more, para.lines.len())
    };
    assert_eq!((part(&first), part(&last.record)), ((4, true, 2), (4, false, 1)));
}

// 기억은 결과를 바꾸지 않고, 한도가 달라도 같은 것을 다시 쓴다. 개체가 든 칸은 기억하지 않는다.
#[test]
fn the_memo_reuses_whole_lists_across_limits() {
    let styles = styles();
    let memo = ListMemo::default();
    let plain = cx(&styles);
    let with = ListCx {
        memo: Some(&memo),
        ..plain
    };
    let mut t = table(vec![
        vec![text("가"), text("나")],
        vec![text("가"), text("나")],
        vec![text("다")],
    ]);
    let same = |t: &Table, a: Option<Hu>| {
        let (x, y) = (lay(&plain, t, a), lay(&with, t, a));
        assert_eq!(x, y);
    };
    for a in [None, Some(9_000), Some(6_000), Some(3_500), Some(1_500)] {
        same(&t, a);
    }
    let stats = memo.stats();
    // 첫 두 행은 내용이 같아 열쇠도 같다.
    assert_eq!((stats.entries, stats.verify_mismatches), (2, 0));
    assert!(stats.hits > 0);

    memo.set_verify(true);
    same(&t, None);
    let whole = memo.stats().verify_checks;
    same(&t, Some(6_000));
    // 찾은 결과와, 한도 안에서 다시 쓴 결과를 따로 견준다.
    assert!(memo.stats().verify_checks > 2 * whole && memo.stats().verify_mismatches == 0);
    memo.set_verify(false);

    // 저장 줄의 세로 자리는 열쇠가 아니고 높이는 열쇠다.
    let print = |vertical_pos: i32, height: i32| {
        let p = Paragraph {
            line_segs: vec![LineSeg {
                vertical_pos,
                ..seg(0, height)
            }],
            ..text("가")
        };
        let host = ListHost {
            kind: ListKind::TableCell,
            width: 1,
            pad_left: 0,
            pad_right: 0,
            limit: None,
            closed: true,
            may_reject: false,
        };
        list_key(&plain, &[p], &host, false)
    };
    assert_eq!(print(0, 1_000), print(5_000, 1_000));
    assert_ne!(print(0, 1_000), print(0, 1_100));

    let before = memo.stats().entries;
    insert(&mut t.cells[2].paragraphs[0], 0, picture(true, 500, 500));
    same(&t, None);
    assert_eq!(memo.stats().entries, before);
    assert!(memo.stats().uncached > 0);
}

// 바깥 여백과 위·아래 캡션은 A 에서 빠지고 차지 크기에 든다. 위 캡션은 첫 조각에만, 아래 캡션의 자리는 모든 조각에서 비워 두되 크기에는
// 마지막 조각만.
#[test]
fn margins_and_captions_are_taken_from_the_budget() {
    use crate::model::shape::{Caption, CaptionDirection};
    let styles = styles();
    let cx = cx(&styles);
    let mut t = table(vec![vec![text("가"), text("나"), text("다")]]);
    (
        t.outer_margin_top,
        t.outer_margin_bottom,
        t.outer_margin_left,
    ) = (200, 300, 50);
    let caption = |direction| Caption {
        direction,
        spacing: 850,
        paragraphs: vec![text("표")],
        ..Default::default()
    };
    let size = |t: &Table, a: Option<Hu>| {
        let spec = table_spec(t, cx.styles).unwrap();
        match lay_table(&cx, t, &spec, None, a, false).unwrap() {
            TableOut::Placed {
                h,
                table,
                next,
                need,
                ..
            } => (h, table.frame, next.is_some(), need),
            TableOut::NoFit => panic!("첫 행도 못 둠"),
        }
    };
    let body = 4_200 + 282;
    let plain = size(&t, None);
    assert_eq!((plain.0, plain.1, plain.2), (body + 500, (50, 200), false));
    // 다시 짜지 않아도 되는 가장 작은 A 에서 그대로 들고, 1 작으면 잘린다.
    let need = plain.3.unwrap();
    assert_eq!(
        (size(&t, Some(need)).0, size(&t, Some(need)).2),
        (body + 500, false)
    );
    assert!(size(&t, Some(need - 1)).2);
    t.caption = Some(caption(CaptionDirection::Top));
    assert_eq!(
        (size(&t, None).0, size(&t, None).1),
        (body + 500 + 1_850, (50, 200 + 1_850))
    );
    t.caption = Some(caption(CaptionDirection::Bottom));
    assert_eq!(
        (size(&t, None).0, size(&t, None).1),
        (body + 500 + 1_850, (50, 200))
    );
    let cut = size(&t, Some(size(&t, None).3.unwrap() - 1));
    // 잘린 조각에는 아래 캡션이 없다.
    assert_eq!((cut.0 < body + 500, cut.2), (true, true));
}

// 캡션을 그리는 조각의 기록에 캡션 글줄도 함께 있다. 진단 JSON 의 꼴은 그대로이고(판정 도구의 약속), 조판 묶음에는 실린다.
#[test]
fn a_drawn_caption_brings_its_rows() {
    use crate::model::shape::{Caption, CaptionDirection};
    let styles = styles();
    let cx = cx(&styles);
    let mut t = table(vec![vec![text("가"), text("나"), text("다")]]);
    let mut placed = |direction, a| {
        t.caption = Some(Caption { direction, spacing: 850, width: 3_000, paragraphs: vec![text("표")], ..Default::default() });
        match lay_table(&cx, &t, &table_spec(&t, cx.styles).unwrap(), None, a, false).unwrap() {
            TableOut::Placed { table, .. } => table,
            TableOut::NoFit => panic!("첫 행도 못 둠"),
        }
    };
    let top = placed(CaptionDirection::Top, None);
    let list = top.caption_list.as_ref().unwrap();
    assert_eq!((list.used, list.lines.len(), top.caption.unwrap()[3]), (1_000, 1, 1_000));
    // 옆 캡션의 상자는 표 높이이고 글 높이는 목록에 있다.
    let side = placed(CaptionDirection::Left, None);
    assert_eq!((side.caption_list.as_ref().unwrap().used, side.caption.unwrap()[3]), (1_000, 4_482));
    // 잘린 조각은 아래 캡션을 그리지 않는다.
    let cut = placed(CaptionDirection::Bottom, Some(5_000));
    assert_eq!((cut.record.piece.more, cut.caption, cut.caption_list.is_none()), (true, None, true));

    let json = serde_json::to_value(&top).unwrap();
    let names: Vec<_> = json.as_object().unwrap().keys().map(String::as_str).collect();
    assert_eq!(names, ["caption", "frame", "record"]);
    let whole = WholeTable { table: top, size: (1, 2), shape: Default::default() };
    let packed: WholeTable = bincode::deserialize(&bincode::serialize(&whole).unwrap()).unwrap();
    assert_eq!(packed, whole);
}

// 캡션이 옛 셈의 높이로 덮여도 고리가 멈춘 것은 0 이어야 하는 셈에 남는다. 줄 층이 못 짓는 문단은 세지 않는다.
#[test]
fn a_stalled_caption_is_counted() {
    use super::super::engine::finished_caption;
    let counted = |laid| {
        reset_tallies();
        assert!(finished_caption(laid).is_none());
        let found = tallies().iter().find(|(_, n)| *n > 0).map(|(name, _)| *name);
        reset_tallies();
        found
    };
    assert_eq!(counted(Err(Halt::LIST_STALLED)), Some("list.stalled"));
    assert_eq!(counted(Err(Halt::PIECE_STALLED)), Some("piece.stalled"));
    assert_eq!(counted(Err(Halt::BUILD_END)), Some("line.build_end"));
    assert_eq!(counted(Ok(ListOut::Nothing)), Some("list.stalled"));
    assert_eq!(counted(Err(Halt("line_unfit"))), None);
}

#[test]
fn replay_tells_the_same_story_as_the_layout() {
    let styles = styles();
    let cx = cx(&styles);
    let t = table(vec![vec![text("가"), text("나"), text("다")]]);
    let mut host = text("");
    insert(&mut host, 0, Control::Table(Box::new(t.clone())));
    let step = |a, force| ReplayStep { a, force };
    // 첫 행도 못 두는 한도 → 같은 자리에서 다시 → 이어 놓기.
    let steps = [
        step(Some(300), false),
        step(Some(2_982), false),
        step(Some(50_000), true),
        step(None, true),
    ];
    let out = replay(&cx, &host, 0, &t, &steps);
    assert_eq!(
        (&out["v"], &out["refused"]),
        (&serde_json::json!(1), &serde_json::Value::Null)
    );
    let got: Vec<_> = out["steps"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| (s["k"].clone(), s["ret"].clone()))
        .collect();
    assert_eq!(
        serde_json::json!(got),
        serde_json::json!([[0, -3], [0, 1], [1, 1]])
    );
    // 칸 사건은 그 행의 판정 앞에 온다. 다음 조각의 입력은 기록 안에 되돌려져 있다.
    let events = out["steps"][1]["events"].as_array().unwrap();
    let names: Vec<_> = events.iter().map(|e| e[0].as_str().unwrap()).collect();
    assert_eq!(names, ["row", "cell", "laid", "closed", "row", "closed"]);
    assert_eq!(
        events[1],
        serde_json::json!(["cell", 0, 0, 2_882, 2, 2_600 + 282])
    );
    assert_eq!(out["steps"][1]["table"]["record"]["next"]["k"], 1);
    assert_eq!(
        out["steps"][2]["table"]["record"]["next"],
        serde_json::Value::Null
    );

    // 세로쓰기 칸은 아직 받지 않는다.
    let mut vertical = t.clone();
    vertical.cells[0].text_direction = 1;
    assert_eq!(
        replay(&cx, &host, 0, &vertical, &steps)["refused"],
        "vertical_cell"
    );
}

#[test]
fn measure_lays_the_whole_table_or_names_the_reason() {
    let styles = styles();
    let cx = cx(&styles);
    let mut t = table(vec![vec![text("가")]]);
    t.common.treat_as_char = true;
    let host = text("");
    let scope = |mask: u16| RouteScope {
        site: TableSite::Body,
        mask: RouteMask(mask),
        columns: 1,
        styles: Some(&styles),
        ..Default::default()
    };
    let made = measure(&cx, &host, 0, &t, scope(kind::INLINE_TEXT))
        .ok()
        .unwrap();
    assert_eq!(
        (made.route, made.whole.table.record.piece.h, made.whole.size),
        (
            TableRoute::Record(kind::INLINE_TEXT),
            1_282,
            (20_000, 1_282)
        )
    );
    let refused = |t: &Table, mask| {
        measure(&cx, &host, 0, t, scope(mask))
            .err()
            .map(Reason::name)
    };
    assert_eq!(refused(&t, 0), Some("kind_off"));
    // 글자 자리가 글과 맞지 않는 문단은 저장 줄이 있어도 못 받는다 — 글을 고친 뒤 길이 바뀌지 않게.
    t.cells[0].paragraphs[0].char_offsets = vec![0, 0];
    assert_eq!(refused(&t, kind::INLINE_TEXT), Some("line_unfit"));
}

// 글자 없이 개체만 든 문단: 떠 있는 개체 뒤의 글자처럼 그림, 한 줄에 안 드는 그림 둘. 한글 줄 나눔 단위와 상관없이 같다.
#[test]
fn a_paragraph_of_objects_gives_each_its_place() {
    for unit in [0, 1] {
        let styles = styles_of(ResolvedParaStyle {
            korean_break_unit: unit,
            ..Default::default()
        });
        let cx = cx(&styles);
        let run = |objects: Vec<Control>| {
            let p = Paragraph {
                char_count: 1 + 8 * objects.len() as u32,
                char_shapes: vec![CharShapeRef {
                    start_pos: 0,
                    char_shape_id: 0,
                }],
                controls: objects,
                ..Default::default()
            };
            let list = lay(&cx, &table(vec![vec![p]]), None).0.contents[0]
                .list
                .clone();
            let rows: Vec<_> = list
                .lines
                .iter()
                .map(|l| (l.utf16, l.y, l.text_h))
                .collect();
            (rows, list.objects.iter().map(|o| o.y).collect::<Vec<_>>())
        };
        let mut front = picture(false, 3_000, 900);
        if let Control::Picture(p) = &mut front {
            p.common.text_wrap = TextWrap::InFrontOfText;
        }
        assert_eq!(
            run(vec![front, picture(true, 9_000, 5_000)]),
            (vec![(0, 0, 5_000)], vec![0, 0]),
            "{unit}"
        );
        let two = run(vec![
            picture(true, 12_000, 6_000),
            picture(true, 13_000, 4_000),
        ]);
        assert_eq!(
            two,
            (vec![(0, 0, 6_000), (8, 6_600, 4_000)], vec![0, 6_600]),
            "{unit}"
        );
    }
}

// 떠 있는 개체의 기준 문자도 줄 항목이다 — 그 글자 모양의 높이가 줄 높이에 든다(한/글 `r8csq`).
#[test]
fn an_anchor_mark_brings_its_own_run_height() {
    let styles = styles();
    let mut p = text("가");
    let mut front = picture(false, 500, 500);
    if let Control::Picture(p) = &mut front {
        p.common.text_wrap = TextWrap::InFrontOfText;
    }
    insert(&mut p, 0, front);
    p.char_shapes = vec![
        CharShapeRef {
            start_pos: 0,
            char_shape_id: 1,
        },
        CharShapeRef {
            start_pos: 8,
            char_shape_id: 0,
        },
    ];
    let record = lay(&cx(&styles), &table(vec![vec![p]]), None).0;
    let line = &record.contents[0].list.lines[0];
    assert_eq!((line.box_h, line.text_h), (3_000, 3_000));
}

// 어울림 그림 옆 폭이 첫 글자보다 좁으면 글은 그림 아래 온 폭에 서고, 앵커 부호만 든 줄이 옆에 남는다. 낱말이 넓을 뿐 첫 글자는 들면
// 옆에서 글자로 가른다(한/글 q26).
#[test]
fn text_too_wide_for_the_side_drops_below_the_object() {
    for unit in [0, 1] {
        let styles = styles_of(ResolvedParaStyle {
            korean_break_unit: unit,
            ..Default::default()
        });
        let rows = |shape: u32| {
            let mut p = text("가나");
            let mut side = picture(false, 19_716 - 2_000, 6_000);
            if let Control::Picture(p) = &mut side {
                p.common.text_wrap = TextWrap::Square;
            }
            insert(&mut p, 0, side);
            p.char_shapes.push(CharShapeRef {
                start_pos: 8,
                char_shape_id: shape,
            });
            let list = lay(&cx(&styles), &table(vec![vec![p]]), None).0.contents[0]
                .list
                .clone();
            list.lines
                .iter()
                .map(|l| (l.utf16, l.y, l.text_h, l.w))
                .collect::<Vec<_>>()
        };
        assert_eq!(
            rows(1),
            [(0, 0, 1_000, 2_000), (8, 6_000, 3_000, 19_716)],
            "{unit}"
        );
        assert_eq!(rows(0), [(0, 0, 1_000, 2_000)], "{unit}");
    }
}

/// 캡션에 바로 놓인 글상자의 높이를 재는 조판은 그 안의 표를 짠다. 행 × 열만 큰 표나 깨진 표가 거기 있어도 자리를 잡지 않고, 글상자는 적힌 높이로 남는다.
#[test]
fn a_table_that_cannot_be_laid_inside_a_text_box_leaves_the_box_as_written() {
    use crate::model::shape::{Caption, RectangleShape, ShapeObject, TextBox};
    let styles = styles();
    let cx = cx(&styles);
    let good = || table(vec![vec![text("가")], vec![text("나")]]);
    let mut wide = good();
    (wide.row_count, wide.col_count) = (9, 65_535);
    let mut outside = good();
    outside.cells[1].row = 65_534;
    let mut whole = good();
    (whole.row_count, whole.col_count) = (3_000, 3_000);
    whole.cells.truncate(1);
    (whole.cells[0].row_span, whole.cells[0].col_span) = (3_000, 3_000);
    let mut empty = good();
    empty.cells[0].paragraphs.clear();
    let mut nested = good();
    nested.cells[0].paragraphs.push(text(""));
    insert(&mut nested.cells[0].paragraphs[1], 0, Control::Table(Box::new(whole.clone())));
    let mut plain = [0; 2];
    for (name, inner, laid) in [("글만", None, false), ("보통", Some(good()), true), ("넓음", Some(wide), false), ("밖", Some(outside), false), ("큼", Some(whole), false), ("빔", Some(empty), false), ("안쪽", Some(nested), false)] {
        if let Some(inner) = &inner {
            assert_eq!(table_spec(inner, &styles).is_ok(), matches!(name, "보통" | "빔" | "안쪽"), "{name}");
        }
        for inline in [true, false] {
            let mut own = text("");
            if let Some(inner) = &inner {
                insert(&mut own, 0, Control::Table(Box::new(inner.clone())));
            }
            let mut shape = RectangleShape::default();
            (shape.common.width, shape.common.height) = (20_000, 1_000);
            shape.common.treat_as_char = inline;
            shape.common.text_wrap = TextWrap::TopAndBottom;
            shape.common.vert_rel_to = VertRelTo::Para;
            shape.drawing.text_box = Some(TextBox { paragraphs: vec![own], ..Default::default() });
            let mut line = text("캡션");
            insert(&mut line, 0, Control::Shape(Box::new(ShapeObject::Rectangle(shape))));
            let mut outer = good();
            outer.caption = Some(Caption { paragraphs: vec![line], ..Default::default() });
            let TableOut::Placed { table: made, .. } = lay_table(&cx, &outer, &table_spec(&outer, &styles).unwrap(), None, None, false).unwrap() else { panic!() };
            let used = made.caption_list.map_or(0, |list| list.used);
            match name {
                "글만" => plain[usize::from(inline)] = used,
                // 떠 있는 글상자의 자람은 목록의 사용 높이에 드는지 여기서 묻지 않는다 — 멈추지 않는 것만 본다.
                _ if inline => assert_eq!(used > plain[1] + 1_000, laid, "{name}: 캡션 높이 {used}, 글만 {}", plain[1]),
                _ => assert!(used >= plain[0], "{name}: 캡션 높이 {used}"),
            }
        }
    }
}
