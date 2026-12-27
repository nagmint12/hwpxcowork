//! 문단의 줄을 다시 짓는 들머리 — 여는 단계와 편집이 부른다. 줄은 목록 채움 하나(`line_list.rs`)가 짓는다.

use super::*;

/// 문단의 line_segs를 텍스트 내용과 **문단 상자**에 맞게 재계산한다.
///
/// 인자는 폭이 아니라 [`ParagraphBox`] 다 — 호출자가 자기 좌표계를 말해야 한다. 저장 기록은 열 기준(`column_start` = 여백)이다.
pub(crate) fn reflow_line_segs(para: &mut Paragraph, paragraph_box: ParagraphBox, styles: &ResolvedStyleSet, dpi: f64) {
    match try_reflow_line_segs(para, paragraph_box, styles, dpi, &Unbounded) {
        Ok(()) => {}
        Err(never) => match never {},
    }
}

/// 글을 고친 칸 문단의 줄. 고친 자리 앞의 파일 줄(`Paragraph::file_rows`)은 이 상자의 줄이면 그대로 두고 그 뒤부터 짓는다.
pub(crate) fn reflow_line_segs_after_text_edit(para: &mut Paragraph, paragraph_box: ParagraphBox, styles: &ResolvedStyleSet, dpi: f64) {
    let kept = para.file_segment_count();
    let across = paragraph_box.effective();
    let own = |line: &LineSeg| line.is_first_segment() && line.is_last_segment() && line.column_start == across.start && line.segment_width == paragraph_box.width_hwp();
    if para.file_rows.is_none() || kept == 0 || kept >= para.line_segs.len() || !paragraph_box.is_usable() || !para.line_segs[..kept].iter().all(own) {
        return reflow_line_segs(para, paragraph_box, styles, dpi);
    }
    let mut rows = para.line_segs[..kept].to_vec();
    for (at, row) in rows.iter_mut().enumerate() {
        row.text_start = para.line_seg_text_start(at);
    }
    let last = &rows[kept - 1];
    let top = last.vertical_pos.saturating_add(last.standing_height()).saturating_add(last.line_spacing);
    let mut frame = paragraph_box.frame(top);
    if styles.flow_options.min_column_1mm {
        frame.minimum_width = 283;
    }
    let from = (para.line_seg_text_start(kept), false);
    let tables = crate::renderer::inline_flow::object_rows::table_boxes((0, para), styles, &[], dpi);
    let Some(made) = crate::renderer::inline_flow::object_rows::fill(para, &mut frame, styles, dpi, from, &tables) else {
        return reflow_line_segs(para, paragraph_box, styles, dpi);
    };
    rows.extend(made.into_iter().map(|mut row| {
        row.tag = row.tag & !LineSeg::TAG_IMPLEMENTATION_PROPERTY | rows_tag(para);
        row
    }));
    para.replace_line_segs(rows);
}

fn rows_tag(para: &Paragraph) -> u32 {
    para.line_segs.first().map_or(0, |line| line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY)
}

pub(crate) fn try_reflow_line_segs<S: Storage>(
    para: &mut Paragraph,
    paragraph_box: ParagraphBox,
    styles: &ResolvedStyleSet,
    dpi: f64,
    storage: &S,
) -> Result<(), S::Error> {
    // 폭이 없는 상자에는 아무것도 적지 않는다 — 음수 폭이 파일까지 나간다(`serializer::body_text`).
    if !paragraph_box.is_usable() {
        return Ok(());
    }
    // [#4677] 줄을 다시 계산하면 이전에 붙여 둔 조판 전용 보강 줄은 사라진다.
    para.layout_only_fill_lines = 0;
    let first = para.line_segs.first().cloned();
    let mut frame = paragraph_box.frame(first.as_ref().map_or(0, |line| line.vertical_pos));
    if styles.flow_options.min_column_1mm {
        frame.minimum_width = 283;
    }
    let made = try_layout_paragraph_in_frame_impl(para, &mut frame, styles, dpi, true, 0, FramePurpose::Body, storage)?;
    // 어느 조각에도 첫 글자가 안 드는 문단(머리표와 들여쓰기가 폭을 다 씀)은 나누지 않은 한 줄로 둔다.
    let mut rows = made.unwrap_or_else(|| vec![undivided_line(para, &paragraph_box, styles, dpi, first.as_ref())]);
    // 엔진이 지은 줄이라는 표지는 저장 줄이 있던 문단이면 저장 줄의 것이다. 새로 지은 줄은 파일의 줄이 아니다.
    if let Some(first) = &first {
        const BUILT: u32 = LineSeg::TAG_IMPLEMENTATION_PROPERTY;
        rows.iter_mut().for_each(|row| row.tag = row.tag & !BUILT | first.tag & BUILT);
    }
    para.replace_line_segs(rows);
    Ok(())
}

fn undivided_line(para: &Paragraph, paragraph_box: &ParagraphBox, styles: &ResolvedStyleSet, dpi: f64, first: Option<&LineSeg>) -> LineSeg {
    let metrics = super::super::build_line::row_metrics(para, styles, dpi, 0, None, &[]);
    let across = paragraph_box.effective();
    LineSeg {
        vertical_pos: first.map_or(0, |line| line.vertical_pos),
        line_height: metrics.map_or(1_000, |m| m.line_height),
        text_height: metrics.map_or(1_000, |m| m.text_height),
        baseline_distance: metrics.map_or(850, |m| m.baseline_distance),
        line_spacing: metrics.map_or(600, |m| m.line_spacing),
        column_start: across.start,
        segment_width: paragraph_box.width_hwp(),
        tag: LineSeg::TAG_SINGLE_SEGMENT_LINE | LineSeg::TAG_IMPLEMENTATION_PROPERTY,
        ..Default::default()
    }
}


