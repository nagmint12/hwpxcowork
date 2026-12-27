//! [hwpx-cowork] 2026-12-23 표와 그 표를 품은 문단의 꼴 — 줄에 앉는 표인가, 떠 있는 표인가, 무엇과 한 문단인가, 칸이 격자를 채우는가.
//!
//! 답은 문서에 적힌 성질만으로 정한다. 저장 줄이 있는지, 이 세션에서 고쳤는지, 어느 쪽에 놓이는지는 보지 않는다.
use crate::model::control::Control;
use crate::model::paragraph::Paragraph;
use crate::model::shape::{CommonObjAttr, TextWrap, VertRelTo};
use crate::model::table::{Table, MAX_TABLE_GRID_CELLS};

/// 표가 놓이는 꼴. 쪽에 놓는 차례가 이것으로 갈린다(`typeset/table/record_place.rs`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, serde::Serialize, serde::Deserialize)]
pub enum Seating {
    /// 글자처럼 — 줄에 앉는다.
    #[default]
    Inline,
    /// 문단 기준 자리차지·본문 제한·한 단, 그리고 글 앞·글 뒤.
    Band,
    /// 어울림·본문 제한 끔·쪽/종이 기준·다단.
    Free,
}
crate::storage::clone_copy!(Seating);
impl Seating {
    /// `columns` = 그 문단이 놓이는 단 수(0·1 = 한 단).
    pub(crate) fn of(table: &Table, columns: u16) -> Self {
        let common = &table.common;
        if common.treat_as_char {
            return Self::Inline;
        }
        match table.layout_text_wrap() {
            TextWrap::BehindText | TextWrap::InFrontOfText => Self::Band,
            TextWrap::TopAndBottom if common.vert_rel_to == VertRelTo::Para && common.flow_with_text && columns <= 1 => Self::Band,
            _ => Self::Free,
        }
    }
}

/// 칸이 이만큼인 표가 가질 수 있는 가장 많은 자리(행 × 열). 기록과 변 그리기는 행 × 열만큼 자리를 잡으므로, 칸 하나가 3,000 × 3,000 자리를 덮는
/// 몇 KB 짜리 파일이 메모리 787MB 와 31.7초를 썼다(2026-12-24). 이 안의 표는 자리 수가 칸 수에 비례한다. 넘는 표는 문서에 들일 때 고친다(`sound_input`).
pub(crate) fn most_slots(cells: usize) -> usize {
    cells.saturating_mul(64).clamp(16_384, MAX_TABLE_GRID_CELLS)
}

/// [hwpx-cowork] 2026-12-26 글 앞·글 뒤의 그림·도형. 줄도 다른 개체도 막지 않으므로 표와 한 문단이어도 그 표를 놓는 차례를 바꾸지 않는다(한/글 2022 시험지 `m2_layer`). 글 앞·글 뒤
/// 표는 층 표(`OVERLAY`)라 여기 들지 않는다.
pub(crate) fn layer_object(control: &Control) -> bool {
    crate::renderer::inline_flow::skipped_by_line_pieces(control)
}

/// [hwpx-cowork] 2026-12-27 줄을 막는(자리차지·어울림) 떠 있는 그림·도형·글상자·수식. 표와 한 문단이면 줄 고리가 떠 있는 표와 같은 차례로 놓는다(`record_place/stacked.rs`): 한/글은 개체의
/// 종류도 배치 방식도 가리지 않고 닿은 차례대로 앞 개체를 피해 놓고 그 줄을 다시 깎는다(한/글 2022 시험지 `n1_many` FPT·PFT·STp·BTp·GTp, `n2_edge` FPT_23~30,
/// `n5_square` 그림짝). 이 개체가 섞였다고 문단째 옛 길로 보내면 줄의 높이를 저장 줄로만 알아 앞 글을 고친 화면에서 뒤 글이 표 위로 올라왔다.
pub(crate) fn stacked_object(control: &Control) -> bool {
    matches!(control, Control::Picture(_) | Control::Equation(_) | Control::Shape(_))
        && object_common(control).is_some_and(|common| !common.treat_as_char && !matches!(common.text_wrap, TextWrap::BehindText | TextWrap::InFrontOfText))
}

/// [hwpx-cowork] 2026-12-27 글 앞·글 뒤 표. 줄도 다른 개체도 막지 않으므로 어떤 문단에 들어도 그 문단의 표를 놓는 차례를 바꾸지 않고, 제 줄이 놓일 때 항목만 남긴다(한/글 2022 시험지
/// `n15_anchor` 글앞_TxF쪽끝: 떠 있는 표와 한 문단이면 문단째 옛 길로 가서 글이 표 위에 겹쳤다).
pub(crate) fn layer_table(control: &Control) -> bool {
    matches!(control, Control::Table(table) if !table.common.treat_as_char && matches!(table.layout_text_wrap(), TextWrap::BehindText | TextWrap::InFrontOfText))
}

/// 글상자 안에 각주·미주가 있는가.
pub(crate) fn holds_notes(control: &Control) -> bool {
    let Control::Shape(shape) = control else { return false };
    let paragraphs = shape.drawing().and_then(|drawing| drawing.text_box.as_ref()).map_or(&[][..], |text| text.paragraphs.as_slice());
    paragraphs.iter().any(|para| para.controls.iter().any(|own| matches!(own, Control::Footnote(_) | Control::Endnote(_)) || holds_notes(own)))
}

/// 본문 문단 차례로 돌 때 이 문단의 단 수. 단 정의는 그 문단부터 듣는다.
pub(crate) fn columns_at(para: &Paragraph, before: u16) -> u16 {
    para.controls
        .iter()
        .fold(before, |columns, control| match control {
            Control::ColumnDef(def) => def.column_count.max(1),
            _ => columns,
        })
}

/// 본문이 놓는 개체(칸이 놓지 않음): 쪽·종이 기준이거나 본문 제한을 끔.
pub(super) fn escapes(common: &CommonObjAttr) -> bool {
    !common.treat_as_char && (common.vert_rel_to != VertRelTo::Para || !common.flow_with_text)
}

/// 행 × 열만큼 자리를 잡기 전에 거를 표의 까닭: 칸 수에 견줘 자리만 많거나, 격자 밖으로 나간 칸이 있다. 자리를 잡지 않고 칸만 훑는다.
/// 문서에 들일 때 고친 표에는 없다(`sound_input`). 그래도 표를 짜는 모든 자리가 먼저 부르는 `facts::table_spec` 이 한 번 더 본다.
pub(super) fn slots_fault(table: &Table) -> Option<&'static str> {
    let (rows, cols) = (usize::from(table.row_count), usize::from(table.col_count));
    let slots = rows.saturating_mul(cols);
    if slots > most_slots(table.cells.len()) {
        return Some("grid_size");
    }
    let inside = |c: &crate::model::table::Cell| {
        c.row_span > 0
            && c.col_span > 0
            && usize::from(c.row) + usize::from(c.row_span) <= rows
            && usize::from(c.col) + usize::from(c.col_span) <= cols
    };
    (rows == 0 || !table.cells.iter().all(inside)).then_some("grid")
}

/// 칸이 행·열 격자를 빈틈없이 한 번씩 덮는가. 아니면 문서에 들일 때 고친다(`document_core::commands::document::sound_input`).
pub(crate) fn sound_grid(table: &Table) -> bool {
    if slots_fault(table).is_some() || table.hancom_column_boundaries_hu().is_none() {
        return false;
    }
    // 열마다 아직 안 덮인 첫 행. 행 차례로 놓으면 빈틈은 이 값이 칸의 행보다 작은 것, 겹침은 큰 것으로 드러난다.
    let mut order: Vec<&crate::model::table::Cell> = table.cells.iter().collect();
    order.sort_by_key(|c| c.row);
    let mut next = vec![0u32; usize::from(table.col_count)];
    let covered = order.into_iter().all(|c| {
        let (row, col) = (u32::from(c.row), usize::from(c.col));
        next[col..col + usize::from(c.col_span)].iter_mut().all(|free| std::mem::replace(free, row + u32::from(c.row_span)) == row)
    });
    covered && next.iter().all(|free| *free == u32::from(table.row_count))
}

/// 표가 아닌 개체의 배치 속성.
fn object_common(control: &Control) -> Option<&CommonObjAttr> {
    match control {
        Control::Picture(picture) => Some(&picture.common),
        Control::Shape(shape) => Some(shape.common()),
        Control::Equation(equation) => Some(&equation.common),
        Control::Form(form) => Some(&form.common),
        _ => None,
    }
}

/// [hwpx-cowork] 2026-12-26 글자처럼 표의 문단을 줄 고리가 문단째 받는가: 떠 있는 것은 글 앞·글 뒤 개체(줄을 막지도 밀지도 않는다)와 줄 고리가 놓는 자리차지 그림·도형([`stacked_object`], 12-27)뿐이고
/// 나머지는 글자처럼 개체와 줄 안 부호다. 떠 있는 표가 있으면 그 표의 길이 가른다.
pub(crate) fn only_line_objects(host: &Paragraph) -> bool {
    crate::renderer::composer::build_line::list_fill_supported(host)
        && host.controls.iter().all(|control| match control {
            Control::Unknown(_) => false,
            Control::Table(table) => table.common.treat_as_char || matches!(table.layout_text_wrap(), TextWrap::BehindText | TextWrap::InFrontOfText),
            other => object_common(other)
                .is_none_or(|common| common.treat_as_char || matches!(common.text_wrap, TextWrap::BehindText | TextWrap::InFrontOfText))
                || stacked_object(other),
        })
}

/// [hwpx-cowork] 2026-12-26 글자처럼 표가 글·줄바꿈·다른 글자처럼 개체와 한 문단이고 그 표가 모두 새 길의 크기를 얹고 있는가 — 줄은 목록 채움이 지은 것(사본의 저장 줄)이고, 줄의 높이·
/// 기준선·걸음과 표의 자리를 모두 그 줄에서만 읽는다. 크기는 `SHARED` 를 켠 문서에서만 얹힌다.
///
/// 표 하나와 빈칸뿐인 문단도 같다. 2026-12-26 까지는 표가 앉은 줄 하나만 맞추는 길을 따로 두었는데, 빈칸이 제 줄을 갖고 쪽 끝에서 표와 갈리면 뒤 글이 표 높이의 두 배로 내려갔다(시험지 `w1`
/// end-kn·fn-pg·rows). 한/글에는 그런 갈래가 없다: 온 폭 표 앞의 빈칸은 제 줄에 남고 표가 둘째 줄이며, 빈칸이 표보다 크면 표는 그 줄의 기준선에 맞춰 내려앉는다.
pub(crate) fn rows_hold_tables(host: &Paragraph) -> bool {
    let mut tables = inline_tables(host).map(|(_, table)| table.seat.get().is_some());
    tables.next() == Some(true) && tables.all(|seated| seated) && mixes_with_tables(host)
}

/// 크기는 묻지 않고 문단의 꼴만 본 [`rows_hold_tables`].
///
/// [hwpx-cowork] 2026-12-27 표 하나만 든 문단도 같다 — 줄에 글자 하나가 든 문단이다. 이것만 따로 두면 줄 높이를 표를 고친 뒤 맞추는 셈이 둘이 되어, 최소 줄 간격 문단의 표에 행을 넣은
/// 화면에서 뒤 글이 표 위에 남았다(한/글 2022 시험지 `n12_story` 장14 행: 428 ↔ 396px).
pub(crate) fn mixes_with_tables(host: &Paragraph) -> bool {
    inline_tables(host).next().is_some() && only_line_objects(host)
}

/// 문단의 글자처럼 표들 — (부호 차례, 표).
pub(crate) fn inline_tables(host: &Paragraph) -> impl Iterator<Item = (usize, &Table)> {
    host.controls.iter().enumerate().filter_map(|(index, control)| match control {
        Control::Table(table) if table.common.treat_as_char => Some((index, &**table)),
        _ => None,
    })
}

/// 폭만 있고 잉크가 없는 글자(빈칸·탭·묶음 빈칸·고정폭 빈칸).
fn blank(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\u{A0}' | '\u{2007}')
}

/// 빈칸만 든 글인가(하나는 있다).
pub(crate) fn only_blanks(text: &str) -> bool {
    text.chars().all(|c| c == '\u{FFFC}' || blank(c)) && text.contains(blank)
}

/// 글 없는 문단에 이 표 하나뿐인가. 줄에 무엇을 그리는 부호(각주 번호·자동 번호·필드 따위)가 있으면 아니다.
pub(crate) fn sole_in_empty_paragraph(host: &Paragraph, control: usize) -> bool {
    host.text.chars().all(|c| c == '\u{FFFC}') && only_control(host, control)
}

/// 이 부호 말고는 줄에 아무것도 놓지 않는 부호뿐인가.
fn only_control(host: &Paragraph, control: usize) -> bool {
    host.controls.iter().enumerate().all(|(index, other)| {
        index == control
            || matches!(
                other,
                Control::SectionDef(_)
                    | Control::ColumnDef(_)
                    | Control::Header(_)
                    | Control::Footer(_)
                    | Control::NewNumber(_)
                    | Control::PageNumberPos(_)
                    | Control::Bookmark(_)
                    | Control::IndexMark(_)
                    | Control::PageNumCtrl(_)
                    | Control::PageHide(_)
                    | Control::HiddenComment(_)
            )
    })
}
