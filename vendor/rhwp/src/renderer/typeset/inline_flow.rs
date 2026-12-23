//! 본문 inline의 측정·fit·배치 결과 소유자.

#[path = "inline_flow/plan.rs"]
pub(super) mod plan;

use super::{TypesetEngine, TypesetState};
use crate::model::control::Control;
use crate::model::paragraph::Paragraph;
use crate::renderer::height_measurer::MeasuredTable;
use crate::renderer::inline_flow;
use crate::renderer::style_resolver::ResolvedStyleSet;

impl TypesetEngine {
    pub(super) fn typeset_inline_flow(
        &self,
        st: &mut TypesetState,
        para_index: usize,
        para: &Paragraph,
        styles: &ResolvedStyleSet,
        tables: &[MeasuredTable],
        paragraphs: &[Paragraph],
    ) -> bool {
        match self.typeset_inline_flow_with_storage(
            st,
            para_index,
            para,
            styles,
            tables,
            paragraphs,
            0,
            &crate::storage::Unbounded,
        ) {
            Ok(value) => value,
            Err(never) => match never {},
        }
    }

    pub(super) fn typeset_inline_flow_with_storage<S: crate::storage::Storage>(
        &self,
        st: &mut TypesetState,
        para_index: usize,
        para: &Paragraph,
        styles: &ResolvedStyleSet,
        tables: &[MeasuredTable],
        // [hwpx-cowork] 2026-11-28 줄 조각 K9d sk20: 수용한 문단의 흐름 전진(`paragraph::accepted_paragraph_flow`)이 앞뒤 문단을 읽는다.
        paragraphs: &[Paragraph],
        line_grid: i32,
        storage: &S,
    ) -> Result<bool, S::Error> {
        let column = st.inline_flow_column();
        // [hwpx-cowork] 2026-11-30 K9e: 문단 모양의 앞 간격(px) — 표 조각 뒤 앞 간격 흡수 판정의 입력.
        let spacing_before_of = |para: &Paragraph| {
            styles.para_styles.get(para.para_shape_id as usize).map_or(0.0, |s| s.spacing_before)
        };
        let table_text_rows = inline_flow::supports_table_text_rows_with_storage(para, storage)?;
        let picture_rows = inline_flow::supports_picture_rows(para);
        // [#8282] 저장 줄이 있는 본문은 증언 없는 어울림 개체가 있을 때만 후보다.
        let reflow_stored_text =
            !st.unwitnessed_side_wraps.is_empty() && inline_flow::supports_stored_plain_text(para);
        // [hwpx-cowork] 2026-11-28 줄 조각 K9d 갈래 2(2단계 ⓒ): 한/글 자신의 저장 줄이 있는 개체 없는 글 문단
        // (`supports_stored_plain_text` + 저장 줄 유효 — 합성 줄·편집으로 낡은 줄·빈 줄 상자 없음)도 줄 고리 길로 짓고, 지은 줄이 저장 줄과
        // 물리 줄마다 조각 수·시작·폭이 같으면 저장 줄을 그대로 쓴다(`recut_stored_line`, y 는 진행 y).
        // 다르면 새로 지은 줄(한/글도 저장 줄과 다른 줄은 다시 짓는다).
        // [hwpx-cowork] 2026-11-29 K9d(n43 위): 한/글 저장 줄이 문단 안에서 쪽·단을 넘는 문단(사다리가 되돌아감)은 계획 길에 부분 행 주인이
        // 없으므로(p2c) 옛 나눔에 둔다 — 계획이 통째로 받으면 단 조각의 사용 높이가 마지막 줄 간격을 잃었다
        // (x1balance-canonical-resaved 쪽 2: 86.67 → 84px, x1colgrid-resaved 128.88 → 128px; 한/글 진행 y 는 줄 간격까지).
        let stored_ladder_resets = para
            .line_segs
            .windows(2)
            .any(|pair| pair[1].vertical_pos < pair[0].vertical_pos);
        // [hwpx-cowork] 2026-11-30 K9e 갈래 1: 글 뒤·앞 개체만 가진 저장 줄 글 문단도 같은 갈래(`supports_stored_layered_text` — 그 개체는 줄을 막지 않음).
        let frame_line_stored = (inline_flow::supports_stored_plain_text(para) || inline_flow::supports_stored_layered_text(para))
            && inline_flow::stored_float_host_lines_valid(para)
            // [hwpx-cowork] 2026-12-22: 저장 줄의 가로 기하가 본문 틀과 다르면 한/글은 줄을 다시 짓는다 — 옛 사다리의 되돌아감은 증언이 아니다(issue3751
            // 문단 20: 저장 34줄·가운데 되돌아감 → 한/글 다시 지은 줄이 한 쪽에 이어짐). 다단은 단마다 폭이 달라 되돌아간 뒤의 줄 폭이 다른 것이
            // 정상이다(basic KTX 문단 28: 단 1 폭 33355 → 단 2 폭 44863 — 저장 그대로가 한/글과 같음) — 한 단만.
            && (!stored_ladder_resets
                || (st.col_count == 1
                    && st.placement_list.entries().is_empty()
                    && crate::renderer::composer::stored_body_rows_rebuilt_by_frame(para, column.width, styles, self.dpi)));
        // [hwpx-cowork] 2026-11-30 K9e (A): 저장 줄 없는 빈 앵커 문단(글자 없음 + 자기 자리차지 개체 하나)도 줄 고리 길로 — 한/글은
        // 이 문단도 같은 규칙으로 앵커 줄을 짓고 빈 앵커 줄은 폭 0 으로 제자리에 둔다. 표 문단 진입
        // (`controls/object_place.rs` — `empty_anchor_host`)이 이미 같은 계획을 쓴다. 종전에는 옛 문단 흐름 + 개체를 놓은 뒤 흐름을 개체
        // 높이로 미는 근사(`object.overlap.paragraph_stack`)였고, 그 흐름 끝이 그리기와 갈렸다(k9d14a 원인 (A) — compatanwh 문단 42·90,
        // line-s2_more 102).
        let empty_anchor_host = super::super::para_has_no_stored_line_segs(para) && inline_flow::empty_anchor_single_float(para);
        // [hwpx-cowork] 2026-11-30 K9e 갈래 1: 저장 줄 있는 글 문단의 자기 떠 있는 개체 host 도 줄 고리 계획 길로(`inline_flow::supports_stored_float_host`
        //
        // 종전에는 옛 문단 흐름이 개체 높이로 흐름을 밀거나 저장 vpos 로 그려 뒤 문단의 계획 시작과 갈렸다(k9eg-3 멀어짐 갈래 1 — line-s2_saved_flags
        // 2·8·14·86·89, floats2_resaved 23·41, paint_resaved 7·13·21·25·29·31).
        let stored_float_host = !frame_line_stored && inline_flow::supports_stored_float_host(para);
        // [hwpx-cowork] 2026-12-08 rel-square r6·r7: 구역·단 정의만 품은 저장 줄 없는 글 문단은 쪽 배치 목록에 쪽·종이 기준 어울림 표의 줄 조각
        // 배제가 있을 때만 이 길로(차수 0 — 쪽 전체에 걸림). 문단 기준 개체만 있으면 종전 길(시험지 cell_s2_contrary 문단 83 '단 정의 + 글'이
        // 앞 영역의 자리차지 표를 피해 옆으로 옮겨지던 것 — 실측 근거 없음).
        let marker_text = inline_flow::supports_plain_text_with_markers(para)
            && st.placement_list.entries().iter().any(|entry| {
                entry.line.is_some()
                    && paragraphs
                        .get(entry.para_index)
                        .and_then(|host| host.controls.get(entry.control_index))
                        .is_some_and(|control| {
                            matches!(control, crate::model::control::Control::Table(t)
                                if !t.common.treat_as_char
                                    && t.layout_text_wrap() == crate::model::shape::TextWrap::Square
                                    && matches!(t.common.vert_rel_to,
                                        crate::model::shape::VertRelTo::Page | crate::model::shape::VertRelTo::Paper))
                        })
            });
        if !inline_flow::supports(para, super::super::px_to_hwpunit(column.width, self.dpi))
            && !inline_flow::supports_plain_text(para)
            && !marker_text
            && !frame_line_stored
            && !inline_flow::supports_float_host(para)
            && !reflow_stored_text
            && !empty_anchor_host
            && !stored_float_host
        {
            // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — line.inline.host_unsupported
            st.trace_fallback(para_index, "line.inline.host_unsupported");
            return Ok(false);
        }
        // [hwpx-cowork] 2026-11-28 줄 조각 K9d 갈래 1(2단계 ⓒ): 저장 줄 없는 개체 없는 글 문단(`supports_plain_text`)은
        // 어울림 입력이 없어도 줄 고리 길(`build_line::fill_frame`)로 짓는다 — 한/글은 배제 유무와 관계없이 한 규칙으로 줄을
        // 짓고 흐름은 그 기록을 읽는다. 저장 줄 있는 문단(저장 줄 승인)·글자처럼 개체 문단·편집 문단은 다음 갈래.
        let frame_line_without_exclusions = inline_flow::supports_plain_text(para);
        if !table_text_rows
            && !picture_rows
            && !frame_line_without_exclusions
            && !frame_line_stored
            && !st.placement_list.has_line_exclusions()
            && !para
                .controls
                .iter()
                .any(inline_flow::is_square_float)
            // [hwpx-cowork] 2026-11-26 R4P2: 앵커 줄을 덮는 자기 자리차지 개체도 줄 조각 입력이다.
            && !inline_flow::supports_unstored_topbottom_float_host(para)
            && !empty_anchor_host
            && !stored_float_host
            // [hwpx-cowork] 2026-11-26 R4P3: 이 단의 쪽·종이 기준 자리차지 띠도 줄마다 피한다(문단 시작만이 아니라).
            && st.page_anchored_bands.is_empty()
        {
            // 어울림 입력이 없는 기존 inline 문단에서는 토큰/plan도 만들지 않는다.
            // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — line.inline.no_exclusion_input
            st.trace_fallback(para_index, "line.inline.no_exclusion_input");
            return Ok(false);
        }
        let build = |st: &TypesetState, start: f64, preceding: bool| {
            let mut input = st.inline_flow_input(start, preceding);
            // [hwpx-cowork] 2026-11-28 줄 조각 K9d 갈래 2: 저장 줄 있는 글 문단도 글 계획(`plan_plain_text`)으로.
            input.reflow_stored_text = reflow_stored_text || frame_line_stored;
            input.empty_anchor_host = empty_anchor_host;
            input.stored_float_host = stored_float_host;
            // [hwpx-cowork] 2026-11-26 R6C: 줄마다 줄 간격 격자(`grid::line_cell`) — 글자처럼 그림 줄도 격자에 맞춘다(r6cgrid).
            input.line_grid = line_grid;
            let mut plan = plan::build_plan_with_storage(
                input, para, para_index, styles, tables, self.dpi, storage,
            )?;
            // [hwpx-cowork] 2026-11-28 줄 조각 K9d 갈래 2: 저장 줄 승인 — `controls/object_place.rs` 의 저장 줄 표 문단과 같은 규칙·같은 함수.
            if frame_line_stored || stored_float_host {
                if let Some(plan) = plan.as_mut() {
                    let style = styles.para_styles.get(para.para_shape_id as usize);
                    // [hwpx-cowork] 2026-11-29 K9d: 깎이지 않은 계획은 저장 줄마다 후보 조각과 견준다(글 나눔 줄 수와 무관).
                    let carved = plan.carved;
                    if let Some(rows) = plan
                        .text_rows
                        .as_deref()
                        .and_then(|planned| crate::renderer::composer::recut_stored_line(&para.line_segs, planned, carved))
                    {
                        plan.adopt_stored_rows(
                            rows,
                            style.map_or(0.0, |s| s.spacing_before),
                            style.map_or(0.0, |s| s.spacing_after),
                            self.dpi,
                        );
                    }
                }
            }
            Ok::<_, S::Error>(plan)
        };
        // [hwpx-cowork] 2026-11-28 줄 조각 K9d 갈래 1·2(sk17 고침): 새 두 갈래의 계획 진행 y = 앞 문단 끝(그 마지막 줄 간격·문단 아래 간격
        // 까지) — 옛 흐름은 앞 통 문단의 꼬리를 쪽 끝 맞춤용으로 트림해 두고(`vpos_prev_flow_trim_px`) 다음 문단 시작의 스냅이 되돌리는데 계획
        // 길은 그 스냅을 거치지 않는다. 저장 줄 표 문단 진입(`controls/object_place.rs` — 줄 조각)과 같은 몫을 같은 조건으로 되돌린다.
        let new_route = frame_line_without_exclusions || frame_line_stored;
        // [hwpx-cowork] 2026-11-30 K9e 갈래 1: 앞 통 문단의 글 뒤·앞 개체 항목은 건너뛴다(`inline_flow::previous_full_paragraph`).
        let restored_trim = if new_route
            && inline_flow::previous_full_paragraph(&st.current_items, paragraphs).is_some_and(|previous| previous + 1 == para_index)
        {
            // [hwpx-cowork] 2026-11-29 K9d(n40 위): 스냅이 정산하지 않은 꼬리 트림의 합 — 앞 문단 하나의 트림을 스냅 뒤에 또 더하던 것
            // (`vpos_prev_flow_trim_px`, sk19·sk20 number-bullet +660·mwmovzmt +1040)을 대신한다.
            st.vpos_pending_flow_trim_px
        } else {
            0.0
        };
        // [hwpx-cowork] 2026-11-30 K9e: 시작 증언 문(`line.inline.unwitnessed_start` — 앞이 옛 길 개체 문단이면 옛 길에 두던 것)을 지운다.
        // 한/글은 단 안 모든 문단을 같은 규칙으로 짓고 진행 y(문맥)는 앞 문단의 수용 뒤 흐름 하나다 — 앞 문단이 어느 길로
        // 놓였는지로 갈래를 나누지 않는다(K9e 갈래 1 — 저장 줄 개체 host 가 계획 길로 온 뒤 다시 지움).
        // [hwpx-cowork] 2026-11-30 K9e 갈래 1: 자기 문단 기준 자리차지 개체를 가진 저장 줄 문단은 저장 첫 줄 vpos 가 개체에 밀린 자리라 문단 위가
        // 아니다 — 표 host 의 #7351(`height_cursor` — 첫 줄 vpos 대신 앞 줄 끝)과 같은 뜻. 한/글은 앞 문단 수용 뒤 진행 y 에서 문단을 시작해
        // 개체를 놓고 줄을 그 아래로 민다. 들머리 스냅이 흐름을 그 첫 줄 자리로 앞당겼으면 계획은 스냅 앞 진행 y 에서 시작한다
        // (floats2_resaved fl2-cross-square-right 문단 31: 스냅 7920 → 11920 에서 그림을 다시 놓아 줄 15920 ↔ 한/글 2022 저장 줄 11920).
        let stored_host_start = if stored_float_host && inline_flow::topbottom_float_host_controls(para) {
            st.vpos_snap_pre_flow
                .filter(|&(pi, y)| pi == para_index && y < st.current_height)
                .map(|(_, y)| y)
        } else if stored_float_host {
            // [hwpx-cowork] 2026-12-22: 옆에 글 자리가 없는 어울림 개체(전폭 그림·'왼쪽만' 흐름의 왼쪽 개체)도 앵커 첫 줄을 개체 아래로 민다 —
            // 저장 첫 줄 vpos 는 그 밀린 자리다. 스냅 앞 진행 y 에서 지은 첫 줄이 저장 첫 줄과 같으면 그 자리가 문단 위다(저장 줄이 스스로 증언
            // — 다르면 스냅 자리 그대로). 종전에는 밀린 자리에 개체를 다시 놓아 두 번 밀었다 — 한/글 2022 regression-20261104 W-10c6ef3cb0b6
            // 재저장본: 그림 190px(문단 위 3960)·앵커 줄 24526, 종전 그림 463px·줄 45093.
            let pushed = st
                .vpos_snap_pre_flow
                .filter(|&(pi, y)| pi == para_index && y + 0.5 < st.current_height)
                .map(|(_, y)| y);
            match pushed {
                Some(y) => build(st, y, true)?
                    .filter(|plan| {
                        plan.text_rows.as_deref().and_then(|rows| rows.first()).is_some_and(|row| {
                            row.vertical_pos > 0
                                && (plan.start + crate::renderer::hwpunit_to_px(row.vertical_pos, self.dpi) - st.current_height).abs() <= 0.5
                        })
                    })
                    .map(|_| y),
                None => None,
            }
        } else {
            None
        };
        // [hwpx-cowork] 2026-11-30 K9e: 이어지는 문단 기준 자리차지 표 조각 바로 뒤 문단은 글줄 원점이 `max(단 위끝 + 앞 간격, 조각 점유 끝)` 이다
        //
        // (`paragraph::spacing::split_successor_spacing_before`)으로 앞 간격을 줄인다 — 계획은 문단 위끝을 줄인 만큼 당겨 같은 원점에 짓는다
        // (계획의 글 위끝 = 문단 위 + 문단 모양의 앞 간격). 종전에는 조각 끝(흐름) 위에 앞 간격을 그대로 더했다(mwoip342183149 쪽 176 문단 886:
        // 한/글 줄 1848 = 조각 차지 끝 ↔ 2348).
        let absorbed_spacing = super::paragraph::spacing::split_successor_spacing_before(st, para, paragraphs, spacing_before_of(para))
            .map_or_else(
                // [hwpx-cowork] 2026-12-19 E1: 조각이 아닌 자리차지 개체 띠 뒤도 옛 문단 흐름과 같은 소비(`float_successor_shared_spacing_px`).
                // 저장 줄이 있는 HWPX(한/글 저장본)에서만 — 저장 줄 없는 길은 계산 host 의 배제 띠(계획의 깎기)가 같은 일을 한다.
                || {
                    if st.profile.hwpx_stored_layout() && !st.profile.session_edited() {
                        super::paragraph::flow::float_successor_shared_spacing_px(
                            st, paragraphs, para_index, spacing_before_of(para), self.dpi,
                        )
                        .min(st.current_height + restored_trim)
                    } else {
                        0.0
                    }
                },
                |before| (spacing_before_of(para) - before).max(0.0),
            );
        let Some(mut plan) = build(st, stored_host_start.unwrap_or(st.current_height + restored_trim) - absorbed_spacing, true)? else {
            // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — line.inline.no_plan
            st.trace_fallback(para_index, "line.inline.no_plan");
            return Ok(false);
        };
        // An unchanged plain row can continue a shared cursor, but an old
        // exclusion alone does not transfer ownership from a legacy paragraph.
        // In that case its paint cursor may differ from current_height, so
        // publishing an unrelated absolute plan would rewind the next row.
        let follows_shared_rows = st
            .current_items
            .last()
            .and_then(|item| st.inline_flow_plans.get(&item.para_index()))
            .is_some_and(|previous| (previous.end - st.current_height).abs() < 0.01);
        if !table_text_rows
            && !picture_rows
            && !plan.carved
            // [hwpx-cowork] 2026-11-28 줄 조각 K9d 갈래 1: 위 갈래의 문단은 깎이지 않은 줄도 이 계획이 주인이다(앞 문단의 그리기 커서와
            // 이어지는지와 관계없이). 이 문단 자신은 저장 줄이 없어 저장 vpos 로 되감을 줄이 없다 — 앞 문단이 저장 vpos 로 그려진
            // 옛 길 문단이면 그 커서와 갈릴 수 있어(위 주석) 빌드 판정에서 볼 자리(K9d 예측 표 위험 1).
            && !((frame_line_without_exclusions || frame_line_stored) && plan.text_rows.is_some())
            // [hwpx-cowork] 2026-12-22: 자기 떠 있는 개체를 놓은 계획은 글줄이 깎이지 않아도(개체가 글줄 아래에 있거나 다음 쪽 대기열로 감) 이 계획이
            // 주인이다 — 옛 길은 개체를 글줄 뒤에 다시 쌓는다(`object.overlap.paragraph_stack`). 한/글 2022 regression-20261103 B-a027045f9de0
            // (앞 간격 825 + 세로 오프셋 2000 자리차지 그림): 앵커 2810·뒤 문단 23980 = 그림 아래끝, 종전 24790.
            // 저장 줄 문단은 저장 줄·저장 자리가 주인인 종전 길에 둔다 — 여러 줄 문단의 앵커 줄(교육 통합 시험지·issue9396), 지금 글자 크기와 다른 저장 줄
            // 높이(issue10447 문단 522), 뒤 문단의 저장 자리 맞춤(issue8759 문단 1500)이 이 계획 밖이다.
            && (plan.own_floats.is_empty() || !super::super::para_has_no_stored_line_segs(para))
            && (plan.text_rows.is_none() || !follows_shared_rows)
        {
            // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — line.inline.no_carve_or_shared_cursor
            st.trace_fallback(para_index, "line.inline.no_carve_or_shared_cursor");
            return Ok(false);
        }
        if reflow_stored_text
            && !plan.carved_by_any(
                st.unwitnessed_side_wraps
                    .iter()
                    .filter_map(|&(pi, ci)| st.placement_list.get(pi, ci).and_then(|e| e.line.as_ref())),
                column.y,
                self.dpi,
            )
        {
            // 저장 줄은 증언된 개체에 대해서는 정본이다. 증언 없는 개체와 겹칠 때만 대체한다.
            // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — line.inline.stored_wrap_witness
            st.trace_fallback(para_index, "line.inline.stored_wrap_witness");
            return Ok(false);
        }
        // 마지막 줄 뒤 간격은 다음 흐름의 전진량이다. 표 경로와 같은
        // 실제 행·개체 하단으로 수용하고, 확정 뒤에는 end 전체를 전진한다.
        // [hwpx-cowork] 2026-11-24 평문 행 plan 은 마지막 줄 하단으로 수용한다(`InlineFlowPlan::page_fit_end`).
        // [hwpx-cowork] 측정한 개체 본체를 쪽 예산에 비교하고 고정 전진은 따로 확정한다.
        let style = styles.para_styles.get(para.para_shape_id as usize);
        let spacing_before = style.map_or(0.0, |s| s.spacing_before);
        // [hwpx-cowork] 2026-11-28 단 K9d-p2a: 수용은 하나(허용치 없음 — `exceeds_row_budget`).
        let exceeds = |plan: &inline_flow::InlineFlowPlan, bottom, available| {
            plan.exceeds_row_budget(bottom, available, self.dpi)
        };
        // [hwpx-cowork] 2026-11-28 줄 조각 K9d sk20: 새 두 갈래의 통째 수용 판정도 옛 문단 흐름과 같은 결정 기록 `wholeFit`(`record_whole_fit`)을
        // 남긴다 — 각주 예약을 읽은 몸 예산 증거(x2notegrid 'following body fit decision').
        if new_route {
            let fit = plan.page_fit_end(spacing_before, self.dpi) - plan.start;
            super::paragraph::record_whole_fit(st, plan.end - plan.start, fit, fit, st.available_height(), String::new);
        }
        if exceeds(&plan, plan.page_fit_end(spacing_before, self.dpi), st.available_height()) {
            // 현재 단에 앞 행이 실제로 들어가면 문단 전체를 다음 단으로 옮기지
            // 않는다. 아직 inline plan의 부분 행 소유자가 없으므로, 제외 영역과
            // 부동 도형에 의존하지 않는 경우 기존 문단 분할 소유자에게 맡긴다.
            // 그 소유자는 측정한 줄 범위를 paint에도 전달한다.
            if picture_rows
                && !plan.carved
                && plan.floating_shapes.is_empty()
                && plan.rows.len() > 1
                && !exceeds(&plan, plan.rows[0].y + plan.rows[0].height, st.available_height())
            {
                // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — column.inline.picture_prefix_fits
                st.trace_fallback(para_index, "column.inline.picture_prefix_fits");
                return Ok(false);
            }
            // [hwpx-cowork] 2026-12-01 K9e 줄 범위: 줄마다 수용하고 넘친 줄이 이 문단 첫 줄이 아니면 문단을
            // 나눈다 — 들어간 앞 줄은 이 단에, 넘친 줄부터는 다음 단(대기 개체를 먼저 놓은 뒤)에서 잇는다. 종전에는 배제에 깎인 글 계획이
            // 넘치면 문단을 통째 다음 단으로 옮겼다(새 단 후보). 한/글 2022 값 사용자 문서 mwk6n90e88937c 문단 7: 자리차지 표 띠 위 첫 줄 쪽 0
            // 11280, 나머지 줄 쪽 4(표 조각들 뒤) 17881·19233 — 문단 17 도 같은 꼴(깎이지 않은 글 계획: 첫 줄 쪽 4 64202, 나머지 쪽 21 — 옛 문단
            // 소유자는 넘긴 단의 표 대기열을 먼저 놓지 않아 쪽 5 맨 위로 갔다). 개체를 가진 계획(개체 차례 — 문단 뒤 조판 부호 길)·각주가 든 문단·
            // 문단 보호/외톨이 줄 문단(되감기 목표 조정)은 이 갈래 밖이라 아래 옛 소유자(`text_prefix_split`)에 남는다.
            if !table_text_rows
                && !picture_rows
                && plan.boxes.is_empty()
                && plan.own_floats.is_empty()
            {
                if let Some(fitting) = plan_split_rows(st, &plan, para, styles, self.dpi) {
                    self.place_plan_rows_across_columns(
                        st, para_index, para, plan, fitting, spacing_before, styles, tables, paragraphs, storage,
                    )?;
                    if new_route {
                        st.consume_prev_flow_trim();
                    }
                    st.discard_paragraph_fit_once();
                    return Ok(true);
                }
            }
            // [hwpx-cowork] 2026-11-30 rewind (c): 종전 K4(2026-11-09) 갈래 — 어울림·자리차지 개체 host 가 넘치면 옛 길에 맡김 — 를
            // 지웠다. 들어가지 않는 개체만 다음 쪽 맨 위로 보내고 앵커 글줄·뒤 문단은 이 쪽에 두는 일(한/글 2022 회귀 20261104 W pic SQUARE
            //
            // [hwpx-cowork] 2026-11-26 R6B: 앞 문단을 줄 짓기 계획이 놓아 이어 받은(공유 커서) 평문 문단이 배제 없이(줄이 배제 없는 틀과
            // 같음) 이 단을 넘치면, 한/글처럼 들어가는 줄까지 이 단에 두고 나머지를 다음 단으로 — 쪼개는 기존 문단 소유자에
            // 맡긴다(종전: 문단 통째 다음 단). 한/글 2022 body-table-flow body-tail: 표 문단 뒤 여러 쪽 문단이 표 쪽에서 시작(33606HU).
            if !table_text_rows
                && !picture_rows
                && !plan.carved
                && plan.text_rows.is_some()
                && plan.boxes.is_empty()
                && plan.floating_shapes.is_empty()
                // [hwpx-cowork] 2026-12-22 ups093: 첫 줄부터 넘치고 제 떠 있는 개체를 가진 문단은 새 단 후보로 — 옛 문단
                // 소유자는 넘긴 단에서 글줄을 제 개체 아래로 밀지 않았다. 한/글 2022 줄 기록 issue10447 문단 271(쪽 끝에서 넘어간
                // 그림 캡션, 그림 1664 + 21689): 글줄 23353(그림 아래), 다음 문단 25853 — 종전 글줄이 그림 위에 겹치고 다음 문단 −1500.
                && (plan.own_floats.is_empty()
                    || plan.rows.first().is_some_and(|row| !exceeds(&plan, row.y + row.height, st.available_height())))
            {
                // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — column.inline.text_prefix_split
                st.trace_fallback(para_index, "column.inline.text_prefix_split");
                return Ok(false);
            }
            // 새 단 후보가 실제로 수용 가능할 때만 상태를 전진한다.
            // 한 단보다 큰 혼합 문단의 fragment owner는 아직 기존 경로에 있다.
            let Some(candidate) = build(st, 0.0, false)? else {
                // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — line.inline.no_preview_plan
                st.trace_fallback(para_index, "line.inline.no_preview_plan");
                return Ok(false);
            };
            if exceeds(&candidate, candidate.occupied_end(), st.base_available_height())
                || st.current_items.is_empty()
            {
                // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — column.inline.preview_over_budget_or_empty
                st.trace_fallback(para_index, "column.inline.preview_over_budget_or_empty");
                return Ok(false);
            }
            st.advance_column_or_new_page_with_storage(storage)?;
            // [hwpx-cowork] 2026-12-01 K9e — 대기 개체 먼저(단 처음, 첫 줄보다 먼저): 문단을 다음 단/쪽으로 넘기면 그 단의 표
            // 대기열을 먼저 놓는다(`section/flow.rs` 문단 들머리와 같은 차례). 꺼낸 조각이 단을 채워 이 문단이 들지 않으면 다시 넘긴다.
            // 한/글 2022 값 mwk6n90e88937c: 문단 15 = 쪽 4, 표(문단 3)는 쪽 5 맨 위 — 대기열을 안 비우면 문단이 조각보다 먼저 놓였다.
            // (K9e 영역 파일 — (B) 담당이 지휘 허락(12-01)으로 넣음.)
            self.drain_fill_column_entry_queue_parts(st, paragraphs, &[], styles, tables);
            let mut queue_guard = 0usize;
            while st.has_queued_table_continuations() && queue_guard < 128 {
                let fits = build(st, st.current_height, true)?
                    .is_some_and(|c| !exceeds(&c, c.occupied_end(), st.available_height()));
                if fits {
                    break;
                }
                queue_guard += 1;
                st.advance_column_or_new_page_with_storage(storage)?;
                self.drain_fill_column_entry_queue_parts(st, paragraphs, &[], styles, tables);
            }
            let Some(candidate) = build(st, st.current_height, true)? else {
                // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — line.inline.no_advanced_plan
                st.trace_fallback(para_index, "line.inline.no_advanced_plan");
                return Ok(false);
            };
            if exceeds(&candidate, candidate.occupied_end(), st.available_height()) {
                // 실제 다음 단의 폭/각주 예산이 예비 후보와 다르면 기존 분할기로 넘긴다.
                // 수용 불가능한 plan을 확정 metadata로 게시하지 않는다.
                // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — column.inline.advanced_over_budget
                st.trace_fallback(para_index, "column.inline.advanced_over_budget");
                return Ok(false);
            }
            plan = candidate;
        }
        // [hwpx-cowork] 2026-11-28 줄 조각 K9d 갈래 2(sk17 고침): 저장 줄이 승인되어 계획 줄 = 저장 줄(글 나눔·메트릭·조각 — y 만 진행 y)이면
        // 저장 사다리는 그대로 유효하다 — 확정이 켜는 '사다리 더러움'을 되돌려 뒤 문단·표의 저장 원점 읽기를 끄지 않는다(저장 줄 표 문단
        // 진입 `object_place.rs` 와 같은 처리, 옛 길도 이 문단에서 사다리를 더럽히지 않았다). sk17: 재저장본 표 조각이 다음 쪽으로 갈라짐
        // (tables11_resaved 문단 58 — 저장 사다리 되감기 `stored_reset` 를 못 타 표가 쪼개짐).
        let stored_rows_kept = frame_line_stored
            && plan.text_rows.as_deref().is_some_and(|rows| {
                rows.len() == para.line_segs.len()
                    && rows.iter().zip(&para.line_segs).all(|(row, seg)| {
                        row.text_start == seg.text_start
                            && row.line_height == seg.line_height
                            && row.text_height == seg.text_height
                            && row.baseline_distance == seg.baseline_distance
                            && row.line_spacing == seg.line_spacing
                            && row.column_start == seg.column_start
                            && row.segment_width == seg.segment_width
                    })
            });
        let ladder_dirty = st.vpos_ladder_dirty;
        if new_route {
            st.consume_prev_flow_trim();
        }
        // [hwpx-cowork] 2026-11-28 줄 조각 K9d sk20(지휘 — sk18 판정 VERDICT: 멀어짐 10계열 +660·+720·+772·+1980 …): 새 두 갈래는 계획 끝으로
        // 통째 전진하지 않고 옛 문단 흐름과 같은 '수용한 문단의 흐름 전진' 하나(`accepted_paragraph_flow` — 저장 사다리가 담은 간격을
        // 트림하고 그 몫을 다음 문단 들머리 vpos 스냅이 되돌림)를 쓴다. 입력은 계획(줄 기록)에서 같은 꼴(`FlowMetrics`)로.
        let accepted = new_route.then(|| {
            let records = plan
                .text_rows
                .as_deref()
                .map(crate::renderer::line_pieces::LineRecord::project)
                .unwrap_or_default();
            let flow = super::paragraph::metrics::FlowMetrics {
                total_height: plan.end - plan.start,
                height_for_fit: plan.page_fit_end(spacing_before, self.dpi) - plan.start,
                spacing_before: plan.text_spacing_before.unwrap_or(spacing_before),
                spacing_after: style.map_or(0.0, |s| s.spacing_after),
                line_count: records.len(),
                first_line_height: records
                    .first()
                    .map_or(0.0, |line| crate::renderer::hwpunit_to_px(line.box_height, self.dpi)),
            };
            (plan.start, super::paragraph::accepted_paragraph_flow(&*st, para, paragraphs, styles, para_index, self.dpi, flow))
        });
        st.commit_inline_flow_with_storage(para_index, para, plan, storage)?;
        if let Some((start, flow)) = accepted {
            st.settle_inline_flow_advance(start, flow);
        }
        if stored_rows_kept {
            st.record_vpos_ladder_validity(ladder_dirty);
        }
        // [hwpx-cowork] 2026-11-30 K9e: 이 문단의 옛 문단 흐름 fit 에 쓰라고 남긴 1회 몫(쪽 끝 꼬리 — `section/tail.rs` 의 안전 여유 끔·저장
        // 꼬리 하단)은 계획 길이 문단을 받았으면 여기서 버린다 — 계획의 수용은 줄 기록(`exceeds_row_budget`)이 한다. 버리지 않으면
        // 다음에 옛 길로 가는 문단(쪽이 바뀐 뒤라도)이 남의 꼬리 하단을 제 것처럼 써 쪽 예산이 부풀었다(mwmovzmt6fa5d2 3구역: 문단 417 의
        // 꼬리 몫이 두 쪽 뒤 문단 431 에 쓰여 available 706.7 → 1164.6, 17줄이 쪽 밖으로).
        st.discard_paragraph_fit_once();
        Ok(true)
    }

    /// [hwpx-cowork] 2026-12-01 K9e 줄 범위 — 문단 나눔: 계획 줄 앞 `fitting` 개를 이 단에 두고(쪽 항목 `PartialParagraph` + 줄 범위
    /// 계획 — `commit_plan_head`), 다음 단으로 넘겨 남은 줄을 잇는다(`continue_plan_rows`).
    #[allow(clippy::too_many_arguments)]
    fn place_plan_rows_across_columns<S: crate::storage::Storage>(
        &self,
        st: &mut TypesetState,
        para_index: usize,
        para: &Paragraph,
        plan: inline_flow::InlineFlowPlan,
        fitting: usize,
        spacing_before: f64,
        styles: &ResolvedStyleSet,
        tables: &[MeasuredTable],
        paragraphs: &[Paragraph],
        storage: &S,
    ) -> Result<(), S::Error> {
        let rest = crate::storage::try_clone(&plan, storage)?;
        commit_plan_head(st, para_index, para, plan, fitting, spacing_before, self.dpi, storage)?;
        self.continue_plan_rows(st, para_index, para, rest, fitting, spacing_before, styles, tables, paragraphs, storage)
    }

    ///
    /// 다음 단(표 대기열을 먼저 놓은 뒤)의 흐름 y 에서 잇는다. 줄 글 나눔·폭은 계획 그대로 — 이어지는 단에서는 줄을 그 단 쪽 배치 목록의 기록
    /// (띠)과 겹치지 않게 아래로만 민다(자리차지 — 단 전폭 띠). 남은 줄이 또 넘치면 같은 차례로 다시 나눈다. 계획의 개체(표 상자·자기
    /// 개체)는 앞 단 몫이라 이어지는 계획에는 싣지 않는다. 미실측: 이어지는 단의 폭이 달라 줄을 다시 나눠야 하는 꼴(어울림 개체 옆).
    #[allow(clippy::too_many_arguments)]
    pub(in crate::renderer::typeset) fn continue_plan_rows<S: crate::storage::Storage>(
        &self,
        st: &mut TypesetState,
        para_index: usize,
        para: &Paragraph,
        plan: inline_flow::InlineFlowPlan,
        from: usize,
        spacing_before: f64,
        styles: &ResolvedStyleSet,
        tables: &[MeasuredTable],
        paragraphs: &[Paragraph],
        storage: &S,
    ) -> Result<(), S::Error> {
        let total = plan.text_rows.as_ref().map_or(0, Vec::len);
        let before = plan.text_spacing_before.unwrap_or(spacing_before);
        let mut current = plan;
        current.boxes.clear();
        current.own_floats.clear();
        current.floating_shapes.clear();
        let mut start_row = from;
        let mut guard = 0usize;
        while start_row < total && guard <= 256 {
            guard += 1;
            st.advance_column_or_new_page_with_storage(storage)?;
            // [hwpx-cowork] 2026-12-01 K9e: 넘긴 단의 표 대기열을 줄보다 먼저 놓는다(새 단 후보 길과 같은 차례).
            self.drain_fill_column_entry_queue_parts(st, paragraphs, &[], styles, tables);
            let mut queue_guard = 0usize;
            while st.has_queued_table_continuations() && queue_guard < 128 {
                let room = st.available_height() - st.current_height;
                let next_height = current
                    .text_rows
                    .as_ref()
                    .and_then(|rows| rows.get(start_row))
                    .map_or(0.0, |row| crate::renderer::hwpunit_to_px(row.line_height, self.dpi));
                if room >= next_height {
                    break;
                }
                queue_guard += 1;
                st.advance_column_or_new_page_with_storage(storage)?;
                self.drain_fill_column_entry_queue_parts(st, paragraphs, &[], styles, tables);
            }
            // 남은 줄을 이 단 흐름 y 로 옮긴다: 줄 start_row 의 위끝 = 지금 흐름 y.
            let shift = st.current_height - row_top(&current, start_row, before, self.dpi);
            current.start += shift;
            current.end += shift;
            // 이 단의 띠(쪽 배치 목록 기록 + 쪽 기준 띠)에 걸린 줄은 띠 아래끝으로 — 그 뒤 줄도 함께 민다.
            let column = st.inline_flow_column();
            let dpi = self.dpi;
            let bands: Vec<(f64, f64)> = st
                .placement_list
                .line_exclusions()
                .map(|e| {
                    (
                        crate::renderer::hwpunit_to_px(e.vertical.start, dpi) - column.y,
                        crate::renderer::hwpunit_to_px(e.vertical.end, dpi) - column.y,
                    )
                })
                .chain(st.page_anchored_bands.iter().map(|zone| (zone.top, zone.bottom)))
                .collect();
            if let Some(rows) = current.text_rows.as_mut() {
                for index in start_row..rows.len() {
                    let top = current.start + before + crate::renderer::hwpunit_to_px(rows[index].vertical_pos, dpi);
                    let bottom = top + crate::renderer::hwpunit_to_px(rows[index].line_height, dpi);
                    let push = bands
                        .iter()
                        .filter(|(band_top, band_bottom)| top < *band_bottom - 0.01 && *band_top + 0.01 < bottom)
                        .map(|(_, band_bottom)| band_bottom - top)
                        .fold(0.0_f64, f64::max);
                    if push > 0.0 {
                        let push_hu = crate::renderer::px_to_hwpunit(push, dpi);
                        for row in rows.iter_mut().skip(index) {
                            row.vertical_pos = row.vertical_pos.saturating_add(push_hu);
                        }
                        current.end += crate::renderer::hwpunit_to_px(push_hu, dpi);
                    }
                }
            }
            // 단 맨 위에서도 한 줄이 들지 않으면 한 줄은 둔다(진행 보장 — 단 첫 줄은 넘기지 않음).
            let end_row = plan_rows_fitting(&current, start_row, spacing_before, st.available_height(), self.dpi)
                .max(start_row + 1)
                .min(total);
            let mut piece = crate::storage::try_clone(&current, storage)?;
            piece.line_range = Some((start_row, end_row));
            if end_row < total {
                // 이 단의 흐름 끝 = 마지막 든 줄 본체 아래끝(단을 넘김).
                piece.end = row_bottom(&current, end_row - 1, before, self.dpi);
            }
            st.commit_inline_flow_rows_with_storage(para_index, para, piece, start_row, end_row, storage)?;
            start_row = end_row;
        }
        Ok(())
    }

    /// [hwpx-cowork] 2026-12-01 K9e 줄 범위: 틀 길 host 줄 확정(`place_object_host_text_with_storage` 의 commit 갈래)도 한/글처럼
    /// 줄마다 수용한다 — 계획이 이 단을 넘치고 첫 줄은 들면(`plan_split_rows` — 계획 길 나눔과 같은 판정·한 단 가드) 든 앞 줄만 이 단에
    /// 확정하고 남은 줄은 다음 단(표 대기열 먼저)에서 잇는다(`continue_plan_rows`). 나눌 수 없는 꼴(각주·문단 보호·외톨이 줄 등)은 종전처럼
    /// 통째 확정. 한/글 2022 값 사용자 문서 mwoa36214251ee 구역 2 문단 419(나뉜 표 끝 조각 뒤 host 두 줄): 첫 줄(글 높이 100) 쪽 168 65257,
    /// 둘째 줄 쪽 169 0 — 종전에는 둘 다 쪽 168 에 확정해 뒤 문단이 쪽 169 에서 −1000 안팎 어긋났다. 돌려주는 값 = 마지막 몫의 흐름 끝.
    #[allow(clippy::too_many_arguments)]
    pub(in crate::renderer::typeset) fn commit_object_host_text_rows_with_storage<S: crate::storage::Storage>(
        &self,
        st: &mut TypesetState,
        para_index: usize,
        para: &Paragraph,
        styles: &ResolvedStyleSet,
        tables: &[MeasuredTable],
        paragraphs: &[Paragraph],
        line_grid: i32,
        flush_below_queued_table: bool,
        storage: &S,
    ) -> Result<Option<f64>, S::Error> {
        let mut input = st.inline_flow_input(st.current_height, true);
        input.host_text_only = true;
        input.line_grid = line_grid;
        let Some(mut plan) = plan::build_plan_with_storage(input, para, para_index, styles, tables, self.dpi, storage)? else {
            return Ok(None);
        };
        let spacing_before = styles.para_styles.get(para.para_shape_id as usize).map_or(0.0, |s| s.spacing_before);
        //
        // 맨 위, 세로 오프셋 없이) 아래의 host 줄. 문단 위 간격은 앞 쪽의 문단 시작(단 하나 채우기가 첫 줄을 받던 자리)에서 이미 쓴 몫이라 다시
        // 더하지 않고 첫 줄을 표 상자(바깥 여백 포함 — `emit.rs` 통째 표 갈래) 바로 아래에 둔다(계획 전체를 올림 — 줄끼리 간격은 그대로).
        // 한/글 2022 줄 기록 page_opening_host_below_table 구역 1 문단 11(위 간격 1200, 표 0..17201 + 바깥 여백 285 × 2): 줄 17771
        // (= 표 상자 끝), 뒤 문단 21371 — 이 갈래 전에는 줄 18971 · 뒤 문단 22571. 시험지 probe_objects_splithost_overflow 의
        // flowWithText 0 사례(위 간격 0)는 이 올림이 0 이라 그대로.
        if flush_below_queued_table {
            let before = plan.text_spacing_before.unwrap_or(spacing_before);
            // [hwpx-cowork] 2026-12-13: 줄 위끝 = max(상자 끝, 단 위끝 + 앞 간격) — 상자가 앞 간격보다 낮으면 앞 간격까지만 올린다.
            let lift = (row_top(&plan, 0, before, self.dpi) - st.current_height.max(before)).clamp(0.0, before);
            if lift > 0.0 {
                plan.relative_to(0.0, lift);
            }
        }
        if plan.exceeds_row_budget(plan.page_fit_end(spacing_before, self.dpi), st.available_height(), self.dpi) {
            if let Some(fitting) = plan_split_rows(st, &plan, para, styles, self.dpi) {
                self.place_plan_rows_across_columns(
                    st, para_index, para, plan, fitting, spacing_before, styles, tables, paragraphs, storage,
                )?;
                return Ok(Some(st.current_height));
            }
            // [hwpx-cowork] 2026-12-08 첫 줄 한/글 차례 — 줄 고리(단 하나 채우기 → 되감기)는 단 수와 상관없이 줄마다 받고, 이 단에 안 드는 줄부터
            // 다음 단/쪽(그 단의 표 대기열 다음 쪽 대기열 넣기를 먼저 — 대기 개체 먼저 놓기)으로 넘긴다. 첫 줄조차 안 들면(단에 이미 내용이 있을 때) 모든 줄이 다음 단이다.
            // 한/글 2022 줄 기록 fl_col: k5·k7~k9(2단 단 끝 머리 행 조각) host 0~2번 줄 2단 0·1980·3960 · k6(머리 행 되풀이 0 — 표 통째
            // 대기) 같은 자리 · k10·fl_geom g5(1단) 다음 쪽 이어짐(141, h4000) 아래 4282·6262. 종전에는 다단이면 나누지 않고(`plan_split_rows`
            // 1단 가드), 첫 줄이 안 들면 통째로 이 단 바닥 밖에 확정했다.
            if let Some(fitting) = host_plan_split_rows_any_column(st, &plan, para, styles, self.dpi) {
                if fitting > 0 {
                    self.place_plan_rows_across_columns(
                        st, para_index, para, plan, fitting, spacing_before, styles, tables, paragraphs, storage,
                    )?;
                } else {
                    self.continue_plan_rows(st, para_index, para, plan, 0, spacing_before, styles, tables, paragraphs, storage)?;
                }
                return Ok(Some(st.current_height));
            }
        }
        let end = plan.end;
        st.commit_inline_flow_with_storage(para_index, para, plan, storage)?;
        Ok(Some(end))
    }

    ///
    /// 나뉘는 자리차지 표 위에 앞 줄 `[0, from)` 을 이미 확정하고 끝 조각 아래(`st.current_height`)에서
    /// 남은 host 줄 `[from, total)` 을 잇는다. 첫 몫이 끝 조각 남은 높이에 안 들어가면(`end_row == from`)
    /// 다음 단/쪽으로 넘겨 `continue_plan_rows` 로 잇는다.
    #[allow(clippy::too_many_arguments)]
    pub(in crate::renderer::typeset) fn commit_object_host_tail_rows_with_storage<S: crate::storage::Storage>(
        &self,
        st: &mut TypesetState,
        para_index: usize,
        para: &Paragraph,
        mut plan: inline_flow::InlineFlowPlan,
        from: usize,
        spacing_before: f64,
        styles: &ResolvedStyleSet,
        tables: &[MeasuredTable],
        paragraphs: &[Paragraph],
        storage: &S,
    ) -> Result<f64, S::Error> {
        let total = plan.text_rows.as_ref().map_or(0, Vec::len);
        if from >= total {
            return Ok(st.current_height);
        }
        let before = plan.text_spacing_before.unwrap_or(spacing_before);
        plan.boxes.clear();
        plan.own_floats.clear();
        plan.floating_shapes.clear();
        let shift = st.current_height - row_top(&plan, from, before, self.dpi);
        plan.start += shift;
        plan.end += shift;
        let column = st.inline_flow_column();
        let dpi = self.dpi;
        let bands: Vec<(f64, f64)> = st
            .placement_list
            .line_exclusions()
            .map(|e| {
                (
                    crate::renderer::hwpunit_to_px(e.vertical.start, dpi) - column.y,
                    crate::renderer::hwpunit_to_px(e.vertical.end, dpi) - column.y,
                )
            })
            .chain(st.page_anchored_bands.iter().map(|zone| (zone.top, zone.bottom)))
            .collect();
        if let Some(rows) = plan.text_rows.as_mut() {
            for index in from..rows.len() {
                let top = plan.start + before + crate::renderer::hwpunit_to_px(rows[index].vertical_pos, dpi);
                let bottom = top + crate::renderer::hwpunit_to_px(rows[index].line_height, dpi);
                let push = bands
                    .iter()
                    .filter(|(band_top, band_bottom)| top < *band_bottom - 0.01 && *band_top + 0.01 < bottom)
                    .map(|(_, band_bottom)| band_bottom - top)
                    .fold(0.0_f64, f64::max);
                if push > 0.0 {
                    let push_hu = crate::renderer::px_to_hwpunit(push, dpi);
                    for row in rows.iter_mut().skip(index) {
                        row.vertical_pos = row.vertical_pos.saturating_add(push_hu);
                    }
                    plan.end += crate::renderer::hwpunit_to_px(push_hu, dpi);
                }
            }
        }
        let fitting_end = plan_rows_fitting(&plan, from, spacing_before, st.available_height(), self.dpi).min(total);
        if fitting_end == from && !st.current_items.is_empty() {
            self.continue_plan_rows(st, para_index, para, plan, from, spacing_before, styles, tables, paragraphs, storage)?;
            return Ok(st.current_height);
        }
        let end_row = fitting_end.max(from + 1).min(total);
        let mut piece = crate::storage::try_clone(&plan, storage)?;
        piece.line_range = Some((from, end_row));
        if end_row < total {
            piece.end = row_bottom(&plan, end_row - 1, before, self.dpi);
        }
        st.commit_inline_flow_rows_with_storage(para_index, para, piece, from, end_row, storage)?;
        if end_row < total {
            self.continue_plan_rows(st, para_index, para, plan, end_row, spacing_before, styles, tables, paragraphs, storage)?;
        }
        Ok(st.current_height)
    }

    ///
    /// (표 조각 표 조각·순차 고리 형제 그림)를 모두 쪽 배치 목록에 놓은 뒤, 지금 흐름 y 에서 이 문단의 글줄만 짓는다 — 줄은 목록의 기록(표 조각
    /// `register_topbottom_table_fragment`·그림)을 피해 개체 아래로 밀리고, 흐름 끝은 마지막 줄 기록 끝 + 문단 아래 간격 한 번(`plan.end`).
    /// 돌려주는 값 = 흐름 끝(단 상대 px). 확정하면(`commit`) 문단 항목(FullParagraph)과 계획(`inline_flow_plans` — 그리기가 줄 자리를
    /// 읽음)을 남기고 흐름을 그 끝으로 둔다. 확정하지 않으면 끝만 돌려준다(부르는 쪽이 견줌). 개체 높이를 흐름에 따로 더하는 옛 셈(표 조각 emit 끝 조각·통째 표 advance,
    /// `place_table_with_text` 의 표 앞 글 줄 모형, 순차 고리 형제 그림 전진)은 부르는 쪽(표 조각·개체)이 이 함수로 바꿀 때 지운다.
    /// 계획을 못 지으면(문단 모양·줄 상자) `None` — 부르는 쪽 옛 길 그대로.
    #[allow(dead_code)] // K13b(표 조각 emit·place_table_with_text)가 부르기 전까지
    #[allow(clippy::too_many_arguments)]
    pub(in crate::renderer::typeset) fn place_object_host_text_with_storage<S: crate::storage::Storage>(
        &self,
        st: &mut TypesetState,
        para_index: usize,
        para: &Paragraph,
        styles: &ResolvedStyleSet,
        tables: &[MeasuredTable],
        line_grid: i32,
        commit: bool,
        storage: &S,
    ) -> Result<Option<f64>, S::Error> {
        let mut input = st.inline_flow_input(st.current_height, true);
        input.host_text_only = true;
        input.line_grid = line_grid;
        let Some(plan) = plan::build_plan_with_storage(input, para, para_index, styles, tables, self.dpi, storage)? else {
            return Ok(None);
        };
        let end = plan.end;
        if commit {
            st.commit_inline_flow_with_storage(para_index, para, plan, storage)?;
        }
        Ok(Some(end))
    }
}

/// [hwpx-cowork] 2026-12-01 K9e 줄 범위: 계획 줄 i 의 위끝(단 상대 px) — 그리기(`layout_composed_paragraph_in_frame` physical rows)와 같은 식.
fn row_top(plan: &inline_flow::InlineFlowPlan, index: usize, before: f64, dpi: f64) -> f64 {
    let vpos = plan.text_rows.as_ref().and_then(|rows| rows.get(index)).map_or(0, |row| row.vertical_pos);
    plan.start + before + crate::renderer::hwpunit_to_px(vpos, dpi)
}

/// 계획 줄 i 의 본체 아래끝(단 상대 px — `LineCell.body`, `InlineFlowPlan::page_fit_end` 와 같은 값).
fn row_bottom(plan: &inline_flow::InlineFlowPlan, index: usize, before: f64, dpi: f64) -> f64 {
    let Some(row) = plan.text_rows.as_ref().and_then(|rows| rows.get(index)) else {
        return plan.start;
    };
    let body = plan.text_line_body.get(index).copied().unwrap_or(row.line_height);
    plan.start + before + crate::renderer::hwpunit_to_px(row.vertical_pos.saturating_add(body), dpi)
}

/// 줄 `from` 부터 이 단에 드는(본체 아래끝 < 한계) 앞 줄들의 끝 번호(줄 번호, 배타). 줄 `from` 이 안 들면 `from`.
fn plan_rows_fitting(plan: &inline_flow::InlineFlowPlan, from: usize, spacing_before: f64, available: f64, dpi: f64) -> usize {
    let before = plan.text_spacing_before.unwrap_or(spacing_before);
    let total = plan.text_rows.as_ref().map_or(0, Vec::len);
    let mut end = from;
    while end < total && !plan.exceeds_row_budget(row_bottom(plan, end, before, dpi), available, dpi) {
        end += 1;
    }
    end
}

/// [hwpx-cowork] 2026-12-01 K9e 줄 범위: 계획의 앞 줄 `[0, fitting)` 만 이 단에 확정한다(쪽 항목 `PartialParagraph`, 흐름 = 마지막 든 줄
/// 본체 아래끝). 계획의 개체(표 상자·자기 개체)는 이 몫에 남는다 — 개체 기록을 목록에 끼우는 일은 부르는 쪽.
#[allow(clippy::too_many_arguments)]
pub(in crate::renderer::typeset) fn commit_plan_head<S: crate::storage::Storage>(
    st: &mut TypesetState,
    para_index: usize,
    para: &Paragraph,
    plan: inline_flow::InlineFlowPlan,
    fitting: usize,
    spacing_before: f64,
    dpi: f64,
    storage: &S,
) -> Result<(), S::Error> {
    let before = plan.text_spacing_before.unwrap_or(spacing_before);
    let mut head = plan;
    head.line_range = Some((0, fitting));
    head.end = row_bottom(&head, fitting.saturating_sub(1), before, dpi);
    st.commit_inline_flow_rows_with_storage(para_index, para, head, 0, fitting, storage)
}

/// [hwpx-cowork] 2026-12-01 K9e 줄 범위: 넘친 계획을 줄 고리처럼 나눌 수 있으면 이 단에 드는 앞 줄 수(1 이상, 전체 미만). 글 줄 계획
/// (`text_rows`)만, 문단 보호·외톨이 줄 문단(되감기 목표 조정)·각주가 든 문단·도형 풀이(`floating_shapes`)·다음 쪽 대기열 개체가 있는
/// 계획은 나누지 않는다(미실측).
///
/// [hwpx-cowork] 2026-12-01 K9e 가드: 한 단 구역에서만 나눈다 — 이어지는 줄은 앞 단 계획의 글 나눔·폭을 그대로 쓰므로, 폭이 다른 단(다단 쪽의
/// 둘째 단 → 다음 쪽 첫 단)으로 넘기면 줄 폭이 앞 단 것으로 남는다(시험지 note_refill_2col-merged-12000-w28000 쪽 3: 단 폭 36333 에 17284 폭 줄).
/// 다단에서 넘긴 단 폭으로 다시 짓는 일(line_build 이어 짓기)은 남은 일이다 — 그때까지 다단은 기존 길.
/// [hwpx-cowork] 2026-12-08 첫 줄 한/글 차례: 틀 길 host 줄 확정의 줄 나눔(되감기 — 단 수와 상관없음). `plan_split_rows` 와 같은 가드에서
/// 1단 가드만 뺐고, 첫 줄조차 이 단에 안 들면 0 을 돌려준다(단에 내용이 있을 때만 — 빈 단이면 한 줄은 둔다는 진행 보장 쪽이라 `None`).
pub(in crate::renderer::typeset) fn host_plan_split_rows_any_column(
    st: &TypesetState,
    plan: &inline_flow::InlineFlowPlan,
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    dpi: f64,
) -> Option<usize> {
    let available = st.available_height();
    let style = styles.para_styles.get(para.para_shape_id as usize)?;
    if plan.text_rows.is_none()
        || !plan.rows.is_empty()
        || !plan.floating_shapes.is_empty()
        || plan.square_host_control.is_some()
        || plan.own_floats.iter().any(|own| own.deferred)
        || style.keep_lines
        || style.widow_orphan
        || para.controls.iter().any(|c| matches!(c, Control::Footnote(_) | Control::Endnote(_)))
    {
        return None;
    }
    let total = plan.text_rows.as_ref().map_or(0, Vec::len);
    let fitting = plan_rows_fitting(plan, 0, style.spacing_before, available, dpi);
    if fitting == 0 {
        return (!st.current_items.is_empty() && total > 0).then_some(0);
    }
    (fitting < total).then_some(fitting)
}

pub(in crate::renderer::typeset) fn plan_split_rows(
    st: &TypesetState,
    plan: &inline_flow::InlineFlowPlan,
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    dpi: f64,
) -> Option<usize> {
    let available = st.available_height();
    let style = styles.para_styles.get(para.para_shape_id as usize)?;
    if st.col_count != 1
        || plan.text_rows.is_none()
        || !plan.rows.is_empty()
        || !plan.floating_shapes.is_empty()
        || plan.square_host_control.is_some()
        || plan.own_floats.iter().any(|own| own.deferred)
        || style.keep_lines
        || style.widow_orphan
        || para.controls.iter().any(|c| matches!(c, Control::Footnote(_) | Control::Endnote(_)))
    {
        return None;
    }
    let total = plan.text_rows.as_ref().map_or(0, Vec::len);
    let fitting = plan_rows_fitting(plan, 0, style.spacing_before, available, dpi);
    (fitting >= 1 && fitting < total).then_some(fitting)
}
