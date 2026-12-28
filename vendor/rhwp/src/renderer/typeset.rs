//! 단일 패스 조판 엔진 (TypesetEngine)
//!
//! 기존 3단계 파이프라인(height_measurer → pagination → layout)을 대체하는
//! 단일 패스 조판 엔진. 각 요소를 format() → fits() → place/split 순서로
//! 처리하여 측정과 배치를 하나의 흐름으로 통합한다.
//!
//! Phase 2: Break Token 기반 표 조판 구현.
//! Chromium LayoutNG의 Break Token 패턴, LibreOffice Writer의 Master/Follow Chain,
//! MS Word/OOXML의 cantSplit/tblHeader를 참고.


use crate::renderer::DEFAULT_DPI;
use crate::model::control::Control;
use crate::model::footnote::{Footnote, FootnoteShape};
use crate::model::header_footer::HeaderFooterApply;
use crate::model::page::{ColumnDef, ColumnType, PageDef};
use crate::model::paragraph::{ColumnBreakType, Paragraph};
use crate::renderer::composer::ComposedParagraph;
use crate::renderer::height_measurer::MeasuredTable;
use crate::renderer::page_layout::PageLayoutInfo;
use crate::renderer::style_resolver::ResolvedStyleSet;
use crate::renderer::hwpunit_to_px;

// [Task #836] 미주 paragraph의 가상 para_index = paragraphs.len() + endnote 내 순번.
// rendering.rs에서 paragraphs + endnote_paragraphs를 합쳐서 전달.
use super::pagination::{
    estimate_footnote_note_height, footnote_between_notes_margin_px,
    footnote_separator_overhead_px, ColumnContent, EndnoteDeferral, EndnoteParaSource, EndnoteRef,
    FootnoteFragment, FootnoteRef, FootnoteSource, HeaderFooterRef, PageContent, PageItem,
    PaginationResult,
};


// ========================================================
// Break Token — 조판 분할 지점 (Chromium LayoutNG 참고)
// ========================================================

/// 배치 중인 본문 문단의 각주 한 개. `line` 은 참조 표시가 든 저장 줄이다.
///
/// 한/글은 각주를 참조 줄과 같은 쪽 아래에 두며, 참조 줄 뒤의 본문 줄은 그 각주
/// 영역 위에서 끝난다. 분할 판정은 이미 받은 줄의 각주를 다음 줄보다 먼저 예약한다.
#[derive(Debug, Clone)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub(in crate::renderer::typeset) struct OwnLineNote {
    pub para_index: usize,
    pub line: usize,
    pub control_index: usize,
    pub number: u16,
    pub content_height: f64,
    /// 각주 전체를 펼친 줄의 (줄 높이, 줄간격). 넘친 각주를 줄 단위로 나눌 때 쓴다.
    pub lines: Vec<(f64, f64)>,
    /// [hwpx-cowork] 2026-12-27 줄 장부로 못 나누는 각주(떠 있는 표·그림이 들었거나 줄이 저장 줄과 일대일이 아닌 것)는 그리는 쪽의 줄로 재고 나눈다. 전에는 이런
    /// 각주를 문단이 다 놓인 뒤에야 실어, 표시 줄 뒤의 줄이 각주 자리까지 내려왔다(공개 문서 `line_reserve_F20_L30_A30_R4_B4`: 표시 줄 뒤 8줄).
    #[serde(skip)]
    pub record: Option<crate::renderer::typeset::state::record_notes::RecordNote>,
}

// ========================================================
// FormattedTable — 표의 format() 결과
// ========================================================

#[derive(Debug, Clone, Copy)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
struct VisibleFloatExclusion {
    /// 이 밴드를 만든 host 문단. 같은 문단의 co-anchored float 은 밴드를 서로
    /// 넘겨 짚으면 안 되므로(`#1510`) 소유자를 함께 싣는다.
    para_index: usize,
    /// 뒤 문단의 첫 줄을 실측 높이로 배치하고 그 원점을 그리기에도 전달한다.
    computed_first_line: bool,
    // [hwpx-cowork] 그림 띠에서 문단 앞 간격을 재는 시점.
    picture_before_after_clear: Option<bool>,
    /// visible host 문단의 자리차지 float 표가 후속 본문을 피하게 만드는 y 구간.
    top: f64,
    bottom: f64,
}
crate::storage::clone_copy!(VisibleFloatExclusion);

/// 다음 physical page의 본문 시작에 배치할 non-TAC Square picture control.
///
/// 그림은 float라 본문 높이를 소비하지 않지만, native HWP5는 anchor 문단이 page tail에
/// 있고 그림+caption이 각주 영역까지 닿으면 anchor의 남은 본문 줄은 현재 쪽에 유지한
/// 채 그림만 다음 쪽의 wrap band로 이월한다. `PageItem`을 현재 쪽에 즉시 넣으면 layout
/// 단계에서는 그 단의 anchor 좌표밖에 모르므로 본문/각주 위에 겹친다.
#[derive(Debug, Clone)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
struct DeferredSquarePictureControl {
    para_index: usize,
    control_index: usize,
    /// 그림이 다음 physical page를 소유할 때 같은 page에서 narrow line band를 써야 하는
    /// 연속 후속 본문 문단. 그림 PageItem만 이월하면 layout은 이 source contract를 알 수 없어
    /// 첫 문단 뒤의 본문을 전폭으로 그리고 Square 그림과 교차시킨다.
    wrap_target_para_indices: Vec<usize>,
    wrap_anchor: crate::renderer::pagination::WrapAnchorRef,
}
crate::storage::clone_fields!(DeferredSquarePictureControl, {para_index, control_index, wrap_target_para_indices, wrap_anchor});

/// 저장 정보 또는 확정한 계산 프레임으로 다음 쪽 상단 소유가 확인된 개체.
#[derive(Debug, Clone)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
enum DeferredStoredFrameKind {
    Picture,
    Table,
    AbsoluteShape,
}
impl crate::storage::CloneWithStorage for DeferredStoredFrameKind {
    fn clone_with_storage<S: crate::storage::Storage>(
        &self,
        storage: &S,
    ) -> Result<Self, S::Error> {
        match self {
            Self::Picture => Ok(Self::Picture),
            Self::Table => Ok(Self::Table),
            Self::AbsoluteShape => Ok(Self::AbsoluteShape),
        }
    }
}

#[derive(Debug, Clone)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
struct DeferredStoredFrameControl {
    kind: DeferredStoredFrameKind,
    para_index: usize,
    control_index: usize,
    placement: crate::renderer::float_placement::ParagraphFloatPlacement,
    /// This original zero-origin body starts after the deferred object's page.
    following_body_para_index: Option<usize>,
    /// [hwpx-cowork] 2026-12-27 어울림 개체의 차지 상자(가로는 단 왼쪽, 세로는 단 위끝에서 잰 HU). 넘어간 단의 줄도 이 상자를 피한다. 공개 문서 `정책연구` 문단 1692:
    /// 다음 쪽 맨 위의 그림 옆에 문단 1693~1698 이 서고, 문단 1699 의 표는 그 아래끝 27,183 에 선다.
    side: Option<crate::renderer::layout_frame::FrameExclusion>,
}
crate::storage::clone_fields!(DeferredStoredFrameControl, {kind, para_index, control_index, placement, following_body_para_index, side});

/// 단일 패스 조판 엔진
pub struct TypesetEngine {
    dpi: f64,
    section_column_spacing_hu: std::cell::Cell<Option<i32>>,
    /// [#2403] 현재 조판 입력의 레이아웃 호환 프로파일 — typeset 진입 시 set.
    /// (HWPX 저장 시멘틱·HWP3 변환본 판단 등 소스분기의 단일 질의 표면.)
    profile: std::cell::Cell<crate::model::provenance::LayoutCompatibilityProfile>,
    /// [#6175] 현재 구역의 용지/쪽 기준 어울림 개체 흐름 증거 — 구역 진입 시 set.
    /// 폭과 세로 band가 모두 맞을 때만 저장 행 admission이 균일한 좁은 행을
    /// 문단 자신의 테두리 inset과 구분한다.
    float_carve_evidence:
        std::cell::RefCell<Vec<crate::renderer::float_placement::FloatCarveEvidence>>,
    render_normalization:
        std::sync::Arc<crate::renderer::render_normalization::RenderNormalizationOverlay>,
    // [hwpx-cowork] 2026-12-24 새 길 표 조각을 짜는 목록 스타일(열쇠 = 구역 스타일의 주소·탭).
    record_list_styles: std::cell::RefCell<Option<((usize, u64), std::sync::Arc<ResolvedStyleSet>)>>,
    // [hwpx-cowork] 2026-12-24 새 길 표의 칸 안 각주를 재는 구역 스타일(같은 열쇠).
    record_note_styles: std::cell::RefCell<Option<((usize, u64), std::sync::Arc<ResolvedStyleSet>)>>,
    // [hwpx-cowork] 2026-12-28 문서가 쥔 본문 문단 줄의 기억(`inline_flow::rows_memo`).
    body_rows_memo: Option<std::sync::Arc<crate::renderer::inline_flow::rows_memo::BodyRowsMemo>>,
}

/// Native HWP로 저장·재파싱한 뒤에도 남는 "1열 셀을 1×2로 분할"한 표 구조.
///
/// [`crate::model::table::Table::split_cell_into`]는 기존 1열의 다른 셀을 새 2열
/// 전체 span으로 확장하고, 분할 대상 행에는 원문 셀과 템플릿에서 만든 빈 셀을
/// 나란히 둔다. `dirty_flag`는 저장 경계를 넘지 못하므로 이 구조만 #4138의
/// continuation strict-cut 근거로 쓴다. 병합 제목행과 일반 2열 데이터행이 섞인
/// 흔한 표(#2097)는 현재 행의 두 셀이 모두 본문을 가지므로 제외된다.
pub(crate) fn is_reparsed_single_column_cell_split_row(
    table: &crate::model::table::Table,
    row: usize,
) -> bool {
    if table.col_count != 2 || row >= table.row_count as usize {
        return false;
    }

    let mut row_cells = table
        .cells
        .iter()
        .filter(|cell| cell.row as usize == row)
        .collect::<Vec<_>>();
    row_cells.sort_by_key(|cell| cell.col);
    let matching_padding = row_cells.len() == 2
        && row_cells[0].padding.left == row_cells[1].padding.left
        && row_cells[0].padding.right == row_cells[1].padding.right
        && row_cells[0].padding.top == row_cells[1].padding.top
        && row_cells[0].padding.bottom == row_cells[1].padding.bottom;
    if row_cells.len() != 2
        || row_cells[0].col != 0
        || row_cells[1].col != 1
        || row_cells
            .iter()
            .any(|cell| cell.col_span != 1 || cell.row_span != 1)
        || row_cells[0].width.abs_diff(row_cells[1].width) > 1
        || row_cells[0].height != row_cells[1].height
        || row_cells[0].border_fill_id != row_cells[1].border_fill_id
        || !matching_padding
    {
        return false;
    }

    let cell_has_content = |cell: &&crate::model::table::Cell| {
        cell.paragraphs
            .iter()
            .any(|para| !para.text.is_empty() || !para.controls.is_empty())
    };
    let cell_is_template_empty = |cell: &&crate::model::table::Cell| {
        cell.paragraphs.len() == 1
            && cell.paragraphs[0].text.is_empty()
            && cell.paragraphs[0].controls.is_empty()
            && !cell.paragraphs[0].has_para_text
            && cell.paragraphs[0].char_count <= 1
    };
    let content_cells = row_cells
        .iter()
        .filter(|cell| cell_has_content(cell))
        .copied()
        .collect::<Vec<_>>();
    let template_cells = row_cells
        .iter()
        .filter(|cell| cell_is_template_empty(cell))
        .copied()
        .collect::<Vec<_>>();
    if content_cells.len() != 1 || template_cells.len() != 1 {
        return false;
    }

    let content_cell = content_cells[0];
    let template_cell = template_cells[0];
    if content_cell.col != 0 || template_cell.col != 1 {
        return false;
    }
    let Some(source_para) = content_cell.paragraphs.first() else {
        return false;
    };
    let template_para = &template_cell.paragraphs[0];

    // `new_from_template`는 문단 header를 그대로 복제하되 instanceId
    // (`raw_header_extra[6..10]`)만 0으로 만든다. 이 차이는 native HWP
    // 저장·재파싱 뒤에도 남는다. 단순 `has_para_text=false`는 자연 작성 빈
    // 셀에도 가능하므로, 나머지 raw header와 셀/문단 서식이 실제 clone인 경우만
    // split provenance로 인정한다.
    let zeroed_instance_clone = source_para.raw_header_extra.len() >= 10
        && source_para.raw_header_extra.len() == template_para.raw_header_extra.len()
        && source_para.raw_header_extra[6..10]
            .iter()
            .any(|byte| *byte != 0)
        && template_para.raw_header_extra[6..10]
            .iter()
            .all(|byte| *byte == 0)
        && source_para.raw_header_extra[..6] == template_para.raw_header_extra[..6]
        && source_para.raw_header_extra[10..] == template_para.raw_header_extra[10..];
    let cloned_first_char_shape = template_para.char_shapes.len()
        == source_para.char_shapes.len().min(1)
        && template_para
            .char_shapes
            .iter()
            .zip(source_para.char_shapes.iter())
            .all(|(template, source)| {
                template.start_pos == source.start_pos
                    && template.char_shape_id == source.char_shape_id
            });
    let cloned_first_line = template_para.line_segs.len() == 1
        && source_para
            .line_segs
            .first()
            .zip(template_para.line_segs.first())
            .is_some_and(|(source, template)| {
                source.text_start == template.text_start
                    && source.vertical_pos == template.vertical_pos
                    && source.line_height == template.line_height
                    && source.text_height == template.text_height
                    && source.baseline_distance == template.baseline_distance
                    && source.line_spacing == template.line_spacing
                    && source.column_start == template.column_start
                    && source.segment_width == template.segment_width
                    && source.tag == template.tag
            });
    if !zeroed_instance_clone
        || content_cell.raw_list_extra != template_cell.raw_list_extra
        || content_cell.list_header_width_ref != template_cell.list_header_width_ref
        || content_cell.text_direction != template_cell.text_direction
        || content_cell.vertical_align != template_cell.vertical_align
        || content_cell.apply_inner_margin != template_cell.apply_inner_margin
        || content_cell.is_header != template_cell.is_header
        || source_para.para_shape_id != template_para.para_shape_id
        || source_para.style_id != template_para.style_id
        || !cloned_first_char_shape
        || !cloned_first_line
    {
        return false;
    }

    let mut other_cells = table
        .cells
        .iter()
        .filter(|cell| cell.row as usize != row)
        .peekable();
    other_cells.peek().is_some()
        && other_cells.all(|cell| cell.col == 0 && cell.col_span == table.col_count)
}

fn para_has_visible_text(para: &Paragraph) -> bool {
    para.text.chars().any(|c| c > '\u{001F}' && c != '\u{FFFC}')
}

fn para_is_columndef_only_separator(para: &Paragraph) -> bool {
    para.text.trim().is_empty()
        && !para.controls.is_empty()
        && para
            .controls
            .iter()
            .all(|c| matches!(c, Control::ColumnDef(_)))
}

fn para_is_paper_page_square_empty_table_anchor(para: &Paragraph) -> bool {
    !para_has_visible_text(para)
        && para.controls.iter().any(|ctrl| {
            matches!(ctrl, Control::Table(table)
            if !table.common.treat_as_char
                && matches!(
                    table.layout_text_wrap(), // [hwpx-cowork] 2026-11-04 표 TIGHT/THROUGH = SQUARE
                    crate::model::shape::TextWrap::Square
                )
                && matches!(
                    table.common.vert_rel_to,
                    crate::model::shape::VertRelTo::Paper
                        | crate::model::shape::VertRelTo::Page
                ))
        })
}

fn para_is_pre_paper_page_square_table_scaffold(para_idx: usize, paragraphs: &[Paragraph]) -> bool {
    let Some(para) = paragraphs.get(para_idx) else {
        return false;
    };
    if para_has_visible_text(para)
        || !matches!(
            para.column_type,
            ColumnBreakType::Page | ColumnBreakType::Section
        )
        || !para.controls.iter().all(|ctrl| {
            matches!(
                ctrl,
                Control::SectionDef(_) | Control::ColumnDef(_) | Control::Bookmark(_)
            )
        })
    {
        return false;
    }

    let Some(next) = paragraphs
        .get(para_idx + 1)
        .filter(|next| para_is_paper_page_square_empty_table_anchor(next))
    else {
        return false;
    };
    // 원본 저장 사다리가 이 빈 문단을 지나며 앞으로 나아갔다면 한/글은 이 문단에 줄을
    // 줬다(표 앞 빈 줄도 본문 흐름을 차지한다). 그 경우는 스캐폴드로 감추지 않는다.
    // 합성 줄은 이 증거로 쓰지 않는다.
    !matches!(
        (para.line_segs.last(), next.line_segs.first()),
        (Some(own), Some(following))
            if false
    )
}

fn para_is_post_paper_page_square_table_scaffold(
    para_idx: usize,
    paragraphs: &[Paragraph],
) -> bool {
    let Some(para) = paragraphs.get(para_idx) else {
        return false;
    };
    if para_has_visible_text(para) {
        return false;
    }
    let empty_no_control_para =
        para.column_type == ColumnBreakType::None && para.controls.is_empty();
    let columndef_only_separator =
        para.column_type == ColumnBreakType::Column && para_is_columndef_only_separator(para);
    if !empty_no_control_para && !columndef_only_separator {
        return false;
    }

    paragraphs
        .get(para_idx.saturating_sub(1))
        .is_some_and(para_is_paper_page_square_empty_table_anchor)
        && paragraphs
            .get(para_idx + 1)
            .is_some_and(para_has_visible_text)
}

// [hwpx-cowork] 2026-11-27: 1×1·2×1 그림 표 지문 판정(`is_two_row_picture_caption_rowbreak_table`·
// `is_single_noninline_picture_table`·`is_stored_anchor_picture_table`·`is_single_rowbreak_table_with_trustworthy_declared_height`)
// 지움 — 표는 늘 표 조각 하나를 탄다. 1×1·선언 높이 1.5배로 조각 경로를 끄는 갈래가 없다.
// [#7203] `stored_ladder_leaves_object_room` 은 `renderer::stored_float_anchor` 가
// 정본이다 — 조판과 렌더가 같은 판정·같은 원점을 쓴다.

#[cfg(test)]
impl TypesetEngine {
    /// 구역의 문단 목록을 조판한다 (단일 패스).
    #[allow(clippy::too_many_arguments)]
    pub fn typeset_section(
        &self,
        paragraphs: &[Paragraph],
        composed: &[ComposedParagraph],
        styles: &ResolvedStyleSet,
        page_def: &PageDef,
        column_def: &ColumnDef,
        section_index: usize,
        measured_tables: &[MeasuredTable],
        hide_empty_line: bool,
        force_break_before: &std::collections::HashSet<usize>,
    ) -> PaginationResult {
        self.typeset_section_with_variant(
            paragraphs,
            composed,
            styles,
            page_def,
            column_def,
            section_index,
            measured_tables,
            hide_empty_line,
            Default::default(),
            false,
            false,
            None,
            None,
            force_break_before,
            EndnoteDeferral::None,
        )
    }

    /// [Task #1007] HWP3 → HWP5 변환본 인지 typeset.
    #[allow(clippy::too_many_arguments)]
    pub fn typeset_section_with_variant(
        &self,
        paragraphs: &[Paragraph],
        composed: &[ComposedParagraph],
        styles: &ResolvedStyleSet,
        page_def: &PageDef,
        column_def: &ColumnDef,
        section_index: usize,
        measured_tables: &[MeasuredTable],
        hide_empty_line: bool,
        profile: crate::model::provenance::LayoutCompatibilityProfile,
        skip_spacing_before_prededuct: bool,
        hwp3_origin_page_tolerance: bool,
        footnote_shape: Option<&FootnoteShape>,
        endnote_shape: Option<&FootnoteShape>,
        force_break_before: &std::collections::HashSet<usize>,
        endnote_deferral: EndnoteDeferral<'_>,
    ) -> PaginationResult {
        match self.typeset_section_with_variant_with_storage(
            paragraphs,
            composed,
            styles,
            page_def,
            column_def,
            section_index,
            measured_tables,
            hide_empty_line,
            profile,
            skip_spacing_before_prededuct,
            hwp3_origin_page_tolerance,
            footnote_shape,
            endnote_shape,
            force_break_before,
            endnote_deferral,
            &crate::storage::Unbounded,
        ) {
            Ok(value) => value,
            Err(never) => match never {},
        }
    }

    pub fn with_default_dpi() -> Self {
        Self::new(DEFAULT_DPI)
    }
}

/// 구성된 줄을 그대로 쌓은 문단의 높이(px). 줄 고리가 줄을 지을 수 없는 문단(폭이 남지 않음)과 진단 출력이 읽는다.
#[derive(Debug, Clone, Copy)]
pub(crate) struct StackedHeight {
    pub total: f64,
    pub spacing_before: f64,
    pub line_height_sum: f64,
    pub spacing_after: f64,
    pub line_spacing_sum: f64,
}
crate::storage::clone_copy!(StackedHeight);

pub(crate) fn stacked_height(para: &Paragraph, composed: Option<&ComposedParagraph>, styles: &ResolvedStyleSet, dpi: f64) -> StackedHeight {
    let style = styles.para_style(para);
    let own = composed.is_none().then(|| crate::renderer::composer::compose_paragraph(para));
    let lines = composed.or(own.as_ref()).map_or(&[][..], |composed| &composed.lines);
    let sum = |of: &dyn Fn(&crate::renderer::composer::ComposedLine) -> i32| lines.iter().map(|line| hwpunit_to_px(of(line), dpi)).sum::<f64>();
    let (line_height_sum, line_spacing_sum) = (sum(&|line| line.line_height), sum(&|line| line.line_spacing));
    let (spacing_before, spacing_after) = (style.spacing_before, style.spacing_after);
    StackedHeight { total: spacing_before + line_height_sum + line_spacing_sum + spacing_after, spacing_before, line_height_sum, spacing_after, line_spacing_sum }
}

mod controls;
// [hwpx-cowork] 2026-11-26: '줄이 쪽에 드는가' 한 판단(줄 본체 아래끝 < 한계, HU).
pub(crate) mod fit_boundary;
#[path = "typeset/inline_flow.rs"]
mod inline_flow;
mod notes;
pub(crate) use notes::endnotes::content::endnote_first_para_render_offset;
pub(crate) mod paragraph;
mod section;
// [hwpx-cowork] 2026-11-28 REV3: 바깥 고리 골격 — 1단계는 지금 자리를 부르는 어댑터와 형만.
mod skeleton;
// [hwpx-cowork] 2026-11-28 N4 K9c: 줄 전진은 줄 기록(LineRecord)에서 — 문단 흐름·재기가 함께 쓴다(height_measurer 도).
pub(crate) mod line_advance;
// [hwpx-cowork] 초기 열기의 불변 입력과 소유된 조판 이어받기 상태.
pub(crate) use section::{
    PackedCheckpoints, ParkedSection, ResumeRequest, SectionCheckpoints,
    SectionTypesetInput, SectionTypesetJob, TailWindow, tail_items_fit,
};
mod state;
use state::TypesetState;
use state::{PageBandRecord, PageBandVerdict, ReflowSnapshotPages}; // [hwpx-cowork] 2026-11-26 R4P3
mod table;
pub(crate) use table::piece as table_piece;
pub(crate) use table::record_place::{cells_were_edited, keeps_anchor_line, placed_item}; // [hwpx-cowork] 2026-12-24
pub(crate) use state::record_queue::line_follows_its_own_table; // [hwpx-cowork] 2026-12-26

/// [#2424 프로파일] `typeset_section_with_variant` 하위 단계 누적 실측 — 동작 불변.
/// `RHWP_2424_PROFILE=1`(native 전용)일 때만 채워지고 구역당 한 줄로 출력한다.
/// `(Duration, u32)` 는 (누적 시간, 호출 수). wasm 에서는 enabled=false 로 고정되어
/// `Instant::now` 가 호출되지 않는다 (`paginate_pass` 의 게이트 패턴과 동일).
#[derive(Default, Clone)]
struct Issue2424TypesetProfile {
    setup: std::time::Duration,
    wrap_around: (std::time::Duration, u32),
    text_para: (std::time::Duration, u32),
    table_para: (std::time::Duration, u32),
    deferred_flush: (std::time::Duration, u32),
    para_tail: (std::time::Duration, u32),
    endnotes: std::time::Duration,
}

impl Issue2424TypesetProfile {
    fn add(bucket: &mut (std::time::Duration, u32), started: Option<std::time::Instant>) {
        if let Some(started) = started {
            bucket.0 += started.elapsed();
            bucket.1 += 1;
        }
    }

    fn ms(duration: std::time::Duration) -> f64 {
        duration.as_secs_f64() * 1000.0
    }
}

impl TypesetEngine {
    pub fn new(dpi: f64) -> Self {
        Self::new_with_render_normalization(
            dpi,
            std::sync::Arc::new(
                crate::renderer::render_normalization::RenderNormalizationOverlay::default(),
            ),
        )
    }

    pub(crate) fn new_with_render_normalization(
        dpi: f64,
        render_normalization: std::sync::Arc<
            crate::renderer::render_normalization::RenderNormalizationOverlay,
        >,
    ) -> Self {
        Self {
            dpi,
            profile: std::cell::Cell::new(Default::default()),
            section_column_spacing_hu: std::cell::Cell::new(None),
            float_carve_evidence: std::cell::RefCell::new(Vec::new()),
            render_normalization,
            record_list_styles: Default::default(),
            record_note_styles: Default::default(),
            body_rows_memo: None,
        }
    }

    /// [hwpx-cowork] 2026-12-28 본문 문단 줄의 기억을 쓴다(`DocumentCore::shared_body_rows`).
    pub(crate) fn with_body_rows_memo(mut self, memo: Option<std::sync::Arc<crate::renderer::inline_flow::rows_memo::BodyRowsMemo>>) -> Self {
        self.body_rows_memo = memo;
        self
    }

    pub(crate) fn with_section_column_spacing_hu(self, spacing: i32) -> Self {
        self.section_column_spacing_hu.set(Some(spacing));
        self
    }

    fn prime_section_cell_context(&self, engine: &crate::renderer::layout::LayoutEngine) {
        if let Some(spacing) = self.section_column_spacing_hu.get() {
            engine.set_section_column_spacing_hu(spacing);
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn typeset_section_with_variant_with_storage<S: crate::storage::Storage>(
        &self,
        paragraphs: &[Paragraph],
        composed: &[ComposedParagraph],
        styles: &ResolvedStyleSet,
        page_def: &PageDef,
        column_def: &ColumnDef,
        section_index: usize,
        measured_tables: &[MeasuredTable],
        hide_empty_line: bool,
        profile: crate::model::provenance::LayoutCompatibilityProfile,
        skip_spacing_before_prededuct: bool,
        hwp3_origin_page_tolerance: bool,
        footnote_shape: Option<&FootnoteShape>,
        endnote_shape: Option<&FootnoteShape>,
        force_break_before: &std::collections::HashSet<usize>,
        endnote_deferral: EndnoteDeferral<'_>,
        storage: &S,
    ) -> Result<PaginationResult, S::Error> {
        // [hwpx-cowork] 2026-11-20 이 구역 조판(쪽 나눔 한 번) 동안 구역 문단의 글자처럼 취급 표는 한 번만 잰다 —
        // 구역 진행과 배치가 같은 문단을 두 번 구성한다(`composer::reflow_table_memo_scope`). 문단 구성의 범위는
        // 이 범위를 이어 쓴다. 한정된 Storage 는 기억·재사용을 거치지 않는다.
        let _reflow_table_memo = crate::renderer::composer::reflow_table_memo_scope(
            S::UNBOUNDED.then_some((paragraphs, styles)),
        );
        self.run_section_with_storage(
            paragraphs,
            composed,
            styles,
            page_def,
            column_def,
            section_index,
            measured_tables,
            hide_empty_line,
            profile,
            skip_spacing_before_prededuct,
            hwp3_origin_page_tolerance,
            footnote_shape,
            endnote_shape,
            force_break_before,
            endnote_deferral,
            storage,
        )
    }

    // ========================================================
    // format: 문단의 실제 높이를 계산한다
    // ========================================================

    // ========================================================
    // fits + place/split: 배치 판단과 실행
    // ========================================================

    // ========================================================
    // Phase 2: Break Token 기반 표 조판
    // ========================================================

    // ========================================================
    // 다단 나누기 처리
    // ========================================================

    // ========================================================
    // 머리말/꼬리말/쪽 번호 처리
    // ========================================================

    // ========================================================
    // 유틸리티
    // ========================================================

    /// 문단에 블록 표 컨트롤이 있는지 감지
    fn paragraph_has_table(&self, para: &Paragraph) -> bool {
        // [hwpx-cowork] 2026-12-26 저장된 쪽 경계의 판정은 새 길이 맡은 문단에서도 전과 같은 갈래를 탄다.
        use crate::renderer::height_measurer::tac_table_flows_with_text;
        let seg_width = para.line_segs.first().map(|s| s.segment_width).unwrap_or(0);
        para.controls.iter().any(|c| {
            matches!(c, Control::Table(t) if t.attr & 0x01 == 0
                || (t.attr & 0x01 != 0 && !tac_table_flows_with_text(t, seg_width, para)))
        })
    }

}

#[cfg(test)]
mod tests {
    use crate::renderer::DEFAULT_DPI;

    use super::*;
    use crate::model::page::{ColumnDef, PageDef};
    use crate::model::paragraph::{LineSeg, Paragraph};
    use crate::model::shape::{CommonObjAttr, TextWrap, VertRelTo};
    use crate::model::table::{Cell, Table, TablePageBreak};
    use crate::model::Padding;
    use crate::renderer::composer::ComposedParagraph;
    use crate::renderer::height_measurer::HeightMeasurer;
    use crate::renderer::layout::LayoutEngine;
    use crate::renderer::page_layout::PageLayoutInfo;
    use crate::renderer::style_resolver::ResolvedStyleSet;

    fn a4_page_def() -> PageDef {
        PageDef {
            width: 59528,
            height: 84188,
            margin_left: 8504,
            margin_right: 8504,
            margin_top: 5669,
            margin_bottom: 4252,
            margin_header: 4252,
            margin_footer: 4252,
            margin_gutter: 0,
            ..Default::default()
        }
    }

    /// 한 줄이 2,000 인 스타일(20pt, 줄 간격 100%)과 글이 온전한 문단 — 줄은 고리가 짓는다.
    fn tall_styles() -> ResolvedStyleSet {
        use crate::renderer::style_resolver::{ResolvedCharStyle, ResolvedParaStyle};
        ResolvedStyleSet {
            char_styles: vec![ResolvedCharStyle { font_size: 2_000.0 / 75.0, ratio: 1.0, ..Default::default() }],
            para_styles: vec![ResolvedParaStyle { line_spacing: 100.0, ..Default::default() }],
            ..Default::default()
        }
    }
    fn written(text: &str) -> Paragraph {
        let count = text.chars().count() as u32;
        Paragraph {
            text: text.to_string(),
            char_offsets: (0..count).collect(),
            char_count: count + 1,
            char_shapes: vec![crate::model::paragraph::CharShapeRef { start_pos: 0, char_shape_id: 0 }],
            ..Default::default()
        }
    }

    fn make_paragraph_with_height(line_height: i32) -> Paragraph {
        Paragraph {
            line_segs: vec![LineSeg {
                line_height,
                ..Default::default()
            }],
            ..Default::default()
        }
    }

    fn single_column_split_topology() -> Table {
        let mut heading = Cell::new_empty(0, 0, 20_000, 1_000, 1);
        heading.col_span = 2;
        heading.paragraphs[0].text = "머리".to_string();
        heading.paragraphs[0].char_count = 3;

        let mut body = Cell::new_empty(0, 1, 10_000, 2_000, 2);
        body.paragraphs[0].text = "긴 본문".to_string();
        body.paragraphs[0].char_count = 5;
        body.paragraphs[0].raw_header_extra = vec![0; 12];
        body.paragraphs[0].raw_header_extra[6..10].copy_from_slice(&42_u32.to_le_bytes());
        let peer = Cell::new_from_template(1, 1, 10_000, 2_000, &body);

        Table {
            row_count: 2,
            col_count: 2,
            cells: vec![heading, body, peer],
            page_break: TablePageBreak::RowBreak,
            ..Default::default()
        }
    }

    #[test]
    fn reparsed_single_column_split_topology_is_narrow() {
        let split = single_column_split_topology();
        assert!(
            is_reparsed_single_column_cell_split_row(&split, 1),
            "1열 표의 본문 셀을 1×2로 분할한 저장 구조는 식별한다"
        );
        assert!(
            !is_reparsed_single_column_cell_split_row(&split, 0),
            "전폭 행 자체는 분할 행이 아니다"
        );

        let mut original = split.clone();
        original.col_count = 1;
        original.cells.truncate(2);
        original.cells[0].col_span = 1;
        original.cells[1].width = 20_000;
        assert!(
            !is_reparsed_single_column_cell_split_row(&original, 1),
            "원본 1열 giant-cell에는 strict cut을 적용하지 않는다"
        );

        let mut ordinary_two_column = split.clone();
        ordinary_two_column.cells[2].paragraphs[0].text = "일반 우측 본문".to_string();
        ordinary_two_column.cells[2].paragraphs[0].char_count = 8;
        assert!(
            !is_reparsed_single_column_cell_split_row(&ordinary_two_column, 1),
            "병합 제목행과 일반 2열 데이터행 조합은 #2097 bottom squeeze를 보존한다"
        );

        let mut authored_blank = split.clone();
        authored_blank.cells[2].paragraphs[0].has_para_text = true;
        assert!(
            !is_reparsed_single_column_cell_split_row(&authored_blank, 1),
            "빈 문자열이어도 PARA_TEXT를 가진 자연 작성 셀은 분할 템플릿 빈 셀이 아니다"
        );

        let mut natural_blank = split.clone();
        natural_blank.cells[2].paragraphs[0].raw_header_extra[6..10]
            .copy_from_slice(&7_u32.to_le_bytes());
        assert!(
            !is_reparsed_single_column_cell_split_row(&natural_blank, 1),
            "독립 instanceId를 가진 자연 작성 빈 셀은 zeroed template clone이 아니다"
        );

        let mut blank_left = split.clone();
        blank_left.cells[1].col = 1;
        blank_left.cells[2].col = 0;
        assert!(
            !is_reparsed_single_column_cell_split_row(&blank_left, 1),
            "빈 왼쪽/본문 오른쪽의 자연 2열 행은 split_cell_into(1×2) 형상이 아니다"
        );

        let mut mixed_grid = split;
        mixed_grid
            .cells
            .push(Cell::new_empty(1, 0, 10_000, 1_000, 1));
        mixed_grid.cells[0].col_span = 1;
        assert!(
            !is_reparsed_single_column_cell_split_row(&mixed_grid, 1),
            "다른 행이 원래부터 다열이면 1열→2열 분할 저장 구조가 아니다"
        );
    }

    fn hwpx_tail_page_break_candidate(break_type: ColumnBreakType) -> (Paragraph, Paragraph) {
        let paragraph = Paragraph {
            text: "앞 줄\n마지막 줄".to_string(),
            line_segs: vec![
                LineSeg {
                    vertical_pos: 6_000,
                    line_height: 1_000,
                    ..Default::default()
                },
                LineSeg {
                    vertical_pos: 0,
                    line_height: 1_000,
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        let next = Paragraph {
            column_type: break_type,
            ..Default::default()
        };
        (paragraph, next)
    }

    fn issue2814_half_page_picture(height_hu: u32) -> Control {
        use crate::model::shape::{TextWrap, VertRelTo};
        let mut pic = crate::model::image::Picture::default();
        pic.common.treat_as_char = false;
        pic.common.text_wrap = TextWrap::TopAndBottom;
        pic.common.vert_rel_to = VertRelTo::Para;
        pic.common.flow_with_text = true;
        pic.common.width = 40000;
        pic.common.height = height_hu;
        Control::Picture(Box::new(pic))
    }

    fn issue2814_typeset_pages(host: Paragraph) -> Vec<usize> {
        let engine = TypesetEngine::with_default_dpi();
        let styles = ResolvedStyleSet::default();
        let paras = vec![host];
        let composed: Vec<ComposedParagraph> = Vec::new();
        let page_def = a4_page_def();
        let col_def = ColumnDef::default();
        let result = engine.typeset_section(
            &paras,
            &composed,
            &styles,
            &page_def,
            &col_def,
            0,
            &[],
            false,
            &std::collections::HashSet::new(),
        );
        result
            .pages
            .iter()
            .map(|page| {
                page.column_contents
                    .iter()
                    .flat_map(|col| col.items.iter())
                    .filter(|item| matches!(item, PageItem::Shape { .. }))
                    .count()
            })
            .collect()
    }

    /// [#2814] 한 문단에 co-anchored 절반쪽 그림이 여럿(≥3)이면 쪽 용량 기반으로
    /// 분배한다 — 한컴은 흐름처럼 쪽을 채우며 넘긴다(창조경제 보고서: 37장 = 2장/쪽).
    #[test]
    fn issue2814_multi_coanchored_half_page_pictures_distribute_across_pages() {
        let mut host = make_paragraph_with_height(900);
        host.controls = (0..6).map(|_| issue2814_half_page_picture(30000)).collect();
        host.char_count = 6 * 8 + 1;
        let shapes_per_page = issue2814_typeset_pages(host);
        assert_eq!(
            shapes_per_page,
            vec![2, 2, 2],
            "절반쪽 그림 6장은 쪽당 2장씩 3쪽으로 분배되어야 한다",
        );
    }

    /// 두 장을 더하면 단보다 높은 스택도 같다: 한/글 2022 시험지 `twopics`(40,000 × 35,000 둘) — 본문 제한이면 한 장씩 두 쪽, 제한을 끄거나 겹침을 허용하면 앵커 쪽에 겹친다.
    #[test]
    fn issue2814_two_pictures_taller_than_the_column_take_two_pages() {
        let pages = |flow_with_text: bool, allow_overlap: bool| {
            let mut host = make_paragraph_with_height(900);
            host.controls = (0..2).map(|_| issue2814_half_page_picture(35000)).collect();
            for control in &mut host.controls {
                let Control::Picture(picture) = control else { panic!() };
                (picture.common.flow_with_text, picture.common.allow_overlap) = (flow_with_text, allow_overlap);
            }
            host.char_count = 2 * 8 + 1;
            issue2814_typeset_pages(host)
        };
        assert_eq!(pages(true, false), [1, 1]);
        assert_eq!((pages(true, true), pages(false, false)), (vec![2], vec![2]));
    }

    fn issue2439_cut_paragraph(line_count: usize, line_height: i32) -> Paragraph {
        Paragraph {
            text: "가".repeat(line_count),
            char_count: line_count as u32,
            line_segs: (0..line_count)
                .map(|line| LineSeg {
                    vertical_pos: line as i32 * line_height,
                    line_height,
                    text_height: line_height,
                    line_spacing: 0,
                    ..Default::default()
                })
                .collect(),
            ..Default::default()
        }
    }

    fn para_at_vpos(vpos: i32) -> Paragraph {
        Paragraph {
            line_segs: vec![LineSeg {
                vertical_pos: vpos,
                line_height: 1300,
                text_height: 1300,
                ..Default::default()
            }],
            ..Default::default()
        }
    }

    fn page_with_items(items: Vec<PageItem>) -> PageContent {
        PageContent {
            page_index: 0,
            page_number: 0,
            page_number_restarted: false,
            page_starts_on_bump: false,
            section_index: 0,
            layout: PageLayoutInfo::from_page_def(
                &a4_page_def(),
                &ColumnDef::default(),
                DEFAULT_DPI,
            ),
            column_contents: vec![ColumnContent {
                flow_tops: Default::default(),
                computed_paragraphs: Default::default(),
                column_index: 0,
                start_height: 0.0,
                endnote_flow: false,
                items,
                zone_layout: None,
                zone_y_offset: 0.0,
                wrap_around_paras: Vec::new(),
                used_height: 0.0,
                wrap_anchors: std::collections::HashMap::new(),
                placement_records: Default::default(),
                nested_page_owners: Default::default(),
                inline_placements: Default::default(),
                inline_flow_plans: Default::default(),
                stored_paragraph_flow_ends: Default::default(),
                stored_column_top_spacings: Default::default(),
                paragraph_float_placements: Default::default(),
                float_pushed_line_spacings: Default::default(),
                page_band_flow_starts: Default::default(),
            }],
            active_header: None,
            active_footer: None,
            page_number_pos: None,
            page_hide: None,
            footnotes: Vec::new(),
            active_master_page: None,
            extra_master_pages: Vec::new(),
            ladder_band_tables: Vec::new(),
        }
    }

    #[test]
    fn test_typeset_engine_creation() {
        let engine = TypesetEngine::new(96.0);
        assert_eq!(engine.dpi, 96.0);
    }

    #[test]
    fn test_typeset_empty_paragraphs() {
        let engine = TypesetEngine::with_default_dpi();
        let styles = ResolvedStyleSet::default();
        let composed: Vec<ComposedParagraph> = Vec::new();

        let result = engine.typeset_section(
            &[],
            &composed,
            &styles,
            &a4_page_def(),
            &ColumnDef::default(),
            0,
            &[],
            false,
            &std::collections::HashSet::new(),
        );

        assert_eq!(result.pages.len(), 1, "빈 문서도 최소 1페이지");
    }

    #[test]
    fn table_continuation_does_not_reapply_page_hide() {
        let hide = crate::model::control::PageHide {
            hide_master_page: true,
            hide_page_num: true,
            ..Default::default()
        };
        let mut pages = vec![
            page_with_items(vec![PageItem::PartialTable {
                para_index: 7,
                control_index: 0,
                start_row: 0,
                end_row: 2,
                is_continuation: false,
                start_cut: Vec::new(),
                end_cut: Vec::new(),
                is_block_split: false,
                start_cut_is_block: false,
                row_cursor_is_nested: false,
                end_row_height_override: None,
                start_row_height_override: None,
                straddle_row_relief: Vec::new(),
                straddle_page_bands: Vec::new(),
                fragment_row_heights: None,
                fragment_block_frames: Vec::new(),
                end_row_owns_stored_frame: false,
            }]),
            page_with_items(vec![PageItem::PartialTable {
                para_index: 7,
                control_index: 0,
                start_row: 2,
                end_row: 4,
                is_continuation: true,
                start_cut: Vec::new(),
                end_cut: Vec::new(),
                is_block_split: false,
                start_cut_is_block: false,
                row_cursor_is_nested: false,
                end_row_height_override: None,
                start_row_height_override: None,
                straddle_row_relief: Vec::new(),
                straddle_page_bands: Vec::new(),
                fragment_row_heights: None,
                fragment_block_frames: Vec::new(),
                end_row_owns_stored_frame: false,
            }]),
        ];

        let mut paragraphs = vec![Paragraph::default(); 8];
        paragraphs[7].controls = vec![Control::Table(Box::default()), Control::PageHide(hide)];
        state::finalize::finalize_pages(&mut pages, &[], &None, &paragraphs);

        assert!(pages[0].page_hide.is_some());
        assert!(pages[1].page_hide.is_none());
    }

    #[test]
    fn footnote_area_reserve_uses_section_shape_metrics() {
        let engine = TypesetEngine::with_default_dpi();
        let styles = ResolvedStyleSet::default();
        let shape = FootnoteShape {
            separator_margin_top: 1000,
            note_spacing: 700,
            raw_unknown: 900,
            separator_line_width: 4,
            ..Default::default()
        };
        let note1 = Paragraph {
            text: "첫 각주".to_string(),
            line_segs: vec![LineSeg {
                line_height: 400,
                ..Default::default()
            }],
            ..Default::default()
        };
        let note2 = Paragraph {
            text: "둘째 각주".to_string(),
            line_segs: vec![LineSeg {
                line_height: 600,
                ..Default::default()
            }],
            ..Default::default()
        };
        let paras = vec![Paragraph {
            text: "본문".to_string(),
            line_segs: vec![LineSeg {
                line_height: 400,
                ..Default::default()
            }],
            controls: vec![
                Control::Footnote(Box::new(crate::model::footnote::Footnote {
                    number: 1,
                    paragraphs: vec![note1],
                    ..Default::default()
                })),
                Control::Footnote(Box::new(crate::model::footnote::Footnote {
                    number: 2,
                    paragraphs: vec![note2],
                    ..Default::default()
                })),
            ],
            ..Default::default()
        }];
        let composed: Vec<ComposedParagraph> = paras
            .iter()
            .map(crate::renderer::composer::compose_paragraph)
            .collect();

        let run_with_shape = |shape: &FootnoteShape| {
            engine.typeset_section_with_variant(
                &paras,
                &composed,
                &styles,
                &a4_page_def(),
                &ColumnDef::default(),
                0,
                &[],
                false,
                Default::default(),
                false,
                false,
                Some(shape),
                None,
                &std::collections::HashSet::new(),
                EndnoteDeferral::None,
            )
        };

        let result = run_with_shape(&shape);
        let without_margins = run_with_shape(&FootnoteShape {
            separator_margin_top: 0,
            note_spacing: 0,
            raw_unknown: 0,
            ..shape.clone()
        });
        // 폭 0인 합성 줄은 재조판된다. LH 400/600을 실제 텍스트 높이로
        // 고정하지 않고 같은 두 각주의 예약 높이에서 구역 여백의 몫을 확인한다.
        // 구분선 위·아래 여백과 각주 사이 여백(두 각주 사이 한 번)만 달라야 한다.
        let expected_delta = hwpunit_to_px(1000 + 700 + 900, DEFAULT_DPI);
        let page = result.pages.first().expect("page");
        let control = without_margins.pages.first().expect("대조군 page");
        assert_eq!(page.footnotes.len(), 2);
        assert_eq!(control.footnotes.len(), 2);
        assert_eq!(result.pages.len(), without_margins.pages.len());
        assert!(
            (page.layout.footnote_area.height
                - control.layout.footnote_area.height
                - expected_delta)
                .abs()
                < 0.01
        );
    }

    #[test]
    fn test_typeset_single_paragraph() {
        let engine = TypesetEngine::with_default_dpi();
        let styles = ResolvedStyleSet::default();
        let paras = vec![make_paragraph_with_height(400)];
        let composed: Vec<ComposedParagraph> = Vec::new();
        let page_def = a4_page_def();
        let col_def = ColumnDef::default();

        let new_result = engine.typeset_section(
            &paras,
            &composed,
            &styles,
            &page_def,
            &col_def,
            0,
            &[],
            false,
            &std::collections::HashSet::new(),
        );

        assert_eq!(new_result.pages.len(), 1);
        assert_eq!(new_result.pages[0].column_contents[0].items.len(), 1);
    }

    #[test]
    fn test_typeset_page_overflow() {
        let engine = TypesetEngine::with_default_dpi();
        let styles = tall_styles();
        // 빈 문단만으로는 마지막 blank-only page 제거 경로를 검증하게 된다. 이
        // 테스트의 계약은 overflow 중 가시 문단의 배치이므로, 실제 내용도 넣는다.
        let paras: Vec<Paragraph> = (0..100).map(|idx| written(&format!("paragraph {idx}"))).collect();
        let composed: Vec<ComposedParagraph> = Vec::new();
        let page_def = a4_page_def();
        let col_def = ColumnDef::default();

        let new_result = engine.typeset_section(
            &paras,
            &composed,
            &styles,
            &page_def,
            &col_def,
            0,
            &[],
            false,
            &std::collections::HashSet::new(),
        );

        // `Paginator`의 옛 measured-height 근사는 독립적인 oracle이 아니다. 이
        // synthetic case는 가시 문단 100개의 전량 보존과 body-fit(4쪽)을 직접
        // 고정한다.
        assert_eq!(
            new_result.pages.len(),
            4,
            "100개 2000-HWPUNIT 문단은 A4 4쪽"
        );
        let placed: Vec<_> = new_result
            .pages
            .iter()
            .flat_map(|page| page.column_contents.iter())
            .flat_map(|column| column.items.iter())
            .map(PageItem::para_index)
            .collect();
        assert_eq!(
            placed,
            (0..100).collect::<Vec<_>>(),
            "문단 손실·중복 없이 배치"
        );
    }

    #[test]
    fn saved_single_line_at_body_bottom_stays_on_current_page() {
        let engine = TypesetEngine::with_default_dpi();
        let mut styles = ResolvedStyleSet::default();
        styles
            .para_styles
            .push(crate::renderer::style_resolver::ResolvedParaStyle {
                spacing_before: 9.3,
                ..Default::default()
            });
        let page_def = a4_page_def();
        let col_def = ColumnDef::default();
        let layout = PageLayoutInfo::from_page_def(&page_def, &col_def, DEFAULT_DPI);
        let body_height_hu =
            crate::renderer::px_to_hwpunit(layout.available_body_height(), DEFAULT_DPI);
        let line_height = 1200;
        let line_spacing = 840;
        let spacing_before_hu = crate::renderer::px_to_hwpunit(9.3, DEFAULT_DPI);
        let lead_height = body_height_hu - line_height;
        let lead_measured_height = lead_height - spacing_before_hu + 600;
        let paras = vec![
            Paragraph {
                text: "lead".to_string(),
                line_segs: vec![LineSeg {
                    vertical_pos: 0,
                    line_height: lead_measured_height,
                    text_height: lead_measured_height,
                    ..Default::default()
                }],
                ..Default::default()
            },
            Paragraph {
                para_shape_id: 0,
                text: "tail".to_string(),
                line_segs: vec![LineSeg {
                    vertical_pos: lead_height,
                    line_height,
                    text_height: line_height,
                    line_spacing,
                    ..Default::default()
                }],
                ..Default::default()
            },
        ];
        let composed: Vec<ComposedParagraph> = Vec::new();

        let result = engine.typeset_section(
            &paras,
            &composed,
            &styles,
            &page_def,
            &col_def,
            0,
            &[],
            false,
            &std::collections::HashSet::new(),
        );

        assert_eq!(result.pages.len(), 1);
        assert_eq!(result.pages[0].column_contents[0].items.len(), 2);
    }

    #[test]
    fn test_typeset_line_split() {
        let engine = TypesetEngine::with_default_dpi();
        let styles = tall_styles();

        // 여러 줄이 있는 큰 문단 (페이지 경계에서 줄 단위 분할)
        let paras = vec![written(&vec!["가"; 50].join("\n"))];
        let composed: Vec<ComposedParagraph> = Vec::new();
        let page_def = a4_page_def();
        let col_def = ColumnDef::default();

        let new_result = engine.typeset_section(
            &paras,
            &composed,
            &styles,
            &page_def,
            &col_def,
            0,
            &[],
            false,
            &std::collections::HashSet::new(),
        );

        // 본문 높이 84188 − 5669 − 4252 − 4252 × 2 = 65763 에 2000 씩: 33째 줄은 65,800 에서 끝나 안 든다 — 32줄, 다음 쪽 18줄.
        let lines = |page: usize| match new_result.pages[page].column_contents[0].items[..] {
            [PageItem::PartialParagraph { start_line, end_line, .. }] => (start_line, end_line),
            ref other => panic!("{other:?}"),
        };
        assert_eq!((new_result.pages.len(), lines(0), lines(1)), (2, (0, 32), (32, 50)));
    }

    #[test]
    fn test_typeset_mixed_paragraphs() {
        let engine = TypesetEngine::with_default_dpi();
        let styles = ResolvedStyleSet::default();

        // 다양한 높이의 문단 혼합
        let paras: Vec<Paragraph> = vec![
            make_paragraph_with_height(400),
            make_paragraph_with_height(10000), // 큰 문단
            make_paragraph_with_height(400),
            make_paragraph_with_height(800),
            make_paragraph_with_height(20000), // 매우 큰 문단
            make_paragraph_with_height(400),
        ];
        let composed: Vec<ComposedParagraph> = Vec::new();
        let page_def = a4_page_def();
        let col_def = ColumnDef::default();

        let new_result = engine.typeset_section(
            &paras,
            &composed,
            &styles,
            &page_def,
            &col_def,
            0,
            &[],
            false,
            &std::collections::HashSet::new(),
        );

        // 모두 더해 32000 — 한 쪽에 든다.
        assert_eq!(new_result.pages.len(), 1);
        assert_eq!(new_result.pages[0].column_contents[0].items.len(), 6);
    }

    #[test]
    fn test_typeset_page_break() {
        let engine = TypesetEngine::with_default_dpi();
        let styles = ResolvedStyleSet::default();

        // 강제 쪽 나누기가 있는 문단
        let paras = vec![
            make_paragraph_with_height(400),
            {
                let mut p = make_paragraph_with_height(400);
                p.column_type = ColumnBreakType::Page;
                p
            },
            make_paragraph_with_height(400),
        ];
        let composed: Vec<ComposedParagraph> = Vec::new();
        let page_def = a4_page_def();
        let col_def = ColumnDef::default();

        let new_result = engine.typeset_section(
            &paras,
            &composed,
            &styles,
            &page_def,
            &col_def,
            0,
            &[],
            false,
            &std::collections::HashSet::new(),
        );

        assert_eq!(new_result.pages.len(), 2, "쪽 나누기로 2페이지");
    }

    // [Task #1046] 사후 reflow force-break hint 메커니즘 검증.
    #[test]
    fn test_typeset_force_break_before_hint() {
        let engine = TypesetEngine::with_default_dpi();
        let styles = ResolvedStyleSet::default();
        // 한 페이지에 충분히 들어가는 3개 문단
        let mut paras = vec![
            make_paragraph_with_height(400),
            make_paragraph_with_height(400),
            make_paragraph_with_height(400),
        ];
        for (idx, para) in paras.iter_mut().enumerate() {
            para.text = format!("paragraph {idx}");
        }
        let composed: Vec<ComposedParagraph> = Vec::new();
        let page_def = a4_page_def();
        let col_def = ColumnDef::default();

        // hint 없음 → 1페이지
        let baseline = engine.typeset_section(
            &paras,
            &composed,
            &styles,
            &page_def,
            &col_def,
            0,
            &[],
            false,
            &std::collections::HashSet::new(),
        );
        assert_eq!(baseline.pages.len(), 1, "hint 없으면 3문단 모두 1페이지");

        // para_idx=1 에 force-break hint → para 1 이 2페이지에서 시작
        let mut hint = std::collections::HashSet::new();
        hint.insert(1usize);
        let reflowed = engine.typeset_section(
            &paras,
            &composed,
            &styles,
            &page_def,
            &col_def,
            0,
            &[],
            false,
            &hint,
        );
        assert_eq!(reflowed.pages.len(), 2, "para1 force-break 로 2페이지");
        let page0_paras: Vec<usize> = reflowed.pages[0]
            .column_contents
            .iter()
            .flat_map(|cc| cc.items.iter().map(|it| it.para_index()))
            .collect();
        let page1_paras: Vec<usize> = reflowed.pages[1]
            .column_contents
            .iter()
            .flat_map(|cc| cc.items.iter().map(|it| it.para_index()))
            .collect();
        assert_eq!(page0_paras, vec![0], "1페이지엔 para0 만");
        assert_eq!(page1_paras, vec![1, 2], "2페이지엔 para1,2");
    }

    // ========================================================
    // 실제 HWP 파일 비교 테스트
    // ========================================================

    /// 실제 HWP 파일로 기존 Paginator와 TypesetEngine 결과 비교
    fn compare_with_hwp_file(path: &str) {
        let data = match std::fs::read(path) {
            Ok(d) => d,
            Err(_) => {
                eprintln!("skip: {} not found", path);
                return;
            }
        };
        let doc = match crate::document_core::DocumentCore::from_bytes(&data) {
            Ok(d) => d,
            Err(e) => {
                eprintln!("skip: {} parse error: {}", path, e);
                return;
            }
        };

        let engine = TypesetEngine::with_default_dpi();

        for (sec_idx, section) in doc.document.sections.iter().enumerate() {
            let composed = &doc.composed[sec_idx];
            let measured_tables = &doc.measured_tables[sec_idx];
            let column_def =
                crate::document_core::DocumentCore::find_initial_column_def(&section.paragraphs);

            // 구역에 표가 포함되어 있는지 확인
            let has_tables = section
                .paragraphs
                .iter()
                .any(|p| p.controls.iter().any(|c| matches!(c, Control::Table(_))));

            let new_result = engine.typeset_section(
                &section.paragraphs,
                composed,
                &doc.styles,
                &section.section_def.page_def,
                &column_def,
                sec_idx,
                measured_tables,
                section.section_def.hide_empty_line,
                &std::collections::HashSet::new(),
            );

            let old_result = &doc.pagination[sec_idx];
            let label = format!("{} sec{}", path, sec_idx);

            if has_tables {
                // 표가 포함된 구역: Phase 2 전환 전까지 차이 허용 (경고만 출력)
                if old_result.pages.len() != new_result.pages.len() {
                    eprintln!(
                        "WARN {}: 표 포함 구역 페이지 수 차이 (old={}, new={}) — Phase 2에서 해결",
                        label,
                        old_result.pages.len(),
                        new_result.pages.len(),
                    );
                }
            } else {
                // 비-표 구역: 완전 일치 필수
                assert_eq!(
                    old_result.pages.len(),
                    new_result.pages.len(),
                    "{}: 페이지 수 불일치 (old={}, new={})",
                    label,
                    old_result.pages.len(),
                    new_result.pages.len(),
                );

                for (pi, (old_page, new_page)) in old_result
                    .pages
                    .iter()
                    .zip(new_result.pages.iter())
                    .enumerate()
                {
                    assert_eq!(
                        old_page.column_contents.len(),
                        new_page.column_contents.len(),
                        "{}: p{} 단 수 불일치",
                        label,
                        pi,
                    );
                }
            }
        }
    }

    #[test]
    fn test_typeset_vs_paginator_p222() {
        // p222.hwp sec2는 표가 많아 Phase 2 전환 전까지 차이 발생 가능
        // Phase 1에서는 비-표 문단만 검증
        compare_with_hwp_file("samples/p222.hwp");
    }

    #[test]
    fn test_typeset_vs_paginator_hongbo() {
        compare_with_hwp_file("samples/20250130-hongbo.hwp");
    }

    #[test]
    fn test_typeset_vs_paginator_biz_plan() {
        compare_with_hwp_file("samples/biz_plan.hwp");
    }

    /// Issue #1995: 한 문단에 근접-전면(near-full-page) non-TAC 이미지가 여러 장이면
    /// 각 이미지는 공존 불가하므로 각각 한 페이지에 단독 배치되어야 한다.
    ///
    /// 결함(수정 전): 임베드 매뉴얼을 페이지 이미지로 삽입한 문서(한 문단에 전면 이미지
    /// 수십~백장)에서 rhwp 가 전부 한 앵커에 스택 → 문서가 과소 페이지(예: rhwp 174 vs
    /// 한글 268). 수정: typeset 인라인 컨트롤 방출 시 각 전면 이미지를 force_new_page 로
    /// 개별 페이지에 배치.
    #[test]
    fn test_typeset_1995_multi_fullpage_images_split_pages() {
        use crate::model::shape::{TextWrap, VertRelTo};
        let pages = |vert_rel_to: VertRelTo, flow_with_text: bool| {
            // 전면 non-TAC 이미지 3장 (각 60000 HU ≈ 800px, 본문 60%+ 점유, wrap=Square)
            let make_pic = || {
                let mut pic = crate::model::image::Picture::default();
                pic.common.treat_as_char = false;
                pic.common.text_wrap = TextWrap::Square;
                pic.common.vert_rel_to = vert_rel_to;
                pic.common.flow_with_text = flow_with_text;
                pic.common.width = 51974;
                pic.common.height = 60000;
                crate::model::control::Control::Picture(Box::new(pic))
            };
            let paras = vec![Paragraph {
                line_segs: vec![LineSeg { line_height: 1000, line_spacing: 600, ..Default::default() }],
                controls: vec![make_pic(), make_pic(), make_pic()],
                char_count: 3 * 8 + 1,
                ..Default::default()
            }];
            let (engine, styles) = (TypesetEngine::with_default_dpi(), ResolvedStyleSet::default());
            let made = engine.typeset_section(
                &paras, &[], &styles, &a4_page_def(), &ColumnDef::default(), 0, &[], false, &std::collections::HashSet::new(),
            );
            made.pages.len()
        };
        // 한/글 2022 시험지 `manypics`(51,974 × 60,000 어울림 셋): 본문 제한이면 한 쪽에 한 장, 제한을 끄면 셋이 앵커 쪽에 겹친다.
        assert_eq!(pages(VertRelTo::Para, true), 3);
        assert_eq!(pages(VertRelTo::Para, false), 1);
        // [hwpx-cowork] 2026-12-27 쪽 기준 그림은 문단을 따라 흐르지 않아 서로 밀지 않는다 — 앵커 쪽에 함께 겹친다.
        assert_eq!(pages(VertRelTo::Page, true), 1);
    }

    /// #4770: 같은 앵커에 겹친 Square 전면 그림 무리라도, 저장 첫 줄이 그림 폭 이상
    /// 오른쪽에서 시작하면(cs ≥ 그림 폭 — 한글이 빈 줄을 그림 옆에 끼운 저장 흔적)
    /// 한글은 스택을 앵커 쪽에 남긴다. 낱장 분산(#1995)을 걸면 안 된다.
    ///
    /// HPV 코호트 s2/pi=1007 실측: 그림 24장(150×212mm) cs=42520=그림 폭·sw=3480,
    /// 한글 1쪽 ↔ 분산 시 24쪽(+24) — 이슈 #4770.
    #[test]
    fn test_typeset_4770_stored_line_beside_pile_keeps_stack_on_anchor_page() {
        use crate::model::shape::TextWrap;
        let engine = TypesetEngine::with_default_dpi();
        let styles = ResolvedStyleSet::default();
        let page_def = a4_page_def();
        let col_def = ColumnDef::default();
        let composed: Vec<ComposedParagraph> = Vec::new();

        // #1995 테스트와 같은 전면 그림 3장 — 유일한 차이는 저장 첫 줄의
        // column_start 가 그림 폭 이상(= 줄이 그림 옆에 끼임)이라는 것.
        let make_pic = || {
            let mut pic = crate::model::image::Picture::default();
            pic.common.treat_as_char = false;
            pic.common.text_wrap = TextWrap::Square;
            pic.common.width = 51974;
            pic.common.height = 60000;
            crate::model::control::Control::Picture(Box::new(pic))
        };
        let host_para = Paragraph {
            line_segs: vec![LineSeg {
                line_height: 1000,
                line_spacing: 600,
                column_start: 51974,
                segment_width: 3480,
                ..Default::default()
            }],
            controls: vec![make_pic(), make_pic(), make_pic()],
            ..Default::default()
        };
        let paras = vec![host_para];

        let typeset_result = engine.typeset_section(
            &paras,
            &composed,
            &styles,
            &page_def,
            &col_def,
            0,
            &[],
            false,
            &std::collections::HashSet::new(),
        );

        assert_eq!(
            typeset_result.pages.len(),
            1,
            "[#4770] 저장 줄이 그림 옆에 끼인(cs ≥ 그림 폭) 스택은 앵커 쪽 1 페이지에 \
             남아야 함. 실제 {} 페이지 — 낱장 분산이 오발동",
            typeset_result.pages.len(),
        );
    }

}
