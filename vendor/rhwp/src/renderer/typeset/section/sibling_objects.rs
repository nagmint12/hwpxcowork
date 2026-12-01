//! [hwpx-cowork] 한/글 2022 96dpi 실측. 한 줄의 같은 본문 앵커에서 뒤 개체의
//! 본문 제한이 켜져 있고 양쪽 모두 겹침 불허일 때 겹친 외곽을 아래로 보낸다.
//! controls 순서는 조판 순서이고 zOrder는 잉크를 그리는 순서다.
use crate::model::control::Control;
use crate::model::paragraph::{ColumnBreakType, Paragraph};
use crate::model::shape::{HorzAlign, HorzRelTo, SizeCriterion, VertAlign};
use crate::renderer::float_placement::{
    is_para_topbottom_float, ParagraphFloatFlow, ParagraphFloatPlacement,
};
use crate::renderer::height_measurer::MeasuredTable;
use crate::renderer::layout::picture_flow_frame_size_hu;
use crate::renderer::pagination::PageItem;
use crate::renderer::{hwpunit_to_px, px_to_hwpunit};
use crate::renderer::style_resolver::ResolvedStyleSet;
use crate::renderer::typeset::TypesetState;
use crate::storage::Storage;

struct Occupied {
    control: usize,
    left: i64,
    right: i64,
    top: i64,
    bottom: i64,
    table_top_inset: i64,
    allows_overlap: bool,
    flow_with_text: bool,
}

/// 앞에서 확정한 외곽은 위에서 아래 순이다. 변을 공유하는 두 상자는 겹치지 않는다.
fn clear_top<'a>(mut top: i64, height: i64, obstacles: impl Iterator<Item = &'a Occupied>) -> i64 {
    for other in obstacles {
        if other.top >= top + height {
            break;
        }
        if top < other.bottom {
            top = other.bottom;
        }
    }
    top
}

#[allow(clippy::too_many_arguments)]
pub(super) fn resolve<S: Storage>(
    st: &mut TypesetState,
    index: usize,
    paragraphs: &[Paragraph],
    styles: &ResolvedStyleSet,
    tables: &[MeasuredTable],
    origin: (usize, u16, f64),
    prior_ladder_floor: f64,
    dpi: f64,
    storage: &S,
) -> Result<(), S::Error> {
    let para = &paragraphs[index];
    // [hwpx-cowork] 2026-11-26 R4P2: 줄 짓기 계획이 확정한 빈 앵커 문단(`supports_topbottom_float_host` — 개체 둘 이상)은
    // 쪽 배치 목록의 겹침 피하기(겹침 피하기 `push_below_earlier`)가 개체를 놓았고 앵커 줄은 목록 전체를 피해 놓였다 —
    // 같은 앵커 쌓기를 여기서 다시 하지 않는다(겹침 피하기 경로 모으기).
    if st.inline_flow_plans.contains_key(&index) {
        return Ok(());
    }
    let [line] = para.line_segs.as_slice() else {
        return Ok(());
    };
    if para.controls.len() < 2
        || !para.text.is_empty()
        || line.line_height <= 0
        || st.col_count != 1
        || !st.profile.hwpx_container()
        || (st.pages.len(), st.current_column) != (origin.0, origin.1)
    {
        return Ok(());
    }
    let Some(style) = styles.para_styles.get(para.para_shape_id as usize) else {
        return Ok(());
    };
    // 문단 고유 간격은 별도 글줄 좌표계를 갖는다. 여기서는 단 안의 같은 원점만 수용한다.
    if style.spacing_before != 0.0 || style.spacing_after != 0.0 {
        return Ok(());
    }
    let column_width = i64::from(st.host_wrap_column_width_hu());
    let para_margin_left = i64::from(px_to_hwpunit(style.margin_left.max(0.0), dpi));
    let to_column = |offset: i64| origin.2 + offset as f64 * dpi / 7200.0;
    let available = st.available_height();
    let mut occupied: Vec<Occupied> = Vec::new();
    let mut deferred: Vec<(usize, ParagraphFloatPlacement)> = Vec::new();
    for (ci, ctrl) in para.controls.iter().enumerate() {
        let (common, width, height, left, right, top, bottom, is_table) = match ctrl {
            Control::Picture(p) if p.caption.is_none() => {
                let (w, h) = picture_flow_frame_size_hu(p);
                let m = &p.common.margin;
                (&p.common, w, h, m.left, m.right, m.top, m.bottom, false)
            }
            Control::Table(t) if t.caption.is_none() => {
                let Some(mt) = tables
                    .iter()
                    .find(|m| m.para_index == index && m.control_index == ci)
                else {
                    return Ok(());
                };
                if mt.unwrapped_table_depth != 0 {
                    return Ok(());
                }
                (
                    &t.common,
                    t.flow_width_hu_with_storage(storage)? as i32,
                    px_to_hwpunit(mt.total_height, dpi),
                    t.outer_margin_left,
                    t.outer_margin_right,
                    t.outer_margin_top,
                    t.outer_margin_bottom,
                    true,
                )
            }
            _ => return Ok(()),
        };
        if !is_para_topbottom_float(common)
            || common.layout_vert_align() != VertAlign::Top
            || !matches!(common.horz_rel_to, HorzRelTo::Column | HorzRelTo::Para)
            || common.horz_align != HorzAlign::Left
            || common.width_criterion != SizeCriterion::Absolute
            || common.height_criterion != SizeCriterion::Absolute
            || width <= 0
            || height <= 0
            || [left, right, top, bottom].iter().any(|&m| m < 0)
        {
            return Ok(());
        }
        // [hwpx-cowork] 2026-11-25: 문단 기준 가로(PARA)도 같은 앵커 쌓기에 넣는다 — 원점만 문단 왼쪽 여백만큼 옮긴다
        // (같은 문단의 개체끼리는 같은 이동이라 가로 겹침 판정은 그대로). 한/글 2022 tables17(PARA, 겹침 허용 표·그림
        // 6000 겹침): 처음 입력·재저장 입력 모두 둘 다 앵커 문단 위, 다음 문단 9960 — 재저장 입력(저장 줄 7980)에서
        // 엔진이 그림을 표 아래로 쌓아 겹침을 잃던 것.겹침 피하기는 가로 기준을 가리지 않는다.
        let para_origin = if common.horz_rel_to == HorzRelTo::Para { para_margin_left } else { 0 };
        let x = para_origin + i64::from(common.horizontal_offset as i32);
        let y = i64::from(common.vertical_offset as i32);
        let end_x = x + i64::from(width) + i64::from(left) + i64::from(right);
        let outer_height = i64::from(height) + i64::from(top) + i64::from(bottom);
        if x < 0 || y < 0 || end_x > column_width {
            return Ok(());
        }
        // [hwpx-cowork] (한/글 2022 floats 실측): 내려가는 쪽은 본문 제한 개체이고,
        // 면제는 '앞 개체도 본문 제한이고 겹침 허용이 둘 중 하나'일 때뿐이다 — 앞 개체가 본문 제한이 아니면
        // 둘 다 겹침 허용이어도 민다(fl-same-prev-free: B 9980), 앞 개체만 겹침 허용이면 면제(fl-same-one-overlap: 1980).
        // 종전은 '둘 다 겹침 불허'일 때만 밀었다.
        let placed_top = if common.flow_with_text {
            clear_top(
                y,
                outer_height,
                occupied.iter().filter(|b| {
                    // [hwpx-cowork]. MS_WORD 그림 높이 8000HU는 한쪽만 허용하면 둘째를 8000HU 민다.
                    let allowed = if styles.flow_options.require_both_overlap {
                        b.allows_overlap && common.allow_overlap
                    } else {
                        b.allows_overlap || common.allow_overlap
                    };
                    !(b.flow_with_text && allowed)
                        && x < b.right
                        && b.left < end_x
                }),
            )
        } else {
            y
        };
        if to_column(placed_top + outer_height) > available {
            // [hwpx-cowork] (한/글 2022 floats 실측): 겹침 피하기로 내린 본문 제한
            // 그림이 쪽에 안 들어가면 그 그림만 다음 쪽 맨 위로 간다 — 세로 오프셋은 버리고(fl-push-overflow-offset:
            // 2쪽 0), 앵커와 개체 붙들기 + 자리차지면 쓴다(fl-push-overflow-hold: 2쪽 3000). 앵커 줄은 이 쪽에 남는다
            // (59500, 뒤 글 61480). 밀리지 않고 넘치는 개체는 종전 경로가 맡는다.
            if placed_top > y && !is_table && common.flow_with_text {
                let offset_px = hwpunit_to_px(common.vertical_offset as i32, dpi);
                let keeps_offset = common.prevent_page_break != 0;
                let height_px = hwpunit_to_px(outer_height as i32, dpi);
                let next_flow_y = if keeps_offset { offset_px } else { 0.0 } + height_px;
                storage.push(
                    &mut deferred,
                    (
                        ci,
                        ParagraphFloatPlacement {
                            flow: ParagraphFloatFlow::StoredPicture { next_flow_y },
                            anchor_y: if keeps_offset { 0.0 } else { -offset_px },
                            stored_host_origin: None,
                            stored_successor_line_origin: None,
                            table_left: None,
                            table_top: 0.0,
                            occupied_bottom: next_flow_y,
                        },
                    ),
                )?;
                continue;
            }
            // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — object.sibling.overflow_owner
            st.trace_fallback(index, "object.sibling.overflow_owner");
            return Ok(());
        }
        let at = occupied.partition_point(|b| b.top <= placed_top);
        storage.push(
            &mut occupied,
            Occupied {
                control: ci,
                left: x,
                right: end_x,
                top: placed_top,
                bottom: placed_top + outer_height,
                table_top_inset: if is_table { i64::from(top) } else { 0 },
                allows_overlap: common.allow_overlap,
                flow_with_text: common.flow_with_text,
            },
        )?;
        occupied[at..].rotate_right(1);
    }
    // 분할되거나 이월 대기인 개체는 해당 조각을 소유한 기존 페이지 경로에서 확정한다.
    let count = st
        .current_items
        .iter()
        .rev()
        .take_while(|item| match item {
            PageItem::Shape { para_index, .. }
            | PageItem::Table { para_index, .. }
            | PageItem::FullParagraph { para_index } => *para_index == index,
            _ => false,
        })
        .filter(|item| matches!(item, PageItem::Shape { .. } | PageItem::Table { .. }))
        .count();
    if count != occupied.len() + deferred.len() {
        // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — object.sibling.fragment_or_deferred_owner
        st.trace_fallback(index, "object.sibling.fragment_or_deferred_owner");
        return Ok(());
    }
    let height = i64::from(line.line_height);
    let host_top = clear_top(0, height, occupied.iter());
    let after_host = host_top + height + i64::from(line.line_spacing);
    let next = paragraphs.get(index + 1);
    let next_top = match next {
        Some(p)
            if !p.controls.is_empty()
                || p.line_segs.is_empty()
                || p.column_type != ColumnBreakType::None =>
        {
            return Ok(())
        }
        Some(p) => {
            let next_style = styles.para_styles.get(p.para_shape_id as usize);
            if next_style.is_none_or(|s| s.spacing_before != 0.0) {
                return Ok(());
            }
            clear_top(
                after_host,
                i64::from(p.line_segs[0].line_height),
                occupied.iter(),
            )
        }
        None => after_host,
    };
    let bottom = occupied.iter().map(|b| b.bottom).max().unwrap_or(0);
    if next_top < bottom
        && (paragraphs.len() > index + 2 || next.is_some_and(|p| p.line_segs.len() > 1))
    {
        // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — line.sibling.multiline_wrap_owner
        st.trace_fallback(index, "line.sibling.multiline_wrap_owner");
        return Ok(()); // 뒤의 여러 글줄까지 이어지는 배제 영역은 원래 단 흐름이 소유한다.
    }
    if to_column(next_top) > available {
        return Ok(());
    }
    // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — object.sibling.local_overlap
    st.trace_fallback(index, "object.sibling.local_overlap");
    let next_flow_y = to_column(next_top);
    // [hwpx-cowork] 끝난 띠는 뒤 문단에서 다시 소비하지 않는다. 다음 글줄보다 아래로
    // 연장되는 사각형만 남긴다(한/글 2022, table-cell-width와 raised-first).
    st.replace_sibling_flow_bands(
        index,
        prior_ladder_floor,
        next_flow_y,
        occupied.iter()
            .filter(|b| b.bottom > next_top)
            .map(|b| (to_column(b.top), to_column(b.bottom))),
        storage,
    )?;
    for (control_index, placement) in deferred {
        if st.remove_shape_item(index, control_index) {
            st.defer_stored_frame(crate::renderer::typeset::DeferredStoredFrameControl {
                following_body_para_index: None,
                kind: crate::renderer::typeset::DeferredStoredFrameKind::Picture,
                para_index: index,
                control_index,
                placement,
            });
        }
    }
    for b in occupied {
        st.record_paragraph_float_placement_with_storage(
            (index, b.control),
            ParagraphFloatPlacement {
                flow: ParagraphFloatFlow::SiblingObjects { next_flow_y },
                anchor_y: origin.2,
                stored_host_origin: Some(to_column(host_top)),
                stored_successor_line_origin: Some(next_flow_y),
                table_left: None,
                table_top: to_column(b.top + b.table_top_inset),
                occupied_bottom: to_column(b.bottom),
            },
            storage,
        )?;
    }
    st.align_flow_to(next_flow_y);
    Ok(())
}
