//! [hwpx-cowork] 2026-11-28 표 조각 K10a·K10a-2: 표 조각 기록
//! (조각 상자·행 기록·칸 조각)의 꼴과 생산자.
//!
//! **꼴은 하나다**(이 파일이 생산자). 예전 `pagination.rs` 의 R7A `TableFragmentRecord`(조각 상자: 위끝·높이)와 K10a 의
//! `TablePieceRecord`(행·칸 조각)를 이 `TableFragmentRecord` 하나로 합쳤고 `pagination.rs`(단)는 다시 내보내기만 한다.
//!
//! **길도 하나다**: 쪽 나눔이 조각을 낼 때(`continuation/fragment/emit.rs record_table_fragment` — 그 조각의 `PageItem` 을 만든 바로
//! 뒤, 단에 넣기 전) [`fragment_record`] 가 이 기록을 만들고, 상태의 `record_table_fragment` → 단을 닫을 때
//! `ColumnContent::placement_records[(문단, 조판 부호)].fragment` → 그리기 `LayoutEngine` 의 배치 기록으로 간다(R7A 상자가 가던 길 그대로).
//! 그래서 `table_piece` 밖에서 이어 놓는 조각(대기열 이어 놓기 `continuation/job.rs`)도 같은 기록을 갖는다. 두 번째 사본은 없다 —
//! `table_piece` 는 반환 `ret` 만 쪽 내용에서 읽는다(아래 [`EmitMark`]).
//!
//! 구조 정리 2단계 ⓟ(결과 그대로): 이 기록의 새 칸(`ret`·`rows`·`cells`)은 아직 아무도 읽지 않는다. 그리기는 지금처럼 위끝·높이만 견준다
//! (`page_placement_list::table_fragment_check`). 판단은 하지 않고 이미 정해진 값을 옮겨 적기만 한다:
//! - `rows[].height_hu`: 조각 항목이 그리기에 넘기는 행 높이 그대로(조각 행 높이 `fragment_row_heights` 가 있으면 그것, 없으면 측정
//!   행 높이, 첫 행·끝 행은 `start_row_height_override`·`end_row_height_override`). 행 아래끝 확정(U = max(b, K) 또는 H)과의 대조·바꿈은
//!   2단계 ⓒ(K10b — 그리기가 이 칸을 읽을 때).
//! - `cells[]`: 이 조각에 걸친 칸마다 칸 조각. 줄 범위 `[cut_start, cut_end)` 는 그리기 `layout/table_partial.rs` 가 같은 조각
//!   항목에서 고르는 순서 그대로 읽는다 — ① 걸침 칸 몫 `straddle_page_bands[].fragment_cut`(쪽 나눔이 이 조각에 정한 창), ② 나뉜 행
//!   (`cell_cut_window` — 행 공간 `start_cut`·`end_cut` 은 그 행 `row_span == 1` 칸의 col 차례, 블록 공간은 `rowspan_block_range`
//!   블록 칸의 (행, col) 차례), ③ 나뉘지 않은 칸은 내용 전부. 그리기가 그 자리에서 높이로 다시 재는 칸(행 단위·칸 단위 표의 걸침
//!   칸 — `rowbreak_straddle_cut_units`, 나뉜 행이라도 시작 쪽이 컷에 자리가 없거나 끝 컷이 없는 병합 칸)은 정해진 값이 없어
//!   `cut_resolved == false`(범위는 0..끝)로 남긴다. `used_height_hu`(조각 사용 높이)는 칸 생산 — K10b(2026-11-28)부터 줄 범위를 정한
//!   칸은 여기서 칸 `cell_piece_used_height_hu` 로 채우고, 못 정한 칸만 비운다.
//!
//!   것, 표 항목을 하나도 못 냈으면 '첫 행도 못 둠'(대기열·다음 쪽). '놓임' 갈래는 아직 가르지 않는다.
//! - 제목 행 반복(이어지는 조각 머리에 다시 그리는 제목 행)은 이 조각의 행 기록에 넣지 않는다.


/// 행 기록 — 이 조각에 든 행 하나.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub struct RowRecord {
    pub row: u16,
    /// 이 조각에서 그 행의 위끝(쪽 절대 HU — 조각 상자 위끝 + 앞 행 높이 + 칸 간격).
    pub top_hu: i32,
    /// 이 조각에서 그 행의 높이(HU). 지금 값 = 조각 항목이 그리기에 넘기는 행 높이(머리 주석).
    pub height_hu: i32,
    /// [`ROW_CONTINUES`] = 그 행이 다음 조각으로 이어짐.
    pub flags: u8,
}
crate::storage::clone_copy!(RowRecord);

/// 칸 조각 — 이 조각에 걸친 칸 하나.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub struct CellPieceRecord {
    /// 행 공간 표(`row_cursor_is_nested` 면 펼친 안쪽 표)의 `cells` 차례.
    pub cell: u32,
    /// 칸이 시작하는 행.
    pub row: u16,
    /// 그 행에서 시작하는 칸들의 원본 차례 안 몇째인가.
    pub cell_index_in_row: u16,
    /// colAddr.
    pub slot: u16,
    /// 조각 번호(= 이 기록의 `index`).
    pub piece: u32,
    /// `CELL_*` 깃발.
    pub flags: u8,
    /// 이 조각이 담은 칸 내용의 첫 유닛(앞 조각까지 쓴 유닛 수).
    pub cut_start: usize,
    /// 이 조각이 담은 칸 내용의 끝 유닛(제외). `None` = 내용 끝까지.
    pub cut_end: Option<usize>,
    /// 줄 범위를 쪽 나눔이 정한 값에서 읽었는가 — 그리기가 높이로 다시 재는 칸은 `false`(범위는 0..끝, 머리 주석).
    pub cut_resolved: bool,
    /// 칸 조각 사용 높이 — 칸 생산. 아직 비어 있다(K10b).
    pub used_height_hu: Option<i32>,
}
crate::storage::clone_copy!(CellPieceRecord);

/// [hwpx-cowork] 2026-11-26 R7A · 2026-11-28 K10a-2: 표 조각 하나(표 배치 기록 — 조각마다 하나, 쪽 배치 목록에 걸림).
/// 좌표는 쪽 절대 HU, 표 본체(테두리 틀 — 위 캡션·바깥 여백 제외) 기준. `index` 는 그 표의 몇째 조각인가(0부터).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub struct TableFragmentRecord {
    pub index: u32,
    pub start_row: u32,
    pub end_row: u32,
    pub top_hu: i32,
    pub height_hu: i32,
    ///
    pub ret: i8,
    /// 행·칸 기록의 행 공간이 펼친 안쪽 표인가(`PageItem::PartialTable::row_cursor_is_nested`).
    pub row_cursor_is_nested: bool,
    /// 행 기록 — 이 조각에 든 행.
    pub rows: Vec<RowRecord>,
    /// 칸 조각 — 이 조각에 걸친 칸.
    pub cells: Vec<CellPieceRecord>,
}
crate::storage::clone_fields!(TableFragmentRecord, {index, start_row, end_row, top_hu, height_hu, ret, row_cursor_is_nested, rows, cells});


