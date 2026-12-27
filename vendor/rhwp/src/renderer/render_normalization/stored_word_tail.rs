//! 줄 끝 재결합과 같은 원본 물리 프레임의 후속 원점을 함께 발행한다.
use crate::model::{
    control::Control,
    page::{ColumnDef, PageDef},
    paragraph::{ColumnBreakType, LineSeg, Paragraph},
};
use crate::renderer::{
    composer::{
        projects_current_marker_geometry, ParagraphBox,
    },
    page_layout::PageLayoutInfo,
    px_to_hwpunit,
    style_resolver::ResolvedStyleSet,
};

/// [hwpx-cowork] 저장 줄 투영 결과의 기억(2026-11-19, `renderer::layout_memo`).
///
/// 이 정규화는 쪽 나눔마다 구역의 모든 문단(표 칸 문단 포함)에 줄 투영을 다시 돌렸다 — 문단마다 현재
/// 글꼴 측정으로 줄을 새로 짜 저장 줄과 견준다(59쪽 보고서: 쪽 나눔 154ms 중 81ms). 투영은 문단 내용과
/// 상자(폭·문단 모양·본문/칸)·dpi·갱신 정책의 함수라 그 입력을 열쇠로 기억한다. 저장 줄의 세로 좌표는
/// 결과 줄에 실리므로 절대값 그대로 열쇠에 넣는다(`FingerprintScope::FlowExact`).
pub(crate) type StoredRowsMemo = crate::renderer::layout_memo::ContentMemo<StoredRows>;

/// [hwpx-cowork] 문서가 쥘 저장 줄 투영 기억. 열쇠가 저장 줄의 세로 좌표를 그대로 담으므로 저장 줄 없는 문서에서는
/// 구조 편집마다 뒤 문단의 항목이 새로 생기고 옛 항목은 쓰이지 않는다 — 다른 기억보다 상한을 작게 두어
/// 낡은 항목이 일찍 버려지게 한다(항목 하나는 70바이트 안팎).
pub(crate) fn new_stored_rows_memo() -> StoredRowsMemo {
    StoredRowsMemo::with_budget(120_000, 6 * 1024 * 1024)
}

/// 문단 하나의 투영 결과.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum StoredRows {
    /// 본문 상자 투영이 줄을 바꾸는가 — 흐름의 간격 축을 다시 세울지 정하는 탐침.
    BodyBoxProbe(bool),
    /// 새 줄과 공백 규칙(바꿀 것이 없으면 `None`).
    Rows(Option<(Vec<LineSeg>, Vec<(u32, crate::model::paragraph::SpaceMetric)>)>),
}

const KIND_BODY_BOX_PROBE: u8 = 2;
const KIND_FLOW_ROWS: u8 = 3;

fn stored_rows_key(
    kind: u8,
    paragraph: &Paragraph,
    styles: &ResolvedStyleSet,
    width: f64,
    body: bool,
    dpi: f64,
    flags: u32,
) -> Option<crate::renderer::layout_memo::MemoKey> {
    if !width.is_finite() {
        return None;
    }
    let content = crate::renderer::composer::cell_compose_memo::paragraph_fingerprint(
        paragraph,
        crate::renderer::composer::cell_compose_memo::FingerprintScope::FlowExact,
    )?;
    Some(crate::renderer::layout_memo::MemoKey {
        kind,
        content,
        a: width.to_bits(),
        b: dpi.to_bits(),
        c: styles.section_tab_key(),
        flags: u32::from(body) | flags << 1,
    })
}

fn stored_rows_bytes(rows: &StoredRows) -> Option<usize> {
    let base = std::mem::size_of::<(crate::renderer::layout_memo::MemoKey, StoredRows)>();
    Some(match rows {
        StoredRows::BodyBoxProbe(_) | StoredRows::Rows(None) => base,
        StoredRows::Rows(Some((lines, spaces))) => {
            base
                + std::mem::size_of_val(lines.as_slice())
                + std::mem::size_of_val(spaces.as_slice())
        }
    })
}

fn uniform_column_width(page: &PageDef, columns: &ColumnDef, dpi: f64) -> Option<f64> {
    let layout = PageLayoutInfo::from_page_def(page, columns, dpi);
    let width = layout.column_areas.first()?.width;
    // 너비가 다른 단은 현재 문단의 실제 소유 단 없이 첫 단으로 추측하지 않는다.
    layout
        .column_areas
        .iter()
        .all(|column| px_to_hwpunit(column.width, dpi) == px_to_hwpunit(width, dpi))
        .then_some(width)
}

fn frame_advance(lines: &[LineSeg]) -> Option<i32> {
    let first = lines.first()?;
    let last = lines.last()?;
    last.vertical_pos
        .checked_add(last.line_height)?
        .checked_add(last.line_spacing)?
        .checked_sub(first.vertical_pos)
}

/// 겹쳐 그리는 개체는 보이더라도 문단 글줄의 간격을 대신 소비하지 않는다.
fn paragraph_owns_line_spacing(paragraph: &Paragraph) -> bool {
    use crate::model::shape::TextWrap;
    paragraph
        .controls
        .iter()
        .enumerate()
        .all(|(index, control)| {
            if crate::renderer::cell_control_is_text_metadata(control) {
                return true;
            }
            if let Control::Picture(picture) = control {
                if picture.common.treat_as_char {
                    let (_, height) =
                        crate::renderer::composer::inline_picture_occupied_size_hu(picture);
                    // 인라인 그림은 줄 안에서 이미 점유한다. 소유 줄이 그 높이를
                    // 담고 있으면 다음 문단의 간격을 대신 소비하는 block이 아니다.
                    return height > 0
                        && crate::renderer::layout::control_line_seg_index(paragraph, index)
                            .and_then(|line| paragraph.line_segs.get(line))
                            .is_some_and(|line| line.line_height >= height);
                }
            }
            let common = match control {
                Control::Shape(shape) => shape.common(),
                Control::Picture(picture) => &picture.common,
                Control::Table(table) => &table.common,
                _ => return false,
            };
            !common.treat_as_char
                && matches!(
                    common.text_wrap,
                    TextWrap::InFrontOfText | TextWrap::BehindText
                )
        })
}

pub(crate) fn stored_closed_table_row_frames_with_storage<S: crate::storage::Storage>(
    table: &crate::model::table::Table,
    storage: &S,
) -> Result<Option<std::collections::HashMap<u16, u32>>, S::Error> {
    crate::storage::with_optional(|failure| {
        if table.common.height == 0
            || !crate::renderer::float_placement::stored_complete_column_frame(table)
        {
            return None;
        }
        let mut rows = std::collections::HashMap::<u16, u32>::new();
        for cell in &table.cells {
            if cell.row_span != 1 || cell.line_wrap != 0 {
                return None;
            }
            let padding = cell.effective_padding(&table.padding);
            if padding.top < 0 || padding.bottom < 0 {
                return None;
            }
            let ink = crate::renderer::float_placement::stored_plain_cell_ink_height(cell)?;
            let end = u32::try_from(ink)
                .ok()?
                .checked_add(padding.top as u32)?
                .checked_add(padding.bottom as u32)?;
            if !rows.contains_key(&cell.row) {
                crate::storage::optional(storage.reserve_map(&mut rows, 1), failure)?;
            }
            let height = rows.entry(cell.row).or_default();
            *height = (*height).max(cell.height).max(end);
        }
        let total = (0..table.row_count).try_fold(0_u64, |sum, row| {
            sum.checked_add(u64::from(*rows.get(&row)?))
        })?;
        let spacing = u64::try_from(table.cell_spacing)
            .ok()?
            .checked_mul(u64::from(table.row_count.saturating_sub(1)))?;
        (total.checked_add(spacing)? == u64::from(table.common.height)).then_some(rows)
    })
}

#[derive(Clone, Copy)]
struct NormalizationPolicy<'a> {
    refresh_markers: bool,
    previous_margin_styles: Option<&'a ResolvedStyleSet>,
    // [hwpx-cowork] 2026-11-10 성능: 이 흐름(같은 `styles`)의 대체 프로그램 스타일 작업본.
    source_program_scratch: &'a crate::renderer::composer::SourceProgramScratch,
    // [hwpx-cowork] 문서가 쥔 저장 줄 투영 기억(없으면 늘 새로 계산한다).
    rows_memo: Option<&'a StoredRowsMemo>,
}

pub(crate) fn normalize_with_storage<S: crate::storage::Storage>(
    original: &[Paragraph],
    styles: &ResolvedStyleSet,
    page: &PageDef,
    initial_columns: &ColumnDef,
    refresh_markers: bool,
    dpi: f64,
    previous_margin_styles: Option<&ResolvedStyleSet>,
    // [hwpx-cowork] 문서가 쥔 저장 줄 투영 기억. 한정된 Storage 와 옛 여백 투영 경로에서는 쓰지 않는다.
    rows_memo: Option<&StoredRowsMemo>,
    storage: &S,
) -> Result<Option<Vec<Paragraph>>, S::Error> {
    let source_program_scratch = crate::renderer::composer::SourceProgramScratch::new(None);
    normalize_flow_with_storage(
        original,
        styles,
        uniform_column_width(page, initial_columns, dpi),
        Some(page),
        true,
        NormalizationPolicy {
            refresh_markers,
            previous_margin_styles,
            source_program_scratch: &source_program_scratch,
            rows_memo: rows_memo
                .filter(|memo| S::UNBOUNDED && previous_margin_styles.is_none() && memo.enabled()),
        },
        dpi,
        storage,
    )
}

// [hwpx-cowork] 본문 상자 탐침과 실제 투영은 같은 원본 순서를 갖는다. 양쪽 모두
// 다음 입력에 양보하면서 단 폭·이전 세로 원점·누적 이동량을 그대로 이어 간다.
struct StoredFlowProgress {
    probe: usize,
    probe_width: Option<f64>,
    rebuild: bool,
    cursor: usize,
    width: Option<f64>,
    shift: i32,
    previous_vpos: Option<i32>,
    result: Vec<Paragraph>,
    changed: bool,
    pending: bool,
}

impl StoredFlowProgress {
    fn new(width: Option<f64>, result: Vec<Paragraph>) -> Self {
        Self {
            probe: 0,
            probe_width: width,
            rebuild: false,
            cursor: 0,
            width,
            shift: 0,
            previous_vpos: None,
            result,
            changed: false,
            pending: false,
        }
    }
}

// [hwpx-cowork] 원본에 앞 단계 투영이 필요했던 경우에만 그 사본을 조각 사이에 소유한다.
pub(crate) struct StoredBodyRowsJob {
    pub(crate) section: usize,
    input: Option<Vec<Paragraph>>,
    flow: StoredFlowProgress,
    refresh_markers: bool,
    previous_margins: Option<ResolvedStyleSet>,
    scratch: crate::renderer::composer::SourceProgramScratch,
}

impl StoredBodyRowsJob {
    pub(crate) fn new(
        section: usize,
        input: Option<Vec<Paragraph>>,
        count: usize,
        page: &PageDef,
        columns: &ColumnDef,
        dpi: f64,
        refresh_markers: bool,
        previous_margins: Option<ResolvedStyleSet>,
    ) -> Self {
        Self {
            section,
            input,
            flow: StoredFlowProgress::new(
                uniform_column_width(page, columns, dpi),
                Vec::with_capacity(count),
            ),
            refresh_markers,
            previous_margins,
            scratch: crate::renderer::composer::SourceProgramScratch::new(None),
        }
    }

    pub(crate) fn advance(
        &mut self,
        source: &[Paragraph],
        styles: &ResolvedStyleSet,
        page: &PageDef,
        dpi: f64,
        memo: &StoredRowsMemo,
    ) -> std::task::Poll<Option<Vec<Paragraph>>> {
        let policy = NormalizationPolicy {
            refresh_markers: self.refresh_markers,
            previous_margin_styles: self.previous_margins.as_ref(),
            source_program_scratch: &self.scratch,
            rows_memo: (self.previous_margins.is_none() && memo.enabled()).then_some(memo),
        };
        let result = normalize_flow_step(
            self.input.as_deref().unwrap_or(source),
            styles,
            Some(page),
            true,
            policy,
            dpi,
            &crate::storage::Unbounded,
            &mut self.flow,
            4,
        )
        .unwrap_or_else(|never| match never {});
        if self.flow.pending {
            std::task::Poll::Pending
        } else {
            std::task::Poll::Ready(result)
        }
    }
}

fn normalize_flow_with_storage<S: crate::storage::Storage>(
    original: &[Paragraph],
    styles: &ResolvedStyleSet,
    width: Option<f64>,
    body_page: Option<&PageDef>,
    refresh_text: bool,
    policy: NormalizationPolicy<'_>,
    dpi: f64,
    storage: &S,
) -> Result<Option<Vec<Paragraph>>, S::Error> {
    let mut state = StoredFlowProgress::new(width, storage.vec(original.len())?);
    normalize_flow_step(
        original,
        styles,
        body_page,
        refresh_text,
        policy,
        dpi,
        storage,
        &mut state,
        usize::MAX,
    )
}

fn normalize_flow_step<S: crate::storage::Storage>(
    original: &[Paragraph],
    styles: &ResolvedStyleSet,
    body_page: Option<&PageDef>,
    refresh_text: bool,
    policy: NormalizationPolicy<'_>,
    dpi: f64,
    storage: &S,
    state: &mut StoredFlowProgress,
    count: usize,
) -> Result<Option<Vec<Paragraph>>, S::Error> {
    state.pending = false;
    crate::storage::with_optional(|failure| {
        let NormalizationPolicy {
            refresh_markers,
            previous_margin_styles,
            source_program_scratch,
            rows_memo,
        } = policy;
        // 본문 상자의 모순과 실제 문자 경계 이동이 함께 확인된 흐름만 현재
        // 문단 간격 축을 발행한다. 유효한 저장 상자는 더 적게 채워져도 유지한다.
        let mut probe_width = state.probe_width;
        let mut rebuild_body_spacing = state.rebuild;
        if body_page.is_some() && !rebuild_body_spacing && state.probe < original.len() {
            let end = state.probe.saturating_add(count).min(original.len());
            for paragraph in &original[state.probe..end] {
                for control in &paragraph.controls {
                    if let (Some(page), Control::ColumnDef(columns)) = (body_page, control) {
                        probe_width = uniform_column_width(page, columns, dpi);
                    }
                }
                if let Some(width) = probe_width {
                    let style = styles.para_styles.get(paragraph.para_shape_id as usize);
                    let box_ = ParagraphBox::body_for_style(width, style, dpi);
                    let probe = || -> Result<bool, S::Error> {
                        Ok(
                            crate::renderer::composer::project_current_body_box_rows_with_storage(
                                paragraph, &box_, styles, dpi, storage,
                            )?
                            .is_some(),
                        )
                    };
                    // [hwpx-cowork] 같은 문단·같은 상자의 탐침 결과는 문서의 기억을 쓴다.
                    let changes_rows = match rows_memo {
                        Some(memo) => memo
                            .get_or_compute(
                                stored_rows_key(
                                    KIND_BODY_BOX_PROBE,
                                    paragraph,
                                    styles,
                                    width,
                                    true,
                                    dpi,
                                    0,
                                ),
                                stored_rows_bytes,
                                |found, fresh| found == fresh,
                                || {
                                    format!(
                                        "stored rows probe: chars={} lines={} width={width}",
                                        paragraph.text.chars().count(),
                                        paragraph.line_segs.len()
                                    )
                                },
                                || probe().map(StoredRows::BodyBoxProbe),
                            )
                            .map(|found| matches!(found, StoredRows::BodyBoxProbe(true))),
                        None => probe(),
                    };
                    if crate::storage::optional(changes_rows, failure)? {
                        rebuild_body_spacing = true;
                        break;
                    }
                }
            }
            state.probe = end;
            state.probe_width = probe_width;
            state.rebuild = rebuild_body_spacing;
            if !rebuild_body_spacing && end < original.len() {
                state.pending = true;
                return None;
            }
        }
        let mut width = state.width;
        let mut shift = state.shift;
        let mut previous_source_vpos = state.previous_vpos;
        let mut result = std::mem::take(&mut state.result);
        let mut changed = state.changed;
        let end = state.cursor.saturating_add(count).min(original.len());
        for source_index in state.cursor..end {
            let source = &original[source_index];
            if source.column_type != ColumnBreakType::None
                || styles
                    .para_styles
                    .get(source.para_shape_id as usize)
                    .is_some_and(|style| style.page_break_before)
            {
                shift = 0;
            }
            for control in &source.controls {
                if let (Some(page), Control::ColumnDef(columns)) = (body_page, control) {
                    width = uniform_column_width(page, columns, dpi);
                    shift = 0;
                }
            }
            if rebuild_body_spacing
                && source.column_type == ColumnBreakType::None
                && !styles
                    .para_styles
                    .get(source.para_shape_id as usize)
                    .is_some_and(|style| style.page_break_before)
            {
                if let Some(previous) = source_index.checked_sub(1).and_then(|i| original.get(i)) {
                    // 실제 개체가 소유한 간격은 이 문자 사다리로 추측하지 않는다.
                    if paragraph_owns_line_spacing(previous)
                        && paragraph_owns_line_spacing(source)
                        && !previous.stored_text_partition_is_dirty()
                        && !source.stored_text_partition_is_dirty()
                    {
                        if let Some((last, first)) =
                            previous.line_segs.last().zip(source.line_segs.first())
                        {
                            let gap = i64::from(first.vertical_pos)
                                - i64::from(last.vertical_pos)
                                - i64::from(last.line_height)
                                - i64::from(last.line_spacing);
                            let after = styles
                                .para_styles
                                .get(previous.para_shape_id as usize)
                                .map_or(0, |style| px_to_hwpunit(style.spacing_after, dpi));
                            let before = styles
                                .para_styles
                                .get(source.para_shape_id as usize)
                                .map_or(0, |style| px_to_hwpunit(style.spacing_before, dpi));
                            let declared = i64::from(after) + i64::from(before);
                            if after >= 0
                                && before >= 0
                                && gap < declared
                                && (gap == 0 || gap == i64::from(after) || gap == i64::from(before))
                                && !first.is_first_line_of_page()
                                && !first.is_first_line_of_column()
                                && first.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
                                && last.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0
                            {
                                shift = shift.checked_add(i32::try_from(declared - gap).ok()?)?;
                            }
                        }
                    }
                }
            }
            let mut paragraph = crate::storage::optional(storage.clone_paragraph(source), failure)?;
            for control in &mut paragraph.controls {
                let Control::Table(table) = control else {
                    continue;
                };
                let mut row_frames = std::collections::HashMap::<u16, u32>::new();
                for cell in &table.cells {
                    if cell.row_span == 1 {
                        if !row_frames.contains_key(&cell.row) {
                            crate::storage::optional(
                                storage.reserve_map(&mut row_frames, 1),
                                failure,
                            )?;
                        }
                        let height = row_frames.entry(cell.row).or_default();
                        *height = (*height).max(cell.height);
                    }
                }
                if let Some(closed) = crate::storage::optional(
                    stored_closed_table_row_frames_with_storage(table, storage),
                    failure,
                )? {
                    row_frames = closed;
                }
                for cell in &mut table.cells {
                    if cell.text_direction != 0 || cell.line_wrap != 0 {
                        continue;
                    }
                    let padding = cell.effective_padding(&table.padding);
                    let Some(inner_hu) = i32::try_from(cell.width).ok().and_then(|width| {
                        width
                            .checked_sub(i32::from(padding.left))?
                            .checked_sub(i32::from(padding.right))
                    }) else {
                        continue;
                    };
                    if inner_hu <= 0 {
                        continue;
                    }
                    // 괘선의 누적 px 좌표를 다시 빼면 정수 폭이 1HU 작아질 수 있다.
                    // 원본의 정수 길이에서 내용 폭을 계산한 뒤 기존 셀 폭 계약에 전달한다.
                    let inner = crate::renderer::composer::cell_inner_text_width(
                        crate::renderer::hwpunit_to_px(inner_hu, dpi),
                        0.0,
                        0.0,
                        dpi,
                    );
                    let frame = if cell.row_span == 1 {
                        row_frames.get(&cell.row).copied().unwrap_or(cell.height)
                    } else {
                        cell.height
                    };
                    if let Some(previous) = previous_margin_styles {
                        if let Some(projected) =
                            crate::storage::optional(crate::renderer::composer::stored_margin_context::project_cell_with_storage(
                                &cell.paragraphs,
                                inner,
                                styles,
                                previous,
                                dpi, storage,
                            ), failure)?
                        {
                            cell.paragraphs = projected;
                            changed = true;
                            continue;
                        }
                    }
                    let stale = stored_text_exceeds_frame(cell, frame, &padding);
                    if let Some(projected) = crate::storage::optional(
                        normalize_flow_with_storage(
                            &cell.paragraphs,
                            styles,
                            Some(inner),
                            None,
                            stale,
                            policy,
                            dpi,
                            storage,
                        ),
                        failure,
                    )? {
                        cell.paragraphs = projected;
                        changed = true;
                    }
                }
            }
            let mut origin_changed = false;
            for line in &mut paragraph.line_segs {
                let source_vpos = line.vertical_pos;
                if line.is_first_line_of_page()
                    || line.is_first_line_of_column()
                    || previous_source_vpos.is_some_and(|previous| source_vpos < previous)
                {
                    shift = 0;
                }
                previous_source_vpos = Some(source_vpos);
                line.vertical_pos = source_vpos.checked_add(shift)?;
                origin_changed |= shift != 0;
            }
            if origin_changed {
            }
            if let Some(width) = width {
                if let Some(previous) = previous_margin_styles.filter(|_| body_page.is_some()) {
                    if let Some(projected) = crate::storage::optional(
                        crate::renderer::composer::stored_margin_context::project_body_with_storage(
                            &paragraph, width, styles, previous, dpi, storage,
                        ),
                        failure,
                    )? {
                        let old_advance = frame_advance(&paragraph.line_segs)?;
                        let new_advance = frame_advance(&projected.line_segs)?;
                        shift = shift.checked_add(new_advance.checked_sub(old_advance)?)?;
                        paragraph = projected;
                        changed = true;
                    }
                }
                let style = styles.para_styles.get(paragraph.para_shape_id as usize);
                let box_ = if body_page.is_some() {
                    ParagraphBox::body_for_style(width, style, dpi)
                } else {
                    ParagraphBox::content_for_style(width, style, dpi)
                };
                // 현재 측정으로 더 적은 줄에 들어간다는 사실만으로 정상 저장 줄을
                // 무효화하지 않는다. 원문 문자에 없는 목록 마커는 문서 순서에서
                // 해소한 실제 기하를 갱신해야 하며, 같은 결과가 채움·높이에 참여한다.
                // [hwpx-cowork] 아래 투영 순서·선택은 종전 그대로다 — 한 문단의 결과를 한 값으로 모아
                // 문서의 기억(`StoredRowsMemo`)에 넣을 수 있게 닫힘으로 묶었다.
                let project = || -> Result<
                    Option<(Vec<LineSeg>, Vec<(u32, crate::model::paragraph::SpaceMetric)>)>,
                    S::Error,
                > {
                    let spans_physical_frames =
                        crate::renderer::composer::stored_rows_cross_physical_frame(&paragraph);
                    let mut current_rows = if body_page.is_some() {
                        crate::renderer::composer::project_current_body_box_rows_with_storage(
                            &paragraph, &box_, styles, dpi, storage,
                        )?
                    } else {
                        None
                    };
                    if current_rows.is_none() {
                        current_rows =
                            crate::renderer::composer::project_current_source_program_rows_with_scratch(
                                &paragraph, &box_, styles, source_program_scratch, dpi, storage,
                            )?;
                    }
                    if current_rows.is_none() {
                        current_rows =
                            crate::renderer::composer::project_current_marker_height_rows_with_storage(
                                &paragraph, &box_, styles, dpi, storage,
                            )?;
                    }
                    let selected_program_rows = crate::renderer::composer::project_stored_rows_with_selected_program_with_storage(&paragraph, &box_, styles, dpi, storage)?;
                    if let Some(rows) = selected_program_rows.or(current_rows) {
                        return Ok(Some(rows));
                    }
                    if !refresh_markers
                        || !(refresh_text || spans_physical_frames)
                        || !projects_current_marker_geometry(&paragraph, &box_, styles)
                    {
                        return Ok(None);
                    }
                    let first = paragraph.line_segs[0].vertical_pos;
                    let frame = box_.frame(first);
                    crate::renderer::composer::project_stored_soft_wraps_with_storage(
                        &paragraph, &frame, styles, dpi, false, storage,
                    )
                };
                let projected = match rows_memo {
                    Some(memo) => memo
                        .get_or_compute(
                            stored_rows_key(
                                KIND_FLOW_ROWS,
                                &paragraph,
                                styles,
                                width,
                                body_page.is_some(),
                                dpi,
                                u32::from(refresh_markers) | u32::from(refresh_text) << 1,
                            ),
                            stored_rows_bytes,
                            |found, fresh| found == fresh,
                            || {
                                format!(
                                    "stored rows: chars={} lines={} width={width} body={}",
                                    paragraph.text.chars().count(),
                                    paragraph.line_segs.len(),
                                    body_page.is_some()
                                )
                            },
                            || project().map(StoredRows::Rows),
                        )
                        .and_then(|found| match found {
                            StoredRows::Rows(rows) => Ok(rows),
                            // 열쇠의 종류가 달라 올 수 없는 값 — 그대로 계산한다.
                            StoredRows::BodyBoxProbe(_) => project(),
                        }),
                    None => project(),
                };
                if let Some((lines, spaces)) = crate::storage::optional(projected, failure)? {
                    let old_advance = frame_advance(&paragraph.line_segs)?;
                    let new_advance = frame_advance(&lines)?;
                    shift = shift.checked_add(new_advance.checked_sub(old_advance)?)?;
                    paragraph.replace_line_segs_with_space_metrics(lines, spaces);
                    changed = true;
                }
            }
            crate::storage::optional(storage.push(&mut result, paragraph), failure)?;
        }
        if end < original.len() {
            state.cursor = end;
            state.width = width;
            state.shift = shift;
            state.previous_vpos = previous_source_vpos;
            state.result = result;
            state.changed = changed;
            state.pending = true;
            return None;
        }
        changed.then_some(result)
    })
}

/// [hwpx-cowork] 2026-12-25 줄을 다시 셈한 사본에도 저장된 쪽 원점을 남긴다. 본문 상자에 맞춰 다시 셈한 문단은 줄을 이어 세므로 문단 가운데서 쪽 맨 위(0)로 되감긴 줄이 앞 줄 아래로
/// 이어지고, 그만큼(쪽 하나)이 다음 되감김까지 뒤 문단 모두에 더해졌다 — 공개 간장 보고서 문단 940 의 여덟째 줄 0 → 70,300, 뒤 일곱 문단 + 70,300. 조판은 거기서 저장된 쪽이
/// 나뉜 것을 모르고 줄을 각주 위에 하나 더 둔다. 줄 수가 달라진 문단은 어느 줄이 원점인지 몰라 다음 문단부터 맞춘다.
pub(crate) fn keep_page_origins(source: &[Paragraph], projected: &mut [Paragraph]) {
    let (mut lifted, mut above, mut lost) = (0i32, None::<i32>, false);
    for (from, copy) in source.iter().zip(projected) {
        let same = from.line_segs.len() == copy.line_segs.len();
        for row in 0..copy.line_segs.len() {
            if let Some(line) = from.line_segs.get(row).filter(|_| same || row == 0) {
                if above.is_some_and(|above| line.vertical_pos < above) || std::mem::take(&mut lost) {
                    lifted = copy.line_segs[row].vertical_pos.saturating_sub(line.vertical_pos);
                }
                above = Some(line.vertical_pos);
            }
            copy.line_segs[row].vertical_pos = copy.line_segs[row].vertical_pos.saturating_sub(lifted);
        }
        if !same {
            lost = from.line_segs.windows(2).any(|pair| pair[1].vertical_pos < pair[0].vertical_pos);
            above = from.line_segs.last().map(|line| line.vertical_pos);
        }
    }
}

fn stored_text_exceeds_frame(
    cell: &crate::model::table::Cell,
    frame_height: u32,
    padding: &crate::model::Padding,
) -> bool {
    if cell.dirty_flag || frame_height == 0 || frame_height > i32::MAX as u32 {
        return false;
    }
    let mut end = 0_i64;
    let mut first = true;
    for para in &cell.paragraphs {
        if !para.controls.is_empty()
            || para.column_type != ColumnBreakType::None
            || para.stored_text_partition_is_dirty()
            || para.cell_format_vpos_dirty
            || para.line_segs.is_empty()
        {
            return false;
        }
        for line in &para.line_segs {
            if line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
                || line.line_height <= 0
                || line.line_spacing < 0
                || i64::from(line.vertical_pos) < end
                || (!first && (line.is_first_line_of_page() || line.is_first_line_of_column()))
            {
                return false;
            }
            end = i64::from(line.vertical_pos) + i64::from(line.line_height);
            first = false;
        }
    }
    !first && end + i64::from(padding.top) + i64::from(padding.bottom) > i64::from(frame_height)
}

#[cfg(test)]
mod page_origin_tests {
    use super::*;

    fn paragraph(tops: &[i32]) -> Paragraph {
        let line = |&top: &i32| LineSeg { vertical_pos: top, line_height: 1_000, text_height: 1_000, line_spacing: 1_000, ..Default::default() };
        Paragraph { line_segs: tops.iter().map(line).collect(), ..Paragraph::new_empty() }
    }
    fn tops(paragraphs: &[Paragraph]) -> Vec<Vec<i32>> {
        paragraphs.iter().map(|p| p.line_segs.iter().map(|line| line.vertical_pos).collect()).collect()
    }

    /// 다시 셈한 줄은 문단 안에서 이어 세어 쪽 원점을 잃고, 그만큼이 다음 되감김까지 뒤 문단에 더해진다(간장 보고서 문단 940~947 의 수). 원점이 돌아오면 뒤 문단도 제자리다.
    #[test]
    fn the_page_origin_inside_a_reprojected_paragraph_survives() {
        let source = [paragraph(&[64_300]), paragraph(&[66_300, 68_300, 0]), paragraph(&[2_000, 4_000]), paragraph(&[67_340, 0]), paragraph(&[2_000])];
        let mut projected = vec![paragraph(&[64_300]), paragraph(&[66_300, 68_300, 70_300]), paragraph(&[72_300, 74_300]), paragraph(&[137_640, 0]), paragraph(&[2_000])];
        keep_page_origins(&source, &mut projected);
        assert_eq!(tops(&projected), tops(&source));
    }

    /// 앞 줄이 커져 밀린 자리는 다음 되감김까지 그대로 밀려 있다. 줄 수가 달라진 문단은 어느 줄이 원점인지 모르므로 다음 문단부터 맞춘다.
    #[test]
    fn a_shift_made_by_taller_lines_is_kept_until_the_next_page_origin() {
        let source = [paragraph(&[0, 2_000]), paragraph(&[4_000]), paragraph(&[0]), paragraph(&[2_000, 4_000, 0]), paragraph(&[2_000])];
        let mut projected = vec![paragraph(&[0, 2_300]), paragraph(&[4_600]), paragraph(&[0]), paragraph(&[2_000, 4_000]), paragraph(&[8_000])];
        keep_page_origins(&source, &mut projected);
        assert_eq!(tops(&projected), [vec![0, 2_300], vec![4_600], vec![0], vec![2_000, 4_000], vec![2_000]]);
    }
}
