//! [hwpx-cowork] 2026-11-25 R4B2: 호환 구역 옵션(applyExtendHeaderFooterEachSection — MS_WORD 묶음)의
//! 머리말·꼬리말 늘림. 한/글 2022 와 같은 결과를 낸다:
//!
//!
//!   머리말 칸(쪽 단위 머리말이 아님) 목록의 내용 높이(목록 줄의 아래끝 최댓값 + 줄 간격)에서 머리말
//!   여백을 뺀 값이 0 보다 크면, 본문 높이 × 568/1000 을 넘지 않게 잘라 본문 위끝을 그만큼 내리고 본문 높이를 줄인다.
//!   꼬리말도 같은 차례(줄어든 본문 높이로 자름)로 본문 아래끝을 올린다. 값은 홀짝 쪽마다 따로 둔다.
//!   
//! - 머리말 고르기도 같은 옵션으로 구역 단위 머리말을 쓴다 — 머리말 조판 부호가 구역 뒤쪽에
//!   있어도 그 구역 첫 쪽부터 머리말이 그려지고 본문을 민다(한/글 2022 쪽 그림 compatlimitw 1쪽).
//!
//! 실측: `tests/fixtures/layout/probe_objects_compatlimitw_hangul.json`(MS_WORD, 머리말·꼬리말 = 자리차지 그림 7000 + 글 줄,
//! 여백 4252) — 모든 46쪽 본문 원점 9920 + 6711, 쪽마다 본문 아래도 6711 위로(쪽 수 46, HWP201X 같은 문서 30쪽).
use crate::model::control::Control;
use crate::model::page::{PageAreas, PageDef};
use crate::model::paragraph::{LineSeg, Paragraph};
use crate::model::shape::{CommonObjAttr, TextWrap, VertRelTo};
use crate::renderer::page_layout::HeaderFooterExtension;
use crate::model::header_footer::HeaderFooterApply;
use crate::renderer::pagination::{ActiveHeaderFooter, HeaderFooterRef};
use crate::renderer::style_resolver::ResolvedStyleSet;

///
const LIMIT_PER_MILLE: i64 = 568;

/// 구역 머리말·꼬리말이 홀짝 쪽마다 본문을 미는 높이. 호환 비트가 꺼져 있으면 0.
pub(crate) fn section_extension(
    paragraphs: &[Paragraph],
    entries: &[(usize, HeaderFooterRef, bool, HeaderFooterApply)],
    styles: &ResolvedStyleSet,
    page_def: &PageDef,
    dpi: f64,
) -> HeaderFooterExtension {
    let mut out = HeaderFooterExtension::default();
    if !styles.flow_options.extend_header_footer {
        return out;
    }
    // 구역 단위 머리말: 구역 안 모든 머리말·꼬리말 조판 부호를 문서 차례로 모은다(같은 종류는 뒤의 것).
    let mut section = ActiveHeaderFooter::default();
    section.accumulate(entries, usize::MAX);
    for parity in 0..2 {
        let page_number = if parity == 1 { 1 } else { 2 };
        let areas = PageAreas::from_page_def_for_page(page_def, page_number);
        let width_hu = areas.header_area.width().max(0);
        let body_hu = areas.body_area.height().max(0) as i64;
        let (header, footer) = section.active(page_number);
        let extent = |reference: Option<HeaderFooterRef>, header: bool| -> Option<i32> {
            let reference = reference?;
            let control =
                crate::renderer::pagination::resolve_header_footer_control(paragraphs, &reference)?;
            match (control, header) {
                (Control::Header(h), true) => Some(list_extent_hu(&h.paragraphs, styles, width_hu, dpi)),
                (Control::Footer(f), false) => Some(list_extent_hu(&f.paragraphs, styles, width_hu, dpi)),
                _ => None,
            }
        };
        let push = |content: Option<i32>, area: u32, body: i64| -> i32 {
            let Some(content) = content else { return 0 };
            let over = content.max(0) - area as i32;
            if over <= 0 {
                return 0;
            }
            over.min(mul_div_round(body, LIMIT_PER_MILLE, 1000) as i32)
        };
        let top = push(extent(header, true), page_def.margin_header, body_hu);
        let bottom = push(extent(footer, false), page_def.margin_footer, body_hu - top as i64);
        out.header_hu[parity] = top;
        out.footer_hu[parity] = bottom;
    }
    out
}

fn mul_div_round(value: i64, num: i64, den: i64) -> i64 {
    let product = value * num;
    if product >= 0 {
        (product + den / 2) / den
    } else {
        (product - den / 2) / den
    }
}

/// 머리말·꼬리말 목록의 내용 높이(HU) — 글 밴드 높이(목록 줄의 아래끝 최댓값 + 줄 간격).
/// 줄은 저장 줄 또는 본문과 같은 줄 나눔(`reflow_line_segs`)으로 얻고, 자리차지(위아래) 문단 기준 개체가 첫 줄과
/// 겹치면 그 줄부터 개체 아래로 내린다 — 본문 줄과 같은 자리차지 규칙(빈 앵커 줄 특례 포함).
pub(crate) fn list_extent_hu(
    paras: &[Paragraph],
    styles: &ResolvedStyleSet,
    width_hu: i32,
    dpi: f64,
) -> i32 {
    let width_px = crate::renderer::hwpunit_to_px(width_hu, dpi);
    let mut y = 0_i32;
    for para in paras {
        let style = styles.para_styles.get(para.para_shape_id as usize);
        let before = style.map_or(0, |s| crate::renderer::px_to_hwpunit(s.spacing_before, dpi));
        let after = style.map_or(0, |s| crate::renderer::px_to_hwpunit(s.spacing_after, dpi));
        let reflowed;
        let segs: &[LineSeg] = if para.line_segs.is_empty() {
            let mut copy = para.clone();
            let paragraph_box = crate::renderer::layout_frame::ParagraphBox::content_for_style(
                width_px, style, dpi,
            );
            crate::renderer::composer::reflow_line_segs(&mut copy, paragraph_box, styles, dpi);
            reflowed = copy.line_segs;
            &reflowed
        } else {
            &para.line_segs
        };
        let (Some(first), Some(last)) = (segs.first(), segs.last()) else {
            continue;
        };
        let top = y + before;
        let shift = host_line_shift_hu(para, first.line_height, styles);
        let end = (last.vertical_pos - first.vertical_pos) + last.line_height + last.line_spacing;
        y = top + shift + end.max(0) + after;
    }
    y
}

/// 문단 첫 줄이 자리차지 개체 띠 아래로 내려가는 높이(HU, 문단 위 기준) — 본문 줄과 같은 자리차지 규칙.
/// 문단 기준·본문과 함께 움직이는 위아래 자리차지 개체의 차지 상자(바깥 여백 포함)가 첫 줄과 겹치면 줄은 그
/// 아래끝에서 시작한다. 빈 앵커 줄 특례는 줄 조각 한 판정(`line_pieces::empty_anchor_line_stays`)을 쓴다:
/// 참이면 줄을 내리지 않는다(머리말·꼬리말 목록은 표 칸이 아니므로 호환 doNotAdjustEmptyAnchorLine 이 꺼져 있을 때만).
pub(crate) fn host_line_shift_hu(
    para: &Paragraph,
    first_line_height: i32,
    styles: &ResolvedStyleSet,
) -> i32 {
    // [hwpx-cowork] 2026-11-27 줄 조각: 줄을 막는 첫 개체(컨트롤 차례)를 빈 앵커 판정에 준다. 종전 사본(개체 수 == 1·글자 없음·
    // 호환 비트)은 문단머리·겹침 허용·다른 부호를 보지 않아 지웠다.
    let hits: Vec<(usize, i32)> = para
        .controls
        .iter()
        .enumerate()
        .filter_map(|(index, control)| object_band_hu(control).map(|band| (index, band)))
        .filter(|(_, (top, _))| *top < first_line_height.max(1))
        .map(|(index, (_, bottom))| (index, bottom))
        .collect();
    let Some(bottom) = hits.iter().map(|(_, bottom)| *bottom).max() else {
        return 0;
    };
    let blocking = hits.first().map(|(index, _)| *index);
    if crate::renderer::line_pieces::empty_anchor_line_stays(
        para,
        blocking,
        styles,
        crate::renderer::line_pieces::AnchorList::Other,
    ) {
        0
    } else {
        bottom.max(0)
    }
}

/// 위아래 자리차지·문단 기준·본문과 함께 개체의 차지 상자 (위끝, 아래끝) — 문단 위 기준 HU.
fn object_band_hu(control: &Control) -> Option<(i32, i32)> {
    let (common, top_margin, bottom_margin): (&CommonObjAttr, i32, i32) = match control {
        Control::Picture(p) => (&p.common, i32::from(p.common.margin.top), i32::from(p.common.margin.bottom)),
        Control::Shape(s) => {
            let c = s.common();
            (c, i32::from(c.margin.top), i32::from(c.margin.bottom))
        }
        Control::Table(t) => (&t.common, i32::from(t.outer_margin_top), i32::from(t.outer_margin_bottom)),
        _ => return None,
    };
    if common.treat_as_char
        || common.text_wrap != TextWrap::TopAndBottom
        || common.vert_rel_to != VertRelTo::Para
        || !common.flow_with_text
    {
        return None;
    }
    let y = common.vertical_offset as i32;
    Some((y - top_margin.max(0), y + common.height as i32 + bottom_margin.max(0)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limit_rounds_like_mul_div() {
        // 본문 65764 × 568 / 1000 = 37353.952 → 37354
        assert_eq!(mul_div_round(65764, LIMIT_PER_MILLE, 1000), 37354);
        assert_eq!(mul_div_round(0, LIMIT_PER_MILLE, 1000), 0);
    }
}
