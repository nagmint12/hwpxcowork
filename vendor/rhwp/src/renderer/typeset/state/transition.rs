//! 쪽/단의 확정·전이·초기화. 기존 실행 순서를 보존한다.
use super::data::StateView;
use super::data::{PageBandJudgement, PageBandRecord, PageBandVerdict, ReflowSnapshotPages};
use super::Revised;
use crate::renderer::typeset::{
    hwpunit_to_px, ColumnContent, ColumnType, Control, PageContent, PageItem, PageLayoutInfo,
    Paragraph, ResolvedStyleSet, TypesetState,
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
            table_start: super::TableStart::None, // [hwpx-cowork] 독립적인 새 단 상태.
            data: Revised::new(StateView {
                pages: Vec::new(),
                current_items: Vec::new(),
                saved_empty_run: None,
                paragraph_fragment_content_bottoms: Default::default(),
                footnote_host_content_bottom: None,
                current_height: 0.0,
                current_start_height: 0.0,
                stored_initial_column_band: 0.0,
                current_endnote_flow: false,
                column_had_compact_endnote_rewind: false,
                prev_body_bottom_vpos: None,
                flow_underrun: 0.0,
                hangul2024_reclaimed: 0.0,
                hangul2024_spill_para: None,
                stored_ladder_spacing_omitted: false,
                omit_fresh_recalc_doc: false,
                ladder_band_floor: 0.0,
                block_table_growth_page: None,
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
                deferred_body_footnotes: Default::default(),
                column_body_notes: Default::default(),
                own_line_notes: Vec::new(),
                line_registered_notes: std::collections::HashSet::new(),
                current_footnote_body_bottom_reserved: false,
                deferred_hwpx_note_body: false,
                frame_host_line_para: None,
                frame_host_line_tail: None,
                queue_host_tail: None,
                frame_host_table_band_top: None,
                frame_host_line_flush_para: None,
                current_bottom_fixed_exclusion: 0.0,
                bottom_fixed_consumed_flow: 0.0,
                current_bottom_fixed_band_bottom: 0.0,
                released_bottom_fixed_exclusion: 0.0,
                page_has_page_abs_top_table: false,
                defer_host_line_item_para: None,
                is_first_footnote_on_page: true,
                current_page_has_footnote_separator: false,
                footnote_separator_overhead,
                footnote_between_notes_margin,
                current_zone_y_offset: 0.0,
                current_zone_layout: None,
                on_first_multicolumn_page: false,
                pending_body_wide_top_reserve: 0.0,
                visible_float_exclusions: Vec::new(),
                page_anchored_bands: Vec::new(),
                page_band_flow_starts: std::collections::HashMap::new(),
                column_generated_para_starts: Vec::new(),
                reflow_kept: Vec::new(),
                page_records: Vec::new(),
                page_band_preplaced: Vec::new(),
                page_band_queue: Vec::new(),
                band_table_place_pages: Vec::new(),
                reflow_request: None,
                reflow_snapshot_pages: None,
                placement_list: Default::default(),
                table_fragments: Default::default(),
                table_pieces: Default::default(),
                table_fragment_counts: Default::default(),
                unwitnessed_side_wraps: std::collections::BTreeSet::new(),
                inline_placements: std::collections::HashMap::new(),
                inline_flow_plans: std::collections::HashMap::new(),
                paragraph_origins: Default::default(),
                computed_paragraphs: Default::default(),
                pending_paragraph_origins: Vec::new(),
                stored_paragraph_flow_ends: std::collections::HashMap::new(),
                host_compositions: std::collections::HashMap::new(),
                stored_column_top_spacings: std::collections::HashMap::new(),
                paragraph_float_placements: std::collections::HashMap::new(),
                float_pushed_line_spacings: std::collections::HashMap::new(),
                inline_box_flow_bottom: 0.0,
                deferred_table_controls: Vec::new(),
                deferred_column_shapes: Vec::new(),
                deferred_table_successor_start: None,
                pending_table_terminal_gap: None,
                deferred_next_page_square_pictures: Vec::new(),
                deferred_next_page_footnotes: Vec::new(),
                page_start_square_pictures: Vec::new(),
                pending_picture_pile: Vec::new(),
                picture_pile_next: 0,
                page_start_pile_picture: None,
                deferred_next_page_stored_frames: Vec::new(),
                stored_reset_note_fragments: Vec::new(),
                deferred_next_column_stored_frames: Vec::new(),
                queued_table_continuations: Vec::new(),
                deferred_source_frame_body_pages: std::collections::HashMap::new(),
                page_start_stored_frames: Vec::new(),
                fragment_queued_table_footnotes: std::collections::HashSet::new(),
                reset_vpos_after_queued_table_footnote_page: false,
                prefilled_paras: std::collections::HashSet::new(),
                prefilled_line_prefixes: std::collections::HashMap::new(),
                pre_emitted_host_paras: std::collections::HashSet::new(),
                pre_emitted_host_heights: std::collections::HashMap::new(),
                pre_emitted_host_content_heights: std::collections::HashMap::new(),
                skip_safety_margin_once: false,
                tail_saved_bounds_once: None,
                strict_plain_text_fit_after_empty_host_float_once: false,
                profile: Default::default(),
                has_stored_line_segs: false,
                hide_empty_line: false,
                hidden_empty_lines: 0,
                hidden_line_reflow_active: false,
                hidden_empty_page_idx: usize::MAX,
                hidden_empty_paras: std::collections::HashSet::new(),
                page_tail_spilled_floats: std::collections::HashSet::new(),
                endnotes: Vec::new(),
                endnote_paragraphs: Vec::new(),
                reissued_endnote_rows: std::collections::HashMap::new(),
                endnote_para_sources: Vec::new(),
                endnote_para_base: None,
                endnote_measured_tables: Vec::new(),
                endnote_between_notes_hu: 0,
                endnote_separator_above_hu: 0,
                endnote_separator_below_hu: 0,
                wrap_around_cs: -1,
                wrap_around_sw: -1,
                wrap_around_table_para: 0,
                wrap_around_any_seg: false,
                wrap_around_derived_band: false,
                wrap_around_stored_flow: false,
                stored_flow_wrap_host: None,
                behind_float_table_para: None,
                next_para_first_stored_vpos: None,
                next_para_lane_probe: None,
                next_para_is_empty_float_table_anchor: false,
                next_para_is_plain_text: false,
                behind_pending_absorbs: Vec::new(),
                overlay_shape_shortcut_para: None,
                pending_overlay_continuations: Vec::new(),
                current_column_overlay_continuations: Vec::new(),
                current_column_overlay_cuts: Vec::new(),
                current_column_wrap_around_paras: Vec::new(),
                current_column_wrap_anchors: std::collections::HashMap::new(),
                current_zone_column_type: column_type,
                current_zone_design_spacing_px: 0.0,
                current_zone_plain_text: false,
                vpos_page_base: None,
                stored_paragraph_boundary_carry: None,
                vpos_lazy_base: None,
                vpos_stored_column_origin: None,
                vpos_page_base_stored: false,
                vpos_ladder_dirty: false,
                vpos_compacted_stored_delta: 0.0,
                vpos_snapped_flow_start: None,
                vpos_snap_pre_flow: None,
                rejected_stored_forward_origin: None,
                vpos_prev_layout_para: None,
                vpos_prev_partial_table: false,
                vpos_col_anchor: 0.0,
                skip_spacing_before_prededuct: false,
                vpos_prev_trimmed_sb_px: 0.0,
                vpos_prev_flow_trim_px: 0.0,
                vpos_pending_flow_trim_px: 0.0,
                moved_para_start: None,
                body_exhausted: false,
                vpos_snap_witnessed_para: None,
            }),
        }
    }

    /// [#2424] page-flow state를 continuation context로 이동할 때 잠시 남겨둘 빈 자리.
    /// context drain 직후 원래 state로 교체되며 placeholder 자체는 조판에 사용되지 않는다.
    pub(in crate::renderer::typeset) fn transfer_placeholder(&self) -> Self {
        Self::new(
            self.data.layout.clone(),
            self.data.col_count,
            self.data.section_index,
            self.data.footnote_separator_overhead,
            self.data.footnote_between_notes_margin,
            self.data.current_zone_column_type,
        )
    }

    /// [Task #1027 Stage D] 컬럼 경계에서 vpos 스냅 상태 초기화.
    /// 렌더러 build_single_column 진입 정합: page/lazy base·prev 초기화,
    /// anchor 를 현 current_height(컬럼 시작값)로 설정.
    pub(in crate::renderer::typeset) fn reset_vpos_cursor(&mut self) {
        self.data.stored_paragraph_boundary_carry = None;
        self.data.vpos_prev_trimmed_sb_px = 0.0;
        self.data.vpos_prev_flow_trim_px = 0.0;
        self.data.vpos_pending_flow_trim_px = 0.0;
        self.data.vpos_snap_witnessed_para = None;
        self.data.vpos_page_base = None;
        self.data.vpos_lazy_base = None;
        self.data.vpos_stored_column_origin = None;
        self.data.vpos_page_base_stored = false;
        self.data.vpos_ladder_dirty = false;
        self.data.vpos_compacted_stored_delta = 0.0;
        self.data.rejected_stored_forward_origin = None;
        self.data.vpos_prev_layout_para = None;
        self.data.vpos_prev_partial_table = false;
        self.data.vpos_col_anchor = self.data.current_height;
    }

    /// [hwpx-cowork] 2026-11-30 표 조각 K9e (B): 표 끝 조각이 이 문단의 host 줄을 틀 길에 맡겼는가(문단 개체 고리 끝에서 소비 — `take_frame_host_line`).
    pub(in crate::renderer::typeset) fn set_frame_host_line_owed(&mut self, para_index: usize, owed: bool) {
        if owed {
            self.data.frame_host_line_para = Some(para_index);
        } else if self.data.frame_host_line_para == Some(para_index) {
            self.data.frame_host_line_para = None;
            if self.data.frame_host_line_tail.as_ref().is_some_and(|t| t.para_index == para_index) {
                self.data.frame_host_line_tail = None;
            }
            if self.data.frame_host_line_flush_para == Some(para_index) {
                self.data.frame_host_line_flush_para = None;
            }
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
        if self.data.frame_host_table_band_top.is_some_and(|(p, _, _)| p == para_index) {
            self.data.frame_host_table_band_top = None;
        }
        if self.data.frame_host_line_flush_para == Some(para_index) {
            self.data.frame_host_line_flush_para = None;
        }
        owed
    }

    /// [hwpx-cowork] 2026-12-07: host 줄을 다음 쪽 맨 위로 간 통째 표 상자 바로 아래에 잇는다(`frame_host_line_flush_para`).
    pub(in crate::renderer::typeset) fn set_frame_host_line_flush(&mut self, para_index: usize) {
        self.data.frame_host_line_flush_para = Some(para_index);
    }

    pub(in crate::renderer::typeset) fn take_frame_host_line_flush(&mut self, para_index: usize) -> bool {
        if self.data.frame_host_line_flush_para == Some(para_index) {
            self.data.frame_host_line_flush_para = None;
            true
        } else {
            false
        }
    }

    pub(in crate::renderer::typeset) fn set_frame_host_line_tail(
        &mut self,
        tail: super::data::FrameHostLineTail,
    ) {
        self.data.frame_host_line_tail = Some(tail);
    }

    /// [hwpx-cowork] 2026-12-08: 공통 대기열 표 뒤 host 줄 꼬리(`queue_host_tail`)를 맡기고 꺼낸다.
    pub(in crate::renderer::typeset) fn set_queue_host_tail(
        &mut self,
        para_index: usize,
        tail: crate::renderer::typeset::paragraph::metrics::FormattedHostTail,
    ) {
        self.data.queue_host_tail = Some((para_index, tail));
    }

    pub(in crate::renderer::typeset) fn take_queue_host_tail(
        &mut self,
        para_index: usize,
    ) -> Option<crate::renderer::typeset::paragraph::metrics::FormattedHostTail> {
        if self.data.queue_host_tail.as_ref().is_some_and(|(p, _)| *p == para_index) {
            self.data.queue_host_tail.take().map(|(_, tail)| tail)
        } else {
            None
        }
    }

    /// [hwpx-cowork] 2026-12-08: 꼬리 계획이 남은 문단의 머리 줄 끝 번호(`start_row` — 표 위에 확정한 `[0, start_row)`).
    pub(in crate::renderer::typeset) fn frame_host_line_tail_start(&self, para_index: usize) -> Option<usize> {
        self.data.frame_host_line_tail.as_ref().filter(|t| t.para_index == para_index).map(|t| t.start_row)
    }

    pub(in crate::renderer::typeset) fn has_frame_host_line_tail(&self, para_index: usize) -> bool {
        self.data.frame_host_line_tail.as_ref().is_some_and(|t| t.para_index == para_index)
    }

    pub(in crate::renderer::typeset) fn take_frame_host_line_tail(
        &mut self,
        para_index: usize,
    ) -> Option<super::data::FrameHostLineTail> {
        if self.has_frame_host_line_tail(para_index) {
            self.data.frame_host_line_tail.take()
        } else {
            None
        }
    }

    /// [hwpx-cowork] 2026-12-08: 표 첫 조각이 서면 그 문단의 머리 줄 각주를 꺼낸다(`FrameHostLineTail::head_notes` — 꼬리 계획은 남긴다).
    pub(in crate::renderer::typeset) fn take_frame_host_head_notes(&mut self, para_index: usize) -> Vec<usize> {
        match self.data.frame_host_line_tail.as_mut() {
            Some(tail) if tail.para_index == para_index => std::mem::take(&mut tail.head_notes),
            _ => Vec::new(),
        }
    }

    pub(in crate::renderer::typeset) fn set_frame_host_table_band_top(
        &mut self,
        para_index: usize,
        control_index: usize,
        band_top_px: f64,
    ) {
        self.data.frame_host_table_band_top = Some((para_index, control_index, band_top_px));
    }

    pub(in crate::renderer::typeset) fn take_frame_host_table_band_top(
        &mut self,
        para_index: usize,
        control_index: usize,
    ) -> Option<f64> {
        match self.data.frame_host_table_band_top {
            Some((p, c, top)) if p == para_index && c == control_index => {
                self.data.frame_host_table_band_top = None;
                Some(top)
            }
            _ => None,
        }
    }

    /// [hwpx-cowork] 2026-11-30 주석 K13b(골격 2단계 ⓒ — K13b 행): 본문(단)이 쓸 높이에서 빼는
    /// 각주 몫 — 각주 영역 기록 `NoteArea::share_hu`(각주 몫 = 단 영역 + 쪽 영역, HU 정수) 하나를 읽는다. 예전에는 쓰는 자리마다
    /// 조판 상태의 px 값(`current_footnote_height`)을 다시 빼거나 비교했다( — `available_height`·표 예산·표 들어가기 판정).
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
        self.base_available_height()
            - self.note_share_px()
            - self.data.current_zone_y_offset
            - self.data.current_bottom_fixed_exclusion
    }

    /// [hwpx-cowork] 2026-12-08 첫 줄 한/글 차례 — 개체(표) 자리·나눔 예산이 보는 이 쪽 본문 각주 몫(px).
    /// 개체 크기·자리는 문단 기준 본문 제한 1(fW=1) 개체만 들어감을 재고 본문 제한 0 개체는 재지 않는다 — 그래서 이 쪽에 이미 잡힌
    /// 본문 각주 영역은 fW=0 문단 기준 자리차지 표의 예산에 들지 않는다(0). 그 밖의 개체는 `note_share_px` 그대로.
    /// 한/글 2022 실측(fl_note n1·n3 · fl_geom g10): 앞 문단 6줄 각주 뒤 — fW=0 나뉘는 표 첫 조각 61454 HU(본문 바닥 65520 까지, 각주 영역과
    /// 겹침) ↔ fW=1 50000 HU(각주 위). 들어가는 표 4000 이 각주 영역에 걸리면 fW=0 은 통째(4000), fW=1 은 각주 경계에서 나뉨(3497).
    /// 표 뒤 host 줄은 개체가 아니므로 각주 몫을 그대로 뺀다(line-f0 둘째 줄 = 다음 쪽 vpos 0) — 이 값은 표의 행 예산에만 쓴다.
    /// [#8105] 의 '쪽 끝 경계 = 이미 놓인 각주 위'(1130000 50쪽 pi=532)는 fW=1 표(공통 속성 bit13 = 1)의 실측이라 그대로다.
    pub(in crate::renderer::typeset) fn object_note_share_px(
        &self,
        common: &crate::model::shape::CommonObjAttr,
    ) -> f64 {
        if crate::renderer::float_placement::is_para_topbottom_float(common) && !common.flow_with_text {
            0.0
        } else {
            self.note_share_px()
        }
    }

    /// [`Self::note_limited_body_height`] 의 개체 예산 판 — 각주 몫은 [`Self::object_note_share_px`].
    pub(in crate::renderer::typeset) fn object_note_limited_body_height(
        &self,
        common: &crate::model::shape::CommonObjAttr,
    ) -> f64 {
        self.base_available_height()
            - self.object_note_share_px(common)
            - self.data.current_zone_y_offset
            - self.data.current_bottom_fixed_exclusion
    }

    /// [`Self::available_height`] 의 개체 예산 판(0 으로 자름).
    pub(in crate::renderer::typeset) fn object_available_height(
        &self,
        common: &crate::model::shape::CommonObjAttr,
    ) -> f64 {
        self.object_note_limited_body_height(common).max(0.0)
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

    /// 동일 표의 terminal fragment가 아직 current column에 있는지, 직전에 flush된
    /// page에 있는지 구분한다. `Some(true)`는 current, `Some(false)`는 flushed다.
    pub(in crate::renderer::typeset) fn table_host_terminal_fragment_placement(
        &self,
        para_index: usize,
        control_index: usize,
        row_count: u16,
    ) -> Option<bool> {
        use crate::renderer::pagination::PlacedPiece;
        let is_terminal = |item: &PageItem, piece: Option<&PlacedPiece>| match item {
            PageItem::Table {
                para_index: item_para_index,
                control_index: item_control_index,
            } => *item_para_index == para_index && *item_control_index == control_index,
            PageItem::PartialTable {
                para_index: item_para_index,
                control_index: item_control_index,
                end_row,
                end_cut,
                ..
            } => {
                *item_para_index == para_index
                    && *item_control_index == control_index
                    // [hwpx-cowork] 2026-12-23 새 길 표는 끝 행까지 담고도 이어질 수 있어 조각 기록이 답한다.
                    && PlacedPiece::ends_table(piece, || {
                        *end_row == usize::from(row_count) && end_cut.is_empty()
                    })
            }
            _ => false,
        };

        let key = (para_index, control_index);
        let current = self.data.table_pieces.get(&key).map(|piece| &**piece);
        if self.data.current_items.iter().any(|item| is_terminal(item, current)) {
            return Some(true);
        }
        self.data
            .pages
            .iter()
            .rev()
            .flat_map(|page| page.column_contents.iter().rev())
            .any(|column| {
                let piece = column.placement_records.get(&key).and_then(|r| r.piece.as_deref());
                column.items.iter().rev().any(|item| is_terminal(item, piece))
            })
            .then_some(false)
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

    /// [hwpx-cowork] 2026-11-26 R4P3: 글 침범·붙들기 판정(흐름 관계 판정) — 쪽·종이 기준 자리차지 그림·도형(저장 줄 없는 본문 문단, 단 하나)이
    /// 이 쪽에 이미 놓은 글과 어떤 관계인지 한/글 갈래 그대로 가른다.
    /// 값은 HU 로 견준다. L = 앵커 줄 위 흐름(단 기준 y + 단 안 흐름 y), 개체 y = 차지 상자 위끝(단 상대).
    /// - 붙들기 갈래(holdAnchorAndSO && 자리차지): B = 앵커 줄 아래끝, E = B + 차지 높이. 개체가 앵커 줄 위 글이나
    ///   앵커 줄에 걸리면(개체 y < L 또는 < B) `E < 본문 − 1000` → 다시 조판, 아니면 넘김(앵커 줄에서 쪽 넘김, 개체는 다음 쪽 대기열).
    /// - 보통: 개체 y < L 이면 `L < 본문 − ⌊본문/4⌋` → 다시 조판, 아니면 개체만 다음 쪽. 걸치지 않으면 그대로 놓음.
    /// 다시 조판·개체만 넘김이 이미 남긴 개체(`reflow_kept`)는 다시 판정하지 않는다.
    ///
    /// 넘김, floats fl-page-pic-early-anchor·floats2 fl2-quarter-below 다시 조판, fl-page-pic-late-anchor·fl2-quarter-above 넘김.
    /// 다단(마지막 단이 아니면 늘 다시 조판)·글상자/칸 목록은 실측이 없어 대상 밖(`col_count == 1`).
    pub(in crate::renderer::typeset) fn page_band_verdict(
        &self,
        para_index: usize,
        para: &Paragraph,
        control_index: usize,
        anchor_flow_y: f64,
        anchor_line_bottom: Option<f64>,
        table_height: Option<f64>,
    ) -> Option<PageBandJudgement> {
        self.page_band_verdict_at(
            para_index,
            para,
            control_index,
            0,
            anchor_flow_y,
            anchor_line_bottom,
            table_height,
        )
    }

    /// [hwpx-cowork] 2026-11-26 R6A: `nested` ≥ 1 이면 조판 부호(글상자·표) 안 n 번째 그릇 밖 쪽·종이 기준 자리차지 개체를 같은
    /// 글 침범·붙들기 판정 갈래로 판정한다 — 한/글은 글상자·칸 목록도 본문과 같은 규칙으로 다시 조판하고, 그 안의 쪽 기준
    /// 개체도 쪽 배치 목록에 끼어 판정을 받는다(한/글 2022 기록 regression-20261103 A-02f97226f28b·A-680bb8940414·
    ///
    #[allow(clippy::too_many_arguments)]
    pub(in crate::renderer::typeset) fn page_band_verdict_at(
        &self,
        para_index: usize,
        para: &Paragraph,
        control_index: usize,
        nested: usize,
        anchor_flow_y: f64,
        anchor_line_bottom: Option<f64>,
        table_height: Option<f64>,
    ) -> Option<PageBandJudgement> {
        // [hwpx-cowork] 2026-11-27 R8C-18: 그릇(표 칸·글상자) 안 개체(`nested` ≥ 1)는 저장 줄 있는 문단에서도 판정한다 — 배치가
        // 그 띠를 저장 줄 유무와 관계없이 본문 문단에 적용하므로(`layout` 의 `hc_nested_escaped_bands`) 측정도 같은 띠로 흐름을
        // 열어야 저장 줄 TAC 표 원점(`StoredTacPlan`)·뒤 문단이 배치와 맞는다. 한/글 2022(regression-20261103 칸 `v-PAGE-TOP`·
        // `INSIDE` 재저장본 16: 첫 문단 6000·표 문단 9960·뒤 문단 30840 — 생성본과 같음, 종전 엔진 표 3963·뒤 24843).
        // 차수 0(본문 개체)은 저장 사다리가 그 자리를 담으므로 종전대로 저장 줄 없는 문단만.
        // [hwpx-cowork] 2026-11-30 K9d: 다단은 차수 0(본문 개체)만 — 그릇 안 개체의 다단 판정은 실측이 없다.
        // [hwpx-cowork] 2026-12-01 K9e paint 쪽 띠(저장 줄): 저장 줄 있는 글 문단이라도 줄 고리 계획 길로 짓는 자기 개체 host
        // (`inline_flow::supports_stored_float_host` — 표 없는 글 문단)는 저장 사다리가 아니라 계획이 줄과 문단 기준 개체 자리를 다시 정한다
        // (한/글은 저장 줄과 무관하게 쪽·종이 기준 개체를 먼저 판정해 놓고 그 띠로 첫 줄을 지은 뒤 문단 기준 개체를 그 줄 오프셋에 둠).
        // 띠를 판정·미리 놓지 않으면 계획의 첫 줄이 띠 위(0)에 지어져 문단 기준 그림이 띠와 겹친다(한/글 2022 값 paint_resaved 문단 21·29·31:
        // 쪽·종이 기준 사각형 0..6000, 문단 기준 그림 6000..12000, host 줄 12000 ↔ 엔진 그림 0·줄 6000). 5943180d96 전에는 띠 개체가 든 문단을
        // 그 host 판정이 받지 않았으므로 이 갈래에 드는 문단은 그 커밋이 새로 계획 길로 보낸 문단뿐이다.
        fn stored_frame_host_text(para: &Paragraph) -> bool {
            crate::renderer::inline_flow::supports_stored_float_host(para)
                && !para.controls.iter().any(|c| matches!(c, crate::model::control::Control::Table(_)))
        }
        // [hwpx-cowork] 2026-12-08 첫 줄 한/글 차례: 쪽 기준 위아래 띠 표 문단(`float_placement::page_band_table` — 저장 줄 유무와 무관하게
        // 글 길로 가는 문단)도 저장 줄이 있어도 판정한다. 그 문단은 표 길(개체 자리를 놓는 옛 길)로 가지 않으므로 여기서 띠를 먼저
        // 놓지 않으면 앵커 줄이 띠 위에 지어진다. 한/글 2022 줄 기록 fl_geom g8-page-top 재저장본(원본과 같음): 띠 표 141..4141,
        // 앵커 줄 4282·6262, 뒤 문단 8242 — 이 조건이 없던 판은 앵커 줄 0·1980(띠와 겹침).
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
            || (nested == 0
                && !stored_page_object
                && !crate::renderer::para_has_no_stored_line_segs(para)
                && !stored_frame_host_text(para)
                && crate::renderer::float_placement::page_band_table(para).is_none())
            || self.data.endnote_para_base.is_some_and(|base| para_index >= base)
            || self.reflow_kept_page_at(para_index, control_index, nested).is_some()
        {
            return None;
        }
        let control = para.controls.get(control_index)?;
        let (common, (top, bottom)) = if nested == 0 {
            (
                crate::renderer::page_placement_list::control_common(control)?,
                self.page_band_of(para, control, table_height)?,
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
        // [hwpx-cowork] 2026-12-22: 단 하나 쪽의 저장 줄 문단은 재조판 신호(같은 쪽 다시 조판)만 받는다 — 앵커 문단 자신의 저장 vpos 는 띠에 밀린 자리를 이미
        // 담으므로(들머리 스냅) 띠를 먼저 놓거나 다음 쪽으로 넘기는 갈래는 종전 길이 맡는다. 다시 조판이 필요한 것은 진행 y 로 지은 앞 문단들이다.
        if stored_page_object
            && !multi_column
            && !crate::renderer::para_has_no_stored_line_segs(para)
            && !stored_frame_host_text(para)
            && crate::renderer::float_placement::page_band_table(para).is_none()
            && verdict != PageBandVerdict::Reflow
        {
            return None;
        }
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
        let paper = crate::renderer::page_layout::LayoutRect {
            x: 0.0,
            y: 0.0,
            width: self.data.layout.page_width,
            height: self.data.layout.page_height,
        };
        let (top, bottom) = crate::renderer::float_placement::nested_escaped_page_band(
            common,
            &column,
            &self.data.layout.body_area,
            &paper,
            self.data.layout.dpi,
        )?;
        Some((common, (top - column.y, bottom - column.y)))
    }

    /// 쪽·종이 기준 자리차지 개체의 차지 상자 세로 띠(단 상대 px). 그림·도형은 지금 단과 가로로 겹칠 때만, 쪽 기준 띠 표
    /// (`page_band_table`)는 측정 높이로 낸 차지 상자.
    fn page_band_of(
        &self,
        para: &Paragraph,
        control: &crate::model::control::Control,
        table_height: Option<f64>,
    ) -> Option<(f64, f64)> {
        let column = self.inline_flow_column();
        if let crate::model::control::Control::Table(table) = control {
            //
            let band_table = crate::renderer::float_placement::page_band_table(para)?;
            if !std::ptr::eq(band_table, &**table) {
                return None;
            }
            let body = &self.data.layout.body_area;
            let (top, bottom) = crate::renderer::float_placement::page_band_table_box_px(
                table,
                table_height?,
                body.height,
                self.data.layout.dpi,
            )?;
            return Some((body.y + top - column.y, body.y + bottom - column.y));
        }
        let paper = crate::renderer::page_layout::LayoutRect {
            x: 0.0,
            y: 0.0,
            width: self.data.layout.page_width,
            height: self.data.layout.page_height,
        };
        let frame = crate::renderer::float_placement::ObjectPlacementFrame {
            container: &column,
            column: &column,
            body: &self.data.layout.body_area,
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

    /// [hwpx-cowork] 2026-12-22: 이 쪽 맨 위 줄의 저장 vpos 가 띠 아래끝(단 상대 px)과 같은가 — 다시 조판(재조판 신호)하면 그 줄은 띠 바로 아래로 간다.
    /// 저장 줄이 다른 자리를 말하면(issue5941 로드맵 구역 3: 캡션 있는 묶음 개체, 저장 34557 ↔ 계산 띠 40090) 우리 띠가 한/글과 다르므로 저장 사다리를
    /// 따르는 종전 길에 둔다. 저장 줄이 없으면 참(증언 없음 — 계산이 정한다).
    pub(in crate::renderer::typeset) fn stored_page_top_agrees_with_band(
        &self,
        paragraphs: &[Paragraph],
        band_bottom: f64,
        dpi: f64,
    ) -> bool {
        use crate::renderer::pagination::PageItem;
        let first = self.data.current_items.iter().find_map(|item| match item {
            PageItem::FullParagraph { para_index } => Some((*para_index, 0usize)),
            PageItem::PartialParagraph { para_index, start_line, .. } => Some((*para_index, *start_line)),
            _ => None,
        });
        let Some((para_index, line)) = first else {
            return true;
        };
        let Some(para) = paragraphs.get(para_index) else {
            return true;
        };
        if crate::renderer::para_has_no_stored_line_segs(para) {
            return true;
        }
        // 띠 px 는 0.1px 로 반올림될 수 있다(7.5HU) — 저장 HU 와 한 줄 글자 반 넘게 다를 때만 다른 자리로 본다.
        let bottom = (band_bottom * crate::renderer::HWPUNIT_PER_INCH / dpi).round() as i32;
        para.line_segs
            .get(line)
            .is_none_or(|seg| (seg.vertical_pos - bottom).abs() <= 100)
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
        // [hwpx-cowork] 2026-12-08 rel-square r5: 쪽·종이 기준 어울림 표의 남긴 기록은 쪽 배치 목록의 어울림 상자로(띠 아님) — 그 쪽 처음부터
        // 줄이 표 옆으로 깎인다(쪽 준비(1) → 되감기 자리 정리가 남긴 쪽·종이 기준 보통 층 기록 → 기록과 줄 상자 겹침). 한/글 2022 실측 fl_rel
        // a-page-anchor-late(앞 채움 줄 0·1980·3960 x15566 w26954)·d-2col-page-fit-right(앞 문단이 표 옆 w10094 로 두 줄).
        if let Some(square) = &record.square {
            let candidate = crate::renderer::page_placement_list::PlacementCandidate {
                para_index: record.para_index,
                control_index: record.control_index,
                wrap: crate::renderer::page_placement_list::PlacedWrap::Square,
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

    /// [hwpx-cowork] 2026-11-27 G2: 나뉜 어울림(SQUARE) 표 조각의 차지 상자(바깥 여백 포함,
    /// 쪽 절대 HU — occupied_box `OccupiedBox::table` · `ObjectPlacementFrame::position`).
    /// 한/글 2022 실측(C1~C4, regression-20261103 B 본문·다단 SQUARE straddle): 조각 0 은
    /// 현재 단/쪽에, 조각 1+ 은 다음 단/쪽 처음에 배제 상자를 올려 뒤 글이 옆으로 흐르게 한다.
    pub(in crate::renderer::typeset) fn square_table_fragment_exclusion(
        &self,
        para: &Paragraph,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        fragment_body_top: f64,
        fragment_body_height: f64,
    ) -> Option<crate::renderer::layout_frame::FrameExclusion> {
        use crate::model::shape::TextFlow;
        use crate::renderer::layout_frame::{FrameExclusion, FrameExclusionPolicy};
        let dpi = self.data.layout.dpi;
        let column = self.inline_flow_column();
        let style = styles.para_styles.get(para.para_shape_id as usize);
        let ml = style.map_or(0.0, |s| s.margin_left);
        let mr = style.map_or(0.0, |s| s.margin_right);
        let container = crate::renderer::page_layout::LayoutRect {
            x: column.x + ml,
            width: (column.width - ml - mr).max(0.0),
            ..column
        };
        let paper = crate::renderer::page_layout::LayoutRect {
            x: 0.0,
            y: 0.0,
            width: self.data.layout.page_width,
            height: self.data.layout.page_height,
        };
        let frame = crate::renderer::float_placement::ObjectPlacementFrame {
            container: &container,
            column: &column,
            body: &self.data.layout.body_area,
            paper: &paper,
            paragraph_y: column.y + fragment_body_top,
            alignment: style.map_or(crate::model::style::Alignment::Left, |s| s.alignment),
            dpi,
            extend_vert_limit: styles.flow_options.extend_vert_limit,
        };
        let occupied = crate::renderer::object_alignment::OccupiedBox::table(
            table,
            hwpunit_to_px(table.common.width as i32, dpi),
            fragment_body_height.max(1.0),
            0.0,
            dpi,
        );
        let outer_w = occupied.outer_width();
        let outer_h = occupied.outer_height();
        if outer_w <= 0.0 || outer_h <= 0.0 {
            return None;
        }
        let (outer_x, _) = frame.position(&table.common, outer_w, outer_h);
        if !outer_x.is_finite() {
            return None;
        }
        let outer_top_margin = hwpunit_to_px(i32::from(table.outer_margin_top), dpi);
        let outer_bottom_margin = hwpunit_to_px(i32::from(table.outer_margin_bottom), dpi);
        let occ_top = (column.y + fragment_body_top - outer_top_margin).max(column.y);
        let occ_bottom = column.y + fragment_body_top + fragment_body_height + outer_bottom_margin;
        if !occ_top.is_finite() || !occ_bottom.is_finite() || occ_bottom <= occ_top {
            return None;
        }
        let hu = |px| crate::renderer::px_to_hwpunit(px, dpi);
        let policy = match table.common.text_flow {
            TextFlow::BothSides => FrameExclusionPolicy::BothSides,
            TextFlow::LargestOnly => FrameExclusionPolicy::LargestSide,
            TextFlow::LeftOnly => FrameExclusionPolicy::LeftSide,
            TextFlow::RightOnly => FrameExclusionPolicy::RightSide,
        };
        Some(FrameExclusion {
            horizontal: hu(outer_x)..hu(outer_x + outer_w),
            vertical: hu(occ_top)..hu(occ_bottom),
            policy,
        })
    }

    ///
    /// 쪽 배치 목록에 올리고 줄 조각 배제는 단 전폭 띠(자리차지)로 둔다 — 같은 단의 뒤 문단 줄(틀 길)과 뒤 개체의 겹침 피하기가 읽는다.
    /// 상자 자리식은 어울림 조각과 같은 `square_table_fragment_exclusion`(조각 위끝·높이·가로 자리).
    pub(in crate::renderer::typeset) fn register_topbottom_table_fragment_band(
        &mut self,
        para_index: usize,
        control_index: usize,
        para: &Paragraph,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
        fragment_body_top: f64,
        fragment_body_height: f64,
        line_band_to_column_end: bool,
    ) {
        let Some(occupied) =
            self.square_table_fragment_exclusion(para, table, styles, fragment_body_top, fragment_body_height)
        else {
            return;
        };
        let column = self.inline_flow_column();
        let style = styles.para_styles.get(para.para_shape_id as usize);
        let left = style.map_or(0.0, |s| s.margin_left);
        let right = style.map_or(0.0, |s| s.margin_right);
        let container = crate::renderer::page_layout::LayoutRect {
            x: column.x + left,
            width: (column.width - left - right).max(0.0),
            ..column
        };
        let mut line =
            crate::renderer::inline_flow::topbottom_line_band(&occupied, &column, &container, self.data.layout.dpi);
        // [hwpx-cowork] 2026-12-09 held-cases: 다음 쪽(단)으로 이어지는 첫 조각의 줄 띠는 단 끝까지 — 띠에 걸린 뒤 문단 줄은 첫 조각
        // 아래 남은 자리가 아니라 다음 쪽 이어진 조각 아래로 간다(줄마다 판정: 띠 위에 드는 줄은 제자리). 차지 상자(`occupied` — 뒤 개체의
        // 겹침 피하기가 읽음)는 그대로 두고 줄 배제만 넓힌다. 저장 줄과 무관(원본·재저장 같음).
        // 한/글 2022 실측 fl_minkeep t-r1240~1242(문단 기준 자리차지 빈 앵커, 첫 조각 4138+60000 아래 1624HU 남음):
        // 뒤 첫 문단 1980(띠 위 제자리), 뒤 둘째 문단 다음 쪽 25566(= 이어진 조각 283 + 25000 + 283) — 엔진은 64418(첫 조각 아래).
        if line_band_to_column_end {
            if let Some(band) = line.as_mut() {
                let column_end = crate::renderer::px_to_hwpunit(column.y + column.height, self.data.layout.dpi);
                band.vertical.end = band.vertical.end.max(column_end);
            }
        }
        if let Err(never) = self.data.placement_list.place_settled_with_storage(
            para_index,
            control_index,
            &table.common,
            occupied,
            line,
            &crate::storage::Unbounded,
        ) {
            match never {}
        }
    }

    /// [hwpx-cowork] 2026-11-27 G2: 나뉜 어울림(SQUARE) 표의 옆 줄 조각이 한/글 최소 폭(1440 HU)
    /// 이상 남는지 판정한다(`text_flow` 방향·좌우 바깥 여백 반영).
    pub(in crate::renderer::typeset) fn square_table_has_side_line_slice(
        &self,
        para: &Paragraph,
        table: &crate::model::table::Table,
        styles: &ResolvedStyleSet,
    ) -> bool {
        use crate::model::shape::TextFlow;
        const MIN_SLICE_HU: i32 = 1440;
        let Some(excl) = self.square_table_fragment_exclusion(para, table, styles, 0.0, 1.0) else {
            return false;
        };
        let dpi = self.data.layout.dpi;
        let column = self.inline_flow_column();
        let col_left = crate::renderer::px_to_hwpunit(column.x, dpi);
        let col_right = crate::renderer::px_to_hwpunit(column.x + column.width, dpi);
        let left_gap = (excl.horizontal.start - col_left).max(0);
        let right_gap = (col_right - excl.horizontal.end).max(0);
        match table.common.text_flow {
            TextFlow::BothSides | TextFlow::LargestOnly => {
                left_gap >= MIN_SLICE_HU || right_gap >= MIN_SLICE_HU
            }
            TextFlow::LeftOnly => left_gap >= MIN_SLICE_HU,
            TextFlow::RightOnly => right_gap >= MIN_SLICE_HU,
        }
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

    /// 현재 항목을 ColumnContent로 만들어 마지막 페이지에 push
    pub(in crate::renderer::typeset) fn flush_column(&mut self) {
        // [hwpx-cowork] 2026-11-28 K5p 권고 2): 저장소 없는 단 마감도 `close_column`을 거친다.
        match self.close_column_with_storage(&crate::storage::Unbounded) {
            Ok(value) => value,
            Err(never) => match never {},
        }
    }

    pub(in crate::renderer::typeset) fn flush_column_with_storage<S: crate::storage::Storage>(
        &mut self,
        storage: &S,
    ) -> Result<(), S::Error> {
        self.data.pending_paragraph_origins.clear();
        // [#4090] 쪽이 끝나면 어울림 밴드도 끝난다 — 개체 높이를 used 에 반영한다.
        self.close_square_band();
        self.data.inline_box_flow_bottom = 0.0;
        if !self.has_column_content() {
            return Ok(());
        }
        let items = self.take_current_page_items_with_storage(storage)?;
        let placement_records = self.column_placement_records(&items);
        self.data.table_fragments.clear();
        self.data.table_pieces.clear();
        let nested_page_owners = self.column_nested_page_owners(&items);
        let col_content = ColumnContent {
            paragraph_origins: std::mem::take(&mut self.data.paragraph_origins),
            computed_paragraphs: std::mem::take(&mut self.data.computed_paragraphs),
            column_index: self.data.current_column,
            start_height: self.data.current_start_height,
            endnote_flow: self.data.current_endnote_flow,
            items,
            placement_records,
            nested_page_owners,
            zone_layout: crate::storage::try_clone(&self.data.current_zone_layout, storage)?,
            zone_y_offset: self.data.current_zone_y_offset,
            wrap_around_paras: std::mem::take(&mut self.data.current_column_wrap_around_paras),
            used_height: self.data.current_height,
            wrap_anchors: std::mem::take(&mut self.data.current_column_wrap_anchors),
            overlay_continuations: std::mem::take(
                &mut self.data.current_column_overlay_continuations,
            ),
            overlay_cuts: std::mem::take(&mut self.data.current_column_overlay_cuts),
            inline_placements: std::mem::take(&mut self.data.inline_placements),
            inline_flow_plans: std::mem::take(&mut self.data.inline_flow_plans),
            stored_paragraph_flow_ends: std::mem::take(&mut self.data.stored_paragraph_flow_ends),
            host_compositions: std::mem::take(&mut self.data.host_compositions),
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
        // [Task #1082] 단 flush 시 본문 last bottom vpos 리셋(미주 vpos-delta 시드 정합).
        self.data.prev_body_bottom_vpos = None;
        // [#2279] flow 과소 누계도 단 단위 — 리셋.
        self.data.flow_underrun = 0.0;
        // [compat 2024] hangul2024_reclaimed 는 여기서 리셋하지 않는다 —
        // flush_column 은 Square 밴드 마감 등 쪽/단 전환 없이도 불리므로,
        // 리셋은 실제 전환 지점(advance_column_or_new_page/reset_for_new_page)에서.
        Ok(())
    }

    /// deferred Square picture는 layout의 z/order상 이 column의 첫 item이어야 하지만,
    /// typeset 중에는 height·vpos·fit에 관여하면 안 된다. 실제 column을 flush할 때만
    /// 앞에 materialize해 두 성질을 함께 보존한다.
    pub(in crate::renderer::typeset) fn take_current_page_items(&mut self) -> Vec<PageItem> {
        match self.take_current_page_items_with_storage(&crate::storage::Unbounded) {
            Ok(value) => value,
            Err(never) => match never {},
        }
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
                    _ => false,
                })
            {
                continue;
            }
            out.push((r.para_index, r.control_index, r.nested, r.page == page));
        }
        out
    }

    /// [hwpx-cowork] 2026-11-26 R7A: 표 조각 기록 하나를 이 단에 남긴다(조각 번호는 표마다 센다).
    /// `top_hu`·`height_hu` = 쪽 절대 HU 표 본체 위끝·조각 높이.
    /// [hwpx-cowork] 2026-11-28 표 조각 K10a-2: 기록은 쪽 나눔(표 조각 `piece/records.rs fragment_record`)이 행·칸 조각까지 채워 넘긴다 —
    /// 여기서는 조각 번호만 매긴다(넘긴 기록의 번호·칸 조각 번호는 이 번호와 같게 만들어 온다).
    pub(in crate::renderer::typeset) fn record_table_fragment(
        &mut self,
        para_index: usize,
        control_index: usize,
        mut record: crate::renderer::pagination::TableFragmentRecord,
    ) {
        let key = (para_index, control_index);
        let counter = self.data.table_fragment_counts.entry(key).or_insert(0);
        record.index = *counter;
        *counter += 1;
        self.data.table_fragments.insert(key, record);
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

    /// [hwpx-cowork] 2026-12-23 한 표의 조각이 두 길에 섞였는지 센다(0 이어야 한다). 같은 단에 두 길의 기록이 함께 있거나, 이어지는
    /// 조각의 길이 앞 조각과 다르면 섞인 것이다. 새 길이 모두 꺼져 있으면 아무 일도 하지 않는다.
    fn tally_mixed_routes(&self, items: &[PageItem]) {
        if self.data.profile.table_route() == 0 {
            return;
        }
        for item in items {
            let (key, continued) = match item {
                PageItem::Table { para_index, control_index } => ((*para_index, *control_index), false),
                PageItem::PartialTable { para_index, control_index, is_continuation, .. } => {
                    ((*para_index, *control_index), *is_continuation)
                }
                _ => continue,
            };
            let recorded = self.data.table_pieces.contains_key(&key);
            let before = || {
                let columns = self.data.pages.iter().rev().flat_map(|page| page.column_contents.iter().rev());
                columns.filter_map(|column| column.placement_records.get(&key)).next().map(|r| r.piece.is_some())
            };
            if (recorded && self.data.table_fragments.contains_key(&key))
                || (continued && before().is_some_and(|before| before != recorded))
            {
                crate::renderer::list_layout::tally("route_mixed");
            }
        }
    }

    fn column_placement_records(
        &self,
        items: &[PageItem],
    ) -> std::collections::HashMap<(usize, usize), crate::renderer::pagination::PlacementRecord> {
        self.tally_mixed_routes(items);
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
            | PageItem::PartialTable { para_index, control_index, .. }) = item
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

    /// 비어있어도 flush
    pub(in crate::renderer::typeset) fn flush_column_always(&mut self) {
        match self.flush_column_always_with_storage(&crate::storage::Unbounded) {
            Ok(value) => value,
            Err(never) => match never {},
        }
    }

    pub(in crate::renderer::typeset) fn flush_column_always_with_storage<
        S: crate::storage::Storage,
    >(
        &mut self,
        storage: &S,
    ) -> Result<(), S::Error> {
        self.data.pending_paragraph_origins.clear();
        self.data.inline_box_flow_bottom = 0.0;
        let items = self.take_current_page_items_with_storage(storage)?;
        let placement_records = self.column_placement_records(&items);
        self.data.table_fragments.clear();
        self.data.table_pieces.clear();
        let nested_page_owners = self.column_nested_page_owners(&items);
        let col_content = ColumnContent {
            paragraph_origins: std::mem::take(&mut self.data.paragraph_origins),
            computed_paragraphs: std::mem::take(&mut self.data.computed_paragraphs),
            column_index: self.data.current_column,
            start_height: self.data.current_start_height,
            endnote_flow: self.data.current_endnote_flow,
            items,
            placement_records,
            nested_page_owners,
            zone_layout: crate::storage::try_clone(&self.data.current_zone_layout, storage)?,
            zone_y_offset: self.data.current_zone_y_offset,
            wrap_around_paras: std::mem::take(&mut self.data.current_column_wrap_around_paras),
            used_height: self.data.current_height,
            wrap_anchors: std::mem::take(&mut self.data.current_column_wrap_anchors),
            overlay_continuations: std::mem::take(
                &mut self.data.current_column_overlay_continuations,
            ),
            overlay_cuts: std::mem::take(&mut self.data.current_column_overlay_cuts),
            inline_placements: std::mem::take(&mut self.data.inline_placements),
            inline_flow_plans: std::mem::take(&mut self.data.inline_flow_plans),
            stored_paragraph_flow_ends: std::mem::take(&mut self.data.stored_paragraph_flow_ends),
            host_compositions: std::mem::take(&mut self.data.host_compositions),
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

    /// 다음 단 또는 새 페이지
    /// [#6146] 저장 vpos 리셋으로 다음 쪽에 넘어가는 문단의 **자리차지 밴드**를 떠나는
    /// 쪽의 흐름 말미에 남긴다.
    ///
    /// 한글은 보도자료 꼬리의 로고 글상자처럼 쪽 말미에 걸린 비-TAC 자리차지
    /// (TopAndBottom, vert=문단) 개체를 다음 쪽으로 옮기지 않고 본문 아래 여백으로
    /// 흘려 그 쪽에 남긴다 — 한글 2024 PDF 실측 4/4 (156583583 1쪽 y 1029.4..1079.5
    /// vs 본문 하단 1039.3, 156597957·156535759·156742932 동형). 옮기면 다음 쪽
    /// 상단의 제목 표와 겹쳐 글자가 가려진다(#6146).
    ///
    /// 판별은 물리적으로 — **개체 아래끝이 용지 안에 남을 때만** 흘린다. 쪽을 넘겨야
    /// 하는 큰 개체(#1156 의 80mm 차트 OLE 계열)는 아래끝이 용지를 벗어나 제외된다.
    /// 밴드 뒤의 줄·표는 리셋대로 다음 쪽에 놓이므로 쪽수는 바뀌지 않는다.
    pub(in crate::renderer::typeset) fn spill_page_tail_floats(
        &mut self,
        para_idx: usize,
        para: &Paragraph,
    ) {
        use crate::model::shape::{TextWrap, VertRelTo};
        if self.data.current_items.is_empty() || self.data.col_count > 1 {
            return;
        }
        let dpi = self.data.layout.dpi;
        for (ctrl_idx, ctrl) in para.controls.iter().enumerate() {
            let common = match ctrl {
                Control::Picture(picture) => &picture.common,
                Control::Shape(shape) => shape.common(),
                // 표는 자기 배치 경로(place_table_with_text)가 있으므로 제외한다.
                _ => continue,
            };
            if common.treat_as_char || !matches!(common.text_wrap, TextWrap::TopAndBottom) {
                continue;
            }
            // [#7696] 쪽·종이 기준 개체는 흐름이 아니라 떠나는 쪽의 절대 위치에 밴드를 만든다.
            // 이 문단의 첫 줄이 그 밴드와 겹쳐 위에 들어가지 못해 다음 쪽으로 넘어간 것이면
            // 한/글은 줄만 넘기고 개체는 떠나는 쪽에 남긴다(1130000-201300023 정본 105쪽:
            // 그림은 쪽 아래, 앵커 문단 글은 106쪽 첫머리). 흐름 높이는 소비하지 않는다.
            if matches!(common.vert_rel_to, VertRelTo::Page | VertRelTo::Paper) {
                let column = self.inline_flow_column();
                let paper = crate::renderer::page_layout::LayoutRect {
                    x: 0.0,
                    y: 0.0,
                    width: self.data.layout.page_width,
                    height: self.data.layout.page_height,
                };
                let frame = crate::renderer::float_placement::ObjectPlacementFrame {
                    container: &column,
                    column: &column,
                    body: &self.data.layout.body_area,
                    paper: &paper,
                    paragraph_y: column.y,
                    alignment: crate::model::style::Alignment::Left,
                    dpi,
                    // 쪽·종이 기준 개체만(vertical_offset 의 문단 기준 갈래 밖).
                    extend_vert_limit: false,
                };
                let first_line = para
                    .line_segs
                    .first()
                    .map_or(0.0, |seg| hwpunit_to_px(seg.line_height, dpi));
                let line_top = self.data.current_height;
                let pushed_by_own_band =
                    frame
                        .page_anchored_topbottom_band(ctrl)
                        .is_some_and(|(top, bottom)| {
                            let (top, bottom) = (top - column.y, bottom - column.y);
                            line_top < bottom && line_top + first_line > top + 0.5
                        });
                if pushed_by_own_band {
                    self.data.current_items.push(PageItem::Shape {
                        para_index: para_idx,
                        control_index: ctrl_idx,
                    });
                    self.data
                        .page_tail_spilled_floats
                        .insert((para_idx, ctrl_idx));
                }
                continue;
            }
            if !matches!(common.vert_rel_to, VertRelTo::Para) {
                continue;
            }
            // [#8435] 앞 TAC 줄 뒤 줄에 앵커돼 그 줄을 자기 아래로 민 개체는 이 문단의
            // 저장 사다리 안(새 쪽)에 자기 밴드를 이미 갖는다. 리셋된 첫 줄과 함께 다음
            // 쪽에 놓이며 떠나는 쪽 말미로 흘리지 않는다 (156638890 3쪽: 담당 부서 표
            // 아래 로고 글상자, 한컴 2022 Print 도 3쪽).
            let caption_free = match ctrl {
                Control::Picture(picture) => picture.caption.is_none(),
                _ => true,
            };
            if caption_free
                && crate::renderer::layout::stored_pushed_anchor_line_offset_hu(
                    para,
                    common,
                    i64::from(common.margin.top) + i64::from(common.margin.bottom),
                    ctrl_idx,
                )
                .is_some()
            {
                continue;
            }
            let height = hwpunit_to_px(common.height as i32, dpi)
                + hwpunit_to_px(i32::from(common.margin.bottom), dpi);
            if height <= 0.0
                || self.data.layout.body_area.y + self.data.current_height + height
                    > self.data.layout.page_height + 0.5
            {
                continue;
            }
            self.data.current_items.push(PageItem::Shape {
                para_index: para_idx,
                control_index: ctrl_idx,
            });
            self.data.current_height += height;
            self.data
                .page_tail_spilled_floats
                .insert((para_idx, ctrl_idx));
        }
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
            // [hwpx-cowork] 2026-11-28 K5p: 개체 대기열 비우기 들머리 `drain_object_queue(false)`(단 처음 — K5l-b).
            self.drain_object_queue(false, storage)?;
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
        // Task #321: col 0 상단의 body-wide TopAndBottom 표/도형이 차지한 높이를
        // current_height의 시작값으로 사용 (가용 공간만 줄임, zone_y_offset은 건드리지 않음).
        // layout은 body_wide_reserved로 별도 처리하므로 여기서 zone_y_offset에
        // 넣으면 double-shift가 발생.
        self.data.current_height = self
            .data
            .pending_body_wide_top_reserve
            .max(self.data.stored_initial_column_band);
        self.data.current_start_height = self.data.current_height;
        self.data.current_endnote_flow = false;
        // [#5699 H1] 밴드 교정 바닥은 단 흐름 좌표 — 새 단에서 리셋.
        self.data.ladder_band_floor = 0.0;
        // [compat 2024] 앵커 줄 회수 누계는 단 단위 — 새 단에서 리셋.
        if self.data.hangul2024_reclaimed > 0.0 && std::env::var("RHWP_DIAG_COMPAT24").is_ok() {
            eprintln!(
                "DIAG_COMPAT24 clear@column-advance reclaimed={:.1}",
                self.data.hangul2024_reclaimed
            );
        }
        self.data.hangul2024_reclaimed = 0.0;
        self.data.column_had_compact_endnote_rewind = false;
        self.reset_vpos_cursor();
    }

    /// [hwpx-cowork] 2026-11-28 K2: 단 처음 대기열 비우기(대기 개체·각주 대기열,
    /// `fill_column` 들머리). 1단계는 지금 rhwp 차례 그대로(단 바꿈 직후, 각주 → 저장 틀 → 미룬 단 개체).
    /// 한/글 자리(단 채우기 들머리)로 옮기는 것은 3단계.
    #[track_caller]
    pub(super) fn drain_column_start_queues_with_storage<S: crate::storage::Storage>(
        &mut self,
        storage: &S,
    ) -> Result<(), S::Error> {
        // [hwpx-cowork] 2026-11-28 K5p: 주석 각주 대기열 단 들머리(K5o, 같은 함수를 부름).
        crate::renderer::typeset::notes::queue::drain_note_queue(
            self,
            crate::renderer::typeset::notes::queue::NoteQueueScope::Column,
            storage,
        )?;
        self.activate_next_column_stored_frames_with_storage(storage)?;
        // 예약한 개체 상자와 항목을 같은 단에서 확정한다. 본문은 그 뒤에 이어진다.
        for (para_idx, ctrl_idx, flow) in std::mem::take(&mut self.data.deferred_column_shapes)
        {
            self.commit_table_host_shape_with_storage(para_idx, ctrl_idx, flow, None, storage)?;
        }
        Ok(())
    }

    /// 강제 새 페이지
    #[track_caller]
    pub(in crate::renderer::typeset) fn force_new_page(&mut self) {
        match self.force_new_page_with_storage(&crate::storage::Unbounded) {
            Ok(value) => value,
            Err(never) => match never {},
        }
    }

    pub(in crate::renderer::typeset) fn force_new_page_with_storage<S: crate::storage::Storage>(
        &mut self,
        storage: &S,
    ) -> Result<(), S::Error> {
        self.finish_deferred_column_shapes_with_storage(storage)?;
        // [hwpx-cowork] 2026-11-28 K4: 단 마감(`close_column`).
        self.close_column_with_storage(storage)?;
        self.next_page_with_storage(storage)?;
        Ok(())
    }

    /// 페이지 보장
    pub(in crate::renderer::typeset) fn ensure_page(&mut self) {
        match self.ensure_page_with_storage(&crate::storage::Unbounded) {
            Ok(value) => value,
            Err(never) => match never {},
        }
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
        self.finish_next_column_stored_frames_with_storage(storage)?;
        if !self.data.deferred_column_shapes.is_empty() {
            self.finish_deferred_column_shapes_with_storage(storage)?;
            // [hwpx-cowork] 2026-11-28 K4: 단 마감(`close_column`).
            self.close_column_with_storage(storage)?;
        }
        // [hwpx-cowork] 2026-11-28 K2: 쪽 준비(`prepare_page`). 차례·값은 K2 전 그대로.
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
        // [hwpx-cowork] 2026-11-28 K5p: 개체 대기열 비우기 들머리 `drain_object_queue(true)`(K5l-b).
        self.drain_object_queue(true, storage)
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
            self.data.vpos_page_base = Some(0);
            storage.insert_map(
                &mut self.data.paragraph_float_placements,
                (deferred.para_index, deferred.control_index),
                deferred.placement,
            )?;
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
        crate::renderer::typeset::notes::queue::drain_next_page_fragments(self, storage)?;
        // Task #321: 새 페이지에서는 body-wide top reserve 초기화
        self.data.pending_body_wide_top_reserve = 0.0;
        // [#4568] 앞 쪽에서 잘린 overlay 표의 잔여 행을 이 쪽 최상단에 이어 그린다.
        // `current_items` 가 아니라 단 전용 목록으로 넘긴다 — 흐름 항목이 아니라
        // z-layer 장식이고, 항목으로 섞으면 이 조각이 단의 첫 항목이 되어
        // `items.first()` 를 보는 휴리스틱이 조각을 본문으로 읽는다.
        let mut overlay_top_reserve = 0.0f64;
        let data = &mut *self.data;
        storage.extend(
            &mut data.current_column_overlay_continuations,
            std::mem::take(&mut data.pending_overlay_continuations)
                .into_iter()
                .inspect(|continuation| {
                    overlay_top_reserve = overlay_top_reserve.max(continuation.reserve_px);
                }),
        )?;
        // 잔여 높이를 새 쪽 흐름에 무조건 예약하면 안 된다 — #4514 기제에서 필러
        // 문단들이 이미 표 높이만큼 흐름 공간을 만들므로 이중 계상이 된다(실측:
        // 예약 시 48 → 56쪽, 한컴 46쪽에서 더 멀어짐). 그래서 대기열 등록부(#5792
        // 게이트)가 "뒤따르는 흐름이 자리를 만들지 못한다"고 판정한 조각만 0 아닌
        // 값을 싣는다 — 필러 형상은 종전대로 0 이라 불변이다.
        if overlay_top_reserve > 0.0 {
            self.data.current_height = self.data.current_height.max(overlay_top_reserve);
            self.data.current_start_height = self.data.current_height;
        }
        self.drain_deferred_body_footnotes_with_storage(storage)?;
        // [hwpx-cowork] 2026-11-26 R4P3: 다음 쪽 대기열 띠와 다시 조판이 이 쪽에 남긴 기록은 첫 줄보다 먼저(쪽 준비 때).
        self.install_page_band_queue();
        self.install_reflow_kept();
        Ok(())
    }

    pub(in crate::renderer::typeset) fn reset_for_new_page(&mut self) {
        self.data.placement_list.clear();
        if !self.data.page_band_preplaced.is_empty() {
            self.data.page_band_preplaced.clear();
        }
        self.data.unwitnessed_side_wraps.clear();
        self.data.current_column = 0;
        self.data.current_height = 0.0;
        self.data.current_start_height = 0.0;
        self.data.stored_initial_column_band = 0.0;
        // [#5699 H1] 밴드 교정 바닥은 쪽 단위.
        self.data.ladder_band_floor = 0.0;
        // [compat 2024] 앵커 줄 회수 누계는 쪽 단위 — 새 쪽에서 리셋.
        if self.data.hangul2024_reclaimed > 0.0 && std::env::var("RHWP_DIAG_COMPAT24").is_ok() {
            eprintln!(
                "DIAG_COMPAT24 clear@new-page reclaimed={:.1}",
                self.data.hangul2024_reclaimed
            );
        }
        self.data.hangul2024_reclaimed = 0.0;
        self.data.current_endnote_flow = false;
        self.data.column_had_compact_endnote_rewind = false;
        self.data.current_footnote_height = 0.0;
        self.data.footnote_frames.clear();
        self.data.current_footnote_body_bottom_reserved = false;
        self.data.deferred_hwpx_note_body = false;
        self.data.current_bottom_fixed_exclusion = 0.0;
        self.data.bottom_fixed_consumed_flow = 0.0;
        self.data.current_bottom_fixed_band_bottom = 0.0;
        self.data.released_bottom_fixed_exclusion = 0.0;
        self.data.page_has_page_abs_top_table = false;
        self.data.is_first_footnote_on_page = true;
        self.data.current_page_has_footnote_separator = false;
        self.data.current_zone_y_offset = 0.0;
        self.data.current_zone_layout = None;
        self.data.on_first_multicolumn_page = false;
        self.data.visible_float_exclusions.clear();
        self.data.page_anchored_bands.clear();
        self.data.column_generated_para_starts.clear();
        self.reset_vpos_cursor();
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

    /// #2439: layout resolves an empty para-relative float's natural top against the visible
    /// float lane before painting it. Native pagination must consume the same lane when the
    /// upcoming natural top (flow + positive offset/outer lead) intersects it; the generic
    /// paragraph probe above intentionally does not enable native overlap probing.
    pub(in crate::renderer::typeset) fn apply_visible_float_exclusions_for_para_float(
        &mut self,
        natural_top_lead: f64,
    ) {
        if self.data.visible_float_exclusions.is_empty() || natural_top_lead <= 0.0 {
            return;
        }

        let current_height = self.data.current_height;
        self.data
            .visible_float_exclusions
            .retain(|zone| current_height < zone.bottom - 0.5);
        let mut jump_to = self.data.current_height;
        for zone in &self.data.visible_float_exclusions {
            let natural_top = jump_to + natural_top_lead;
            if natural_top + 0.5 >= zone.top && natural_top < zone.bottom {
                jump_to = jump_to.max(zone.bottom);
            }
        }
        if jump_to > self.data.current_height + 0.5 {
            self.data.current_height = jump_to;
        }
    }

    /// [#6764] 블록 표를 이 쪽에 앉히기 전에, **다른 문단**이 남긴 자리차지 밴드를
    /// 표 높이로 한 번 짚는다.
    ///
    /// 문단 흐름용 `apply_visible_float_exclusions` 의 겹침 프로브는 HWPX 저장
    /// 프로파일 전용이라, 네이티브 HWP5 에서 `vertical_offset` 이 앵커와 표 상단
    /// 사이를 벌려 놓으면 그 틈에서 시작하는 표가 밴드를 **그냥 통과한다.**
    /// 계상은 틈 위에 남고 페인트는 밴드 아래로 가므로 분할 예산이 통째로 어긋난다
    /// (1613000-202200037 182쪽: 예산 817.6px 로 23행을 잘라 넣었는데 페인트는
    /// 용지 밖 885.6px). 표는 한 덩어리라 어긋남이 쪽 규모로 드러난다.
    ///
    /// 같은 문단이 만든 밴드는 건드리지 않는다 — co-anchored float 스택은 자기
    /// 밴드를 넘겨 짚으면 안 된다(`#1510`).
    pub(in crate::renderer::typeset) fn apply_float_band_before_block_table(
        &mut self,
        para_index: usize,
        probe_height: f64,
    ) {
        if self.data.visible_float_exclusions.is_empty() || probe_height <= 0.5 {
            return;
        }
        let current_height = self.data.current_height;
        self.data
            .visible_float_exclusions
            .retain(|zone| current_height < zone.bottom - 0.5);

        let mut jump_to = self.data.current_height;
        for zone in &self.data.visible_float_exclusions {
            if zone.para_index == para_index {
                continue;
            }
            let starts_in_zone = jump_to + 0.5 >= zone.top && jump_to < zone.bottom;
            let crosses_zone = jump_to < zone.top && jump_to + probe_height > zone.top + 0.5;
            if starts_in_zone || crosses_zone {
                jump_to = jump_to.max(zone.bottom);
            }
        }
        if jump_to > self.data.current_height + 0.5 {
            self.data.current_height = jump_to;
        }
    }

    pub(in crate::renderer::typeset) fn new_page_content(
        &self,
        column_contents: Vec<ColumnContent>,
    ) -> PageContent {
        match self.new_page_content_with_storage(column_contents, &crate::storage::Unbounded) {
            Ok(value) => value,
            Err(never) => match never {},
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
mod record_piece_tests {
    use super::*;
    use crate::model::page::{ColumnDef, PageDef};
    use crate::renderer::list_layout::{reset_tallies, tallies, TablePiece, TablePieceRecord};
    use crate::renderer::pagination::PlacedPiece;

    fn state(route: u16) -> TypesetState {
        let layout = PageLayoutInfo::from_page_def(&PageDef::default(), &ColumnDef::default(), 96.0);
        let profile = crate::model::provenance::LayoutCompatibilityProfile::default().with_table_route(route);
        let mut st = TypesetState::new(layout, 1, 0, 0.0, 0.0, Default::default());
        st.data.profile = profile;
        st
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
        std::sync::Arc::new(PlacedPiece { frame: (0, 0), caption: None, caption_list: None, flow_after: 0, budget: None, record })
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
    fn mixed() -> u64 {
        tallies().iter().find(|(name, _)| *name == "route_mixed").unwrap().1
    }

    #[test]
    fn a_recorded_piece_moves_into_the_closed_column() {
        reset_tallies();
        let mut st = state(1);
        st.ensure_page();
        st.data.current_items.push(item(false));
        st.record_piece((0, 0), piece(true));
        assert_eq!(st.table_host_terminal_fragment_placement(0, 0, 2), None);
        st.flush_column();
        assert!(st.table_pieces.is_empty());
        let columns = &st.pages.last().unwrap().column_contents;
        assert_eq!(columns.last().unwrap().placement_records[&(0, 0)].piece, Some(piece(true)));
        // 끝 행까지 담았지만 이어지는 조각은 끝이 아니다. 이어받은 마지막 조각이 놓이면 끝이다.
        assert_eq!(st.table_host_terminal_fragment_placement(0, 0, 2), None);
        st.data.current_items.push(item(true));
        st.record_piece((0, 0), piece(false));
        assert_eq!(st.table_host_terminal_fragment_placement(0, 0, 2), Some(true));
        st.flush_column();
        assert_eq!(st.table_host_terminal_fragment_placement(0, 0, 2), Some(false));
        assert_eq!(mixed(), 0);
        // 이어지는 조각이 옛 길이면 섞인 것이다.
        st.data.current_items.push(item(true));
        st.flush_column();
        assert_eq!(mixed(), 1);
        reset_tallies();
    }

    #[test]
    fn old_route_tables_are_not_checked_while_the_switch_is_off() {
        reset_tallies();
        let mut st = state(0);
        st.ensure_page();
        st.data.current_items.push(item(false));
        st.flush_column();
        let columns = &st.pages.last().unwrap().column_contents;
        assert!(columns.last().unwrap().placement_records.is_empty());
        assert_eq!(st.table_host_terminal_fragment_placement(0, 0, 2), Some(false));
        assert_eq!(mixed(), 0);
    }
}
