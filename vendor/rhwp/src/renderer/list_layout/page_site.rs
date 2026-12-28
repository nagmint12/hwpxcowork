//! [hwpx-cowork] 2026-12-24 떠 있는 표·개체가 단에서 받는 자리의 재료와, 앞 개체를 피한 자리.
use super::ListCx;
use super::types::*;
use crate::model::control::Control;
use crate::model::paragraph::Paragraph;
use crate::model::shape::TextWrap;
use crate::renderer::height_measurer::MeasuredTable;
use crate::renderer::page_layout::LayoutRect;
use crate::renderer::page_placement_list::{PagePlacementList, PlacedObject, PlacementCandidate};

/// 표 문단이 단에 들어선 자리. 값은 모두 단 위끝 기준 px 그대로다.
#[derive(Debug, Clone, Default)]
pub(crate) struct PageSite {
    /// 각주 몫을 뺀 가용 높이(단 맞춤의 한도는 보지 않는다 — `TypesetState::object_height`)와 빼지 않은 단 높이.
    pub limited: f64,
    pub full: f64,
    /// 표 문단의 위끝.
    pub top: f64,
    /// 단과 본문(쪽 절대 px), 종이의 폭·높이, 그리고 이 쪽에 앞서 놓인 개체 — 표가 그 개체들에 걸리면 아래로 밀린다.
    pub area: LayoutRect,
    pub body: LayoutRect,
    pub paper: LayoutRect,
    pub earlier: PagePlacementList,
    /// 앞 문단의 자리차지 개체가 남긴 띠(단 위끝 기준 위·아래). 목록에 없고 여기에만 있는 것도 있다.
    pub bands: Vec<(usize, f64, f64)>,
}

/// 문단의 떠 있는 개체 하나가 놓일 차지 상자. 글자처럼 개체와 글 앞·뒤 개체는 표를 밀지 않아 `None`.
/// `flow_width_hu` = 이미 구한 표의 흐름 폭(없으면 여기서 구한다).
/// 껍데기를 벗겨 잰 표는 가로 자리를 알 수 없어 단 폭을 다 쓰는 것으로 본다.
pub(crate) fn candidate(
    cx: &ListCx<'_>,
    host: &Paragraph,
    (para, control): (usize, usize),
    object: &Control,
    site: &PageSite,
    measured: Option<&MeasuredTable>,
    flow_width_hu: Option<Hu>,
) -> Option<PlacementCandidate> {
    let common = crate::renderer::page_placement_list::control_common(object)?;
    if common.treat_as_char || matches!(common.text_wrap, TextWrap::BehindText | TextWrap::InFrontOfText) {
        return None;
    }
    let style = cx.styles.para_styles.get(usize::from(host.para_shape_id));
    let (left, right) = style.map_or((0.0, 0.0), |s| (s.margin_left, s.margin_right));
    let container = LayoutRect {
        x: site.area.x + left,
        width: (site.area.width - left - right).max(0.0),
        ..site.area
    };
    let frame = crate::renderer::float_placement::ObjectPlacementFrame {
        container: &container,
        column: &site.area,
        body: &site.body,
        paper: &site.paper,
        paragraph_y: site.area.y + site.top,
        alignment: style.map_or(crate::model::style::Alignment::Left, |s| s.alignment),
        dpi: cx.dpi,
        extend_vert_limit: cx.styles.flow_options.extend_vert_limit,
    };
    let own = match object {
        Control::Table(table) => crate::renderer::inline_flow::table_occupied(&frame, table, measured, flow_width_hu),
        Control::Picture(picture) => frame.picture_occupied_natural(picture, host, control, cx.styles),
        Control::Shape(shape) => frame.shape_occupied(shape),
        Control::Equation(equation) => frame.equation_occupied(equation),
        _ => None,
    };
    let (horizontal, vertical) = match (own, object, measured) {
        (Some(own), ..) => (own.horizontal, own.vertical),
        (None, Control::Table(table), Some(measured)) => {
            let hu = |px| crate::renderer::px_to_hwpunit(px, cx.dpi);
            let margins = Hu::from(table.outer_margin_top).max(0) + Hu::from(table.outer_margin_bottom).max(0);
            let top = hu(site.area.y + site.top);
            (hu(site.area.x)..hu(site.area.x + site.area.width), top..top + hu(measured.total_height) + margins)
        }
        _ => return None,
    };
    Some(PlacementCandidate::from_common(para, control, common, horizontal, vertical))
}

/// 이 문단이 들어서기 전에 단에 놓여 있던 것. 목록에 없고 띠로만 남은 앞 표는 단 폭을 다 쓰는 자리차지 개체로 넣는다 — 띠에는 가로 범위가 없어,
/// 목록에 진짜 상자가 있는 문단의 띠까지 넣으면 옆에 나란히 설 표가 밀린다(공개 `issue7687` 문단 5).
pub(crate) fn placed_before(site: &PageSite, dpi: f64) -> PagePlacementList {
    let hu = |px: f64| crate::renderer::px_to_hwpunit(px, dpi);
    let mut list = site.earlier.clone();
    let band = crate::model::shape::CommonObjAttr {
        text_wrap: TextWrap::TopAndBottom,
        vert_rel_to: crate::model::shape::VertRelTo::Para,
        flow_with_text: true,
        ..Default::default()
    };
    let columns = hu(site.area.x)..hu(site.area.x + site.area.width);
    for (index, (para, top, bottom)) in site.bands.iter().enumerate() {
        if site.earlier.entries().iter().any(|placed| placed.para_index == *para) {
            continue;
        }
        let rows = hu(site.area.y + top)..hu(site.area.y + bottom);
        // 부호 번호는 그 문단의 진짜 개체와 겹치지 않는 것이면 된다.
        let band = PlacementCandidate::from_common(*para, usize::MAX - index, &band, columns.clone(), rows);
        let _ = list.insert_with_storage(PlacedObject::from_candidate(&band, 0, None), &crate::storage::Unbounded);
    }
    list
}

/// 행 높이 = 다음 행의 위끝 − 제 위끝 − 칸 간격, 마지막 행은 거기서 끝나는 칸(병합이면 주인)의 아래끝까지.
pub(crate) fn row_heights(piece: &TablePiece, spacing: Hu) -> Vec<Hu> {
    (0..piece.rows.len())
        .map(|row| match piece.rows.get(row + 1) {
            Some(next) => next.y - piece.rows[row].y - spacing,
            None => piece
                .slots
                .iter()
                .filter(|slot| slot.owned())
                .map(|slot| slot.y + slot.h - piece.rows[row].y)
                .max()
                .unwrap_or(0),
        })
        .collect()
}
