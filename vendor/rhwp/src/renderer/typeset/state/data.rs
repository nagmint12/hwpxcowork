//! 상태의 불변 관측면. 쓰기 권한은 state 소유자에 한정한다.
use crate::renderer::typeset::{
    ColumnType, DeferredSquarePictureControl, DeferredTableControl, EndnoteParaSource, EndnoteRef,
    FootnoteRef, PageContent, PageItem, PageLayoutInfo, Paragraph, VisibleFloatExclusion,
};
/// 후속 원본 줄로 확인하기 전의 실제 문단 소비. 단 밖으로 공개하지 않는다.
#[derive(Clone)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub(super) struct PendingParagraphOrigin {
    pub(super) paragraph_index: usize,
    pub(super) spacing_before: f64,
    pub(super) flow_start: f64,
    pub(super) flow_end: f64,
}
///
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
    pub(in crate::renderer::typeset) deferred_table_successor_start: Option<usize>,
    pub(super) pending_table_terminal_gap: Option<DeferredTableTerminalGap>,
    /// 완성된 페이지 목록
    #[serde(with = "crate::renderer::page_pool")]
    pub(in crate::renderer::typeset) pages: Vec<PageContent>,
    /// 현재 단에 쌓이는 항목
    pub(in crate::renderer::typeset) current_items: Vec<PageItem>,
    /// 이전 본문 밖의 저장 글줄을 이어받으며 이미 연 쪽 경계의 (문단, 시작 컷).
    pub(in crate::renderer::typeset) stored_paragraph_boundary_carry: Option<(usize, usize)>,
    /// 수용한 본문 조각의 (문단, 끝 줄)별 점유 하단·흐름 끝·검증된 저장 축.
    pub(in crate::renderer::typeset) paragraph_fragment_content_bottoms: std::collections::HashMap<
        (usize, usize),
        super::paragraph_fragment::ParagraphFragmentBounds,
    >,
    /// 축소된 본문 프레임에서 실제 빈 줄을 이어받은 저장 쪽 경계.
    pub(in crate::renderer::typeset) saved_empty_run: Option<super::empty_run::SavedEmptyRun>,
    /// [hwpx-cowork] 통째로 놓은 각주 표시 문단의 (문단, 단 상대 글 하단 — 뒤 줄간격·아래 간격 제외).
    /// 표시 쪽 바닥에 각주 줄이 몇 줄 드는지 잴 때 쓴다(`register_body_footnote`).
    pub(in crate::renderer::typeset) footnote_host_content_bottom: Option<(usize, f64)>,
    /// 현재 단에서 소비된 높이 (px)
    pub(in crate::renderer::typeset) current_height: f64,
    /// 현재 단 시작 시점의 논리 높이 (px)
    pub(in crate::renderer::typeset) current_start_height: f64,
    /// 첫 물리 쪽의 모든 단이 공유하는 인증된 저장 시작 밴드.
    pub(in crate::renderer::typeset) stored_initial_column_band: f64,
    /// 현재 단에 미주 흐름 항목이 포함되어 있는지 여부
    pub(in crate::renderer::typeset) current_endnote_flow: bool,
    /// [#5886] 현재 단에 문단-사이 compact 되감김을 넣었으면, 이후 문단도
    /// 렌더 순차 적층이 용지 밖으로 나가는지 시뮬한다.
    pub(in crate::renderer::typeset) column_had_compact_endnote_rewind: bool,
    /// [Task #1082] 현재 단에서 마지막으로 배치된 본문 FullParagraph 의 bottom vpos (HU,
    /// 섹션 절대값). 미주 vpos-delta 누적의 첫 항목 base 시드용. 단 advance 시 None.
    pub(in crate::renderer::typeset) prev_body_bottom_vpos: Option<i32>,
    /// [#2279] 현재 단의 flow 과소 누계 (px) — 문단 place 시 flow_advance_height 가
    /// spacing_after/trailing ls 를 트림한 차액(total_height − advance)의 합.
    /// 렌더러(layout)와 한글은 이 성분을 가산하므로, footer(발신명의) fit 판정의
    /// 렌더-정합 좌표 복원용. 단 advance 시 0.
    pub(in crate::renderer::typeset) flow_underrun: f64,
    /// [compat 2024] 이번 단에서 자리차지 표 앵커 문단의 선행 앵커 줄 세그를
    /// 흐름에서 회수한 양(px 누계). hangul2024_layout 에서만 쌓이며, 저장 vpos
    /// 되감김 쪽-경계 신호를 재적합으로 덮을 자격 판정에 쓴다 — 회수가 없던
    /// 쪽에서는 되감김 신호를 그대로 존중해 여타 문서 동작을 바꾸지 않는다.
    pub(in crate::renderer::typeset) hangul2024_reclaimed: f64,
    /// [compat 2024] 저장 리셋/되감김 신호를 덮은 빈 문단의 인덱스 — 그 문단만
    /// place 적합을 우회해 쪽 하단 여백으로 흘린다(이웃 빈 문단까지 흘리면
    /// 2024 보다 한 문단 과적재, idx22 실측).
    pub(in crate::renderer::typeset) hangul2024_spill_para: Option<usize>,
    /// [#2279 pi78] 이 문서에서 저장 ladder 의 host spacing 누락 서명(OMIT)이
    /// 검출됐는가 — 기계생성 압축 ladder 문서군 판별(문서 단위, 리셋 없음).
    /// 분할 진입 첫 줄 full-advance 요구는 이 문서군에만 적용한다.
    pub(in crate::renderer::typeset) stored_ladder_spacing_omitted: bool,
    /// [#2279 OMIT-eager] 구역 시작 사전 스캔으로 확정한 fresh-재계산 문서군
    /// (spacing-누락 스텝 + 본문 텍스트 쪽 리셋 + segless 본문 문단 동시 보유).
    /// 페이지말 빈 문단 재배치·sa 스냅 보존 규칙은 이 판별에만 발동한다 —
    /// lazy(#2383) 공유 플래그에 얹으면 저장 흐름 신뢰 문서(sample16 #2158 핀)
    /// 까지 번져 +1 회귀.
    pub(in crate::renderer::typeset) omit_fresh_recalc_doc: bool,
    /// [#5699 H1] 이 쪽에서 사다리-미계상 표 밴드 교정으로 확보한 흐름 바닥(px).
    /// 후속 문단의 저장 vpos 후방 스냅이 교정분을 되돌리지 못한다. 쪽 단위 리셋.
    pub(in crate::renderer::typeset) ladder_band_floor: f64,
    /// [#8948] 같은 문단 블록 표가 측정 높이로 자라 흐름 끝을 TAC 상한보다 실제로 밀어 올린
    /// 쪽(`pages.len()` 기준). 그 쪽 다음 쪽에서만 옛 저장 쪽 경계를 넘침으로 건넌 것으로 본다.
    pub(in crate::renderer::typeset) block_table_growth_page: Option<usize>,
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
    /// 현재 큐 예약은 실제 배치와 같은 본문 하단 앵커를 사용한다.
    pub(in crate::renderer::typeset) current_footnote_body_bottom_reserved: bool,
    /// 현재 쪽은 그림 표시가 있는 앞쪽에서 이월된 HWPX 각주 본문을 소유한다.
    pub(in crate::renderer::typeset) deferred_hwpx_note_body: bool,
    /// [hwpx-cowork] 2026-11-30 표 조각 K9e (B): 이 문단(표 끝 조각을 가진 빈 host)의 host 줄을 줄 짓기 틀 길이 문단 개체 고리 끝에서 짓는다
    /// (`emit.rs` 끝 조각이 정하고 `controls/paragraph_flow.rs` 고리 끝이 소비 — 문단 하나 안에서만 산다, 문단 사이에는 늘 `None`).
    pub(in crate::renderer::typeset) frame_host_line_para: Option<usize>,
    /// [hwpx-cowork] 2026-12-07 기록과 줄 상자 겹침: 앞부분 `[0, start_row)` 을 표 위에 확정하고 끝 조각 뒤에
    /// 이어 놓을 host 글줄 꼬리 계획. 문단 하나 안에서만 산다.
    pub(in crate::renderer::typeset) frame_host_line_tail: Option<FrameHostLineTail>,
    /// [hwpx-cowork] 2026-12-08 첫 줄 한/글 차례: 공통 대기열(`CommonQueue`)에 맡긴 표 뒤 host 줄 `(para_index, 꼬리)` — 표 단계(`step.rs`)가
    /// 정하고 문단 개체 고리 끝(`controls/paragraph_flow.rs`)이 줄마다 수용하며 단을 넘길 때 대기열을 꺼낸다. 문단 하나 안에서만 산다.
    pub(in crate::renderer::typeset) queue_host_tail:
        Option<(usize, crate::renderer::typeset::paragraph::metrics::FormattedHostTail)>,
    /// [hwpx-cowork] 2026-12-07: `place_frame_host_objects` 가 나뉘는 자리차지 표 위에 host 줄(전체 또는 앞부분)을
    /// 확정할 때 정한 표 바깥 위끝 `(para_index, control_index, band_top_px)` — 첫 조각 예산·그리기가 같은 원점을 쓴다.
    pub(in crate::renderer::typeset) frame_host_table_band_top: Option<(usize, usize, f64)>,
    ///
    /// 첫 줄을 표 상자 바로 아래에 둔다(문단 위 간격은 앞 쪽의 문단 시작에서 이미 썼다). `emit.rs` 통째 표 갈래가 정하고
    /// `controls/paragraph_flow.rs` 고리 끝이 소비 — 문단 하나 안에서만 산다.
    pub(in crate::renderer::typeset) frame_host_line_flush_para: Option<usize>,
    /// [Task #1658 v3] 페이지 하단 고정 표(vert=쪽·valign=Bottom, 결재/서명 틀)의
    /// 하단 배타 영역 높이 — 겹침 허용이므로 합이 아닌 max(union). 본문 텍스트는
    /// 이 영역 위까지만 흐른다 (available_height 차감). 페이지 전환 시 리셋.
    pub(in crate::renderer::typeset) current_bottom_fixed_exclusion: f64,
    /// [Task #1658 v3] 이 페이지에서 하단 고정 표가 소비했을 저장-flow 높이 누계.
    /// 한글 저장 vpos 는 하단 틀도 문서순으로 누적하므로, 후속 틀의 vpos 동기화
    /// (#1611) 시 이 값을 차감해야 본문 텍스트 끝 위치가 복원된다.
    pub(in crate::renderer::typeset) bottom_fixed_consumed_flow: f64,
    /// 하단 고정 표 띠의 아래끝(바깥 여백 포함, 본문 흐름 좌표). 하단 고정 표도 자리차지라
    /// 띠 아래 남은 본문에는 글이 흐른다 — 흐름이 이 아래로 내려오면 배타 영역을 풀어
    /// 본문 바닥까지 쓴다(docs#620: 오프셋 39.1mm 위 판권 표 아래 빈 문단·안내 상자).
    pub(in crate::renderer::typeset) current_bottom_fixed_band_bottom: f64,
    /// [hwpx-cowork] 2026-12-22 ups093: 지금 단에서 푼 배타 영역 높이 — 다음 단은 띠 위에서 다시 시작하므로 되돌린다.
    pub(in crate::renderer::typeset) released_bottom_fixed_exclusion: f64,
    /// [#2279 footer-오염] 이 페이지에 PAGE-앵커(vertRelTo=Page, vertAlign=Top)
    /// 절대배치 비-TAC 표가 배치됐는가. 이 표들의 저장 vpos 누적은 절대 위치
    /// 산물이라 본문 흐름과 무관하게 부풀며(36496000 pi3: 저장 스텝 +482px vs
    /// 흐름 +143px), 이후 footer 의 저장 vpos 동기화(target_y)를 오염시킨다.
    /// 켜져 있으면 footer 는 stored 동기화 없이 흐름 좌표로 판정한다.
    pub(in crate::renderer::typeset) page_has_page_abs_top_table: bool,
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
    /// 다단 첫 페이지 여부
    pub(in crate::renderer::typeset) on_first_multicolumn_page: bool,
    /// Task #321: col 0 상단의 body-wide TopAndBottom 표/도형이 차지하는 높이 (px).
    /// col 1 이상으로 advance 시 zone_y_offset에 반영.
    pub(in crate::renderer::typeset) pending_body_wide_top_reserve: f64,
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
    /// [hwpx-cowork] 2026-12-21 ups093 fl_reltb: 쪽 기준 띠 표(`float_placement::page_band_table`)를 글 침범·붙들기 판정 = 0(그대로 놓음)으로 판정한
    /// 쪽 — (문단, 쪽 `pages.len()`). 앵커 줄이 띠에 걸려 띠 아래로 밀리다 쪽을 넘쳐 앵커 문단이 다음 쪽으로 가도 표는 판정한 쪽에
    /// 남는다(한/글 2022 실측 fl_reltb a-bottom-h20000-n23·d-bottom-h40000-n13: 표 그 쪽, 앵커 다음 쪽 0). 쪽을 지나도 남긴다.
    pub(in crate::renderer::typeset) band_table_place_pages: Vec<(usize, usize)>,
    ///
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
    /// [hwpx-cowork] 2026-11-26 R7A: 표마다 지금까지 낸 조각 수(조각 번호).
    pub(in crate::renderer::typeset) table_fragment_counts: std::collections::HashMap<(usize, usize), u32>,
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
    pub(in crate::renderer::typeset) paragraph_origins:
        std::collections::HashMap<usize, crate::renderer::pagination::ParagraphOrigin>,
    pub(super) pending_paragraph_origins: Vec<PendingParagraphOrigin>,
    pub(in crate::renderer::typeset) host_compositions: std::collections::HashMap<
        usize,
        std::sync::Arc<crate::renderer::composer::ComposedParagraph>,
    >,
    pub(in crate::renderer::typeset) stored_paragraph_flow_ends:
        std::collections::HashMap<usize, f64>,
    /// 쪽 상단의 첫 문단이 이미 예약한 저장 앞 간격.
    pub(in crate::renderer::typeset) stored_column_top_spacings:
        std::collections::HashMap<usize, crate::renderer::float_placement::StoredColumnTopSpacing>,
    pub(in crate::renderer::typeset) paragraph_float_placements: std::collections::HashMap<
        (usize, usize),
        crate::renderer::float_placement::ParagraphFloatPlacement,
    >,
    /// [#7330] 현재 단에서 확정한 자리차지 표가 민 host 첫 글줄의 남은 앞 간격.
    pub(in crate::renderer::typeset) float_pushed_line_spacings:
        std::collections::HashMap<usize, crate::renderer::float_placement::FloatPushedFirstLine>,
    /// 단 상대 TAC 물리 하단. 저장 host 높이와 별개로 다음 어울림 후보 줄을 제한한다.
    pub(in crate::renderer::typeset) inline_box_flow_bottom: f64,
    /// 같은 문단의 선행 RowBreak 표가 continuation 을 만들 때 후행 co-anchored 표를
    /// 후속 섹션 블록 뒤로 잠시 미루기 위한 큐.
    pub(in crate::renderer::typeset) deferred_table_controls: Vec<DeferredTableControl>,
    /// 같은 호스트의 부동 개체만 다음 단으로 이월하고 현재 단 본문은 계속 채운다.
    pub(in crate::renderer::typeset) deferred_column_shapes: Vec<(
        usize,
        usize,
        crate::renderer::typeset::controls::shape_flow::TableHostShapeFlow,
    )>,
    /// native HWP5 page-tail Square 그림을 다음 physical page의 시작에 넣는 큐.
    /// 단일 컬럼·caption 보유 picture 형상으로 한정한다.
    pub(in crate::renderer::typeset) deferred_next_page_square_pictures:
        Vec<DeferredSquarePictureControl>,
    /// [hwpx-cowork] 쪽에 다 들어가지 않아 나눈 각주의 뒤 조각 — 다음 쪽 각주 영역에 놓는다.
    pub(in crate::renderer::typeset) deferred_next_page_footnotes:
        Vec<(crate::renderer::pagination::FootnoteRef, f64)>,
    /// 이어지는 쪽에서 저장 reset 으로 끝낸 문단 조각 (문단, 시작 줄). 그 조각 안 표시의
    /// 본문 각주는 조각 경계 판정이 이미 계상했으므로 표시가 놓인 쪽에 둔다.
    pub(in crate::renderer::typeset) stored_reset_note_fragments: Vec<(usize, usize)>,
    /// 현재 호스트를 남기고 다음 쪽의 저장 상단 프레임만 이월한다.
    pub(in crate::renderer::typeset) deferred_next_page_stored_frames:
        Vec<crate::renderer::typeset::DeferredStoredFrameControl>,
    /// 본문은 현재 단에 남고 개체 상자만 바로 다음 단으로 넘어간다.
    pub(in crate::renderer::typeset) deferred_next_column_stored_frames:
        Vec<crate::renderer::typeset::DeferredStoredFrameControl>,
    /// [hwpx-cowork] 2026-11-27 G2: 다음 쪽(단) 대기열(다음 쪽 대기열)에 보관한 표 이어 놓기 상태.
    /// 옆 조각 남는 어울림 표 뒤 조각과 `pageBreak=TABLE` 첫 행 > 쪽 붙든 표가 같은 대기열을 쓴다.
    #[serde(with = "crate::renderer::page_pool::absent")] // 조용한 사본은 비어 있다(`is_quiet`).
    pub(in crate::renderer::typeset) queued_table_continuations:
        Vec<crate::renderer::typeset::QueuedTableContinuation>,
    /// Source paragraph -> first physical page after its deferred object.
    pub(in crate::renderer::typeset) deferred_source_frame_body_pages:
        std::collections::HashMap<usize, usize>,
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
    /// RowBreak 표의 남은 cell-footnote를 새 physical page에 먼저 예약했는가.
    /// 호출자 루프가 표 host의 저장 VPOS를 다시 기록하지 않고, 새 page 본문은
    /// 독립한 VPOS cursor로 시작하도록 하는 1회 신호다.
    pub(in crate::renderer::typeset) reset_vpos_after_queued_table_footnote_page: bool,
    /// [Task #1753] 지연 이월되는 visible-host 자리차지 표 직전에 현재 쪽 잔여 공간으로
    /// 선행 배치(prefill)된 후속 문단들 — 메인 루프에서 스킵.
    pub(in crate::renderer::typeset) prefilled_paras: std::collections::HashSet<usize>,
    /// 떠 있는 표 앞에서 이미 소비한 후속 문단의 줄 끝. 다음 조각은 여기서 재개한다.
    pub(in crate::renderer::typeset) prefilled_line_prefixes:
        std::collections::HashMap<usize, usize>,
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
    /// [Task #359] 다음 pi 가 vpos-reset 가드를 발동할 예정 → 현재 pi 의 fit 안전마진 비활성화.
    /// 단독 항목 페이지 발생 차단용.
    pub(in crate::renderer::typeset) skip_safety_margin_once: bool,
    /// 다음 저장 vpos-reset 직전 tail의 실제 저장 line bounds. 현재 flow와 저장 bottom의
    /// 차이만 다음 문단의 fit allowance로 쓴다.
    pub(in crate::renderer::typeset) tail_saved_bounds_once: Option<(f64, f64)>,
    /// #2439: 단일 양수-offset 빈 호스트 RowBreak 표 뒤 일반 문단의 1회 엄격 fit.
    /// 이 문단은 표의 실제 painted bottom 뒤에서 시작하므로 저장 page-tail 예외와
    /// trailing line-spacing 트림을 적용하지 않는다.
    pub(in crate::renderer::typeset) strict_plain_text_fit_after_empty_host_float_once: bool,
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
    /// [Task #362] 감춘 빈 줄이 적용된 페이지 인덱스 (페이지 변경 감지용).
    pub(in crate::renderer::typeset) hidden_empty_page_idx: usize,
    /// [Task #362] hide_empty_line 으로 감춘 paragraph 인덱스 (PaginationResult 에 포함).
    pub(in crate::renderer::typeset) hidden_empty_paras: std::collections::HashSet<usize>,
    /// [#6146] 저장 vpos 리셋으로 다음 쪽에 넘어가는 문단의 **자리차지 밴드**를 떠나는
    /// 쪽의 흐름 말미에 남긴 (문단, 컨트롤) 집합. 컨트롤 순회에서 다시 배치하지 않는다.
    pub(in crate::renderer::typeset) page_tail_spilled_floats:
        std::collections::HashSet<(usize, usize)>,
    /// [Task #836] 미주 목록 (섹션별 수집, 문서 끝에 렌더).
    pub(in crate::renderer::typeset) endnotes: Vec<EndnoteRef>,
    #[serde(skip)] // 미주가 있는 구역은 묶지 않는다.
    pub(in crate::renderer::typeset) endnote_paragraphs: Vec<Paragraph>,
    /// 실제 줄 높이·간격을 다시 계산한 미주 문단의 목록 내 인덱스와
    /// 같은 전진 안에서 끝줄 내용 높이가 이미 소비한 후행 간격(HU).
    /// 이 문단의 저장 단 컷은 이전 세로 배치의 캐시이므로 실제 fit을 우선한다.
    pub(in crate::renderer::typeset) reissued_endnote_rows: std::collections::HashMap<usize, i32>,
    pub(in crate::renderer::typeset) endnote_para_sources: Vec<EndnoteParaSource>,
    /// 현재 구역의 본문 다음에 등록되는 가상 미주 문단 범위의 시작.
    pub(in crate::renderer::typeset) endnote_para_base: Option<usize>,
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
    /// 밴드를 연 host 의 저장 사다리가 host 줄만 전진했다. 표 상자 옆의 뒤 문단은 띠에
    /// 흡수되지 않고 자기 높이를 소비한다.
    pub(in crate::renderer::typeset) wrap_around_stored_flow: bool,
    /// 표 배치가 host 줄만 전진시킨 host 문단. 이 문단이 여는 밴드가 위 상태를 받는다.
    pub(in crate::renderer::typeset) stored_flow_wrap_host: Option<usize>,
    /// [#6175] 밴드가 호스트 문단의 저장 사다리가 아니라 어울림 개체의 기하에서
    /// 유도됐다 — 개체 종류(묶음 포함)와 무관하게 뒤따르는 문단을 개체 옆으로 흘린다.
    pub(in crate::renderer::typeset) wrap_around_derived_band: bool,
    /// [#1955] 글뒤로/글앞으로(BehindText/InFrontOfText) 비-TAC 표 anchor 문단.
    /// 이 wrap 은 본문 플로우를 소비하지 않으므로(한글: 후속 문단이 anchor 쪽에
    /// 남음), 직후의 빈 후행 문단들을 anchor 첫 fragment 단에 소급 흡수한다.
    /// 비어있지 않은 문단/새 표/쪽나누기를 만나면 해제.
    pub(in crate::renderer::typeset) behind_float_table_para: Option<usize>,
    /// [#4533 HWP3] 현재 문단 다음 문단의 첫 저장 lineseg vpos — 자리차지
    /// 밴드 비예약(사다리 증거) 판별용. 문단 루프 머리에서 세팅.
    pub(in crate::renderer::typeset) next_para_first_stored_vpos: Option<i32>,
    /// [#7548] 다음 문단 저장 첫 줄의 차선 증거(어울림 표 옆 시작 판정).
    pub(in crate::renderer::typeset) next_para_lane_probe:
        Option<crate::renderer::float_placement::StoredLineLaneProbe>,
    /// [#5870] 다음 문단이 빈 host 자리차지 표 앵커인가 — 빈-host float 의
    /// 물리-사다리 여분 가산 발동 조건. 문단 루프 머리에서 세팅.
    pub(in crate::renderer::typeset) next_para_is_empty_float_table_anchor: bool,
    /// [#6312] 다음 문단이 개체 없는 실텍스트 본문인가 — 글 있는 자리차지 host
    /// 줄 상자 가산의 사다리 게이트.
    pub(in crate::renderer::typeset) next_para_is_plain_text: bool,
    /// [#1955] 글뒤로 표 후행 빈 문단의 보류 흡수 목록. 표 fragment 는 지연 flush
    /// 되므로 흡수 시점에는 anchor 첫 fragment 단을 찾을 수 없다 — 페이지 확정 후
    /// (최종 flush 뒤) 첫 fragment 단에 일괄 부착한다.
    pub(in crate::renderer::typeset) behind_pending_absorbs:
        Vec<crate::renderer::pagination::WrapAroundPara>,
    /// [#4514] 이 문단의 overlay 표가 #703 Shape 단축(흐름 소비 0)으로 배치되었음.
    /// 이 앵커는 #1955 흡수를 arming 하지 않는다 — 흡수의 전제("표가 fragment 로
    /// 플로우를 이미 소비")가 성립하지 않아, 후행 빈 문단이 유일한 흐름 공간이다
    /// (sample1-repro 저장 사다리: 필러가 각자 줄 높이만큼 전진해 표 높이를 채움.
    /// 흡수하면 갭이 어느 쪽에도 계상되지 않아 후속 표가 겹침 — 8쪽 555.5px).
    pub(in crate::renderer::typeset) overlay_shape_shortcut_para: Option<usize>,
    /// [#4568] 쪽 하단을 넘는 overlay 표의 **다음 단/쪽으로 넘길 잔여 행** 대기열.
    ///
    /// overlay 표는 흐름 소비가 0 이라 앵커 쪽에서 다음 쪽 항목을 바로 push 할 수 없다
    /// (다음 쪽은 이후 문단이 흐름을 넘길 때 비로소 생긴다). 그래서 앵커 쪽에서
    /// 행과 셀 유닛의 내용 컷·잔여 점유를 적어 두고, 단/쪽이 열릴 때 방출한다.
    /// 앵커 컷과 같은 소유 유닛을 `OverlayContinuation`으로 보존한다.
    ///
    /// [#5792] `reserve_px` 는 잔여 행이 새 쪽 흐름에서 예약해야 할 높이다 — 뒤따르는
    /// 흐름이 그 자리를 스스로 만드는 형상(#4514 필러 문단)에서는 0 이다.
    pub(in crate::renderer::typeset) pending_overlay_continuations:
        Vec<crate::renderer::pagination::OverlayContinuation>,
    /// [#4568] 현재 단에 이어 그릴 overlay 잔여 행 목록. `flush_column` 에서
    /// `ColumnContent::overlay_continuations` 로 옮긴다.
    pub(in crate::renderer::typeset) current_column_overlay_continuations:
        Vec<crate::renderer::pagination::OverlayContinuation>,
    /// [#4568] 현재 단의 overlay 표 앵커 컷 — `(para, ctrl, cut)`.
    pub(in crate::renderer::typeset) current_column_overlay_cuts:
        Vec<(usize, usize, crate::renderer::pagination::OverlayCut)>,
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
    /// [Task #853] 현재 zone 의 "디자인 spacing"(px) — 1단 ColumnDef 의 `간격` 값.
    /// 한컴은 1단 ColumnDef 의 `간격`(가로 단 간격이지만 1단이라 무의미)을 zone 진입
    /// 세로 간격으로 쓴다(shortcut.hwp 1쪽 헤더 띠 = 10mm). zone 전환 시
    /// (이전 zone 디자인 spacing /2) + (새 zone 디자인 spacing /2) 를 zone_y_offset 에
    /// 더한다. 다단(2+) ColumnDef 의 `간격`은 가로 간격이므로 0 으로 둔다.
    pub(in crate::renderer::typeset) current_zone_design_spacing_px: f64,
    pub(in crate::renderer::typeset) current_zone_plain_text: bool,
    /// [Task #1027 Stage D] 컬럼 단위 vpos 스냅 상태 (렌더러 build_single_column 정합).
    /// current_height 상대공간(col_area_y=0)에서 HeightCursor 를 구동한다.
    pub(in crate::renderer::typeset) vpos_page_base: Option<i32>,
    pub(in crate::renderer::typeset) vpos_lazy_base: Option<i32>,
    /// 단 첫 수용 항목의 저장 축. 활성 page/lazy 기준이 소거돼도 paint와 같은
    /// 새 축 판정에 사용하며, HeightCursor가 종료한 결과도 그대로 보존한다.
    pub(in crate::renderer::typeset) vpos_stored_column_origin: Option<(i32, f64)>,
    /// [#2243] page_base 가 **저장**(비합성) lineseg 에서 왔는지. 저장-앵커 사다리는
    /// 저장 lineseg 없는 문단(생성기 누락 — 한글 fresh 재계산으로 성장 가능)을
    /// 만나면 연속성이 깨지므로 dirty 판단에 쓴다.
    pub(in crate::renderer::typeset) vpos_page_base_stored: bool,
    /// [#2243] 저장-앵커 사다리에 저장 lineseg 없는 문단이 끼어 dirty — 이후
    /// 사다리 역스냅(backward)은 fresh 성장분을 뭉갤 수 있어 금지(전방만 허용).
    pub(in crate::renderer::typeset) vpos_ladder_dirty: bool,
    /// 저장 행을 재조판해 줄인 높이. 같은 쪽의 뒤 저장 vpos도 이만큼 이동한다.
    pub(in crate::renderer::typeset) vpos_compacted_stored_delta: f64,
    /// 저장 vpos 스냅(VPOS_CORR)을 마친 문단 시작 커서 `(문단, y)`.
    /// 측정 누적의 sb·trailing_ls drift 가 걷힌 실제 앞 커서다.
    pub(in crate::renderer::typeset) vpos_snapped_flow_start: Option<(usize, f64)>,
    /// [hwpx-cowork] 2026-11-30 K9e 갈래 1: 들머리 스냅 앞의 진행 y `(문단, y)` — 앞 문단 끝(되돌릴 꼬리 트림 포함). 자기 자리차지 개체가 첫 줄을
    /// 민 저장 줄 문단은 저장 첫 줄 vpos 가 문단 위가 아니다(#7351 표 host 와 같은 뜻) — 줄 고리 계획(`typeset_inline_flow`)이 이 값에서 시작한다.
    pub(in crate::renderer::typeset) vpos_snap_pre_flow: Option<(usize, f64)>,
    /// 공통 vpos 질의가 현재 문단에서 거절한 저장 원점 `(문단, source HU)`.
    pub(in crate::renderer::typeset) rejected_stored_forward_origin: Option<(usize, i32)>,
    pub(in crate::renderer::typeset) vpos_prev_layout_para: Option<usize>,
    pub(in crate::renderer::typeset) vpos_prev_partial_table: bool,
    /// 컬럼 시작 시점의 current_height (page_path anchor — 렌더러 col_anchor_y 대응).
    pub(in crate::renderer::typeset) vpos_col_anchor: f64,
    /// HWP3-origin 흐름에서는 vpos 보정에서 spacing_before 사전 차감을 생략한다(#1116).
    pub(in crate::renderer::typeset) skip_spacing_before_prededuct: bool,
    /// [#6753] 직전 문단이 `#2279 ①` 트림으로 흐름에서 뺀 `spacing_before`(px).
    /// lazy 기준 역산이 그 트림분을 기준점에 싣지 않도록 `HeightCursor` 로 넘긴다.
    pub(in crate::renderer::typeset) vpos_prev_trimmed_sb_px: f64,
    /// [hwpx-cowork] 2026-11-04 직전 통 문단이 흐름에서 뺀 간격 전체(total − advance, px). 쪽(단)에 저장 기준이 하나도
    /// 없어 스냅이 복원하지 못하면 `vpos_snap_current_height` 가 되돌린다.
    pub(in crate::renderer::typeset) vpos_prev_flow_trim_px: f64,
    /// [hwpx-cowork] 2026-11-29 K9d(n40 위): 아직 아무도 되돌리지 않은 통 문단 꼬리 트림의 합(px) — 이어진 통 문단들이 흐름에서 뺀
    /// `total − advance` 를 더하고, 저장 기준이 있는 vpos 스냅(그 스냅의 y 가 한/글 저장 줄의 진행 y 다)·단 처음·조각·계획 길이 비운다.
    /// 계획 길의 진행 y(줄 자리 y = 앞 문단 끝, 저장 vpos 를 따르지 않음)는 `current_height + 이 값`이다. 앞 문단 하나만 보는
    /// `vpos_prev_flow_trim_px` 는 스냅이 이미 되돌린 몫까지 다시 더했고(number-bullet +660·mwmovzmt +1040 → 127→130쪽), 다단처럼
    /// 스냅이 없는 단에서는 그 앞 문단들의 몫을 잃었다(mwypiy −692).
    pub(in crate::renderer::typeset) vpos_pending_flow_trim_px: f64,
    /// [hwpx-cowork] 2026-12-22 ups093: 첫 줄이 앞 쪽에 들지 않아 통째 넘어간 문단의 새 시작 (문단, 쪽, 단, 흐름 y). 개체 넘침 판정의 앵커
    /// 자리(`section.rs picture_host_origin`)는 문단을 놓기 전에 잡으므로 넘어간 문단은 이 값을 쓴다.
    pub(in crate::renderer::typeset) moved_para_start: Option<(usize, usize, u16, f64)>,
    /// [hwpx-cowork] 2026-12-22 ups093: 본문이 끝난 뒤의 배출 — 남은 이월 그림은 줄 세우지 않고 모두 같은 다음 쪽 맨 위에 놓는다.
    pub(in crate::renderer::typeset) body_exhausted: bool,
    /// [hwpx-cowork] 2026-11-29 K9d: 들머리 vpos 스냅이 저장 기준(쪽·지연 원점)으로 흐름을 한/글 저장 진행 y 에 맞춘 문단 — 계획 길이
    /// 그 문단의 시작을 진행 y 로 믿어도 되는 증거(`typeset/inline_flow.rs` 의 시작 증언 판정).
    pub(in crate::renderer::typeset) vpos_snap_witnessed_para: Option<usize>,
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
