//! 쪽/단의 확정·전이·초기화. 기존 실행 순서를 보존한다.
use super::data::StateView;
use super::data::{PageBandJudgement, PageBandRecord, PageBandVerdict, ReflowSnapshotPages};
use super::Revised;
use crate::renderer::typeset::{
    ColumnContent, ColumnType, PageContent, PageItem, PageLayoutInfo,
    Paragraph, TypesetState,
};
impl TypesetState {
    pub(in crate::renderer::typeset) fn new(
        layout: PageLayoutInfo,
        col_count: u16,
        section_index: usize,
        footnote_separator_overhead: f64,
        footnote_between_notes_margin: f64,
        column_type: ColumnType,
    ) -> Self {
        Self {
            data: Revised::new(StateView {
                pages: Vec::new(),
                current_items: Vec::new(),
                paragraph_fragment_content_bottoms: Default::default(),
                footnote_host_content_bottom: None,
                current_height: 0.0,
                current_start_height: 0.0,
                current_endnote_flow: false,
                current_ladder_band_tables: Vec::new(),
                current_column: 0,
                col_count,
                layout,
                section_index,
                square_band_bottom: 0.0,
                square_band_top: None,
                square_band_source_pen: None,
                current_footnote_height: 0.0,
                footnote_placement: Default::default(),
                footnote_frames: Vec::new(),
                notes_wait_below_frame: false,
                deferred_body_footnotes: Default::default(),
                column_body_notes: Default::default(),
                own_line_notes: Vec::new(),
                line_registered_notes: std::collections::HashSet::new(),
                frame_host_line_para: None,
                frame_host_line_tail: None,
                frame_host_line_flush_para: None,
                current_bottom_fixed_exclusion: 0.0,
                current_bottom_fixed_band_bottom: 0.0,
                released_bottom_fixed_exclusion: 0.0,
                defer_host_line_item_para: None,
                is_first_footnote_on_page: true,
                current_page_has_footnote_separator: false,
                footnote_separator_overhead,
                footnote_between_notes_margin,
                current_zone_y_offset: 0.0,
                current_zone_layout: None,
                visible_float_exclusions: Vec::new(),
                page_anchored_bands: Vec::new(),
                page_band_flow_starts: std::collections::HashMap::new(),
                column_generated_para_starts: Vec::new(),
                reflow_kept: Vec::new(),
                page_records: Vec::new(),
                page_band_preplaced: Vec::new(),
                page_band_queue: Vec::new(),
                reflow_request: None,
                reflow_snapshot_pages: None,
                placement_list: Default::default(),
                table_fragments: Default::default(),
                table_pieces: Default::default(),
                unwitnessed_side_wraps: std::collections::BTreeSet::new(),
                inline_placements: std::collections::HashMap::new(),
                inline_flow_plans: std::collections::HashMap::new(),
                flow_tops: Default::default(),
                computed_paragraphs: Default::default(),
                stored_paragraph_flow_ends: std::collections::HashMap::new(),
                float_pushed_line_spacings: std::collections::HashMap::new(),
                stored_column_top_spacings: std::collections::HashMap::new(),
                paragraph_float_placements: std::collections::HashMap::new(),
                inline_box_flow_bottom: 0.0,
                pending_table_terminal_gap: None,
                deferred_next_page_square_pictures: Vec::new(),
                deferred_next_page_footnotes: Vec::new(),
                page_start_square_pictures: Vec::new(),
                pending_picture_pile: Vec::new(),
                picture_pile_next: 0,
                page_start_pile_picture: None,
                deferred_next_page_stored_frames: Vec::new(),
                deferred_next_column_stored_frames: Vec::new(),
                queued_record_tables: Vec::new(),
                frames_behind: Vec::new(),
                waiting_pieces: Vec::new(),
                free_records: Vec::new(),
                saved_sides: Vec::new(),
                paragraph_top: None,
                band_fill: None,
                next_band_fill: None,
                keep_break: None,
                band_refill: None,
                owing_lines: None,
                record_notes: Vec::new(),
                record_piece_first: false,
                body_notes_below_tables: None,
                page_start_stored_frames: Vec::new(),
                fragment_queued_table_footnotes: std::collections::HashSet::new(),
                pre_emitted_host_paras: std::collections::HashSet::new(),
                pre_emitted_host_heights: std::collections::HashMap::new(),
                pre_emitted_host_content_heights: std::collections::HashMap::new(),
                profile: Default::default(),
                has_stored_line_segs: false,
                hide_empty_line: false,
                hidden_empty_lines: 0,
                hidden_line_reflow_active: false,
                hidden_empty_page_idx: (usize::MAX, 0),
                hidden_empty_paras: std::collections::HashSet::new(),
                endnotes: Vec::new(),
                endnote_paragraphs: Vec::new(),
                endnote_para_sources: Vec::new(),
                endnote_para_base: None,
                endnote_top: None,
                endnote_measured_tables: Vec::new(),
                endnote_between_notes_hu: 0,
                endnote_separator_above_hu: 0,
                endnote_separator_below_hu: 0,
                wrap_around_cs: -1,
                wrap_around_sw: -1,
                wrap_around_table_para: 0,
                wrap_around_any_seg: false,
                wrap_around_derived_band: false,
                behind_float_table_para: None,
                behind_pending_absorbs: Vec::new(),
                current_column_wrap_around_paras: Vec::new(),
                current_column_wrap_anchors: std::collections::HashMap::new(),
                current_zone_column_type: column_type,
                skip_spacing_before_prededuct: false,
                moved_para_start: None,
                body_exhausted: false,
            }),
        }
    }

    pub(in crate::renderer::typeset) fn frame_host_line_owed(&self, para_index: usize) -> bool {
        self.data.frame_host_line_para == Some(para_index)
    }

    pub(in crate::renderer::typeset) fn take_frame_host_line(&mut self, para_index: usize) -> bool {
        let owed = self.frame_host_line_owed(para_index);
        self.data.frame_host_line_para = None;
        if self.data.frame_host_line_tail.as_ref().is_some_and(|t| t.para_index == para_index) {
            self.data.frame_host_line_tail = None;
        }
        if self.data.frame_host_line_flush_para == Some(para_index) {
            self.data.frame_host_line_flush_para = None;
        }
        owed
    }

    /// [hwpx-cowork] 2026-11-30: 본문(단)이 쓸 높이에서 빼는
    /// 각주 몫 — 각주 영역 기록 `NoteArea::share_hu`(단 영역 + 쪽 영역, HU 정수) 하나를 읽는다. 예전에는 쓰는 자리마다
    /// 조판 상태의 px 값(`current_footnote_height`)을 다시 빼거나 비교했다(P63 — `available_height`·표 예산·표 들어가기 판정).
    pub(in crate::renderer::typeset) fn note_share_hu(&self) -> i32 {
        crate::renderer::typeset::notes::area::NoteArea::of(self).share_hu().max(0)
    }

    /// [`Self::note_share_hu`] 의 px(흐름 셈 끝에서 한 번 바꿈).
    pub(in crate::renderer::typeset) fn note_share_px(&self) -> f64 {
        crate::renderer::hwpunit_to_px(self.note_share_hu(), self.data.layout.dpi)
    }

    /// 각주 몫·존 오프셋·아래 고정 개체 몫을 뺀 본문 높이(0 으로 자르기 전). 표 첫 단위 경계·쪽 끝 경계가 이 값을 읽는다
    /// (예전 `table/block/prepare.rs` 두 자리가 같은 식을 다시 셌다 — K13b 에서 이 함수로).
    pub(in crate::renderer::typeset) fn note_limited_body_height(&self) -> f64 {
        let height = self.unbalanced_body_height();
        // [hwpx-cowork] 2026-12-26 다단 띠의 단을 맞추는 동안은 그 한도다.
        self.band_fill_limit().map_or(height, |limit| height.min(limit))
    }

    /// 단 맞춤의 한도를 보지 않은 본문 높이.
    fn unbalanced_body_height(&self) -> f64 {
        self.base_available_height() - self.note_share_px() - self.data.current_zone_y_offset - self.data.current_bottom_fixed_exclusion
    }

    /// [hwpx-cowork] 2026-12-27 개체가 쓸 수 있는 높이. 단을 고르게 맞추는 한도는 줄에만 걸린다 — 개체는 단의 참 아래끝까지 놓이고, 그 아래로 밀린 앵커 줄이 한도를 넘으면
    /// 줄이 가는 데로 간다(문단이 단의 첫머리가 아니면 문단째 다음 단). 한/글 2022: `band_table` 의 40,000 짜리 표는 글 한 줄 아래 첫 단에 남고 뒤 문단이 둘째 단이다. 시험지
    /// `b9_band2` BALANCED_나눔떠표·떠그림은 개체가 첫 단, 앵커 줄부터 글 네 줄이 둘째 단이다.
    pub(in crate::renderer::typeset) fn object_height(&self) -> f64 {
        self.unbalanced_body_height().max(0.0)
    }

    /// 개체의 자리. 쪽 가운데서 시작한 띠의 단은 다음 쪽보다 짧다.
    pub(in crate::renderer::typeset) fn object_room(&self, styles: &crate::renderer::style_resolver::ResolvedStyleSet) -> crate::renderer::float_placement::ObjectRoom {
        crate::renderer::float_placement::ObjectRoom {
            height: self.object_height(),
            extension: self.restricted_object_limit_extension(styles),
            next_page_is_taller: self.data.current_zone_y_offset > 0.0,
        }
    }

    /// 사용 가능한 본문 높이 (각주, 존 오프셋 차감)
    /// [hwpx-cowork] 2026-11-30 주석 K13b: 각주 몫은 `note_share_px`(기록) 하나. 예전 HWPX 각주 영역 갈래(`deferred_hwpx_note_body` —
    /// 같은 식으로 한 번 더 빼고 작은 쪽을 고름)는 같은 값이라 지움.
    pub(in crate::renderer::typeset) fn available_height(&self) -> f64 {
        let available = self.note_limited_body_height().max(0.0);
        // [#3707 진단] 가용 높이의 차감 내역과 최종 물리 경계를 함께 기록한다.
        if std::env::var("RHWP_DIAG_AVAIL").is_ok() {
            eprintln!(
                "DIAG_AVAIL base={:.1} fn_h={:.1} share_hu={} zone_y={:.1} bottom_fixed={:.1} → {:.1}",
                self.base_available_height(),
                self.data.current_footnote_height,
                self.note_share_hu(),
                self.data.current_zone_y_offset,
                self.data.current_bottom_fixed_exclusion,
                available,
            );
        }
        available
    }

    /// 기본 가용 높이 (각주/존 미차감)
    pub(in crate::renderer::typeset) fn base_available_height(&self) -> f64 {
        // 본문 점유와 레거시 미주 흐름의 추가 예산을 구분한다. 전체 문단 fit,
        // 줄 분할, 표 예약이 같은 물리 경계를 소비해야, 저장 쪽 표식이 없는
        // 변환본의 마지막 글줄을 아래 여백에 넣고 다음 본문을 당기지 않는다.
        // 미주의 기존 단 예산은 별도 흐름 계약이므로 여기서 제거하지 않는다.
        if self.data.current_endnote_flow {
            self.data.layout.available_body_height()
        } else {
            self.data.layout.physical_body_height()
        }
    }

    /// [#4090] Square 어울림 밴드 종료 — 흐름을 밴드 바닥으로 스냅한다.
    ///
    /// 한글은 어울림 개체 옆으로 글을 흘리되 **개체 바닥까지만** 흘리고 그 아래는
    /// 전폭으로 복귀한다. 밴드 안에서는 흐름이 글줄만큼만 전진하므로, 밴드를 벗어날
    /// 때(또는 쪽이 끝날 때) 개체 높이를 반영해 끌어올려야 후속 내용이 개체 안으로
    /// 들어가지 않는다.
    pub(in crate::renderer::typeset) fn close_square_band(&mut self) {
        if self.data.square_band_bottom > 0.0 {
            self.data.current_height = self.data.current_height.max(self.data.square_band_bottom);
            self.data.square_band_bottom = 0.0;
            self.data.square_band_top = None;
            self.data.square_band_source_pen = None;
        }
    }

    /// [hwpx-cowork] 2026-11-26 R6A: `nested` ≥ 1 이면 조판 부호(글상자·표) 안 n 번째 그릇 밖 쪽·종이 기준 자리차지 개체를 같은
    /// 흐름 관계 갈래로 판정한다 — 한/글은 글상자·칸 목록을 본문과 같은 고리로 다시 조판하고, 그 안의 쪽 기준
    /// 개체도 쪽 배치 목록에 끼어 판정을 받는다(한/글 2022 기록 regression-20261103 A-02f97226f28b·A-680bb8940414·
    /// A-c114688b1e62: 다시 조판 한 번, 쪽 목록에 그 개체, 본문 첫 줄 6000·7606 — `float_placement::nested_escaped_page_objects`).
    #[allow(clippy::too_many_arguments)]
    pub(in crate::renderer::typeset) fn page_band_verdict_at(
        &self,
        para_index: usize,
        para: &Paragraph,
        control_index: usize,
        nested: usize,
        anchor_flow_y: f64,
        anchor_line_bottom: Option<f64>,
    ) -> Option<PageBandJudgement> {
        self.judge_page_band(para_index, para, control_index, nested, anchor_flow_y, anchor_line_bottom, false)
    }

    /// `late` = 단 하나 쪽의 저장 줄 문단에도 0x200(개체만 다음 쪽)을 돌려준다 — 저장 줄로 그 개체가 이 쪽에 없었음을 확인하는 쪽만 켠다(`saved_lines_miss_band`).
    #[allow(clippy::too_many_arguments)]
    pub(in crate::renderer::typeset) fn judge_page_band(
        &self,
        para_index: usize,
        para: &Paragraph,
        control_index: usize,
        nested: usize,
        anchor_flow_y: f64,
        anchor_line_bottom: Option<f64>,
        late: bool,
    ) -> Option<PageBandJudgement> {
        let multi_column = self.data.col_count > 1;
        // [hwpx-cowork] 2026-12-09 held-cases: 다단의 본문 쪽 기준 자리차지 그림·도형은 저장 줄 있는 문단도 판정한다 — 한/글 2022 실측
        //
        // 세 번 → 쪽 준비(1). 단 하나 쪽의 종전 길(저장 사다리가 띠를 담음)은 그대로 둔다(잰 꼴은 다단).
        // [hwpx-cowork] 2026-12-22: 단 하나 쪽도 같다 — 앞 글 문단은 저장 vpos 가 아니라 진행 y 로 짓는다(K9d 갈래 2)이라 저장 사다리가 띠를 담아 주지
        // 않는다. 한/글 2022 regression-20261103 v-PAGE-TOP·INSIDE 재저장본(본문·다단, 그림·도형·글상자·수식): 첫 문단 6000·둘째 7980·앵커 9960·뒤
        // 11940 = 원본과 같음, 종전 둘째 1981·앵커 3961(개체와 겹침). 종이 기준(v-PAPER-*)도 같은 갈래다.
        let stored_page_object = nested == 0
            && para.controls.get(control_index).is_some_and(|control| {
                matches!(control, crate::model::control::Control::Picture(_)
                    | crate::model::control::Control::Shape(_)
                    | crate::model::control::Control::Equation(_))
                    && crate::renderer::page_placement_list::control_common(control).is_some_and(|common| {
                        !common.treat_as_char
                            && common.text_wrap == crate::model::shape::TextWrap::TopAndBottom
                            && matches!(
                                common.vert_rel_to,
                                crate::model::shape::VertRelTo::Page | crate::model::shape::VertRelTo::Paper
                            )
                    })
            });
        if (multi_column && nested != 0)
            || self.data.endnote_para_base.is_some_and(|base| para_index >= base)
            || self.reflow_kept_page_at(para_index, control_index, nested).is_some()
        {
            return None;
        }
        let control = para.controls.get(control_index)?;
        let (common, (top, bottom)) = if nested == 0 {
            (
                crate::renderer::page_placement_list::control_common(control)?,
                self.page_band_of(control)?,
            )
        } else {
            self.nested_page_band_of(control, nested)?
        };
        let dpi = self.data.layout.dpi;
        // [hwpx-cowork] 2026-11-30 K9d: 글 침범·붙들기 판정의 L·앵커 줄 아래끝·띠·본문은 한/글 에서 HU 정수다(글 침범·붙들기 판정 비교는 정수 셈). 엔진 흐름 y 는
        // HU 줄 전진을 px 로 더한 값이라 부동소수 찌꺼기가 남는다 — `px_to_hwpunit`(정확히 정수인 px 만 그 정수, 나머지는 절삭)으로 읽으면
        // 263.9999999999999px(= 19800HU)를 19799 로 읽어 경계 판정이 1HU 갈린다. 진단(K9d 계획 길, probe_objects_object-s2_reflow):
        // 문단 23 붙들기 E = 21779 + 42982 = 64761 < 본문 − 1000(64762) → 재조판 신호(한/글·n43 은 E 64762 → 앵커와 함께 다음 쪽),
        // 같은 쪽 가로 개체 흐름 y 49321.99…→49321 → 재조판 신호(49322 → 개체만 다음 쪽, 쪽 수 41). 그래서 이 판정의 읽기만 가장 가까운
        // HU 로 한다(흐름 자체는 그대로 — 그리기·다른 판정의 자리는 바꾸지 않음).
        let hu = |px: f64| (px * crate::renderer::HWPUNIT_PER_INCH / dpi).round() as i32;
        let body = hu(self.data.layout.body_area.height);
        // [hwpx-cowork] 2026-11-30 K9d: 글 침범·붙들기 판정의 L = 단 기준 y(문맥) + 단 안 흐름 y, 개체 y 도 같은 축(본문 위
        // 기준)이다. 엔진 흐름·띠는 단 상대 px 라 같은 쪽 단 정의 전환으로 아래로 내려온 영역(단 기준 y =
        // `current_zone_y_offset`)에서는 그 몫을 더해 본문 축으로 읽는다. 영역이 쪽 맨 위면 몫이 0 이라 종전 셈 그대로.
        let base = hu(self.data.current_zone_y_offset);
        let l = base + hu(anchor_flow_y);
        let (top_hu, bottom_hu) = (base + hu(top), base + hu(bottom));
        // 본문 위 여백에만 있는 종이 기준 개체도 같은 갈래다(개체 y < L) — 한/글 2022 판정 import-voff-neg-paper(차지 상자
        // −11920..−5920, 재조판 신호). 띠가 본문 밖이면 다시 조판해도 줄은 그대로다.
        // 이 쪽에 아직 놓은 글이 없으면 걸칠 글도 없다(쪽 처음 사본으로 되돌려도 같은 자리).
        let nothing_placed = self.data.current_items.is_empty() && l <= 0;
        let hold = common.prevent_page_break != 0
            && common.text_wrap == crate::model::shape::TextWrap::TopAndBottom;
        // [hwpx-cowork] 2026-11-30 K9d: 다단 — (가) 단 기준 y ≠ 0 이고 개체 y < 단 기준 y, (나) 개체 y < L 이면 판정하고, 남은 단이
        //
        // (단 종류 2)이고 단이 4개를 넘으면 늘 '마지막'. 한/글 2022 기록 probe_objects_object-s2_reflow object-r-band-newspaper·
        // balanced_newspaper·parallel(위 띠 1단 뒤 같은 쪽 2단, 왼쪽 단 앵커의 쪽 기준 그림 0..4000): 재조판 신호 셋 — 위 1단 글이 4000 아래로.
        // 마지막 단의 갈래(붙들기·3/4 문턱)와 판정 0 의 다단 자리는 실측이 없어 종전 길(개체를 놓는 자리)로 둔다.
        if multi_column {
            let last_column = self.data.current_column + 1 >= self.data.col_count
                || (self.data.current_zone_column_type == crate::model::page::ColumnType::Parallel
                    && self.data.col_count > 4);
            let judged = (base != 0 && top_hu < base) || top_hu < l;
            if nothing_placed || last_column || !judged {
                return None;
            }
        }
        let verdict = if multi_column {
            PageBandVerdict::Reflow
        } else if nothing_placed {
            PageBandVerdict::Place
        } else if hold {
            match anchor_line_bottom.map(hu) {
                Some(b) if top_hu < l || top_hu < b => {
                    let e = b + (bottom_hu - top_hu);
                    if e < body - 1000 {
                        PageBandVerdict::Reflow
                    } else {
                        PageBandVerdict::NextPageWithAnchor
                    }
                }
                _ => PageBandVerdict::Place,
            }
        } else if top_hu < l {
            if l < body - body / 4 {
                PageBandVerdict::Reflow
            } else {
                PageBandVerdict::NextPage
            }
        } else {
            PageBandVerdict::Place
        };
        Some(PageBandJudgement {
            verdict,
            record: PageBandRecord {
                page: self.data.pages.len(),
                para_index,
                control_index,
                nested,
                top,
                bottom,
                zone_offset: self.data.current_zone_y_offset,
                square: None,
                kept: Default::default(),
            },
        })
    }

    /// [hwpx-cowork] 2026-11-26 R6A: 조판 부호 안 n 번째(1부터) 그릇 밖 쪽·종이 기준 자리차지 개체와 그 띠(단 상대 px). 지금 단과
    /// 가로로 겹칠 때만.
    fn nested_page_band_of<'a>(
        &self,
        control: &'a crate::model::control::Control,
        nested: usize,
    ) -> Option<(&'a crate::model::shape::CommonObjAttr, (f64, f64))> {
        let common = *crate::renderer::float_placement::nested_escaped_page_objects(control).get(nested.checked_sub(1)?)?;
        let column = self.inline_flow_column();
        let (body, paper) = self.object_sheets();
        let (top, bottom) = crate::renderer::float_placement::nested_escaped_page_band(
            common,
            &column,
            &body,
            &paper,
            self.data.layout.dpi,
        )?;
        Some((common, (top - column.y, bottom - column.y)))
    }

    /// 쪽·종이 기준 자리차지 개체의 차지 상자 세로 띠(단 상대 px). 그림·도형은 지금 단과 가로로 겹칠 때만, 쪽 기준 띠 표
    /// (`page_band_table`)는 측정 높이로 낸 차지 상자.
    fn page_band_of(
        &self,
        control: &crate::model::control::Control,
    ) -> Option<(f64, f64)> {
        let column = self.inline_flow_column();
        let (body, paper) = self.object_sheets();
        let frame = crate::renderer::float_placement::ObjectPlacementFrame {
            container: &column,
            column: &column,
            body: &body,
            paper: &paper,
            paragraph_y: column.y,
            alignment: crate::model::style::Alignment::Left,
            dpi: self.data.layout.dpi,
            // 쪽·종이 기준 자리차지 띠만 본다(vertical_offset 의 문단 기준 갈래 밖).
            extend_vert_limit: false,
        };
        let (top, bottom) = frame.page_anchored_topbottom_band(control)?;
        Some((top - column.y, bottom - column.y))
    }

    /// [hwpx-cowork] 2026-11-26 R4P3: 다음 쪽 대기열에 쪽·종이 기준 띠를 넣는다 — 그 쪽을 열 때 첫 줄보다 먼저 띠가 된다.
    pub(in crate::renderer::typeset) fn queue_page_band(&mut self, record: PageBandRecord) {
        self.data.page_band_queue.push(record.at_page_start());
    }

    /// [hwpx-cowork] 2026-11-26 R4P3: 대기 개체 먼저 놓기 — 이 쪽 대기열 띠를 첫 줄보다 먼저 넣고 대기열에서 뺀다.
    fn install_page_band_queue(&mut self) {
        if self.data.page_band_queue.is_empty() {
            return;
        }
        let page = self.data.pages.len();
        let (now, later): (Vec<_>, Vec<_>) =
            std::mem::take(&mut self.data.page_band_queue).into_iter().partition(|r| r.page <= page);
        self.data.page_band_queue = later;
        // 다시 조판 사본은 이 띠를 넣은 뒤의 상태이거나(그 쪽 처음 사본) 앞 쪽에서 다시 대기열에 넣는 길이라(앞 쪽 사본)
        // 재조판 신호 이 남길 기록(`page_band_preplaced`)에는 넣지 않는다.
        for record in now {
            self.push_page_band(&record);
        }
    }

    /// [hwpx-cowork] 2026-11-26 R4P3: 다시 조판이 남긴 개체면 그 쪽(`pages.len()` — 1부터).
    pub(in crate::renderer::typeset) fn reflow_kept_page(&self, para_index: usize, control_index: usize) -> Option<usize> {
        self.reflow_kept_page_at(para_index, control_index, 0)
    }

    /// [hwpx-cowork] 2026-11-26 R6A: INSIDE·OUTSIDE 가로 정렬(`float_placement::effective_horz_align`)을 지금 쪽의 홀짝으로
    /// 풀게 쪽 색인을 정한다. 그리기(`layout.rs` 의 `layout_page_index_scope(page_content.page_index)`)와 같은 색인(구역 안 쪽 차례,
    /// 0 = 홀수 쪽 — 이 쪽 = `pages.len() − 1`). 종전 쪽 나눔은 색인이 없어 늘 홀수 쪽으로 풀었다 — 짝수 쪽 안쪽 정렬 그림의 배치
    /// 기록·어울림 줄 조각 배제가 왼쪽(그리기·한/글은 오른쪽: 한/글 기록 master 부분 문서 `master-cases-4` 넷째 쪽 그림 x 25520).
    pub(in crate::renderer::typeset) fn page_index_scope(&self) -> crate::renderer::float_placement::LayoutPageIndexScope {
        crate::renderer::float_placement::layout_page_index_scope(self.data.pages.len().saturating_sub(1) as u32)
    }

    /// [hwpx-cowork] 2026-11-26 R6A: `nested` ≥ 1 = 조판 부호 안 그릇 밖 쪽 기준 개체의 남긴 기록(그릇 자신은 다시 놓인다).
    pub(in crate::renderer::typeset) fn reflow_kept_page_at(
        &self,
        para_index: usize,
        control_index: usize,
        nested: usize,
    ) -> Option<usize> {
        self.data
            .reflow_kept
            .iter()
            .find(|r| r.para_index == para_index && r.control_index == control_index && r.nested == nested)
            .map(|r| r.page)
    }

    /// [hwpx-cowork] 2026-11-26 R4P3: 구역 고리가 지금 쪽을 처음부터 다시 조판할 사본을 쥐고 있는가.
    pub(in crate::renderer::typeset) fn reflow_ready(&self) -> bool {
        self.data
            .reflow_snapshot_pages
            .is_some_and(|pages| pages.covers(self.data.pages.len()))
    }

    pub(in crate::renderer::typeset) fn set_reflow_snapshot_pages(&mut self, pages: Option<ReflowSnapshotPages>) {
        if self.data.reflow_snapshot_pages != pages {
            self.data.reflow_snapshot_pages = pages;
        }
    }

    /// [hwpx-cowork] 2026-11-26 R4P3: 그대로 놓는 쪽·종이 기준 개체(차수 0)의 띠를 앵커 첫 줄보다 먼저 이 단에 넣는다(줄이 띠를
    /// 피한다). 개체를 놓는 자리(`register_page_anchored_topbottom_band`)는 이 띠를 다시 넣지 않는다.
    pub(in crate::renderer::typeset) fn preplace_page_band(&mut self, record: PageBandRecord) {
        self.push_page_band(&record);
        if !self.data.page_band_preplaced.contains(&record) {
            self.data.page_band_preplaced.push(record);
        }
    }

    ///
    pub(in crate::renderer::typeset) fn request_reflow(&mut self, record: PageBandRecord) {
        self.data.reflow_request = Some(record);
    }

    pub(in crate::renderer::typeset) fn take_reflow_request(&mut self) -> Option<PageBandRecord> {
        if self.data.reflow_request.is_none() {
            return None;
        }
        self.data.reflow_request.take()
    }

    /// [hwpx-cowork] 2026-11-26 R4P3: 되감기 자리 정리 — 다시 조판할 쪽의 기록 가운데 남길 것(쪽·종이 기준 보통 층: 이 쪽에서
    /// 그대로 놓기로 앞서 놓은 차수 0 띠와 다시 조판을 부른 개체)을 되감아도 남는 목록에 옮긴다. 글자처럼·문단 기준 본문 제한·글
    /// 뒤/앞 기록은 사본으로 되돌리며 빠진다(다시 놓음).
    pub(in crate::renderer::typeset) fn keep_for_reflow(&mut self, request: PageBandRecord) {
        let page = request.page;
        let kept: Vec<PageBandRecord> = self
            .data
            .page_band_preplaced
            .iter()
            .filter(|r| r.page == page)
            .cloned()
            .chain(std::iter::once(request))
            .collect();
        for record in kept.into_iter().map(PageBandRecord::at_page_start) {
            if self
                .reflow_kept_page_at(record.para_index, record.control_index, record.nested)
                .is_none()
            {
                self.data.reflow_kept.push(record);
            }
        }
    }

    /// [hwpx-cowork] 2026-11-26 R4P3: 지금 쪽에 남긴 기록의 띠를 첫 줄보다 먼저 넣는다(다시 돌 때 그 쪽 맨 위 줄부터 글을 막음 —
    /// 쪽 준비 뒤 첫 줄). 쪽을 열 때(`push_new_page`·`ensure_page`)와 사본으로 되돌린 직후에 부른다.
    pub(in crate::renderer::typeset) fn install_reflow_kept(&mut self) {
        if self.data.reflow_kept.is_empty() {
            return;
        }
        let page = self.data.pages.len();
        let records: Vec<PageBandRecord> = self
            .data
            .reflow_kept
            .iter()
            .filter(|r| r.page == page)
            .cloned()
            .collect();
        for record in records {
            self.push_page_band(&record);
            // [hwpx-cowork] 2026-12-09 held-cases: 다시 조판(재조판 신호)이 남긴 쪽 기준 자리차지 띠가 이 단 맨 위(아직 놓은 것 없음)의 흐름 자리를
            // 덮으면 흐름은 띠 아래에서 연다 — 앞 쪽에서 이어지는 문단의 줄도 띠에 걸리면 띠 아래로(기록과 줄 상자 겹침: 자리차지 → 줄 제안 y = 개체
            // 아래). 이어지는 줄은 문단 머리의 띠 판정을 다시 거치지 않으므로 여기서 연다. 한/글 2022 실측 fl_heur2 b9-col2-top6000·16000·
            // 30000(원본·재저장 같음, 2단): 앞 쪽 둘째 단에서 이어지는 문단 P 의 줄 6000·16000·30000 부터.
            //
            let shift = record.zone_offset - self.data.current_zone_y_offset;
            let (top, bottom) = (record.top + shift, record.bottom + shift);
            if record.square.is_none()
                && record.kept.0.is_none()
                && self.data.current_items.is_empty()
                && top <= self.data.current_height + 0.5
                && self.data.current_height + 0.5 < bottom
            {
                self.align_flow_to(bottom);
                // 그리기는 이 단 첫 항목(이어지는 문단 줄)을 같은 자리에서 연다 — 열쇠 `usize::MAX` = '단 첫 문단 항목'(layout.rs 짝).
                self.data.page_band_flow_starts.insert(usize::MAX, bottom);
            }
        }
    }

    fn push_page_band(&mut self, record: &PageBandRecord) {
        // [hwpx-cowork] 2026-12-25 새 길의 자유 표는 조각째 처음 자리에 둔다. 남은 조각은 쪽 대기열로 간다.
        if let Some(kept) = record.kept.0.clone() {
            // 그 쪽 처음 사본에 이미 들어 있으면 다시 넣지 않는다.
            if self.data.free_records.iter().all(|key| *key != kept.key) {
                self.seat_piece(&super::record_queue::SeatedPiece { late: true, ..(*kept).clone() }, true);
            }
            return;
        }
        // [hwpx-cowork] 2026-12-08 rel-square r5: 쪽·종이 기준 어울림 표의 남긴 기록은 쪽 배치 목록의 어울림 상자로(띠 아님) — 그 쪽 처음부터
        // 줄이 표 옆으로 깎인다(쪽 준비(1) → 되감기 자리 정리가 남긴 쪽·종이 기준 보통 층 기록 → 기록과 줄 상자 겹침). 한/글 2022 실측 fl_rel
        // a-page-anchor-late(앞 채움 줄 0·1980·3960 x15566 w26954)·d-2col-page-fit-right(앞 문단이 표 옆 w10094 로 두 줄).
        if let Some(square) = &record.square {
            let candidate = crate::renderer::page_placement_list::PlacementCandidate {
                para_index: record.para_index,
                control_index: record.control_index,
                wrap: match square.policy {
                    crate::renderer::layout_frame::FrameExclusionPolicy::TopBottom => crate::renderer::page_placement_list::PlacedWrap::TopAndBottom,
                    _ => crate::renderer::page_placement_list::PlacedWrap::Square,
                },
                para_flow: false,
                allow_overlap: false,
                horizontal: square.horizontal.clone(),
                vertical: square.vertical.clone(),
            };
            let _ = self.data.placement_list.insert_with_storage(
                crate::renderer::page_placement_list::PlacedObject::from_candidate(&candidate, 0, Some(square.clone())),
                &crate::storage::Unbounded,
            );
            return;
        }
        // [hwpx-cowork] 2026-11-30 K9d: 기록의 띠는 그 기록을 만든 영역 축(`zone_offset`) — 지금 영역 축으로 옮겨 넣는다.
        let shift = record.zone_offset - self.data.current_zone_y_offset;
        let record = &PageBandRecord { top: record.top + shift, bottom: record.bottom + shift, ..record.clone() };
        if record.bottom <= self.data.current_height + 0.5
            || self.data.page_anchored_bands.iter().any(|zone| {
                zone.para_index == record.para_index
                    && (zone.top - record.top).abs() < 0.01
                    && (zone.bottom - record.bottom).abs() < 0.01
            })
        {
            return;
        }
        self.data
            .page_anchored_bands
            .push(crate::renderer::typeset::VisibleFloatExclusion {
                para_index: record.para_index,
                picture_before_after_clear: None,
                computed_first_line: false,
                top: record.top,
                bottom: record.bottom,
            });
    }

    /// [hwpx-cowork] 2026-11-28 K14ⓟ: 마지막 쪽의 쪽·단 기록을 다시 싣는다(`PageRecord::of_page`). 기록 수는
    /// `pages` 와 같게 맞춘다(모자라면 그 쪽들도 싣고, 넘치면 자른다). 상태 세대(`revision`)는 올리지 않는다 — 기록은 아직
    /// 아무도 읽지 않으니 조판 기억·체크포인트가 보는 세대 차례를 바꾸지 않는다.
    pub(in crate::renderer::typeset) fn sync_page_record(&mut self) {
        let data = &mut self.data.value;
        let count = data.pages.len();
        data.page_records.truncate(count);
        if count == 0 {
            return;
        }
        let start = data.page_records.len().min(count - 1);
        data.page_records.truncate(start);
        for page in &data.pages[start..] {
            data.page_records.push(crate::renderer::typeset::skeleton::records::PageRecord::of_page(page));
        }
    }

    /// [hwpx-cowork] 2026-11-26 R4P3: 다시 조판 사본 — 닫힌 쪽은 빼고(되감아도 그대로다) 상태를 복제한다. 열린 쪽은 따로
    /// 복제해 돌려준다. 세대는 바꾸지 않는다(내용이 같은 원본은 쪽 목록을 다시 넣었다).
    pub(in crate::renderer::typeset) fn reflow_snapshot_parts(&mut self) -> (TypesetState, usize, Option<PageContent>) {
        let pages = std::mem::take(&mut self.data.value.pages);
        // [hwpx-cowork] 2026-11-28 K14ⓟ: 쪽 기록도 쪽 목록처럼 사본에서 뺀다(되돌릴 때 지금 것을 잘라 씀 — 쪽 수에 비례하는 복제 없음).
        let page_records = std::mem::take(&mut self.data.value.page_records);
        let copy = self.clone();
        self.data.value.pages = pages;
        self.data.value.page_records = page_records;
        let pages = &self.data.value.pages;
        (copy, pages.len(), pages.last().cloned())
    }

    /// [hwpx-cowork] 2026-11-26 R4P3: 사본으로 되돌린다 — 사본 뒤에 닫힌 쪽을 버리고 사본 때 열린 쪽을 되살린다. 다시 조판이
    /// 남긴 기록(`reflow_kept`)은 그대로 이어 간다. 새 세대를 받는다.
    pub(in crate::renderer::typeset) fn restore_reflow_snapshot(
        &mut self,
        snapshot: &TypesetState,
        pages_len: usize,
        open_page: Option<&PageContent>,
    ) {
        let mut pages = std::mem::take(&mut self.data.value.pages);
        let kept = std::mem::take(&mut self.data.value.reflow_kept);
        let mut page_records = std::mem::take(&mut self.data.value.page_records);
        pages.truncate(pages_len.saturating_sub(1));
        if let Some(open) = open_page {
            pages.push(open.clone());
        }
        *self = snapshot.clone();
        self.data.value.pages = pages;
        self.data.value.reflow_kept = kept;
        // [hwpx-cowork] 2026-11-28 K14ⓟ: 되살린 쪽 목록에 기록 수를 맞추고, 되살린 열린 쪽의 기록을 다시 싣는다.
        page_records.truncate(self.data.value.pages.len().saturating_sub(1));
        self.data.value.page_records = page_records;
        self.sync_page_record();
        self.data.revision = super::next_state_revision();
    }

    /// 본문 항목 외에 이 쪽에서 실제 방출할 개체·어울림도 단의 내용이다.
    /// 일반 전환과 문서 끝 확정이 같은 소유 판정을 사용한다.
    pub(in crate::renderer::typeset) fn has_column_content(&self) -> bool {
        !self.data.current_items.is_empty()
            || !self.data.current_column_wrap_around_paras.is_empty()
            || !self.data.page_start_square_pictures.is_empty()
            || self.data.page_start_pile_picture.is_some()
            || !self.data.page_start_stored_frames.is_empty()
    }

    /// [hwpx-cowork] 2026-11-28 K4: 단 마감(`close_column`, 단 사용 높이
    /// 발행). 1단계는 지금 rhwp 의 `flush_column_with_storage` 를 그대로 부르는 어댑터 — 차례·값 그대로. 이 파일 안
    /// 단·쪽 넘김 세 자리만 이 함수를 거친다(다른 파일의 부르는 자리는 이 커밋 범위 밖).
    pub(in crate::renderer::typeset) fn close_column_with_storage<S: crate::storage::Storage>(
        &mut self,
        storage: &S,
    ) -> Result<(), S::Error> {
        self.flush_column_with_storage(storage)
    }

    /// [hwpx-cowork] 2026-12-27 지금 단이 든 띠의 배치. 띠가 쪽 가운데에서 시작하면 단 영역을 그 자리로 내려 적는다 — 그리기는 이 영역에 그린다.
    fn placed_zone_layout<S: crate::storage::Storage>(&self, storage: &S) -> Result<Option<crate::renderer::page_layout::PageLayoutInfo>, S::Error> {
        let origin = self.data.current_zone_y_offset;
        let mut zone = crate::storage::try_clone(&self.data.current_zone_layout, storage)?;
        if origin > 0.0 {
            let mut layout = zone.take().unwrap_or_else(|| self.data.layout.clone());
            for area in &mut layout.column_areas {
                area.y = layout.body_area.y + origin;
                area.height = (layout.body_area.height - origin).max(0.0);
            }
            zone = Some(layout);
        }
        Ok(zone)
    }

    pub(in crate::renderer::typeset) fn flush_column_with_storage<S: crate::storage::Storage>(
        &mut self,
        storage: &S,
    ) -> Result<(), S::Error> {
        // [#4090] 쪽이 끝나면 어울림 밴드도 끝난다 — 개체 높이를 used 에 반영한다.
        self.close_square_band();
        self.data.inline_box_flow_bottom = 0.0;
        self.show_late_pieces(None); // [hwpx-cowork] 2026-12-25
        if !self.has_column_content() {
            return Ok(());
        }
        let items = self.take_current_page_items_with_storage(storage)?;
        let placement_records = self.column_placement_records(&items);
        self.data.table_fragments.clear();
        self.data.table_pieces.clear();
        let nested_page_owners = self.column_nested_page_owners(&items);
        let col_content = ColumnContent {
            flow_tops: std::mem::take(&mut self.data.flow_tops),
            computed_paragraphs: std::mem::take(&mut self.data.computed_paragraphs),
            column_index: self.data.current_column,
            start_height: self.data.current_start_height,
            endnote_flow: self.data.current_endnote_flow,
            items,
            placement_records,
            nested_page_owners,
            zone_layout: self.placed_zone_layout(storage)?,
            zone_y_offset: self.data.current_zone_y_offset,
            wrap_around_paras: std::mem::take(&mut self.data.current_column_wrap_around_paras),
            used_height: self.data.current_height,
            wrap_anchors: std::mem::take(&mut self.data.current_column_wrap_anchors),
            inline_placements: std::mem::take(&mut self.data.inline_placements),
            inline_flow_plans: std::mem::take(&mut self.data.inline_flow_plans),
            stored_paragraph_flow_ends: std::mem::take(&mut self.data.stored_paragraph_flow_ends),
            stored_column_top_spacings: std::mem::take(&mut self.data.stored_column_top_spacings),
            paragraph_float_placements: std::mem::take(&mut self.data.paragraph_float_placements),
            float_pushed_line_spacings: std::mem::take(&mut self.data.float_pushed_line_spacings),
            page_band_flow_starts: std::mem::take(&mut self.data.page_band_flow_starts),
        };
        if let Some(page) = self.data.pages.last_mut() {
            storage.push(&mut page.column_contents, col_content)?;
        } else {
            let columns = storage.collect([col_content])?;
            let page = self.new_page_content_with_storage(columns, storage)?;
            storage.push(&mut self.data.pages, page)?;
        }
        // [hwpx-cowork] 2026-11-28 K14ⓟ: 단 마감 — 이 쪽의 쪽·단 기록(단 사용 높이)을 싣는다(읽는 곳 없음).
        self.sync_page_record();
        // [#5699 H1] 이번 단에서 발동한 사다리-미계상 표를 소속 쪽에 기록.
        if !self.data.current_ladder_band_tables.is_empty() {
            let data = &mut *self.data;
            if let Some(page) = data.pages.last_mut() {
                storage.reserve(
                    &mut page.ladder_band_tables,
                    data.current_ladder_band_tables.len(),
                )?;
                page.ladder_band_tables
                    .append(&mut data.current_ladder_band_tables);
            } else {
                self.data.current_ladder_band_tables.clear();
            }
        }
        // [#2279] flow 과소 누계도 단 단위 — 리셋.
        // [compat 2024] hangul2024_reclaimed 는 여기서 리셋하지 않는다 —
        // flush_column 은 Square 밴드 마감 등 쪽/단 전환 없이도 불리므로,
        // 리셋은 실제 전환 지점(advance_column_or_new_page/reset_for_new_page)에서.
        Ok(())
    }

    pub(in crate::renderer::typeset) fn take_current_page_items_with_storage<
        S: crate::storage::Storage,
    >(
        &mut self,
        storage: &S,
    ) -> Result<Vec<PageItem>, S::Error> {
        let mut items = storage.collect(
            self.data.page_start_pile_picture.take().into_iter().map(|(para_index, control_index)| {
                PageItem::Shape { para_index, control_index }
            }),
        )?;
        storage.extend(
            &mut items,
            std::mem::take(&mut self.data.page_start_square_pictures)
                .into_iter()
                .map(|deferred| PageItem::Shape {
                    para_index: deferred.para_index,
                    control_index: deferred.control_index,
                }),
        )?;
        storage.extend(
            &mut items,
            std::mem::take(&mut self.data.page_start_stored_frames)
                .into_iter()
                .map(|deferred| match deferred.kind {
                    crate::renderer::typeset::DeferredStoredFrameKind::Picture
                    | crate::renderer::typeset::DeferredStoredFrameKind::AbsoluteShape => {
                        PageItem::Shape {
                            para_index: deferred.para_index,
                            control_index: deferred.control_index,
                        }
                    }
                    crate::renderer::typeset::DeferredStoredFrameKind::Table => PageItem::Table {
                        para_index: deferred.para_index,
                        control_index: deferred.control_index,
                    },
                }),
        )?;
        storage.reserve(&mut items, self.data.current_items.len())?;
        items.append(&mut self.data.current_items);
        Ok(items)
    }

    /// [hwpx-cowork] 2026-11-26 R5A: 이 단에 놓인 개체의 배치 기록(개체 자리 기록 — 쪽 배치 목록의 항목)을 단 내용에
    /// 싣는다. 그리기는 이 기록을 읽는다(다시 계산한 자리가 기록과 다르면 기록 — `page_placement_list::record_check`).
    /// 목록에 든 개체만(지금은 쪽 나눔이 목록에 끼우는 그림·도형·쪽 기준 어울림 표 — 대응표.
    ///
    /// 남긴 기록)이 있는 것 — (문단, 조판 부호, 그릇 안 번호, 이 쪽의 기록인가). 나뉜 칸 그리기가 '앵커 문단 첫 줄을 가진 조각' 대신 기록의
    ///
    fn column_nested_page_owners(&self, items: &[PageItem]) -> Vec<(usize, usize, usize, bool)> {
        let page = self.data.pages.len();
        let mut out: Vec<(usize, usize, usize, bool)> = Vec::new();
        for r in self.data.reflow_kept.iter().chain(self.data.page_band_preplaced.iter()) {
            if r.nested == 0
                || out.iter().any(|&(p, c, n, _)| (p, c, n) == (r.para_index, r.control_index, r.nested))
                || !items.iter().any(|item| match item {
                    PageItem::Table { para_index, control_index }
                    | PageItem::PartialTable { para_index, control_index, .. } => {
                        (*para_index, *control_index) == (r.para_index, r.control_index)
                    }
                    // [hwpx-cowork] 2026-12-27 줄 고리가 문단째 놓은 글자처럼 표에는 제 항목이 없다.
                    PageItem::FullParagraph { para_index } | PageItem::PartialParagraph { para_index, .. } => *para_index == r.para_index,
                    _ => false,
                })
            {
                continue;
            }
            out.push((r.para_index, r.control_index, r.nested, r.page == page));
        }
        out
    }

    /// [hwpx-cowork] 2026-12-23 새 구조로 짠 표 조각 하나를 이 단에 남긴다. 단을 닫기 전에 불러야 그 단의 기록이 된다.
    #[allow(dead_code)] // 표를 새 길로 놓는 자리가 생기면 뗀다
    pub(in crate::renderer::typeset) fn record_piece(
        &mut self,
        key: (usize, usize),
        piece: std::sync::Arc<crate::renderer::pagination::PlacedPiece>,
    ) {
        self.data.table_pieces.insert(key, piece);
    }

    fn column_placement_records(
        &self,
        items: &[PageItem],
    ) -> std::collections::HashMap<(usize, usize), crate::renderer::pagination::PlacementRecord> {
        let in_column = |pi: usize, ci: usize| {
            items.iter().any(|item| match item {
                PageItem::Shape { para_index, control_index }
                | PageItem::Table { para_index, control_index }
                | PageItem::PartialTable { para_index, control_index, .. } => {
                    *para_index == pi && *control_index == ci
                }
                _ => false,
            })
        };
        let mut records: std::collections::HashMap<_, _> = self
            .data
            .placement_list
            .entries()
            .iter()
            .filter(|entry| in_column(entry.para_index, entry.control_index))
            .map(|entry| ((entry.para_index, entry.control_index), entry.record()))
            .collect();
        // [hwpx-cowork] 2026-11-26 R7A: 표 조각 기록(표 배치 기록)을 그 표 항목의 기록에 싣는다 — 쪽 배치 목록의 차지 상자가 없는
        // 표(이어 놓기 길)는 조각 기록만 있는 기록(`has_box == false`)이 된다.
        for item in items {
            let (PageItem::Table { para_index, control_index }
            | PageItem::PartialTable { para_index, control_index, .. }
            | PageItem::Shape { para_index, control_index }) = item
            else {
                continue;
            };
            let key = (*para_index, *control_index);
            let fragment = self.data.table_fragments.get(&key).cloned();
            // [hwpx-cowork] 2026-12-23 새 길로 놓은 표는 옛 조각 기록 대신 새 조각이 실린다.
            let piece = self.data.table_pieces.get(&key).cloned();
            if fragment.is_none() && piece.is_none() {
                continue;
            }
            let record = records.entry(key).or_insert_with(|| {
                crate::renderer::pagination::PlacementRecord {
                    horizontal: 0..0,
                    vertical: 0..0,
                    layer: 0,
                    z_order: 0,
                    seq: 0,
                    has_box: false,
                    fragment: None,
                    piece: None,
                }
            });
            if fragment.is_some() {
                record.fragment = fragment;
            }
            record.piece = piece;
        }
        records
    }

    pub(in crate::renderer::typeset) fn flush_column_always_with_storage<
        S: crate::storage::Storage,
    >(
        &mut self,
        storage: &S,
    ) -> Result<(), S::Error> {
        self.data.inline_box_flow_bottom = 0.0;
        let items = self.take_current_page_items_with_storage(storage)?;
        let placement_records = self.column_placement_records(&items);
        self.data.table_fragments.clear();
        self.data.table_pieces.clear();
        let nested_page_owners = self.column_nested_page_owners(&items);
        let col_content = ColumnContent {
            flow_tops: std::mem::take(&mut self.data.flow_tops),
            computed_paragraphs: std::mem::take(&mut self.data.computed_paragraphs),
            column_index: self.data.current_column,
            start_height: self.data.current_start_height,
            endnote_flow: self.data.current_endnote_flow,
            items,
            placement_records,
            nested_page_owners,
            zone_layout: self.placed_zone_layout(storage)?,
            zone_y_offset: self.data.current_zone_y_offset,
            wrap_around_paras: std::mem::take(&mut self.data.current_column_wrap_around_paras),
            used_height: self.data.current_height,
            wrap_anchors: std::mem::take(&mut self.data.current_column_wrap_anchors),
            inline_placements: std::mem::take(&mut self.data.inline_placements),
            inline_flow_plans: std::mem::take(&mut self.data.inline_flow_plans),
            stored_paragraph_flow_ends: std::mem::take(&mut self.data.stored_paragraph_flow_ends),
            stored_column_top_spacings: std::mem::take(&mut self.data.stored_column_top_spacings),
            paragraph_float_placements: std::mem::take(&mut self.data.paragraph_float_placements),
            float_pushed_line_spacings: std::mem::take(&mut self.data.float_pushed_line_spacings),
            page_band_flow_starts: std::mem::take(&mut self.data.page_band_flow_starts),
        };
        if let Some(page) = self.data.pages.last_mut() {
            storage.push(&mut page.column_contents, col_content)?;
        } else {
            let columns = storage.collect([col_content])?;
            let page = self.new_page_content_with_storage(columns, storage)?;
            storage.push(&mut self.data.pages, page)?;
        }
        // [hwpx-cowork] 2026-11-28 K14ⓟ: 단 마감 — 이 쪽의 쪽·단 기록(단 사용 높이)을 싣는다(읽는 곳 없음).
        self.sync_page_record();
        // [#5699 H1] 이번 단에서 발동한 사다리-미계상 표를 소속 쪽에 기록.
        if !self.data.current_ladder_band_tables.is_empty() {
            let data = &mut *self.data;
            if let Some(page) = data.pages.last_mut() {
                storage.reserve(
                    &mut page.ladder_band_tables,
                    data.current_ladder_band_tables.len(),
                )?;
                page.ladder_band_tables
                    .append(&mut data.current_ladder_band_tables);
            } else {
                self.data.current_ladder_band_tables.clear();
            }
        }
        Ok(())
    }

    #[track_caller]
    pub(in crate::renderer::typeset) fn advance_column_or_new_page(&mut self) {
        match self.advance_column_or_new_page_with_storage(&crate::storage::Unbounded) {
            Ok(value) => value,
            Err(never) => match never {},
        }
    }

    #[track_caller]
    pub(in crate::renderer::typeset) fn advance_column_or_new_page_with_storage<
        S: crate::storage::Storage,
    >(
        &mut self,
        storage: &S,
    ) -> Result<(), S::Error> {
        self.advance_past_note_columns_with_storage(storage)?;
        // [hwpx-cowork] 2026-12-24 새 단은 대기열의 새 길 표부터 — 이 단에 무엇을 놓는 자리든 그 아래에서 잇는다.
        if !self.data.queued_record_tables.is_empty() {
            crate::renderer::typeset::table::record_place::drain_record_tables(self);
        }
        Ok(())
    }

    #[track_caller]
    fn advance_past_note_columns_with_storage<S: crate::storage::Storage>(&mut self, storage: &S) -> Result<(), S::Error> {
        self.advance_one_column_or_page_with_storage(storage)?;
        if !self.body_cannot_enter_note_column() {
            return Ok(());
        }
        let mut pending = self.pending_column_note_steps().unwrap_or_default();
        for _ in 0..=pending {
            self.advance_one_column_or_page_with_storage(storage)?;
            if !self.body_cannot_enter_note_column() {
                break;
            }
            let remaining = self.pending_column_note_steps().unwrap_or_default();
            if remaining >= pending {
                break;
            }
            pending = remaining;
        }
        Ok(())
    }

    /// [hwpx-cowork] 2026-12-25 나뉜 문단의 남은 줄을 놓으러 다음 단·쪽으로 간다. `notes_wait` = 앞 조각이 본문 안에서 끝났다 — 그 조각이 미룬 각주가 넘어온
    /// 개체 아래에 안 들면 남은 줄이 먼저 그 자리를 쓰고 각주는 또 다음 쪽으로 간다. 앞 조각이 본문 아래끝을 넘었으면 이미 한/글과 다른 자리라 종전대로 둔다.
    #[track_caller]
    pub(in crate::renderer::typeset) fn advance_for_rest_with_storage<S: crate::storage::Storage>(
        &mut self,
        notes_wait: bool,
        storage: &S,
    ) -> Result<(), S::Error> {
        self.data.notes_wait_below_frame = notes_wait;
        let moved = self.advance_column_or_new_page_with_storage(storage);
        self.data.notes_wait_below_frame = false;
        moved
    }

    #[track_caller]
    fn advance_one_column_or_page_with_storage<S: crate::storage::Storage>(
        &mut self,
        storage: &S,
    ) -> Result<(), S::Error> {
        if std::env::var("RHWP_FLOW_BREAK_DEBUG").is_ok() {
            eprintln!(
                "FLOW_BREAK caller={} page={} column={} height={} next_note={:?}",
                std::panic::Location::caller(),
                self.data.pages.len(),
                self.data.current_column,
                self.data.current_height,
                self.data.endnote_para_sources.last()
            );
        }
        if crate::renderer::layout_trace_log::enabled() {
            let h = self.data.current_height;
            crate::renderer::layout_trace_log::record(self.data.pages.len(), "newColumnOrPage", h, h, String::new(), std::panic::Location::caller());
        }
        // [hwpx-cowork] 2026-11-28 K4: 단 마감(`close_column`).
        self.close_column_with_storage(storage)?;
        self.data.visible_float_exclusions.clear();
        self.data.page_anchored_bands.clear();
        self.data.column_generated_para_starts.clear();
        if self.data.current_column + 1 < self.data.col_count {
            // [hwpx-cowork] 2026-11-28 K2: 단 고르기(`select_column`) 뒤 단 처음 대기열
            // (단 처음 — 1단계는 지금 rhwp 차례 그대로: 단 바꿈 직후).
            self.select_next_column();
            self.open_waiting_pieces(); // [hwpx-cowork] 2026-12-25 쪽을 열 때 이 단에 자리가 정해진 새 길 조각
            self.drain_column_start_queues_with_storage(storage)?;
        } else {
            self.next_page_with_storage(storage)?;
        }
        Ok(())
    }

    /// [hwpx-cowork] 2026-11-28 K2: 단 고르기(`select_column`). 다음 단으로 옮기고 단 흐름
    /// 상태를 단 처음 값으로 둔다. 단 상자(column_origin — 시작 x·폭)는 `page_layout.rs` 가 이미 셈했다. 몸통은 K2 전
    /// `advance_one_column_or_page_with_storage` 그대로.
    #[track_caller]
    fn select_next_column(&mut self) {
        self.data.current_column += 1;
        // [hwpx-cowork] 2026-12-22 ups093: 앞 단이 띠 아래로 내려가며 푼 하단 고정 표 배타 영역을 새 단에서 되살린다.
        let released = std::mem::take(&mut self.data.released_bottom_fixed_exclusion);
        self.data.current_bottom_fixed_exclusion =
            self.data.current_bottom_fixed_exclusion.max(released);
        self.select_footnote_frame();
        self.data.current_height = 0.0;
        self.data.current_start_height = 0.0;
        self.data.current_endnote_flow = false;
    }

    /// [hwpx-cowork] 2026-11-28 K2: 단 처음 대기열 비우기(대기 개체·각주 대기열,
    /// `fill_column` 들머리). 1단계는 지금 rhwp 차례 그대로(단 바꿈 직후, 각주 → 저장 틀 → 미룬 단 개체).
    /// 한/글 자리(단 채우기 들머리)로 옮기는 것은 3단계.
    #[track_caller]
    pub(super) fn drain_column_start_queues_with_storage<S: crate::storage::Storage>(
        &mut self,
        storage: &S,
    ) -> Result<(), S::Error> {
        // [hwpx-cowork] 2026-11-28: 각주 대기열 단 들머리(같은 함수를 부름).
        self.drain_next_column_body_notes_with_storage(storage)?;
        self.activate_next_column_stored_frames_with_storage(storage)?;
        Ok(())
    }

    pub(in crate::renderer::typeset) fn force_new_page_with_storage<S: crate::storage::Storage>(
        &mut self,
        storage: &S,
    ) -> Result<(), S::Error> {
        // [hwpx-cowork] 2026-11-28: 단 마감(`close_column`).
        self.close_column_with_storage(storage)?;
        self.next_page_with_storage(storage)?;
        Ok(())
    }

    pub(in crate::renderer::typeset) fn ensure_page_with_storage<S: crate::storage::Storage>(
        &mut self,
        storage: &S,
    ) -> Result<(), S::Error> {
        if self.data.pages.is_empty() {
            let page = self.new_page_content_with_storage(Vec::new(), storage)?;
            storage.push(&mut self.data.pages, page)?;
            // [hwpx-cowork] 2026-11-28 K14ⓟ: 첫 쪽을 열 때 쪽 기록(읽는 곳 없음).
            self.sync_page_record();
            self.install_reflow_kept();
        }
        Ok(())
    }

    /// [hwpx-cowork] 2026-11-28 K5p( `next_page` — 쪽 고리 쪽 넘김 권고 2): 쪽을 넘기는 자리 하나.
    /// 1단계는 `push_new_page_with_storage`(앞 쪽 마감 → `prepare_page`)를 그대로 부르는 감싸기. `#[track_caller]` 끼리라
    /// `newPage` 기록의 자리(부른 곳)가 그대로다.
    #[track_caller]
    pub(in crate::renderer::typeset) fn next_page_with_storage<S: crate::storage::Storage>(
        &mut self,
        storage: &S,
    ) -> Result<(), S::Error> {
        self.push_new_page_with_storage(storage)
    }

    /// 새 페이지 push + 상태 리셋
    #[track_caller]
    pub(in crate::renderer::typeset) fn push_new_page(&mut self) {
        match self.next_page_with_storage(&crate::storage::Unbounded) {
            Ok(value) => value,
            Err(never) => match never {},
        }
    }

    #[track_caller]
    pub(in crate::renderer::typeset) fn push_new_page_with_storage<S: crate::storage::Storage>(
        &mut self,
        storage: &S,
    ) -> Result<(), S::Error> {
        // [hwpx-cowork] Trace the storage-aware page transition at its actual consumer.
        if crate::renderer::layout_trace_log::enabled() {
            let h = self.data.current_height;
            crate::renderer::layout_trace_log::record(self.data.pages.len(), "newPage", h, h, String::new(), std::panic::Location::caller());
        }
        self.close_waiting_columns(storage)?; // [hwpx-cowork] 2026-12-25
        self.carry_next_column_frames_without_column();
        self.finish_next_column_stored_frames_with_storage(storage)?;
        // [hwpx-cowork] 2026-11-28: 쪽 준비(`prepare_page`). 차례·값은 전과 같다.
        self.prepare_page_with_storage(storage)
    }

    /// [hwpx-cowork] 2026-11-28 K2: 쪽 준비(`prepare_page`): 쪽 번호·머리말 늘림·
    /// 새 쪽 상자를 넣고 쪽 흐름 상태를 비운 뒤 쪽 처음 대기열을 비운다. 몸통은 K2 전 `push_new_page_with_storage` 그대로.
    #[track_caller]
    fn prepare_page_with_storage<S: crate::storage::Storage>(
        &mut self,
        storage: &S,
    ) -> Result<(), S::Error> {
        let page_number = self.data.pages.len() as u32 + 1;
        self.data.layout.apply_column_page_number(page_number);
        // [hwpx-cowork] 2026-11-25 R4B2: 쪽 준비(구역 머리말·꼬리말 늘림)가 이 쪽 홀짝의 머리말·꼬리말 늘림을 본문에 건다.
        self.data.layout.apply_header_footer_extension(page_number);
        let page = self.new_page_content_with_storage(Vec::new(), storage)?;
        storage.push(&mut self.data.pages, page)?;
        // [hwpx-cowork] 2026-11-28 K14ⓟ: 쪽 준비 — 새 쪽의 쪽 기록(읽는 곳 없음).
        self.sync_page_record();
        self.reset_for_new_page();
        self.drain_page_start_queues_with_storage(storage)
    }

    ///
    /// 지금 rhwp 차례 그대로(쪽 끝 그림 → 저장 틀 → 그림 더미 → 나눈 각주 → 겹친 표 잔여 → 미룬 각주 → 쪽 띠 대기열 →
    /// 다시 조판이 남긴 기록). 몸통은 K2 전 `push_new_page_with_storage` 꼬리 그대로.
    #[track_caller]
    pub(super) fn drain_page_start_queues_with_storage<S: crate::storage::Storage>(
        &mut self,
        storage: &S,
    ) -> Result<(), S::Error> {
        // [#3738 Stage 22] current page의 본문/각주 흐름을 먼저 확정한 뒤, tail
        // Square picture만 새 physical page의 layout item 앞에 둔다. 즉시
        // `current_items`에 넣지 않아 다음 paragraph의 height/vpos fit은 기존과
        // 같게 유지하고, flush 때만 Shape로 materialize한다.
        for deferred in std::mem::take(&mut self.data.deferred_next_page_square_pictures) {
            // typeset_wrap_around_paragraph는 next paragraph가 page break를 일으키기
            // 전에 호출된다. 따라서 이 지점에서 다음 page column에 직접 anchor를
            // 등록해야 p1356처럼 whole-narrow paragraph도 stored cs/sw를 보존한다.
            for wrap_target_para_index in &deferred.wrap_target_para_indices {
                let anchor = crate::storage::try_clone(&deferred.wrap_anchor, storage)?;
                storage.insert_map(
                    &mut self.data.current_column_wrap_anchors,
                    *wrap_target_para_index,
                    anchor,
                )?;
            }
            storage.push(&mut self.data.page_start_square_pictures, deferred)?;
        }
        // 저장 그림과 첫 본문이 같은 상단 프레임을 소비한다. 실제 출력도 이 계획을 쓴다.
        let mut carried_owner: Option<usize> = None;
        let mut carried_waits = false;
        // [hwpx-cowork] 2026-12-22 ups093b: 넘어온 자리차지 표가 여럿이면 앞 표가 차지한 자리 아래로 밀고(겹침 피하기), 다 들지 않으면
        //
        // 한 문단의 표 셋이 0·1·2쪽 맨 위(141)에 하나씩.
        let mut carried_table_end: Option<f64> = None;
        for mut deferred in std::mem::take(&mut self.data.deferred_next_page_stored_frames) {
            if matches!(deferred.kind, crate::renderer::typeset::DeferredStoredFrameKind::Table)
                && matches!(deferred.placement.flow, crate::renderer::float_placement::ParagraphFloatFlow::EmptyHost)
            {
                if carried_waits {
                    storage.push(&mut self.data.deferred_next_page_stored_frames, deferred)?;
                    continue;
                }
                if let Some(end) = carried_table_end.filter(|end| deferred.placement.table_top < *end) {
                    if end + deferred.placement.occupied_bottom > self.data.layout.body_area.height + 0.5 {
                        carried_waits = true;
                        storage.push(&mut self.data.deferred_next_page_stored_frames, deferred)?;
                        continue;
                    }
                    deferred.placement.table_top += end;
                    deferred.placement.occupied_bottom += end;
                }
                carried_table_end = Some(deferred.placement.occupied_bottom);
            }
            // [hwpx-cowork] 2026-12-22 ups093: 앞 쪽들에서 넘어온 자리차지 그림이 여럿이면 앞 그림이 쪽 맨 위를 차지하고, 그 아래에 다 들지 않는
            // 다음 그림(다른 문단)은 차례를 지켜 그다음 쪽 맨 위로 간다 — 한 쪽 맨 위에 겹쳐 놓지 않는다. 한/글 2022 줄 기록 issue8842
            // 구역 2: 문단 686·688 의 앵커는 모두 158쪽, 그림은 159쪽(높이 62678)·160쪽(63443), 159쪽 첫 글은 62678.
            // 뒤에 본문이 없으면 줄을 세우지 않고 모두 다음 쪽 맨 위에 놓는다(한/글 2022 실측: 끝이 그림 앵커로 끝나는 조각 2건 — 그림 3개가
            // 모두 2쪽 y0).
            if !self.data.body_exhausted
                && matches!(deferred.kind, crate::renderer::typeset::DeferredStoredFrameKind::Picture)
                && deferred.placement.table_top == 0.0
            {
                if carried_waits
                    || carried_owner.is_some_and(|owner| {
                        owner != deferred.para_index
                            && self.data.current_height + deferred.placement.occupied_bottom
                                > self.data.layout.body_area.height + 0.5
                    })
                {
                    carried_waits = true;
                    storage.push(&mut self.data.deferred_next_page_stored_frames, deferred)?;
                    continue;
                }
                carried_owner = Some(deferred.para_index);
            }
            let next_flow_y = match deferred.placement.flow {
                crate::renderer::float_placement::ParagraphFloatFlow::StoredPicture {
                    next_flow_y,
                }
                | crate::renderer::float_placement::ParagraphFloatFlow::StoredPictureGroup {
                    next_flow_y,
                }
                | crate::renderer::float_placement::ParagraphFloatFlow::InlineHostPicture {
                    next_flow_y,
                } => next_flow_y,
                _ => deferred.placement.occupied_bottom,
            };
            self.data.current_height = self.data.current_height.max(next_flow_y);
                storage.insert_map(
                &mut self.data.paragraph_float_placements,
                (deferred.para_index, deferred.control_index),
                deferred.placement,
            )?;
            self.seat_carried_side(&deferred);
            storage.push(&mut self.data.page_start_stored_frames, deferred)?;
        }
        // [hwpx-cowork] 앞 쪽에서 나눈 각주의 뒤 조각을 이 쪽 각주로 먼저 등록한다.
        let pile = &mut *self.data;
        pile.page_start_pile_picture = pile.pending_picture_pile.get(pile.picture_pile_next).copied();
        if pile.page_start_pile_picture.is_some() {
            pile.picture_pile_next += 1;
            if pile.picture_pile_next == pile.pending_picture_pile.len() {
                pile.pending_picture_pile.clear();
                pile.picture_pile_next = 0;
            }
        }
        // [hwpx-cowork] 2026-11-28 K5p: 주석 쪽 들머리 둘째 대기열(`deferred_next_page_footnotes` — K5o 의
        // `drain_next_page_fragments` = 이 자리에 있던 고리와 같은 글). 첫째 대기열(`drain_deferred_body_footnotes`)은 아래 제자리 —
        // 둘 사이에 다른 일(겹친 표 잔여 등)이 있어 `drain_note_queue(Page)` 한 번으로 모으면 차례가 바뀐다(3단계).
        self.drain_next_page_footnote_fragments_with_storage(storage)?;
        self.enter_page_with_record_notes(); // [hwpx-cowork] 2026-12-24 새 길 표의 칸 안 각주
        // Task #321: 새 페이지에서는 body-wide top reserve 초기화
        self.drain_deferred_body_footnotes_with_storage(storage)?;
        // [hwpx-cowork] 2026-11-26 R4P3: 다음 쪽 대기열 띠와 다시 조판이 이 쪽에 남긴 기록은 첫 줄보다 먼저(쪽 준비 때).
        self.install_page_band_queue();
        self.install_reflow_kept();
        Ok(())
    }

    pub(in crate::renderer::typeset) fn reset_for_new_page(&mut self) {
        self.data.placement_list.clear();
        self.data.free_records.clear();
        self.data.saved_sides.clear();
        if !self.data.page_band_preplaced.is_empty() {
            self.data.page_band_preplaced.clear();
        }
        self.data.unwitnessed_side_wraps.clear();
        self.data.current_column = 0;
        self.data.current_height = 0.0;
        self.data.current_start_height = 0.0;
        // [#5699 H1] 밴드 교정 바닥은 쪽 단위.
        self.data.current_endnote_flow = false;
        self.data.current_footnote_height = 0.0;
        self.data.footnote_frames.clear();
        self.data.current_bottom_fixed_exclusion = 0.0;
        self.data.current_bottom_fixed_band_bottom = 0.0;
        self.data.released_bottom_fixed_exclusion = 0.0;
        self.data.is_first_footnote_on_page = true;
        self.data.current_page_has_footnote_separator = false;
        self.data.current_zone_y_offset = 0.0;
        self.data.current_zone_layout = None;
        self.data.visible_float_exclusions.clear();
        self.data.page_anchored_bands.clear();
        self.data.column_generated_para_starts.clear();
    }

    /// 문단 시작만 쪽·종이 기준 밴드를 소비하고 확정 원점을 배치에 전달한다.
    pub(in crate::renderer::typeset) fn apply_visible_float_exclusions(
        &mut self,
        probe_height: f64,
        para_index: Option<usize>,
    ) {
        self.apply_visible_float_exclusions_absorbing(probe_height, 0.0, para_index);
    }

    /// 첫 줄 상자로 배제 띠를 짚고 같은 문단의 앞 간격은 띠 안에서 한 번 흡수한다.
    /// 쪽/종이 밴드는 별도 소유 원점을 유지하고 문단 시작에서만 적용한다.
    pub(in crate::renderer::typeset) fn apply_visible_float_exclusions_absorbing(
        &mut self,
        probe_height: f64,
        absorbed_spacing_before: f64,
        para_index: Option<usize>,
    ) {
        let page_bands = para_index.is_some() && !self.data.page_anchored_bands.is_empty();
        if self.data.visible_float_exclusions.is_empty() && !page_bands {
            return;
        }

        let use_overlap_probe = probe_height > 0.0;
        let current_height = self.data.current_height;
        self.data
            .visible_float_exclusions
            .retain(|zone| current_height < zone.bottom - 0.5);
        self.data
            .page_anchored_bands
            .retain(|zone| current_height < zone.bottom - 0.5);

        let hits = |jump_to: f64, top: f64, bottom: f64| {
            let starts_in_zone = jump_to + 0.5 >= top && jump_to < bottom;
            let overlaps_zone =
                use_overlap_probe && jump_to < top && jump_to + probe_height > top + 0.5;
            starts_in_zone || overlaps_zone
        };
        let mut jump_to = current_height;
        for zone in &self.data.visible_float_exclusions {
            // 계산 호스트의 첫 줄은 자체 앞 간격·높이 계약에서 밴드를 소비한다.
            if zone.computed_first_line {
                continue;
            }
            if hits(jump_to, zone.top, zone.bottom) {
                let target = (zone.bottom - absorbed_spacing_before.max(0.0)).max(zone.top);
                jump_to = jump_to.max(target);
            }
        }
        let mut pushed_by_page_band = false;
        if page_bands {
            for zone in &self.data.page_anchored_bands {
                if hits(jump_to, zone.top, zone.bottom) {
                    jump_to = jump_to.max(zone.bottom);
                    pushed_by_page_band = true;
                }
            }
        }

        if jump_to > current_height + 0.5 {
            self.data.current_height = jump_to;
            if let Some(para_index) = para_index.filter(|_| pushed_by_page_band) {
                self.data.page_band_flow_starts.insert(para_index, jump_to);
            }
        }
    }

    pub(in crate::renderer::typeset) fn new_page_content_with_storage<
        S: crate::storage::Storage,
    >(
        &self,
        column_contents: Vec<ColumnContent>,
        storage: &S,
    ) -> Result<PageContent, S::Error> {
        Ok(PageContent {
            page_index: self.data.pages.len() as u32,
            page_number: 0,
            page_number_restarted: false,
            page_starts_on_bump: false,
            section_index: self.data.section_index,
            layout: crate::storage::try_clone(&self.data.layout, storage)?,
            column_contents,
            active_header: None,
            active_footer: None,
            page_number_pos: None,
            page_hide: None,
            footnotes: Vec::new(),
            active_master_page: None,
            extra_master_pages: Vec::new(),
            ladder_band_tables: Vec::new(),
        })
    }
}

// [hwpx-cowork] 2026-12-23 새 구조의 표 조각이 단을 닫을 때 그 단의 기록이 되는지와, 두 길이 섞인 표를 세는지.

#[cfg(test)]
impl TypesetState {
    /// 현재 항목을 ColumnContent로 만들어 마지막 페이지에 push
    pub(in crate::renderer::typeset) fn flush_column(&mut self) {
        // [hwpx-cowork] 2026-11-28: 저장소 없는 단 마감도 `close_column`을 거친다.
        match self.close_column_with_storage(&crate::storage::Unbounded) {
            Ok(value) => value,
            Err(never) => match never {},
        }
    }

    /// 페이지 보장
    pub(in crate::renderer::typeset) fn ensure_page(&mut self) {
        match self.ensure_page_with_storage(&crate::storage::Unbounded) {
            Ok(value) => value,
            Err(never) => match never {},
        }
    }
}

#[cfg(test)]
mod record_piece_tests {
    use super::*;
    use crate::model::page::{ColumnDef, PageDef};
    use crate::renderer::list_layout::{TablePiece, TablePieceRecord};
    use crate::renderer::pagination::PlacedPiece;

    fn state() -> TypesetState {
        let layout = PageLayoutInfo::from_page_def(&PageDef::default(), &ColumnDef::default(), 96.0);
        TypesetState::new(layout, 1, 0, 0.0, 0.0, Default::default())
    }
    fn piece(more: bool) -> std::sync::Arc<PlacedPiece> {
        let record = TablePieceRecord {
            piece: TablePiece { more, ..Default::default() },
            need: None,
            col_edges: Vec::new(),
            contents: Vec::new(),
            next: None,
            header: None,
        };
        std::sync::Arc::new(PlacedPiece { frame: (0, 0), corner: (0, 0), caption: None, caption_list: None, flow_after: 0, anchor_line: None, note_floor: None, budget: None, shape: Default::default(), record })
    }
    fn item(is_continuation: bool) -> PageItem {
        PageItem::PartialTable {
            para_index: 0,
            control_index: 0,
            start_row: 0,
            end_row: 2,
            is_continuation,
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
        }
    }

    #[test]
    fn a_recorded_piece_moves_into_the_closed_column() {
        let mut st = state();
        st.ensure_page();
        st.data.current_items.push(item(false));
        st.record_piece((0, 0), piece(true));
        st.flush_column();
        assert!(st.table_pieces.is_empty());
        let columns = &st.pages.last().unwrap().column_contents;
        assert_eq!(columns.last().unwrap().placement_records[&(0, 0)].piece, Some(piece(true)));
        // 끝 행까지 담았지만 이어지는 조각은 끝이 아니다. 이어받은 마지막 조각이 놓이면 끝이다.
        st.data.current_items.push(item(true));
        st.record_piece((0, 0), piece(false));
        st.flush_column();
    }

    /// 다음 단을 기다리는 개체가 남은 단 없이 쪽 넘김을 만나면 다음 쪽 맨 위로 간다 — 단 대기열에 남기면 쪽 넘김이 저를 끝없이 되부른다.
    #[test]
    fn a_frame_waiting_for_a_column_that_does_not_exist_moves_to_the_next_page() {
        use crate::renderer::float_placement::{ParagraphFloatFlow, ParagraphFloatPlacement};
        let mut st = state();
        st.ensure_page();
        st.data.current_items.push(PageItem::FullParagraph { para_index: 0 });
        st.data.deferred_next_column_stored_frames.push(crate::renderer::typeset::DeferredStoredFrameControl {
            kind: crate::renderer::typeset::DeferredStoredFrameKind::Picture,
            para_index: 0,
            control_index: 0,
            placement: ParagraphFloatPlacement {
                flow: ParagraphFloatFlow::Exclusion,
                anchor_y: 0.0,
                stored_host_origin: None,
                stored_successor_line_origin: None,
                table_left: None,
                table_top: 0.0,
                occupied_bottom: 100.0,
            },
            following_body_para_index: None, side: None,
        });
        st.advance_column_or_new_page();
        assert_eq!(st.pages.len(), 2);
        assert!(st.deferred_next_column_stored_frames.is_empty() && st.deferred_next_page_stored_frames.is_empty());
        assert_eq!((st.page_start_stored_frames.len(), st.current_height), (1, 100.0));
    }

}
