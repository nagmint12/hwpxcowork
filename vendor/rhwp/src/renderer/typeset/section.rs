//! 구역 수명과 원본 문단 순서의 조정. 실제 상태 쓰기는 state가 소유한다.
use crate::renderer::typeset::{
    column_def_design_spacing_px, footnote_between_notes_margin_px, footnote_separator_overhead_px,
    hwpunit_to_px, is_synthetic_line_seg, ladder_spacing_omitted_signature,
    para_has_non_whitespace_text, para_is_empty_topbottom_table_anchor, table, ColumnDef,
    ComposedParagraph, DeferredTableFlushPoint, EndnoteDeferral, FootnoteShape,
    Issue2424TypesetProfile, MeasuredTable, PageDef, PageLayoutInfo, PaginationResult, Paragraph,
    ResolvedStyleSet, TypesetEngine, TypesetState, MIN_TOP_KEEP_PX,
};
mod boundary;
mod checkpoints;
mod columns;
pub(in crate::renderer::typeset) mod column_text; // [hwpx-cowork] 단 K7 — grid.rs 에서 옮긴 판정
mod controls;
mod entry;
mod finalize;
mod flow;
mod heading;
mod merged_note_refill;
mod post_flow;
mod sibling_objects; // [hwpx-cowork] 한/글 2022 본문 표·그림의 공동 앵커.
mod stored_reset;
pub(in crate::renderer::typeset) mod tail;
mod vpos;
pub(crate) use checkpoints::{
    PackedCheckpoints,
    ParkedOutcome, ParkedSection, ResumeOutcome, ResumeRequest, SectionCheckpoints, TailWindow, tail_items_fit,
};

/// [hwpx-cowork] 구역 작업의 불변 입력. 작업 상태에는 이 참조를 보관하지 않는다.
pub(crate) struct SectionTypesetInput<'a> {
    pub(crate) paragraphs: &'a [Paragraph],
    pub(crate) composed: &'a [ComposedParagraph],
    pub(crate) styles: &'a ResolvedStyleSet,
    pub(crate) page_def: &'a PageDef,
    pub(crate) column_def: &'a ColumnDef,
    pub(crate) section_index: usize,
    pub(crate) measured_tables: &'a [MeasuredTable],
    pub(crate) hide_empty_line: bool,
    pub(crate) profile: crate::model::provenance::LayoutCompatibilityProfile,
    pub(crate) skip_spacing_before_prededuct: bool,
    pub(crate) hwp3_origin_page_tolerance: bool,
    pub(crate) footnote_shape: Option<&'a FootnoteShape>,
    pub(crate) endnote_shape: Option<&'a FootnoteShape>,
    pub(crate) force_break_before: &'a std::collections::HashSet<usize>,
    pub(crate) endnote_deferral: EndnoteDeferral<'a>,
}

/// [hwpx-cowork] 기존 동기 문단 루프의 소유된 이어받기 상태.
/// 큰 표 등을 가진 단일 문단은 한 작업 조각에서 끝까지 처리한다.
#[derive(Clone)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub(crate) struct SectionTypesetJob {
    state: TypesetState,
    next_para_idx: usize,
    paragraph_count: usize,
    variant_prev_para_idx: Option<usize>,
    body_height_hu_for_variant: i32,
    last_content_para_idx: Option<usize>,
    hf_entries: Vec<(
        usize,
        crate::renderer::pagination::HeaderFooterRef,
        bool,
        crate::model::header_footer::HeaderFooterApply,
    )>,
    page_number_pos: Option<crate::model::control::PageNumberPos>,
    profile_enabled: bool,
    #[serde(skip)] // 진단용 시간
    profile: Issue2424TypesetProfile,
    #[serde(skip)]
    loop_elapsed: std::time::Duration,
    ///
    reflow: ReflowControl,
    merged_note_refill: merged_note_refill::MergedNoteRefill,
    /// [hwpx-cowork] X1: 쪽 번호와 본문 기준 띠 원점. 조판이 수용한 값만 배치 사본에 쓴다.
    balanced_band_origins: Vec<(usize, f64)>,
}

fn publish_balanced_band_origins(
    pages: &mut [crate::renderer::pagination::PageContent],
    origins: &[(usize, f64)],
) {
    for &(page, origin) in origins {
        let Some(page) = pages.get_mut(page) else { continue };
        for column in page.column_contents.iter_mut().filter(|column| column.zone_y_offset == origin) {
            if let Some(layout) = &mut column.zone_layout {
                for area in &mut layout.column_areas {
                    area.y = layout.body_area.y + origin;
                    area.height = (layout.body_area.height - origin).max(0.0);
                }
            }
        }
    }
}

/// [hwpx-cowork] 2026-11-26 R4P3: 한 구역 다시 조판에 쓰는 이 쪽(또는 앞 쪽) 처음 사본.
///
///
/// 쪽·종이 기준 보통 층 기록만 남김. 엔진의 고리는 문단 단위라 쪽 처음이 문단 가운데일 수
/// 있다 — 쪽이 바뀐 뒤 첫 문단 고리 머리에서 사본을 두고, 그 쪽 처음(아직 놓은 글이 없는 사본)이 아니면 앞 쪽 사본에서
/// 같은 길로 다시 와서 그 쪽을 연다(조판은 문단 차례로만 나아가므로 앞 쪽은 같게 다시 나온다). 사본은 닫힌 쪽을
/// 빼고(되감아도 그대로) 열린 쪽만 복제한다.
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
struct ReflowSnapshot {
    state: TypesetState,
    next_para_idx: usize,
    variant_prev_para_idx: Option<usize>,
    pages_len: usize,
    open_page: Option<crate::renderer::pagination::PageContent>,
    /// 사본 때 쪽(`pages.len()`).
    page: usize,
    /// 그 쪽에 아직 놓은 글이 없다(그 쪽 처음).
    fresh: bool,
    trace_len: usize,
    balanced_band_origin_count: usize,
}

impl ReflowSnapshot {
    fn capture(
        state: &mut TypesetState,
        next_para_idx: usize,
        variant_prev_para_idx: Option<usize>,
        balanced_band_origin_count: usize,
    ) -> Self {
        let page = state.pages.len();
        let fresh = state.current_items.is_empty();
        let (state, pages_len, open_page) = state.reflow_snapshot_parts();
        Self {
            state,
            next_para_idx,
            variant_prev_para_idx,
            pages_len,
            open_page,
            page,
            fresh,
            trace_len: crate::renderer::layout_trace_log::len(),
            balanced_band_origin_count,
        }
    }

    fn restore(&self, state: &mut TypesetState, origins: &mut Vec<(usize, f64)>) {
        crate::renderer::layout_trace_log::truncate(self.trace_len);
        state.restore_reflow_snapshot(&self.state, self.pages_len, self.open_page.as_ref());
        origins.truncate(self.balanced_band_origin_count);
    }
}

/// [hwpx-cowork] 2026-11-28 K0: 단 고리 결과값은 구조 정리 형(`typeset/skeleton.rs`)으로 옮겼다.
type ColumnLoopOutcome = crate::renderer::typeset::skeleton::ColumnLoopOutcome<ReflowSnapshot>;

//
// 표 조각의 공통 소유자다. 조각은 저장한 행·칸별 줄 컷을 그대로 소비한다.
enum ColumnWork<'a, 'src> {
    Paragraph(&'a mut SectionTypesetJob, &'a SectionTypesetInput<'src>, &'a mut Option<usize>),
    Table(&'a mut super::BlockTableContinuationContext, super::BlockTableContinuationSource<'src>),
}

impl ColumnWork<'_, '_> {
    fn trace(&self, stage: &'static str) {
        use crate::renderer::layout_trace_log as trace;
        if !trace::enabled() { return; }
        let (st, para) = match self {
            Self::Paragraph(job, _, _) => match job.state.table_start {
                super::state::TableStart::Requested(para, _) => (&job.state, para),
                _ => return,
            },
            Self::Table(context, source) => (&context.flow_state, source.para_index),
        };
        trace::table_stage(stage, st.section_index, st.pages.len().saturating_sub(1), para);
    }

    fn apply(&mut self, outcome: ColumnLoopOutcome, para: usize) {
        let Self::Paragraph(job, input, previous) = self else {
            unreachable!("a table fragment does not produce a paragraph rewind")
        };
        apply_column_loop_outcome(outcome, &mut job.state, &mut job.reflow,
            &mut job.balanced_band_origins, &mut job.next_para_idx, previous, input.section_index, para);
    }
}

/// [hwpx-cowork] 2026-11-27 단·주석: 결과값 하나로 사본에서 다시 — 되감기 세대 기록·상태 되돌림·다음 문단은 두 갈래가 같고,
/// 다시 조판이면 남길 배치(`keep_for_reflow`·`install_reflow_kept`)와 사본 고르기를 더한다. 동작은 갈래별 종전 코드 그대로.
#[allow(clippy::too_many_arguments)]
fn apply_column_loop_outcome(
    outcome: ColumnLoopOutcome,
    st: &mut TypesetState,
    reflow: &mut ReflowControl,
    origins: &mut Vec<(usize, f64)>,
    next_para_idx: &mut usize,
    variant_prev_para_idx: &mut Option<usize>,
    section_index: usize,
    para_idx: usize,
) {
    match outcome {
        ColumnLoopOutcome::NoteRefill(snapshot) => {
            reflow.record_rewind(&snapshot);
            snapshot.restore(st, origins);
            *next_para_idx = snapshot.next_para_idx;
            *variant_prev_para_idx = snapshot.variant_prev_para_idx;
        }
        ColumnLoopOutcome::SamePageReflow(request, snapshot) => {
            st.keep_for_reflow(request.clone());
            reflow.restarts += 1;
            reflow.record_rewind(&snapshot);
            if reflow.last.as_ref().is_some_and(|last| !std::sync::Arc::ptr_eq(last, &snapshot)) {
                // 앞 쪽 사본으로 간다 — 그 뒤에 둔 사본(이번 쪽)은 처음 조판의 것이라 버린다.
                reflow.last = reflow.prev.take();
            }
            snapshot.restore(st, origins);
            st.install_reflow_kept();
            *next_para_idx = snapshot.next_para_idx;
            *variant_prev_para_idx = snapshot.variant_prev_para_idx;
            if crate::renderer::layout_trace_log::enabled() {
                crate::renderer::layout_trace_log::set_context(section_index, Some(para_idx));
                crate::renderer::layout_trace_log::record(
                    request.page,
                    "reflow81",
                    request.top,
                    request.bottom,
                    format!("ctrl {} → 쪽 처음 다시(문단 {})", request.control_index, snapshot.next_para_idx),
                    std::panic::Location::caller(),
                );
            }
        }
    }
}

/// 한 구역에서 다시 조판할 수 있는 횟수(쪽마다 판정 대상 개체 수만큼이면 충분하다 — 남긴 개체는 다시 판정하지 않는다).
const REFLOW_RESTART_LIMIT: u32 = 512;

#[derive(Clone, Default)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
struct ReflowControl {
    /// 이 구역에 글 침범·붙들기 판정 대상(저장 줄 없는 문단의 쪽·종이 기준 자리차지 그림·도형)이 있다 — 없으면 사본을 두지 않는다.
    enabled: bool,
    prev: Option<std::sync::Arc<ReflowSnapshot>>,
    last: Option<std::sync::Arc<ReflowSnapshot>>,
    /// 되감을 때마다 하나씩 늘어나는 세대와 (세대, 되감은 문단). 그 세대 전에 남긴 체크포인트가 되감은 문단 뒤면 버린다.
    generation: u32,
    rewinds: Vec<(u32, usize)>,
    restarts: u32,
}

impl ReflowControl {
    fn for_section(paragraphs: &[Paragraph], column_def: &ColumnDef) -> Self {
        use crate::model::shape::{TextWrap, VertRelTo};
        //
        // 되돌아갈 사본이 없어 첫 문단만 띠 아래로 가고 뒤 문단이 띠에 겹쳤다(한/글 2022 regression-20261103 column v-PAGE-TOP 원본: 6000·7980·9960).
        let _ = column_def;
        let enabled = paragraphs.iter().any(|para| {
                crate::renderer::float_placement::page_band_table(para).is_some()
                    // [hwpx-cowork] 2026-11-27 R8C-18: 그릇 안 그릇 밖 쪽·종이 기준 개체는 저장 줄 있는 문단도(`page_band_verdict_at`).
                    || para
                        .controls
                        .iter()
                        .any(|control| !crate::renderer::float_placement::nested_escaped_page_objects(control).is_empty())
                    // [hwpx-cowork] 2026-12-08 rel-square r5: 쪽·종이 기준 어울림 표도 글 침범·붙들기 판정 대상(같은 쪽 다시 조판 — 저장 줄과 무관).
                    || para.controls.iter().any(|control| {
                        matches!(control, crate::model::control::Control::Table(t)
                            if !t.common.treat_as_char
                                && t.layout_text_wrap() == TextWrap::Square
                                && matches!(t.common.vert_rel_to, VertRelTo::Page | VertRelTo::Paper))
                    })
                    // [hwpx-cowork] 2026-12-09 held-cases: 다단 구역(단 정의 문단)의 쪽 기준 자리차지 그림·도형은 저장 줄 있는 문단도 글 침범·붙들기 판정 대상
                    // (fl_heur2 b9-col2-top* 재저장본 실측 재조판 신호 — `page_band_verdict_at` 의 같은 꼴).
                    // [hwpx-cowork] 2026-12-22: 단 하나 구역의 저장 줄 문단·종이 기준 개체·떠 있는 수식도(`page_band_verdict_at` 의 같은 꼴).
                    || para.controls.iter().any(|control| {
                        matches!(control, crate::model::control::Control::Picture(_)
                            | crate::model::control::Control::Shape(_)
                            | crate::model::control::Control::Equation(_))
                            && crate::renderer::page_placement_list::control_common(control).is_some_and(|common| {
                                !common.treat_as_char
                                    && common.text_wrap == TextWrap::TopAndBottom
                                    && matches!(common.vert_rel_to, VertRelTo::Page | VertRelTo::Paper)
                            })
                    })
                    || (crate::renderer::para_has_no_stored_line_segs(para)
                        && para.controls.iter().any(|control| {
                            (matches!(
                                control,
                                crate::model::control::Control::Picture(_) | crate::model::control::Control::Shape(_)
                            ) && crate::renderer::page_placement_list::control_common(control).is_some_and(|common| {
                                !common.treat_as_char
                                    && common.text_wrap == TextWrap::TopAndBottom
                                    && matches!(common.vert_rel_to, VertRelTo::Page | VertRelTo::Paper)
                            }))
                                // [hwpx-cowork] 2026-11-26 R6A: 글상자·표 칸 안 그릇 밖 쪽·종이 기준 자리차지 개체도 글 침범·붙들기 판정 대상.
                                || !crate::renderer::float_placement::nested_escaped_page_objects(control).is_empty()
                        }))
            });
        Self { enabled, ..Self::default() }
    }

    /// 쪽 `page` 를 처음부터 다시 조판할 사본(그 쪽 처음 사본 또는 앞 쪽 사본).
    fn snapshot_for(&self, page: usize) -> Option<std::sync::Arc<ReflowSnapshot>> {
        [self.last.as_ref(), self.prev.as_ref()]
            .into_iter()
            .flatten()
            .find(|snap| snap.page < page || (snap.page == page && snap.fresh))
            .cloned()
    }

    fn pages(&self) -> Option<crate::renderer::typeset::ReflowSnapshotPages> {
        let last = self.last.as_ref()?;
        (self.restarts < REFLOW_RESTART_LIMIT).then(|| crate::renderer::typeset::ReflowSnapshotPages {
            last_page: last.page,
            last_fresh: last.fresh,
            prev_page: self.prev.as_ref().map(|snap| snap.page),
        })
    }

    fn record_rewind(&mut self, snapshot: &ReflowSnapshot) {
        self.generation += 1;
        self.rewinds.push((self.generation, snapshot.next_para_idx));
    }

    /// 이 사본이 남긴 뒤로 되감은 문단보다 뒤의 사본인가(그 사본이 본 쪽은 다시 조판으로 바뀌었다).
    fn outdated(&self, checkpoint_generation: u32, checkpoint_next: usize) -> bool {
        self.rewinds.iter().any(|&(generation, floor)| {
            generation > checkpoint_generation && checkpoint_next > floor
        })
    }
}

impl SectionTypesetJob {
    pub(crate) fn processed_paragraphs(&self) -> usize {
        self.next_para_idx
    }
    pub(crate) fn paragraph_count(&self) -> usize {
        self.paragraph_count
    }
    pub(crate) fn is_complete(&self) -> bool {
        self.next_para_idx >= self.paragraph_count
    }
    /// 마지막 쪽은 아직 진행 중인 단을 소유하므로 완료된 쪽으로 노출하지 않는다.
    pub(crate) fn closed_page_count(&self) -> usize {
        self.state.pages.len().saturating_sub(1)
    }
}

impl SectionTypesetInput<'_> {
    /// [hwpx-cowork] 2026-12-23 새 길로 잰 글자처럼 표의 크기를 이 문단들에 얹는다. 조판의 걸음(준비·문단 고리·마무리)이 저마다 불려도 되도록
    /// 걸음마다 연다.
    fn seats(&self) -> crate::renderer::list_layout::SeatScope<'_> {
        crate::renderer::list_layout::SeatScope::from_measured(self.profile.table_route() != 0, self.paragraphs, self.measured_tables)
    }
}

impl TypesetEngine {
    pub(in crate::renderer::typeset) fn run_section_with_storage<S: crate::storage::Storage>(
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
        let input = SectionTypesetInput {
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
        };
        let mut job = self.begin_section_with_storage(&input, storage)?;
        self.step_section_with_storage(&mut job, &input, usize::MAX, usize::MAX, storage)?;
        self.finish_section_with_storage(job, &input, storage)
    }

    /// [hwpx-cowork] 준비는 한 번만 하고 이어받기에 필요한 흐름 값을 보존한다.
    pub(crate) fn begin_section(&self, input: &SectionTypesetInput<'_>) -> SectionTypesetJob {
        match self.begin_section_with_storage(input, &crate::storage::Unbounded) {
            Ok(job) => job,
            Err(never) => match never {},
        }
    }

    // [hwpx-cowork] 투영 표의 첫 행이 직전 쪽에서 시작한 경우. 쪽·단·개체 배치 순서는 보통 구역과 같다.
    pub(crate) fn resume_section_table_cut(&self, job: &mut SectionTypesetJob, para: usize, ctrl: usize,
                                          cut: &[usize], height: Option<f64>) {
        job.state.table_start = super::state::TableStart::Resume(para, ctrl, cut.to_vec(), height);
    }

    // [hwpx-cowork] Keep resumable pagination on the same fallible storage path as 0.9.
    // [hwpx-cowork] X2: the measured EACH_COLUMN route uses
    // one text-note queue in an unchanging, nongrid newspaper section.
    // [hwpx-cowork] 2026-11-28 주석: 배치가 통단이 아니면 각주는 단 폭 목록으로 넣는다.
    // X2 의 문서 지문 조건(글 바로 아래 아님·HWPX·HWP5 원본 아님·한/글 2024 아님·2단·보통 단·왼→오·격자 0·
    // 각주만 든 문단)은 지웠다. '오른쪽 단' 배치도 같은 길 — [미실측].
    fn uses_each_column_body_note_flow(_input: &SectionTypesetInput<'_>, shape: &FootnoteShape) -> bool {
        shape.placement != crate::model::footnote::FootnotePlacement::BelowText
    }

    fn begin_section_with_storage<S: crate::storage::Storage>(
        &self, input: &SectionTypesetInput<'_>, storage: &S,
    ) -> Result<SectionTypesetJob, S::Error> {
        let _seats = input.seats();
        let paragraphs = input.paragraphs;
        let styles = input.styles;
        let page_def = input.page_def;
        let column_def = input.column_def;
        let section_index = input.section_index;
        let hide_empty_line = input.hide_empty_line;
        let profile = input.profile;
        let skip_spacing_before_prededuct = input.skip_spacing_before_prededuct;
        let hwp3_origin_page_tolerance = input.hwp3_origin_page_tolerance;
        let footnote_shape = input.footnote_shape;
        // [#2424 프로파일] paginate_pass 와 같은 env var 로 하위 단계 게이트.
        #[cfg(not(target_arch = "wasm32"))]
        let issue2424_ts_enabled =
            std::env::var("RHWP_2424_PROFILE").is_ok_and(|value| !value.is_empty() && value != "0");
        #[cfg(target_arch = "wasm32")]
        let issue2424_ts_enabled = false;
        let issue2424_ts_started = issue2424_ts_enabled.then(std::time::Instant::now);
        let mut issue2424_prof = Issue2424TypesetProfile::default();

        let layout =
            PageLayoutInfo::from_page_def_with_storage(page_def, column_def, self.dpi, storage)?;
        // [#2403] 소스분기 프로파일 — 엔진(Cell)과 state 에 한 번에 배선.
        self.profile.set(profile);
        // [#5854] 통짜 합성 LINE_SEG 사다리 판정 — 구역당 한 번.
        self.uniform_filler_ladder
            .set(crate::renderer::stored_line_ladder_is_uniform_filler(
                paragraphs, styles,
            ));
        // [#6175] 용지/쪽 기준 어울림 개체의 폭과 세로 band - 구역당 한 번.
        *self.float_carve_evidence.borrow_mut() =
            crate::renderer::float_placement::paper_or_page_float_carve_evidence_with_storage(
                paragraphs, storage,
            )?;
        let col_count = column_def.column_count.max(1);
        let default_footnote_shape = FootnoteShape::default();
        let footnote_shape = footnote_shape.unwrap_or(&default_footnote_shape);
        let each_column_body_notes = Self::uses_each_column_body_note_flow(input, footnote_shape);
        // [hwpx-cowork] 2026-11-27 주석: 단마다 각주와 쪽 폭 각주가
        // 같은 첫 각주 몫을 쓴다 — 단 꼴로 가르던 갈래를 지움
        //
        let footnote_separator_overhead = footnote_separator_overhead_px(footnote_shape, self.dpi);
        let footnote_between_notes_margin =
            footnote_between_notes_margin_px(footnote_shape, self.dpi);
        // [Task #1007] variant cross-paragraph vpos reset THRESHOLD 계산용 body height (HU)
        let body_height_hu_for_variant: i32 = if profile.hwp3_layout() {
            page_def.height.saturating_sub(
                page_def
                    .margin_top
                    .saturating_add(page_def.margin_bottom)
                    .saturating_add(page_def.margin_header)
                    .saturating_add(page_def.margin_footer),
            ) as i32
        } else {
            0
        };
        // [Task #1007] 이전 paragraph 인덱스 (variant vpos reset 감지용)

        let mut st = TypesetState::new(
            layout,
            col_count,
            section_index,
            footnote_separator_overhead,
            footnote_between_notes_margin,
            column_def.column_type,
        );
        st.configure_footnote_placement(footnote_shape.placement);
        st.enable_each_column_body_notes(each_column_body_notes);
        // [hwpx-cowork] 2026-11-28 주석 G2 조건 1: 각 단마다 각주 길의 엔진 부분은 단 0 → 1 만 다룬다
        // (`next_body_note_column_width`·`prepare_unequal_body_note_tail`). 3단 이상과 '오른쪽 단' 배치(오른쪽부터 채우는
        // 갈래 — 엔진에 없음)는 [미실측] — 결과는 그대로 두고 넘김 기록만.
        if each_column_body_notes {
            if col_count >= 3 {
                st.trace_fallback(0, "note.column.three_or_more");
            }
            if footnote_shape.placement == crate::model::footnote::FootnotePlacement::RightColumn {
                st.trace_fallback(0, "note.column.right_column");
            }
        }
        st.initialize_source(
            hide_empty_line,
            profile,
            paragraphs
                .iter()
                .any(|p| p.line_segs.iter().any(|ls| !is_synthetic_line_seg(ls))),
            skip_spacing_before_prededuct,
        );
        if let Some(band) = crate::renderer::stored_page_origin::initial_column_band::resolve(
            paragraphs,
            styles,
            profile,
            usize::from(col_count),
            self.dpi,
        ) {
            st.initialize_stored_column_band(band);
        }
        // [#2279 OMIT-eager] 기계생성 압축 ladder 문서군 사전 판별 — lazy 판별
        // (#2383, 빈 host 표 성장 시점)보다 앞서 페이지말 fit 규칙에 적용되도록
        // 구역 시작 시점에 확정한다. lazy 경로는 사전 스캔 미검출 형상의
        // fallback 으로 유지. HWP3-origin 계열(변환본·page tolerance 문서)은
        // 변환기 좌표 관례가 달라 저장 흐름 신뢰가 정답 — 대상이 아니다
        // (sample16 64→65 +1 실측, #2158 핀).
        if profile.hwpx_stored_layout()
            && !profile.hwp3_layout()
            && !profile.hwp3_native_layout()
            && !hwp3_origin_page_tolerance
        {
            st.classify_omitted_spacing(ladder_spacing_omitted_signature(
                paragraphs, styles, self.dpi,
            ));
            if std::env::var("RHWP_DIAG_OMITSIG").is_ok() {
                eprintln!(
                    "DIAG_OMITSIG sec={} eager={}",
                    section_index, st.omit_fresh_recalc_doc
                );
            }
            // 사전 판별 문서군은 #2391 분할 진입 full-advance 계보도 동일하게
            // 적용 대상 — lazy 판별(#2383)의 상위 집합으로 승격만 한다.
            if st.omit_fresh_recalc_doc {
                st.mark_stored_spacing_omitted();
            }
        }
        st.initialize_zone_spacing(column_def_design_spacing_px(column_def, self.dpi), false);

        // 머리말/꼬리말/쪽 번호/새 번호/감추기 컨트롤 수집
        let (mut hf_entries, page_number_pos) =
            crate::renderer::pagination::collect_header_footer_controls_with_storage(
                paragraphs,
                section_index,
                storage,
            )?;
        // [hwpx-cowork] 2026-11-25 R4B2: 호환 옵션 applyExtendHeaderFooterEachSection(MS_WORD 묶음)이면 머리말·꼬리말은
        // 구역 단위다 — 쪽마다가 아니라 구역마다 머리말·꼬리말을 고른다. 조판 부호가 구역
        // 뒤쪽에 있어도 구역 첫 쪽부터 적용하고(한/글 2022 쪽 그림 compatlimitw 1쪽 머리말·꼬리말), 그 내용 높이가 여백을
        // 넘친 만큼 쪽마다 본문을 민다(`header_footer_extension`).
        if styles.flow_options.extend_header_footer {
            let extension = crate::renderer::header_footer_extension::section_extension(
                paragraphs,
                &hf_entries,
                styles,
                page_def,
                self.dpi,
            );
            crate::renderer::pagination::apply_section_level_header_footer(&mut hf_entries, true);
            st.install_header_footer_extension(extension);
        }
        // 가시 콘텐츠(텍스트 또는 컨트롤 보유)를 가진 마지막 문단 인덱스. 이 뒤의 빈 문단들은
        // 문서 말미의 trailing 빈 문단이라, co-anchored 자리차지 표가 페이지를 채운 경우에 한해
        // 현재 page 잔여를 초과하면 새 page 를 만들지 않고 흡수한다(아래 trailing-empty 가드).
        let last_content_para_idx: Option<usize> = paragraphs
            .iter()
            .enumerate()
            .rev()
            .find(|(_, p)| !(p.text.is_empty() && p.controls.is_empty()))
            .map(|(i, _)| i);

        if let Some(started) = issue2424_ts_started {
            issue2424_prof.setup = started.elapsed();
        }
        Ok(SectionTypesetJob {
            state: st,
            next_para_idx: 0,
            paragraph_count: paragraphs.len(),
            variant_prev_para_idx: None,
            body_height_hu_for_variant,
            last_content_para_idx,
            hf_entries,
            page_number_pos,
            profile_enabled: issue2424_ts_enabled,
            profile: issue2424_prof,
            loop_elapsed: std::time::Duration::ZERO,
            reflow: ReflowControl::for_section(paragraphs, column_def),
            merged_note_refill: merged_note_refill::MergedNoteRefill::for_section(input),
            balanced_band_origins: Vec::new(),
        })
    }

    /// [hwpx-cowork] 기존 문단 루프의 경계에서만 양보한다. 소비한 문단 수와 새로 닫힌
    /// 쪽 수로 작업량을 제한하며 기존 조판 규칙은 바꾸지 않는다.
    pub(crate) fn step_section(
        &self,
        job: &mut SectionTypesetJob,
        input: &SectionTypesetInput<'_>,
        paragraph_budget: usize,
        page_budget: usize,
    ) -> bool {
        match self.step_section_with_storage(job, input, paragraph_budget, page_budget, &crate::storage::Unbounded) {
            Ok(done) => done,
            Err(never) => match never {},
        }
    }

    fn step_section_with_storage<S: crate::storage::Storage>(
        &self, job: &mut SectionTypesetJob, input: &SectionTypesetInput<'_>,
        paragraph_budget: usize, page_budget: usize, storage: &S,
    ) -> Result<bool, S::Error> {
        let paragraphs = input.paragraphs;
        debug_assert_eq!(job.paragraph_count, paragraphs.len());
        if job.is_complete() {
            return Ok(true);
        }
        let _seats = input.seats();
        let start_pages = job.closed_page_count();
        let start_para = job.next_para_idx;
        let issue2424_ts_enabled = job.profile_enabled;
        let issue2424_loop_started = issue2424_ts_enabled.then(std::time::Instant::now);
        let mut variant_prev_para_idx = job.variant_prev_para_idx;
        while job.next_para_idx < paragraphs.len() {
            if job.merged_note_refill.is_quiet()
                && (job.next_para_idx.saturating_sub(start_para) >= paragraph_budget.max(1)
                    || job.state.pages.len().saturating_sub(1).saturating_sub(start_pages)
                        >= page_budget.max(1))
            {
                break;
            }
            // [hwpx-cowork] 2026-11-28 K1a·K1b: `page_loop_step` → `column_loop_step` → `fill_column_step` 한 걸음(문단 하나) — 차례·값 그대로.
            self.page_loop_step(ColumnWork::Paragraph(job, input, &mut variant_prev_para_idx), storage)?;
        }
        job.variant_prev_para_idx = variant_prev_para_idx;
        if let Some(started) = issue2424_loop_started {
            job.loop_elapsed += started.elapsed();
        }
        Ok(job.is_complete())
    }

    /// [hwpx-cowork] 2026-11-28 K1b: 쪽 고리의 한 걸음 — `column_loop_step` 이 올린 결과를 적용한다.
    ///
    fn page_loop_step<S: crate::storage::Storage>(
        &self,
        mut work: ColumnWork<'_, '_>,
        storage: &S,
    ) -> Result<(), S::Error> {
        work.trace("page");
        if let Some((outcome, para_idx)) = self.column_loop_step(&mut work, storage)? {
            work.apply(outcome, para_idx);
        }
        Ok(())
    }

    /// [hwpx-cowork] 2026-11-28 K1b: 단 고리의 한 걸음. `fill_column_step` 결과 가운데
    ///
    /// 각주 다시 재기만 `page_loop_step` 으로 올린다. 적용 내용·차례는 K1a 전과 같다.
    fn column_loop_step<S: crate::storage::Storage>(
        &self,
        work: &mut ColumnWork<'_, '_>,
        storage: &S,
    ) -> Result<Option<(ColumnLoopOutcome, usize)>, S::Error> {
        work.trace("column");
        match self.fill_column_step(work, storage)? {
            Some((outcome @ ColumnLoopOutcome::SamePageReflow(..), para_idx)) => {
                work.apply(outcome, para_idx);
                Ok(None)
            }
            other => Ok(other),
        }
    }

    // [hwpx-cowork] 통상 구역 진입에서 분할을 결정한 표만 재개용 상태를 낸다.
    // 한 쪽에 다 들어가거나 다른 개체 놓기 갈래가 선택되면 그 결과를 분할 표로 꾸미지 않는다.
    pub(in crate::renderer::typeset) fn begin_table_from_section(
        &self, input: &SectionTypesetInput<'_>, para: usize, control: usize,
    ) -> Option<super::BlockTableContinuationContext> {
        let mut section = self.begin_section(input);
        section.state.table_start = super::state::TableStart::Requested(para, control);
        self.step_section(&mut section, input, 1, 1);
        match section.state.table_start {
            super::state::TableStart::Prepared(context) => {
                let context = context.into_inner().unwrap_or_else(|error| error.into_inner());
                context.yield_mode.is_none().then_some(context)
            }
            _ => None,
        }
    }

    // [hwpx-cowork] 쪽·단·단 채우기 단위로
    // 이미 배치된 표를 잇는다. 동기·유휴·편집은 같은 행 스캔을 쓰며 양보할 조각 수만 다르다.
    pub(in crate::renderer::typeset) fn advance_table_columns(
        &self, context: &mut super::BlockTableContinuationContext,
        source: super::BlockTableContinuationSource<'_>, budget: usize, first_in_current_column: bool,
    ) {
        let first = context.cursor.fragments_emitted;
        context.fragment_budget = 1;
        // [hwpx-cowork] 같은 편집/유휴 배정 안의 단들은 동일한 원본 행 색인을 쓴다.
        let _geometry_rows = context.prepared.layout_engine.table_rows_scope(source.row_geometry_table);
        let _host_rows = context.prepared.layout_engine.table_rows_scope(source.table);
        // [hwpx-cowork] 첫 조각은 방금 표 조각 하나에 들어온 단에 속한다. 이 단을 다시 열지 않고
        // 이미 준비된 위치에서 낸 뒤, 그 다음 조각부터 다음 단의 고리로 돌아간다.
        if first_in_current_column && !context.yielded && !context.is_complete() {
            self.step_block_table_continuation(context, source);
        }
        while !context.is_complete() && !context.yielded
            && context.cursor.fragments_emitted.saturating_sub(first) < budget.max(1)
        {
            match self.page_loop_step(ColumnWork::Table(context, source), &crate::storage::Unbounded) {
                Ok(()) => {}
                Err(never) => match never {},
            }
        }
    }

    /// [hwpx-cowork] 2026-11-28 K2: 단 채우기 들머리 대기열. 앞 문단이 단/쪽을
    /// 넘겼으면 새 단/쪽 처음에 대기열 표 조각을 먼저 놓는다. 몸통은 K2 전 `fill_column_step` 머리 그대로.
    fn drain_fill_column_entry_queue(&self, st: &mut TypesetState, input: &SectionTypesetInput<'_>) {
        self.drain_fill_column_entry_queue_parts(
            st,
            input.paragraphs,
            input.composed,
            input.styles,
            input.measured_tables,
        );
    }

    /// [hwpx-cowork] 2026-11-28 K5p 권고 2): 같은 대기열 비우기의 낱 인자 꼴 — `SectionTypesetInput` 이 없는 자리
    /// (`section/flow.rs`·`section/entry.rs`·구역 끝)도 이 이름으로 모은다. 가드(`has_queued_table_continuations`)는 안쪽
    /// 함수의 첫 줄(`take_ready_table_continuations` 가 비면 곧장 돌아감)과 같은 뜻이라, 가드 없이 부르던 자리도 결과가 같다.
    pub(super) fn drain_fill_column_entry_queue_parts(
        &self,
        st: &mut TypesetState,
        paragraphs: &[Paragraph],
        composed: &[ComposedParagraph],
        styles: &ResolvedStyleSet,
        measured_tables: &[MeasuredTable],
    ) {
        if st.has_queued_table_continuations() {
            self.drain_queued_table_continuations_for_current_column(
                st,
                paragraphs,
                composed,
                styles,
                measured_tables,
            );
        }
    }

    /// [hwpx-cowork] 2026-12-08 첫 줄 한/글 차례: 이 쪽에서 꺼낼 공통 대기열(`CommonQueue` — 본문 제한 0 표의 이어짐)이 있으면 이 쪽의
    /// 마지막 단으로 가서 놓는다. 쪽 나누기 문단이 대기열을 남긴 채 오면 부른다 — 한/글 2022 fl_note column-f0: 첫 조각이 마지막 단이었던 표의
    /// 이어짐은 host 꼬리 줄이 흐른 다음 쪽의 마지막 단 맨 위, 쪽 나누기 문단은 그다음 쪽.
    pub(super) fn drain_common_queue_in_last_column_with_storage<S: crate::storage::Storage>(
        &self,
        st: &mut TypesetState,
        paragraphs: &[Paragraph],
        composed: &[ComposedParagraph],
        styles: &ResolvedStyleSet,
        measured_tables: &[MeasuredTable],
        storage: &S,
    ) -> Result<(), S::Error> {
        if !st.has_common_queue_due_on_this_page() {
            return Ok(());
        }
        let page = st.pages.len();
        while usize::from(st.current_column) + 1 < usize::from(st.col_count) && st.pages.len() == page {
            st.advance_column_or_new_page_with_storage(storage)?;
        }
        self.drain_fill_column_entry_queue_parts(st, paragraphs, composed, styles, measured_tables);
        Ok(())
    }

    /// [hwpx-cowork] 2026-11-28 K3: 줄 수용(단 하나 채우기 — `accept_line`)을 부르는
    /// 자리 하나. 1단계는 지금 rhwp 의 갈래별 수용 판정(`section/flow.rs place_paragraph_flow_with_storage` 안의
    /// format → fits → place/split, `paragraph/whole_decision.rs`·`whole_fit.rs`·`split_entry.rs`·`overflow.rs` …)을
    /// 그대로 부르는 어댑터 — 차례·값 그대로. 갈래 안쪽을 `accept_line` 한 판정으로 모으는 것은 2·3단계(파일 범위 밖).
    #[allow(clippy::too_many_arguments)]
    fn accept_lines_with_storage<S: crate::storage::Storage>(
        &self,
        st: &mut TypesetState,
        input: &SectionTypesetInput<'_>,
        para_idx: usize,
        para: &Paragraph,
        has_table: bool,
        note_marker: bool,
        issue2424_ts_enabled: bool,
        issue2424_prof: &mut Issue2424TypesetProfile,
        storage: &S,
    ) -> Result<Option<crate::renderer::typeset::notes::footnotes::boundary::NativeHwp5FootnoteBreak>, S::Error> {
        self.place_paragraph_flow_with_storage(
            st,
            para_idx,
            para,
            input.paragraphs,
            input.composed,
            input.styles,
            input.measured_tables,
            input.page_def,
            has_table,
            note_marker,
            issue2424_ts_enabled,
            issue2424_prof,
            storage,
        )
    }

    ///
    /// 부르는 자리 하나. 1단계는 지금 rhwp 의 미리 보는 붙들기 둘(제목 + 뒤 덩어리 `keep_heading_with_following_block`,
    /// 합성 줄 문단 `keep_synthetic_paragraph_together`)을 그대로 부른다 — 한/글은 넘친 뒤 되감지만 rhwp 는 놓기 전에
    /// 쪽을 넘긴다. 차례·값 그대로. 넘친 뒤 되감기로 바꾸는 것은 3단계.
    fn rewind_keep_together_with_storage<S: crate::storage::Storage>(
        &self,
        st: &mut TypesetState,
        input: &SectionTypesetInput<'_>,
        para_idx: usize,
        para: &Paragraph,
        storage: &S,
    ) -> Result<(), S::Error> {
        self.keep_heading_with_following_block_with_storage(
            st, para_idx, para, input.paragraphs, storage,
        )?;
        self.keep_synthetic_paragraph_together(
            st,
            para_idx,
            input.paragraphs,
            input.composed,
            input.styles,
            input.measured_tables,
        );
        Ok(())
    }

    /// [hwpx-cowork] 2026-11-28 K4: 수용 뒤 제어(`line_controls`)를 부르는
    /// 자리 하나. 1단계는 지금 rhwp 의 문단 제어 놓기(`section/controls.rs place_paragraph_controls_with_storage`)를
    ///
    ///
    #[allow(clippy::too_many_arguments)]
    fn line_controls_with_storage<S: crate::storage::Storage>(
        &self,
        st: &mut TypesetState,
        input: &SectionTypesetInput<'_>,
        para_idx: usize,
        para: &Paragraph,
        has_table: bool,
        picture_host_origin: (usize, u16, f64),
        native_hwp5_footnote_break: Option<crate::renderer::typeset::notes::footnotes::boundary::NativeHwp5FootnoteBreak>,
        storage: &S,
    ) -> Result<(), S::Error> {
        self.place_objects(
            st,
            para_idx,
            para,
            input.paragraphs,
            input.styles,
            input.section_index,
            has_table,
            picture_host_origin,
            native_hwp5_footnote_break,
            storage,
        )
    }

    /// [hwpx-cowork] 2026-11-28 K4: 단 묶음 마감(`close_band`·`balance`)을
    /// 부르는 자리. 1단계는 지금 rhwp 의 두 단 다시 채우기(`section/columns.rs refill_plain_two_columns`)를 그대로
    /// 부른다 — 차례·값 그대로. `section/columns.rs`·`section/entry.rs` 안의 다른 부르는 자리는 이 커밋 범위 밖.
    fn close_band_with_storage<S: crate::storage::Storage>(
        &self,
        st: &mut TypesetState,
        input: &SectionTypesetInput<'_>,
        before: usize,
        definition_change: bool,
        storage: &S,
    ) -> Result<Option<f64>, S::Error> {
        self.refill_plain_two_columns(st, input, before, definition_change, storage)
    }

    /// [hwpx-cowork] 2026-11-28 K1a: 단 채우기(`fill_column`)의 한 걸음 = 문단 하나.
    /// `step_section_with_storage` 문단 고리 몸통을 그대로 옮겼다(결과 그대로 — 1단계). 고리의 `continue` 는 여기서
    /// `variant_prev_cell` 에 지금 값을 돌려 쓰고 돌아가는 것으로 바뀌었을 뿐 차례·값은 같다. 쪽·단 고리(`column_loop_step`)로
    ///
    fn fill_column_step<S: crate::storage::Storage>(
        &self, work: &mut ColumnWork<'_, '_>, storage: &S,
    ) -> Result<Option<(ColumnLoopOutcome, usize)>, S::Error> {
        work.trace("fill");
        match work {
            ColumnWork::Paragraph(job, input, previous) =>
                self.fill_paragraph_step(job, input, previous, storage),
            ColumnWork::Table(context, source) => {
                self.step_block_table_continuation(context, *source);
                Ok(None)
            }
        }
    }

    fn fill_paragraph_step<S: crate::storage::Storage>(
        &self,
        job: &mut SectionTypesetJob,
        input: &SectionTypesetInput<'_>,
        variant_prev_cell: &mut Option<usize>,
        storage: &S,
    ) -> Result<Option<(ColumnLoopOutcome, usize)>, S::Error> {
        let paragraphs = input.paragraphs;
        let composed = input.composed;
        let styles = input.styles;
        let page_def = input.page_def;
        let section_index = input.section_index;
        let measured_tables = input.measured_tables;
        let profile = input.profile;
        let hwp3_origin_page_tolerance = input.hwp3_origin_page_tolerance;
        let issue2424_ts_enabled = job.profile_enabled;
        let issue2424_prof = &mut job.profile;
        let mut variant_prev_para_idx = *variant_prev_cell;
        let body_height_hu_for_variant = job.body_height_hu_for_variant;
        let last_content_para_idx = job.last_content_para_idx;
        let st = &mut job.state;
        // [hwpx-cowork] 2026-11-26 R4P3: 쪽이 바뀐 뒤 첫 문단 고리 머리 — 다시 조판이 되돌아갈 사본(`ReflowSnapshot`).
        if job.reflow.enabled {
            let page = st.pages.len();
            // [hwpx-cowork] 2026-12-22: 다단은 그 쪽 첫 단 맨 위(아직 놓은 글 없음)에서만 — 아니면 앞 쪽 사본에서 다시 온다.
            if (st.col_count == 1 || (st.current_column == 0 && st.current_items.is_empty()))
                && job.reflow.last.as_ref().is_none_or(|snap| snap.page != page) {
                let snapshot = ReflowSnapshot::capture(
                    st, job.next_para_idx, variant_prev_para_idx, job.balanced_band_origins.len(),
                );
                job.reflow.prev = job.reflow.last.take();
                job.reflow.last = Some(std::sync::Arc::new(snapshot));
            }
            // [hwpx-cowork] 2026-11-30 K9d: 사본은 단 하나일 때만 남기지만(위), 다단 영역의 다시 조판도 그 사본으로 그 쪽을 처음부터 다시
            // 돈다(같은 쪽 단 정의 전환 object-r-band-*: 위 1단 아래 2단). 그 쪽 처음 사본이 없으면(쪽 나누기 문단이
            // 단 정의를 바꿈) 단 하나 쪽과 같이 앞 쪽 사본에서 같은 길로 다시 온다(`ReflowSnapshotPages::covers`).
            let pages = job.reflow.pages();
            st.set_reflow_snapshot_pages(pages);
        }
        let para_idx = job.next_para_idx;
        job.next_para_idx += 1;
        let para = &paragraphs[para_idx];
        let explicit_page_break = job.merged_note_refill.enabled
            && (matches!(para.column_type, crate::model::paragraph::ColumnBreakType::Page)
                || styles.para_styles.get(para.para_shape_id as usize).is_some_and(|style| style.page_break_before));
        let note_entry = job.merged_note_refill.needs_entry_snapshot(st, explicit_page_break)
            .then(|| std::sync::Arc::new(ReflowSnapshot::capture(
                st, para_idx, variant_prev_para_idx, job.balanced_band_origins.len(),
            )));
        // [hwpx-cowork] 2026-11-26 R6A: INSIDE·OUTSIDE 가로 정렬을 지금 쪽 홀짝으로(그리기와 같은 쪽 색인 — `page_index_scope`).
        let _page_index_scope = st.page_index_scope();
        // [hwpx-cowork] 쪽 나눔 결정 기록 — 문단 시작 높이(다음 문단 시작과의 차가 이 문단이 쓴 높이다).
        crate::renderer::layout_trace_log::set_context(section_index, Some(para_idx));
        if crate::renderer::layout_trace_log::enabled() {
            let h = st.current_height;
            crate::renderer::layout_trace_log::record(
                st.pages.len(),
                "paraStart",
                h,
                h,
                String::new(),
                std::panic::Location::caller(),
            );
        }
        // [Task #1753] 지연 이월 표 직전에 선행 채움(prefill)으로 이미 배치된 문단 스킵.
        if st.prefilled_paras.contains(&para_idx) {
            *variant_prev_cell = variant_prev_para_idx;
            return Ok(None);
        }
        st.apply_deferred_source_frame_body_page_with_storage(para_idx, storage)?;
        // [hwpx-cowork] 2026-11-27 G2: 앞 문단이 단/쪽을 넘겼으면 새 단/쪽 처음에 대기열 표 조각을 먼저 놓는다.
        // [hwpx-cowork] 2026-11-28 K2: 단 채우기 들머리 대기열 — 함수 뒤로, 차례 그대로.
        self.drain_fill_column_entry_queue(st, input);
        st.consume_pending_table_terminal_gap(para_idx, paragraphs, styles, self.dpi);
        // 후속 본문이 사이에 없는 새 표 문단은 이전 묶음의 일부가 아니다.
        // 이전 문단의 후행 표를 먼저 완료한다. 새 문단의 명시적 쪽/단 나눔과
        // 저장 vpos를 적용하기 전이어야 이전 표가 새 문단 뒤로 밀리지 않는다.
        // 제목/본문이 사이에 있는 float 흐름은 기존 후행 flush 계약을 유지한다.
        if st.has_deferred_table_controls() && self.paragraph_has_table(para) {
            self.flush_deferred_table_controls(
                st,
                paragraphs,
                composed,
                styles,
                measured_tables,
                DeferredTableFlushPoint::BeforeTableParagraph(para_idx),
            );
        }
        // [#6132] 저장 vpos 가 쪽 본문을 넘고 바로 다음 문단이 되감기면,
        // 한글은 이 문단부터 다음 쪽에 둔 것이다. 다만 그 형상만으로는 부족하다 —
        // 같은 형상이 문단을 쪽 안에 그대로 두는 문서들에도 흔하게 나온다
        // (실측 후보: 2025 행정업무편람 26곳 · 2070 시장구조조사 13곳 ·
        // 2019 벤처투자 3곳 · hwp3-sample16 10곳). 그래서 세 신호를 **함께**
        // 요구한다.
        //
        // 156482639 7쪽: pi=102 '참고3' 표 vpos=73760 은 본문 73,335HU(977.8px)를
        // 넘고 pi=103 이 3790 으로 되감긴다. 한글은 둘 다 8쪽 첫머리에 두는데
        // rhwp 는 7쪽 잔여(974.5px)에 욱여넣어 8쪽이 56.8px 비었다.
        //
        // 기존 #3837 되감김 규칙은 되감긴 **다음** 문단(pi=103)에만 걸리고, 그마저
        // 그 문단이 잔여에 들어가면 분할 루프가 그대로 현재 쪽에 놓는다. 넘긴
        // 주체인 pi=102 자신은 표 경로라 그 판정을 아예 지나지 않는다.
        if st.col_count == 1 && !st.current_items.is_empty() {
            let own_stored_vpos = para
                .line_segs
                .iter()
                .find(|seg| !is_synthetic_line_seg(seg))
                .map(|seg| seg.vertical_pos);
            let next_stored_vpos = paragraphs
                .get(para_idx + 1)
                .and_then(|next| {
                    next.line_segs
                        .iter()
                        .find(|seg| !is_synthetic_line_seg(seg))
                })
                .map(|seg| seg.vertical_pos);
            if let (Some(own), Some(next)) = (own_stored_vpos, next_stored_vpos) {
                // ① **표를 단 문단**만. #3837 되감김 규칙이 닿지 못하는 계보가
                //    정확히 이것이고(표 경로는 그 판정을 지나지 않는다), 위 네
                //    문서의 후보 52곳 중 표를 단 문단은 sample16 한 곳뿐이다.
                let defers = super::stored_vpos_overflow_defers_paragraph(
                    para,
                    paragraphs.get(para_idx + 1),
                    st.base_available_height(),
                    self.dpi,
                );
                // ② 저장 자리가 본문 바닥을 **근소하게** 넘을 것. 크게 넘는 사다리는
                //    쪽 리셋이 아니라 구역 누적 좌표계라 판정의 전제가 깨진다
                //    (sample16 pi=738: 3567.4px / 가용 971.3px).
                let own_px = hwpunit_to_px(own, self.dpi);
                let body_bottom = st.base_available_height();
                // ③ 이 쪽에 조각이 될 만한 잔여가 남아 있을 것. 잔여가 그보다 작으면
                //    통상 fit 이 어차피 다음 쪽으로 넘긴다 — 거기서 또 끊으면 빈 쪽이
                //    하나 더 생긴다(3075729 #1880: 잔여 10.4px, 13쪽 → 14쪽).
                let page_room_left = body_bottom - st.current_height;
                if defers && page_room_left > MIN_TOP_KEEP_PX {
                    if std::env::var("RHWP_DIAG_VPOS_OVF").is_ok() {
                        eprintln!(
                            "[VPOS_OVF] pi={} own={} ({:.1}px) next={} avail={:.1} cur_h={:.1} items={}",
                            para_idx,
                            own,
                            own_px,
                            next,
                            body_bottom,
                            st.current_height,
                            st.current_items.len()
                        );
                    }
                    st.advance_column_or_new_page_with_storage(storage)?;
                }
            }
        }
        // [#4533 HWP3] 자리차지 밴드 비예약 판별용 — 표 경로 포함 전 문단 공통.
        st.observe_following_paragraph(
            paragraphs.get(para_idx + 1).and_then(|p| {
                p.line_segs.first().map(|seg| {
                    p.source_line_seg_vertical_pos
                        .as_ref()
                        .and_then(|source| source.first().copied())
                        .unwrap_or(seg.vertical_pos)
                })
            }),
            paragraphs
                .get(para_idx + 1)
                .is_some_and(|p| para_is_empty_topbottom_table_anchor(p)),
            paragraphs
                .get(para_idx + 1)
                .is_some_and(|p| para_has_non_whitespace_text(p) && p.controls.is_empty()),
            paragraphs
                .get(para_idx + 1)
                .and_then(crate::renderer::float_placement::stored_line_lane_probe),
        );
        if std::env::var("RHWP_FLOW_DBG").is_ok() {
            eprintln!(
                "FLOW_DBG pi={} page={} cur_h={:.1}",
                para_idx,
                st.pages.len(),
                st.current_height
            );
        }
        // 표 컨트롤 감지
        // [hwpx-cowork] 저장 줄 없는 문단의 쪽 기준 자리차지 표는 쪽 기준 그림처럼
        // 보통 문단 흐름 + 띠로 놓는다(`float_placement::page_band_table`, 한/글 2022 floats 실측).
        // [hwpx-cowork] 2026-12-09 held-cases: 본문 아래끝을 넘는 나뉘는 쪽 기준 자리차지 표는 띠로 통째 두지 않고 표(나눔) 길로 —
        // 한/글 2022 fl_rel e-page-tb-split-f0.
        let page_band_splits = crate::renderer::float_placement::page_band_table(para).is_some_and(|table| {
            crate::renderer::typeset::page_topbottom_split_overflows(
                st,
                table,
                measured_tables
                    .iter()
                    .find(|mt| mt.para_index == para_idx && mt.control_index == 0)
                    .map(|mt| mt.total_height),
            )
        });
        let has_table = self.paragraph_has_table(para)
            // [hwpx-cowork] 2026-12-22: 다단도 같다 — 쪽 기준 자리차지 표는 흐름과 떨어진 자리(개체 크기·자리 쪽 기준)라 단 수와 무관하다. 한/글 2022
            // regression-20261103 column v-PAGE-OUTSIDE·TOP·INSIDE(표·래퍼): 앵커 3960·뒤 5940 / 9960·11940, 종전 다단은 표 높이만큼 뒤 문단을 밀었다.
            && !(!page_band_splits
                && crate::renderer::float_placement::page_band_table(para).is_some());
        if std::env::var("RHWP_DIAG_FLOW").is_ok() {
            eprintln!("DIAG_ROUTE pi={} has_table={}", para_idx, has_table);
        }

        let Some(boundary) = self.prepare_paragraph_boundary_with_storage(
            st,
            para_idx,
            para,
            input,
            &mut job.balanced_band_origins,
            variant_prev_para_idx,
            body_height_hu_for_variant,
            has_table,
            storage,
        )?
        else {
            *variant_prev_cell = variant_prev_para_idx;
            return Ok(None);
        };

        self.apply_stored_paragraph_boundary_with_storage(
            st,
            para_idx,
            para,
            paragraphs,
            styles,
            has_table,
            hwp3_origin_page_tolerance,
            profile,
            body_height_hu_for_variant,
            measured_tables,
            &boundary,
            storage,
        )?;
        // [hwpx-cowork] 2026-11-27 G2: 저장 경계로 단/쪽이 바뀌었으면 새 단/쪽 처음에 대기열 표 조각을 먼저 놓는다.
        if st.has_queued_table_continuations() {
            self.drain_fill_column_entry_queue_parts(
                st,
                paragraphs,
                composed,
                styles,
                measured_tables,
            );
        }

        if self.absorb_section_tail_with_storage(
            st,
            para_idx,
            para,
            paragraphs,
            styles,
            has_table,
            last_content_para_idx,
            boundary.para_style_break,
            boundary.force_page_break,
            storage,
        )? {
            // 빈 줄의 높이를 흡수해도 다음 문단의 저장 리셋은 이 원본 줄을
            // 기준으로 판정해야 한다. 표시 여부와 저장 경계의 소유는 다르다.
            variant_prev_para_idx = Some(para_idx);
            *variant_prev_cell = variant_prev_para_idx;
            return Ok(None);
        }

        // [Task #362] 어울림(Square wrap) 표 옆 paragraph 흡수.
        // Paginator engine.rs:288-320 동일 시멘틱.
        // 직전에 처리한 Square wrap 표의 (cs, sw) 와 동일한 LINE_SEG 를 가진
        // 후속 paragraph 는 표 옆에 배치되므로 height 소비 없이 wrap_around_paras 에 기록.
        let issue2424_wrap_started = issue2424_ts_enabled.then(std::time::Instant::now);
        let issue2424_wrap_absorbed = self.typeset_wrap_around_paragraph(
            st,
            para,
            paragraphs,
            para_idx,
            has_table,
            page_def,
            composed.get(para_idx),
            styles,
        );
        Issue2424TypesetProfile::add(&mut issue2424_prof.wrap_around, issue2424_wrap_started);
        if issue2424_wrap_absorbed {
            *variant_prev_cell = variant_prev_para_idx;
            return Ok(None);
        }

        st.ensure_page_with_storage(storage)?;
        job.merged_note_refill.enter_page(
            st, para_idx, boundary.force_page_break || boundary.para_style_break, note_entry, storage,
        )?;
        let note_marker = job.merged_note_refill.marker(st, input, para_idx);

        //
        self.rewind_keep_together_with_storage(st, input, para_idx, para, storage)?;

        let picture_host_origin = (st.pages.len(), st.current_column, st.current_height);
        // [hwpx-cowork] 이번 표를 임시로 쌓기 전의 단 보호 경계를 보존한다.
        let prior_ladder_floor = st.ladder_band_floor;
        // [hwpx-cowork] 2026-11-28 K3: 줄 수용(`accept_line`)을 부르는 자리.
        let native_hwp5_footnote_break = self.accept_lines_with_storage(
            st,
            input,
            para_idx,
            para,
            has_table,
            note_marker,
            issue2424_ts_enabled,
            issue2424_prof,
            storage,
        )?;
        // [hwpx-cowork] 실제 단·표 원장은 조각 작업이 소유한다. 첫 조각 이전에 빈
        // 호스트의 뒤 제어와 단 마감을 이 임시 구역에 적용하지 않는다.
        if matches!(st.table_start, super::state::TableStart::Prepared(_)) { return Ok(None); }

        //
        // 단 직접 마감을 생략)를 쪽 구동이 받아 그 쪽을 사본에서 다시 — 받는 쪽은 주석.
        if let Some(snapshot) = job.merged_note_refill.after_body(self, st, input, para_idx, note_marker, storage)? {
            // [hwpx-cowork] 2026-11-28 K1b: 결과를 위로 낸다 — 각주 다시 재기는 `column_loop_step` 을 지나 `page_loop_step` 이 받는다.
            *variant_prev_cell = variant_prev_para_idx;
            return Ok(Some((ColumnLoopOutcome::NoteRefill(snapshot), para_idx)));
        }
        self.finish_paragraph_anchor_state(
            st,
            composed,
            styles,
            measured_tables,
            page_def,
            para_idx,
            para,
            paragraphs,
            has_table,
            issue2424_ts_enabled,
            issue2424_prof,
        );

        // [hwpx-cowork] 2026-12-22 ups093: 첫 줄이 앞 쪽에 들지 않아 문단이 통째 다음 쪽으로 넘어갔으면 개체의 앵커 자리도 새 쪽의 문단 위다 —
        // 앞 쪽에서 잡은 자리를 쓰면 그 쪽 끝을 넘는 그림을 다시 넘기지 않는다(issue8842 구역 2 문단 700: 163쪽 62946 에서 시작, 높이
        // 61640 그림은 164쪽 맨 위).
        let picture_host_origin = match st.moved_para_start {
            Some((moved, page, column, top))
                if moved == para_idx && !has_table && (page, column) == (st.pages.len(), st.current_column) =>
            {
                (page, column, top)
            }
            _ => picture_host_origin,
        };
        // [hwpx-cowork] 2026-11-28 K4: 수용 뒤 제어(`line_controls`)를 부르는 자리.
        self.line_controls_with_storage(
            st,
            input,
            para_idx,
            para,
            has_table,
            picture_host_origin,
            native_hwp5_footnote_break,
            storage,
        )?;
        // [hwpx-cowork] 쪽 기준 띠 표는 흐름과 떨어진 절대 자리에 놓고(항목만 더함) 그 차지 상자를
        // 쪽 기준 그림과 같은 띠로 등록한다 — 띠에 걸리는 줄만 띠 아래로 간다(한/글 2022 floats 실측: 쪽 가운데 표
        // 30881..34881 에 걸린 줄 31680 → 34881, 앵커 빈 줄 1980·뒤 글 3960).
        if !has_table && !page_band_splits {
            if let Some(table) = crate::renderer::float_placement::page_band_table(para) {
                // [hwpx-cowork] 2026-12-21 ups093 task2279: 1×1 틀은 틀 높이(`page_band_table_height_px`).
                let total_height = measured_tables
                    .iter()
                    .find(|mt| mt.para_index == para_idx && mt.control_index == 0)
                    .map(|mt| crate::renderer::float_placement::page_band_table_height_px(table, mt, self.dpi, styles));
                if let Some(total_height) = total_height {
                    let item = crate::renderer::pagination::PageItem::Table { para_index: para_idx, control_index: 0 };
                    // [hwpx-cowork] 2026-12-21 ups093 fl_reltb: 글 침범·붙들기 판정 = 0 으로 그대로 놓은 쪽(`band_table_place_pages`). 앵커 줄이 띠에 밀려
                    // 쪽을 넘쳐 앵커 문단이 뒤 쪽으로 가도 표는 그 쪽에 남는다(한/글 2022 실측 fl_reltb a-bottom-h20000-n23: 표 4쪽 45762,
                    // 앵커 5쪽 0 · d-bottom-h40000-n13 같음).
                    let placed_page = st.take_band_table_place_page(para_idx);
                    let same_frame = (st.pages.len(), st.current_column) == (picture_host_origin.0, picture_host_origin.1);
                    // [hwpx-cowork] 2026-12-21 ups093 fl_reltb: 넘김 신호(보통 갈래 — 붙들기 아님)이면 표만 다음 쪽 같은 자리, 앵커는 이 쪽 제자리
                    // (그림·도형의 `late_page_band_next_page_placement` 와 같은 길 — 한/글 2022 실측 a-bottom-h20000-n25·n28·c-top-v30000-n26).
                    let next_page = if same_frame && placed_page.is_none() && st.reflow_kept_page(para_idx, 0).is_none() {
                        st.late_page_band_next_page_placement_with_height(
                            para_idx,
                            para,
                            0,
                            picture_host_origin.2,
                            Some(total_height),
                        )
                    } else {
                        None
                    };
                    match st.reflow_kept_page(para_idx, 0) {
                        // [hwpx-cowork] 2026-11-26 R4P3: 다시 조판(재조판 신호)이 남긴 표는 처음 판정한 쪽에 둔다(앵커가 뒤 쪽으로 밀려도).
                        Some(kept) if kept > 0 && kept < st.pages.len() => st.append_routed_item(kept - 1, 0, item),
                        _ => match (placed_page, next_page) {
                            (Some(page), _) if page > 0 && page < st.pages.len() => st.append_routed_item(page - 1, 0, item),
                            (_, Some((placement, queued))) => {
                                if let Some(record) = queued {
                                    st.queue_page_band(record);
                                }
                                st.defer_stored_frame(crate::renderer::typeset::DeferredStoredFrameControl {
                                    following_body_para_index: None,
                                    kind: crate::renderer::typeset::DeferredStoredFrameKind::Table,
                                    para_index: para_idx,
                                    control_index: 0,
                                    placement,
                                });
                            }
                            _ => {
                                st.append_item_with_storage(item, storage)?;
                                st.register_page_band_table(para_idx, para, table, total_height);
                            }
                        },
                    }
                }
            }
        }
        // [hwpx-cowork] 같은 단에 온전히 수용된 형제의 외곽과 뒤 글줄을 함께 확정한다.
        sibling_objects::resolve(
            st, para_idx, paragraphs, styles, measured_tables, picture_host_origin,
            prior_ladder_floor, self.dpi, storage,
        )?;

        //
        // 되감기 자리 정리: 그 쪽의 쪽·종이 기준 보통 층 기록(판정한 개체 + 앞서 그대로 놓기로 놓은 쪽·종이 기준 띠)은 남겨 쪽 맨 위부터
        // 글을 막고, 나머지(글자처럼·문단 기준·글 뒤/앞)는 사본으로 되돌리며 빠져 다시 놓인다. 사본이 그 쪽 처음이면 남긴
        // 기록을 바로 넣고, 앞 쪽 사본이면 같은 길로 다시 와서 그 쪽을 열 때 넣는다(`install_reflow_kept`). 사본이 없으면
        // (판정이 사본을 확인했으므로 오지 않는다) 이 문단을 놓은 종전 길 그대로 둔다.
        if let Some(request) = st.take_reflow_request() {
            if let Some(snapshot) = job.reflow.snapshot_for(request.page) {
                // [hwpx-cowork] 2026-11-28 K1b: 결과를 위로 낸다 — 다시 조판은 `column_loop_step` 안에서 처리.
                *variant_prev_cell = variant_prev_para_idx;
                return Ok(Some((ColumnLoopOutcome::SamePageReflow(request, snapshot), para_idx)));
            }
        }

        // [Task #1007] variant vpos reset 감지용 prev_para_idx 갱신
        variant_prev_para_idx = Some(para_idx);
        *variant_prev_cell = variant_prev_para_idx;
        Ok(None)
    }

    /// [hwpx-cowork] 미리보기의 번호·머리말은 복사본에만 적용한다.
    /// 후속 각주·글뒤로 표의 흡수로 이 쪽들이 나중에 바뀔 수 있다.
    pub(crate) fn preview_section(
        &self,
        job: &SectionTypesetJob,
        input: &SectionTypesetInput<'_>,
    ) -> PaginationResult {
        let mut result = job.state.snapshot_closed_pages();
        super::state::finalize::finalize_pages(
            &mut result.pages,
            &job.hf_entries,
            &job.page_number_pos,
            input.paragraphs,
        );
        publish_balanced_band_origins(&mut result.pages, &job.balanced_band_origins);
        result
    }

    /// [hwpx-cowork] 모든 원본 문단을 소비한 뒤 구역 끝 처리를 한 번만 실행한다.
    /// 작업 소유권을 소비하여 중복 완료를 막는다.
    pub(crate) fn finish_section(
        &self, job: SectionTypesetJob, input: &SectionTypesetInput<'_>,
    ) -> PaginationResult {
        match self.finish_section_with_storage(job, input, &crate::storage::Unbounded) {
            Ok(result) => result,
            Err(never) => match never {},
        }
    }

    //
    // page break or end of body, the pending note can use the remaining column.
    fn fill_remaining_note_column_with_storage<S: crate::storage::Storage>(
        st: &mut TypesetState,
        storage: &S,
    ) -> Result<(), S::Error> {
        if st.column_body_notes.enabled
            && st.has_deferred_body_footnotes()
            && st.current_column + 1 < st.col_count
        {
            st.set_note_column_body_line(None);
            st.advance_column_or_new_page_with_storage(storage)?;
        }
        Ok(())
    }

    fn finish_section_with_storage<S: crate::storage::Storage>(
        &self, mut job: SectionTypesetJob, input: &SectionTypesetInput<'_>, storage: &S,
    ) -> Result<PaginationResult, S::Error> {
        assert!(
            job.is_complete(),
            "section pagination must finish its paragraph loop first"
        );
        let _seats = input.seats();
        let paragraphs = input.paragraphs;
        let composed = input.composed;
        let styles = input.styles;
        let page_def = input.page_def;
        let section_index = input.section_index;
        let measured_tables = input.measured_tables;
        let endnote_shape = input.endnote_shape;
        let issue2424_ts_enabled = job.profile_enabled;
        let issue2424_finish_started = issue2424_ts_enabled.then(std::time::Instant::now);
        let issue2424_loop_elapsed = job.loop_elapsed;
        let issue2424_prof = &mut job.profile;
        let st = &mut job.state;
        let endnote_deferral = &input.endnote_deferral;
        let hf_entries = &job.hf_entries;
        let page_number_pos = &job.page_number_pos;
        let issue2424_inloop_flush = issue2424_prof.deferred_flush.0;

        // [hwpx-cowork] 2026-11-27 G2: 구역 끝에 남은 다음 쪽(단) 표 대기열 조각을
        // 각자의 다음 단/쪽에 이어 놓는다(한/글 2022 실측 B-fdd6b70b3fe4·B-9388c28ab185·C7).
        let mut section_end_drain_guard = 0usize;
        while st.has_queued_table_continuations() && section_end_drain_guard < 128 {
            section_end_drain_guard += 1;
            st.advance_column_or_new_page_with_storage(storage)?;
            self.drain_fill_column_entry_queue_parts(
                st,
                paragraphs,
                composed,
                styles,
                measured_tables,
            );
        }
        // [hwpx-cowork] 2026-11-28 K4: 구역 끝 단 묶음 마감(`close_band`)을 부르는 자리.
        self.close_band_with_storage(st, input, paragraphs.len(), false, storage)?;
        Self::fill_remaining_note_column_with_storage(st, storage)?;

        st.mark_body_exhausted();
        // source tail에 뒤따르는 본문이 없어 자연 page break가 일어나지 않은 경우에도,
        // 지연 그림과 확정 개체 프레임은 독립한 다음 physical page를 가져야 한다.
        // 일반 흐름을 되감지 않고 다음 쪽 소유가 확정된 항목을 모두 배출한다.
        if !st.deferred_next_page_square_pictures.is_empty()
            || !st.deferred_next_page_stored_frames.is_empty()
            // [hwpx-cowork] 2026-11-28 K5p: 각주 대기열 둘 = 주석 `note_queue_pending`(K5o — 같은 두 읽기, 같은 차례).
            || crate::renderer::typeset::notes::queue::note_queue_pending(st)
        {
            st.force_new_page_with_storage(storage)?;
        }
        // [hwpx-cowork] 쪽 끝에 걸려 다음 쪽 맨 위로 이월한 개체(그림·표)도 뒤 본문이 없으면 새 쪽을 열지 못해 사라졌다 —
        // 한/글은 앵커 글이 끝난 쪽 다음 쪽에 개체만 둔다(회귀 B straddle 그림: 2쪽, 뒤 문단은 1쪽).
        // [hwpx-cowork] 2026-12-22 ups093b: 대기열이 줄지 않으면 멈춘다(한 쪽에 하나씩 놓이는 표가 셋 이상일 수 있다 — issue8312).
        while !st.deferred_next_page_stored_frames.is_empty() {
            let waiting = st.deferred_next_page_stored_frames.len();
            st.advance_column_or_new_page_with_storage(storage)?;
            if st.deferred_next_page_stored_frames.len() >= waiting && st.current_column == 0 {
                break;
            }
        }

        // [미주 배치 — Hancom EndnoteEndOfSection/EndnoteEndOfDocument]
        // [hwpx-cowork] #8842: queued images need their own pages even if the
        // body ends before it reaches those pages.
        while !st.pending_picture_pile.is_empty() {
            st.force_new_page_with_storage(storage)?;
        }
        let issue2424_endnote_started = issue2424_ts_enabled.then(std::time::Instant::now);
        self.typeset_section_endnotes(
            st,
            paragraphs,
            composed,
            styles,
            section_index,
            page_def,
            measured_tables,
            endnote_shape,
            endnote_deferral,
        );
        if let Some(started) = issue2424_endnote_started {
            issue2424_prof.endnotes = started.elapsed();
        }

        // 마지막 항목 처리
        let issue2424_final_flush_started = issue2424_ts_enabled.then(std::time::Instant::now);
        self.flush_deferred_table_controls(
            st,
            paragraphs,
            composed,
            styles,
            measured_tables,
            DeferredTableFlushPoint::SectionEnd,
        );
        Issue2424TypesetProfile::add(
            &mut issue2424_prof.deferred_flush,
            issue2424_final_flush_started,
        );
        st.finish_next_column_stored_frames_with_storage(storage)?;
        st.finish_deferred_column_shapes_with_storage(storage)?;
        if st.has_column_content() {
            st.flush_column_always_with_storage(storage)?;
        }
        // [hwpx-cowork] 2026-12-22 ups093: 쪽을 넘긴 글 앞·글 뒤 표의 남은 행은 뒤 흐름이 다음 쪽을 열 때 그린다. 흐름이 먼저 끝나면 그
        // 행이 어디에도 그려지지 않으므로 남은 행만 담을 쪽을 연다(rhwp 0.9.3 과 같은 처리). 한/글 2022 개체 기록 pk 40991:
        // 글은 1쪽에서 끝나고 표 둘째 조각은 2쪽 283 에 있다.
        if !st.pending_overlay_continuations.is_empty() {
            st.push_new_page_with_storage(storage)?;
            st.flush_column_always_with_storage(storage)?;
        }
        // A continuation must consume a planned fragment or a source row.
        // Try at most two lanes per remaining step, even for a note-only tail.
        let max_note_steps = st.pending_column_note_steps().unwrap_or(0).saturating_mul(2);
        for _ in 0..max_note_steps {
            let Some(before) = st.pending_column_note_steps() else { break };
            Self::fill_remaining_note_column_with_storage(st, storage)?;
            if st.pending_column_note_steps() == Some(before) {
                st.next_page_with_storage(storage)?;
            }
            if st.pending_column_note_steps().is_some_and(|left| left >= before) {
                break;
            }
        }
        // 마지막 본문 뒤의 저장 각주 suffix도 버리지 않는다. 실제 다음 쪽을
        // 열면 전환 command가 큐를 인출하고 기존 각주 lane에 높이를 예약한다.
        if st.has_deferred_body_footnotes() {
            st.next_page_with_storage(storage)?;
        }
        st.ensure_page_with_storage(storage)?;

        // [#1955] 글뒤로 표 후행 빈 문단 보류 흡수 부착 — 페이지 확정 후
        // anchor 표의 첫 fragment 가 있는 단에 소급 기록 (한글: 글뒤로 표는
        // 플로우를 소비하지 않으므로 후행 문단이 anchor 쪽에 남음).
        st.attach_pending_behind_absorptions();

        // 한컴은 문서의 마지막에 남은 빈 문단 묶음 때문에 별도 빈 쪽을 만들지
        // 않는다. 일반 흐름에서는 이 문단들이 앞 쪽의 tail로 흡수되지만, 큰 표의
        // 마지막 fragment 뒤에서는 저장 vpos가 다음 쪽을 가리킬 수 있다. 그 경우
        // rhwp가 100HU짜리 빈 line-seg만 담은 페이지를 확정하면 실제 출력보다 한
        // 쪽이 늘어난다 (#3637 HWP 2020 oracle 31쪽 → 32쪽). 명시적인 page/section
        // break나 가시 컨트롤은 보존하고, 정말 빈 문단만 있는 마지막 쪽만 버린다.
        st.discard_terminal_blank_only_page(paragraphs);

        // 페이지 번호 + 머리말/꼬리말 할당
        st.finalize_pages_with_storage(hf_entries, page_number_pos, paragraphs, storage)?;

        if let Some(started) = issue2424_finish_started {
            let total = issue2424_prof.setup + issue2424_loop_elapsed + started.elapsed();
            let loop_other = issue2424_loop_elapsed
                .saturating_sub(issue2424_prof.wrap_around.0)
                .saturating_sub(issue2424_prof.text_para.0)
                .saturating_sub(issue2424_prof.table_para.0)
                .saturating_sub(issue2424_inloop_flush)
                .saturating_sub(issue2424_prof.para_tail.0);
            let post = total
                .saturating_sub(issue2424_prof.setup)
                .saturating_sub(issue2424_loop_elapsed)
                .saturating_sub(issue2424_prof.endnotes);
            eprintln!(
                "RHWP_2424_TYPESET_PROFILE sec={} pages={} paras={} total_ms={:.2} \
                 setup={:.2} loop={:.2} [wrap={:.2}/{} text={:.2}/{} table={:.2}/{} \
                 flush={:.2}/{} tail={:.2}/{} other={:.2}] endnotes={:.2} post={:.2}",
                section_index,
                st.pages.len(),
                paragraphs.len(),
                Issue2424TypesetProfile::ms(total),
                Issue2424TypesetProfile::ms(issue2424_prof.setup),
                Issue2424TypesetProfile::ms(issue2424_loop_elapsed),
                Issue2424TypesetProfile::ms(issue2424_prof.wrap_around.0),
                issue2424_prof.wrap_around.1,
                Issue2424TypesetProfile::ms(issue2424_prof.text_para.0),
                issue2424_prof.text_para.1,
                Issue2424TypesetProfile::ms(issue2424_prof.table_para.0),
                issue2424_prof.table_para.1,
                Issue2424TypesetProfile::ms(issue2424_prof.deferred_flush.0),
                issue2424_prof.deferred_flush.1,
                Issue2424TypesetProfile::ms(issue2424_prof.para_tail.0),
                issue2424_prof.para_tail.1,
                Issue2424TypesetProfile::ms(loop_other),
                Issue2424TypesetProfile::ms(issue2424_prof.endnotes),
                Issue2424TypesetProfile::ms(post),
            );
        }

        let mut result = job.state.into_result();
        publish_balanced_band_origins(&mut result.pages, &job.balanced_band_origins);
        Ok(result)
    }
}
