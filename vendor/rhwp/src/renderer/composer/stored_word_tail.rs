//! 현재 프레임에서 이어 붙일 수 있는 저장된 마지막 자동 줄바꿈.

use super::{
    line_breaking, utf16_range_to_text_range, ComposedParagraph, ResolvedStyleSet, SpaceMetric,
};
use crate::model::paragraph::{LineSeg, Paragraph};
use crate::renderer::layout_frame::{LayoutFrame, ParagraphBox};

/// 원문 문자 밖의 목록 마커는 현재 해소한 기하로 줄 구성을 갱신한다.
/// 본문과 셀이 같은 가로 상자 인증과 마커 소유 판정을 소비한다.
pub(crate) fn projects_current_marker_geometry(
    para: &Paragraph,
    box_: &ParagraphBox,
    styles: &ResolvedStyleSet,
) -> bool {
    stored_rows_match_paragraph_box(para, box_)
        && crate::renderer::layout::list_marker_geometry(para, styles)
            .is_some_and(|marker| marker.marker_visible)
}

/// 현재 문단 상자와 같은 원본 가로 프레임인지 인증한다.
pub(super) fn stored_rows_match_paragraph_box(para: &Paragraph, box_: &ParagraphBox) -> bool {
    let extent = box_.effective();
    // 셀의 문단 여백 경로는 실제 폭을 유지하고, 저장 줄의 오른쪽 끝은
    // content_width_px와 같은 4 HWPUNIT 격자에 놓인다. 격자에서 접힌
    // 잔여를 다른 상자로 오인하지 않으며 실제 채움 폭은 바꾸지 않는다.
    let stored_right = extent.end
        - extent
            .end
            .rem_euclid(crate::renderer::layout_frame::COLUMN_WIDTH_QUANTUM_HWP);
    box_.is_usable()
        && !para.line_segs.is_empty()
        && para.line_segs.iter().all(|line| {
            line.is_first_segment()
                && line.is_last_segment()
                && line.column_start == extent.start
                && (line.segment_width == extent.end - extent.start
                    || line.segment_width == stored_right - extent.start)
        })
}



pub(crate) fn has_unmarked_final_word_rewind_with_storage<S: crate::storage::Storage>(
    para: &Paragraph,
    storage: &S,
) -> Result<bool, S::Error> {
    Ok({
        let Some((last, prefix)) = para.line_segs.split_last() else {
            return Ok(false);
        };
        let Some(previous) = prefix.last() else {
            return Ok(false);
        };
        let chars: Vec<_> = storage.collect(para.text.chars())?;
        let (start, _) = utf16_range_to_text_range(
            &para.char_offsets,
            para.line_seg_text_start(para.line_segs.len() - 1),
            u32::MAX,
            chars.len(),
        );
        start > 0
            && start < chars.len()
            && chars[start - 1].is_alphanumeric()
            && chars[start].is_alphanumeric()
            && !last.is_first_line_of_page()
            && !last.is_first_line_of_column()
            && last.vertical_pos >= 0
            && last.vertical_pos < previous.vertical_pos
            && last.column_start == previous.column_start
            && last.segment_width > 0
            && last.segment_width == previous.segment_width
            && !prefix.windows(2).any(|pair| {
                pair[1].is_first_line_of_page()
                    || pair[1].is_first_line_of_column()
                    || pair[1].vertical_pos < pair[0].vertical_pos
            })
    })
}

pub(crate) fn regenerated_spaces_change_metrics_with_storage<S: crate::storage::Storage>(
    composed: &ComposedParagraph,
    styles: &ResolvedStyleSet,
    metric: SpaceMetric,
    storage: &S,
) -> Result<bool, S::Error> {
    Ok({
        for run in composed.lines.iter().flat_map(|line| &line.runs) {
            if !run.text.contains(' ') {
                continue;
            }
            let stored = run.try_text_style(styles, storage)?;
            let mut regenerated = crate::storage::try_clone(&stored, storage)?;
            metric.apply_to_style(&mut regenerated);
            let advance = |style: &crate::renderer::TextStyle| {
                crate::renderer::layout::estimate_text_width_unrounded(" ", style)
            };
            if (advance(&stored) - advance(&regenerated)).abs() > f64::EPSILON {
                return Ok(true);
            }
        }
        false
    })
}

pub(crate) fn can_rejoin_stored_word_tail_with_storage<S: crate::storage::Storage>(
    para: &Paragraph,
    frame: &LayoutFrame,
    styles: &ResolvedStyleSet,
    dpi: f64,
    supported_inline_picture: bool,
    storage: &S,
) -> Result<bool, S::Error> {
    Ok({
        if para.line_segs.len() < 2 {
            return Ok(false);
        }
        let chars: Vec<_> = storage.collect(para.text.chars())?;
        let (start, _) = utf16_range_to_text_range(
            &para.char_offsets,
            para.line_seg_text_start(para.line_segs.len() - 1),
            u32::MAX,
            chars.len(),
        );
        // 어절을 자른 경계인지는 앞줄 끝과 마지막 줄 첫 글자로 판단한다.
        // 같은 줄 뒤의 다른 어절·문장부호는 이 경계의 소속을 바꾸지 않는다.
        // 실제 줄 수 감소는 그 뒤 내용까지 포함한 동일 프레임 조판으로 확인한다.
        if start == 0
            || start >= chars.len()
            || !chars[start - 1].is_alphanumeric()
            || !chars[start].is_alphanumeric()
        {
            return Ok(false);
        }
        project_stored_soft_wraps_with_storage(
            para,
            frame,
            styles,
            dpi,
            supported_inline_picture,
            storage,
        )?
        .is_some()
    })
}

pub(crate) fn project_stored_soft_wraps_with_storage<S: crate::storage::Storage>(
    para: &Paragraph,
    frame: &LayoutFrame,
    styles: &ResolvedStyleSet,
    dpi: f64,
    supported_inline_picture: bool,
    storage: &S,
) -> Result<Option<(Vec<LineSeg>, Vec<(u32, SpaceMetric)>)>, S::Error> {
    project_stored_rows_with_storage(
        para,
        frame,
        styles,
        dpi,
        supported_inline_picture,
        false,
        storage,
    )
}

fn project_stored_rows_with_storage<S: crate::storage::Storage>(
    para: &Paragraph,
    frame: &LayoutFrame,
    styles: &ResolvedStyleSet,
    dpi: f64,
    supported_inline_picture: bool,
    refresh_physical_cache: bool,
    storage: &S,
) -> Result<Option<(Vec<LineSeg>, Vec<(u32, SpaceMetric)>)>, S::Error> {
    crate::storage::with_optional(|failure| {
        if let Some(projected) = crate::storage::optional(
            super::stored_marker_frames::project_with_storage(para, frame, styles, dpi, storage),
            failure,
        )? {
            return Some(projected);
        }
        if para.line_segs.len() < 2
            || (!para.controls.is_empty()
                && !supported_inline_picture
                && !(refresh_physical_cache
                    && crate::renderer::cell_paragraph_has_only_text_metadata(para)))
            || para.text.contains('\n')
            || para.stored_text_partition_is_dirty()
            || (!refresh_physical_cache
                && super::stored_row_fragments::crosses_physical_frame(para)
                && !crate::storage::optional(
                    has_unmarked_final_word_rewind_with_storage(para, storage),
                    failure,
                )?)
            || frame.models_exclusions()
            || para
                .line_segs
                .iter()
                .any(|line| line.is_built())
        {
            return None;
        }
        let last = para.line_segs.last()?;
        let previous = &para.line_segs[para.line_segs.len() - 2];
        if !refresh_physical_cache
            && (last.is_first_line_of_page()
        || last.is_first_line_of_column()
        || last.vertical_pos == previous.vertical_pos
        // 같은 가로 상자의 저장 캐시 되감김은 명시적 쪽 경계와 구분한다.
        || (last.vertical_pos < previous.vertical_pos
            && (last.vertical_pos < 0
                || last.column_start != previous.column_start
                || last.segment_width <= 0
                || last.segment_width != previous.segment_width)))
        {
            return None;
        }
        let count = para.text.chars().count();
        let (last_start, _) = utf16_range_to_text_range(
            &para.char_offsets,
            para.line_seg_text_start(para.line_segs.len() - 1),
            u32::MAX,
            count,
        );
        // 빈 문단·마지막 빈 예약 행의 물리 점유를 자동 어절 줄로 바꾸지 않는다.
        if last_start == 0
            || last_start >= count
            || !para
                .text
                .chars()
                .skip(last_start)
                .any(|ch| !ch.is_whitespace())
        {
            return None;
        }
        let mut probe =
            crate::storage::optional(crate::storage::try_clone(frame, storage), failure)?;
        // 채움은 새 줄을 만들지만 원본의 줄별 들여쓰기 기록도 소비한다. 저장 줄을
        // 비워 입력의 근거까지 없애면 명시적으로 꺼진 들여쓰기가 다시 적용된다.
        let rows = crate::storage::optional(
            line_breaking::build_line::fill_frame( // [hwpx-cowork] 2026-11-28 줄 조각 K8: line_build 들머리(build_line)로 — 결과 그대로
                para, &mut probe, styles, dpi, storage,
            ),
            failure,
        )??;
        if refresh_physical_cache {
            let cached = crate::storage::optional(
                super::compose_paragraph_in_context_with_storage(para, styles, storage),
                failure,
            )?;
            let chars = crate::storage::optional(storage.collect(para.text.chars()), failure)?;
            let source_index = |position| {
                utf16_range_to_text_range(&para.char_offsets, position, u32::MAX, chars.len()).0
            };
            let fresh_starts = crate::storage::optional(
                storage.collect(rows.iter().map(|line| source_index(line.text_start))),
                failure,
            )?;
            // 다른 프로그램으로 저장한 캐시는 어절 안뿐 아니라 어절 사이에서도
            // 너무 일찍 끝날 수 있다. 다음 저장 줄의 실제 첫 글자가 새 채움의
            // 앞줄에 들어가는지 확인한다. 후행 공백만 이동한 차이는 근거가 아니다.
            // 문자 줄을 다시 발행하면 캐시의 쪽/단 플래그도 다시 사용하지 않는다.
            // 명시적 본문 개행은 이 경로에 들어오기 전에 보존한다.
            let cached_content_boundary_moves = (1..para.line_segs.len()).any(|index| {
                let start = source_index(para.line_seg_text_start(index));
                let next_ink = chars
                    .iter()
                    .enumerate()
                    .skip(start)
                    .find(|(_, ch)| !ch.is_whitespace())
                    .map(|(index, _)| index);
                start > 0
                    && next_ink.is_some_and(|next| {
                        fresh_starts.partition_point(|&fresh| fresh <= next) < index + 1
                    })
                    && !cached
                        .lines
                        .get(index - 1)
                        .is_some_and(|line| line.has_line_break)
            });
            return if cached_content_boundary_moves {
                Some((
                    rows,
                    crate::storage::optional(
                        probe.try_project_space_metrics_since(0, storage),
                        failure,
                    )?,
                ))
            } else {
                None
            };
        }
        // 마지막 자동 어절의 가짜 프레임 원점은 줄 수가 같아도 복원한다.
        // 일반 저장 줄은 같은 줄 수라는 이유만으로 다시 구성하지 않는다.
        if rows.len() < para.line_segs.len()
            || (rows.len() == para.line_segs.len()
                && crate::storage::optional(
                    has_unmarked_final_word_rewind_with_storage(para, storage),
                    failure,
                )?)
        {
            Some((
                rows,
                crate::storage::optional(
                    probe.try_project_space_metrics_since(0, storage),
                    failure,
                )?,
            ))
        } else {
            None
        }
    })
}
