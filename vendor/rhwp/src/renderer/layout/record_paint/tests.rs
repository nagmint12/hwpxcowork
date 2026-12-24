//! 새 그리기의 시험. 자리와 높이의 기대값은 한/글 2022 의 표·칸 기록(자리마다 시험지 이름)이나 그리기 규칙이고, 엔진이 낸 값이 아니다. 일관성만 보는
//! 시험은 그렇게 적었다.
use super::cell::content_top;
use super::list::{compose_piece, shown};
use super::*;
use crate::model::control::{Field, FieldType, GuideResidue};
use crate::model::paragraph::{CharShapeRef, FieldRange, LineSeg};
use crate::model::style::DiagonalLine;
use crate::model::table::{Cell, Table, TableZone};
use crate::model::Padding;
use crate::renderer::list_layout::{
    axis_inserts, lay_table, measure, table_spec, tallies, CellContent, Hu, LineRec, ListCx, ListPiece,
    ParaRec, Reason, RowRec, Slot, TableCarry, TableOut, TablePiece, CONTINUES, DONE, EMPTY, RESUMED, SHADOW,
};
use crate::renderer::list_layout::{reset_tallies, RouteMask, RouteScope, TableSite};
use crate::renderer::style_resolver::{ResolvedBorderStyle, ResolvedCharStyle, ResolvedParaStyle};

const DPI: f64 = 96.0;
const RED: u32 = 0x0000FF;
const GREEN: u32 = 0x00FF00;
const BLUE: u32 = 0xFF0000;

fn px(hu: Hu) -> f64 {
    hwpunit_to_px(hu, DPI)
}
/// 그린 px 를 HU 로(기록의 정수로 되돌아와야 하므로 반올림).
fn hu(px: f64) -> Hu {
    (px * crate::renderer::HWPUNIT_PER_INCH / DPI).round() as Hu
}
fn line(color: u32) -> BorderLine {
    BorderLine { line_type: BorderLineType::Solid, width: 1, color }
}
/// 네 변이 한 색인 테두리.
fn frame(color: u32) -> ResolvedBorderStyle {
    ResolvedBorderStyle { borders: [line(color); 4], ..Default::default() }
}
/// 글자 모양 0 = 11pt. 테두리 1 = 빨강, 2 = 초록, 3 = 변 없음.
fn styles() -> ResolvedStyleSet {
    let char_style = ResolvedCharStyle { font_size: 11.0 * DPI / 72.0, ratio: 1.0, ..Default::default() };
    ResolvedStyleSet {
        char_styles: vec![char_style],
        para_styles: vec![ResolvedParaStyle { alignment: Alignment::Left, ..Default::default() }],
        border_styles: vec![frame(RED), frame(GREEN), ResolvedBorderStyle::default()],
        ..Default::default()
    }
}
fn cx(styles: &ResolvedStyleSet) -> ListCx<'_> {
    ListCx { styles, dpi: DPI, line_grid: 0, space_columns: 0, stored_lines: true, memo: None, depth: 0 }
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
        char_shapes: vec![CharShapeRef { start_pos: 0, char_shape_id: 0 }],
        ..Default::default()
    }
}
fn cell(row: u16, col: u16, height: u32, paragraphs: Vec<Paragraph>) -> Cell {
    Cell { row, col, row_span: 1, col_span: 1, width: 18_000, height, paragraphs, border_fill_id: 1, ..Default::default() }
}
/// 시험지 꼴: 안 여백 510·510·141·141, CELL 나눔.
fn table(rows: u16, cols: u16, cells: Vec<Cell>) -> Table {
    let mut t = Table {
        row_count: rows,
        col_count: cols,
        page_break: TablePageBreak::RowBreak,
        padding: Padding { left: 510, right: 510, top: 141, bottom: 141 },
        cells,
        ..Default::default()
    };
    t.common.vert_rel_to = VertRelTo::Para;
    t.common.flow_with_text = true;
    t
}
fn lay(styles: &ResolvedStyleSet, t: &Table, carry: Option<&TableCarry>, a: Option<Hu>) -> (Arc<TablePieceRecord>, Option<TableCarry>) {
    let cx = cx(styles);
    let spec = table_spec(t, styles).unwrap();
    match lay_table(&cx, t, &spec, carry, a, carry.is_some()).unwrap() {
        TableOut::Placed { table, next, .. } => (table.record, next),
        TableOut::NoFit => panic!("첫 행도 못 둠"),
    }
}
fn host(styles: &ResolvedStyleSet) -> PieceHost<'_> {
    PieceHost {
        section: 0,
        at: Some((3, 0)),
        cell_ctx: None,
        styles,
        bins: &[],
        outline_numbering_id: 0,
        body_top: None,
        decorate: None,
    }
}
fn column() -> RenderNode {
    RenderNode::new(0, RenderNodeType::Column(0), BoundingBox::new(0.0, 0.0, 2_000.0, 3_000.0))
}
/// 원점 (0, 0) 에 그린 표 마디.
fn paint(engine: &LayoutEngine, t: &Table, record: &TablePieceRecord, host: &PieceHost<'_>) -> RenderNode {
    let mut tree = PageLayoutContext::new(0, 2_000.0, 3_000.0);
    let mut parent = column();
    engine.paint_table_piece(&mut tree, &mut parent, t, record, (0.0, 0.0), host);
    assert_eq!(parent.children.len(), 1);
    parent.children.pop().unwrap()
}
fn cells(node: &RenderNode) -> Vec<(&TableCellNode, &RenderNode)> {
    node.children
        .iter()
        .filter_map(|n| match &n.node_type {
            RenderNodeType::TableCell(cell) => Some((cell, n)),
            _ => None,
        })
        .collect()
}
fn lines(node: &RenderNode) -> Vec<(&TextLineNode, &RenderNode)> {
    node.children
        .iter()
        .filter_map(|n| match &n.node_type {
            RenderNodeType::TextLine(line) => Some((line, n)),
            _ => None,
        })
        .collect()
}
fn runs(line: &RenderNode) -> Vec<&TextRunNode> {
    line.children
        .iter()
        .filter_map(|n| match &n.node_type {
            RenderNodeType::TextRun(run) => Some(run),
            _ => None,
        })
        .collect()
}
/// 가로선의 (y HU, 왼쪽 HU, 오른쪽 HU, 색).
fn horizontals(node: &RenderNode) -> Vec<(Hu, Hu, Hu, u32)> {
    let mut out: Vec<_> = node
        .children
        .iter()
        .filter_map(|n| match &n.node_type {
            RenderNodeType::Line(l) if l.y1 == l.y2 && l.x1 != l.x2 => Some((hu(l.y1), hu(l.x1), hu(l.x2), l.style.color)),
            _ => None,
        })
        .collect();
    out.sort();
    out
}
fn hu_box(node: &RenderNode) -> [Hu; 4] {
    [node.bbox.x, node.bbox.y, node.bbox.width, node.bbox.height].map(hu)
}

// ── 칸 상자와 내용의 자리 ────────────────────────────────────────

/// 한/글 `probe_objects_n1_s2` 의 칸 조각 기록: 상자 5,001·안 여백 141·내용 1,100 이면 옮김 0·1,809·3,619(`n1-align-odd`), 상자 1,382 면 여유가
/// 없어 0(`n1-align-tight`). 통째 칸도 나뉜 칸도 같은 셈이다.
#[test]
fn content_sits_by_the_alignment_of_each_cell_piece() {
    let t = table(1, 1, vec![cell(0, 0, 5_001, vec![text("가")])]);
    let top = |align: VerticalAlign, h: Hu, flags: u16| {
        let c = Cell { vertical_align: align, ..t.cells[0].clone() };
        content_top(&c, &t, &Slot { cell: 0, h, flags, ..Slot::HOLE }, 1_100) - 141
    };
    use VerticalAlign::{Bottom, Center, Top};
    for flags in [DONE, RESUMED | DONE, CONTINUES] {
        assert_eq!([Top, Center, Bottom].map(|a| top(a, 5_001, flags)), [0, 1_809, 3_619]);
        assert_eq!([Top, Center, Bottom].map(|a| top(a, 1_382, flags)), [0, 0, 0]);
    }
}

/// 한/글 `q08_header` 사례 a(제목 2,400 + 본문 9,000 셋, A 4,381 → 65,761): 둘째 조각은 높이 27,519, 제목 칸이 (0, 0)에 다시 놓이고 첫 본문 행은
/// 앞 조각에서 내용이 끝나 빈 띠 7,119 만 남는다.
#[test]
fn a_repeated_header_and_an_empty_resumed_row_are_painted_from_the_record() {
    let styles = styles();
    let mut all = Vec::new();
    for row in 0..4 {
        for col in 0..2 {
            let mut c = cell(row, col, if row == 0 { 2_400 } else { 9_000 }, vec![text("가")]);
            c.is_header = row == 0;
            c.border_fill_id = if row == 0 { 1 } else { 2 };
            all.push(c);
        }
    }
    let mut t = table(4, 2, all);
    t.repeat_header = true;
    let (first, next) = lay(&styles, &t, None, Some(4_381));
    let (second, end) = lay(&styles, &t, next.as_ref(), Some(65_761));
    assert_eq!((first.piece.h, second.piece.h, end.is_none()), (4_281, 27_519, true));

    let engine = LayoutEngine::new(DPI);
    let node = paint(&engine, &t, &second, &host(&styles));
    assert_eq!(hu_box(&node), [0, 0, 36_000, 27_519]);
    let made = cells(&node);
    // 제목 칸의 번호는 원본 그대로라 두 쪽에서 같다.
    let ids: Vec<_> = made.iter().map(|(c, _)| c.model_cell_index.unwrap()).collect();
    assert_eq!(ids, [0, 1, 2, 3, 4, 5, 6, 7]);
    let boxes: Vec<_> = made.iter().step_by(2).map(|(_, n)| hu_box(n)).collect();
    assert_eq!(
        boxes,
        [[0, 0, 18_000, 2_400], [0, 2_400, 18_000, 7_119], [0, 9_519, 18_000, 9_000], [0, 18_519, 18_000, 9_000]]
    );
    assert_eq!(made.iter().step_by(2).map(|(c, _)| c.page_fragment).collect::<Vec<_>>(), [false, true, false, false]);
    assert_eq!(made.iter().step_by(2).map(|(_, n)| lines(n).len()).collect::<Vec<_>>(), [1, 0, 1, 1]);
    // 간격이 0 이면 제목 띠 아래 첫 본문 행의 윗변은 긋지 않는다 — 제목 칸의 아랫변(빨강)만 남는다.
    let at = |y: Hu| horizontals(&node).into_iter().filter(|l| l.0 == y).map(|l| l.3).collect::<Vec<_>>();
    assert_eq!((at(2_400), at(9_519)), (vec![RED], vec![GREEN]));
    // 첫 조각에는 띠가 없다 — 같은 자리의 변은 보통 규칙(같은 굵기면 아래 칸의 윗변)이다.
    let node = paint(&engine, &t, &first, &host(&styles));
    let own: Vec<_> = horizontals(&node).into_iter().filter(|l| l.0 == 2_400).map(|l| l.3).collect();
    assert_eq!(own, [GREEN]);
}

/// 크기를 보호한 표의 칸은 아래 안 여백 앞에서 자른다. 다른 표는 상자 그대로다. 노드를 옮겨도 자르기가 따라간다.
#[test]
fn a_protected_table_clips_above_the_bottom_margin() {
    let styles = styles();
    let mut t = table(1, 1, vec![cell(0, 0, 5_000, vec![text("가")])]);
    let engine = LayoutEngine::new(DPI);
    for (protect, height) in [(false, 5_000), (true, 5_000 - 141)] {
        t.common.size_protect = protect;
        let node = paint(&engine, &t, &lay(&styles, &t, None, None).0, &host(&styles));
        let mut made = cells(&node)[0].1.clone();
        made.bbox.y += 10.0;
        let clip = made.cell_content_clip().unwrap();
        assert_eq!((clip.y, hu(clip.height)), (made.bbox.y, height), "{protect}");
    }
}

// ── 변 ──────────────────────────────────────────────────────────

/// 나뉜 변 규칙. 이어받은 칸(0x1)의 윗변과 이어지는 칸(0x2)의 아랫변은 분리선이 꺼졌으면 보통 변, 켜졌으면 표 대각선 선이다. 제목 띠 바로
/// 아래의 예외는 간격이 0 일 때만 있다.
#[test]
fn the_edges_at_a_break_follow_the_separate_line_setting() {
    use super::borders::{split_edges, Edge::*};
    let both = RESUMED | CONTINUES;
    assert_eq!(split_edges(both, false, false, 0), (Own, Own));
    assert_eq!(split_edges(both, true, false, 0), (Split, Split));
    assert_eq!(split_edges(RESUMED, true, false, 0), (Split, Own));
    assert_eq!(split_edges(CONTINUES, true, false, 0), (Own, Split));
    assert_eq!(split_edges(both, true, true, 0), (Open, Split));
    assert_eq!(split_edges(DONE, false, true, 0), (Open, Own));
    assert_eq!(split_edges(both, true, true, 300), (Split, Split));
    assert_eq!(split_edges(DONE, false, true, 300), (Own, Own));
}

/// 한/글 `q12_spacing` 의 긴 칸(간격 0 `e-b10-cs0`, 간격 300 `b-b10-long`)의 조각 높이에서, 이어지는 변이 표 대각선의 종류를 따르는가.
#[test]
fn a_separate_line_takes_the_tables_diagonal_or_nothing() {
    let engine = LayoutEngine::new(DPI);
    for (spacing, first_a, heights) in [(0, 26_161, [25_142, 64_742]), (300, 26_161 - 3_300, [21_782, 65_042])] {
        for diagonal_type in [0, 1] {
            let mut styles = styles();
            styles.border_styles[2].break_cell_separate_line = true;
            styles.border_styles[2].diagonal = DiagonalLine { diagonal_type, width: 1, color: BLUE };
            let text_height = 11.0 * DPI / 72.0;
            // 걸음 1,980 = 글자 1,100 + 간격 880(줄 간격 180%).
            styles.char_styles[0].font_size = text_height;
            styles.para_styles[0].line_spacing = 180.0;
            let mut t = table(1, 1, vec![cell(0, 0, 3_000, vec![text("가"); 80])]);
            (t.border_fill_id, t.cell_spacing) = (3, spacing);
            let (first, next) = lay(&styles, &t, None, Some(first_a));
            let (second, _) = lay(&styles, &t, next.as_ref(), Some(65_761));
            assert_eq!([first.piece.h, second.piece.h], heights, "간격 {spacing}");
            let count = |record: &TablePieceRecord, color: u32| {
                let node = paint(&engine, &t, record, &host(&styles));
                horizontals(&node).into_iter().filter(|l| l.3 == color).map(|l| l.0).collect::<Vec<_>>()
            };
            // 첫 조각의 보통 변은 윗변뿐, 가운데 조각에는 하나도 없다.
            assert_eq!((count(&first, RED), count(&second, RED)), (vec![Hu::from(spacing)], vec![]));
            // 이어지는 조각의 칸은 y 0 에서 시작해 조각 끝까지 간다.
            let split = [vec![heights[0]], vec![0, heights[1]]];
            let split = if diagonal_type == 0 { [vec![], vec![]] } else { split };
            assert_eq!([count(&first, BLUE), count(&second, BLUE)], split, "간격 {spacing} 종류 {diagonal_type}");
        }
    }
}

/// 손으로 적은 기록(세로 병합): 첫 열이 두 행을 합친 2×2 표. 첫 행의 아래끝은 병합 칸의 아래끝(3,000)이 아니라 다음 행의 위끝이다.
#[test]
fn a_zone_ends_where_its_row_ends_beside_a_merged_cell() {
    let mut styles = styles();
    styles.border_styles[1].fill_color = Some(BLUE);
    let mut merged = cell(0, 0, 3_000, vec![]);
    merged.row_span = 2;
    let mut t = table(2, 2, vec![merged, cell(0, 1, 1_000, vec![]), cell(1, 1, 2_000, vec![])]);
    let slot = |cell, x, y, h| Slot { cell, piece: 0, flags: DONE, x, y, w: 18_000, h };
    let record = |spacing: Hu| {
        let (a, b) = (spacing, 2 * spacing + 18_000);
        let next = 2 * spacing + 1_000;
        TablePieceRecord {
            piece: TablePiece {
                k: 0,
                cols: 2,
                more: false,
                band: 0,
                w: b + 18_000 + spacing,
                h: next + 2_000 + spacing,
                rows: vec![RowRec { row: 0, flags: 0, y: a }, RowRec { row: 1, flags: 0, y: next }],
                slots: vec![
                    slot(0, a, a, next + 2_000 - a),
                    slot(1, b, a, 1_000),
                    Slot { cell: 0, flags: SHADOW, ..Slot::HOLE },
                    slot(2, b, next, 2_000),
                ],
            },
            need: None,
            col_edges: vec![a, b, b + 18_000 + spacing],
            contents: vec![],
            next: None,
            header: None,
        }
    };
    let engine = LayoutEngine::new(DPI);
    let zone = |t: &mut Table, rows: (u16, u16)| {
        t.zones = vec![TableZone { start_col: 1, start_row: rows.0, end_col: 1, end_row: rows.1, border_fill_id: 2 }];
    };
    let fill = |t: &Table, spacing: i16| {
        let node = paint(&engine, t, &record(Hu::from(spacing)), &host(&styles));
        let made = node.children.iter().find(|n| matches!(n.node_type, RenderNodeType::Rectangle(_))).map(hu_box);
        made.unwrap()
    };
    for spacing in [0, 300] {
        let s = Hu::from(spacing);
        t.cell_spacing = spacing;
        zone(&mut t, (0, 0));
        assert_eq!(fill(&t, spacing), [2 * s + 18_000, s, 18_000, 1_000]);
        zone(&mut t, (0, 1));
        assert_eq!(fill(&t, spacing), [2 * s + 18_000, s, 18_000, 3_000 + s]);
        zone(&mut t, (1, 1));
        assert_eq!(fill(&t, spacing), [2 * s + 18_000, 2 * s + 1_000, 18_000, 2_000]);
    }
    // 병합 칸 안쪽에는 선이 없다: 첫 행 아래의 가로선은 둘째 열에만 있다.
    (t.cell_spacing, t.zones) = (0, vec![]);
    let node = paint(&engine, &t, &record(0), &host(&styles));
    let inner: Vec<_> = horizontals(&node).into_iter().filter(|l| l.0 == 1_000).collect();
    assert_eq!(inner, [(1_000, 18_000, 36_000, RED)]);
}

// ── 글줄 ─────────────────────────────────────────────────────────

fn rec_line(utf16: u32, y: Hu) -> LineRec {
    LineRec {
        utf16,
        y,
        box_h: 1_100,
        text_h: 1_100,
        baseline: 935,
        spacing: 880,
        body: 1_100,
        top_extra: 0,
        x: 0,
        w: 16_980,
        tag: LineSeg::TAG_SINGLE_SEGMENT_LINE | LineSeg::TAG_IMPLEMENTATION_PROPERTY,
    }
}
/// 1×1 표의 칸에 문단 몫 하나가 든 기록.
fn one_cell(flags: u16, paras: Vec<ParaRec>, lines: Vec<LineRec>) -> TablePieceRecord {
    let used = lines.last().map_or(0, |l| l.y + l.box_h);
    let h = used + 282;
    TablePieceRecord {
        piece: TablePiece {
            k: u32::from(flags & RESUMED),
            cols: 1,
            more: flags & CONTINUES != 0,
            band: 0,
            w: 18_000,
            h,
            rows: vec![RowRec { row: 0, flags: 0, y: 0 }],
            slots: vec![Slot { cell: 0, piece: 0, flags, x: 0, y: 0, w: 18_000, h }],
        },
        need: None,
        col_edges: vec![0, 18_000],
        contents: vec![CellContent {
            slot: 0,
            list: Arc::new(ListPiece { piece: 0, paras, lines, objects: vec![], used, need: None }),
        }],
        next: None,
        header: None,
    }
}
fn paint_one(model: Paragraph, flags: u16, para: ParaRec, recs: Vec<LineRec>, styles: &ResolvedStyleSet) -> RenderNode {
    let t = table(1, 1, vec![cell(0, 0, 282, vec![model])]);
    let node = paint(&LayoutEngine::new(DPI), &t, &one_cell(flags, vec![para], recs), &host(styles));
    cells(&node)[0].1.clone()
}
fn whole_para(end: u32, lines: u32) -> ParaRec {
    ParaRec { para: 0, first_seg: 0, end, more: false, lines: 0..lines }
}

/// 한/글 `q11_grid` 사례 a: 줄 y 0·2,400·4,800, 줄 위 덧붙임 550, 기준선 935 → 글자 기준선은 줄 위끝에서 1,485. 줄 상자는 옮기지 않는다.
#[test]
fn the_grid_pad_lowers_the_glyphs_but_not_the_line_box() {
    let styles = styles();
    let recs = (0..3).map(|i| LineRec { top_extra: 550, ..rec_line(i as u32, 2_400 * i) }).collect();
    let made = paint_one(text("가나다"), DONE, whole_para(3, 3), recs, &styles);
    let got: Vec<_> = lines(&made)
        .iter()
        .map(|(_, n)| (hu(n.bbox.y) - 141, hu(n.bbox.height), hu(runs(n)[0].baseline)))
        .collect();
    assert_eq!(got, [(0, 1_100, 1_485), (2_400, 1_100, 1_485), (4_800, 1_100, 1_485)]);
}

/// 한/글 `q02_threepages` s0/p23: 한 문단이 네 조각에 걸쳐 0·106·271·436 에서 시작하고 441 에서 끝난다. 줄 번호와 글자 번호는 문단 전체의 것이고,
/// 문단 끝 표시는 마지막 조각에만 있다.
#[test]
fn a_split_paragraph_keeps_its_own_line_and_letter_numbers() {
    let styles = styles();
    let model = text(&"가나다라마".repeat(88));
    let len = model.text.chars().count() as u32;
    let starts = [0, 106, 271, 436, len + 1];
    let mut seen = String::new();
    let mut first_seg = 0;
    for (k, pair) in starts.windows(2).enumerate() {
        let last = k == 3;
        // 한 줄에 다섯 자씩(끝 줄은 남는 만큼).
        let recs: Vec<_> = (pair[0]..pair[1].min(len)).step_by(5).zip(0..).map(|(at, i)| rec_line(at, 1_980 * i)).collect();
        let count = recs.len() as u32;
        let flags = if k > 0 { RESUMED } else { 0 } | if last { DONE } else { CONTINUES };
        let para = ParaRec { para: 0, first_seg, end: pair[1].min(len), more: !last, lines: 0..count };
        let made = paint_one(model.clone(), flags, para, recs, &styles);
        let made = lines(&made);
        assert_eq!(made.len() as u32, count);
        for (i, (line, node)) in made.iter().enumerate() {
            assert_eq!(line.line_index, Some(first_seg + i as u32));
            for run in runs(node) {
                assert_eq!(run.char_start, Some(seen.chars().count()));
                seen.push_str(&run.text);
                assert_eq!(run.is_para_end, last && i + 1 == made.len(), "조각 {k} 줄 {i}");
            }
        }
        first_seg += count;
    }
    assert_eq!(seen, model.text);
}

/// 일관성: 강제 줄바꿈이 든 문단을 나눠도 구성의 줄과 기록의 줄이 하나씩 맞고, 그린 y 가 기록의 y 다. 끝 줄바꿈 뒤의 빈 줄만 넘어간 몫은 `end` 가
/// 문단 끝과 같아도 '이어짐'이다.
#[test]
fn forced_breaks_before_and_after_the_piece_keep_the_line_numbers() {
    let styles = styles();
    let model = text("가\n나\n다라마\n바\n");
    // 가운데 조각: '다라' 와 '마\n'.
    let recs = vec![rec_line(4, 0), rec_line(6, 1_980)];
    let para = ParaRec { para: 0, first_seg: 2, end: 8, more: true, lines: 0..2 };
    let piece = compose_piece(&model, &para, &recs, &[], &styles, |_, _| {}).unwrap();
    assert_eq!((piece.lines.clone(), piece.composed.lines.len()), (2..4, 6));
    assert_eq!([shown(&piece.composed, 2), shown(&piece.composed, 3)], ["다라", "마"]);
    let made = paint_one(model.clone(), RESUMED | CONTINUES, para, recs, &styles);
    let got: Vec<_> = lines(&made)
        .iter()
        .map(|(l, n)| (l.line_index.unwrap(), hu(n.bbox.y) - 141, runs(n)[0].char_start.unwrap()))
        .collect();
    assert_eq!(got, [(2, 0, 4), (3, 1_980, 6)]);
    // 앞 조각이 마지막 줄바꿈까지 담고 빈 끝 줄만 넘겼다.
    let recs: Vec<_> = [0, 2, 4, 8].into_iter().zip(0..).map(|(at, i)| rec_line(at, 1_980 * i)).collect();
    let para = ParaRec { para: 0, first_seg: 0, end: 10, more: true, lines: 0..4 };
    let piece = compose_piece(&model, &para, &recs, &[], &styles, |_, _| {}).unwrap();
    assert_eq!((piece.lines.clone(), piece.composed.lines.len()), (0..4, 5));
    let made = paint_one(model.clone(), CONTINUES, para, recs, &styles);
    assert!(lines(&made).iter().flat_map(|(_, n)| runs(n)).all(|run| !run.is_para_end));
    // 넘어간 빈 줄에는 글이 없지만 문단 끝 표시와 줄 번호가 있다.
    let para = ParaRec { para: 0, first_seg: 4, end: 10, more: false, lines: 0..1 };
    let made = paint_one(model, RESUMED | DONE, para, vec![rec_line(10, 0)], &styles);
    let (line, node) = lines(&made)[0];
    assert_eq!((line.line_index, runs(node).len()), (Some(4), 1));
    assert_eq!((runs(node)[0].is_para_end, runs(node)[0].char_start), (true, Some(10)));
}

/// `가[안a글]나다` — 빈 누름틀 하나. 파일에 안내 글이 적혀 있던 꼴. 글자마다 언어가 달라 글 조각이 셋으로 갈린다.
fn guided() -> Paragraph {
    let mut p = text("가나다");
    for offset in &mut p.char_offsets[1..] {
        *offset += 16;
    }
    p.char_count += 16;
    p.controls = vec![Control::Field(Field {
        field_type: FieldType::ClickHere,
        guide_residue: Some(GuideResidue { text: "안a글".into(), char_shape_id: 0 }),
        ..Default::default()
    })];
    p.field_ranges = vec![FieldRange { start_char_idx: 1, end_char_idx: 1, control_idx: 0, ..Default::default() }];
    p
}

/// 안내 글이 줄 끝에 붙거나 두 줄에 걸쳐도, 보이는 글은 목록 축의 글이고 쪽 나무의 글자 번호는 모델의 것이다. 안내 글은 편집 전용이고 글자 번호가 없다.
/// 캐럿 자리는 필드 시작 부호가 놓인 줄에만 하나 있다. 목록 축: 가 0 · 필드 시작 1 · 안a글 9–11 · 필드 끝 12 · 나 20 · 다 21.
#[test]
fn guide_text_is_drawn_where_it_was_laid_and_kept_out_of_the_letter_numbers() {
    let styles = styles();
    let model = guided();
    assert_eq!(axis_inserts(&model).iter().map(|i| (i.raw, i.units)).collect::<Vec<_>>(), [(9, 3)]);
    // (줄 시작들, 줄마다 (안내 글, 문서 글, 문서 글의 번호))
    type Row = (&'static str, &'static str, usize);
    let cases: [(&[u32], &[Row]); 4] = [
        (&[0], &[("안a글", "가나다", 0)]),
        (&[0, 20], &[("안a글", "가", 0), ("", "나다", 1)]),
        (&[0, 10], &[("안", "가", 0), ("a글", "나다", 1)]),
        (&[0, 10, 11, 21], &[("안", "가", 0), ("a", "", 1), ("글", "나", 1), ("", "다", 2)]),
    ];
    for (starts, want) in cases {
        let recs: Vec<_> = starts.iter().zip(0..).map(|(at, i)| rec_line(*at, 1_980 * i)).collect();
        let made = paint_one(model.clone(), DONE, whole_para(22, recs.len() as u32), recs, &styles);
        let made = lines(&made);
        assert_eq!(made.len(), want.len(), "{starts:?}");
        for (i, ((_, node), (guide, body, first))) in made.iter().zip(want).enumerate() {
            let mut got = (String::new(), String::new(), None);
            for (run, child) in node.children.iter().filter_map(|n| match &n.node_type {
                RenderNodeType::TextRun(run) => Some((run, n)),
                _ => None,
            }) {
                if child.editor_only {
                    assert_eq!((run.char_start, run.style.italic, run.style.color), (None, true, RED));
                    got.0.push_str(&run.text);
                } else if !run.text.is_empty() {
                    got.1.push_str(&run.text);
                    got.2 = got.2.or(run.char_start);
                }
            }
            assert_eq!((got.0.as_str(), got.1.as_str()), (*guide, *body), "{starts:?} 줄 {i}");
            assert!(got.2.is_none_or(|at| at == *first), "{starts:?} 줄 {i}: {:?}", got.2);
        }
        // 폭 0 캐럿 마디는 부호가 놓인 첫 줄에만.
        let carets: Vec<usize> = made
            .iter()
            .map(|(_, n)| runs(n).iter().filter(|r| r.text.is_empty() && !r.is_para_end && r.char_start == Some(1)).count())
            .collect();
        assert_eq!((carets[0], carets[1..].iter().sum::<usize>()), (1, 0), "{starts:?}");
    }
}

// ── 본문 표의 상태와 자리 ────────────────────────────────────────

fn measured(at: (usize, usize), route: TableRoute, whole: Option<Arc<WholeTable>>) -> MeasuredTable {
    MeasuredTable {
        para_index: at.0,
        control_index: at.1,
        unwrapped_table_depth: 0,
        total_height: 0.0,
        row_heights: vec![],
        row_frame_heights: None,
        baseline_row_heights: None,
        fragment_block_frames: vec![],
        caption_height: 0.0,
        cell_spacing: 0.0,
        cumulative_heights: vec![0.0],
        repeat_header: false,
        has_header_cells: false,
        cells: vec![],
        page_break: TablePageBreak::None,
        row_block_start: vec![],
        row_block_end: vec![],
        route,
        whole,
        spec: None,
    }
}
fn whole(styles: &ResolvedStyleSet, t: &Table) -> Arc<WholeTable> {
    let host = Paragraph { controls: vec![Control::Table(Box::new(t.clone()))], ..Default::default() };
    let scope = RouteScope {
        site: TableSite::Body,
        mask: RouteMask(1),
        columns: 1,
        styles: Some(styles),
        ..Default::default()
    };
    let measured: Result<_, Reason> = measure(&cx(styles), &host, 0, t, scope);
    measured.unwrap_or_else(|reason| panic!("{}", reason.name())).whole
}
fn missing() -> u64 {
    tallies().iter().find(|(name, _)| *name == "record_missing").unwrap().1
}
fn engine_with(mask: u16) -> LayoutEngine {
    let engine = LayoutEngine::new(DPI);
    engine.set_layout_profile(crate::model::provenance::LayoutCompatibilityProfile::default().with_table_route(mask));
    engine
}
fn inline_table() -> Table {
    let mut t = table(1, 1, vec![cell(0, 0, 3_000, vec![text("가")])]);
    t.common.treat_as_char = true;
    t
}

/// 본문 문단 목록. `t` 는 `para` 번째 문단의 첫 조판 부호이고 앞은 빈 문단이다.
fn body_of(para: usize, t: &Table) -> Vec<Paragraph> {
    let host = Paragraph { controls: vec![Control::Table(Box::new(t.clone()))], ..Default::default() };
    (0..para).map(|_| Paragraph::default()).chain([host]).collect()
}
fn table_of(paragraphs: &[Paragraph]) -> &Table {
    match &paragraphs.last().unwrap().controls[0] {
        Control::Table(t) => t,
        _ => unreachable!(),
    }
}

/// 일관성(PLAN 4절 3): 본문 0번 문단의 표와 머리말 0번 문단의 표는 번호가 같다. 기록은 본문 단을 그리는 동안만 보인다.
#[test]
fn a_table_of_another_list_never_takes_the_record_of_the_body() {
    reset_tallies();
    let styles = styles();
    let t = inline_table();
    let record = TableRoute::Record(1);
    let tables = [
        measured((0, 0), record, Some(whole(&styles, &t))),
        measured((1, 0), TableRoute::default(), None),
        measured((2, 0), record, None),
    ];
    let whole_at = |engine: &LayoutEngine, at| matches!(engine.body_table(0, at), BodyTable::Whole(_));

    // 새 길이 꺼져 있으면 상태를 만들지 않고 아무것도 세지 않는다.
    let off = engine_with(0);
    let paragraphs = body_of(0, &t);
    let scope = off.enter_body_tables(0, &paragraphs, &tables, &styles, false);
    assert!(table_of(&paragraphs).seat.get().is_none());
    assert!(off.body_tables.borrow().is_none() && matches!(off.body_table(0, (0, 0)), BodyTable::Old));
    drop(scope);

    let engine = engine_with(1);
    assert!(!whole_at(&engine, (0, 0)));
    {
        let _body = engine.enter_body_tables(0, &paragraphs, &tables, &styles, false);
        assert_eq!(table_of(&paragraphs).seat.get(), Some((3_000, 0)));
        assert!(whole_at(&engine, (0, 0)));
        assert!(matches!(engine.body_table(0, (1, 0)), BodyTable::Old));
        {
            let _header = engine.leave_body_tables();
            assert!(matches!(engine.body_table(0, (0, 0)), BodyTable::Old));
        }
        assert!(whole_at(&engine, (0, 0)));
        assert_eq!(missing(), 0);
        // 새 길인데 통째 기록이 없는 표, 측정에 없는 표, 다른 구역의 표.
        for (section, at) in [(0, (2, 0)), (0, (9, 0)), (1, (0, 0))] {
            assert!(matches!(engine.body_table(section, at), BodyTable::Missing));
        }
        assert_eq!(missing(), 3);
    }
    assert!(!whole_at(&engine, (0, 0)));
    assert!(table_of(&paragraphs).seat.get().is_none());
    assert_eq!(missing(), 3);
    reset_tallies();
}

/// 받은 자리에는 바깥 여백이 이미 들어 있다. 틀은 거기서 왼·위 캡션만큼만 더 들어간다. 돌려주는 y 는 표와 아래 캡션의 아래끝이다. x 를 받지 않은
/// 부름은 문단 정렬로 놓는다.
#[test]
fn the_outer_margin_is_not_added_twice() {
    let styles = styles();
    let mut t = inline_table();
    (t.outer_margin_left, t.outer_margin_top, t.outer_margin_right, t.outer_margin_bottom) = (1_700, 283, 850, 283);
    let caption = |direction| Caption {
        direction,
        width: 8_504,
        max_width: 18_000,
        spacing: 850,
        paragraphs: vec![text("가")],
        ..Default::default()
    };
    let area = LayoutRect { x: px(7_500), y: 0.0, width: px(42_000), height: px(60_000) };
    // (캡션, 틀의 왼쪽·위 — 받은 자리 (10,000, 20,000) 기준, 돌려준 y)
    let line = 1_100; // 캡션 한 줄의 사용 높이
    let cases = [
        (None, (0, 0), 3_000),
        (Some(CaptionDirection::Top), (0, line + 850), line + 850 + 3_000),
        (Some(CaptionDirection::Bottom), (0, 0), 3_000 + 850 + line),
        (Some(CaptionDirection::Left), (8_504 + 850, 0), 3_000),
        (Some(CaptionDirection::Right), (0, 0), 3_000),
    ];
    for (direction, (left, top), bottom) in cases {
        t.caption = direction.map(caption);
        let engine = engine_with(1);
        let tables = [measured((3, 0), TableRoute::Record(1), Some(whole(&styles, &t)))];
        let paragraphs = body_of(3, &t);
        let _body = engine.enter_body_tables(0, &paragraphs, &tables, &styles, false);
        let t = table_of(&paragraphs);
        let paint_at = |inline_x: Option<Hu>, align| {
            let mut tree = PageLayoutContext::new(0, 2_000.0, 3_000.0);
            let mut parent = column();
            let at = WholeAt { area: &area, y: px(20_000), inline_x: inline_x.map(px), resolved: None, align, host_margins: (0.0, 0.0) };
            let end = engine.paint_body_table(&mut tree, &mut parent, t, &host(&styles), &at).unwrap();
            let made = hu_box(&parent.children[0]);
            (made[0], made[1], hu(end))
        };
        assert_eq!(
            paint_at(Some(10_000), Alignment::Left),
            (10_000 + left, 20_000 + top, 20_000 + bottom),
            "{direction:?}"
        );
        assert_eq!(paint_at(None, Alignment::Left).0, 7_500 + left, "{direction:?}");
        // 조판이 확정한 자리가 있으면 거기에 그리고, 뒤 글은 그래도 받은 y 에서 잇는다.
        let mut tree = PageLayoutContext::new(0, 2_000.0, 3_000.0);
        let mut parent = column();
        let at = WholeAt { area: &area, y: px(20_000), inline_x: None, resolved: Some((Some(px(9_000)), px(31_000))), align: Alignment::Left, host_margins: (0.0, 0.0) };
        let end = engine.paint_body_table(&mut tree, &mut parent, t, &host(&styles), &at).unwrap();
        let made = hu_box(&parent.children[0]);
        assert_eq!((made[0], made[1], hu(end)), (9_000 + left, 31_000 + top, 20_000 + bottom), "{direction:?}");
        let side = matches!(direction, Some(CaptionDirection::Left | CaptionDirection::Right));
        let wide = 18_000 + if side { 8_504 + 850 } else { 0 };
        assert_eq!(paint_at(None, Alignment::Right).0, 7_500 + 42_000 - wide + left, "{direction:?}");
    }
}

/// 옛 길로 가는 표는 마디 번호를 하나도 쓰지 않는다. 그린 표의 셈은 서로 다른 본문 최상위 표의 수이고, 칸 안 표는 세지 않는다.
#[test]
fn painted_counts_distinct_body_tables_and_a_refusal_spends_nothing() {
    let _doc = split_cell_doc_scope(987_654_321);
    let doc = 987_654_321;
    let styles = styles();
    let t = inline_table();
    let tables = [
        measured((3, 0), TableRoute::Record(1), Some(whole(&styles, &t))),
        measured((4, 0), TableRoute::default(), None),
    ];
    let area = LayoutRect { x: 0.0, y: 0.0, width: px(42_000), height: px(60_000) };
    let at = WholeAt { area: &area, y: 0.0, inline_x: Some(0.0), resolved: None, align: Alignment::Left, host_margins: (0.0, 0.0) };
    let engine = engine_with(1);
    let paragraphs = body_of(3, &t);
    let _body = engine.enter_body_tables(0, &paragraphs, &tables, &styles, false);
    let copy = t;
    let t = table_of(&paragraphs);
    let mut tree = PageLayoutContext::new(0, 2_000.0, 3_000.0);
    let mut parent = column();
    let mut paint = |host: &PieceHost<'_>| engine.paint_body_table(&mut tree, &mut parent, t, host, &at).is_some();
    assert!(!paint(&PieceHost { at: Some((4, 0)), ..host(&styles) }));
    let ctx = CellContext { parent_para_index: 3, path: vec![], in_textbox: false };
    assert!(!paint(&PieceHost { cell_ctx: Some(ctx), ..host(&styles) }));
    assert_eq!(painted_tables(doc), 0);
    assert!(paint(&host(&styles)) && paint(&host(&styles)));
    assert_eq!((painted_tables(doc), painted_tables(doc + 1)), (1, 0));
    reset_painted(doc);
    assert_eq!(painted_tables(doc), 0);

    let before = tree.next_id();
    let refused = PieceHost { at: Some((4, 0)), ..host(&styles) };
    assert!(engine.paint_body_table(&mut tree, &mut parent, t, &refused, &at).is_none());
    // 번호는 본문 표와 같지만 본문 문단의 표가 아니다 — 크기가 얹혀 있지 않다. 상태를 끄지 않은 목록에서 온 것이라 센다.
    reset_tallies();
    assert!(engine.paint_body_table(&mut tree, &mut parent, &copy, &host(&styles), &at).is_none());
    assert_eq!(missing(), 1);
    reset_tallies();
    assert_eq!(tree.next_id(), before + 1);

    // 높이만 재려고 지어 보는 단에서 그린 표는 세지 않는다.
    let _trial = engine.enter_body_tables(0, &paragraphs, &tables, &styles, true);
    assert!(engine.paint_body_table(&mut tree, &mut parent, t, &host(&styles), &at).is_some());
    assert_eq!(painted_tables(doc), 0);
}

/// 본문 스타일을 넘겨도 칸 글은 목록 글꼴로 그린다 — 줄을 끊은 글꼴과 그린 글꼴이 같아야 한다.
#[test]
fn cells_are_drawn_with_the_fonts_that_broke_the_lines() {
    let mut styles = styles();
    let mut lists = styles.char_styles.clone();
    lists[0].font_size *= 2.0;
    styles.list_char_styles = Some(lists.into());
    let t = inline_table();
    let engine = engine_with(1);
    let record = whole(&styles.for_lists(), &t);
    let size = |engine: &LayoutEngine| {
        let node = paint(engine, &t, &record.table.record, &host(&styles));
        let made = cells(&node)[0].1.clone();
        runs(lines(&made)[0].1)[0].style.font_size
    };
    let want = 22.0 * DPI / 72.0;
    assert!((size(&engine) - want).abs() < 1e-9);
    let tables = [measured((3, 0), TableRoute::Record(1), Some(record.clone()))];
    let _body = engine.enter_body_tables(0, &[], &tables, &styles, false);
    assert!((size(&engine) - want).abs() < 1e-9);
}

/// 자동 내어쓰기 머리표 — 첫 줄의 글은 max(머리표 폭, 들여쓰기), 뒤 줄은 머리표 폭에서 들여쓰기를 뺀 자리에서 시작한다. 한/글 2022 공개 문서 `issue8891`:
/// 머리표 폭 1,500 안에 드는 들여쓰기 930·70 의 줄은 들여쓰기 표지가 뒤 줄에만 있고, 첫 줄의 글은 들여쓰기와 상관없이 같은 자리다. 여기서는 기본 글머리표
/// (11pt, 폭 1em + 거리 50% = 1,650).
#[test]
fn the_first_indent_goes_into_a_hanging_head() {
    let mut styles = styles();
    styles.para_styles[0].head_type = HeadType::Bullet;
    let own = LineSeg::TAG_SINGLE_SEGMENT_LINE;
    for (indent, first, rest) in [(0, 1_650, 1_650), (930, 1_650, 720), (2_000, 2_000, 0)] {
        styles.para_styles[0].indent = px(indent);
        let head = own | LineSeg::TAG_PARAGRAPH_HEAD | if indent > 1_650 { LineSeg::TAG_INDENTATION } else { 0 };
        let next = own | if rest > 0 { LineSeg::TAG_INDENTATION } else { 0 };
        let recs = vec![LineRec { tag: head, ..rec_line(0, 0) }, LineRec { tag: next, ..rec_line(2, 1_980) }];
        let made = paint_one(text("가나다라"), DONE, whole_para(4, 2), recs, &styles);
        let starts: Vec<_> = lines(&made)
            .iter()
            .map(|(_, n)| {
                let glyphs = n.children.iter().find(|c| matches!(&c.node_type, RenderNodeType::TextRun(r) if r.text.starts_with(['가', '다'])));
                hu(glyphs.unwrap().bbox.x) - 510
            })
            .collect();
        assert_eq!(starts, [first, rest], "들여쓰기 {indent}");
    }
}

/// 왼쪽 정렬 + 최소 공백으로 줄에 담은 글은 글자 폭은 두고 빈칸만 줄여 그린다 — 줄 상자를 넘지 않는다(한/글 2022 공개 문서 `issue10528` 의 ※ 줄, 맑은 고딕).
#[test]
fn condensed_spaces_keep_a_line_of_a_measured_font_inside_its_box() {
    let mut styles = styles();
    styles.char_styles[0].font_family = "맑은 고딕".into();
    styles.para_styles[0].condense_min_space = 30;
    let glyphs = |w: Hu| {
        let made = paint_one(text("가나 다라 마바"), DONE, whole_para(8, 1), vec![LineRec { w, ..rec_line(0, 0) }], &styles);
        let line = lines(&made)[0].1.clone();
        let end = line.children.iter().map(|c| c.bbox.x + c.bbox.width).fold(0.0, f64::max);
        let run = runs(&line)[0].clone();
        let at = run.replay_positions_for(&run.text);
        (hu(end) - 510, hu(at[1] - at[0]), hu(at[3] - at[2]))
    };
    let (wide, letter, space) = glyphs(16_000);
    let (end, same, shrunk) = glyphs(wide - 200);
    assert!((end - (wide - 200)).abs() <= 2, "{end} ↔ {}", wide - 200);
    assert_eq!(same, letter);
    assert!((space - shrunk - 100).abs() <= 1, "빈칸 {space} → {shrunk}");
}

mod boxes;
mod caption;
