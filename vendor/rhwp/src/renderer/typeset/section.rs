//! 구역 수명과 원본 문단 순서의 조정. 실제 상태 쓰기는 state가 소유한다.
use crate::renderer::typeset::{
    footnote_between_notes_margin_px, footnote_separator_overhead_px,
    hwpunit_to_px, ColumnDef,
    ComposedParagraph, EndnoteDeferral, FootnoteShape,
    Issue2424TypesetProfile, MeasuredTable, PageDef, PageLayoutInfo, PaginationResult, Paragraph,
    ResolvedStyleSet, TypesetEngine, TypesetState,
};
mod checkpoints;
mod columns;
mod controls;
mod entry;
mod flow;
pub(super) mod heading;
mod keep_chain;
mod merged_note_refill;
mod post_flow;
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
    /// [hwpx-cowork] 2026-12-26 단을 다시 맞출 띠를 연 문단 앞의 사본.
    band: Option<std::sync::Arc<ReflowSnapshot>>,
    /// [hwpx-cowork] 2026-12-27 바로 앞까지 놓은 '다음 문단과 함께' 묶음.
    chain: Option<keep_chain::KeepChain>,
    /// [hwpx-cowork] 2026-12-27 본문 뒤에 이어 놓는 미주(구역을 마칠 때만 산다).
    #[serde(skip)]
    endnotes: Option<crate::renderer::typeset::notes::endnotes::EndnoteRun>,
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
    pages_len: usize,
    open_page: Option<crate::renderer::pagination::PageContent>,
    /// 사본 때 쪽(`pages.len()`).
    page: usize,
    /// 그 쪽에 아직 놓은 글이 없다(그 쪽 처음).
    fresh: bool,
    trace_len: usize,
}

impl ReflowSnapshot {
    fn capture(
        state: &mut TypesetState,
        next_para_idx: usize,
    ) -> Self {
        let page = state.pages.len();
        let fresh = state.current_items.is_empty();
        let (state, pages_len, open_page) = state.reflow_snapshot_parts();
        Self {
            state,
            next_para_idx,
            pages_len,
            open_page,
            page,
            fresh,
            trace_len: crate::renderer::layout_trace_log::len(),
        }
    }

    fn restore(&self, state: &mut TypesetState) {
        crate::renderer::layout_trace_log::truncate(self.trace_len);
        state.restore_reflow_snapshot(&self.state, self.pages_len, self.open_page.as_ref());
    }
}

/// [hwpx-cowork] 2026-11-28 K0: 단 고리 결과값은 구조 정리 형(`typeset/skeleton.rs`)으로 옮겼다.
type ColumnLoopOutcome = crate::renderer::typeset::skeleton::ColumnLoopOutcome<ReflowSnapshot>;

/// [hwpx-cowork] 2026-11-27 N4/N7-R: 결과값 하나로 사본에서 다시 — 되감기 세대 기록·상태 되돌림·다음 문단은 두 갈래가 같고,
/// 0x81 은 남길 배치(`keep_for_reflow`·`install_reflow_kept`)와 사본 고르기를 더한다. 동작은 갈래별 종전 코드 그대로.
#[allow(clippy::too_many_arguments)]
fn apply_column_loop_outcome(
    outcome: ColumnLoopOutcome,
    st: &mut TypesetState,
    reflow: &mut ReflowControl,
    next_para_idx: &mut usize,
    section_index: usize,
    para_idx: usize,
) {
    match outcome {
        ColumnLoopOutcome::NoteRefill(snapshot) => {
            reflow.record_rewind(&snapshot);
            snapshot.restore(st);
            *next_para_idx = snapshot.next_para_idx;
        }
        ColumnLoopOutcome::BandRefill(fill, snapshot) => {
            reflow.record_rewind(&snapshot);
            reflow.drop_after(snapshot.page);
            snapshot.restore(st);
            st.fill_band_again(fill);
            *next_para_idx = snapshot.next_para_idx;
        }
        ColumnLoopOutcome::SamePageReflow(request, snapshot) => {
            st.keep_for_reflow(request.clone());
            reflow.restarts += 1;
            reflow.record_rewind(&snapshot);
            if reflow.last.as_ref().is_some_and(|last| !std::sync::Arc::ptr_eq(last, &snapshot)) {
                // 앞 쪽 사본으로 간다 — 그 뒤에 둔 사본(이번 쪽)은 처음 조판의 것이라 버린다.
                reflow.last = reflow.prev.take();
            }
            snapshot.restore(st);
            st.install_reflow_kept();
            *next_para_idx = snapshot.next_para_idx;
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
    fn for_section(paragraphs: &[Paragraph]) -> Self {
        use crate::model::shape::{TextWrap, VertRelTo};
        //
        // 되돌아갈 사본이 없어 첫 문단만 띠 아래로 가고 뒤 문단이 띠에 겹쳤다(한/글 2022 regression-20261103 column v-PAGE-TOP 원본: 6000·7980·9960).
        // [hwpx-cowork] 2026-12-25 새 길이 놓는 자유 표(제한 끔·쪽/종이 기준)도 앞 글을 침범하면 그 쪽을 다시 조판한다.
        let enabled = paragraphs.iter().any(|para| {
                para.controls.iter().any(crate::renderer::typeset::table::record_place::free::stays_on_page)
                    // [hwpx-cowork] 2026-12-27 표와 한 문단인 자유 그림·도형도 같은 판정이다(`record_place/stacked.rs`).
                    || para.controls.iter().any(|control| matches!(control, crate::model::control::Control::Table(_)))
                        && para.controls.iter().any(|control| crate::renderer::list_layout::stacked_object(control) && crate::renderer::typeset::table::record_place::free::is_free(control))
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
                    // [hwpx-cowork] 2026-12-27 쪽·종이 기준 어울림 그림·도형도(`redo_page_under_square_object`).
                    || para.keeps_file_lines() && para.controls.iter().any(|control| {
                        use crate::renderer::page_placement_list::{control_common, PlacedWrap};
                        control_common(control).is_some_and(|common| {
                            !common.treat_as_char
                                && PlacedWrap::from_text_wrap(common.text_wrap) == PlacedWrap::Square
                                && matches!(common.vert_rel_to, VertRelTo::Page | VertRelTo::Paper)
                        })
                    })
                    || (para.controls.iter().any(|control| {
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

    /// 되돌아간 쪽보다 뒤에 둔 사본을 버린다 — 다시 채우면 달라질 쪽의 것이다.
    fn drop_after(&mut self, page: usize) {
        for kept in [&mut self.last, &mut self.prev] {
            if kept.as_ref().is_some_and(|kept| kept.page > page) {
                *kept = None;
            }
        }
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
    fn apply(&mut self, outcome: ColumnLoopOutcome, section_index: usize, para: usize) {
        apply_column_loop_outcome(outcome, &mut self.state, &mut self.reflow,
            &mut self.next_para_idx, section_index, para);
    }
}

impl SectionTypesetInput<'_> {
    /// [hwpx-cowork] 2026-12-23 새 길로 잰 글자처럼 표의 크기를 이 문단들에 얹는다. 조판의 걸음(준비·문단 고리·마무리)이 저마다 불려도 되도록
    /// 걸음마다 연다.
    fn seats(&self) -> crate::renderer::list_layout::SeatScope<'_> {
        crate::renderer::list_layout::SeatScope::from_measured(self.paragraphs, self.measured_tables)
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
        let mut issue2424_prof = Issue2424TypesetProfile::default();

        let layout =
            PageLayoutInfo::from_page_def_with_storage(page_def, column_def, self.dpi, storage)?;
        // [#2403] 소스분기 프로파일 — 엔진(Cell)과 state 에 한 번에 배선.
        self.profile.set(profile);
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
            false,
            skip_spacing_before_prededuct,
        );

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

        Ok(SectionTypesetJob {
            state: st,
            next_para_idx: 0,
            paragraph_count: paragraphs.len(),
            last_content_para_idx,
            hf_entries,
            page_number_pos,
            profile_enabled: false,
            profile: Default::default(),
            loop_elapsed: std::time::Duration::ZERO,
            reflow: ReflowControl::for_section(paragraphs),
            merged_note_refill: merged_note_refill::MergedNoteRefill::for_section(input),
            band: None,
            chain: None,
            endnotes: None,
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
        while job.next_para_idx < paragraphs.len() {
            if job.merged_note_refill.is_quiet()
                && (job.next_para_idx.saturating_sub(start_para) >= paragraph_budget.max(1)
                    || job.state.pages.len().saturating_sub(1).saturating_sub(start_pages)
                        >= page_budget.max(1))
            {
                break;
            }
            // [hwpx-cowork] 2026-11-28: 쪽 고리 → 단 고리 → 단 채우기 한 걸음(문단 하나) — 차례·값 그대로.
            let before = job.before_step(input);
            self.page_loop_step(job, input, storage)?;
            if let Some(before) = before {
                job.after_step(input, before);
            }
        }
        if let Some(started) = issue2424_loop_started {
            job.loop_elapsed += started.elapsed();
        }
        Ok(job.is_complete())
    }

    /// [hwpx-cowork] 2026-11-28 K1b: 쪽 고리의 한 걸음 — `column_loop_step` 이 올린 결과를 적용한다.
    ///
    fn page_loop_step<S: crate::storage::Storage>(
        &self,
        job: &mut SectionTypesetJob,
        input: &SectionTypesetInput<'_>,
        storage: &S,
    ) -> Result<(), S::Error> {
        if let Some((outcome, para_idx)) = self.column_loop_step(job, input, storage)? {
            job.apply(outcome, input.section_index, para_idx);
        }
        Ok(())
    }

    /// [hwpx-cowork] 2026-11-28 K1b: 단 고리의 한 걸음. `fill_column_step` 결과 가운데
    ///
    /// 각주 다시 재기만 `page_loop_step` 으로 올린다. 적용 내용·차례는 K1a 전과 같다.
    fn column_loop_step<S: crate::storage::Storage>(
        &self,
        job: &mut SectionTypesetJob,
        input: &SectionTypesetInput<'_>,
        storage: &S,
    ) -> Result<Option<(ColumnLoopOutcome, usize)>, S::Error> {
        match self.fill_column_step(job, input, storage)? {
            Some((outcome @ (ColumnLoopOutcome::SamePageReflow(..) | ColumnLoopOutcome::BandRefill(..)), para_idx)) => {
                job.apply(outcome, input.section_index, para_idx);
                Ok(None)
            }
            other => Ok(other),
        }
    }

    /// [hwpx-cowork] 2026-11-28: 단 채우기 들머리 대기열. 앞 문단이 단/쪽을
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
            self.step_record_queue(st);
        }
    }

    /// [hwpx-cowork] 2026-11-28: 줄 수용(`accept_line`)을 부르는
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
    ) -> Result<(), S::Error> {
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

    /// [hwpx-cowork] 2026-11-28: 되감기(`rewind`·`rebuild`)를
    /// 부르는 자리 하나. 1단계는 지금 rhwp 의 미리 보는 붙들기(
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
        // [hwpx-cowork] 2026-12-27 되돌아온 제목 묶음은 다음 단에서 시작한다(`keep_chain.rs`).
        if st.starts_in_next_column(para_idx) {
            return st.advance_column_or_new_page_with_storage(storage);
        }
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
            storage,
        )
    }

    /// [hwpx-cowork] 2026-11-28: 단 채우기(`fill_column`)의 한 걸음 = 문단 하나.
    /// `step_section_with_storage` 문단 고리 몸통을 그대로 옮겼다(결과 그대로 — 1단계). 고리의 `continue` 는 여기서
    /// 차례·값은
    /// 가르는 것은 K1b — 0x81·0x84 결과는 여기서 적용하지 않고 (결과, 문단) 으로 돌려준다.
    fn fill_column_step<S: crate::storage::Storage>(
        &self,
        job: &mut SectionTypesetJob,
        input: &SectionTypesetInput<'_>,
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
        let last_content_para_idx = job.last_content_para_idx;
        let endnote = job.endnotes.as_ref().and_then(|run| run.head(job.next_para_idx));
        let st = &mut job.state;
        // [hwpx-cowork] 2026-11-26 R4P3: 쪽이 바뀐 뒤 첫 문단 고리 머리 — 다시 조판이 되돌아갈 사본(`ReflowSnapshot`).
        if job.reflow.enabled {
            let page = st.pages.len();
            // [hwpx-cowork] 2026-12-22: 다단은 그 쪽 첫 단 맨 위(아직 놓은 글 없음)에서만 — 아니면 앞 쪽 사본에서 다시 온다.
            if (st.col_count == 1 || (st.current_column == 0 && st.current_items.is_empty()))
                && job.reflow.last.as_ref().is_none_or(|snap| snap.page != page) {
                let snapshot = ReflowSnapshot::capture(st, job.next_para_idx);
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
        // [hwpx-cowork] 2026-12-26 고친 다단 띠의 단 맞춤이 되돌아올 사본.
        let band = (!job.merged_note_refill.enabled && st.plans_band_fill(para_idx, paragraphs, styles)).then(|| {
            std::sync::Arc::new(ReflowSnapshot::capture(st, para_idx))
        });
        // [hwpx-cowork] 2026-12-27 구역 첫 띠는 단 정의를 바꾸는 자리를 거치지 않는다.
        if para_idx == 0 && band.is_some() {
            st.enter_band(0);
        }
        job.next_para_idx += 1;
        let para = &paragraphs[para_idx];
        let explicit_page_break = job.merged_note_refill.enabled
            && (matches!(para.column_type, crate::model::paragraph::ColumnBreakType::Page)
                || styles.para_styles.get(para.para_shape_id as usize).is_some_and(|style| style.page_break_before));
        let note_entry = job.merged_note_refill.needs_entry_snapshot(st, explicit_page_break)
            .then(|| std::sync::Arc::new(ReflowSnapshot::capture(st, para_idx)));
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
        if let Some(head) = endnote {
            self.open_endnote(st, input, head, para, storage)?;
            if head == super::notes::endnotes::NoteHead::First {
                st.start_endnote_area();
            }
        }
        // [hwpx-cowork] 2026-11-27 G2: 앞 문단이 단/쪽을 넘겼으면 새 단/쪽 처음에 대기열 표 조각을 먼저 놓는다.
        // [hwpx-cowork] 2026-11-28: 단 채우기 들머리 대기열 — 함수 뒤로, 차례 그대로.
        self.drain_fill_column_entry_queue(st, input);
        // [hwpx-cowork] 2026-12-25 빈 문단은 글 줄 짓기를 거치지 않고 이 쪽의 꼬리로 거둬질 수 있다. 남은 조각이 있는 떠 있는 표의 띠에 걸렸으면 먼저 그 표를 끝까지
        // 놓고 마지막 조각 아래에서 센다(밀림 2 — 공개 문서 `issue8891` 문단 873: 네 쪽에 걸친 표 뒤의 빈 줄이 한/글은 마지막 쪽 27,268, 엔진은 첫 쪽).
        if para.text.is_empty() && para.controls.is_empty() && !explicit_page_break && !para.starts_flow_zone() {
            let empty = crate::renderer::typeset::controls::paragraph_flow::TableParagraphInput {
                para_idx, para, composed: composed.get(para_idx), styles, measured_tables,
                paragraphs_all: paragraphs, composed_all: composed,
            };
            self.leave_blocked_column(st, &empty, storage)?;
        }
        // [hwpx-cowork] 2026-12-25 다음 조각이 남은 6종 표 아래에는 어떤 문단의 줄도 서지 않는다.
        if !explicit_page_break && !para.starts_flow_zone() {
            self.leave_column_of_continuing_records(st, (para_idx, paragraphs, composed), styles, measured_tables, storage)?;
        }
        st.consume_pending_table_terminal_gap(para_idx, paragraphs, styles, self.dpi);
        // [#4533 HWP3] 자리차지 밴드 비예약 판별용 — 표 경로 포함 전 문단 공통.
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
        // 한/글 2022 fl_rel e-page-tb-split-f0(첫 조각 높이 63716 = 283 + 63150 + 283 — 한/글이 나눔).
        // [hwpx-cowork] 2026-12-25 새 길로 놓을 쪽·종이 기준 표는 띠가 아니라 표 문단으로 간다(`record_place/free.rs`).
        let on_record = super::table::record_place::has_record_floats(para_idx, para, measured_tables);
        let has_table = self.paragraph_has_table(para);
        if std::env::var("RHWP_DIAG_FLOW").is_ok() {
            eprintln!("DIAG_ROUTE pi={} has_table={}", para_idx, has_table);
        }

        let Some(boundary) = self.prepare_paragraph_boundary_with_storage(
            st,
            para_idx,
            para,
            input,
            has_table,
            storage,
        )?
        else {
            return Ok(None);
        };

        // [hwpx-cowork] 2026-12-26 앞 띠의 단이 고르지 않으면 그 띠를 연 문단부터 다시 채운다.
        if let Some((fill, snapshot)) = st.take_band_refill().and_then(|fill| Some((fill, job.band.take()?))) {
            return Ok(Some((ColumnLoopOutcome::BandRefill(fill, snapshot), para_idx)));
        }
        if band.is_some() {
            job.band = band;
        }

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
        st.note_paragraph_top(para_idx); // [hwpx-cowork] 2026-12-26
        // [hwpx-cowork] 2026-11-28: 줄 수용(`accept_line`)을 부르는 자리.
        self.accept_lines_with_storage(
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

        //
        // 단 직접 마감을 생략)를 쪽 구동이 받아 그 쪽을 사본에서 다시 — 받는 쪽은 주석.
        if let Some(snapshot) = job.merged_note_refill.after_body(self, st, input, para_idx, note_marker, storage)? {
            // [hwpx-cowork] 2026-11-28: 결과를 위로 낸다 — 0x84 는 단 고리를 지나 쪽 고리(`page_loop_step`)가 받는다.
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
            storage,
        )?;
        // [hwpx-cowork] 2026-11-26: 흐름 관계 판정이 다시 조판을 냈다 — 한/글은 그 쪽을 처음부터 다시 조판한다.
        // 그 쪽의 쪽·종이 기준 보통 층 기록(판정한 개체 + 앞서 판정 0 으로 놓은 차수 0 띠)은 남겨 쪽 맨 위부터
        // 글을 막고, 나머지(글자처럼·문단 기준·글 뒤/앞)는 사본으로 되돌리며 빠져 다시 놓인다. 사본이 그 쪽 처음이면 남긴
        // 기록을 바로 넣고, 앞 쪽 사본이면 같은 길로 다시 와서 그 쪽을 열 때 넣는다(`install_reflow_kept`). 사본이 없으면
        // (판정이 사본을 확인했으므로 오지 않는다) 이 문단을 놓은 종전 길 그대로 둔다.
        if let Some(request) = st.take_reflow_request() {
            if let Some(snapshot) = job.reflow.snapshot_for(request.page) {
                // [hwpx-cowork] 2026-11-28: 결과를 위로 낸다 — 0x81 은 단 고리(`column_loop_step`) 안에서 처리.
                return Ok(Some((ColumnLoopOutcome::SamePageReflow(request, snapshot), para_idx)));
            }
        }
        // [hwpx-cowork] 2026-12-27 배분 단의 띠는 구역 끝에서 끝나도 고르게 맞춘다. 끝에 미주가 이어지면 그 단은 아직 닫히지 않았다.
        let ends_section = para_idx + 1 == paragraphs.len() && st.band_fill.is_some() && !st.may_drain_table_queue(0);
        if ends_section && !paragraphs.iter().any(|para| para.controls.iter().any(|control| matches!(control, crate::model::control::Control::Endnote(_)))) {
            let back = ReflowSnapshot::capture(st, job.next_para_idx);
            if self.close_band_with_storage(st, input, storage)? {
                if let Some((fill, snapshot)) = st.take_band_refill().and_then(|fill| Some((fill, job.band.take()?))) {
                    return Ok(Some((ColumnLoopOutcome::BandRefill(fill, snapshot), para_idx)));
                }
            }
            back.restore(st);
        }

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

    /// 다음 쪽을 기다리는 그림·개체·각주를 뒤따르는 글이 없어도 제 쪽에 놓는다. 본문 끝과 미주 끝에서 부른다(미주 문단의 개체가 쪽 밖으로 밀리면 한/글은 다음 쪽에 개체만 둔다 —
    /// 조판 회귀 A 미주 `v-offset-90000`).
    fn settle_waiting_objects_with_storage<S: crate::storage::Storage>(st: &mut TypesetState, storage: &S) -> Result<(), S::Error> {
        // source tail에 뒤따르는 본문이 없어 자연 page break가 일어나지 않은 경우에도,
        // 지연 그림과 확정 개체 프레임은 독립한 다음 physical page를 가져야 한다.
        // 일반 흐름을 되감지 않고 다음 쪽 소유가 확정된 항목을 모두 배출한다.
        if !st.deferred_next_page_square_pictures.is_empty()
            || !st.deferred_next_page_stored_frames.is_empty()
            // [hwpx-cowork] 2026-11-28: 각주 대기열 둘 = N7 `note_queue_pending`(K5o — 같은 두 읽기, 같은 차례).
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

        // [hwpx-cowork] #8842: queued images need their own pages even if the
        // body ends before it reaches those pages.
        while !st.pending_picture_pile.is_empty() {
            st.force_new_page_with_storage(storage)?;
        }
        Ok(())
    }

    /// [hwpx-cowork] 2026-12-27 미주의 문단을 본문 뒤에 이은 목록으로 보고 같은 고리로 놓는다(`notes/endnotes.rs`).
    fn flow_endnotes_with_storage<S: crate::storage::Storage>(
        &self,
        job: &mut SectionTypesetJob,
        input: &SectionTypesetInput<'_>,
        run: crate::renderer::typeset::notes::endnotes::EndnoteRun,
        storage: &S,
    ) -> Result<(), S::Error> {
        let base = input.paragraphs.len();
        let mut paragraphs = input.paragraphs.to_vec();
        paragraphs.extend_from_slice(&run.paragraphs);
        let mut composed = input.composed.to_vec();
        composed.extend(run.paragraphs.iter().map(|para| crate::renderer::composer::compose_paragraph_in_context(para, input.styles)));
        let own = self.measure_endnote_tables(&job.state, input, &paragraphs, base, storage)?;
        let mut tables = input.measured_tables.to_vec();
        tables.extend_from_slice(&own);
        job.state.begin_endnote_paragraphs(base);
        run.paragraphs.iter().for_each(|para| job.state.append_endnote_paragraph(para.clone()));
        run.sources.iter().for_each(|source| job.state.append_endnote_source(source.clone()));
        own.into_iter().for_each(|table| job.state.append_endnote_measured_table(table));
        let input = SectionTypesetInput {
            paragraphs: &paragraphs,
            composed: &composed,
            styles: input.styles,
            page_def: input.page_def,
            column_def: input.column_def,
            section_index: input.section_index,
            measured_tables: &tables,
            hide_empty_line: input.hide_empty_line,
            profile: input.profile,
            skip_spacing_before_prededuct: input.skip_spacing_before_prededuct,
            hwp3_origin_page_tolerance: input.hwp3_origin_page_tolerance,
            footnote_shape: input.footnote_shape,
            endnote_shape: input.endnote_shape,
            force_break_before: input.force_break_before,
            endnote_deferral: EndnoteDeferral::None,
        };
        // 되돌아갈 사본은 미주 안에서만 새로 둔다 — 본문은 이미 끝났다.
        job.reflow = ReflowControl::for_section(&run.paragraphs);
        (job.band, job.chain) = (None, None);
        (job.next_para_idx, job.paragraph_count) = (base, paragraphs.len());
        job.endnotes = Some(run);
        self.step_section_with_storage(job, &input, usize::MAX, usize::MAX, storage)?;
        // 미주의 표도 다음 쪽을 기다린 채 구역이 끝날 수 있다(한/글 2022 시험지 `b6_notes` 미주첫_둘: 이어진 조각이 사라졌다).
        let mut guard = 0usize;
        while job.state.may_drain_table_queue(guard) {
            guard += 1;
            job.state.advance_column_or_new_page_with_storage(storage)?;
            self.drain_fill_column_entry_queue_parts(&mut job.state, input.paragraphs, input.composed, input.styles, input.measured_tables);
        }
        Self::settle_waiting_objects_with_storage(&mut job.state, storage)?;
        job.endnotes = None;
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
        while st.may_drain_table_queue(section_end_drain_guard) {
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
        Self::fill_remaining_note_column_with_storage(st, storage)?;

        st.mark_body_exhausted();
        Self::settle_waiting_objects_with_storage(st, storage)?;
        let issue2424_endnote_started = issue2424_ts_enabled.then(std::time::Instant::now);
        let run = self.endnote_run(st, input);
        if !run.heads.is_empty() {
            self.flow_endnotes_with_storage(&mut job, input, run, storage)?;
        }
        let st = &mut job.state;
        let hf_entries = &job.hf_entries;
        let page_number_pos = &job.page_number_pos;
        let issue2424_prof = &mut job.profile;
        if let Some(started) = issue2424_endnote_started {
            issue2424_prof.endnotes = started.elapsed();
        }
        // 마지막 항목 처리
        st.finish_next_column_stored_frames_with_storage(storage)?;
        if st.has_column_content() {
            st.flush_column_always_with_storage(storage)?;
        }
        st.close_waiting_columns(storage)?; // [hwpx-cowork] 2026-12-25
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
        let waits = st.has_record_notes();
        st.finish_record_notes(storage)?; // [hwpx-cowork] 2026-12-24 새 길 표의 칸 안 각주
        // [hwpx-cowork] 2026-12-25 칸 안 각주 뒤에 서느라 남은 본문 각주(쪽마다 적어도 한 줄).
        for _ in 0..1024 {
            if !waits || !st.has_deferred_body_footnotes() {
                break;
            }
            st.next_page_with_storage(storage)?;
        }
        st.ensure_page_with_storage(storage)?;

        // [#1955] 글뒤로 표 후행 빈 문단 보류 흡수 부착 — 페이지 확정 후
        // anchor 표의 첫 fragment 가 있는 단에 소급 기록 (한글: 글뒤로 표는
        // 플로우를 소비하지 않으므로 후행 문단이 anchor 쪽에 남음).
        st.attach_pending_behind_absorptions();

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
        Ok(result)
    }
}
