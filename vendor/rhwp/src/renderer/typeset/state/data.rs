//! 상태의 불변 관측면. 쓰기 권한은 state 소유자에 한정한다.
use crate::renderer::typeset::{
    ColumnType, DeferredSquarePictureControl, EndnoteParaSource, EndnoteRef,
    FootnoteRef, PageContent, PageItem, PageLayoutInfo, Paragraph, VisibleFloatExclusion,
};
/// [hwpx-cowork] 2026-12-07: 나뉘는 자리차지 표 위(`band_top`)에
/// host 글줄 앞부분 `[0, start_row)` 만 먼저 확정하고 남은 줄 `[start_row, total)` 을 끝 조각 뒤로
/// 이월할 때의 대기 계획. 문단 하나 안에서만 산다.
#[derive(Clone)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub(in crate::renderer::typeset) struct FrameHostLineTail {
    pub(in crate::renderer::typeset) para_index: usize,
    pub(in crate::renderer::typeset) start_row: usize,
    pub(in crate::renderer::typeset) spacing_before: f64,
    pub(in crate::renderer::typeset) plan: crate::renderer::inline_flow::InlineFlowPlan,
    /// [hwpx-cowork] 2026-12-08 표 위에 확정한 앞 줄 `[0, start_row)` 이 참조한 본문 각주(조판 부호 차례).
    /// 표 첫 조각을 낸 뒤에 등록한다 — 단 하나 채우기는 개체 자리(차수별 개체 놓기 → 개체 크기·자리/remaining_height 나뉨)를 줄보다 먼저 정하고, 줄을 받은 뒤
    /// (각주 검사·주석 영역) 그 줄의 각주를 등록한다. 한/글 2022 PDF 실측 fl_ctrl footnote-split: 표 첫 조각 63434 HU(각주 없는
    /// none-split 과 같음), 각주는 같은 쪽 바닥 — 표 끝이 각주 영역과 겹친다.
    pub(in crate::renderer::typeset) head_notes: Vec<usize>,
}

#[derive(Clone)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub(in crate::renderer::typeset) struct StateView {
    pub(super) pending_table_terminal_gap: Option<DeferredTableTerminalGap>,
    /// 완성된 페이지 목록
    #[serde(with = "crate::renderer::page_pool")]
    pub(in crate::renderer::typeset) pages: Vec<PageContent>,
    /// 현재 단에 쌓이는 항목
    pub(in crate::renderer::typeset) current_items: Vec<PageItem>,
    /// 수용한 본문 조각의 (문단, 끝 줄)별 점유 하단·흐름 끝·검증된 저장 축.
    pub(in crate::renderer::typeset) paragraph_fragment_content_bottoms: std::collections::HashMap<
        (usize, usize),
        super::paragraph_fragment::ParagraphFragmentBounds,
    >,
    /// [hwpx-cowork] 통째로 놓은 각주 표시 문단의 (문단, 단 상대 글 하단 — 뒤 줄간격·아래 간격 제외).
    /// 표시 쪽 바닥에 각주 줄이 몇 줄 드는지 잴 때 쓴다(`register_body_footnote`).
    pub(in crate::renderer::typeset) footnote_host_content_bottom: Option<(usize, f64)>,
    /// 현재 단에서 소비된 높이 (px)
    pub(in crate::renderer::typeset) current_height: f64,
    /// 현재 단 시작 시점의 논리 높이 (px)
    pub(in crate::renderer::typeset) current_start_height: f64,
    /// 현재 단에 미주 흐름 항목이 포함되어 있는지 여부
    pub(in crate::renderer::typeset) current_endnote_flow: bool,
    /// [#5699 H1] 이번 단에서 교정 판별이 발동한 표 (para, ctrl) — 단 flush 시
    /// 소속 페이지의 `ladder_band_tables` 로 이관해 렌더러와 판정을 공유한다.
    pub(in crate::renderer::typeset) current_ladder_band_tables: Vec<(usize, usize)>,
    /// 현재 단 인덱스
    pub(in crate::renderer::typeset) current_column: u16,
    /// 단 수
    pub(in crate::renderer::typeset) col_count: u16,
    /// 페이지 레이아웃
    pub(in crate::renderer::typeset) layout: PageLayoutInfo,
    /// 구역 인덱스
    pub(in crate::renderer::typeset) section_index: usize,
    /// 각주 높이 누적
    /// [#4090] Square 어울림 개체가 만든 세로 배제 밴드의 바닥(쪽 기준 px).
    /// 밴드를 벗어나거나 쪽이 끝날 때 흐름을 이 값으로 끌어올린다. 0.0 = 없음.
    pub(in crate::renderer::typeset) square_band_bottom: f64,
    /// Square 배제 밴드의 흐름 기준 상단. 옆 문단의 저장 좌표를 현재 흐름 좌표계로
    /// 옮겨 밴드 바닥을 확장할 때만 사용한다.
    pub(in crate::renderer::typeset) square_band_top: Option<f64>,
    /// Square 배제 밴드 옆에 흡수한 저장 문단의 끝(흐름 좌표). 저장 줄 없는 다음 문단은
    /// 이 펜에서 차선을 이어 흐른다.
    pub(in crate::renderer::typeset) square_band_source_pen: Option<f64>,
    pub(in crate::renderer::typeset) current_footnote_height: f64,
    pub(in crate::renderer::typeset) footnote_placement: crate::model::footnote::FootnotePlacement,
    pub(in crate::renderer::typeset) footnote_frames:
        Vec<crate::renderer::footnote_frames::Reservation>,
    /// [hwpx-cowork] 2026-12-25 지금 여는 쪽에 이어질 본문 줄이 있어, 넘어온 개체 아래에 안 드는 각주를 나누거나 또 미뤄도 되는가
    /// (`advance_for_rest_with_storage` 가 쪽을 여는 동안만 켠다).
    pub(in crate::renderer::typeset) notes_wait_below_frame: bool,
    /// 다음 단 또는 물리 쪽에서 인출할 본문 각주를 문서 순서대로 보관한다.
    pub(in crate::renderer::typeset) deferred_body_footnotes:
        std::collections::VecDeque<super::notes::DeferredBodyFootnote>,
    pub(in crate::renderer::typeset) column_body_notes: super::notes::ColumnBodyNotes,
    /// 지금 배치 중인 문단의 본문 각주와 그 참조가 든 줄. 분할 판정이 앞 줄의
    /// 각주 높이를 뒤 줄보다 먼저 예약하고, 조각 확정 때 그 쪽에 등록한다.
    pub(in crate::renderer::typeset) own_line_notes: Vec<crate::renderer::typeset::OwnLineNote>,
    /// 분할 조각 확정 때 이미 등록한 (문단, 컨트롤) 각주. 컨트롤 순회는 건너뛴다.
    pub(in crate::renderer::typeset) line_registered_notes:
        std::collections::HashSet<(usize, usize)>,
    /// [hwpx-cowork] 2026-11-30 N5 K9e (B): 이 문단(표 끝 조각을 가진 빈 host)의 host 줄을 줄 짓기 틀 길이 문단 개체 고리 끝에서 짓는다
    /// (`emit.rs` 끝 조각이 정하고 `controls/paragraph_flow.rs` 고리 끝이 소비 — 문단 하나 안에서만 산다, 문단 사이에는 늘 `None`).
    pub(in crate::renderer::typeset) frame_host_line_para: Option<usize>,
    /// [hwpx-cowork] 2026-12-07 기록과 줄 상자 겹침: 앞부분 `[0, start_row)` 을 표 위에 확정하고 끝 조각 뒤에
    /// 이어 놓을 host 글줄 꼬리 계획. 문단 하나 안에서만 산다.
    pub(in crate::renderer::typeset) frame_host_line_tail: Option<FrameHostLineTail>,
    /// [hwpx-cowork] 2026-12-07: 첫 행이 이 쪽에 안 들어 통째로 다음 쪽 맨 위로 간 표 아래에서 host 줄을 이을 문단 —
    /// 첫 줄을 표 상자 바로 아래에 둔다(문단 위 간격은 앞 쪽의 문단 시작에서 이미 썼다). `emit.rs` 통째 표 갈래가 정하고
    /// `controls/paragraph_flow.rs` 고리 끝이 소비 — 문단 하나 안에서만 산다.
    pub(in crate::renderer::typeset) frame_host_line_flush_para: Option<usize>,
    /// [Task #1658 v3] 페이지 하단 고정 표(vert=쪽·valign=Bottom, 결재/서명 틀)의
    /// 하단 배타 영역 높이 — 겹침 허용이므로 합이 아닌 max(union). 본문 텍스트는
    /// 이 영역 위까지만 흐른다 (available_height 차감). 페이지 전환 시 리셋.
    pub(in crate::renderer::typeset) current_bottom_fixed_exclusion: f64,
    /// 하단 고정 표 띠의 아래끝(바깥 여백 포함, 본문 흐름 좌표). 하단 고정 표도 자리차지라
    /// 띠 아래 남은 본문에는 글이 흐른다 — 흐름이 이 아래로 내려오면 배타 영역을 풀어
    /// 본문 바닥까지 쓴다(docs#620: 오프셋 39.1mm 위 판권 표 아래 빈 문단·안내 상자).
    pub(in crate::renderer::typeset) current_bottom_fixed_band_bottom: f64,
    /// [hwpx-cowork] 2026-12-22 ups093: 지금 단에서 푼 배타 영역 높이 — 다음 단은 띠 위에서 다시 시작하므로 되돌린다.
    pub(in crate::renderer::typeset) released_bottom_fixed_exclusion: f64,
    /// [#2813] 저장 앵커 줄이 float 스택 아래를 인코딩하는 host 문단: 이 문단의
    /// PartialParagraph(앵커 줄) 아이템을 표들 뒤에 밀어 넣어(한글 문서순) 렌더가
    /// 표를 줄 이후 흐름에 배치하지 않게 한다. 값은 해당 para_idx.
    pub(in crate::renderer::typeset) defer_host_line_item_para: Option<usize>,
    /// 첫 각주 여부
    pub(in crate::renderer::typeset) is_first_footnote_on_page: bool,
    /// 현재 physical page에 실제로 그려질 각주 구분선이 이미 예약됐는가.
    /// 번호 없는 continuation tail은 첫 항목이어도 구분선을 생략할 수 있으므로,
    /// `is_first_footnote_on_page`만으로는 뒤에 오는 일반 note의 separator 비용을
    /// 판정할 수 없다.
    pub(in crate::renderer::typeset) current_page_has_footnote_separator: bool,
    /// 각주 구분선 오버헤드
    pub(in crate::renderer::typeset) footnote_separator_overhead: f64,
    /// 각주 사이 간격
    pub(in crate::renderer::typeset) footnote_between_notes_margin: f64,
    /// 존(zone) y 오프셋 (다단 나누기 시 누적)
    pub(in crate::renderer::typeset) current_zone_y_offset: f64,
    /// 현재 존의 레이아웃 오버라이드
    pub(in crate::renderer::typeset) current_zone_layout: Option<PageLayoutInfo>,
    /// visible text host 의 양수 offset 자리차지 표가 후속 문단을 밀어내는 구간.
    pub(in crate::renderer::typeset) visible_float_exclusions: Vec<VisibleFloatExclusion>,
    /// [#7696] 현재 단에 방출된 쪽·종이 기준 자리차지 그림·도형의 세로 밴드(단 상대).
    /// 문단 시작 판정만 이 밴드를 읽는다 — 표·빈 float·쪽 점유 계상은 그대로 둔다.
    pub(in crate::renderer::typeset) page_anchored_bands: Vec<VisibleFloatExclusion>,
    /// [#7696] 쪽·종이 기준 밴드가 밀어 확정한 문단 시작(단 상대 px). 배치가 같은 값을 쓴다.
    pub(in crate::renderer::typeset) page_band_flow_starts: std::collections::HashMap<usize, f64>,
    /// [hwpx-cowork] 현재 단에서 첫 줄부터 시작한 저장 줄 없는 본문 문단의 시작(단 상대 px).
    /// 쪽·종이 기준 자리차지 개체가 **앵커 앞 문단**의 시작을 덮을 때 그 문단부터 밀기 위해
    /// `register_page_anchored_topbottom_band` 만 읽는다.
    pub(in crate::renderer::typeset) column_generated_para_starts: Vec<(usize, f64)>,
    ///
    /// 보통 층 기록). 그 쪽이 열리면 첫 줄보다 먼저 띠로 넣고(`install_reflow_kept`), 그 개체는 다시 판정하지 않는다
    /// (여기 적힌 개체는 다시 놓지 않음). 구역 고리가 되감아도 유지한다.
    pub(in crate::renderer::typeset) reflow_kept: Vec<PageBandRecord>,
    /// [hwpx-cowork] 2026-11-28 K14ⓟ: 쪽마다 쪽·단 기록(`skeleton/records.rs PageRecord`) — `pages` 와 같은 차례,
    /// 쪽이 열리거나 단이 닫힐 때 그 쪽 것을 다시 싣는다(`sync_page_record`). 아직 아무도 읽지 않는다.
    pub(in crate::renderer::typeset) page_records: Vec<crate::renderer::typeset::skeleton::records::PageRecord>,
    ///
    pub(in crate::renderer::typeset) page_band_preplaced: Vec<PageBandRecord>,
    ///
    /// 낸 개체는 다음 쪽 단 처음에 첫 줄보다 먼저 같은 쪽 자리(세로 오프셋 그대로)에 놓인다. 쪽을 열 때 띠로 넣고 비운다.
    ///
    pub(in crate::renderer::typeset) page_band_queue: Vec<PageBandRecord>,
    /// [hwpx-cowork] 2026-11-26: 흐름 관계 판정이 다시 조판을 낸 개체 — 구역 고리가 받아 그 쪽 처음 사본으로 되돌린다.
    pub(in crate::renderer::typeset) reflow_request: Option<PageBandRecord>,
    /// [hwpx-cowork] 2026-11-26 R4P3: 구역 고리가 쥔 다시 조판 사본의 쪽 — 지금 쪽을 처음부터 다시 할 수 있는지(`reflow_ready`).
    pub(in crate::renderer::typeset) reflow_snapshot_pages: Option<ReflowSnapshotPages>,
    /// 현재 쪽에 실제 배치된 그림의 점유 영역(용지 좌표). 다음 단에도 간섭할 수 있다.
    /// [hwpx-cowork] 2026-11-25 R4A: 쪽 배치 목록 — 앞 문단 개체까지 줄 조각과
    /// 겹침 피하기가 이 목록 하나를 읽는다. 예전 `side_wrap_exclusions`(어울림 배제 지도)를 대신한다.
    pub(in crate::renderer::typeset) placement_list:
        crate::renderer::page_placement_list::PagePlacementList,
    /// [hwpx-cowork] 2026-11-26 R7A: 이 단에서 낸 표 조각 기록(`emit_table_fragment` 가 씀). 단을 닫을 때
    /// 그 단의 표 항목 기록(`ColumnContent::placement_records`)에 옮기고 비운다.
    pub(in crate::renderer::typeset) table_fragments:
        std::collections::HashMap<(usize, usize), crate::renderer::pagination::TableFragmentRecord>,
    /// [hwpx-cowork] 2026-12-23 이 단에 놓은 새 구조의 표 조각. `table_fragments` 와 같은 자리에서 단 내용에 옮기고 비운다.
    pub(in crate::renderer::typeset) table_pieces: std::collections::HashMap<
        (usize, usize),
        std::sync::Arc<crate::renderer::pagination::PlacedPiece>,
    >,
    /// [#8282] 저장 줄 없는 host 의 배제 영역. 한/글이 그 개체 둘레로 뒤 문단을 조판한 적이
    /// 없으므로 뒤 문단의 저장 줄은 이 개체를 증언하지 않는다.
    pub(in crate::renderer::typeset) unwitnessed_side_wraps:
        std::collections::BTreeSet<(usize, usize)>,
    pub(in crate::renderer::typeset) inline_placements: std::collections::HashMap<
        (usize, usize),
        crate::renderer::float_placement::InlineBoxPlacement,
    >,
    pub(in crate::renderer::typeset) inline_flow_plans:
        std::collections::HashMap<usize, crate::renderer::inline_flow::InlineFlowPlan>,
    /// 재조판 문단의 확정 간격/원점을 현재 단과 함께 전달한다.
    pub(in crate::renderer::typeset) computed_paragraphs:
        std::collections::HashMap<usize, crate::renderer::composer::ComposedParagraph>,
    /// [hwpx-cowork] 2026-12-27 이 단의 줄과 개체를 놓을 때의 흐름(`ColumnContent::flow_tops`).
    pub(in crate::renderer::typeset) flow_tops:
        std::collections::HashMap<(usize, crate::renderer::pagination::FlowPart), f64>,
    /// [#7330] 현재 단에서 확정한 자리차지 표가 민 host 첫 글줄의 남은 앞 간격.
    pub(in crate::renderer::typeset) float_pushed_line_spacings:
        std::collections::HashMap<usize, crate::renderer::float_placement::FloatPushedFirstLine>,
    pub(in crate::renderer::typeset) stored_paragraph_flow_ends:
        std::collections::HashMap<usize, f64>,
    /// 쪽 상단의 첫 문단이 이미 예약한 저장 앞 간격.
    pub(in crate::renderer::typeset) stored_column_top_spacings:
        std::collections::HashMap<usize, crate::renderer::float_placement::StoredColumnTopSpacing>,
    pub(in crate::renderer::typeset) paragraph_float_placements: std::collections::HashMap<
        (usize, usize),
        crate::renderer::float_placement::ParagraphFloatPlacement,
    >,
    /// 단 상대 TAC 물리 하단. 저장 host 높이와 별개로 다음 어울림 후보 줄을 제한한다.
    pub(in crate::renderer::typeset) inline_box_flow_bottom: f64,
    /// native HWP5 page-tail Square 그림을 다음 physical page의 시작에 넣는 큐.
    /// 단일 컬럼·caption 보유 picture 형상으로 한정한다.
    pub(in crate::renderer::typeset) deferred_next_page_square_pictures:
        Vec<DeferredSquarePictureControl>,
    /// [hwpx-cowork] 쪽에 다 들어가지 않아 나눈 각주의 뒤 조각 — 다음 쪽 각주 영역에 놓는다.
    pub(in crate::renderer::typeset) deferred_next_page_footnotes:
        Vec<(crate::renderer::pagination::FootnoteRef, f64)>,
    /// 현재 호스트를 남기고 다음 쪽의 저장 상단 프레임만 이월한다.
    pub(in crate::renderer::typeset) deferred_next_page_stored_frames:
        Vec<crate::renderer::typeset::DeferredStoredFrameControl>,
    /// 본문은 현재 단에 남고 개체 상자만 바로 다음 단으로 넘어간다.
    pub(in crate::renderer::typeset) deferred_next_column_stored_frames:
        Vec<crate::renderer::typeset::DeferredStoredFrameControl>,
    /// [hwpx-cowork] 2026-12-24 새 길로 놓을, 아직 한 조각도 못 놓은 표(`record_queue`).
    #[serde(with = "crate::renderer::page_pool::absent")]
    pub(in crate::renderer::typeset) queued_record_tables: Vec<super::record_queue::QueuedRecordTable>,
    /// [hwpx-cowork] 2026-12-27 새 길 표의 뒤에서 다음 단을 기다리는 옛 길의 자리차지 그림·도형.
    #[serde(with = "crate::renderer::page_pool::absent")]
    pub(in crate::renderer::typeset) frames_behind: Vec<super::frames_behind::FrameBehind>,
    /// [hwpx-cowork] 2026-12-25 이 쪽에 자리가 정해졌지만 아직 열리지 않은 단에 실을 새 길 조각(쪽 대기열·다시 조판이 남긴 것).
    #[serde(with = "crate::renderer::page_pool::absent")]
    pub(in crate::renderer::typeset) waiting_pieces: Vec<super::record_queue::SeatedPiece>,
    /// 이 쪽의 배치 목록에 든 새 길 6종 표.
    pub(in crate::renderer::typeset) free_records: Vec<(usize, usize)>,
    /// [hwpx-cowork] 2026-12-26 이 쪽에 놓인 저장 문단의 어울림 그림·도형(`saved_sides`)과, 지금 문단이 들어서기 앞의 위끝(단 위끝 기준 px).
    pub(in crate::renderer::typeset) saved_sides: Vec<super::saved_sides::SavedSide>,
    pub(in crate::renderer::typeset) paragraph_top: Option<(usize, f64)>,
    /// 지금 띠의 단을 맞추는 걸음, 다음에 여는 띠의 걸음, 되돌아가 다시 채울 걸음.
    pub(in crate::renderer::typeset) band_fill: Option<super::band_fill::BandFill>,
    pub(in crate::renderer::typeset) next_band_fill: Option<super::band_fill::BandFill>,
    /// [hwpx-cowork] 2026-12-27 되돌아와 다음 단에서 시작할 '다음 문단과 함께' 묶음의 첫 문단(`section/keep_chain.rs`).
    pub(in crate::renderer::typeset) keep_break: Option<usize>,
    pub(in crate::renderer::typeset) band_refill: Option<super::band_fill::BandFill>,
    /// [hwpx-cowork] 2026-12-26 줄을 다 놓지 못하고 단을 넘기는 문단. 그 문단의 나뉜 표가 앞 단의 마지막 항목이어도 이 단의 첫 줄은 그 문단의 이어지는 줄이다.
    pub(in crate::renderer::typeset) owing_lines: Option<usize>,
    /// [hwpx-cowork] 2026-12-24 자리를 기다리는 새 길 표의 칸 안 각주(`record_notes`).
    #[serde(with = "crate::renderer::page_pool::absent")]
    pub(in crate::renderer::typeset) record_notes: Vec<super::record_notes::RecordNote>,
    /// 새 쪽에 이어 놓을 표 조각이 있다 — 위 각주는 그 조각 아래에 선다. 단을 바꾸는 동안만 참이다.
    pub(in crate::renderer::typeset) record_piece_first: bool,
    /// [hwpx-cowork] 2026-12-25 앞 쪽에서 넘어온 본문 각주가 새 길 표 아래를 기다리는 쪽(`pages.len()`). 쪽이 바뀌면 저절로 풀린다.
    pub(in crate::renderer::typeset) body_notes_below_tables: Option<usize>,
    /// 저장 그림 상단 예약은 흐름에 반영하고 그림 항목은 단 확정 시 앞에 붙인다.
    pub(in crate::renderer::typeset) page_start_stored_frames:
        Vec<crate::renderer::typeset::DeferredStoredFrameControl>,
    /// 다음 physical page의 flush 시점에만 앞에 붙일 Square picture.
    /// `current_items`에 즉시 넣으면 out-of-flow 그림이 문단 fit/vpos 상태를 바꾸어
    /// p1356 뒤 본문을 한 쪽 더 분할한다. layout 순서에는 앞에 있어야 하지만,
    /// typeset 흐름 항목으로는 보이면 안 된다.
    pub(in crate::renderer::typeset) page_start_square_pictures: Vec<DeferredSquarePictureControl>,
    /// [hwpx-cowork] #8842: overlapping, page-sized pictures that resume one
    /// per physical page. They leave the beside-text lane intact.
    pub(in crate::renderer::typeset) pending_picture_pile: Vec<(usize, usize)>,
    pub(in crate::renderer::typeset) picture_pile_next: usize,
    pub(in crate::renderer::typeset) page_start_pile_picture: Option<(usize, usize)>,
    /// 표 조판 중 fragment별로 각주를 등록한 source 키. caller의 기존 표 완료 뒤
    /// 일괄 등록을 건너뛰어 중복을 막는다.
    pub(in crate::renderer::typeset) fragment_queued_table_footnotes:
        std::collections::HashSet<(usize, usize)>,
    /// [Task #1755] 이월 전 쪽에 host 텍스트 줄을 PartialParagraph 로 pre-emit 한 문단 —
    /// layout 의 마지막 fragment 뒤 host 렌더 억제 신호(PaginationResult 로 전달).
    pub(in crate::renderer::typeset) pre_emitted_host_paras: std::collections::HashSet<usize>,
    /// [#2015] pre-emit 한 host 텍스트의 실제 높이(px). vert_offset(para_start 기준)를
    /// current_height(=para_start+host_h) 기준으로 환산할 때 감액분으로 쓴다. typeset 예산과
    /// layout(table_partial.rs) 배치가 동일 감액을 적용해 정합한다.
    pub(in crate::renderer::typeset) pre_emitted_host_heights:
        std::collections::HashMap<usize, f64>,
    /// [#7418] 같은 host 글의 **내용** 높이(px) — 마지막 줄의 줄간격을 뺀 값. 표는 그
    /// 줄간격 띠 안까지 올라올 수 있다(문단 상단 + max(오프셋, 이 값)).
    pub(in crate::renderer::typeset) pre_emitted_host_content_heights:
        std::collections::HashMap<usize, f64>,
    /// [#2403] 소스분기 질의 표면 — 단일 소유, typeset 진입 시 set. 종전 4필드의
    /// 시멘틱 승계: hwp3_layout()=HWP3→HWP5 변환본(widow 방지 등 variant 분기,
    /// Task #1007) / hwp3_native_layout()=원본 HWP3 (저장 LINE_SEG 계약) /
    /// hwpx_stored_layout()=HWPX 원본 (빈 앵커 TAC 표 host_line_spacing 미가산,
    /// Task #1147) / hwp5_origin_hwpx()=rhwp HWP5→HWPX 산출물 (HWP5 저장 행높이·
    /// pagination marker 보존).
    pub(in crate::renderer::typeset) profile: crate::model::provenance::LayoutCompatibilityProfile,
    /// 문서 전체에 실제 저장 LineSeg가 있는지 여부. HWP5-origin CFB라도 LineSeg가 전부
    /// 비어 있으면 저장 vpos 기반 흐름이 아니라 재조판 흐름으로 취급한다.
    pub(in crate::renderer::typeset) has_stored_line_segs: bool,
    /// [Task #362] 한컴 빈 줄 감추기 옵션 (SectionDef bit 19). true 이면 페이지 시작에서
    /// overflow 유발하는 빈 paragraph 최대 2개까지 height=0 처리.
    pub(in crate::renderer::typeset) hide_empty_line: bool,
    /// [Task #362] 현재 페이지에서 감춘 빈 줄 수 (페이지마다 reset, 최대 2).
    pub(in crate::renderer::typeset) hidden_empty_lines: u32,
    /// 숨긴 첫 줄로 달라진 물리 쪽 경계가 저장 경계와 다시 맞을 때까지 유지한다.
    pub(in crate::renderer::typeset) hidden_line_reflow_active: bool,
    /// [Task #362] 감춘 빈 줄이 적용된 페이지 인덱스 (페이지 변경 감지용)와 단.
    pub(in crate::renderer::typeset) hidden_empty_page_idx: (usize, u16),
    /// [Task #362] hide_empty_line 으로 감춘 paragraph 인덱스 (PaginationResult 에 포함).
    pub(in crate::renderer::typeset) hidden_empty_paras: std::collections::HashSet<usize>,
    /// [Task #836] 미주 목록 (섹션별 수집, 문서 끝에 렌더).
    pub(in crate::renderer::typeset) endnotes: Vec<EndnoteRef>,
    #[serde(skip)] // 미주가 있는 구역은 묶지 않는다.
    pub(in crate::renderer::typeset) endnote_paragraphs: Vec<Paragraph>,
    pub(in crate::renderer::typeset) endnote_para_sources: Vec<EndnoteParaSource>,
    /// 현재 구역의 본문 다음에 등록되는 가상 미주 문단 범위의 시작.
    pub(in crate::renderer::typeset) endnote_para_base: Option<usize>,
    /// [hwpx-cowork] 2026-12-27 미주가 시작한 단(쪽 순번, 단)과 그 단 안의 y(px). 뒤 단의 미주는 단 맨 위부터다(`object_sheets`).
    pub(in crate::renderer::typeset) endnote_top: Option<((usize, u16), f64)>,
    pub(in crate::renderer::typeset) endnote_measured_tables:
        Vec<crate::renderer::height_measurer::MeasuredTable>,
    /// [Task #1246] 현재 섹션 미주의 between-notes 마진(HU, 0=미적용). HeightCursor 가 미주 사이
    /// min-gap 보정에 사용. 모든 경계에서 동일한 섹션 설정값이므로 스칼라로 보관.
    pub(in crate::renderer::typeset) endnote_between_notes_hu: i32,
    /// 현재 섹션 미주의 정규화된 "구분선 위" 마진(HU).
    pub(in crate::renderer::typeset) endnote_separator_above_hu: i32,
    /// 현재 섹션 미주의 정규화된 "구분선 아래" 마진(HU).
    pub(in crate::renderer::typeset) endnote_separator_below_hu: i32,
    /// [Task #362] Square wrap 표의 column_start (HU). -1 = 비활성. 후속 같은 cs/sw paragraph 흡수용.
    pub(in crate::renderer::typeset) wrap_around_cs: i32,
    /// [Task #362] Square wrap 표의 segment_width (HU). -1 = 비활성.
    pub(in crate::renderer::typeset) wrap_around_sw: i32,
    /// [Task #362] Square wrap 표가 있는 paragraph 인덱스 (WrapAroundPara 에 기록).
    pub(in crate::renderer::typeset) wrap_around_table_para: usize,
    /// 비-TAC Picture/Shape Square wrap: any_seg_matches만으로 후속 문단 판정 허용.
    /// 그림의 lineseg는 첫 seg cs=0일 수 있어 전체 seg 중 하나라도 일치하면 흡수.
    pub(in crate::renderer::typeset) wrap_around_any_seg: bool,
    /// [#6175] 밴드가 호스트 문단의 저장 사다리가 아니라 어울림 개체의 기하에서
    /// 유도됐다 — 개체 종류(묶음 포함)와 무관하게 뒤따르는 문단을 개체 옆으로 흘린다.
    pub(in crate::renderer::typeset) wrap_around_derived_band: bool,
    /// [#1955] 글뒤로/글앞으로(BehindText/InFrontOfText) 비-TAC 표 anchor 문단.
    /// 이 wrap 은 본문 플로우를 소비하지 않으므로(한글: 후속 문단이 anchor 쪽에
    /// 남음), 직후의 빈 후행 문단들을 anchor 첫 fragment 단에 소급 흡수한다.
    /// 비어있지 않은 문단/새 표/쪽나누기를 만나면 해제.
    pub(in crate::renderer::typeset) behind_float_table_para: Option<usize>,
    /// [#1955] 글뒤로 표 후행 빈 문단의 보류 흡수 목록. 표 fragment 는 지연 flush
    /// 되므로 흡수 시점에는 anchor 첫 fragment 단을 찾을 수 없다 — 페이지 확정 후
    /// (최종 flush 뒤) 첫 fragment 단에 일괄 부착한다.
    pub(in crate::renderer::typeset) behind_pending_absorbs:
        Vec<crate::renderer::pagination::WrapAroundPara>,
    /// [Task #362] 현재 단에서 표 옆에 배치되는 wrap-around paragraphs.
    /// flush_column 에서 ColumnContent 로 전달.
    pub(in crate::renderer::typeset) current_column_wrap_around_paras:
        Vec<crate::renderer::pagination::WrapAroundPara>,
    /// [Task #604 R3] 현재 단의 wrap text 문단 ↔ anchor 메타데이터.
    /// wrap_around state machine 매칭 시 등록. flush_column 에서 ColumnContent 로 전달.
    pub(in crate::renderer::typeset) current_column_wrap_anchors:
        std::collections::HashMap<usize, crate::renderer::pagination::WrapAnchorRef>,
    /// [Task #702] 현재 zone 의 ColumnType (Normal/Distribute/Parallel).
    /// process_multicolumn_break 에서 새 ColumnDef 매칭 시 갱신.
    /// Distribute 다단의 짧은 컬럼 vpos-reset 검출 임계값 완화에 사용.
    pub(in crate::renderer::typeset) current_zone_column_type: ColumnType,
    /// HWP3-origin 흐름에서는 vpos 보정에서 spacing_before 사전 차감을 생략한다(#1116).
    pub(in crate::renderer::typeset) skip_spacing_before_prededuct: bool,
    /// [hwpx-cowork] 2026-12-22 ups093: 첫 줄이 앞 쪽에 들지 않아 통째 넘어간 문단의 새 시작 (문단, 쪽, 단, 흐름 y). 개체 넘침 판정의 앵커
    /// 자리(`section.rs picture_host_origin`)는 문단을 놓기 전에 잡으므로 넘어간 문단은 이 값을 쓴다.
    pub(in crate::renderer::typeset) moved_para_start: Option<(usize, usize, u16, f64)>,
    /// [hwpx-cowork] 2026-12-22 ups093: 본문이 끝난 뒤의 배출 — 남은 이월 그림은 줄 세우지 않고 모두 같은 다음 쪽 맨 위에 놓는다.
    pub(in crate::renderer::typeset) body_exhausted: bool,
}

/// [hwpx-cowork] 2026-11-26 R4P3: 쪽·종이 기준 자리차지 개체 하나의 쪽 배치 기록(띠는 단 상대 px).
#[derive(Clone, Debug, PartialEq)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub(in crate::renderer::typeset) struct PageBandRecord {
    /// 놓은 쪽(`pages.len()` — 1부터).
    pub(in crate::renderer::typeset) page: usize,
    pub(in crate::renderer::typeset) para_index: usize,
    pub(in crate::renderer::typeset) control_index: usize,
    /// [hwpx-cowork] 2026-11-26 R6A: 0 = 그 조판 부호 자신, n ≥ 1 = 그 조판 부호(글상자·표) 안 n 번째 그릇 밖 쪽·종이 기준
    /// 자리차지 개체(`float_placement::nested_escaped_page_objects` 차례 — 목록 안 개체의 쪽 배치 목록 기록).
    pub(in crate::renderer::typeset) nested: usize,
    pub(in crate::renderer::typeset) top: f64,
    pub(in crate::renderer::typeset) bottom: f64,
    /// [hwpx-cowork] 2026-11-30 K9d: 띠(`top`·`bottom`)의 축 — 기록을 만든 영역의 단 기준 y(`current_zone_y_offset`, px). 같은 쪽 단
    /// 정의 전환 뒤 영역에서 판정한 기록을 쪽 처음(다시 조판·다음 쪽 대기열)으로 옮길 때 쓴다.
    pub(in crate::renderer::typeset) zone_offset: f64,
    /// [hwpx-cowork] 2026-12-08 rel-square r5: 쪽·종이 기준 어울림 표의 기록이면 그 차지 상자(쪽 절대 HU, textFlow 정책) — 다시 조판(재조판 신호)이
    /// 남길 때 단 전폭 띠가 아니라 쪽 배치 목록의 어울림 상자로 넣는다(앞 줄은 옆으로 깎임 — 기록과 줄 상자 겹침). 그 밖의 기록은 None.
    pub(in crate::renderer::typeset) square: Option<crate::renderer::layout_frame::FrameExclusion>,
    /// [hwpx-cowork] 2026-12-25 새 길로 놓은 자유 표(제한 끔·쪽/종이 기준)의 조각 — 띠도 상자도 아니라 조각째 남긴다. 다시 조판에서 처음 자리 그대로 맨 먼저 놓인다.
    #[serde(skip)]
    pub(in crate::renderer::typeset) kept: super::record_queue::KeptPiece,
}

impl PageBandRecord {
    /// 쪽 처음 영역(단 기준 y 0)의 축으로 옮긴 기록 — 쪽 다시 조판·다음 쪽 처음 대기 개체는 쪽 맨 위 영역에서 다시 돈다.
    pub(in crate::renderer::typeset) fn at_page_start(self) -> Self {
        Self { top: self.top + self.zone_offset, bottom: self.bottom + self.zone_offset, zone_offset: 0.0, ..self }
    }
}

///
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(in crate::renderer::typeset) enum PageBandVerdict {
    /// 0 — 그대로 놓음(띠는 앵커 첫 줄보다 먼저).
    Place,
    ///
    Reflow,
    /// 넘김 + 붙들기 — 개체는 다음 쪽 대기열, 앵커 줄에서 쪽을 넘긴다.
    NextPageWithAnchor,
    ///
    NextPage,
}

#[derive(Clone, Debug)]
pub(in crate::renderer::typeset) struct PageBandJudgement {
    pub(in crate::renderer::typeset) verdict: PageBandVerdict,
    pub(in crate::renderer::typeset) record: PageBandRecord,
}

/// [hwpx-cowork] 2026-11-26 R4P3: 구역 고리가 쥔 다시 조판 사본 두 벌의 쪽(마지막 것이 그 쪽 처음인지).
#[derive(Clone, Copy, Debug, PartialEq)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub(in crate::renderer::typeset) struct ReflowSnapshotPages {
    pub(in crate::renderer::typeset) last_page: usize,
    pub(in crate::renderer::typeset) last_fresh: bool,
    pub(in crate::renderer::typeset) prev_page: Option<usize>,
}

impl ReflowSnapshotPages {
    /// 쪽 `page` 를 처음부터 다시 조판할 사본이 있는가 — 그 쪽 처음에 남긴 사본이거나 앞 쪽 사본(그 쪽까지 같은 길로 다시 감).
    pub(in crate::renderer::typeset) fn covers(&self, page: usize) -> bool {
        self.last_page < page
            || (self.last_page == page && self.last_fresh)
            || self.prev_page.is_some_and(|prev| prev < page)
    }
}

#[derive(Clone)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub(super) struct DeferredTableTerminalGap {
    pub(super) para_index: usize,
    pub(super) control_index: usize,
    pub(super) flow_end: f64,
    pub(super) page_index: usize,
    pub(super) column_index: u16,
}

#[cfg(test)]
mod reflow_snapshot_pages_tests {
    use super::ReflowSnapshotPages;

    // [hwpx-cowork] 2026-11-26 R4P3: 다시 조판으로 쪽 N 을 처음부터 다시 조판할 사본 — 그 쪽 처음 사본이거나 앞 쪽 사본(같은 길로 다시 와서 그 쪽을 연다).
    #[test]
    fn covers_page_start_or_earlier_page() {
        let fresh = ReflowSnapshotPages { last_page: 3, last_fresh: true, prev_page: Some(2) };
        assert!(fresh.covers(3));
        assert!(fresh.covers(4));
        // 그 쪽에 이미 글이 있는 사본이면 앞 쪽 사본으로 간다.
        let mid = ReflowSnapshotPages { last_page: 3, last_fresh: false, prev_page: Some(2) };
        assert!(mid.covers(3));
        let only_mid = ReflowSnapshotPages { last_page: 3, last_fresh: false, prev_page: None };
        assert!(!only_mid.covers(3));
        assert!(only_mid.covers(4));
        // 구역 처음(쪽 0 — 아직 쪽이 없음) 사본은 모든 쪽을 덮는다.
        let start = ReflowSnapshotPages { last_page: 0, last_fresh: true, prev_page: None };
        assert!(start.covers(1));
    }
}
