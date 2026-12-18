//! 확정한 미주 분할/전체 배치와 단 전환 적용.

use crate::model::shape::{HorzAlign, HorzRelTo, VertAlign};
use crate::model::table::TablePageBreak;
use crate::renderer::float_placement::{
    is_para_topbottom_float, rowbreak_fragment_bottom_inset_hu, signed_hwpunit,
    ParagraphFloatFlow, ParagraphFloatPlacement,
};
use crate::renderer::height_measurer::sole_nested_table_in_paragraph;
use crate::renderer::typeset::notes::endnotes::profile::EnSsotLevel;
use crate::renderer::typeset::{
    hwpunit_to_px, para_has_visible_text, Control, DeferredStoredFrameControl,
    DeferredStoredFrameKind, FormattedParagraph, MeasuredTable, PageItem, Paragraph,
    ResolvedStyleSet, TypesetEngine, TypesetState, ENDNOTE_COLUMN_BOTTOM_BLEED_TOLERANCE_PX,
};

/// 문단과 그 개체를 실제 방출 순서로 묶는다. fit 측정도 같은 항목을 소비한다.
pub(super) fn endnote_paragraph_items(
    paragraph: &Paragraph,
    para_index: usize,
    omit_paragraph_host: bool,
) -> Vec<PageItem> {
    let table_only = paragraph.text.is_empty()
        && paragraph
            .controls
            .iter()
            .any(|control| matches!(control, Control::Table(_)))
        && !paragraph
            .controls
            .iter()
            .any(|control| matches!(control, Control::Equation(_)));
    let mut items = Vec::new();
    if !table_only && !omit_paragraph_host {
        items.push(PageItem::FullParagraph { para_index });
    }
    for (control_index, control) in paragraph.controls.iter().enumerate() {
        match control {
            Control::Table(_) if table_only => {
                items.push(PageItem::Table {
                    para_index,
                    control_index,
                });
            }
            Control::Shape(_) | Control::Picture(_) => {
                items.push(PageItem::Shape {
                    para_index,
                    control_index,
                });
            }
            _ => {}
        }
    }
    items
}

pub(super) fn endnote_wrapper_band(st: &TypesetState, body_count: usize) -> Option<(f64, f64)> {
    st.paragraph_float_placements
        .iter()
        .find(|(&(index, _), placement)| {
            index >= body_count && placement.flow == ParagraphFloatFlow::Exclusion
        })
        .map(|(_, placement)| (placement.table_top, placement.occupied_bottom))
}

impl TypesetEngine {
    /// [hwpx-cowork] X2 미주 래퍼: 본문 제한을 켠 양수 오프셋 래퍼의 현재 쪽 수용과
    ///
    #[allow(clippy::too_many_arguments)]
    fn plan_endnote_wrapper(
        &self,
        st: &TypesetState,
        paragraph: &Paragraph,
        fmt: &FormattedParagraph,
        paragraphs: &[Paragraph],
        styles: &ResolvedStyleSet,
        column_width: f64,
        measured_tables: &[MeasuredTable],
    ) -> Option<ParagraphFloatPlacement> {
        let [Control::Table(table)] = paragraph.controls.as_slice() else {
            return None;
        };
        let common = &table.common;
        if st.col_count != 1
            || !st.profile.hwpx_container()
            || !common.hwpx_size_rule
            || !common.flow_with_text
            || common.allow_overlap
            || !is_para_topbottom_float(common)
            || common.horz_rel_to != HorzRelTo::Column
            || common.horz_align != HorzAlign::Left
            || common.horizontal_offset != 0
            || common.layout_vert_align() != VertAlign::Top
            || table.layout_page_break() != TablePageBreak::RowBreak
            || table.row_count != 1
            || table.col_count != 1
            || table.caption.is_some()
            || fmt.line_count() != 1
            || !st.deferred_next_page_stored_frames.is_empty()
            || st.paragraph_float_placements.iter().any(|(&(index, _), placement)| {
                index >= paragraphs.len() && placement.flow == ParagraphFloatFlow::Exclusion
            })
        {
            return None;
        }
        let offset = hwpunit_to_px(signed_hwpunit(common.vertical_offset), self.dpi);
        if offset < fmt.height_for_fit {
            return None;
        }
        let [cell] = table.cells.as_slice() else {
            return None;
        };
        let [cell_para] = cell.paragraphs.as_slice() else {
            return None;
        };
        if para_has_visible_text(cell_para)
            || !sole_nested_table_in_paragraph(cell_para)
                .is_some_and(|inner| inner.common.treat_as_char && inner.caption.is_none())
        {
            return None;
        }

        let height = hwpunit_to_px(
            signed_hwpunit(common.height).max(signed_hwpunit(cell.height)),
            self.dpi,
        );
        let top = hwpunit_to_px(i32::from(table.outer_margin_top), self.dpi);
        let bottom = top + height + hwpunit_to_px(i32::from(table.outer_margin_bottom), self.dpi);
        let physical_body = st.layout.physical_body_height();
        if height <= 0.0 || bottom > physical_body {
            return None;
        }

        let available = st.available_height().min(physical_body);
        let anchor = self
            .measure_endnote_column_with_item(
                st, paragraphs, styles, available, column_width, None, true, None, measured_tables,
            )
            .map_or(st.current_height, |geometry| geometry.flow_bottom);
        if anchor + fmt.height_for_fit > available {
            return None;
        }

        // The remaining height is the integer HU minus one, with the same
        // CELL guard as body tables, with a one-HU floor for noAdjust.
        let to_hu = |px| i64::from(crate::renderer::px_to_hwpunit(px, self.dpi));
        let row_guard = 1 + i64::from(rowbreak_fragment_bottom_inset_hu(table).max(1));
        let fits = to_hu(anchor + offset + bottom) + row_guard <= to_hu(available);
        let frame_origin = if fits { anchor + offset } else { 0.0 };
        Some(ParagraphFloatPlacement {
            flow: if fits { ParagraphFloatFlow::Exclusion } else { ParagraphFloatFlow::NextLine },
            anchor_y: if fits { anchor } else { 0.0 },
            stored_host_origin: fits.then_some(anchor + fmt.spacing_before),
            stored_successor_line_origin: None,
            table_left: Some(0.0),
            table_top: frame_origin + top,
            occupied_bottom: frame_origin + bottom,
        })
    }

    /// [#2064 추출] P8: split 후보가 확정된 미주 문단의 PartialParagraph 방출 —
    /// 원본 무변경 이동. 반환: split 방출 수행 여부 (caller 의 split_endnote_emitted).
    #[allow(clippy::too_many_arguments)]
    pub(in crate::renderer::typeset) fn emit_endnote_split(
        &self,
        st: &mut TypesetState,
        fmt: &FormattedParagraph,
        en_para: &Paragraph,
        paragraphs: &[Paragraph],
        styles: &ResolvedStyleSet,
        split_candidate: Option<usize>,
        en_para_idx: usize,
        en_advance: f64,
        en_col_w: f64,
        available: f64,
        col_count: u16,
        compact_between_notes_gap: bool,
        compact_endnote_separator_profile: bool,
        endnote_has_text_or_equation: bool,
        has_visible_endnote_separator: bool,
        large_separator_block: bool,
        line_advances_sum: f64,
        non_tac_object_height: Option<f64>,
        pre_emit_tail_before_non_tac_object_advance: bool,
        ssot_debug: bool,
        ssot_level: EnSsotLevel,
        tac_picture_rewind_height: Option<f64>,
        measured_tables: &[MeasuredTable],
    ) -> bool {
        let mut emitted = false;
        if let Some(split_line) = split_candidate {
            let first_h = fmt.line_advances_sum(0..split_line);
            st.append_item(PageItem::PartialParagraph {
                para_index: en_para_idx,
                start_line: 0,
                end_line: split_line,
            });
            st.advance_flow_by(first_h);
            st.mark_endnote_flow();
            st.advance_column_or_new_page();
            let rest_h =
                fmt.line_advances_sum(split_line..fmt.line_heights.len()) + fmt.spacing_after;
            st.append_item(PageItem::PartialParagraph {
                para_index: en_para_idx,
                start_line: split_line,
                end_line: fmt.line_heights.len(),
            });
            st.advance_flow_by(rest_h);
            st.mark_endnote_flow();
            emitted = true;
        } else {
            let pre_emitted_non_tac_object_only_para = pre_emit_tail_before_non_tac_object_advance
                && non_tac_object_height.is_some()
                && !endnote_has_text_or_equation;
            // [hwpx-cowork] 글 있는 미주 문단의 떠 있는 표는 본문처럼 문단 글보다 먼저 낸다 —
            // 한/글은 표를 문단 위에 두고 앵커 글을 그 아래로 민다(미주도 각주와 같은 규칙,
            // 재저장 lineseg 앵커 줄 vp7980). 글 뒤에 내면 표가 앵커 줄 아래(+1줄)에 놓였다.
            // (0.9.0 병합: 0.9.0 `endnote_paragraph_items` 는 표만 있는 문단의 표만 내므로 이 앞 방출은 그대로 둔다.)
            let table_only_endnote_para = en_para.text.is_empty()
                && en_para
                    .controls
                    .iter()
                    .any(|ctrl| matches!(ctrl, Control::Table(_)))
                && !en_para
                    .controls
                    .iter()
                    .any(|ctrl| matches!(ctrl, Control::Equation(_)));
            let floating_tables_first = !table_only_endnote_para;
            let wrapper = (floating_tables_first && para_has_visible_text(en_para))
                .then(|| self.plan_endnote_wrapper(
                    st, en_para, fmt, paragraphs, styles, en_col_w, measured_tables,
                ))
                .flatten();
            if let Some(placement) = wrapper {
                st.mark_pre_emitted_host(en_para_idx);
                if placement.flow == ParagraphFloatFlow::Exclusion {
                    // The anchor stays above the object. Later lines may use the
                    // gap, so this item records the band without advancing to its bottom.
                    st.record_paragraph_float_placement((en_para_idx, 0), placement);
                    // The table item uses the recorded frame. Its host text item
                    // owns the saved line advance, including on a reopened document.
                    st.append_item(PageItem::Table {
                        para_index: en_para_idx,
                        control_index: 0,
                    });
                    st.append_item(PageItem::FullParagraph {
                        para_index: en_para_idx,
                    });
                    st.align_flow_to(placement.anchor_y + fmt.total_height);
                    st.mark_endnote_flow();
                    return false;
                }
                st.defer_stored_frame(DeferredStoredFrameControl {
                    kind: DeferredStoredFrameKind::Table,
                    para_index: en_para_idx,
                    control_index: 0,
                    placement,
                    following_body_para_index: None,
                });
            }
            if floating_tables_first && wrapper.is_none() {
                for (ctrl_idx, ctrl) in en_para.controls.iter().enumerate() {
                    if let Control::Table(t) = ctrl {
                        if !t.common.treat_as_char {
                            st.append_item(PageItem::Table {
                                para_index: en_para_idx,
                                control_index: ctrl_idx,
                            });
                            st.mark_endnote_flow();
                        }
                    }
                }
            }
            for item in
                endnote_paragraph_items(en_para, en_para_idx, pre_emitted_non_tac_object_only_para)
            {
                st.append_item(item);
                st.mark_endnote_flow();
            }
            // [Task #1363 Divergence C] TAC 그림 미주 para 의 누적 경로.
            // 종전(legacy/A): local_vpos_rewind TAC 그림은 저장 vpos 가
            // 앞 제목 옆을 가리킨다고 보고 `max(rewind_start+adv)` 로 누적
            // (겹침 가정). 그러나 TAC(treat_as_char) 그림은 렌더러가 문단
            // 흐름에 inline 으로 **순차 적층**한다(옆 배치 아님). 겹침 가정은
            // 그림 높이를 과소 계상해 단을 과충전(sep20/20 p22 col0 +58px →
            // 본문 50px 초과). SSOT(B+): 렌더러처럼 순차 적층(`+= adv`).
            let tac_stack_ssot =
                matches!(tac_picture_rewind_height, Some(_)) && ssot_level >= EnSsotLevel::B;
            if let Some(rewind_start) = tac_picture_rewind_height.filter(|_| !tac_stack_ssot) {
                // 단 하단의 TAC 그림은 renderer가 직전 텍스트를 침범하는
                // vpos 되감김을 버리고 순차 y를 유지한다. pagination도
                // 같은 경우에는 그림 높이를 소비해야 뒤 문단이 frame 아래로
                // 밀리지 않는다.
                let rewind_end = rewind_start + en_advance;
                let consume_rewind_picture_height = compact_endnote_separator_profile
                    && st.current_column + 1 >= st.col_count
                    && rewind_end <= st.current_height + ENDNOTE_COLUMN_BOTTOM_BLEED_TOLERANCE_PX
                    && ((compact_between_notes_gap && has_visible_endnote_separator)
                        || (large_separator_block && !has_visible_endnote_separator));
                if ssot_debug {
                    eprintln!(
                        "EN_ACC pi={} path={} ch_before={:.1} rewind_start={:.1} adv={:.1} ch_after={:.1}",
                        en_para_idx,
                        if consume_rewind_picture_height { "TACbottom" } else { "TACmax" },
                        st.current_height,
                        rewind_start,
                        en_advance,
                        if consume_rewind_picture_height {
                            st.current_height + en_advance
                        } else {
                            st.current_height.max(rewind_end)
                        },
                    );
                }
                if consume_rewind_picture_height {
                    st.advance_flow_by(en_advance);
                } else {
                    st.align_flow_to(st.current_height.max(rewind_end));
                }
            } else {
                if ssot_debug {
                    eprintln!(
                        "EN_ACC pi={} path={} ch_before={:.1} adv={:.1} ch_after={:.1}",
                        en_para_idx,
                        if tac_stack_ssot { "TACstack" } else { "add" },
                        st.current_height,
                        en_advance,
                        st.current_height + en_advance,
                    );
                }
                st.advance_flow_by(en_advance);
            }
            // [Task #1363 v2 Stage 2] A2: 누적을 렌더 시뮬 bottom 으로 스냅.
            // compute_en_metrics(saved-delta) 대신 HeightCursor 시뮬레이션이
            // 단 실제 렌더 높이를 산출 → fit 결정(다음 para)이 렌더 정합.
            // [Task #1370 Stage 2 실험] A3 한정: exact 스냅이 rewind/빈 para 를
            // hancom 보다 ~80px/단 높게 누적해 경계 split 을 막고 13건 cascade 유발.
            // 실험으로 A3 에서 스냅 OFF → break-결정 높이를 compact(acc)로 환원.
            if ssot_level == EnSsotLevel::A2 {
                if let Some(sim_bottom) = self.simulate_endnote_column_bottom_y(
                    &st, paragraphs, styles, available, en_col_w, None, false,
                ) {
                    if ssot_debug {
                        eprintln!(
                            "EN_ACC pi={} path=A2sim {:.1} -> {:.1}",
                            en_para_idx, st.current_height, sim_bottom,
                        );
                    }
                    st.align_flow_to(sim_bottom);
                }
            }
        }
        emitted
    }
}
