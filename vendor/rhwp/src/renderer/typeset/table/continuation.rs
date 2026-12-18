//! 표 재개 커서·shadow flow의 소유 타입. 재개 전이는 이 모듈에서 관리한다.

mod fragment;
mod job;
mod step;

use crate::renderer::typeset::{
    paragraph, table, ComposedParagraph, FootnoteFragment, MeasuredTable, Paragraph,
    ResolvedStyleSet, TableCellFootnote, TypesetState,
};

/// [#2424] block-table continuation loop의 재개 지점.
///
/// 행과 셀별 절대 unit cut, rowspan block cut 여부, continuation 여부를 owned state로
/// 묶어 fragment budget 경계에서 그대로 보존한다.
#[derive(Debug, Clone, Default, PartialEq)]
pub(in crate::renderer::typeset) struct TableContinuationCursor {
    pub(in crate::renderer::typeset) row: usize,
    pub(in crate::renderer::typeset) start_cut: Vec<usize>,
    pub(in crate::renderer::typeset) start_cut_is_block: bool,
    /// 분할된 행의 이어받기 물리 높이. 빈 시작 조각은 유닛을 전혀 소비하지
    /// 않을 수 있고, 빈 꼬리 조각은 내용을 전부 소비한 뒤에도 공간을 남긴다.
    /// 내용 소유는 `start_cut`, 행 상자의 점유는 이 값으로 각각 보존한다.
    pub(in crate::renderer::typeset) start_row_height_override: Option<f64>,
    // [hwpx-cowork]. 다음 단 첫 문단이 증언한 빈 끝 조각을 보존한다.
    pub(in crate::renderer::typeset) retains_stored_terminal_band: bool,
    pub(in crate::renderer::typeset) is_continuation: bool,
    pub(in crate::renderer::typeset) fragments_emitted: usize,
    /// fragment queue에서 이미 page에 등록한 표 각주 수.
    pub(in crate::renderer::typeset) next_table_footnote: usize,
    /// 앞 표 fragment에 번호가 찍힌 table-cell 각주의 번호 없는 tail. 다음 physical
    /// fragment의 FootnoteArea 첫 항목으로 먼저 등록해야 source 순서가 보존된다.
    pub(in crate::renderer::typeset) pending_table_footnote_fragment:
        Option<PendingTableFootnoteFragment>,
    /// [#7095] 쪽을 넘는 1×1 표의 앞 조각들이 칠한 상자 높이의 합(px).
    ///
    /// 한/글은 분할된 칸의 저장 높이를 조각 상자 높이의 합으로 적는다(7062: 700976HU =
    /// 9346.35px ↔ 정본 상자 합 9345.78px, 1382000 `pi=93/95/99` 도 0.6px 안). 저장 높이는
    /// 칸의 **최소** 높이라, 끝 조각 상자는 `max(내용, 저장 높이 − 이 합)` 이다.
    pub(in crate::renderer::typeset) single_cell_box_sum_px: f64,
    /// Actual physical space accepted for a source-owned full-width row.
    /// Content cuts do not encode the blank band used by vertical alignment.
    pub(in crate::renderer::typeset) stored_row_box_sum: Option<(usize, f64)>,
    /// 저장 블록의 원본 행 상자와 앞 조각이 실제 수용한 물리 높이.
    pub(in crate::renderer::typeset) stored_block_frame: Option<StoredBlockPhysicalFrame>,
    /// [#7531] 행 경계를 넘는 걸침 칸(칸 색인)마다 앞 조각들이 남긴 쪽 끝 빈 띠의 합(px).
    /// 다음 조각의 scan 과 paint 가 같은 행 높이 덜기(`straddle_page_band_relief`)를 쓴다.
    pub(in crate::renderer::typeset) straddle_page_bands:
        Vec<crate::renderer::pagination::StraddleCellCarry>,
    /// Complete row boxes actually accepted in preceding stored fragments.
    /// Repeated headers and content cuts are separate owners.
    pub(in crate::renderer::typeset) accepted_row_boxes: Vec<Option<f64>>,
    /// 아직 끝내지 않은 일반 행의 앞 조각들이 실제로 차지한 물리 높이의 합.
    /// 다음 행으로 전진한 뒤에만 완전 행 원장에 합산한다.
    pub(in crate::renderer::typeset) pending_row_box: Option<(usize, f64)>,
    /// [hwpx-cowork] 2026-11-30 K9e B-split — 쪽 끝에서 자른 행 `(행, px)` 의 앞 조각들이 차지한 그 행 몫의 합(표 조각 기록
    /// `rows[].height_hu` 에서 읽음). 다음 조각의 그 행 높이 = 행 높이 H − 이 합.
    pub(in crate::renderer::typeset) split_row_consumed: Option<(usize, f64)>,
    /// [hwpx-cowork] 2026-12-01 K9e — 블록 컷(세로 병합 블록 안에서 자른 행)의 다음 조각 그 행 몫 `(행, px)` = 행 높이 H − 앞 몫(행 하나 칸 조판
    ///·15). 블록 컷의 시작 행 지정(`start_row_height_override`)은 블록 첫 행에 걸리므로 자른 행을 따로 싣는다 — 스캔의 이어받은 행 상자가 읽음.
    pub(in crate::renderer::typeset) block_cut_row_box: Option<(usize, f64)>,
    /// 원본 쪽 재시작 컷이 실제 수용한 미완료 행 상자. 내용 컷과 별도로
    /// 보존하고 같은 행의 뒤 상자가 수용되면 완료 행 장부에 합산한다.
    pub(in crate::renderer::typeset) stored_restart_row_box: Option<(usize, f64)>,
    /// 저장 쪽 재시작 컷에서 걸침 칸의 몫으로 쪽 끝 띠까지 수용한 끝 행 상자 `(행, px)`.
    /// 다음 조각의 행 계획이 이 상자와 남은 내용을 그 행의 물리 상자로 쓴다.
    pub(in crate::renderer::typeset) stored_reset_band_row_box: Option<(usize, f64)>,
    /// 인증된 첫 물리 조각을 실제 수용한 사실. 뒤 조각의 바깥 프레임을
    /// 예산과 배치가 같은 원점에서 한 번만 다시 열도록 전달한다.
    pub(in crate::renderer::typeset) stored_fragment_outer_frame: bool,
    /// 본문 아래를 닫은 원본 첫 상자의 실제 아래 inset. 미인증은 None이다.
    /// 뒤 조각의 예산과 배치가 같은 수용 프레임을 소비한다.
    pub(in crate::renderer::typeset) stored_fragment_body_bottom_inset: Option<f64>,
}

/// 내용 컷은 빈 공간의 소비량을 나타내지 않으므로 실제 상자를 별도로 보존한다.
#[derive(Debug, Clone, PartialEq)]
pub(in crate::renderer::typeset) struct StoredBlockPhysicalFrame {
    pub(in crate::renderer::typeset) start: usize,
    pub(in crate::renderer::typeset) end: usize,
    pub(in crate::renderer::typeset) rows: Vec<f64>,
    pub(in crate::renderer::typeset) accepted: f64,
}

/// RowBreak 표 셀 각주가 HWP 저장 vpos reset에서 물리 page를 넘을 때의 tail 정보.
///
/// 본문 각주와 달리 표 fragment가 먼저 확정된 뒤 footnote queue가 처리되므로, 첫
/// fragment를 등록한 시점에는 아직 다음 page가 없다. source index와 fragment만
/// cursor에 보존해 다음 table fragment가 끝난 뒤 같은 순서로 등록한다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in crate::renderer::typeset) struct PendingTableFootnoteFragment {
    pub(in crate::renderer::typeset) note_index: usize,
    pub(in crate::renderer::typeset) fragment: FootnoteFragment,
}

impl TableContinuationCursor {
    pub(in crate::renderer::typeset) fn skip_consumed_row(&mut self) {
        self.row = self.row.saturating_add(1);
        self.start_cut.clear();
        self.start_cut_is_block = false;
        self.start_row_height_override = None;
        self.block_cut_row_box = None;
        self.pending_row_box = None;
        self.is_continuation = true;
    }

    pub(in crate::renderer::typeset) fn advance(
        &mut self,
        end_row: usize,
        split_block_start: Option<usize>,
        cut: Vec<usize>,
        has_intra_row_split: bool,
    ) {
        self.start_row_height_override = None;
        self.block_cut_row_box = None;
        if has_intra_row_split {
            self.row = split_block_start.unwrap_or(end_row.saturating_sub(1));
            self.start_cut = cut;
            self.start_cut_is_block = split_block_start.is_some();
        } else {
            self.row = end_row;
            self.start_cut.clear();
            self.start_cut_is_block = false;
        }
        if self.pending_row_box.is_some_and(|(row, _)| row < self.row) {
            self.pending_row_box = None;
        }
        self.is_continuation = true;
        self.fragments_emitted = self.fragments_emitted.saturating_add(1);
    }

    pub(in crate::renderer::typeset) fn finish(
        &mut self,
        row_count: usize,
        emitted_fragment: bool,
    ) {
        self.row = row_count;
        self.start_cut.clear();
        self.start_cut_is_block = false;
        self.start_row_height_override = None;
        self.straddle_page_bands.clear();
        self.stored_block_frame = None;
        self.pending_row_box = None;
        if emitted_fragment {
            self.fragments_emitted = self.fragments_emitted.saturating_add(1);
        }
    }
}

/// [#2424] continuation loop 진입 전에 한번 계산하는 owned 준비 상태(복제 가능 본체).
/// [hwpx-cowork] 2026-11-27 G2: 다음 쪽 대기열(`StateView::queued_table_continuations`)이
/// `TypesetState: Clone`(다시 조판 사본·체크포인트)을 유지하도록 `LayoutEngine` 을 분리한다.
#[derive(Clone)]
pub(in crate::renderer::typeset) struct BlockTableContinuationPreparedData {
    /// 첫 조각 전에 소비하지 않은 현재 줄 범위는 마지막 조각이 소유한다.
    pub(in crate::renderer::typeset) computed_host_tail:
        Option<crate::renderer::typeset::paragraph::metrics::FormattedHostTail>,
    /// 첫 행을 전혀 소비하지 못해 저장 호스트 쪽을 떠난 실제 전이 사실.
    /// 예산과 출력은 새 쪽에서 문단 앵커 거리를 다시 적용하지 않는다.
    pub(in crate::renderer::typeset) first_anchor_offset_consumed: bool,
    /// 이월 게이트가 확정한 사실: 0행에서 시작하는 보호 rowspan 묶음이 첫 쪽 잔여에 안 들고
    /// 0행만 든다. 행 스캔은 이 값으로 묶음을 0행 뒤에서 자른다(다시 판정하지 않는다).
    pub(in crate::renderer::typeset) opening_rowspan_block_cuts_after_first_row: bool,
    /// 현재 host frame에서 확정한 좌표. 다른 단으로 진행하면 앵커 거리는 소진된다.
    pub(in crate::renderer::typeset) host_placement:
        Option<crate::renderer::float_placement::ParagraphFloatPlacement>,
    /// [hwpx-cowork] 2026-12-07: `place_frame_host_objects` 가 나뉘는 자리차지 표 위에 host 줄을 먼저
    /// 확정한 경우의 표 바깥 위끝(단 상대 px, 바깥 여백 전) — 첫 조각 예산 `vert_offset_overhead` 와
    /// `host_placement.table_top` 이 같은 원점을 쓰게 한다(앵커 줄 오프셋 포함).
    pub(in crate::renderer::typeset) frame_host_band_top: Option<f64>,
    pub(in crate::renderer::typeset) host_frame: (usize, u16, u64),
    /// 저장 첫 조각이 비가시 공간만 소비할 때의 공통 행 프레임.
    pub(in crate::renderer::typeset) empty_opening_row_frame:
        Option<crate::renderer::float_placement::StoredEmptyOpeningRowFrame>,
    pub(in crate::renderer::typeset) row_count: usize,
    pub(in crate::renderer::typeset) cell_spacing: f64,
    pub(in crate::renderer::typeset) can_intra_split: bool,
    pub(in crate::renderer::typeset) base_available: f64,
    pub(in crate::renderer::typeset) table_available: f64,
    pub(in crate::renderer::typeset) rowspan_touched: Vec<bool>,
    pub(in crate::renderer::typeset) cut_row_heights: Vec<f64>,
    // [hwpx-cowork] 같은 측정으로 준비한 행 분할 조건을 쪽마다 공유한다.
    pub(in crate::renderer::typeset) splittable_rows: Vec<bool>,
    // [hwpx-cowork] 준비한 불변 원본 표의 증거다. 같은 표의 쪽 조각에서만 재사용한다.
    // [hwpx-cowork] 네이티브 작업자가 공유하는 ReflowSnapshot 안에서도 읽을 수 있어야 한다.
    pub(in crate::renderer::typeset) stored_row_heights: std::sync::OnceLock<Vec<f64>>,
    pub(in crate::renderer::typeset) stored_coordinate_evidence: std::sync::OnceLock<(bool, bool)>,
    // [hwpx-cowork] 표 조각 하나의 쪽 끝 수용 조건은 같은 원본·조판 프로필 안에서만 공유한다.
    pub(in crate::renderer::typeset) page_end_guard: std::sync::OnceLock<bool>,
    /// 행 전체가 fragment에 남는지 판정할 때의 paint footprint. RowBreak의 실제
    /// intra-row cut 계산은 `cut_row_heights`를 계속 사용한다.
    pub(in crate::renderer::typeset) whole_row_fit_heights: Vec<f64>,
    pub(in crate::renderer::typeset) stored_rewinding_rowbreak_uses_painted_row_footprint: bool,
    /// native HWP5 rewind 표의 첫 whole-row fragment가 footer 경계에 남겨야 하는
    /// paint-local slack. continuation과 intra-row cut에는 적용하지 않는다.
    pub(in crate::renderer::typeset) first_fragment_painted_row_footer_guard: f64,
    pub(in crate::renderer::typeset) caption_is_top: bool,
    pub(in crate::renderer::typeset) caption_overhead: f64,
    pub(in crate::renderer::typeset) total_rows_height: f64,
    pub(in crate::renderer::typeset) total_footnote_height: f64,
    pub(in crate::renderer::typeset) queue_table_footnotes: bool,
    pub(in crate::renderer::typeset) table_footnotes: Vec<TableCellFootnote>,
    pub(in crate::renderer::typeset) host_spacing_total: f64,
    pub(in crate::renderer::typeset) host_spacing_before: f64,
    /// [hwpx-cowork] 2026-11-26 R7A: host 간격(`HostSpacing::before_vertical_offset`)이 문단 기준 세로 오프셋을 가졌는가 —
    /// 그러면 조각 예산은 오프셋(`vert_offset_overhead`)을 따로 더하지 않는다(vertical_offset 은 한 번).
    pub(in crate::renderer::typeset) host_spacing_owns_vertical_offset: bool,
    ///
    /// 그러면 첫 조각은 세로 오프셋을 버린다 — 붙들기(holdAnchorAndSO) + 자리차지만 쓴다.
    pub(in crate::renderer::typeset) first_row_deferred_to_next: bool,
    /// [hwpx-cowork] 2026-12-08 첫 줄 한/글 차례 — 단 끝 머리 행 조각(표 조각 하나 + 행 하나 칸 조판, 본문 제한 0 은 개체 크기·자리를 재지 않음):
    /// 첫 조각을 되풀이 머리 행 `[0, n)` 만으로 지금 자리에 놓는다(단 바닥 밖이어도). 나머지(머리 행 되풀이 + 본문 행)는 공통 대기열.
    /// 한/글 2022 실측 fl_col k5·k7~k10 · fl_geom g6 colend-fit-f0: 머리 행 2000(k8 은 5000)이 단 바닥 아래 y65481 에.
    pub(in crate::renderer::typeset) header_stub_rows: Option<usize>,
    pub(in crate::renderer::typeset) host_spacing_after_only: f64,
    /// 끝 조각 상자가 이미 예약한 몫을 제외하고 흐름에서 닫는 개체 아래여백.
    pub(in crate::renderer::typeset) terminal_outer_bottom_flow: f64,
    /// 마지막 RowBreak child 뒤의 저장 empty-host line spacing. 첫 anchor
    /// fragment가 아니라 terminal continuation 뒤에서 한 번만 소비한다.
    pub(in crate::renderer::typeset) terminal_host_spacing: f64,
    pub(in crate::renderer::typeset) strict_following_plain_text_fit: bool,
    pub(in crate::renderer::typeset) budget_para_start_height: f64,
    /// 원본 RowBreak 표가 기존 FootnoteArea 직전까지의 물리 경계를
    /// 사용할 수 있음을 조판 전에 확인한 첫 조각의 절대 경계.
    /// 일반 표에는 `None`으로 기존 보수 budget을 유지한다.
    pub(in crate::renderer::typeset) first_fragment_actual_footnote_boundary: Option<f64>,
    /// 다음 host의 양수 vpos rewind가 현재 RowBreak 표의 continuation source
    /// page를 가리키는지 여부. page-top reset은 표 종료이므로 포함하지 않는다.
    pub(in crate::renderer::typeset) source_next_positive_rewind: bool,
    pub(in crate::renderer::typeset) source_terminal_suffix_start: Option<usize>,
    /// Paint와 공유하는 저장 첫 조각 원점(단 위쪽 기준).
    pub(in crate::renderer::typeset) first_fragment_saved_offset: Option<f64>,
    pub(in crate::renderer::typeset) source_text_first_frame_height: Option<f64>,
    pub(in crate::renderer::typeset) source_single_cell_row_frames:
        Option<crate::renderer::float_placement::StoredSingleCellRowFrames>,
    /// Both stored fragment heights independently prove this whole-row boundary.
    pub(in crate::renderer::typeset) source_cellbreak_row_end: Option<usize>,
    /// [#7095] 표 host 다음 문단 첫 줄의 저장 vpos(HU)와 그 문단의 문단 위 간격(px).
    /// 한/글이 끝 조각 뒤에 그 문단을 놓은 자리이며, 끝 조각 상자를 늘리는 상한이다.
    pub(in crate::renderer::typeset) next_para_stored_top: Option<(i32, f64)>,
    /// 고정 선언 높이보다 실측 내용이 크게 넘치는 native HWP5 RowBreak 표가 마지막
    /// continuation fragment에서 URL 각주를 붙일 때의 실제 경계 완화 여부.
    pub(in crate::renderer::typeset) relax_terminal_table_footnote_fit: bool,
    /// 같은 빈 문단의 앞 자리차지 표 뒤에 글줄 한 줄 자리가 없어 이 표가 다음 단/쪽으로
    /// 이월됐다는 이월 시점의 사실. 그 글줄도 함께 밀려 이 표 끝 뒤에 놓이므로, 끝 조각이
    /// 단/쪽을 꽉 채우면 글줄 몫의 다음 단/쪽이 생긴다.
    pub(in crate::renderer::typeset) host_line_trails_table: bool,
    /// [hwpx-cowork] 2026-11-27 G2: 옆 조각 남는 어울림(SQUARE) 표의 빈·공백 호스트 문단
    /// 한 줄 전진 높이(문단 위 간격 + 줄 전진 + 문단 아래 간격, px).
    pub(in crate::renderer::typeset) side_wrap_host_advance: f64,
}

/// [#2424] continuation loop 진입 전에 한번 계산하는 owned 준비 상태.
pub(in crate::renderer::typeset) struct BlockTableContinuationPreparedState {
    pub(in crate::renderer::typeset) data: BlockTableContinuationPreparedData,
    pub(in crate::renderer::typeset) layout_engine: crate::renderer::layout::LayoutEngine,
}

impl std::ops::Deref for BlockTableContinuationPreparedState {
    type Target = BlockTableContinuationPreparedData;
    fn deref(&self) -> &Self::Target {
        &self.data
    }
}

impl std::ops::DerefMut for BlockTableContinuationPreparedState {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.data
    }
}

/// [hwpx-cowork] 2026-11-27 G2: 다음 쪽(단) 대기열(다음 쪽 대기열)에 보관한 표 이어 놓기 갈래.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in crate::renderer::typeset) enum QueuedTableContinuationMode {
    /// 옆 줄 조각이 남는 어울림(SQUARE) 표의 뒤 조각 — 다음 단/쪽 처음(첫 줄보다 먼저)에
    /// 이어 놓고, 그 단/쪽 배치 목록에 배제 상자를 올려 뒤 글이 옆으로 흐르게 한다.
    SideWrapSquare,
    ///
    /// 다음 쪽에서 첫 행을 높이 제한 없이 강제로 놓고, 남은 행은 그다음 쪽 대기열로 넘긴다.
    DeferredTableBreak,
    ///
    /// 문단 기준 자리차지 나뉘는 표(빈 앵커)는 첫 조각을 오프셋 자리에 놓고 그 쪽 배치 목록에 띠(단 전폭)를 올린 뒤 흐름 커서를 앵커 줄
    /// 끝으로 둔다 — 뒤 문단 줄은 띠 위 빈 자리에 들고, 걸린 줄부터 띠 아래(= 다음 쪽). 뒤 조각은 다음 쪽(단) 처음(첫 줄보다 먼저)에
    /// 한 조각씩 놓는다(조각마다 배치 목록에 띠). 한/글 2022 값 mwk6n90e88937c 문단 1: 표 12479(오프셋 10879) 쪽 0~4, 뒤 문단 2~7 첫 줄
    /// 쪽 0 의 2600~11280, 문단 7 둘째 줄 = 쪽 4 끝 조각 아래 17881.
    TopBottomBand,
    /// [hwpx-cowork] 2026-12-08 첫 줄 한/글 차례 — 본문 제한 0(flowWithText=0) 문단 기준 자리차지 표의 공통 대기열.
    /// 첫 조각(또는 단 끝 머리 행 조각)을 지금 자리에 놓은 뒤 흐름은 조각 아래에서 그대로 잇고(host 꼬리 줄·뒤 문단 → 같은 쪽 다음 단),
    /// 뒤 조각은 **다음 쪽의 마지막 단 맨 위**에 한 조각씩 놓는다(쪽마다 한 조각). 한/글 2022 실측(fl_geom g6 · fl_note n4 · fl_col k1~k11):
    /// 첫 조각이 첫 단이든 마지막 단이든, 흐름이 쪽을 떠난 단이 어디든 이어짐은 다음 쪽 마지막 단 y = 바깥 위 여백(2단 x22001, 3단 x29285).
    /// 대기열이 남은 채 쪽 나누기 문단이 오면 이어짐만 든 쪽이 먼저 생긴다(`section/entry.rs`). 1단에서는 단 끝 머리 행 조각에만 쓴다(k10).
    CommonQueue,
}

/// [hwpx-cowork] 2026-11-27 G2: 쪽 상태(`StateView::queued_table_continuations`)에 보관하는
/// 표 이어 놓기 상태(다음 쪽 대기열).
#[derive(Clone)]
pub(in crate::renderer::typeset) struct QueuedTableContinuation {
    pub(in crate::renderer::typeset) para_index: usize,
    pub(in crate::renderer::typeset) control_index: usize,
    pub(in crate::renderer::typeset) cursor: TableContinuationCursor,
    pub(in crate::renderer::typeset) prepared: BlockTableContinuationPreparedData,
    pub(in crate::renderer::typeset) mode: QueuedTableContinuationMode,
    /// 이 조각을 대기열에 넣은 시점의 `(pages.len(), current_column)`. 단/쪽이 바뀌어야 꺼낸다.
    pub(in crate::renderer::typeset) origin_column: (usize, u16),
    /// [hwpx-cowork] 2026-12-08 rel-square r10: 쪽·종이 기준 어울림 나뉘는 표의 옆 대기열 조각(`SideWrapSquare`)도 공통 대기열처럼 **다음 쪽의
    /// 마지막 단**에서 꺼낸다(대기 개체 먼저 놓기 — 'PARA + 본문 제한 1 이 아닌' 비TAC 개체는 공통 대기열). 한/글 2022 실측 fl_rel
    /// d-2col-page-split-f0: 이어진 조각 다음 쪽 둘째 단 x22143 y283(엔진 첫 단 x285 였다). 옆 흐름(첫 조각 옆 뒤 문단)은 옆 대기열 그대로.
    pub(in crate::renderer::typeset) next_page_last_column: bool,
}

impl QueuedTableContinuation {
    /// 다음 쪽의 마지막 단에서만 꺼내는 조각인가(공통 대기열, 또는 쪽·종이 기준 어울림 표의 옆 대기열).
    pub(in crate::renderer::typeset) fn waits_for_next_page_last_column(&self) -> bool {
        self.mode == QueuedTableContinuationMode::CommonQueue || self.next_page_last_column
    }
}

/// [#2424] 한 continuation iteration이 caller-controlled step에 돌려주는 진행 상태.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in crate::renderer::typeset) enum TableContinuationIteration {
    Skipped,
    Emitted,
    /// [hwpx-cowork] 2026-11-27 G2: 이번 조각만 놓고 뒤 조각을 다음 쪽(단) 대기열로 양보했다.
    Yielded,
    Complete,
}

/// [#2424] 각 step이 document/measurement cache에서 다시 빌릴 불변 입력.
/// context에는 borrow를 저장하지 않아 이후 WASM 호출 사이 소유를 막지 않는다.
#[derive(Clone, Copy)]
pub(in crate::renderer::typeset) struct BlockTableContinuationSource<'a> {
    pub(in crate::renderer::typeset) para_index: usize,
    pub(in crate::renderer::typeset) control_index: usize,
    pub(in crate::renderer::typeset) paragraph: &'a Paragraph,
    pub(in crate::renderer::typeset) paragraphs_all: &'a [Paragraph],
    /// [#7677] 마지막 조각 뒤 host 글줄을 예약할 때 쓰는 조합 문단. 재개 작업(host 글 없음)은 빈 슬라이스.
    pub(in crate::renderer::typeset) composed_all: &'a [ComposedParagraph],
    /// 페이지 항목과 부동 배치 속성은 바깥 표의 것으로 보존한다. 다만 빈 1×1
    /// 래퍼는 측정기와 렌더러가 내부 표를 직접 쓰므로, 행 컷 계산도 같은 유효
    /// 표를 사용해야 `MeasuredTable`의 행 수와 컷 대상 행 수가 일치한다.
    pub(in crate::renderer::typeset) table: &'a crate::model::table::Table,
    pub(in crate::renderer::typeset) row_geometry_table: &'a crate::model::table::Table,
    pub(in crate::renderer::typeset) measured_table: &'a MeasuredTable,
    pub(in crate::renderer::typeset) styles: &'a ResolvedStyleSet,
}

/// [#2424] fragment-budget drain의 caller-owned 제어 상태.
/// cursor, budget/step 통계, 비가변 준비값과 shadow page-flow state를 소유한다.
pub(in crate::renderer::typeset) struct BlockTableContinuationContext {
    pub(in crate::renderer::typeset) cursor: TableContinuationCursor,
    pub(in crate::renderer::typeset) fragment_budget: usize,
    pub(in crate::renderer::typeset) steps_completed: usize,
    pub(in crate::renderer::typeset) prepared: BlockTableContinuationPreparedState,
    pub(in crate::renderer::typeset) flow_state: TypesetState,
    /// [hwpx-cowork] 2026-11-27 G2: 조각 하나만 놓고 다음 쪽(단) 대기열로 양보할 모드.
    pub(in crate::renderer::typeset) yield_mode: Option<QueuedTableContinuationMode>,
    /// [hwpx-cowork] 2026-11-27 G2: 직전 `step` 이 `Yielded` 로 양보했는가.
    pub(in crate::renderer::typeset) yielded: bool,
    /// [hwpx-cowork] 2026-11-27 R8T15 Q2·Q3: 조각을 하나도 놓지 않고 표 통째를 다음 쪽(단) 대기열에 맡긴다
    ///
    pub(in crate::renderer::typeset) yield_before_first: bool,
}

/// [#2424] WASM 호출 사이에 보존되는 단일 대형 표 continuation 작업.
///
/// 문서/측정 캐시의 borrow는 저장하지 않고, 매 step마다 좌표로 다시 해석한다.
/// 공개 pagination은 작업 완료 전까지 이 shadow flow state와 분리되어 있다.
pub(crate) struct ResumableTablePaginationJob {
    pub(in crate::renderer::typeset) context: BlockTableContinuationContext,
    // [hwpx-cowork] 처음 양보한 표 조각 하나 안인지, 다음 단을 새로 열어야 하는지 구분한다.
    pub(in crate::renderer::typeset) first_column_pending: bool,
    pub(in crate::renderer::typeset) paragraph_index: usize,
    pub(in crate::renderer::typeset) control_index: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct ResumablePaginationStep {
    pub(crate) fragments_processed: usize,
    pub(crate) complete: bool,
}

impl BlockTableContinuationContext {
    pub(in crate::renderer::typeset) fn new(
        fragment_budget: usize,
        prepared: BlockTableContinuationPreparedState,
        flow_state: TypesetState,
    ) -> Self {
        Self {
            cursor: TableContinuationCursor::default(),
            fragment_budget: fragment_budget.max(1),
            steps_completed: 0,
            prepared,
            flow_state,
            yield_mode: None,
            yielded: false,
            yield_before_first: false,
        }
    }

    pub(in crate::renderer::typeset) fn step<F>(&mut self, mut next: F)
    where
        F: FnMut(
            &BlockTableContinuationPreparedState,
            &mut TypesetState,
            &mut TableContinuationCursor,
        ) -> TableContinuationIteration,
    {
        self.yielded = false;
        if self.is_complete() {
            return;
        }
        self.steps_completed = self.steps_completed.saturating_add(1);
        let step_start_fragments = self.cursor.fragments_emitted;
        loop {
            match next(&self.prepared, &mut self.flow_state, &mut self.cursor) {
                TableContinuationIteration::Skipped => {
                    if self.cursor.row >= self.prepared.row_count {
                        return;
                    }
                }
                TableContinuationIteration::Complete => return,
                TableContinuationIteration::Yielded => {
                    self.yielded = true;
                    return;
                }
                TableContinuationIteration::Emitted => {
                    if self.cursor.row >= self.prepared.row_count
                        || self
                            .cursor
                            .fragments_emitted
                            .saturating_sub(step_start_fragments)
                            >= self.fragment_budget
                    {
                        return;
                    }
                }
            }
        }
    }

    pub(in crate::renderer::typeset) fn is_complete(&self) -> bool {
        self.cursor.row >= self.prepared.row_count
    }

    pub(in crate::renderer::typeset) fn into_flow_state(self) -> TypesetState {
        self.flow_state
    }
}
