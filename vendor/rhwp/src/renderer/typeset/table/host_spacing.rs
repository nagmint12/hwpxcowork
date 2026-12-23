//! 표 호스트 문단 간격 Query. 흐름용 after와 fit용 after를 구분해 보존한다.
//! 기존 호환 조건을 이동할 뿐 새 조판 규칙이나 페이지 상태 변경을 도입하지 않는다.

use crate::model::{paragraph::Paragraph, provenance::LayoutCompatibilityProfile, table::Table};
use crate::renderer::composer::ComposedParagraph;
use crate::renderer::float_placement::{
    is_para_topbottom_float, native_empty_host_rowbreak_line_advance_hu, signed_hwpunit,
    square_float_outer_margin_top_hu, stored_empty_anchor_band_host_line_advance_hu,
};
use crate::renderer::hwpunit_to_px;
use crate::renderer::style_resolver::ResolvedStyleSet;
use crate::renderer::typeset::{
    para_has_non_whitespace_text, para_is_empty_tac_table_anchor,
    para_is_empty_topbottom_table_anchor, HostSpacing,
};

pub(super) struct HostSpacingInput<'a> {
    pub(super) para: &'a Paragraph,
    pub(super) ctrl_idx: usize,
    pub(super) table: &'a Table,
    pub(super) styles: &'a ResolvedStyleSet,
    pub(super) composed: Option<&'a ComposedParagraph>,
    pub(super) next_para: Option<&'a Paragraph>,
    pub(super) is_column_top: bool,
    pub(super) is_tac: bool,
    pub(super) render_host: Option<crate::renderer::render_normalization::TableHostProjection>,
    /// [hwpx-cowork] 2026-11-10 현재 단 폭(px). 저장 줄 없는 빈 host 의 전폭 어울림 표 판정
    /// (`unstored_empty_square_table_host_geometry_px`)에 쓴다. 단을 모르는 호출은 None — 종전 규칙.
    pub(super) column_width_px: Option<f64>,
    /// [hwpx-cowork] 2026-11-30 K9e: 잰 표 높이(px, `MeasuredTable::total_height`). 저장 `sz` 높이는 1 같은
    /// 자리표일 수 있어 차지 아래끝은 잰 높이로 센다(객체 기록의 sz 도 잰 높이). 없으면 `common.height`.
    pub(super) table_height_px: Option<f64>,
}

pub(super) struct HostSpacingResult {
    pub(super) host_spacing: HostSpacing,
    pub(super) strict_following_plain_text_fit: bool,
}

pub(super) fn resolve(
    input: HostSpacingInput<'_>,
    dpi: f64,
    profile: impl Fn() -> LayoutCompatibilityProfile,
) -> HostSpacingResult {
    let HostSpacingInput {
        para,
        ctrl_idx,
        table,
        styles,
        composed,
        next_para,
        is_column_top,
        is_tac,
        render_host,
        column_width_px,
        table_height_px,
    } = input;
    // [#1880] 자리차지(TopAndBottom) 판정: 종전 원시 attr 비트((attr>>21)&7==1)는
    // HWPX 파스가 table.attr 를 미채움(bit0 만 미러, section.rs:1831)이라 항상
    // false, HWP5 재파스는 원시 attr 전체(control.rs:153)라 true — 같은 IR 의
    // convert-HWP(is_hwpx_variant) 재파스에서 host_spacing.before 가 sb 를 잃어
    // defer 가드가 플립됐다(2780073 pi=2/4/6 host_before 6.7↔0.0px, 3075729
    // oracle p13→p12). 의미 필드 + 소스 게이트로 교체: native 는 비트⇔열거형
    // 전단사(shape.rs:394)로 불변, 순수 HWPX 는 종전에도 미진입으로 불변,
    // convert-HWP 만 HWPX 렌더 경로로 정합된다(#1886 origin 전달의 연장).
    let table_wrap_take_place = !profile().hwpx_stored_layout()
        && matches!(
            table.common.text_wrap,
            crate::model::shape::TextWrap::TopAndBottom
        );

    // host_spacing 계산 — layout과 동일한 규칙
    let para_style_id = composed
        .map(|c| c.para_style_id as usize)
        .unwrap_or(para.para_shape_id as usize);
    let para_style = styles.para_styles.get(para_style_id);
    let sb = para_style.map(|s| s.spacing_before).unwrap_or(0.0);
    // [hwpx-cowork] 표의 물리 하단과 호스트 글줄의 아래 간격은 별도다.
    // 문단 간격은 마지막 글줄에서 한 번만 적용한다(한/글 2022의 단일·복수 표).
    let sa = if render_host.is_some_and(|h| h.absorbs_spacing_after)
        || (crate::renderer::float_placement::computed_empty_float_line_owns_spacing(para)
            // 세로 틈 없는 단독 표는 본문 폭을 다 막아 빈 줄도 표 뒤에 놓일 수 있다.
            // 통째 배치에서는 그 줄이 소유한 기존 종료 간격을 보존한다.
            && (para.controls.len() > 1 || signed_hwpunit(table.common.vertical_offset) > 0))
    {
        0.0
    } else {
        para_style.map_or(0.0, |style| style.spacing_after)
    };

    // [hwpx-cowork] Measurement and paint consume the same physical frame for
    // a saved Square table whose invisible host is already covered by it.
    if let Some((before, after)) = crate::renderer::float_placement::stored_square_absorbed_host_insets_hu(
        profile().hwpx_stored_layout() && !profile().session_edited(),
        para, table, next_para,
        para_style.is_some_and(|s| s.head_type != crate::model::style::HeadType::None),
    ) {
        return HostSpacingResult {
            host_spacing: HostSpacing {
                before: hwpunit_to_px(before, dpi), after: hwpunit_to_px(after, dpi),
                // [hwpx-cowork] The saved physical frame owns offset/margins, not host text spacing.
                column_top_before: hwpunit_to_px(before, dpi),
                host_line_spacing: 0.0,
                terminal_outer_bottom_flow: hwpunit_to_px(after, dpi),
                spacing_after_only: 0.0, after_for_fit: hwpunit_to_px(after, dpi),
                before_vertical_offset: 0.0,
            },
            strict_following_plain_text_fit: false,
        };
    }

    // [hwpx-cowork] 2026-11-10 저장 줄 없는 빈 host 의 전폭 어울림 표는 host 빈 줄이 흐름을 차지하지 않는다 —
    // 개체 상자(세로 오프셋 + 위 바깥여백, 표, 아래 바깥여백[+ 장식 host 의 표 아래 줄])가 곧 host 의 간격이다.
    // 그리기(`layout_table_control_block`·`layout_table_item`)와 조판(`place_table_with_text`)이 같은 helper 값을
    // 소비한다. 종전에는 위 여백을 `table_total` 과 helper 갈래에 두 번, host 줄간격(880)을 조판·그리기 모두에 더 넣었다.
    // 한/글 2022: W 본문·다단 tbl·tblNone SQUARE top/mid/next 빈 host 생성본 — 다음 문단 = host 위 + 283 + 30000 + 283
    // (34526), 여백 0 변형 = host 위 + 30000(33960).
    if let Some((table_top, below)) = (!is_tac)
        .then_some(column_width_px)
        .flatten()
        .and_then(|width| {
            crate::renderer::unstored_empty_square_table_host_geometry_px(
                para, table, width, styles, para_style, dpi,
            )
        })
    {
        // [hwpx-cowork] 2026-11-30 K9e: 다음 문단 = max(host 줄 끝 + 문단 뒤 간격, 개체 차지 아래끝).
        // 차지 = 세로 오프셋 + 위 바깥 여백 + 표 + 아래 바깥 여백(occupied_box — 차지 = 안쪽 + 위아래 바깥 여백).
        // host 빈 줄이 표 아래로 내려가는 꼴(장식·공백 host — `below` 에 줄이 들어 있음)은 그 줄 뒤에 간격이 붙고,
        // 표만 가진 빈 host 는 줄이 host 위끝(앵커 자리)에 남아 간격이 그 줄 끝에 붙는다 — 표 아래에 다시 더하지 않는다.
        // 사용자 문서 mwu2xx 구역 3 문단 114(SQUARE 표, 문단 뒤 1000): 한/글 다음 문단 = host + 281 + 15914, 종전 +1000.
        let outer_bottom_px = hwpunit_to_px(table.outer_margin_bottom as i32, dpi);
        let host_line_below = below > outer_bottom_px + 0.01;
        let after = if host_line_below {
            sa + below
        } else {
            let host_line_end = crate::renderer::unstored_empty_host_line_advance_px(para, styles, para_style)
                .unwrap_or(0.0)
                + sa;
            let occupied_bottom = table_top
                + table_height_px.unwrap_or_else(|| hwpunit_to_px(table.common.height as i32, dpi))
                + below;
            below + (host_line_end - occupied_bottom).max(0.0)
        };
        // [hwpx-cowork] 2026-12-01 K9e: 들여쓰기 양수로 표 아래에 내려간 빈 앵커 줄(`line_pieces::empty_anchor_pushed_by_indent`)의 쪽 끝 수용은
        // 그 줄 본체 아래끝까지만이다(줄 간격·문단 뒤 간격은 다음 흐름 몫). 한/글 2022 값 사용자 문서 mwu2xx1g9127bb
        // 구역 3 문단 158: 표 7740..50862 + 앵커 줄 50862..51962 = 쪽 사용 51962 ≤ 본문 53003 — 줄 간격 1100·문단 뒤 간격까지 세면 넘쳐 표가
        // 나뉘는 길로 갔다. 실측이 이 꼴(표만 가진 빈 host)뿐이라 장식·공백 host 의 줄은 종전 셈 그대로.
        let pushed_line_fit = host_line_below
            && para.text.is_empty()
            && para
                .controls
                .iter()
                .position(|control| matches!(control, crate::model::control::Control::Table(t) if std::ptr::eq(t.as_ref(), table)))
                .is_some_and(|index| crate::renderer::line_pieces::empty_anchor_pushed_by_indent(para, index, styles))
            && para.controls.iter().all(|control| matches!(control, crate::model::control::Control::Table(_)));
        let after_for_fit = if pushed_line_fit {
            crate::renderer::unstored_empty_host_line_metrics_px(para, styles, para_style)
                .map_or(after, |(height, _)| outer_bottom_px + height)
        } else {
            after
        };
        return HostSpacingResult {
            host_spacing: HostSpacing {
                before: table_top,
                after,
                column_top_before: table_top,
                host_line_spacing: 0.0,
                spacing_after_only: after - below,
                terminal_outer_bottom_flow: 0.0,
                after_for_fit,
                // [hwpx-cowork] 2026-11-26 R7A: `table_top` = 세로 오프셋 + 위 바깥 여백 — 오프셋 몫을 따로 알린다.
                before_vertical_offset: hwpunit_to_px((table.common.vertical_offset as i32).max(0), dpi),
            },
            strict_following_plain_text_fit: false,
        };
    }

    // [#2195 stage50 실험] 자리차지(TopAndBottom) 표도 outer_margin_top 계상 —
    // 86712 구분선 표(566HU) 한글 PDF 괘선 실측: 상단 마진 7.55px 포함.
    // 절대 위치 표의 뒤 본문은 별도 PartialParagraph가 줄간격을 소비한다.
    // 표 예약에는 host 줄간격 대신 실제 바깥 여백을 사용한다.
    let absolute_table_with_post_text = !is_tac
        && matches!(
            table.common.text_wrap,
            crate::model::shape::TextWrap::TopAndBottom
        )
        && matches!(
            table.common.vert_rel_to,
            crate::model::shape::VertRelTo::Page | crate::model::shape::VertRelTo::Paper
        )
        && para_has_non_whitespace_text(para)
        && signed_hwpunit(table.common.vertical_offset) <= 0
        && para
            .controls
            .iter()
            .filter(|control| matches!(control, crate::model::control::Control::Table(_)))
            .count()
            == 1;
    // [hwpx-cowork] 2026-12-09 held-cases: 나눔 길로 온 쪽 기준 자리차지 띠 표(본문을 넘는 나뉘는 표 — `section.rs` 의 `page_band_splits`)의
    // 차지 상자도 바깥 위·아래 여백까지다. 한/글 2022 실측 fl_rel e-page-tb-split-f0(원본·재저장 같음): 첫 조각 2228 = 1945 + 283,
    // 이어진 조각 283..22133, host 1번 줄 22416 = 22133 + 283.
    let page_topbottom_split = !is_tac
        && crate::renderer::typeset::page_topbottom_split_kind(table)
        && crate::renderer::float_placement::page_band_table(para).is_some();
    let empty_square_outer_top = square_float_outer_margin_top_hu(table)
        .filter(|_| !crate::renderer::typeset::para_has_visible_text(para));
    let outer_top =
        if is_tac || is_para_topbottom_float(&table.common) || absolute_table_with_post_text || page_topbottom_split {
            hwpunit_to_px(table.outer_margin_top as i32, dpi)
        } else {
            empty_square_outer_top.map_or(0.0, |margin| hwpunit_to_px(margin, dpi))
        };
    // [Task #1841] visible-host 자리차지(TopAndBottom) 표는 outer_margin_bottom 을
    // 후속 재개 간격에 포함한다 (layout 재개 y 가산과 대칭 — 렌더/pagination 정합).
    // 한글 실측: 표 하단→첫 줄 gap 한글 18.7pt = rhwp 10.2pt + outer_bottom 8.5pt
    // (결재문서 헤더 표 852HU 계열, 동작소방서 36385142/관악소방서 36389312).
    // 전면(모든 비-TAC) 적용은 한컴 핀 테스트(1086/1156/1692 쪽수·분할)와 충돌 —
    // 렌더 좌표가 실제로 바뀌는 visible-host float 형상으로 한정한다.
    // [hwpx-cowork] 2026-11-24 저장 줄 없는 공백뿐 host 도 글 있는 host(`para_float_host_has_text`).
    let is_visible_host_float =
        is_para_topbottom_float(&table.common) && crate::renderer::float_placement::para_float_host_has_text(para);
    // [#2195 stage58] 빈 호스트 자리차지 표의 bottom margin 은 **흐름 전용** —
    // 다음 항목 간격에는 계상(86712 구분선 7.55px, 한글 괘선 실측)하되 표 자체의
    // 페이지 적합 판정에서는 제외(trailing 간격 면제 — hwpspec 178쪽 핀 #1086).
    let is_empty_host_float =
        is_para_topbottom_float(&table.common) && !crate::renderer::float_placement::para_float_host_has_text(para);
    let outer_bottom = if is_tac || is_visible_host_float || absolute_table_with_post_text || page_topbottom_split {
        hwpunit_to_px(table.outer_margin_bottom as i32, dpi)
    } else if is_empty_host_float {
        hwpunit_to_px(table.outer_margin_bottom as i32, dpi)
    } else {
        0.0
    };
    // #2439: native HWP can encode a single positive-offset empty-host RowBreak table as
    // `painted table + stored empty host line advance`, followed by an ordinary signature.
    // The generic empty-anchor rule intentionally suppresses the host line spacing
    // (#1147/#1836). This narrower native signature proves that the full stored line
    // advance plus the positive visual offset is part of the flow boundary. Keep the gate
    // narrow: the broad `v_off + margin` experiment is disproven by #2097.
    let positive_empty_host_rowbreak_tail = native_empty_host_rowbreak_line_advance_hu(
        profile().hwp5_stored_pagination_layout(),
        para,
        table,
        next_para,
    )
    .map(|line_advance| {
        hwpunit_to_px(line_advance, dpi)
            + hwpunit_to_px(signed_hwpunit(table.common.vertical_offset).max(0), dpi)
    })
    .unwrap_or(0.0);
    let strict_following_plain_text_fit = positive_empty_host_rowbreak_tail > 0.0;
    // [#2195 stage59] 빈 호스트 자리차지 표의 bottom margin fit 계상 판별:
    // 호스트가 **저장 lineseg 보유**(한컴 기계산 문서, hwpspec #1086 178쪽 핀)면
    // 저장 기하 신뢰 - fit 제외(흐름 전용). **NO_LS**(생성계, 86712 표182)는
    // 재계산 - fit 포함. #2195 의 저장 보존 vs NO_LS 재계산 원칙과 동일 축.
    let outer_bottom_flow_only = if !is_tac
        && is_empty_host_float
        && !para.line_segs.is_empty()
        && positive_empty_host_rowbreak_tail <= 0.0
    {
        outer_bottom
    } else {
        0.0
    };

    // 비-TAC 표: 호스트 문단의 trailing line_spacing도 포함
    // [Task #874 #7] 비-TAC 1×1 placeholder 표 (paras=1 text-only) 는 host
    // line_spacing 을 더하지 않는다. 한컴은 표 outer_margin_bottom 만 사용 (호스트
    // 문단 line_spacing 은 본문 라인 간 간격 의미). aift.hwp p21 표 pi=268
    // ("협업 시스템 구성도 이미지") 직후 pi=284 ("코멘트 스레드 관리...") 가
    // 9.6 px 만큼 다음 페이지로 밀려나는 문제 해결.
    let is_single_cell_placeholder = !is_tac
        && table.row_count == 1
        && table.col_count == 1
        && table.cells.len() == 1
        && table
            .cells
            .first()
            .map(|c| {
                c.paragraphs
                    .iter()
                    .all(|p| p.controls.is_empty() && p.line_segs.len() <= 1)
            })
            .unwrap_or(false);
    // [Task #1147] 빈 앵커 wrap=TopAndBottom 비-TAC 표 + 다음이 일반 문단:
    //   host_line_spacing 을 0 으로 억제한다 (빈 앵커 vpos 가 이미 갭을 인코딩해
    //   별도 가산 시 page overflow).
    // [Task #1133] 단, 다음도 빈 앵커 TopAndBottom 표이면 host_line_spacing 이
    //   표-표 사이 간격이므로 보존.
    // [Task #1836] 종전 `is_hwpx_source` 게이트 제거 — 이 억제는 렌더 경로
    //   (layout.rs suppress_empty_anchor_spacing = is_current_empty_para_float,
    //   소스 무관)와 대칭이어야 한다. HWPX 만 억제하면 typeset pagination(HWP5
    //   재파스는 미억제, host_sp +12px phantom)이 layout 렌더(소스 무관 억제,
    //   가시 위치 동일)와 어긋나 라운드트립 쪽나눔이 뒤집힌다 (seoul_0776 p2→p3
    //   1줄 이월; #1763 clamp 가 누적을 razor-thin 경계로 옮겨 노출). #1809/#1841
    //   과 동일 소스 무관화. #1147 원 케이스(HWPX)는 억제 유지되어 불변.
    // [Task #1863] 소스 무관화가 native HWP5 표-표 스택을 깨뜨리는 케이스 보정:
    //   다음 문단이 빈 TAC-표 앵커여도 #1133 과 같은 표 스택이므로 보존한다
    //   (rowbreak-problem-pages.hwp sec1 pi=2→pi=3, 1200HU 가 한컴 페이지 채움에
    //   실제 계상되는 간격 — 억제 시 p12 PartialTable 42.5px overflow).
    let is_topbottom_empty_anchor = !is_tac
        && matches!(
            table.common.text_wrap,
            crate::model::shape::TextWrap::TopAndBottom
        )
        && para.text.is_empty();
    let next_is_empty_table_anchor = next_para
        .map(|p| {
            let is_table_anchor =
                para_is_empty_topbottom_table_anchor(p) || para_is_empty_tac_table_anchor(p);
            // A source page reset is not a same-frame table stack. Its next
            // empty anchor belongs after this table's continuation, so it
            // cannot authenticate leading/trailing host spacing on this page.
            // Preserve the stack rule for edited/reflowed or synthetic input.
            let source_frame_reset = profile().hwp5_stored_pagination_layout()
                && !profile().session_edited()
                && crate::renderer::stored_float_anchor::stored_anchor_successor_rewinds(para, p);
            is_table_anchor && !source_frame_reset
        })
        .unwrap_or(false);
    // [hwpx-cowork] 2026-12-21 E-next(E-4 연쇄 갈래 1): HWPX 빈 앵커 문단 기준 자리차지 표 스택은 홀로 선 빈 앵커와 같게 억제한다 —
    // 앞 간격을 표 위에 더하지 않고(아래 `before`) host 줄 간격을 표 뒤 몫에 넣지 않는다(띠 끝 = 바깥 상자 아래끝). 근거·범위는
    // `float_placement::hwpx_empty_para_float_anchor_stack`(한/글 2022 e3chain 실측, HWP5 계보 스택 규칙은 그대로).
    let hwpx_float_stack = crate::renderer::float_placement::hwpx_empty_para_float_anchor_stack(
        profile(),
        para,
        table,
        next_para,
    );
    let suppress_empty_anchor_spacing =
        is_topbottom_empty_anchor && (!next_is_empty_table_anchor || hwpx_float_stack);
    // 문단 기준 자리차지 표는 그리기에서 문단 앞 간격 이전 원점에 놓인다(layout
    // `para_y_for_table`, #6267). 앞 간격을 표 위에 남기는 빈 앵커 스택은 다음 문단도
    // 자리차지 표 앵커인 경우뿐이다 — 그리기의 스택 판정과 같은 조건이다. 다음 문단이
    // 글자처럼 취급한 표 앵커이면 표는 앞 간격 없이 놓이므로 조판도 그 원점에서 잰다.
    let next_is_empty_topbottom_table_anchor =
        next_is_empty_table_anchor && next_para.is_some_and(para_is_empty_topbottom_table_anchor);
    let keeps_stack_spacing_before = is_topbottom_empty_anchor
        && next_is_empty_topbottom_table_anchor
        && !hwpx_float_stack;

    // 같은 빈 호스트의 흐름 표는 각 개체의 바깥 여백을 소유하지만,
    // 호스트 줄간격은 마지막 흐름 표 뒤에서 한 번만 소비한다.
    let has_following_host_float = is_empty_host_float
        && para.controls.iter().skip(ctrl_idx + 1).any(|control| {
            matches!(control, crate::model::control::Control::Table(following)
                if is_para_topbottom_float(&following.common))
        });
    // [hwpx-cowork] 2026-11-10: 한/글 2024 호환 투영(`hangul2024_collapsed_table_hosts`·
    // `TableHostProjection`)이 host 줄을 재조판했으면 그 줄은 투영이 만든 것이다 — 표 뒤 꼬리는
    // 투영의 `trailing_line_hu`(아래 `stored_empty_anchor_host_line_tail`)가 소유한다. 0.9 의 재조판
    // host 꼬리(양수 첫 줄 들여쓰기의 빈 줄 1100+880)를 더하면 표가 덮은 host 줄이 다시 생긴다
    // (실문서A pi82·85·89·92·95, 한/글 2024 쪽 그림 29쪽: pi96 이 그 쪽 아래 874.3). 투영은 2024 모드에서만 있다.
    let reflow_host_tail = render_host.is_none().then(|| {
        crate::renderer::reflow_float_host_line::trailing_advance(
            para, table, composed, styles, dpi,
        )
    }).flatten();
    // [hwpx-cowork] 2026-12-22: 같은 문단에 글자처럼 표가 있으면 host 줄은 그 표의 줄이고 줄 간격도 그 줄이 갖는다 — 자리차지 표의 띠는 바깥 상자
    // 아래끝에서 끝난다. 한/글 2022: issue6795 문단 94(표 16340 + 여백 282 → 표 줄 16622, 종전 +811 = 줄 간격 952 − 141 로 다음 표가 쪽을
    // 넘김), issue6900 문단 30(3974 + 60829 = 다음 문단 64803), manager-relocation-form 문단 3(58568 + 8222 = 66790).
    let line_spacing_belongs_to_table_line = !is_tac
        && is_para_topbottom_float(&table.common)
        && !crate::renderer::para_has_no_stored_line_segs(para)
        && para.controls.iter().any(|control| {
            matches!(control, crate::model::control::Control::Table(other) if other.common.treat_as_char)
        });
    let host_line_spacing = if let Some(advance) = reflow_host_tail {
        advance
    } else if suppress_empty_anchor_spacing
        || line_spacing_belongs_to_table_line
        || absolute_table_with_post_text
        || has_following_host_float
    {
        0.0
    } else if !is_tac && !is_single_cell_placeholder {
        para.line_segs
            .last()
            .filter(|seg| seg.line_spacing > 0)
            .map(|seg| hwpunit_to_px(seg.line_spacing, dpi))
            .unwrap_or(0.0)
    } else {
        0.0
    };

    // spacing_before 조건부 적용
    // - 자리차지(text_wrap=1) 비-TAC 표: spacing_before 제외
    //   (layout에서 v_offset 기반 절대 위치로 배치)
    // - 단 상단: spacing_before 제외
    // - [Task #1147] HWPX 빈 앵커 TopAndBottom 비-TAC 표: 다음 항목이 일반 문단이면
    //   spacing_before 제외 (위 주석). 다음 항목도 표 앵커이면 HWP처럼 보존한다.
    // - [#1880] 빈 앵커 스택(다음도 표 앵커)은 자리차지 제외 분기에서도 sb 를
    //   보존한다 — 아래 #1863 보존 규칙과 동일 근거(스택 사이 간격은 한컴이
    //   실제 계상, 한글 2022 오라클 3075729 p13 = sb 보존). 판정은 #1927 에서
    //   의미 필드+소스 게이트(table_wrap_take_place)로 교체되었고, 본 예외는
    //   그 판정이 발동하는 경로(HWP5-native 파스)에 적용된다 (메인테이너 통합:
    //   PR #1927 × #1928 동일 라인 충돌 해소).
    let before = if !is_tac && table_wrap_take_place && !keeps_stack_spacing_before
    {
        outer_top
    } else if is_topbottom_empty_anchor && !keeps_stack_spacing_before && !is_column_top {
        outer_top
    } else if !is_tac
        && crate::renderer::float_placement::rowbreak_host_text_after_any_px(
            para, table, ctrl_idx, dpi,
        )
        .is_some()
    {
        // [hwpx-cowork] 2026-11-04 문단 첫머리 자리차지 행 단위 표 뒤로 밀린 host 글줄은 앞 간격을 두지 않는다 — 표는
        // 문단 위(앞 간격 전)에서 시작하고 글줄은 표 끝(+아래 여백) 바로 뒤에 온다. 한/글 재저장본(회귀 B·W 본문 tbl
        // textPrev, 앞 간격 830): mid 앵커 줄 vertpos 53760 = 표 끝, straddle 첫 조각 `hp:sz` 12201(여백 0 host 와 같음),
        // 끝 조각 뒤 앵커 줄 17799 = 끝 조각 끝. 그리기(`paragraph_layout` 앞 간격)도 같은 술어로 뺀다.
        outer_top
    } else if !is_tac
        && matches!(table.common.text_wrap, crate::model::shape::TextWrap::Square)
        && matches!(table.common.vert_rel_to, crate::model::shape::VertRelTo::Para)
    {
        // [hwpx-cowork] 2026-11-26 R7A: 문단 기준 어울림 표의 자리는 문단 위 + 세로 오프셋(vertical_offset)이다 — 문단 앞 간격은 그
        // 문단 첫 글줄의 몫이고 표 자리·조각 예산에 들지 않는다(그리기도 문단 위 + 오프셋에 그린다). 한/글 2022 값(R7A 측정
        //): 회귀 B-03bde22e5ebd(앞 간격 830, 어울림, 쪽 끝 나뉨) 첫 조각 y 55460·높이 10201 —
        // 엔진은 앞 간격을 예산에서 빼 높이 9375 였다(쪽 나눔 표 조각 기록 위끝도 그림보다 829HU 아래).
        outer_top
    } else {
        (if !is_column_top { sb } else { 0.0 }) + outer_top
    };
    // [#6147] layout `stored_empty_anchor_band_host_tail_px` 와 대칭 — 저장 사다리가
    // host 줄 advance 만 증언하는 빈 앵커 밴드는 그 줄을 흐름에 계상한다. `outer_bottom`
    // 은 위에서 이미 더해지므로 여기서는 줄 advance 만 얹는다.
    let stored_empty_anchor_host_line_tail = if let Some(host) = render_host {
        hwpunit_to_px(host.trailing_line_hu, dpi)
    } else if positive_empty_host_rowbreak_tail > 0.0 {
        0.0
    } else {
        stored_empty_anchor_band_host_line_advance_hu(
            profile().hwp5_stored_pagination_layout() || profile().hwpx_stored_layout(),
            para,
            ctrl_idx,
            next_para,
            styles.para_styles.get(para.para_shape_id as usize).is_some_and(|ps| ps.head_type != crate::model::style::HeadType::None),
        )
        .map(|line_advance| hwpunit_to_px(line_advance, dpi))
        .unwrap_or(0.0)
    };
    // 저장 사다리가 전체 호스트 줄 진행을 증명하면 표 스택의 기존 줄간격을
    // 그 진행량으로 대체한다. 줄간격은 LH+LS 안에 이미 포함되어 있다.
    let host_line_tail = if stored_empty_anchor_host_line_tail > 0.0 {
        stored_empty_anchor_host_line_tail
    } else {
        host_line_spacing
    };
    let after = sa + outer_bottom + host_line_tail + positive_empty_host_rowbreak_tail;
    let host_spacing = HostSpacing {
        before,
        // 위 세 갈래 모두 단 상단에서는 바깥 위 여백만 남는다.
        column_top_before: outer_top,
        after,
        host_line_spacing,
        // 저장 원점이 없는 개체는 뒤 저장 줄로 종료 여백을 복원할 수 없다.
        // 전체 표와 같은 바깥여백을 마지막 조각 뒤 흐름에 한 번 전달한다.
        // 호스트 줄간격은 첫 조각의 계약이므로 여기서 반복하지 않는다.
        spacing_after_only: sa,
        terminal_outer_bottom_flow: if is_para_topbottom_float(&table.common) && !is_tac {
            outer_bottom
        } else {
            0.0
        },
        after_for_fit: after - outer_bottom_flow_only,
        before_vertical_offset: 0.0,
    };

    HostSpacingResult {
        host_spacing,
        strict_following_plain_text_fit,
    }
}
