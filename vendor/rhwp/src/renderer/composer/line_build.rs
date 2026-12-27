//! [hwpx-cowork] 2026-11-28 줄 조각 K3a(구조 정리 1단계 — 결과 그대로): `composer/line_breaking.rs` 에서 옮긴 줄 조각 몫
//! — 줄 고리 `layout_paragraph_in_frame*`·`try_layout_paragraph_in_frame_impl`.
//! 모듈 자리는 `composer::line_breaking::line_build`(`line_breaking.rs` 의 `#[path]`) — 몸통은 옮기기만 했다:
//! 보이는 범위를 그대로 두려고 `fn`→`pub(super) fn`, `pub(super)`→`pub(in crate::renderer::composer)`,
//! 몸통의 `super::`(composer)→`super::super::` 로만 적었다. 예전 이름은 `line_breaking` 의 glob 다시 내보내기가 살린다.

use super::*;

// [hwpx-cowork] 한/글 2022 재저장 줄로 확인. 문단 SQUEEZE는 폭에 의한 분할만
// 막는다. Shift+Enter는 채움의 LineBreak 토큰이 소비하므로 각 줄의 끝을 보존한다.
pub(crate) fn squeeze_text_lines(para: &Paragraph, style: Option<&ResolvedParaStyle>) -> bool {
    style.is_some_and(|s| s.line_wrap_squeeze)
        && para.controls.iter().all(control_is_width_neutral_marker)
}

/// Lay out the small scalar/Picture-band paragraph subset through a
/// caller-owned physical frame.
///
/// Every interval returned by one carve belongs to the same physical row. The
/// cursor continues from left to right and the frame does not advance until
/// that complete row has been committed.
pub(crate) fn layout_paragraph_in_frame(
    para: &Paragraph,
    frame: &mut LayoutFrame,
    styles: &ResolvedStyleSet,
    dpi: f64,
) -> Option<Vec<LineSeg>> {
    layout_paragraph_in_frame_impl(para, frame, styles, dpi, true, 0, FramePurpose::Body)
}

pub(crate) fn layout_paragraph_in_frame_with_storage<S: Storage>(
    para: &Paragraph,
    frame: &mut LayoutFrame,
    styles: &ResolvedStyleSet,
    dpi: f64,
    storage: &S,
) -> Result<Option<Vec<LineSeg>>, S::Error> {
    try_layout_paragraph_in_frame_impl(
        para,
        frame,
        styles,
        dpi,
        true,
        0,
        FramePurpose::Body,
        storage,
    )
}

/// [hwpx-cowork] 2026-11-26 R4P2: 자기 떠 있는 개체 host 의 줄 짓기(줄 자리 깎기·차수 뒤 줄 다시 나눔). 본문 채움과 같고,
/// 떠 있는 그림·도형이 여럿이거나 자리차지인 문단도 받는다 — 그 개체들은 글자 토큰이 없고(`inline_control_size_hwp`
/// 가 글자처럼 아닌 개체에 `None`) 부른 쪽이 넘긴 줄 조각 배제(`frame.exclusions`)로만 줄을 막는다.
pub(crate) fn layout_float_host_in_frame_with_storage<S: Storage>(
    para: &Paragraph,
    frame: &mut LayoutFrame,
    styles: &ResolvedStyleSet,
    dpi: f64,
    storage: &S,
) -> Result<Option<Vec<LineSeg>>, S::Error> {
    try_layout_paragraph_in_frame_impl(
        para,
        frame,
        styles,
        dpi,
        true,
        0,
        FramePurpose::FloatHost,
        storage,
    )
}

/// 일반 본문 수용 조건을 유지하고 원본 선두 번호와 그림 앵커만 조회한다.
pub(crate) fn layout_picture_anchor_in_frame(
    para: &Paragraph,
    frame: &mut LayoutFrame,
    styles: &ResolvedStyleSet,
    dpi: f64,
) -> Option<Vec<LineSeg>> {
    layout_paragraph_in_frame_impl(
        para,
        frame,
        styles,
        dpi,
        true,
        0,
        FramePurpose::PictureAnchor,
    )
}

pub(super) fn layout_paragraph_in_frame_impl(
    para: &Paragraph,
    frame: &mut LayoutFrame,
    styles: &ResolvedStyleSet,
    dpi: f64,
    allow_kerning: bool,
    start_char: usize,
    purpose: FramePurpose,
) -> Option<Vec<LineSeg>> {
    match try_layout_paragraph_in_frame_impl(
        para,
        frame,
        styles,
        dpi,
        allow_kerning,
        start_char,
        purpose,
        &Unbounded,
    ) {
        Ok(lines) => lines,
        Err(never) => match never {},
    }
}

/// [hwpx-cowork] 2026-12-27 본문·칸·글상자의 줄은 모두 목록 채움 하나(`line_list.rs`)로 짓는다. 그때까지 본문만 쓰던 토큰 채움은 번호 머리의
/// 폭, 안내 글, 줄 끝의 개체를 달리 세었다.
pub(super) fn try_layout_paragraph_in_frame_impl<S: Storage>(
    para: &Paragraph,
    frame: &mut LayoutFrame,
    styles: &ResolvedStyleSet,
    dpi: f64,
    _allow_kerning: bool,
    start_char: usize,
    purpose: FramePurpose,
    _storage: &S,
) -> Result<Option<Vec<LineSeg>>, S::Error> {
    if purpose == FramePurpose::PictureAnchor && !picture_anchor_projection::admits(para) {
        return Ok(None);
    }
    let from = if start_char == 0 { 0 } else { para.char_offsets.get(start_char).copied().unwrap_or(start_char as u32) };
    let tables = crate::renderer::inline_flow::object_rows::table_boxes((0, para), styles, &[], dpi);
    Ok(crate::renderer::inline_flow::object_rows::fill(para, frame, styles, dpi, (from, start_char == 0), &tables))
}

/// [hwpx-cowork] 2026-11-28 줄 조각 K5k(구조 정리 1단계 — 결과 그대로): 줄 짓기 들머리 —
/// 줄을 짓는 공통 이름. 지금 줄을 짓는 길마다 그 함수를 그대로 부르는 감싸기만, 부르는 자리 바꾸기는 K5p.
/// 2단계에서 `build_line(ctx, para, line_no, redo) -> LineOutcome` 하나로 모으고 줄 기록(`LineRecord`)을 채운다.
/// 계획 길(`inline_flow.rs plan_*`)은 이 파일 밖이라 여기 없다.
pub(crate) mod build_line {
    use super::*;
    // [hwpx-cowork] 2026-12-23 목록 조판(`list_layout`)이 부르는 이름들 — `composer::build_line::…`.
    pub(crate) use super::super::line_list::forbidden_words::ForbiddenWords;
    pub(crate) use super::super::line_list::{
        control_marks, fill_rows, head_forbidden, list_fill_supported, object_baseline, row_metrics, tail_forbidden,
        FillFrom, FillOptions, FillStep, RowsEnd,
    };

    /// [hwpx-cowork] 2026-12-23 표가 아닌 글자처럼 개체의 차지 크기 — 줄 채움과 같은 값.
    pub(crate) fn inline_object_size(control: &Control) -> Option<(i32, i32)> {
        inline_control_size_hwp(control)
    }
    /// [hwpx-cowork] 2026-12-23 양식 개체의 차지 크기.
    pub(crate) fn form_size(control: &Control) -> Option<(i32, i32)> {
        match control {
            Control::Form(form) => Some(form_occupied_size_hwp(form)),
            _ => None,
        }
    }


    /// 틀 채움(줄 상자 높이 → 가로 조각 깎기 → 채움). = [`layout_paragraph_in_frame_with_storage`].
    #[allow(dead_code)]
    pub(crate) fn fill_frame<S: Storage>(
        para: &Paragraph,
        frame: &mut LayoutFrame,
        styles: &ResolvedStyleSet,
        dpi: f64,
        storage: &S,
    ) -> Result<Option<Vec<LineSeg>>, S::Error> {
        // 줄이 지어진 길.
        crate::renderer::layout_trace_log::fallback_in_context("line.build_line.frame");
        layout_paragraph_in_frame_with_storage(para, frame, styles, dpi, storage)
    }

    /// 떠 있는 개체를 둔 문단의 틀 채움. = [`layout_float_host_in_frame_with_storage`].
    #[allow(dead_code)]
    pub(crate) fn fill_float_host<S: Storage>(
        para: &Paragraph,
        frame: &mut LayoutFrame,
        styles: &ResolvedStyleSet,
        dpi: f64,
        storage: &S,
    ) -> Result<Option<Vec<LineSeg>>, S::Error> {
        crate::renderer::layout_trace_log::fallback_in_context("line.build_line.float_host");
        layout_float_host_in_frame_with_storage(para, frame, styles, dpi, storage)
    }

    /// 스칼라 다시 짓기(틀 없음 — 다른 진입). = [`try_reflow_line_segs`].
    #[allow(dead_code)]
    pub(crate) fn reflow_scalar<S: Storage>(
        para: &mut Paragraph,
        paragraph_box: ParagraphBox,
        styles: &ResolvedStyleSet,
        dpi: f64,
        storage: &S,
    ) -> Result<(), S::Error> {
        crate::renderer::layout_trace_log::fallback_in_context("line.build_line.scalar");
        try_reflow_line_segs(para, paragraph_box, styles, dpi, storage)
    }

    /// 저장 줄 받기(차수 뒤 줄 다시 나눔 대조를 지나면 저장 줄, 아니면 틀로 다시 지음). = [`resolve_stored_line_segs_in_frame_with_storage`].
    #[allow(dead_code, clippy::too_many_arguments)]
    pub(crate) fn admit_stored<S: crate::storage::Storage>(
        para: &Paragraph,
        frame: &mut LayoutFrame,
        styles: &ResolvedStyleSet,
        dpi: f64,
        legacy_hwp3_stored_geometry: bool,
        miss_policy: StoredRowMissPolicy,
        stale: bool,
        float_carve_evidence: &[crate::renderer::float_placement::FloatCarveEvidence],
        known_square_band: bool,
        storage: &S,
    ) -> Result<Option<StoredRowResolution>, S::Error> {
        crate::renderer::layout_trace_log::fallback_in_context("line.build_line.stored");
        resolve_stored_line_segs_in_frame_with_storage(
            para,
            frame,
            styles,
            dpi,
            legacy_hwp3_stored_geometry,
            miss_policy,
            stale,
            float_carve_evidence,
            known_square_band,
            storage,
        )
    }
}
