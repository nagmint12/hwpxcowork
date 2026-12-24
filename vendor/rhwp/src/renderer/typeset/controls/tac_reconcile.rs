//! TAC 표 문단의 배치 후 높이 상한과 저장 사다리 보정 조회.
//! 양의 후행 간격은 실제 배치와 공유한다. 진단 callback 외에는 외부 효과를 갖지 않는다.
use super::super::paragraph::metrics::FormattedParagraph;
use super::tac_flow::TacFlowQuery;
use crate::model::{
    control::Control, paragraph::Paragraph, provenance::LayoutCompatibilityProfile,
};
use crate::renderer::{
    float_placement::InlineBoxPlacement, height_measurer::MeasuredTable, hwpunit_to_px,
};
use std::collections::HashMap;

pub(in crate::renderer::typeset) struct TacHeightPage<'a> {
    pub profile: LayoutCompatibilityProfile,
    pub current_height: f64,
    pub vpos_page_base: Option<i32>,
    pub vpos_col_anchor: f64,
    pub inline_placements: &'a HashMap<(usize, usize), InlineBoxPlacement>,
    pub inline_box_flow_bottom: f64,
}
pub(super) struct TacHeightCap {
    pub tac_seg_total: f64,
    pub cap: f64,
    pub stored_step_px: Option<f64>,
    pub ladder_total: f64,
    pub ladder_omits_spacing: bool,
}

/// A source frame with a text prefix and a terminal table owns every row,
/// including the prefix's closing spacing. A table-only cap must not reclaim
/// rows already admitted by the paragraph formatter and emitted by paint.
fn complete_stored_prefix_advance(
    para_idx: usize,
    para: &Paragraph,
    next: &Paragraph,
    fmt: &FormattedParagraph,
    styles: &crate::renderer::style_resolver::ResolvedStyleSet,
    measured_tables: &[MeasuredTable],
    dpi: f64,
) -> Option<f64> {
    use crate::model::paragraph::LineSeg;
    if para.stored_text_partition_is_dirty()
        || para.cell_format_vpos_dirty
        || next.stored_text_partition_is_dirty()
        || next.cell_format_vpos_dirty
        || para.line_segs.len() < 2
        || fmt.line_count() != para.line_segs.len()
        || !para.controls.iter().all(|control| {
            matches!(control, Control::Table(_))
                || crate::renderer::composer::control_is_width_neutral_marker(control)
        })
    {
        return None;
    }
    let mut tables = para.controls.iter().enumerate().filter_map(|(i, c)| {
        if let Control::Table(t) = c {
            Some((i, t))
        } else {
            None
        }
    });
    let (control, table) = tables.next()?;
    if tables.next().is_some()
        || !table.common.treat_as_char
        || table.caption.is_some()
        || table.cells.iter().any(|cell| cell.dirty_flag)
        || crate::renderer::composer::control_slot_line_index(para, control)? + 1
            != para.line_segs.len()
    {
        return None;
    }
    let measured = measured_tables
        .iter()
        .find(|m| m.para_index == para_idx && m.control_index == control)?;
    if (measured.total_height - hwpunit_to_px(table.seat_height() as i32, dpi)).abs() > dpi / 7200.0
    {
        return None;
    }
    for (index, line) in para.line_segs.iter().enumerate() {
        if line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
            || line.line_height <= 0
            || line.line_spacing < 0
            || (fmt.line_heights[index] - hwpunit_to_px(line.line_height, dpi)).abs() > dpi / 7200.0
            || (fmt.line_spacings[index] - hwpunit_to_px(line.line_spacing, dpi)).abs()
                > dpi / 7200.0
        {
            return None;
        }
    }
    for pair in para.line_segs.windows(2) {
        if pair[0]
            .vertical_pos
            .checked_add(pair[0].line_height)?
            .checked_add(pair[0].line_spacing)?
            != pair[1].vertical_pos
        {
            return None;
        }
    }
    let first = para.line_segs.first()?;
    let last = para.line_segs.last()?;
    let outer_height = i64::from(table.seat_height())
        + i64::from(table.outer_margin_top)
        + i64::from(table.outer_margin_bottom);
    if i64::from(last.line_height) != outer_height || i64::from(last.text_height) != outer_height {
        return None;
    }
    let successor = next.line_segs.first()?;
    let after = styles
        .para_styles
        .get(para.para_shape_id as usize)?
        .spacing_after;
    let before = styles
        .para_styles
        .get(next.para_shape_id as usize)?
        .spacing_before;
    if successor.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        || last
            .vertical_pos
            .checked_add(last.line_height)?
            .checked_add(last.line_spacing)?
            .checked_add(crate::renderer::px_to_hwpunit(after + before, dpi))?
            != successor.vertical_pos
    {
        return None;
    }
    Some(
        hwpunit_to_px(
            last.vertical_pos
                .checked_add(last.line_height)?
                .checked_add(last.line_spacing)?
                .checked_sub(first.vertical_pos)?,
            dpi,
        ) + after,
    )
}

#[allow(clippy::too_many_arguments)]
pub(super) fn measure(
    para_idx: usize,
    para: &Paragraph,
    next_para: Option<&Paragraph>,
    fmt: &FormattedParagraph,
    styles: &crate::renderer::style_resolver::ResolvedStyleSet,
    measured_tables: &[MeasuredTable],
    tac_count: usize,
    height_before: f64,
    profile: LayoutCompatibilityProfile,
    flow: &TacFlowQuery<'_>,
    mut trace_sibling: impl FnMut(usize, usize, f64, f64),
) -> TacHeightCap {
    let dpi = flow.dpi();
    // 분할 예산에는 TAC 표의 물리 점유분을 센다. 다음 저장 줄의 배치 원점은
    // layout에서 따로 맞추며, 그 간격 전량을 분할 예산에 또 더하지 않는다.
    let mut tac_seg_total = 0.0;
    let mut tac_idx = 0;
    // TAC 개체가 소유한 줄. 나머지 줄은 같은 문단의 글줄이다.
    let mut tac_owned_lines = Vec::new();
    // 표마다 위 합에 넣은 줄 뒤 간격(제어 차례, px) — 아래 합성 줄 경로가 뒤 글줄이 있을 때 전량으로 바꾼다.
    let mut table_trailing: Vec<(usize, f64)> = Vec::new();
    // [hwpx-cowork] 2026-12-22 ups093b: 저장 줄이 문단 안에서 되감긴다(앞 줄은 떠난 쪽, 표 줄은 새 쪽 맨 위).
    let turns_page_inside = !crate::renderer::para_has_no_stored_line_segs(para)
        && para.line_segs.windows(2).any(|pair| {
            !crate::renderer::typeset::is_synthetic_line_seg(&pair[1])
                && pair[1].vertical_pos < pair[0].vertical_pos
        });
    for (ci, c) in para.controls.iter().enumerate() {
        if let Control::Table(t) = c {
            if flow.is_effective_tac_table(para, t, fmt) {
                let composed_rows = crate::renderer::para_has_composed_object_rows(para);
                // [hwpx-cowork] 2026-12-19 저장 줄이 없는 문단(rhwp 가 지은 줄)도 표가 든 줄을 제어 위치로 찾는다 — 표 앞에 글 줄이 있으면
                // 표 차례(`tac_idx`)는 줄 번호가 아니다(말뭉치 18-2 p1133: 줄 0 = 글, 줄 1 = 표 — 종전에는 글 줄 높이로 표 줄을 셌다).
                let seg_index = if composed_rows
                    || crate::renderer::para_has_no_stored_line_segs(para)
                    // [hwpx-cowork] 2026-12-22 ups093b: 앞 글줄과 표 줄 사이에서 쪽이 바뀐 HWPX 문단도 같다 — 표 차례로 읽으면 앞 글줄 높이를
                    // 표 줄로 세어 바깥 여백(283)을 잃는다(한/글 2022 issue5701 문단 52: 19025 + 552 뒤 문단 53 은 20577, 종전 20295).
                    || (profile.hwp5_stored_pagination_layout() && !profile.session_edited())
                    || (profile.hwpx_stored_layout() && !profile.session_edited() && turns_page_inside)
                {
                    crate::renderer::layout::control_line_seg_index(para, ci).unwrap_or(tac_idx)
                } else {
                    tac_idx
                };
                tac_owned_lines.push(seg_index);
                if let Some(seg) = para.line_segs.get(seg_index) {
                    let seg_lh = hwpunit_to_px(seg.line_height, dpi);
                    let mt_h = measured_tables
                        .iter()
                        .find(|mt| mt.para_index == para_idx && mt.control_index == ci)
                        // [hwpx-cowork] 2026-12-23 저장 줄 높이에는 바깥 여백이 들어 있다. 새 길 표가 낡은 저장 줄보다 크면 여백까지 센 높이로 견준다.
                        .map(|mt| {
                            let margins = if mt.is_record() && !crate::renderer::typeset::is_synthetic_line_seg(seg) {
                                i32::from(t.outer_margin_top).max(0) + i32::from(t.outer_margin_bottom).max(0)
                            } else {
                                0
                            };
                            mt.total_height + hwpunit_to_px(margins, dpi)
                        })
                        .unwrap_or(0.0);
                    let effective_h = crate::renderer::tac_table_effective_height(seg_lh, mt_h);
                    let percent_spacing = styles
                        .para_styles
                        .get(para.para_shape_id as usize)
                        .is_some_and(|style| {
                            style.line_spacing_type == crate::model::style::LineSpacingType::Percent
                        });
                    let trailing = if seg.line_spacing > 0 || percent_spacing {
                        crate::renderer::composer::tac_host_trailing_spacing_at_boundary(
                            para,
                            next_para,
                            ci,
                            seg,
                            profile.hwpx_stored_layout(),
                            profile.hwp5_stored_pagination_layout() && !profile.session_edited(),
                            dpi,
                        )
                    } else {
                        // 음수 Fixed 간격의 기존 상한 계약은 별도 경로에서 유지한다.
                        hwpunit_to_px(seg.line_spacing, dpi) / 2.0
                    };
                    tac_seg_total += effective_h + trailing;
                    table_trailing.push((ci, trailing));
                }
                tac_idx += 1;
            }
        }
    }
    let has_owned_rowbreak_tac_frame = profile.hwpx_stored_layout()
        && tac_count == 1
        && fmt.line_heights.len() == 1
        && para
            .controls
            .iter()
            .enumerate()
            .any(|(control_index, control)| {
                matches!(control, Control::Table(table)
                if flow.is_effective_tac_table(para, table, fmt))
                    && crate::renderer::composer::owned_rowbreak_tac_height(para, control_index)
                        .is_some()
            });
    // [#3738] 위 합은 표만 센다. 그런데 같은 문단의 **선행 자리차지 개체가
    // 있는** TAC 그림/글상자는 Task #402 경로가 자기 line_seg 만큼 이미
    // current_height 에 더했다(위 13980 블록). cap 이 그 줄을 빼놓으면
    // 방금 더한 만큼을 도로 되감아, 표 뒤 개체가 높이 0 으로 계상된다
    // (1351000 정책연구용역 중간보고서 pi=1920: 표+글상자인데 cap=447.0 이
    // 글상자 222.1px 를 삭제 → 문단 10개가 쪽 밖으로 밀림). 가산 조건을
    // Task #402 와 글자 그대로 맞춘다.
    for (ci, c) in para.controls.iter().enumerate() {
        let is_tac_pic_or_shape = match c {
            Control::Picture(p) => p.common.treat_as_char,
            Control::Shape(s) => s.common().treat_as_char,
            _ => false,
        };
        if !is_tac_pic_or_shape {
            continue;
        }
        let prior_tac_count = para
            .controls
            .iter()
            .take(ci)
            .filter(|c| match c {
                Control::Table(t) => t.common.treat_as_char,
                Control::Picture(p) => p.common.treat_as_char,
                Control::Shape(s) => s.common().treat_as_char,
                _ => false,
            })
            .count();
        // 개체가 소유한 줄. 저장 HWP5 는 원시 제어 위치로, 그 밖은 앞 TAC 개체 수로 정한다.
        let owned_line = if profile.hwp5_stored_pagination_layout() && !profile.session_edited() {
            crate::renderer::layout::control_line_seg_index(para, ci).unwrap_or(prior_tac_count)
        } else {
            prior_tac_count
        };
        // [#8543] 맨 앞 TAC 그림/도형도 자기 줄을 소유하면 그 줄을 센다. 종전에는 앞 TAC 개체가
        // 없으면 건너뛰어, 쪽 머리 글뒤로 묶음 도형 줄(i270 문단 44 줄 0, 53.4px)을 상한이 되감고
        // 뒤 표가 그만큼 위에 놓였다. 이미 센 줄(같은 줄의 표 등)은 다시 세지 않는다.
        if (prior_tac_count == 0 && owned_line == 0 && para.line_segs.len() <= 1)
            || tac_owned_lines.contains(&owned_line)
        {
            continue;
        }
        tac_owned_lines.push(owned_line);
        if let Some(seg) = para.line_segs.get(owned_line) {
            let lh = hwpunit_to_px(seg.line_height, dpi);
            let ls_extra = if seg.line_spacing > 0 {
                hwpunit_to_px(seg.line_spacing, dpi)
            } else {
                0.0
            };
            tac_seg_total += lh + ls_extra;
            trace_sibling(ci, prior_tac_count, lh, ls_extra);
        }
    }
    // 같은 문단에서 TAC 개체가 소유하지 않은 저장 글줄(표 줄 뒤 제목 줄 등)도
    // 문단의 흐름을 전진시킨다. 표 줄만 세면 상한이 그 글줄을 되감아, 뒤 문단의
    // 조판 원점이 저장 사다리보다 그만큼 위로 간다(#8095, 156465345 1쪽 pi=0:
    // 표 줄 231.6px 만 세어 제목 줄 44.8px 를 잃었다).
    // [#8507] 재조판한 개체 줄의 표 앞 줄(필드 시작만 남은 빈 줄)은 이 문단이 쌓는 줄이다.
    // 저장 앵커 줄의 회수 계약(#5524)과 달리 rhwp 가 정한 줄 구성이라 그대로 센다.
    // [hwpx-cowork] 2026-12-19 저장 줄이 하나도 없는 문단(rhwp 가 지은 줄)의 표 **앞** 글줄도 이 문단이 쌓는 줄이다 — 저장 앵커 줄의
    // 회수는 저장 줄의 계약이고, 합성 줄에는 회수할 저장 자리가 없다(조판은 그 글줄을 PartialParagraph 로 이미 전진시켰다).
    // 한/글 2022 재저장 말뭉치 18-2 2단계 p1133([글 9pt][단보다 넓은 글자처럼 표 42315×56388]): 줄 0 = 글 900·92, 줄 1 = 표 56670·152,
    // 다음 문단 vpos 57814 = 992 + 56670 + 152(종전 엔진 상한이 글 줄을 되감아 56625).
    if (crate::renderer::para_has_composed_object_rows(para)
        || crate::renderer::para_has_no_stored_line_segs(para))
        && fmt.line_heights.len() == para.line_segs.len()
        && fmt.line_spacings.len() == fmt.line_heights.len()
    {
        if let Some(&first_owned) = tac_owned_lines.iter().min() {
            tac_seg_total += (0..first_owned)
                .map(|index| fmt.line_heights[index] + fmt.line_spacings[index])
                .sum::<f64>();
        }
    }
    // 표 줄 **뒤** 같은 저장 프레임의 글줄만 센다. 표 앞 앵커 줄(한/글 2024 는 흐름에서
    // 회수한다, #5524)과 저장 되감김 뒤 줄(다음 쪽 몫, #5700)은 이 문단 상한에 넣지 않는다.
    // [hwpx-cowork] 저장 줄이 하나도 없는 문단(rhwp 가 줄을 구성한 생성 문서)의 표 **뒤** 글줄도
    // 이 문단이 쌓는 줄이다 — 조판은 post-text 조각으로 그 줄만큼 흐름을 이미 전진시켰고 그리기도
    // 그 자리에 놓는다. 아래 저장 줄 경로는 합성 줄(태그 bit31)에서 바로 멈추고, 재구성 줄
    // (`computed_host_lines`)이면 아예 돌지 않아, 상한이 그 줄들을 되감았다 — 뒤 문단부터 조판 흐름이
    // 그리기보다 위에 있어 쪽 끝 문단이 본문 밖으로 넘치고 쪽이 줄었다(2026-11-16 표준서식 생성 보고서:
    // 표 + 줄 바꿈 + "주:" 글 3줄 문단마다 39px, 한/글 76쪽 ↔ 엔진 73쪽). 합성 줄에는 저장 되감김(쪽 경계)이
    // 없으므로 현재 줄 구성이 정한 표 줄(`tac_table_line_index`) 뒤의 줄을 모두 센다. 표 앞 글줄은 종전대로다.
    // 한/글 2022(12.0.0.3146) 재저장 줄: 그 문단 다음 문단 vpos = 표 줄(lh+ls) + 글줄 3×(lh+ls)
    // (시험지 `scripts/layout-probe-tachost.mjs`, 회귀 `tests/layout_tac_host_text.test.mjs`).
    // 뒤 글줄이 있으면 표 줄의 줄간격도 전량 지난다(조판 `composed_tac_line_spacing_before_post_text`·그리기와 같다)
    // — 위 합의 표 줄 뒤 간격(반간격 상한 등)을 그 값으로 바꾼다.
    let composed_lines = crate::renderer::para_has_no_stored_line_segs(para);
    if composed_lines && tac_seg_total > 0.0 && fmt.line_spacings.len() == fmt.line_heights.len() {
        let last_table = para
            .controls
            .iter()
            .enumerate()
            .filter_map(|(control_index, control)| match control {
                Control::Table(table) if flow.is_effective_tac_table(para, table, fmt) => flow
                    .tac_table_line_index(para, table, fmt)
                    .map(|line| (line, control_index)),
                _ => None,
            })
            .max_by_key(|(line, _)| *line);
        if let Some((table_line, control_index)) = last_table {
            let post: f64 = (table_line + 1..fmt.line_heights.len())
                .filter(|index| !tac_owned_lines.contains(index))
                .map(|index| fmt.line_heights[index] + fmt.line_spacings[index])
                .sum();
            if post > 0.0 {
                let counted = table_trailing
                    .iter()
                    .find(|(index, _)| *index == control_index)
                    .map_or(0.0, |(_, trailing)| *trailing);
                let full = fmt.line_spacings.get(table_line).copied().unwrap_or(0.0);
                tac_seg_total += post + (full - counted).max(0.0);
            }
        }
    }
    if !composed_lines
        && tac_seg_total > 0.0
        && fmt.computed_host_lines.is_none()
        && fmt.line_heights.len() == para.line_segs.len()
        && fmt.line_spacings.len() == fmt.line_heights.len()
    {
        if let Some(&first_owned) = tac_owned_lines.iter().min() {
            let mut previous_vpos = para.line_segs.get(first_owned).map(|seg| seg.vertical_pos);
            for index in first_owned + 1..para.line_segs.len() {
                let seg = &para.line_segs[index];
                if seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
                    || previous_vpos.is_none_or(|previous| seg.vertical_pos <= previous)
                {
                    break;
                }
                previous_vpos = Some(seg.vertical_pos);
                if !tac_owned_lines.contains(&index) {
                    tac_seg_total += fmt.line_heights[index] + fmt.line_spacings[index];
                }
            }
        }
    }
    let cap = if tac_seg_total > 0.0 {
        let is_col_top = height_before < 1.0;
        // [hwpx-cowork] 2026-12-18 저장 줄 없이 지은 문단은 단 맨 위에서도 위 간격을 둔다(`composed_column_top_keeps_spacing`) —
        // 조판이 흐름에 더한 그 간격을 상한이 되감지 않는다(시험지 tacprev2 t2-top-cell: 뒤 문단 4902, 종전 상한 4680).
        let effective_sb = if is_col_top
            && !crate::renderer::stored_line_ladder::composed_column_top_keeps_spacing(para)
        {
            0.0
        } else {
            fmt.spacing_before
        };
        let outer_top: f64 = para
            .controls
            .iter()
            .filter_map(|c| match c {
                Control::Table(t) if flow.is_effective_tac_table(para, t, fmt) => {
                    Some(hwpunit_to_px(t.outer_margin_top as i32, dpi))
                }
                _ => None,
            })
            .sum();
        // 재조판한 개체 줄 높이는 줄 재조판이 표 + 바깥 위·아래 여백으로 만든 값이다(#8507).
        // 그 줄을 센 합에 바깥 위 여백을 다시 더하지 않는다.
        let outer_top = if crate::renderer::para_has_composed_object_rows(para) {
            0.0
        } else {
            outer_top
        };
        // [hwpx-cowork] 2026-12-22 ups093: 문단 아래 간격도 이 문단이 쓴다 — 한/글 2022 줄 기록 issue9060 문단 595(캡션 있는 글자처럼 표, 아래
        // 700): 다음 문단 48394 = 32192 + 13922 + 1080 + 700 + 500. 종전 상한은 그 700 을 되감았다. 전체 높이(`fmt.total_height`)를 넘지는 않는다.
        let owned_row_total = effective_sb + outer_top + tac_seg_total + fmt.spacing_after;
        // [hwpx-cowork] 2026-12-22 ups093b: 저장 표 줄 높이는 바깥 위 여백을 이미 품는다. 글줄이 앞에 있는 문단은 아래의 전체 높이
        // 상한이 그 겹침을 걸러 주지 못하므로, 표 줄부터 끝까지의 저장 줄 전진을 상한으로 둔다.
        let owned_row_total = match tac_owned_lines.iter().min() {
            Some(&first)
                if first > 0
                    && turns_page_inside
                    && !composed_lines
                    && fmt.computed_host_lines.is_none()
                    && fmt.line_heights.len() == para.line_segs.len()
                    && fmt.line_spacings.len() == fmt.line_heights.len() =>
            {
                owned_row_total.min(
                    effective_sb + fmt.line_advances_sum(first..fmt.line_heights.len()) + fmt.spacing_after,
                )
            }
            _ => owned_row_total,
        };
        if has_owned_rowbreak_tac_frame {
            owned_row_total
        } else {
            owned_row_total.min(fmt.total_height)
        }
    } else {
        fmt.total_height
    };
    // [hwpx-cowork] upstream v0.9.2 #9524: 저장 줄 전진(`lh + ls`)은 문단 윗변부터 잰다. 단 위끝 문단이라도 저장 첫 줄
    // vpos 가 자기 앞 간격과 같으면(쪽 원점 0 + 앞 간격) 배치는 그 앞 간격을 이미 소비했다 — 쪽 원점 판정
    // (`stored_first_margin_is_page_relative`)과 같은 증거로 그 몫을 상한에 넣는다. 한/글 2022 customs_trade_first_tac_spacing
    // 다음 문단 16566 = 500 + 16866 − 1300 + 앞 간격 500(종전 0 이면 앞 간격만큼 흐름을 되감는다).
    let stored_column_top_spacing_before = if height_before >= 1.0 {
        fmt.spacing_before
    } else if (profile.hwpx_stored_layout() || profile.hwp5_stored_pagination_layout())
        && crate::renderer::stored_page_origin::stored_first_margin_is_page_relative(
            para, next_para, styles, dpi,
        )
    {
        fmt.spacing_before
    } else {
        0.0
    };
    // 개체 줄 뒤의 본문도 같은 문단이 이미 소비한 독립 줄이다.
    // 표 줄만 합산한 상한으로 그 본문과 줄 사이 간격을 회수하지 않는다.
    let cap = if profile.hwp5_stored_pagination_layout() && !profile.session_edited() {
        crate::renderer::composer::stored_tac_host_frame(para)
            .map(|frame| {
                let before = if height_before < 1.0 {
                    0.0
                } else {
                    fmt.spacing_before
                };
                before + hwpunit_to_px(frame.paragraph_advance_hu, dpi) + fmt.spacing_after
            })
            .unwrap_or(cap)
    } else {
        cap
    };
    // 원본 장식 앵커 줄과 표 소유 줄을 실제 배치가 함께 소비한 프레임이다.
    // 표 본체와 반간격만 다시 합산하면 앞 빈 줄·문단 간격을 회수해 다음
    // 문단이 다른 lazy 원점을 세운다. 배치가 쓰는 원본 프레임 판정과
    // 같은 format 결과의 전체 전진을 보존한다.
    let decorated_stored_frame = profile.hwp5_stored_pagination_layout()
        && !profile.session_edited()
        && tac_count == 1
        && para.text.trim().is_empty()
        && fmt.computed_host_lines.is_none()
        && fmt.line_count() == para.line_segs.len()
        && para.line_segs.iter().all(|line| {
            line.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
        })
        && para.controls.iter().enumerate().any(|(index, control)| {
            let Control::Table(table) = control else {
                return false;
            };
            flow.is_effective_tac_table(para, table, fmt)
                && (next_para.is_some_and(|next| {
                    crate::renderer::layout::stored_empty_full_band_tac_successor_vpos_hu(
                        para, index, table, next,
                    )
                    .is_some()
                }) || crate::renderer::layout::tac_in_front_decoration_fixed_line_spacing_deduction_hu(
                    para, index,
                )
                .is_some())
        });
    let cap = if decorated_stored_frame {
        fmt.total_height
    } else {
        cap
    };
    // A complete source slot includes its outer margins and full closing
    // advance. Reuse the same producer as table paint instead of independently
    // halving spacing or adding a margin already owned by the stored line.
    let cap =
        if !profile.session_edited() && tac_count == 1 && fmt.line_count() == 1 {
            next_para
                .and_then(|next| {
                    para.controls
                        .iter()
                        .enumerate()
                        .find_map(|(index, control)| {
                            let Control::Table(table) = control else {
                                return None;
                            };
                            flow.is_effective_tac_table(para, table, fmt)
                    .then(|| {
                        crate::renderer::float_placement::stored_tac_line_successor_advance(
                            para, index, next, styles, dpi,
                        )
                        .or_else(|| {
                            let seg = para.line_segs.first()?;
                            // 현재 구성한 개체 줄도 배치가 인증한 닫힌 끝을 공유한다.
                            // 줄 높이가 이미 바깥여백을 소유하므로 legacy cap의
                            // 위 여백이나 반간격으로 그 끝을 다시 계산하지 않는다.
                            if !profile.hwpx_stored_layout()
                                || seg.tag
                                    & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
                                    == 0
                                || seg.line_spacing < 0
                                || !crate::renderer::composer::tac_next_line_full_spacing(
                                    para,
                                    Some(next),
                                    fmt.spacing_after,
                                    styles
                                        .para_styles
                                        .get(next.para_shape_id as usize)
                                        .map_or(0.0, |shape| shape.spacing_before),
                                    seg,
                                    profile,
                                    dpi,
                                )
                            {
                                return None;
                            }
                            let height = crate::renderer::composer::owned_rowbreak_tac_height(
                                para, index,
                            )?;
                            Some(
                                hwpunit_to_px(height.checked_add(seg.line_spacing)?, dpi)
                                    + fmt.spacing_after,
                            )
                        })
                    }).flatten()
                        })
                })
                .map(|advance| advance + stored_column_top_spacing_before)
                .unwrap_or(cap)
        } else {
            cap
        };
    let cap = if !profile.session_edited() && tac_count == 1 {
        next_para
            .and_then(|next| {
                complete_stored_prefix_advance(
                    para_idx,
                    para,
                    next,
                    fmt,
                    styles,
                    measured_tables,
                    dpi,
                )
            })
            .map(|advance| {
                advance
                    + if height_before < 1.0 {
                        0.0
                    } else {
                        fmt.spacing_before
                    }
            })
            .unwrap_or(cap)
    } else {
        cap
    };
    // [#2279 누적Δ] 저장 ladder 가 host paraPr spacing 을 누락한 기계생성
    // 결재문서(HWPX, 빈 host TAC 표): 저장 스텝(다음 문단 vpos−현 vpos)이
    // fmt.total_height(sb+lh+ls+sa)보다 짧으면 생성기가 sa/sb 를 좌표에
    // 반영하지 않은 것이다 — 한글 fresh 는 전량 순수 가산(36399374 재저장
    // 오라클: pi4 +500(sa)+300(sb), pi5 +300(sb), fmt.total 과 HU 단위
    // 일치). 이때 cap 을 fmt.total 로 올리고 ladder 를 dirty 로 표시해
    // 후속 스냅이 성장분을 압축 anchor 로 되감지 못하게 한다. 스텝이
    // fmt.total 과 일치(±1px)하는 정상 생성기 ladder 는 불변.
    let stored_step_px = if profile.hwpx_stored_layout() && para.text.is_empty() {
        para.line_segs
            .first()
            .filter(|s| s.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0)
            .zip(next_para.and_then(|np| np.line_segs.first()).filter(|s| {
                s.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
            }))
            .map(|(cur, next)| {
                hwpunit_to_px(
                    (next.vertical_pos as i64 - cur.vertical_pos as i64) as i32,
                    dpi,
                )
            })
            .filter(|&s| s > 0.0)
    } else {
        None
    };
    // 저장 스텝이 fmt.total(sb+lh+ls+sa)보다 짧고 그 부족분이 host
    // paraPr spacing(sb+sa)과 정확히 일치하면, 생성기가 sb/sa 를 좌표에
    // 반영하지 않은 ladder 다 — 한글 fresh 는 전량 순수 가산한다
    // (36399374 재저장 오라클: pi4 부족분 6.7px=sa, pi5 4.0px=sb, HU
    // 단위 일치). cap 을 fmt.total 로 올리고 ladder 를 dirty 로 표시해
    // 후속 스냅이 성장분을 압축 anchor 로 되감지 못하게 한다.
    // 부족분이 sb/sa 서명과 다른 ladder(#2352 host 줄박스 계열,
    // 36392557 pi27 부족분 13.3px)는 대상이 아니다 — 그 경로의 별도
    // 가산과 이중 성장(+1쪽 회귀 실측)한다.
    // 🔴 지문은 **생성기가 쓴 값**과 대조하는 것이라, 우리가 예산용으로 더한
    // TAC 바깥 여백은 빼고 비교해야 한다(창이 ±2px 인데 그 몫이 3.7px 다).
    let ladder_total = fmt.total_height - fmt.tac_outer_margin_v_px;
    let ladder_omits_spacing = stored_step_px
        .filter(|&step| step + 1.0 < ladder_total && cap + 1.0 < ladder_total)
        .map(|step| {
            let shortfall = ladder_total - step;
            let sig = fmt.spacing_before + fmt.spacing_after;
            sig > 0.5 && (shortfall - sig).abs() < 2.0
        })
        .unwrap_or(false);

    TacHeightCap {
        tac_seg_total,
        cap,
        stored_step_px,
        ladder_total,
        ladder_omits_spacing,
    }
}

pub(super) fn snapped_base(
    para: &Paragraph,
    height_before: f64,
    ladder_omits_spacing: bool,
    page: TacHeightPage<'_>,
    dpi: f64,
) -> f64 {
    // 성장 전에 저장 anchor 로 전방 사전-스냅 — 직전 표들이 cap
    // (lh+ls/2)으로 ladder 보다 짧게 전진한 잔차(36399374 pi3 −3.1px)를
    // 표→표 연쇄(스냅 부재 구간)에서 회수한다. 전방·소폭 한정.
    if ladder_omits_spacing {
        para.line_segs
            .first()
            .zip(page.vpos_page_base)
            .map(|(seg0, base)| {
                let implied = page.vpos_col_anchor
                    + hwpunit_to_px((seg0.vertical_pos as i64 - base as i64) as i32, dpi);
                let delta = implied - height_before;
                if delta > 0.0 && delta < 24.0 {
                    implied
                } else {
                    height_before
                }
            })
            .unwrap_or(height_before)
    } else {
        height_before
    }
}

pub(super) fn effective_cap(
    cap: f64,
    ladder_total: f64,
    ladder_omits_spacing: bool,
    measured_tac_floor: Option<f64>,
) -> f64 {
    let cap = if ladder_omits_spacing {
        ladder_total
    } else {
        cap
    };
    // [편집 세션] 셀 편집으로 자란 TAC 표는 실측 소비가 저장 줄 기반
    // cap 을 정당하게 넘는다 — cap 으로 되감으면 후행 문단이 성장분만큼
    // 안 밀려 쪽 하단을 넘긴다(셀 Enter 재현: 후행 안내 문단 잘림).
    measured_tac_floor.map_or(cap, |grown| cap.max(grown))
}

pub(super) fn capped_bottom(
    para_idx: usize,
    snapped_base: f64,
    cap: f64,
    page: TacHeightPage<'_>,
) -> f64 {
    // 같은 문단의 실제 수용 끝은 줄간격과 문단 위 간격도 이미 소비했다.
    // 선언 높이의 상한으로 다시 역산하면 첫 줄의 원점과 뒤 흐름이 갈라진다.
    if let Some(end) = page
        .inline_placements
        .iter()
        .filter(|((pi, _), _)| *pi == para_idx)
        .filter_map(|(_, placement)| placement.advance_end)
        .reduce(f64::max)
    {
        return end.max(page.inline_box_flow_bottom);
    }
    let side_wrap_clearance: f64 = page
        .inline_placements
        .iter()
        .filter(|((pi, _), _)| *pi == para_idx)
        .map(|(_, placement)| placement.clearance)
        .sum();
    let shared_end = page
        .inline_placements
        .iter()
        .filter(|((pi, _), _)| *pi == para_idx)
        .filter_map(|(_, placement)| placement.advance_end)
        .fold(0.0_f64, f64::max);
    // 확정 줄 프레임의 뒤 간격은 다음 문단도 실제로 소비한다.
    // 오래된 분리 예산 cap으로 fit/paint 공통 끝을 되감지 않는다.
    let capped_bottom = (snapped_base + cap + side_wrap_clearance).max(shared_end);
    // 저장 host가 4px여도 회피 줄의 실측 표 높이는 되돌릴 수 없다.
    // 뒤 표까지 같은 단에서 물리 하단을 이어야 렌더와 fit의 cursor가 같다.
    if page.inline_placements.is_empty() {
        capped_bottom
    } else {
        capped_bottom.max(page.inline_box_flow_bottom)
    }
}
