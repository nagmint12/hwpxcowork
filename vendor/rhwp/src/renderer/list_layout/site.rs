//! [hwpx-cowork] 2026-12-26 본문 밖 목록(11단계)을 새 고리로 짜는 토대. 지금은 표가 든 글상자뿐이다.
//!
//! 한/글 2022 는 글상자·머리말·각주·캡션을 칸과 같은 목록 조판으로 짜고, 목록마다 다른 것은 폭·한도·정렬에 쓰는 높이뿐이다. 그래서 표만
//! 바꾸지 않고 목록째 맡는다 — 줄, 개체를 놓는 차례, 세로 정렬이 한 고리라 둘로 나누면 서로 어긋난다. 글만 든 목록은 본문 줄 단계의 몫이라 옛 길이다.
//!
//! 여기서 짠 결과는 어디에도 남기지 않는다. 높이를 정하는 여는 단계(`textbox_autogrow`)·그리기·캐럿·저장이 저마다 지금 글로 다시 부르므로 쪽 나눔을 미룬
//! 동안에도 낡은 기록이 없다(안쪽 칸은 `ListMemo` 가 기억한다).
use super::*;
use crate::model::control::Control;
use crate::model::paragraph::Paragraph;
use crate::model::shape::{BoxLink, RectangleShape, ShapeObject, TextBox};
use crate::model::table::VerticalAlign;
use std::collections::HashSet;

/// 글상자의 안 여백(왼·오른·위·아래). 음수는 0 이다(한/글 글상자 검정 b058·b062).
pub(crate) fn text_box_margins(text: &TextBox) -> [Hu; 4] {
    [text.margin_left, text.margin_right, text.margin_top, text.margin_bottom].map(|margin| Hu::from(margin).max(0))
}

/// 폭 `width`(상자 바깥 폭) 글상자의 목록 틀. 한도가 없다: 한/글은 글상자 안 표에 늘 −1 을 준다 — 나눔이 '나눔'이어도, 한 쪽보다 커도 나뉘지 않는다(실측 `l5_tbox` h-huge).
pub(crate) fn text_box_host(text: &TextBox, width: Hu) -> ListHost {
    let [left, right, ..] = text_box_margins(text);
    ListHost { kind: ListKind::TextBox, width: width - left - right, pad_left: left, pad_right: right, limit: None, closed: true, may_reject: false }
}

/// 새 고리로 짠 글상자.
#[derive(Debug, Clone)]
pub(crate) struct LaidTextBox {
    pub host: ListHost,
    pub list: ListPiece,
    /// 안 여백 위·아래.
    pub pad: (Hu, Hu),
}
impl LaidTextBox {
    /// 글이 다 드는 상자 높이. 크기 고정이 아니면 한/글은 상자를 여기까지 늘린다(실측: 사용 33,080 + 566 = 33,646).
    pub(crate) fn needed(&self) -> Hu {
        self.list.used + self.pad.0 + self.pad.1
    }
}

/// 연결된 다음 글상자로 넘어간 문단의 첫 번호. 그 문단부터는 이 상자에 그리지 않으므로, 잘못 알면 글이 통째로 안 보인다. `paragraphs` 는 그릴 문단
/// (`text` 의 것이거나 새로 짠 사본).
///
/// 비트가 꺼져 있으면 저장 줄의 꼴만 본다(`model::shape::linked_box_overflow` — 예전 판이 저장한 파일은 번호가 모두 0 이라 번호를 따르지 못한다). 켜면 번호가 먼저다: 한/글 2022 는
/// 파일의 연결 번호를 따르고 번호가 0 이면 줄이 어떻든 제 상자에 다 놓는다(번호만 0 으로 지운 BookReview: 넘어갔던 글이 첫 상자로 돌아오고 뒤 상자는 빈다). 그래서 이어지지 않는
/// 상자에는 넘어간 문단이 없고, 연결되었거나 번호를 모르면 같은 줄의 꼴로 본다. 줄을 재는 자는 하나다.
pub(crate) fn linked_box_overflow(text: &TextBox) -> Option<usize> {
    if text.live_link.next == 0 && text.list_link().is_some() {
        return None;
    }
    // 새로 짠 사본에서는 되돌아간 자리가 펴져, 받는 상자에 보낸 글을 이 상자에도 그린다(시험지 `k1_link` 의 k_one). 그래서 상자의 것으로 본다.
    crate::model::shape::linked_box_overflow(&text.paragraphs)
}

/// 넘어간 글을 받을 빈 글상자.
pub(crate) struct EmptyBox {
    /// 상자의 (문단, 부호).
    pub at: (usize, usize),
    /// 저장된 첫 줄의 폭. 한/글이 저장한 '받는 상자'에는 줄이 없어 0 이다.
    pub width: i32,
    pub id: u32,
}
/// 정말 이어지는 연결만 남긴다 — 한 번호는 문서에 하나뿐이고, 다음 번호는 있는 상자를 저마다 하나씩만 가리킨다. 연결된 상자를 베끼거나 한쪽만 지우면 겹치거나 빈
/// 번호가 남는다. 한/글 2022 가 그런 파일을 열어 다시 저장한 번호와 같다(시험지 `k2_odd`: 겹친 쌍은 앞의 것만, 없는 번호를 가리키는 상자와 아무도 안 가리키는
/// 상자는 0). `links` 는 문서의 차례대로다.
pub(crate) fn settle_links(links: &mut [BoxLink]) {
    let (mut ids, mut taken) = (HashSet::new(), HashSet::new());
    for link in links.iter_mut() {
        if link.id == 0 || !ids.insert(link.id) {
            *link = BoxLink::default();
        }
    }
    for link in links.iter_mut() {
        if link.next == link.id || !ids.contains(&link.next) || !taken.insert(link.next) {
            link.next = 0;
        }
    }
    for link in links.iter_mut().filter(|link| link.next == 0 && !taken.contains(&link.id)) {
        *link = BoxLink::default();
    }
}
/// 번호가 `next` 인 빈 상자. 번호로 못 찾으면 지금까지처럼 줄 폭이 가장 가까운 것 — 폭만 보면 연결되지 않은 빈 상자(줄이 있다)가 받는 상자(줄이 없다)보다 앞선다.
pub(crate) fn overflow_target(empty: &[EmptyBox], next: u32, width: i32) -> Option<usize> {
    let numbered = empty.iter().position(|own| next != 0 && own.id == next);
    numbered.or_else(|| empty.iter().enumerate().min_by_key(|(_, own)| (width - own.width).abs()).map(|(index, _)| index))
}

/// 재 본 꼴의 글상자인가 — 세로쓰기와 글자마다 자른 상자는 재지 않았다.
pub(super) fn measured_shape(text: &TextBox) -> bool {
    text.list_attr & 0x07 == 0 && !text.vertical_all && text.paint_clip.is_none()
}

/// 목록의 개체를 새 고리가 모두 놓는가. `framed` = 본문이 놓는 개체(쪽·종이 기준, 본문 제한을 끔)를 그리기가 맡을 수 있는 자리인가 —
/// 본문 표의 칸 안에서는 그 자리를 모른다. 글상자 안의 각주는 목록이 싣지 않는다.
pub(super) fn lays_every_object(paragraphs: &[Paragraph], framed: bool) -> bool {
    paragraphs.iter().flat_map(|para| &para.controls).all(|control| {
        !matches!(control, Control::Footnote(_) | Control::Endnote(_))
            && (framed || !crate::renderer::page_placement_list::control_common(control).is_some_and(escapes))
    })
}
/// 이 글상자를 새 고리로 짜는가 — 표나 글을 미는 떠 있는 개체가 든 것과, 글만 들었어도 다른 상자의 줄이 섞인 것(`text_too`). 떠 있는 개체 옆·아래의 줄 자리는 줄 고리만 안다
/// (한/글 2022 변수 표 문서 `anchorcap_saved` 34쪽: 글상자 안 자리차지 그림 아래의 글).
fn takes_box(rect: &RectangleShape, framed: bool, text_too: bool) -> bool {
    let Some(text) = &rect.drawing.text_box else { return false };
    let pushes = |control: &Control| matches!(control, Control::Table(_)) || super::host::stacked_object(control);
    let tables = text.paragraphs.iter().flat_map(|para| &para.controls).any(pushes);
    // 재지 않은 꼴과 묶음 안(배율이 얽힌다), 사슬째 짜지 못한 연결된 글상자(`linked`)는 아니다.
    let known = measured_shape(text)
        && rect.drawing.shape_attr.group_level == 0
        && if is_linked(text) { text.linked_height.is_some() } else { linked_box_overflow(text).is_none() };
    (tables || text_too) && known && lays_every_object(&text.paragraphs, framed)
}
pub(crate) fn is_linked(text: &TextBox) -> bool {
    text.live_link != BoxLink::default()
}

/// [hwpx-cowork] 2026-12-26 글만 든 상자에 다른 상자의 폭으로 지은 줄이 섞여 있는가. 연결된 글상자의 번호를 잃은 파일이 이 꼴이다 — 지금까지의 저장기가 번호를 늘 0 으로 적었고, 그
/// 파일에는 넘어갔던 글의 줄이 다음 상자의 폭과 자리로 남아 있다. 한/글 2022 는 줄을 버리고 모두 첫 상자의 폭으로 새로 지어 상자를 늘린다(번호를 0 으로 지운 BookReview: 상자 높이
/// 19,768 → 25,506 · 19,429 → 27,509). 옛 길은 남은 줄을 그대로 그리므로 이런 상자만 새 고리로 짠다. 첫 줄이 이 상자의 폭일 때만 안다 — 줄이 모두 다른 폭인 파일은 만든 프로그램이 달리 적은 것이다.
fn borrows_lines(cx: &ListCx<'_>, text: &TextBox, host: &ListHost) -> bool {
    let objects = text.paragraphs.iter().flat_map(|p| &p.controls);
    if objects.filter_map(crate::renderer::page_placement_list::control_common).any(|common| !common.treat_as_char) {
        return false;
    }
    let mut own = text.paragraphs.iter().flat_map(|p| {
        let end = facts::paragraph_box(cx, p, host).end;
        p.line_segs.iter().map(move |seg| (seg.column_start + seg.segment_width - end).abs() <= 8)
    });
    own.next() == Some(true) && own.any(|same| !same)
}

/// 글상자 하나를 지금 글로 짠다. `width` = 상자 바깥 폭. 새 길이 아니거나 줄 층이 못 지으면 `None` 이고, 그때는 높이·그리기가 모두 옛 길로 간다. 연결된 글상자는 저 혼자 짤 수 없다
/// (`lay_linked_boxes`).
pub(crate) fn lay_text_box(cx: &ListCx<'_>, rect: &RectangleShape, width: Hu, framed: bool) -> Option<LaidTextBox> {
    if cx.depth >= super::engine::MAX_DEPTH {
        return None;
    }
    let text = rect.drawing.text_box.as_ref().filter(|text| !is_linked(text))?;
    let host = text_box_host(text, width);
    if host.width <= 0 {
        return None;
    }
    if !takes_box(rect, framed, borrows_lines(cx, text, &host)) {
        return None;
    }
    let [.., top, bottom] = text_box_margins(text);
    let list = finished_list(lay_box_lines(cx, &text.paragraphs, host, None))?;
    Some(LaidTextBox { host, list, pad: (top, bottom) })
}

/// [`each_text_box`] 와 같은 차례의 `nth` 번째 글상자(고쳐 쓰기). 저장이 살아 있는 문서에서 짠 것을 저장 사본의 같은 글상자에 적을 때 쓴다.
pub(crate) fn nth_text_box_mut<'a>(paragraphs: &'a mut [Paragraph], nth: &mut usize) -> Option<&'a mut RectangleShape> {
    for control in paragraphs.iter_mut().flat_map(|p| &mut p.controls) {
        let found = match control {
            Control::Shape(shape) => match &mut **shape {
                ShapeObject::Rectangle(rect) if rect.drawing.text_box.is_some() => {
                    if *nth == 0 {
                        return Some(rect);
                    }
                    *nth -= 1;
                    rect.drawing.text_box.as_mut().and_then(|text| nth_text_box_mut(&mut text.paragraphs, nth))
                }
                _ => None,
            },
            Control::Table(table) => {
                let caption = table.caption.iter_mut().map(|caption| &mut caption.paragraphs);
                table.cells.iter_mut().map(|cell| &mut cell.paragraphs).chain(caption).find_map(|own| nth_text_box_mut(own, nth))
            }
            Control::Header(own) => nth_text_box_mut(&mut own.paragraphs, nth),
            Control::Footer(own) => nth_text_box_mut(&mut own.paragraphs, nth),
            Control::Footnote(own) => nth_text_box_mut(&mut own.paragraphs, nth),
            Control::Endnote(own) => nth_text_box_mut(&mut own.paragraphs, nth),
            _ => None,
        };
        if found.is_some() {
            return found;
        }
    }
    None
}

/// 문단들에 든 글상자를 차례로 — 칸·캡션·머리말·꼬리말·주석·글상자 안까지. 둘째 값은 [`lay_text_box`] 의 `framed`.
pub(crate) fn each_text_box<'a>(paragraphs: &'a [Paragraph], framed: bool, each: &mut dyn FnMut(&'a RectangleShape, bool)) {
    for control in paragraphs.iter().flat_map(|p| &p.controls) {
        match control {
            Control::Shape(shape) => {
                if let ShapeObject::Rectangle(rect) = &**shape {
                    if let Some(text) = &rect.drawing.text_box {
                        each(rect, framed);
                        each_text_box(&text.paragraphs, framed, each);
                    }
                }
            }
            Control::Table(table) => {
                for cell in &table.cells {
                    each_text_box(&cell.paragraphs, false, each);
                }
                if let Some(caption) = &table.caption {
                    each_text_box(&caption.paragraphs, false, each);
                }
            }
            Control::Header(own) => each_text_box(&own.paragraphs, true, each),
            Control::Footer(own) => each_text_box(&own.paragraphs, true, each),
            Control::Footnote(own) => each_text_box(&own.paragraphs, false, each),
            Control::Endnote(own) => each_text_box(&own.paragraphs, false, each),
            _ => {}
        }
    }
}
