//! 현재 줄 범위의 앞부분·표·뒷부분을 통째 수용과 행 분할에 함께 전달한다.

use super::BlockTableInput;
use crate::renderer::{
    float_placement::ParagraphFloatPlacement,
    typeset::{paragraph::metrics::FormattedHostTail, PageItem, TypesetEngine, TypesetState},
};

pub(super) enum SplitHostHandoff {
    Placed,
    Fragment {
        placement: ParagraphFloatPlacement,
        tail: Box<FormattedHostTail>,
        available: f64,
    },
}

impl TypesetEngine {
    pub(super) fn place_computed_split_host(
        &self,
        st: &mut TypesetState,
        input: BlockTableInput<'_>,
        mut placement: ParagraphFloatPlacement,
        available: f64,
    ) -> Option<SplitHostHandoff> {
        let prefix = placement.split_host_prefix()?;
        let fmt = input.fmt;
        fmt.host_composition.as_ref()?;
        input.mt.filter(|table| !table.row_heights.is_empty())?;
        // 여러 개체의 공동 호스트는 전체 개체 순서의 기존 소유자가 처리한다.
        // 단일 개체 계획이 중간 표 뒤에서 호스트 꼬리를 먼저 소비하지 않는다.
        if !input.is_first_placed || !input.is_last_placed || prefix >= fmt.line_count() {
            return None;
        }
        let table_distance = placement.table_top - placement.anchor_y;
        let table_extent = placement.occupied_bottom - placement.anchor_y;
        // 앞줄 0개는 아무 글줄도 방출하지 않았다. 이 문단을 pre-emitted로
        // 표시하면 표 뒤의 같은 호스트까지 이미 그렸다고 오인해 누락한다.
        if prefix > 0 && !st.pre_emitted_host_paras.contains(&input.para_idx) {
            let mut column_prefix_height = 0.0;
            let mut column_prefix_content: f64 = 0.0;
            st.finish_deferred_host_line();
            for line in 0..prefix {
                let before = if line == 0 { fmt.spacing_before } else { 0.0 };
                let required = before + fmt.line_heights[line];
                if st.current_height + required > st.available_height()
                    && !st.current_items.is_empty()
                {
                    st.advance_column_or_new_page();
                    column_prefix_height = 0.0;
                    column_prefix_content = 0.0;
                }
                st.record_host_text_fragment(
                    input.para_idx,
                    line..line + 1,
                    input.para,
                    fmt,
                    self.dpi,
                );
                st.append_item(PageItem::PartialParagraph {
                    para_index: input.para_idx,
                    start_line: line,
                    end_line: line + 1,
                });
                column_prefix_content = column_prefix_content.max(column_prefix_height + required);
                let advance = before + fmt.line_advance(line);
                column_prefix_height += advance;
                st.advance_flow_by(advance);
            }
            st.record_pre_emitted_host_height(
                input.para_idx,
                column_prefix_height,
                column_prefix_content,
            );
            st.mark_pre_emitted_host(input.para_idx);
        }
        placement.anchor_y = st.current_height;
        placement.table_top = st.current_height + table_distance;
        placement.occupied_bottom = st.current_height + table_extent;
        // prefix가 다른 단에 남을 수 있다. 이전 문단 원점은 suffix 원점이 아니다.
        placement.stored_host_origin = None;
        placement.stored_successor_line_origin = None;
        let suffix_fit = fmt.line_content_height(prefix..fmt.line_count(), 0.0);
        let group_height = table_extent + suffix_fit;
        // 쪽 제한을 끈 NONE 표 등은 본체의 통째 배치 소유자가 우선한다.
        // TopAndBottom의 뒤 글줄 흐름과 쪽 영역 제한을 같은 조건으로 취급하지 않는다.
        let owns_whole_object = super::unrestricted_float::owns_whole_object(
            input,
            available - placement.anchor_y,
            st.base_available_height(),
        );
        // [hwpx-cowork] 2026-12-08 첫 줄 한/글 차례(단 하나 채우기: 개체 자리 차수별 개체 놓기 → 개체 크기·자리를 줄보다 먼저): 표의 예산과 뒤 글줄의 예산을 가른다.
        // 표는 개체 예산(`object_available_height` — 본문 제한 0 문단 기준 표는 이 쪽 본문 각주를 보지 않음, 한/글 은 fW=1 만 잰다),
        // 뒤 글줄은 각주 몫을 뺀 본문 예산(`available_height`). 한/글 2022 fl_note line-f0: 들어가는 표 4000 은 각주 영역에 걸려도 이 쪽에
        // 통째로(51586), host 둘째 줄은 다음 쪽 vpos 0. line-f1(fW=1): 표가 각주 경계에서 나뉨(3497) — 종전 길 그대로.
        let mut current_available = available.min(st.object_available_height(&input.table.common));
        let mut line_available = available.min(st.available_height());
        // [hwpx-cowork] 한/글 2022는 글과 한 문단에 든 나눔 표도 현재 쪽의 행부터 놓는다.
        // 본체가 경계를 넘으면 행 분할기가 첫 조각과 마지막 조각 뒤 글줄을 함께 소유한다.
        let may_fragment_body = input.table.layout_page_break()
            != crate::model::table::TablePageBreak::None
            && placement.occupied_bottom > current_available;
        // [hwpx-cowork] 2026-12-08: 본문 제한 0 표가 개체 예산에 통째로 들면 표 자리는 뒤 글줄과 무관하다(줄은 표 아래에서 받고, 안 들어가는
        // 줄부터 다음 단/쪽 — line-f0). 표와 뒤 글줄을 함께 다음 단으로 넘기는 아래 갈래는 그 밖의 표에만.
        let object_fits_alone = crate::renderer::float_placement::is_para_topbottom_float(&input.table.common)
            && !input.table.common.flow_with_text
            && !input.table.common.treat_as_char
            && placement.occupied_bottom <= current_available;
        if !owns_whole_object
            && !may_fragment_body
            && !object_fits_alone
            && placement.occupied_bottom + suffix_fit > line_available
            && group_height <= st.base_available_height()
            && !st.current_items.is_empty()
        {
            st.advance_column_or_new_page();
            let footnotes = st.projected_object_footnote_height(
                &input.table.common,
                input.ft.table_footnote_height,
                input.ft.table_footnote_count,
            );
            current_available = (st.base_available_height() - footnotes - st.current_zone_y_offset)
                .max(0.0)
                .min(st.object_available_height(&input.table.common));
            let line_footnotes = st.projected_footnote_height(
                input.ft.table_footnote_height,
                input.ft.table_footnote_count,
            );
            line_available = (st.base_available_height() - line_footnotes - st.current_zone_y_offset)
                .max(0.0)
                .min(st.available_height());
            placement.anchor_y = st.current_height;
            placement.table_top = st.current_height + table_distance;
            placement.occupied_bottom = st.current_height + table_extent;
        }
        st.record_paragraph_float_placement((input.para_idx, input.ctrl_idx), placement);
        if owns_whole_object || placement.occupied_bottom + suffix_fit <= line_available {
            self.place_table_with_text(
                st,
                input.para_idx,
                input.ctrl_idx,
                input.para,
                input.table,
                fmt,
                input.para_start_height,
                table_extent,
                input.ft.effective_height,
                input.is_first_placed,
                input.is_last_placed,
                input.ft.strict_following_plain_text_fit,
                input.styles,
            );
            Some(SplitHostHandoff::Placed)
        } else {
            Some(SplitHostHandoff::Fragment {
                placement,
                tail: Box::new(FormattedHostTail {
                    first_line: prefix,
                    paragraph: fmt.clone(),
                }),
                available: current_available,
            })
        }
    }
}
