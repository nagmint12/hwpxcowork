//! [hwpx-cowork] 2026-12-26 연결된 글상자 — 글은 모두 첫 상자의 목록에 있고, 한/글 2022 는 그 목록 하나를 상자마다 한 조각씩 짠다.
//!
//! 규칙(한/글 2022 실측 시험지 `k1_link`·`r2_link`·`k3_chain`, `runs/s11/link/boxseg.py`):
//! - 줄은 상자 안쪽 높이 **미만**까지 든다(딱 맞는 줄은 다음 상자로). 못 든 줄부터 다음 상자의 폭으로 새로 짓고 자리는 0 부터다. 문단 가운데에서도 갈린다.
//! - 한 줄도 안 드는 상자에도 첫 줄 하나는 놓는다. 외톨이줄·문단 보호·첫 줄 앞 간격은 쪽을 넘는 칸과 같다.
//! - 떠 있는 표는 나뉘지도 넘어가지도 않는다(`ListHost::object_limit`). 글자처럼 표는 줄째 넘어간다.
//! - 앞 상자들은 자라지 않고 마지막 상자만 자란다(크기 고정이면 자른다). 세로 정렬은 상자마다 제 몫의 높이로 한다.
//!
//! 저장 줄의 꼴(되돌아간 줄)로 '넘어간 글'을 짐작하지 않는다. 그 짐작은 글을 한 번만 고쳐도 틀리고, 틀리면 글이 통째로 안 보인다.
use super::*;
use crate::model::control::Control;
use crate::model::paragraph::Paragraph;
use crate::model::shape::{BoxLink, RectangleShape, ShapeObject, SizeCriterion};
use std::collections::HashMap;

/// 구역 본문에 바로 놓인 개체의 (문단, 조판 부호).
pub(crate) type Spot = (usize, usize);

/// 사슬의 상자 하나가 그릴 몫.
#[derive(Debug, Clone)]
pub(crate) struct LinkedShare {
    /// 글을 가진 첫 상자. 넘어온 글도 쪽 나무·캐럿에서는 이 상자의 문단이다.
    pub source: Spot,
    /// 사슬의 몇째 상자인가.
    pub nth: usize,
    /// 뒤에 이어지는 상자가 없다 — 이 상자만 자란다.
    pub last: bool,
    /// 글이 여기까지 오지 않았으면 `None`(빈 상자로 남는다).
    pub laid: Option<LaidTextBox>,
}
impl LinkedShare {
    /// 이 몫이 드는 상자 높이. 자라지 않는 상자는 0.
    pub(crate) fn needed(&self) -> Hu {
        self.laid.as_ref().filter(|_| self.last).map_or(0, LaidTextBox::needed)
    }
}

/// 구역 본문에 바로 놓인 글상자.
pub(crate) fn body_text_boxes(paragraphs: &[Paragraph]) -> impl Iterator<Item = (Spot, &RectangleShape)> {
    paragraphs.iter().enumerate().flat_map(|(para, p)| {
        p.controls.iter().enumerate().filter_map(move |(control, object)| match object {
            Control::Shape(shape) => match &**shape {
                ShapeObject::Rectangle(rect) if rect.drawing.text_box.is_some() => Some(((para, control), rect)),
                _ => None,
            },
            _ => None,
        })
    })
}

/// 첫 상자부터 차례로 이은 사슬들. 번호는 `settle_box_links` 가 정리한 것이라 한 번호는 하나뿐이고 저마다 한 번만 가리킨다.
fn chains(paragraphs: &[Paragraph]) -> Vec<Vec<(Spot, &RectangleShape)>> {
    let link = |rect: &RectangleShape| rect.drawing.text_box.as_ref().map_or(BoxLink::default(), |text| text.live_link);
    let linked: Vec<_> = body_text_boxes(paragraphs).filter(|(_, rect)| link(rect) != BoxLink::default()).collect();
    let by_id: HashMap<u32, usize> = linked.iter().enumerate().map(|(index, (_, rect))| (link(rect).id, index)).collect();
    let heads = linked.iter().filter(|(_, rect)| !linked.iter().any(|(_, other)| link(other).next == link(rect).id));
    heads
        .map(|head| {
            let mut chain = vec![*head];
            while let Some(&next) = chain.last().and_then(|(_, rect)| by_id.get(&link(rect).next)).filter(|_| chain.len() < linked.len()) {
                chain.push(linked[next]);
            }
            chain
        })
        .filter(|chain| chain.len() > 1)
        .collect()
}

/// 지정한 높이(글에 맞춰 늘려 둔 값이 아니다).
fn declared_height(rect: &RectangleShape) -> Hu {
    rect.common.auto_grow_base_height.unwrap_or(rect.common.height) as Hu
}

/// 구역 본문의 연결된 글상자를 사슬째 짠다. 못 짜는 사슬(세로쓰기, 상대 크기, 목록 고리가 못 받는 글)은 통째로 빠지고 지금까지의 길로 간다.
pub(crate) fn lay_linked_boxes(cx: &ListCx<'_>, paragraphs: &[Paragraph]) -> HashMap<Spot, LinkedShare> {
    chains(paragraphs).iter().filter_map(|chain| lay_chain(cx, chain)).flatten().collect()
}

/// `source` 가 가진 글의 몫들 — 사슬의 차례대로.
pub(crate) fn shares_of(linked: &HashMap<Spot, LinkedShare>, source: Spot) -> Vec<&LaidTextBox> {
    let mut own: Vec<_> = linked.values().filter(|share| share.source == source).collect();
    own.sort_by_key(|share| share.nth);
    own.into_iter().filter_map(|share| share.laid.as_ref()).collect()
}

fn lay_chain(cx: &ListCx<'_>, chain: &[(Spot, &RectangleShape)]) -> Option<Vec<(Spot, LinkedShare)>> {
    let &(source, first) = chain.first()?;
    let paragraphs = &first.drawing.text_box.as_ref()?.paragraphs;
    if !lays_every_object(paragraphs, true) {
        return None;
    }
    let plain = |rect: &RectangleShape| {
        rect.drawing.text_box.as_ref().is_some_and(measured_shape)
            && rect.drawing.shape_attr.group_level == 0
            && rect.common.width_criterion == SizeCriterion::Absolute
            && rect.common.height_criterion == SizeCriterion::Absolute
    };
    if !chain.iter().all(|(_, rect)| plain(rect)) {
        return None;
    }
    let (mut shares, mut carry, mut done) = (Vec::with_capacity(chain.len()), None, false);
    for (nth, &(spot, rect)) in chain.iter().enumerate() {
        let (text, last) = (rect.drawing.text_box.as_ref()?, nth + 1 == chain.len());
        let [.., top, bottom] = text_box_margins(text);
        let mut host = text_box_host(text, rect.common.width as Hu);
        if host.width <= 0 {
            return None;
        }
        if !last {
            (host.limit, host.closed) = (Some((declared_height(rect) - top - bottom).max(0)), false);
        }
        let laid = if done {
            None
        } else {
            let (list, next) = match lay_box_lines(cx, paragraphs, host, carry.as_ref()) {
                Ok(ListOut::Done(list)) => (list, None),
                Ok(ListOut::More(list, next)) if !last => (list, Some(next)),
                // 못 짜면 옛 길이다. 고리가 스스로 멈춘 것이면 셈에 남는다.
                other => return finished_list(other).and(None),
            };
            (done, carry) = (next.is_none(), next);
            Some(LaidTextBox { host, list, pad: (top, bottom) })
        };
        shares.push((spot, LinkedShare { source, nth, last, laid }));
    }
    Some(shares)
}

/// 글상자 목록 한 조각. 한/글은 글상자의 저장 줄을 늘 버리고 다시 짓지만, 고치지 않은 파일의 줄은 한/글이 이 폭으로 지은 그 줄이다. 표가 없는 글이면 우리가 잰 글자 폭보다 그것을
/// 믿는다(폭이 다른 줄 — 다른 상자에 있던 줄 — 부터는 새로 짓는다). 표가 든 목록은 글상자의 다른 표와 같이 늘 새로 짓는다.
pub(super) fn lay_box_lines(cx: &ListCx<'_>, paragraphs: &[Paragraph], host: ListHost, carry: Option<&ListCarry>) -> Result<ListOut, Halt> {
    let tables = paragraphs.iter().flat_map(|p| &p.controls).any(|control| matches!(control, Control::Table(_)));
    layout_paragraphs_from(cx, paragraphs, host, !tables, carry)
}
