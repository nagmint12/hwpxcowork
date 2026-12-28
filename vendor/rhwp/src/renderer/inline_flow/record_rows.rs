//! [hwpx-cowork] 2026-12-25 새 길로 놓은 표가 있는 단의 글줄 — 아무 줄에서나, 지금 단의 쪽 배치 목록을 피해 다시 짓는다.
//!
//! 한/글은 줄을 하나씩 짓고, 그 줄에 앵커가 있는 개체를 놓은 뒤 같은 줄을 다시 깎는다. 문단이 단을 넘으면 남은 글도 그 단의 폭으로 다시 짓는다. 엔진의 계획
//! (`InlineFlowPlan::text_rows`)은 문단의 줄을 한 번에 지으므로, 줄 하나를 다시 깎는 일은 '그 줄부터 뒤를 모두 다시 짓기'로 한다.
//!
//! 저장 줄은 줄마다 앞에서부터 받는다: 저장 줄 높이로 지금 자리를 깎은 조각의 수·시작·폭이 모두 같으면 글 나눔과 메트릭을 저장값대로 쓰고, 한 줄이 다르면
//! 그 줄부터 문단 끝까지 새로 짓는다.
use super::*;
use crate::model::paragraph::LineSeg;
use crate::renderer::composer::{build_line, ParagraphBox};
use crate::renderer::layout_frame::{FrameLineGrid, FrameRowMetrics, LayoutFrame, RowSegment};
use crate::renderer::list_layout::Push;
use crate::renderer::page_layout::LayoutRect;
use crate::renderer::typeset::paragraph::grid::{LineGridLine, LineGridRule};

/// px 를 HU 로 버릴 때 더하는 털끝(0.04HU). 흐름은 px 로 쌓여 41,800 이 41,799.99… 가 되기도 하는데, 버리면 표 아래끝과 딱 맞닿은 줄이 표에 걸린 것이 된다(`review/s10` `q3_flow`:
/// 표 37,300 + 4,500, 한/글은 다음 줄이 온 폭).
pub(crate) const HAIR_PX: f64 = 0.0005;

/// 다시 지을 줄.
#[derive(Debug, Clone, Copy)]
pub(crate) struct RowsFrom {
    /// 남길 조각(`text_rows` 의 항목) 수 = 다시 지을 첫 조각의 번호.
    pub row: usize,
    /// 그 줄의 첫 원시 글자 자리.
    pub utf16: u32,
    /// 새 단이면 그 단의 흐름(단 위끝 기준 px), 같은 단이면 `None` — 앞 줄이 끝난 자리에서 잇는다.
    pub opens: Option<f64>,
    /// 이 단에 놓는 첫 줄인가 — 앞 조각은 앞 단의 것이라 거기서 잇지 않는다.
    pub first: bool,
}

/// 줄을 짓는 자리. 배제는 쪽 절대 HU 다.
pub(crate) struct RowsSite<'a> {
    pub column: &'a LayoutRect,
    pub exclusions: &'a [FrameExclusion],
    /// 이 문단의 빈 앵커 줄을 막을 수 있는 배제의 순번.
    pub anchor: Option<usize>,
    pub line_grid: i32,
    /// 저장 줄을 받는가.
    pub stored: bool,
    /// 이 문단의 글자처럼 표가 줄에서 차지하는 상자.
    pub tables: &'a [object_rows::TableBox],
    pub dpi: f64,
    /// [hwpx-cowork] 2026-12-28 본문 문단 줄의 기억. 없으면 늘 새로 짓는다.
    pub memo: Option<&'a rows_memo::BodyRowsMemo>,
}

/// 원시 글자 자리 → 문단 글의 글자 번호(그 자리 뒤의 첫 글자).
pub(crate) fn char_at(para: &Paragraph, utf16: u32) -> usize {
    if para.char_offsets.is_empty() {
        return (utf16 as usize).min(para.text.chars().count());
    }
    para.char_offsets.partition_point(|offset| *offset < utf16)
}

/// 저장 줄이 한/글 자신의 줄이고(2024 방식에서 폭이 달라지는 글자가 든 줄은 아니다), 이 문단이 저장 줄을 문단째 버리는 꼴(번호·개요 머리 7.1 의 4, 부호 한가운데에서 시작하는 줄 7.1 의 2)이 아닌가.
pub(crate) fn takes_stored_rows(para: &Paragraph, styles: &ResolvedStyleSet) -> bool {
    use crate::model::style::HeadType;
    let head = styles.para_styles.get(usize::from(para.para_shape_id)).map_or(HeadType::None, |style| style.head_type);
    stored_float_host_lines_valid(para)
        && !crate::renderer::missing_glyph_policy::body_partition_needs_reflow(para, styles)
        && !matches!(head, HeadType::Number | HeadType::Outline)
        && !crate::renderer::list_layout::broken_starts(para, para.file_segment_count().min(para.line_segs.len()))
}

/// `rows[at]` 가 든 물리 줄의 끝(배타). 한 물리 줄의 조각들은 위끝이 같고 첫 조각만 첫 표지를 갖는다.
pub(crate) fn row_end(rows: &[LineSeg], at: usize) -> usize {
    let top = rows.get(at).map_or(0, |row| row.vertical_pos);
    let next = rows.iter().skip(at + 1).position(|row| row.is_first_segment() || row.vertical_pos != top);
    next.map_or(rows.len(), |more| at + 1 + more)
}

/// 이 틀에 원시 자리 `utf16` 부터 줄을 짓는다. 밀림 상태 2 에서 멈추면 `frame.stopped_at` 에 남은 글의 시작(원시 자리)이 적힌다.
pub(super) fn fill<S: crate::storage::Storage>(
    para: &Paragraph,
    frame: &mut LayoutFrame,
    styles: &ResolvedStyleSet,
    dpi: f64,
    utf16: u32,
    (stored, tables): (bool, &[object_rows::TableBox]),
    storage: &S,
) -> Result<Option<Vec<LineSeg>>, S::Error> {
    let mut start = utf16;
    let mut rows = Vec::new();
    let admits = stored && takes_stored_rows(para, styles);
    if admits {
        match admit(para, frame, utf16, storage)? {
            Admitted::All(taken) => return Ok(Some(taken)),
            Admitted::Until(taken, next) => (rows, start) = (taken, next),
        }
    }
    let made = {
        // [hwpx-cowork] 2026-12-26 글자처럼 개체가 든 줄은 목록 채움 하나로 짓는다 — 본문 채움은 표를 앞뒤 빈칸과 한 덩이로 끊는다. 이 채움이 공개 문서의 그런 문단에서 한/글과 같은 줄을 짓는다
        // (저장 줄 있음 491/493 · 지움 357/357). 11단계의 섞인 문단도, 6종 표 옆의 문단도 같다.
        object_rows::fill(para, frame, styles, dpi, (start, start == 0 && rows.is_empty()), tables).map(|mut made| {
            // 새 길 표와 섞인 문단의 줄 표지는 저장 줄이 있던 문단이면 저장 줄의 것이다.
            if admits && crate::renderer::list_layout::rows_hold_tables(para) {
                let first = para.line_segs[0].clone();
                made.iter_mut().for_each(|row| row.keep_kind_of(&first));
            }
            made
        })
    };
    let Some(made) = made else { return Ok(None) };
    storage.extend(&mut rows, made)?;
    if let Some(first) = rows.first_mut() {
        // 줄 첫 부호가 떠 있는 개체의 것이면 채움은 그 뒤 글자의 자리를 적는다.
        first.text_start = first.text_start.min(utf16);
    }
    Ok(Some(rows))
}

enum Admitted {
    /// 문단 끝까지 받았거나, 밀림 상태 2 에서 멈췄다.
    All(Vec<LineSeg>),
    /// 받은 줄과 새로 지을 첫 글자의 원시 자리.
    Until(Vec<LineSeg>, u32),
}

/// 원시 자리 `utf16` 에서 시작하는 저장 줄부터 이 틀이 그대로 내는 만큼 받는다.
fn admit<S: crate::storage::Storage>(para: &Paragraph, frame: &mut LayoutFrame, utf16: u32, storage: &S) -> Result<Admitted, S::Error> {
    let segs = &para.line_segs[..para.file_segment_count().min(para.line_segs.len())];
    let start_of = |at: usize| para.line_seg_text_start(at);
    let mut taken = Vec::new();
    let from = if utf16 == 0 { Some(0) } else { (0..segs.len()).find(|at| segs[*at].is_first_segment() && start_of(*at) == utf16) };
    let Some(mut at) = from.filter(|at| *at < segs.len()) else {
        return Ok(Admitted::Until(taken, utf16));
    };
    // 글자처럼 개체가 든 줄부터는 열 때 다시 짓는다(7.1 의 9).
    let marks = build_line::control_marks(para);
    let inline = |control: &Control| super::super::page_placement_list::control_common(control).is_some_and(|common| common.treat_as_char);
    let objects = storage.collect(para.controls.iter().zip(&marks).filter(|(control, _)| inline(control)).map(|(_, mark)| *mark))?;
    while at < segs.len() {
        let count = segs[at..].iter().position(LineSeg::is_last_segment).map_or(segs.len() - at, |last| last + 1);
        let group = &segs[at..at + count];
        let last = at + count == para.line_segs.len();
        let (from, to) = (start_of(at), if last { u32::MAX } else { para.line_seg_text_start(at + count) });
        // [hwpx-cowork] 2026-12-26 글자처럼 개체가 든 문단의 가운데 줄이 글자를 하나도 갖지 않으면(글 자리가 모두 0 인 줄들) 한/글이 나눈 줄이 아니다. 받으면 다음 단에서 같은 자리부터 되풀이해 여는 일이 끝나지 않았다.
        if to <= from && !objects.is_empty() {
            break;
        }
        // '빈 조각이면서 줄 첫 조각'으로 적힌 줄은 지금 조각이 하나면 한/글도 다시 짓는다. 왼쪽 조각이 좁아 비운 줄은 조각이 둘이다.
        if group[0].is_empty_segment() && count == 1 || objects.iter().any(|mark| (from..to).contains(mark)) {
            break;
        }
        let entry = frame.try_append_checkpoint(storage)?;
        frame.try_carve(group[0].line_height, storage)?;
        if frame.push() == Some(Push::Next) {
            frame.stopped_at = Some(from as usize);
            return Ok(Admitted::All(taken));
        }
        let same = frame.carved_row_is_usable()
            && frame.current_intervals.len() == count
            && frame.current_intervals.iter().zip(group).all(|(piece, seg)| crate::renderer::line_pieces::stored_piece_matches(piece, seg, 0));
        if !same {
            frame.restore_owned_append_checkpoint(entry);
            break;
        }
        let head = &group[0].standing();
        let metrics = FrameRowMetrics {
            vertical_pos: 0,
            line_height: head.line_height,
            text_height: head.text_height,
            baseline_distance: head.baseline_distance,
            // 걸음은 글 높이 + 간격이다.
            line_spacing: head.text_height.saturating_add(head.line_spacing).saturating_sub(head.line_height),
        };
        let mut segments = storage.vec(count)?;
        for (index, (piece, seg)) in frame.current_intervals.iter().zip(group).enumerate() {
            let next = if index + 1 < count { start_of(at + index + 1) } else { to.min(para.char_count) };
            segments.push(RowSegment::new(start_of(at + index)..next.max(start_of(at + index)), piece.clone(), seg.tag));
        }
        let Some(row) = frame.try_commit_carved_row(metrics, segments, storage)? else {
            frame.restore_owned_append_checkpoint(entry);
            break;
        };
        let top = frame.row(row).map_or(0, |row| row.metrics().vertical_pos);
        for (index, seg) in group.iter().enumerate() {
            let mut seg = seg.standing();
            seg.vertical_pos = top;
            seg.text_start = start_of(at + index);
            storage.push(&mut taken, seg)?;
        }
        at += count;
    }
    if at >= para.line_segs.len() {
        return Ok(Admitted::All(taken));
    }
    let next = if at < segs.len() { start_of(at) } else { para.line_seg_text_start(at) };
    // 남은 글이 없는데 줄만 남은 문단(모두 0 에서 시작하는 줄 등)은 여기까지다. 글 끝에 달린 글자처럼 개체는 남은 것이다.
    if !taken.is_empty() && char_at(para, next) >= para.text.chars().count() && !para.text.is_empty() && !objects.iter().any(|mark| *mark >= next) {
        return Ok(Admitted::All(taken));
    }
    Ok(Admitted::Until(taken, next))
}

/// 조각 `row` 앞의 줄은 그대로 두고 그 줄부터 다시 짓는다. 짓지 못하면 거짓이고 계획은 그대로다.
pub(crate) fn rebuild_from<S: crate::storage::Storage>(
    plan: &mut InlineFlowPlan,
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    site: &RowsSite<'_>,
    from: RowsFrom,
    storage: &S,
) -> Result<bool, S::Error> {
    let style = styles.para_style(para);
    let dpi = site.dpi;
    let before = plan.text_spacing_before.unwrap_or(style.spacing_before);
    let rule = LineGridRule::for_paragraph(site.line_grid, styles.flow_options, Some(style));
    let grid = (!rule.is_inert()).then(|| FrameLineGrid { rule, line: LineGridLine::of_style(0, 0, 0, style, dpi) });
    let paragraph_box = ParagraphBox::body(site.column.width, style.margin_left, style.margin_right, dpi);
    if !paragraph_box.is_usable() {
        return Ok(false);
    }
    let kept = plan.text_rows.as_deref().unwrap_or_default();
    let row = from.row.min(kept.len());
    // 새 단이면 그 줄의 위끝이 곧 흐름이다(앞 간격은 문단의 첫 줄에만 있다).
    let (start, top) = match from.opens {
        Some(flow) => (flow - before, 0),
        None => {
            let end = row.checked_sub(1).filter(|_| !from.first).map_or(0, |last| {
                // 파일의 줄은 상자 높이가 아니라 글 높이로 나아간다.
                let last = &kept[last];
                last.vertical_pos.saturating_add(last.standing_height()).saturating_add(last.line_spacing)
            });
            // [hwpx-cowork] 2026-12-27 개체를 놓은 뒤 같은 줄을 다시 깎는 것이라 앞 개체에 이미 밀린 그 줄의 자리에서 시작한다. 앞 줄 끝으로 돌아가면 빈 앵커 줄이
            // 제 표만 보고 앞 그림 위에 남았다(공개 문서 `issue10204` 문단 162: 한/글 2,678 ↔ 1,998).
            (plan.start, kept.get(row).map_or(end, |now| now.vertical_pos.max(end)))
        }
    };
    let dx = px_to_hwpunit(site.column.x, dpi);
    // `clear` = 첫 줄이 이미 피하기를 마친 높이(HU). 그만큼 배제의 윗부분을 걷는다.
    let build = |before: f64, clear: Option<i32>| -> Result<Option<(Vec<LineSeg>, LayoutFrame)>, S::Error> {
        let dy = px_to_hwpunit(site.column.y + start + before + HAIR_PX, dpi);
        let mut shifted = storage.collect(site.exclusions.iter().cloned())?;
        for e in &mut shifted {
            e.horizontal = e.horizontal.start.saturating_sub(dx)..e.horizontal.end.saturating_sub(dx);
            e.vertical = e.vertical.start.saturating_sub(dy)..e.vertical.end.saturating_sub(dy);
            if let Some(clear) = clear.filter(|clear| e.vertical.start < *clear) {
                e.vertical.start = clear.min(e.vertical.end);
            }
        }
        let mut frame = paragraph_box.frame_with(top, shifted);
        frame.empty_anchor_exclusion = site.anchor.filter(|_| row == 0);
        frame.counts_float_codes = true;
        frame.line_grid = grid;
        frame.next_y_grid = if rule.base_on_grid { 0 } else { rule.grid.max(0) };
        if styles.flow_options.min_column_1mm {
            frame.minimum_width = 283;
        }
        Ok(fill(para, &mut frame, styles, dpi, from.utf16, (site.stored, site.tables), storage)?.map(|made| (made, frame)))
    };
    // [hwpx-cowork] 2026-12-27 앞 간격을 개체 아래에 더하는 호환 문단은 다시 지을 때도 앞 간격 없는 자리로 한 번만 피한다 — [`plan`] 의 첫 짓기와 같은 규칙이다
    // (한/글 2022 시험지 `compatanwh` anchor-0-700-*: 앵커 줄 2,203 은 2,902 에서 시작하는 그림 위에 선다. 700 을 먼저 더하면 1HU 걸려 그림 아래로 갔다).
    let beneath = row == 0
        && from.utf16 == 0
        && styles.flow_options.prev_spacing_beneath
        && style.spacing_before > 0.0
        && (rule.grid <= 0 || rule.base_on_grid)
        && !site.exclusions.is_empty();
    let probe = if beneath { build(0.0, None)? } else { None };
    let (before, clear) = match probe.as_ref().and_then(|(rows, _)| rows.first()) {
        Some(first) if first.vertical_pos > 0 => (hwpunit_to_px(first.vertical_pos, dpi) + style.spacing_before, None),
        Some(first) => (style.spacing_before, Some(first.line_height.max(0))),
        None => (before, None),
    };
    let Some((made, frame)) = build(before, clear)? else { return Ok(false) };
    if beneath {
        plan.text_spacing_before = Some(before);
    }
    let (extras, bodies) = match grid {
        Some(_) => (frame.project_top_extras(), frame.project_bodies()),
        None => (Vec::new(), Vec::new()),
    };
    let aligned = extras.len() == made.len() && bodies.len() == made.len();
    for (list, new) in [(&mut plan.text_line_top_extra, extras), (&mut plan.text_line_body, bodies)] {
        if aligned && list.len() >= row && grid.is_some() {
            list.truncate(row);
            storage.extend(list, new)?;
        } else {
            list.clear();
        }
    }
    let mut rows = plan.text_rows.take().unwrap_or_default();
    rows.truncate(row);
    storage.extend(&mut rows, made)?;
    let spacing_after = if rule.grid > 0 && !rule.base_on_grid {
        let after = (style.spacing_after * crate::renderer::HWPUNIT_PER_INCH / dpi).round() as i32;
        hwpunit_to_px(crate::renderer::typeset::paragraph::grid::ceil_to_grid(after, rule.grid), dpi)
    } else {
        style.spacing_after
    };
    plan.start = start;
    plan.end = start + before + hwpunit_to_px(frame.top, dpi) + spacing_after;
    plan.text_rows = Some(rows);
    plan.stopped_at = frame.stopped_at;
    plan.seats_objects = object_rows::holds_objects(para);
    plan.carved = true;
    Ok(true)
}

/// 문단의 첫 줄부터 지은 계획. 배제와 돌려주는 자리는 쪽 절대 px·HU 다(`plan_host_text_rows_with_storage` 와 같다).
pub(crate) fn plan<S: crate::storage::Storage>(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    placement: &ObjectPlacementFrame<'_>,
    site: &RowsSite<'_>,
    storage: &S,
) -> Result<Option<InlineFlowPlan>, S::Error> {
    let rows = RowsUse::Record { stored: site.stored, tables: site.tables };
    plan_text_rows_with_storage(para, styles, placement, site.exclusions, true, site.anchor, site.line_grid, true, rows, site.memo, storage)
}
