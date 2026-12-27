//! 표 캡션 — 조판이 캡션 높이를 재며 지은 문단 목록(`NestedTable::caption_list`)을 그대로 그린다. 줄도 높이도 다시 재지 않는다.
//!
//! 한/글은 캡션을 칸과 같은 문단 목록으로 조판하고, 목록 상자 안의 세로 정렬도 칸과 같은 방식으로 정한다.
use super::super::*;
use super::cell::RecordCellScope;
use super::list::{PaintList, CAPTION_CELL};
use super::{note, PieceAt, PieceHost};
use crate::model::shape::{Caption, CaptionVertAlign};
use crate::model::table::{Table, VerticalAlign};
use crate::model::Padding;
use crate::renderer::composer::caption_float_common;
use crate::renderer::layout::picture_footnote::clip_caption_content;
use crate::renderer::layout::table_layout::cell_piece_shift::piece_shift_hu;
use crate::renderer::list_layout::{Hu, ListPiece};

/// 캡션을 그릴 자리, 표 틀의 왼쪽 위 기준(HU).
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct CaptionPlace {
    pub x: Hu,
    /// 캡션 상자의 위끝(세로 정렬 앞).
    pub y: Hu,
    /// 틀 폭과 상자 높이. 옆 캡션의 상자 높이는 표 조각의 높이다.
    pub w: Hu,
    pub h: Hu,
    /// 줄을 채운 폭 — 틀 폭을 4HU 로 내린 값.
    pub column: Hu,
}

/// 기록의 캡션 상자 → 그릴 자리. 상자의 가로는 늘 표 폭이다. '여백 포함' 위·아래 캡션은 바깥 여백까지 넓고 그만큼 왼쪽에서 시작한다(한/글 2022
/// `tacobj2-caption-width`: 표 30,000 + 여백 3,000씩 → 줄 폭 36,000, 왼쪽 끝 = 표 − 3,000).
pub(super) fn caption_place(table: &Table, caption: &Caption, at: &PieceAt<'_>, piece_w: Hu) -> Option<CaptionPlace> {
    let [x, y, _, h] = at.caption?;
    let margins = Padding {
        left: table.outer_margin_left,
        right: table.outer_margin_right,
        top: table.outer_margin_top,
        bottom: table.outer_margin_bottom,
    };
    let wide = caption.include_margin && !beside(caption);
    let left = if wide { Hu::from(margins.left).max(0) } else { 0 };
    let object = piece_w.max(0) as u32;
    Some(CaptionPlace {
        x: x - at.frame.0 - left,
        y: y - at.frame.1,
        w: caption.frame_width_hu(object, &margins) as Hu,
        h,
        column: caption.line_width_hu(object, &margins) as Hu,
    })
}
fn beside(caption: &Caption) -> bool {
    matches!(caption.direction, CaptionDirection::Left | CaptionDirection::Right)
}

/// 캡션 상자 안에서 글이 내려가는 거리. 위·아래 캡션은 상자 높이가 곧 글 높이라 늘 0 이고, 표보다 긴 옆 캡션도 위에서 시작한다.
pub(super) fn caption_shift(caption: &Caption, h: Hu, used: Hu) -> Hu {
    let align = match caption.vert_align {
        CaptionVertAlign::Top => VerticalAlign::Top,
        CaptionVertAlign::Center => VerticalAlign::Center,
        CaptionVertAlign::Bottom => VerticalAlign::Bottom,
    };
    piece_shift_hu(align, h, used)
}

/// 캡션의 떠 있는 개체를 모두 기록으로 그릴 수 있는가 — 지금은 표뿐이다. 본문이 놓는 개체는 목록의 기록에 아예 없으므로 모델에서 센다.
fn holds_every_float(caption: &Caption, list: &ListPiece) -> bool {
    let controls = caption.paragraphs.iter().flat_map(|p| &p.controls);
    let floats = controls.filter(|control| caption_float_common(control).is_some()).count();
    let made = list.objects.iter().filter(|object| !object.inline && object.table.is_some()).count();
    made == floats && list.objects.iter().all(|object| object.inline || object.table.is_some())
}

impl LayoutEngine {
    /// 표 조각 `size`(폭, 높이)의 캡션을 `parent`(표 마디의 부모)에 그린다. `origin` = 표 틀 왼쪽 위(쪽 px). 이 조각이 그리는 캡션이 없으면 아무
    /// 일도 하지 않는다.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn paint_caption(
        &self,
        tree: &mut PageLayoutContext,
        parent: &mut RenderNode,
        table: &Table,
        at: &PieceAt<'_>,
        size: (Hu, Hu),
        origin: (f64, f64),
        host: &PieceHost<'_>,
    ) {
        let Some(caption) = table.caption.as_ref().filter(|c| !c.paragraphs.is_empty()) else { return };
        let Some(place) = caption_place(table, caption, at, size.0) else { return };
        let styles = &*self.list_styles(host.styles);
        // 캡션 문단의 번호는 본문의 것이 아니다. 앞 칸·본문 문단의 상태도 캡션 글줄에 새지 않게 한다.
        let _body = self.leave_body_tables();
        let _state = RecordCellScope::enter(self);
        let px = |hu: Hu| hwpunit_to_px(hu, self.dpi);
        let (x, y) = (origin.0 + px(place.x), origin.1 + px(place.y));
        let bounds = BoundingBox::new(origin.0, origin.1, px(size.0), px(size.1));
        // 옆에 따로 그려 마지막에 옮긴다 — 문단 배경의 자리·각주 번호·자르기가 단의 다른 마디를 건드리지 않는다.
        let mut own = RenderNode::new(0, RenderNodeType::Column(0), bounds);
        match at.list.filter(|list| holds_every_float(caption, list)) {
            Some(list) => {
                let top = y + px(caption_shift(caption, place.h, list.used));
                // [hwpx-cowork] 2026-12-24 위 캡션은 표 위끝에서, 아래 캡션은 제 상자 아래끝에서, 옆 캡션은 표 아래끝에서 문단 상자가 잘린다(한/글 2022 그림).
                let floor = match caption.direction {
                    CaptionDirection::Top => bounds.y,
                    CaptionDirection::Bottom => y + px(place.h),
                    _ => bounds.y + bounds.height,
                };
                self.paint_caption_list(tree, &mut own, caption, list, (x, top), floor, place.column, styles, host);
                clip_caption_content(&mut own.children, caption.direction, bounds, x, px(place.w), top);
            }
            // 줄 층이 못 지은 캡션과 떠 있는 그림·도형이 든 캡션. 상자의 자리는 기록의 것이고 글줄과 개체는 옛 그리기가 짓는다.
            None => {
                note("caption");
                let top = if beside(caption) {
                    let used = self.calculate_caption_height(&table.caption, styles) * crate::renderer::HWPUNIT_PER_INCH / self.dpi;
                    y + px(caption_shift(caption, place.h, used.round() as Hu))
                } else {
                    y
                };
                self.layout_table_caption_clipped(
                    tree,
                    &mut own,
                    caption,
                    styles,
                    &LayoutRect::default(),
                    x,
                    px(place.w),
                    top,
                    &mut AutoNumberCounter::new(),
                    host.bins,
                    Some(self.cell_context(host, CAPTION_CELL, 0, 0)),
                    caption_owner(host),
                    bounds,
                );
            }
        }
        parent.children.append(&mut own.children);
    }

    #[allow(clippy::too_many_arguments)]
    fn paint_caption_list(
        &self,
        tree: &mut PageLayoutContext,
        node: &mut RenderNode,
        caption: &Caption,
        list: &ListPiece,
        content: (f64, f64),
        floor: f64,
        column: Hu,
        styles: &ResolvedStyleSet,
        host: &PieceHost<'_>,
    ) {
        let own = PaintList {
            paragraphs: &caption.paragraphs,
            list,
            content,
            column,
            squeeze: false,
            cell: CAPTION_CELL,
            text_direction: 0,
            owner: caption_owner(host),
            floor: Some(floor),
            // 캡션 문단은 번호 계수기에 들지 않는다(`assign_numbering_markers`) — 여기서 세면 뒤 본문의 번호가 밀린다. 조판도 폭을 안 주었다.
            counts: false,
        };
        self.paint_list(tree, node, &own, styles, host);
    }
}

/// 캡션 줄에 적는 주인 표. 문단 차례는 줄마다 채운다.
fn caption_owner(host: &PieceHost<'_>) -> Option<CaptionOwner> {
    // [hwpx-cowork] 2026-12-26 글상자 안 표의 캡션은 그 글상자를 주인으로 적는다(옛 글상자 그리기의 약속).
    if let Some(boxed) = host.boxed {
        return CaptionOwner::new(Some(host.section), Some(boxed.owner.0), Some(boxed.owner.1), CaptionControlKind::Table);
    }
    CaptionOwner::new(Some(host.section), host.at.map(|at| at.0), host.at.map(|at| at.1), CaptionControlKind::Table)
}
