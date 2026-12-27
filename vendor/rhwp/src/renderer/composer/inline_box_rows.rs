//! 실제 인라인 상자를 담지 못하는 단일 저장 줄의 공통 프레임 투영.
use super::build_line::FillFrom;
use crate::model::paragraph::LineSeg;
use crate::model::{
    control::Control, paragraph::Paragraph, table::Table,
};
use crate::renderer::layout_frame::LayoutFrame;
use crate::renderer::{
    px_to_hwpunit, style_resolver::ResolvedStyleSet,
};

/// [hwpx-cowork] 2026-12-25 새 길 표 하나와 빈칸만 든 문단(`lane::SHARED`)에서 엔진이 지은 줄을 목록 채움으로 다시 지은 것. 지금 줄과 같으면 `None`.
///
/// 엔진이 지은 줄에는 옛 길로 잰 표 높이가 들어 있고, 본문 채움은 빈칸을 앞줄에 매단다. 한/글 2022: 빈칸 뒤에 안 드는 표는 둘째 줄이고(공개 문서 `issue6140` 문단 137 —
/// 한/글 6,413 · 본문 채움 13,899), 표 뒤에서 넘친 빈칸은 다음 줄이다(`wmf-zero-advance-replacement-char` 문단 223, 시험지 `u8_blank` full-sp). 이 채움은 그런 문단의
/// 줄을 한/글과 같게 짓는다(저장 줄 있음 491/493 · 지움 357/357 문단). 어울림 개체 옆에서 깎인 줄은 그대로 둔다.
///
/// [hwpx-cowork] 2026-12-26 글·줄바꿈·필드·글자처럼 개체 여럿이 섞인 문단([`rows_hold_tables`](crate::renderer::list_layout::rows_hold_tables))도 같다. 한/글은 저장 줄이
/// 있어도 글자처럼 개체가 처음 나오는 줄부터 문단 끝까지 새로 지으므로 저장 줄은 그 앞까지만 받는다. 고칠 때는
/// `tac_host_rows` 가 같은 함수로 줄을 다시 짓는다.
///
/// `across` = 문단이 놓인 단의 줄 범위. 여는 단계는 구역의 모든 문단을 첫 단 정의의 폭으로 지으므로, 뒤에서 두 단이 되는 구역(`issue6140`)은 지금 줄의 폭을 믿을 수 없다.
/// 없으면 지금 줄의 범위다.
pub(crate) fn rows_beside_blanks(
    source: &Paragraph,
    styles: &ResolvedStyleSet,
    dpi: f64,
    across: Option<std::ops::Range<i32>>,
) -> Option<Vec<LineSeg>> {
    if !crate::renderer::list_layout::rows_hold_tables(source) {
        return None;
    }
    let first = source.line_segs.first()?;
    let place = |seg: &LineSeg| (seg.column_start, seg.segment_width);
    let built = |seg: &LineSeg| seg.is_built();
    let filed = source.line_segs.iter().all(|seg| !built(seg));
    // 문단째 버리는 저장 줄(번호 머리, 부호 한가운데에서 시작하는 줄 …)은 처음부터 새로 짓는다.
    let stored = filed && crate::renderer::inline_flow::record_rows::takes_stored_rows(source, styles);
    // 어울림 개체 옆에서 깎인 줄은 조각이 둘이거나 폭이 줄마다 다르다.
    if source.line_segs.iter().any(|seg| place(seg) != place(first)) || !(filed || source.line_segs.iter().all(built)) {
        return None;
    }
    let across = across.filter(|_| !stored).unwrap_or(first.column_start..first.column_start.saturating_add(first.segment_width));
    if across.end <= across.start {
        return None;
    }
    let kept = if stored { first_object_row(source) } else { 0 };
    let start = source.line_segs[kept].vertical_pos;
    let mut frame = LayoutFrame::new(across, start, Vec::new());
    if styles.flow_options.min_column_1mm {
        frame.minimum_width = 283;
    }
    let from = FillFrom { utf16: if kept == 0 { 0 } else { source.line_seg_text_start(kept) }, head: kept == 0 };
    let mut rows = source.line_segs[..kept].to_vec();
    rows.extend(fill_seated_rows(source, &mut frame, styles, dpi, from)?);
    if stored {
        rows.iter_mut().for_each(|row| row.keep_kind_of(first));
        keep_page_origins(&mut rows, &source.line_segs);
    }
    // px 를 오가며 생긴 1HU 차이로는 바꾸지 않는다(아래 한 줄짜리 셈과 같은 까닭).
    let same = rows.len() == source.line_segs.len()
        && rows.iter().zip(&source.line_segs).all(|(a, b)| {
            a.text_start == b.text_start && (a.line_height - b.line_height).abs() <= 1 && (a.line_spacing - b.line_spacing).abs() <= 1
        });
    (!same).then_some(rows)
}

/// [hwpx-cowork] 2026-12-26 문단 가운데에서 쪽을 연 저장 줄은 새로 지은 줄에서도 그 자리에서 다시 센다. 첫 줄에서 이어 세면 뒤 문단의 저장 자리가 앞 쪽의 몫만큼 밀려 보인다(시험지 `z10_bare` c-tw: 표 둘이 61,380 · 0
/// 인 문단 뒤의 3,380 이 65,000 대로 읽혀, 그 뒤 글이 줄 간격 880 만큼 내려갔다).
fn keep_page_origins(rows: &mut [LineSeg], source: &[LineSeg]) {
    let opened = |start: u32| source.windows(2).find(|pair| pair[1].text_start == start && pair[1].vertical_pos < pair[0].vertical_pos).map(|pair| pair[1].vertical_pos);
    let mut moved = 0;
    for row in rows.iter_mut().skip(1) {
        if let Some(top) = opened(row.text_start) {
            moved = top - row.vertical_pos;
        }
        row.vertical_pos = row.vertical_pos.saturating_add(moved);
    }
}

/// 새 길 표의 크기가 얹힌 문단의 줄을 `from` 부터 끝까지 목록 채움으로 짓는다. 쪽 나눔이 쓰는 채움과 같다(`inline_flow/object_rows.rs`) — 여기에는 막는 개체가 없다. 채우지 못하면 `None`.
fn fill_seated_rows(source: &Paragraph, frame: &mut LayoutFrame, styles: &ResolvedStyleSet, dpi: f64, from: FillFrom) -> Option<Vec<LineSeg>> {
    use crate::renderer::inline_flow::object_rows;
    let tables = object_rows::table_boxes((0, source), styles, &[], dpi);
    if tables.len() != crate::renderer::list_layout::inline_tables(source).count() {
        return None;
    }
    let rows = object_rows::fill(source, frame, styles, dpi, (from.utf16, from.head), &tables)?;
    frame.stopped_at.is_none().then_some(rows)
}

/// 글자처럼 개체가 처음 나오는 저장 줄. 그 앞 줄은 저장된 그대로 받는다.
fn first_object_row(source: &Paragraph) -> usize {
    let marks = super::build_line::control_marks(source);
    let mark = source.controls.iter().zip(&marks).find(|(control, _)| control.is_treat_as_char_object()).map_or(0, |(_, mark)| *mark);
    let rows = source.line_segs.len();
    (1..rows).take_while(|row| source.line_seg_text_start(*row) <= mark).last().unwrap_or(0)
}

pub(crate) fn normalized_host_with_table_height_with_storage<S: crate::storage::Storage>(
    source: &Paragraph,
    styles: &ResolvedStyleSet,
    mut measure: impl FnMut(&Table, usize) -> Result<Option<i32>, S::Error>,
    storage: &S,
) -> Result<Option<Paragraph>, S::Error> {
    crate::storage::with_optional(|failure| {
        let [stored] = source.line_segs.as_slice() else {
            return None;
        };
        let style = styles.para_styles.get(source.para_shape_id as usize)?;
        if source.stored_text_partition_is_dirty()
            || source.text.contains(['\n', '\r', '\t'])
            || stored.line_height <= 0
            || stored.text_height != stored.line_height
            || stored.baseline_distance <= 0
            || stored.baseline_distance > stored.line_height
            || style.line_spacing_type != crate::model::style::LineSpacingType::Percent
            || style.vertical_alignment != 0
        {
            return None;
        }
        let mut owner = None;
        for (index, control) in source.controls.iter().enumerate() {
            if super::control_is_width_neutral_marker(control) {
                continue;
            }
            if owner.replace((index, control)).is_some() {
                return None;
            }
        }
        let (index, control) = owner?;
        // [hwpx-cowork] 2026-12-23 엔진이 문서를 열거나 고칠 때 지은 줄에는 옛 길로 잰 표 높이가 들어 있다. 새 길로 짠 높이로 바꾼다 — 줄이 줄어드는 것과 캡션이 든
        // 표도. 안 바꾸면 뒤 문단이 옛 줄의 자리로 돌아와 표와 겹친다(한/글 2022 줄 기록 issue9833 구역 7 문단 3680: 19,584, 옛 측정 18,384). px 를 오가며 생긴
        // 1HU 차이로는 바꾸지 않는다: 구역이 통째로 사본이 되어 다른 옛 길 표의 나눔까지 달라진다(issue10520).
        if let (Control::Table(table), true) =
            (control, stored.is_built())
        {
            if let Some((body, extra)) = table.seat.get() {
                let margins = i32::from(table.outer_margin_top).max(0) + i32::from(table.outer_margin_bottom).max(0);
                let font = source.char_shape_id_at(0).and_then(|id| styles.char_styles.get(id as usize));
                let text = font.map_or(0, |font| px_to_hwpunit(font.font_size, crate::renderer::DEFAULT_DPI));
                let height = (body + extra + margins).max(text);
                if (height - stored.line_height).abs() <= 1 {
                    return None;
                }
                let mut projected = crate::storage::optional(storage.clone_paragraph(source), failure)?;
                projected.line_segs[0].line_height = 0;
                super::line_breaking::apply_inline_control_line_height(&mut projected.line_segs[0], height);
                return Some(projected);
            }
        }
        let mut table_height = None;
        let height = match control {
            Control::Table(table) if table.common.treat_as_char && table.caption.is_none() => {
                let margins = i32::from(table.outer_margin_top)
                    .checked_add(i32::from(table.outer_margin_bottom))?;
                let declared = i32::try_from(table.seat_height()).ok()?;
                // 측정 전체를 항상 반복하지 않는다. 활성 서식보다 작은 빈 em 캐시가
                // 있거나, 선언한 상자 자체도 못 담는 줄에서만 같은 표 측정기를 쓴다.
                let stale_empty = !table.common.size_protect
                    && table.cells.iter().any(|cell| {
                        cell.paragraphs.iter().any(|paragraph| {
                            paragraph.text.is_empty()
                                && paragraph.controls.is_empty()
                                && crate::storage::optional(
                                    super::compose_paragraph_in_context_with_storage(
                                        paragraph, styles, storage,
                                    ),
                                    failure,
                                )
                                .is_none_or(|composed| composed.frame_geometry.is_some())
                        })
                    });
                let outside_row = declared.checked_add(margins)? > stored.line_height;
                let height = if !table.common.size_protect && (stale_empty || outside_row) {
                    // 줄은 실제로 그리는 표를 담는다. 행 합이 선언보다 작으면 한/글은 행
                    // 높이로 그리고 줄도 그만큼만 차지한다(`inline_control_occupied_size_hwp`
                    // 와 같은 규칙). 선언은 내용이 넘칠 때만 행에 밀려 커진다.
                    let height = crate::storage::optional(measure(table, index), failure)??;
                    if height > declared {
                        table_height = Some(u32::try_from(height).ok()?);
                    }
                    height
                } else {
                    declared
                };
                height.checked_add(margins)?
            }
            Control::Shape(shape) if shape.common().treat_as_char => {
                if crate::renderer::layout::shape_caption_for_layout(shape).is_some() {
                    return None;
                }
                // 저장 줄이 담아야 할 것은 실제 그리기에 전달하는 Common 프레임이다.
                // flow_height_hu의 흐름 상한에는 내부 그리기 좌표의 current_height도
                // 포함된다. 그 상한으로 유효한 저장 줄을 늘리면 좌표계만 큰 도형이
                // 뒤 표와 본문을 다음 쪽으로 밀어낸다.
                i32::try_from(shape.common().height)
                    .ok()?
                    .checked_add(i32::from(shape.common().margin.top))?
                    .checked_add(i32::from(shape.common().margin.bottom))?
            }
            Control::Picture(picture)
                if picture.common.treat_as_char && picture.caption.is_none() =>
            {
                super::inline_picture_size_hu(picture)
                    .1
                    .checked_add(i32::from(picture.common.margin.top))?
                    .checked_add(i32::from(picture.common.margin.bottom))?
            }
            Control::Form(form) if form.common.treat_as_char => i32::try_from(form.height)
                .ok()?
                .checked_add(i32::from(form.common.margin.top))?
                .checked_add(i32::from(form.common.margin.bottom))?,
            _ => return None,
        };
        if height <= stored.line_height {
            return None;
        }
        let mut projected = crate::storage::optional(storage.clone_paragraph(source), failure)?;
        // 일반 재조판도 사용하는 같은 줄 상자 생산자다. paint 전용 좌표 보정이나
        // clamp로 개체만 옮기지 않고 후속 문단도 이 프레임의 점유를 소비한다.
        super::line_breaking::apply_inline_control_line_height(&mut projected.line_segs[0], height);
        if let (Some(height), Control::Table(table)) =
            (table_height, &mut projected.controls[index])
        {
            table.common.height = height;
        }
        Some(projected)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 표 둘이 쪽 끝과 다음 쪽 맨 위에 나뉘어 저장된 문단(한/글 2022 시험지 `z10_bare` c-tw 의 문단 284: 61,380 · 0). 다시 지은 줄도 둘째 줄부터 그 쪽에서 센다. 되돌아간 줄이 없으면 이어 센 그대로다.
    #[test]
    fn a_rebuilt_row_that_opened_a_page_counts_from_its_origin() {
        let row = |text_start: u32, vertical_pos: i32| LineSeg { text_start, vertical_pos, ..Default::default() };
        let tops = |rows: &[LineSeg]| rows.iter().map(|row| row.vertical_pos).collect::<Vec<_>>();
        let mut rows = vec![row(0, 61_380), row(8, 63_760), row(16, 67_140)];
        keep_page_origins(&mut rows, &[row(0, 61_380), row(8, 0), row(16, 3_380)]);
        assert_eq!(tops(&rows), [61_380, 0, 3_380]);
        keep_page_origins(&mut rows, &[row(0, 100), row(8, 2_000), row(16, 4_000)]);
        assert_eq!(tops(&rows), [61_380, 0, 3_380]);
    }
}
