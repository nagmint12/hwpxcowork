//! [hwpx-cowork] 2026-11-25 R4A: 쪽 배치 목록 — 쪽 하나에 놓인 떠 있는 개체 기록의 목록 하나(
//! 열쇠 = 층 → zOrder → 끼운 차례로 끼움)의 쪽 나눔 쪽 단일 출처. 같은 쪽의 앞 문단 개체까지
//! 줄 조각과 겹침 피하기가 모두 이 목록을 읽는다.
//! 근거:~,
//!
//!
//! 좌표는 쪽 절대 HU(줄 조각 배제 `FrameExclusion` 과 같은 좌표계)다.

use crate::model::control::Control;
use crate::model::shape::{CommonObjAttr, TextWrap, VertRelTo};
use crate::renderer::layout_frame::FrameExclusion;
use std::ops::Range;

/// 개체 배치 방식(HWP 개체 공통 속성 비트 21–23). HWPX 의 TIGHT·THROUGH 는 가져오기에서 어울림(0)이 된다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub(crate) enum PlacedWrap {
    Square,
    TopAndBottom,
    BehindText,
    InFrontOfText,
}

crate::storage::clone_copy!(PlacedWrap);

impl PlacedWrap {
    pub(crate) fn from_text_wrap(wrap: TextWrap) -> Self {
        match wrap {
            TextWrap::Square | TextWrap::Tight | TextWrap::Through => Self::Square,
            TextWrap::TopAndBottom => Self::TopAndBottom,
            TextWrap::BehindText => Self::BehindText,
            TextWrap::InFrontOfText => Self::InFrontOfText,
        }
    }

    /// 글 뒤·글 앞은 줄을 막지 않고 겹침 피하기에서 밀지도 밀리지도 않는다.
    fn is_layered(self) -> bool {
        matches!(self, Self::BehindText | Self::InFrontOfText)
    }

    ///
    fn layer(self) -> i8 {
        match self {
            Self::BehindText => -1,
            Self::InFrontOfText => 1,
            _ => 0,
        }
    }
}

/// 쪽 배치 목록의 기록 하나(배치 기록 배치 기록 의 x·y·차지 상자 + 개체 속성 몇 개).
#[derive(Debug, Clone, PartialEq)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub(crate) struct PlacedObject {
    /// 문서 순서 열쇠(목록 → 문단 → 문단 안 글자 자리 — 같은 문단에서는 조판 부호 차례).
    pub(crate) para_index: usize,
    pub(crate) control_index: usize,
    /// 끼운 차례(쪽 배치 목록 끼우기 동률).
    pub(crate) seq: u32,
    pub(crate) z_order: i32,
    pub(crate) wrap: PlacedWrap,
    /// 세로 기준 문단 + 본문 제한(flowWithText) — 겹침 피하기의 대상·면제 판정.
    pub(crate) para_flow: bool,
    pub(crate) allow_overlap: bool,
    /// 차지 상자(바깥 여백·캡션·그림자 포함, 쪽 절대 HU).
    pub(crate) horizontal: Range<i32>,
    pub(crate) vertical: Range<i32>,
    /// 줄 조각이 피할 배제(어울림 = 차지 상자 + textFlow 정책, 자리차지 = 단 전폭 띠). 없으면 줄을 막지 않는다.
    pub(crate) line: Option<FrameExclusion>,
    /// [hwpx-cowork] 2026-11-28 구조 정리 K11a: 이 개체의 차지 상자 기록(occupied_box 크기·바깥 여백 네 칸·캡션·그림자,
    /// vertical_offset 세로 오프셋) — 생산자 `object_alignment::object_box_hu` 하나가 `TypesetState::fill_object_boxes`(개체 `object_records.rs`)로
    /// 쓴다. 2단계 ⓟ — 아직 아무도 읽지 않는다(K11b). 끼울 때는 비어 있다(`None`).
    pub(crate) object_box: Option<crate::renderer::object_alignment::ObjectBox>,
}

crate::storage::clone_fields!(PlacedObject, {
    para_index, control_index, seq, z_order, wrap, para_flow, allow_overlap, horizontal, vertical, line, object_box
});

/// 놓을 개체(아직 목록에 없음)의 겹침 피하기 입력.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct PlacementCandidate {
    pub(crate) para_index: usize,
    pub(crate) control_index: usize,
    pub(crate) wrap: PlacedWrap,
    pub(crate) para_flow: bool,
    pub(crate) allow_overlap: bool,
    pub(crate) horizontal: Range<i32>,
    pub(crate) vertical: Range<i32>,
}

impl PlacementCandidate {
    /// 공통 속성에서 대상 조건을 읽는다. 차지 상자(쪽 절대 HU)는 부른 쪽이 준다.
    pub(crate) fn from_common(
        para_index: usize,
        control_index: usize,
        common: &CommonObjAttr,
        horizontal: Range<i32>,
        vertical: Range<i32>,
    ) -> Self {
        Self {
            para_index,
            control_index,
            wrap: PlacedWrap::from_text_wrap(common.text_wrap),
            para_flow: !common.treat_as_char
                && common.vert_rel_to == VertRelTo::Para
                && common.flow_with_text,
            allow_overlap: common.allow_overlap,
            horizontal,
            vertical,
        }
    }
}

impl PlacedObject {
    /// 놓은 개체의 기록 — 차지 상자는 겹침 피하기 뒤 자리, `line` 은 줄 조각 배제(없으면 줄을 막지 않음).
    pub(crate) fn from_candidate(candidate: &PlacementCandidate, z_order: i32, line: Option<FrameExclusion>) -> Self {
        Self {
            para_index: candidate.para_index,
            control_index: candidate.control_index,
            seq: 0,
            z_order,
            wrap: candidate.wrap,
            para_flow: candidate.para_flow,
            allow_overlap: candidate.allow_overlap,
            horizontal: candidate.horizontal.clone(),
            vertical: candidate.vertical.clone(),
            line,
            object_box: None,
        }
    }
}

impl PlacedObject {
    /// [hwpx-cowork] 2026-11-26 R5A: 단 내용에 싣는 배치 기록(배치 기록 x·y·차지·층·zOrder·끼운 차례).
    pub(crate) fn record(&self) -> crate::renderer::pagination::PlacementRecord {
        crate::renderer::pagination::PlacementRecord {
            horizontal: self.horizontal.clone(),
            vertical: self.vertical.clone(),
            layer: self.wrap.layer(),
            z_order: self.z_order,
            seq: self.seq,
            has_box: true,
            fragment: None,
            piece: None,
        }
    }
}

/// [hwpx-cowork] 2026-11-26 R5A: 쪽 나눔 기록 ↔ 그리기 자리 대조(조판 기억 검증 모드와 같은 꼴). `checks` = 기록이 있는 개체를
/// 그린 횟수, `mismatches` = 그리기가 다시 계산한 차지 상자 원점이 기록과 8HU(엔진 쪽 나무 0.1px 반올림 몫) 넘게 다른 횟수,
/// `reads` = 그때 기록을 읽어 놓은 횟수(읽기가 켜져 있을 때). 문서를 열고 그린 횟수 누적 — `reset_record_stats` 로 비운다.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct RecordCheckStats {
    pub(crate) checks: u64,
    pub(crate) mismatches: u64,
    pub(crate) reads: u64,
    pub(crate) max_delta_hu: i32,
    /// 첫 불일치(문단, 조판 부호, Δx HU, Δy HU) — 기록 − 다시 계산.
    pub(crate) first: Option<(usize, usize, i32, i32)>,
}

thread_local! {
    static RECORD_STATS: std::cell::Cell<RecordCheckStats> = const {
        std::cell::Cell::new(RecordCheckStats {
            checks: 0,
            mismatches: 0,
            reads: 0,
            max_delta_hu: 0,
            first: None,
        })
    };
    // [hwpx-cowork] 2026-11-26 R5A: 기본은 읽지 않음(대조만) — 그리기의 글줄 원점은 아직 쪽 나눔 기록을 읽지 않으므로(문단 y 를 그리기가
    // 다시 셈), 개체만 기록 자리로 옮기면 두 쪽이 어긋난 문서에서 개체가 글과 떨어졌다(regression-20261103 A 묶음 5건).
    // [hwpx-cowork] 2026-11-26 R6A: 기본으로 읽는다(그리기는 배치 기록을 읽기만 한다. 어긋남 43건의 원인을
    // 쪽 나눔에서 한/글 대로 고쳤다 — 그릇 안 쪽 기준 개체의 글 침범·붙들기 판정 판정(본문 첫 줄이 띠 아래 — 글줄 원점은 쪽 나눔이 정한
    //
    static RECORD_READ: std::cell::Cell<bool> = const { std::cell::Cell::new(true) };
}

/// 같음으로 보는 차이(HU) — 엔진 쪽 나무 0.1px 반올림.
pub(crate) const RECORD_TOLERANCE_HU: i32 = 8;

pub(crate) fn record_stats() -> RecordCheckStats {
    RECORD_STATS.with(|s| s.get())
}

pub(crate) fn reset_record_stats() {
    RECORD_STATS.with(|s| s.set(RecordCheckStats::default()));
    TABLE_STATS.with(|s| s.set(TableRecordStats::default()));
}

/// [hwpx-cowork] 2026-11-26 R7A: 표 기록 ↔ 그리기 대조(그림·도형 `RecordCheckStats` 와 같은 꼴, 따로 셈). `fragments` = 조각 기록이 있는
/// 표 조각을 그린 횟수, `top_mismatches`·`height_mismatches` = 그린 표 본체 위끝·높이가 기록과 8HU 넘게 다른 횟수, `boxes` = 쪽 배치 목록
/// 차지 상자가 있는 표를 그린 횟수, `box_mismatches` = 그린 차지 상자 원점이 다른 횟수.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct TableRecordStats {
    pub(crate) fragments: u64,
    pub(crate) top_mismatches: u64,
    pub(crate) height_mismatches: u64,
    pub(crate) boxes: u64,
    pub(crate) box_mismatches: u64,
    pub(crate) reads: u64,
    pub(crate) max_delta_hu: i32,
    /// 첫 조각 불일치(문단, 조판 부호, 조각 번호, Δ위끝 HU, Δ높이 HU) — 기록 − 그림.
    pub(crate) first: Option<(usize, usize, u32, i32, i32)>,
    /// 첫 차지 상자 불일치(문단, 조판 부호, Δx, Δy).
    pub(crate) first_box: Option<(usize, usize, i32, i32)>,
}

thread_local! {
    static TABLE_STATS: std::cell::Cell<TableRecordStats> = const {
        std::cell::Cell::new(TableRecordStats {
            fragments: 0,
            top_mismatches: 0,
            height_mismatches: 0,
            boxes: 0,
            box_mismatches: 0,
            reads: 0,
            max_delta_hu: 0,
            first: None,
            first_box: None,
        })
    };
}

pub(crate) fn table_record_stats() -> TableRecordStats {
    TABLE_STATS.with(|s| s.get())
}

thread_local! {
    // [hwpx-cowork] 2026-11-26 R7A: 그리기가 표 조각 기록의 위끝을 읽을지(그리기는 표 배치 기록을 읽기만 한다). 기본 끔 —
    // 회귀 입력에서 위끝이 다른 조각(40 — 앞 간격·바깥 위 여백 몫)을 한/글로 재 보니 그림 쪽이 맞고 기록(쪽 나눔이 아는 표 위끝)이
    // 틀렸다(한/글 실측 `ref-oracle/`). 기록이 쪽 나눔의 실제 조각 자리와 같아질 때까지 대조만 한다.
    // [hwpx-cowork] 2026-11-27 R8T9: 기본 켬 — R8T7·R8T8 로 기록이 한/글과 같아졌다. 회귀 입력 15,366·조각 1,366 에서 높이 다름 0,
    // 위끝 다름 6(REAL-police pi254 첫 조각 — 한/글 2022 실측 본체 위끝 260.16px = 기록 260.2, 그림 258.3 은 바깥 위 여백 141
    // 빠짐), 시험지 2(tables20 squarefirst-1381 pi839 — 57쪽 y 0 = 기록, 그림 +920 오프셋 다시 더함 · r6b3 pic-big pi80 — 한/글은
    // 다음 쪽, 기록·그림 모두 틀림, 다음 쪽 대기열 몫). 읽기 켬으로 그리기가 바뀌는 문서는 그 넷뿐(
    // readab.mjs`: 회귀 2·시험지 2, 셋은 한/글 기준값으로). 끄는 길은 `setTableRecordRead(false)`.
    static TABLE_RECORD_READ: std::cell::Cell<bool> = const { std::cell::Cell::new(true) };
}

/// [hwpx-cowork] 2026-11-26 R7A: 표 조각 기록 읽기를 켜고 끈다(끄면 대조만). 2026-11-27 R8T9 부터 기본 켬.
pub(crate) fn set_table_record_read(enabled: bool) {
    TABLE_RECORD_READ.with(|r| r.set(enabled));
}

pub(crate) fn table_record_read() -> bool {
    TABLE_RECORD_READ.with(|r| r.get())
}

/// [hwpx-cowork] 2026-11-27 R8T7: 표 조각 기록에 남길 높이(단 상대 px). 쪽 나눔의 조각 높이는 흐름 몫이라, 본문을 통째로 담은
/// 1×1 행 단위 쪽 조각(#7095 — `native_single_cell_rowbreak_page_fragment`)이 쪽 끝까지 닿으면 그 상자는 본문 끝 − 바깥 아래
/// 여백 − 100HU 에서 닫힌다(그리기 `table_partial.rs` 의 같은 고정). 한/글 조각 높이도 그 상자다 —
/// 한/글 2022 실측 A-00c6e8d7ec7c(회귀 20261103 splitCell): 0쪽 조각 61701HU = 그린 상자, 쪽 나눔 기록 61801HU(+100).
pub(crate) fn table_fragment_record_height(
    table: &crate::model::table::Table,
    top: f64,
    height: f64,
    column_height: f64,
    dpi: f64,
) -> f64 {
    if !crate::renderer::float_placement::native_single_cell_rowbreak_page_fragment(true, table) {
        return height;
    }
    let pinned_bottom =
        crate::renderer::float_placement::single_cell_page_fragment_bottom(table, column_height, dpi);
    if top + height > pinned_bottom + 0.01 {
        (pinned_bottom - top).max(0.0)
    } else {
        height
    }
}

/// [hwpx-cowork] 2026-11-26 R7A: 그린 표 조각(본체 위끝·높이, 쪽 px)을 쪽 나눔 조각 기록과 견준다. 위끝이 8HU 넘게 다르고 읽기가
/// 켜져 있으면 기록 위끝(쪽 px)을 돌려준다(그리기는 표를 그 자리에 놓는다). 높이는 세기만 한다.
pub(crate) fn table_fragment_check(
    fragment: &crate::renderer::pagination::TableFragmentRecord,
    para_index: usize,
    control_index: usize,
    top: f64,
    height: f64,
    dpi: f64,
) -> Option<f64> {
    if !top.is_finite() || !height.is_finite() || dpi <= 0.0 {
        return None;
    }
    let read = table_record_read();
    let hu = |px: f64| (px * 7200.0 / dpi).round() as i32;
    let dy = fragment.top_hu - hu(top);
    let dh = fragment.height_hu - hu(height);
    TABLE_STATS.with(|s| {
        let mut stats = s.get();
        stats.fragments += 1;
        let top_bad = dy.abs() > RECORD_TOLERANCE_HU;
        let height_bad = dh.abs() > RECORD_TOLERANCE_HU;
        if top_bad {
            stats.top_mismatches += 1;
        }
        if height_bad {
            stats.height_mismatches += 1;
        }
        if top_bad || height_bad {
            stats.max_delta_hu = stats.max_delta_hu.max(dy.abs()).max(dh.abs());
            if stats.first.is_none() {
                stats.first = Some((para_index, control_index, fragment.index, dy, dh));
            }
        }
        if top_bad && read {
            stats.reads += 1;
        }
        s.set(stats);
    });
    if !read {
        // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — table.record.table_read_disabled
        crate::renderer::layout_trace_log::render_fallback("table.record.table_read_disabled", para_index);
    }
    (dy.abs() > RECORD_TOLERANCE_HU && read).then(|| crate::renderer::hwpunit_to_px(fragment.top_hu, dpi))
}

/// [hwpx-cowork] 2026-11-26 R7A: 그린 표의 차지 상자 원점(쪽 px)을 쪽 배치 목록 기록과 견준다(세기만).
pub(crate) fn table_box_check(
    record: &crate::renderer::pagination::PlacementRecord,
    para_index: usize,
    control_index: usize,
    x: f64,
    y: f64,
    dpi: f64,
) {
    if !record.has_box || !x.is_finite() || !y.is_finite() || dpi <= 0.0 {
        return;
    }
    let hu = |px: f64| (px * 7200.0 / dpi).round() as i32;
    let dx = record.horizontal.start - hu(x);
    let dy = record.vertical.start - hu(y);
    TABLE_STATS.with(|s| {
        let mut stats = s.get();
        stats.boxes += 1;
        if dx.abs() > RECORD_TOLERANCE_HU || dy.abs() > RECORD_TOLERANCE_HU {
            stats.box_mismatches += 1;
            stats.max_delta_hu = stats.max_delta_hu.max(dx.abs()).max(dy.abs());
            if stats.first_box.is_none() {
                stats.first_box = Some((para_index, control_index, dx, dy));
            }
        }
        s.set(stats);
    });
}

/// 기록 읽기를 켜고 끈다(끄면 그리기는 다시 계산한 자리를 쓰고 불일치만 센다 — 전후 비교용).
pub(crate) fn set_record_read(enabled: bool) {
    RECORD_READ.with(|r| r.set(enabled));
}

/// 그리기가 다시 계산한 차지 상자 원점(쪽 px)을 쪽 나눔 기록과 견준다. 8HU 넘게 다르면 세고, 읽기가 켜져 있으면 기록 원점(쪽 px)을
/// 돌려준다(그리기는 그 자리에 놓는다). 같으면 `None`(다시 계산한 값 그대로 — HU 반올림 몫을 옮기지 않는다).
pub(crate) fn record_check(
    record: &crate::renderer::pagination::PlacementRecord,
    para_index: usize,
    control_index: usize,
    x: f64,
    y: f64,
    dpi: f64,
) -> Option<(f64, f64)> {
    if !x.is_finite() || !y.is_finite() || dpi <= 0.0 {
        return None;
    }
    let hu = |px: f64| (px * 7200.0 / dpi).round() as i32;
    let dx = record.horizontal.start - hu(x);
    let dy = record.vertical.start - hu(y);
    let read = RECORD_READ.with(|r| r.get());
    let mismatch = dx.abs() > RECORD_TOLERANCE_HU || dy.abs() > RECORD_TOLERANCE_HU;
    RECORD_STATS.with(|s| {
        let mut stats = s.get();
        stats.checks += 1;
        if mismatch {
            stats.mismatches += 1;
            stats.max_delta_hu = stats.max_delta_hu.max(dx.abs()).max(dy.abs());
            if stats.first.is_none() {
                stats.first = Some((para_index, control_index, dx, dy));
            }
            if read {
                stats.reads += 1;
            }
        }
        s.set(stats);
    });
    if !read {
        // [hwpx-cowork] 2026-11-27: 옛 경로 넘김 기록 — object.record.placement_read_disabled
        crate::renderer::layout_trace_log::render_fallback("object.record.placement_read_disabled", para_index);
    }
    // 다른 축만 기록 값으로(같은 축은 다시 계산한 값 그대로 — HU 반올림 몫을 옮기지 않는다).
    (mismatch && read).then(|| {
        (
            if dx.abs() > RECORD_TOLERANCE_HU {
                crate::renderer::hwpunit_to_px(record.horizontal.start, dpi)
            } else {
                x
            },
            if dy.abs() > RECORD_TOLERANCE_HU {
                crate::renderer::hwpunit_to_px(record.vertical.start, dpi)
            } else {
                y
            },
        )
    })
}

pub(crate) fn control_common(control: &Control) -> Option<&CommonObjAttr> {
    match control {
        Control::Picture(picture) => Some(&picture.common),
        Control::Shape(shape) => Some(shape.common()),
        Control::Table(table) => Some(&table.common),
        Control::Equation(equation) => Some(&equation.common),
        Control::Form(form) => Some(&form.common),
        _ => None,
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub(crate) struct PagePlacementList {
    /// 배치 목록 차례 비교 차례(층 → zOrder → 끼운 차례).
    entries: Vec<PlacedObject>,
    next_seq: u32,
}

crate::storage::clone_fields!(PagePlacementList, { entries, next_seq });

/// 배치 목록 차례 비교: 층 먼저, 같은 층일 때만 zOrder. 0 이면 끼운 차례(뒤에 붙음).
fn order_key(entry: &PlacedObject) -> (i8, i32) {
    (entry.wrap.layer(), entry.z_order)
}

impl PagePlacementList {
    pub(crate) fn clear(&mut self) {
        self.entries.clear();
    }

    pub(crate) fn entries(&self) -> &[PlacedObject] {
        &self.entries
    }

    pub(crate) fn get(&self, para_index: usize, control_index: usize) -> Option<&PlacedObject> {
        self.entries
            .iter()
            .find(|e| e.para_index == para_index && e.control_index == control_index)
    }

    /// 줄 조각이 피할 배제가 하나라도 있는가.
    pub(crate) fn has_line_exclusions(&self) -> bool {
        self.entries.iter().any(|e| e.line.is_some())
    }

    /// 기록과 줄 상자 겹침 대상(글 뒤/앞 제외)의 줄 조각 배제 — 앞 문단 개체 포함, 쪽 목록 차례.
    /// [hwpx-cowork] 2026-11-30 K11b(줄 쪽 몫 — K9e 담당): 줄 조각이 읽는 차지 치수는 배치 기록의 차지 상자
    /// ( 폭· 높이 = occupied_box — K11a `object_box`)다. 기록이 있으면 배제의 진행축 끝을 배치 y + 차지 높이로, 어울림의 가로
    /// 끝을 배치 x + 차지 폭으로 읽는다(자리차지 띠는 단 전폭 — 가로는 그대로). 기록이 아직 없으면(같은 문단 안에서 방금 놓은 개체 —
    /// `fill_object_boxes` 는 문단 조판부호 차례 뒤에 채움) 놓은 자리 그대로.
    pub(crate) fn line_exclusions(&self) -> impl Iterator<Item = FrameExclusion> + '_ {
        self.entries
            .iter()
            .filter(|e| !e.wrap.is_layered())
            .filter_map(|e| {
                let line = e.line.as_ref()?;
                let mut line = line.clone();
                if let Some(object_box) = e.object_box {
                    // [hwpx-cowork] 2026-12-09 held-cases: 줄 배제를 일부러 차지 상자보다 길게 둔 기록(다음 쪽으로 이어지는 띠 대기열 첫 조각 —
                    // `register_topbottom_table_fragment_band` 의 단 끝까지 띠, fl_minkeep t-r1240~1242)은 그 끝을 지킨다(줄 배제 끝 > 차지 상자 끝일 때만).
                    // 그 밖의 기록은 줄 배제 = 차지 상자라 종전과 같다.
                    let line_end = line.vertical.end;
                    let box_end = line.vertical.start.saturating_add(object_box.height);
                    line.vertical = line.vertical.start..if line_end > e.vertical.end { box_end.max(line_end) } else { box_end };
                    if e.wrap == PlacedWrap::Square {
                        line.horizontal = line.horizontal.start..line.horizontal.start.saturating_add(object_box.width);
                    }
                }
                Some(line)
            })
    }

    /// 쪽 배치 목록 끼우기: 이미 목록에 있는 기록이면 그대로 두고(`false`), 아니면 배치 목록 차례 비교 차례로 끼운다(같은 열쇠는 뒤로).
    pub(crate) fn insert_with_storage<S: crate::storage::Storage>(
        &mut self,
        mut entry: PlacedObject,
        storage: &S,
    ) -> Result<bool, S::Error> {
        if self.get(entry.para_index, entry.control_index).is_some() {
            return Ok(false);
        }
        entry.seq = self.next_seq;
        self.next_seq = self.next_seq.wrapping_add(1);
        let key = order_key(&entry);
        let at = self.entries.partition_point(|e| order_key(e) <= key);
        storage.push(&mut self.entries, entry)?;
        self.entries[at..].rotate_right(1);
        Ok(true)
    }

    /// 이미 있는 기록의 자리를 고친다(저장 앵커가 확정한 원점으로 다시 놓는 기존 경로 — 끼운 차례는 그대로).
    /// 없으면 새로 끼운다.
    pub(crate) fn upsert_with_storage<S: crate::storage::Storage>(
        &mut self,
        entry: PlacedObject,
        storage: &S,
    ) -> Result<(), S::Error> {
        if let Some(found) = self
            .entries
            .iter_mut()
            .find(|e| e.para_index == entry.para_index && e.control_index == entry.control_index)
        {
            let seq = found.seq;
            *found = PlacedObject { seq, ..entry };
            return Ok(());
        }
        self.insert_with_storage(entry, storage).map(|_| ())
    }

    /// 개체 하나 놓기(object_place)의 목록 쪽 차례: 자리식이 낸 차지 상자·줄 조각 배제(쪽 절대 HU)를 받아
    /// `avoid` 이면 겹침 피하기로 내리고, 내린 배제를 목록에 끼운다(이미 있으면 자리만 고침).
    /// 돌려주는 값 = (내린 줄 조각 배제, 내린 양 HU). 들어감 검사·다음 쪽(넘김 신호)은 부른 쪽이 한다.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn place_with_storage<S: crate::storage::Storage>(
        &mut self,
        para_index: usize,
        control_index: usize,
        common: &CommonObjAttr,
        natural: FrameExclusion,
        avoid: bool,
        require_both_overlap: bool,
        storage: &S,
    ) -> Result<(FrameExclusion, i32), S::Error> {
        let mut candidate = PlacementCandidate::from_common(
            para_index,
            control_index,
            common,
            natural.horizontal.clone(),
            natural.vertical.clone(),
        );
        let dy = if avoid {
            self.push_below_earlier(&candidate, require_both_overlap) - natural.vertical.start
        } else {
            0
        };
        let mut line = natural;
        if dy > 0 {
            line.vertical = line.vertical.start + dy..line.vertical.end + dy;
            candidate.vertical = line.vertical.clone();
        }
        self.upsert_with_storage(
            PlacedObject::from_candidate(&candidate, common.z_order, Some(line.clone())),
            storage,
        )?;
        Ok((line, dy.max(0)))
    }

    /// [hwpx-cowork] 2026-11-30 K9e (B): 다른 자리(표 조각 표 조각)가 자리를 정한 개체의 기록 — 차지 상자 `occupied`(겹침 피하기 대상)와 줄
    /// 조각 배제 `line`(자리차지는 단 전폭 띠)을 따로 받아 끼운다(겹침 피하기로 옮기지 않음 — 자리는 이미 정해짐). 같은 열쇠면 바꿔 씀.
    pub(crate) fn place_settled_with_storage<S: crate::storage::Storage>(
        &mut self,
        para_index: usize,
        control_index: usize,
        common: &CommonObjAttr,
        occupied: FrameExclusion,
        line: Option<FrameExclusion>,
        storage: &S,
    ) -> Result<(), S::Error> {
        let candidate = PlacementCandidate::from_common(
            para_index,
            control_index,
            common,
            occupied.horizontal.clone(),
            occupied.vertical.clone(),
        );
        self.upsert_with_storage(PlacedObject::from_candidate(&candidate, common.z_order, line), storage)?;
        Ok(())
    }

    /// `place_with_storage` + 들어감 검사: 내린 자리의 아래끝이 `limit`(쪽 절대 HU — 본문 아래끝에서 각주 몫을 뺀 자리)을
    /// 넘으면 다음 쪽 대기열(넘김 신호) 몫이라 이 쪽 목록에는 내리지 않은 자리로 둔다 — 그 개체를 다음 쪽으로 보내는 일은
    /// 기존 다음 쪽 경로(같은 앵커 `sibling_objects`·#8660)가 맡는다.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn place_fitting_with_storage<S: crate::storage::Storage>(
        &mut self,
        para_index: usize,
        control_index: usize,
        common: &CommonObjAttr,
        natural: FrameExclusion,
        avoid: bool,
        require_both_overlap: bool,
        limit: i32,
        storage: &S,
    ) -> Result<(FrameExclusion, i32), S::Error> {
        let placed = self.place_with_storage(
            para_index,
            control_index,
            common,
            natural.clone(),
            avoid,
            require_both_overlap,
            storage,
        )?;
        if placed.1 > 0 && placed.0.vertical.end > limit {
            return self.place_with_storage(para_index, control_index, common, natural, false, false, storage);
        }
        Ok(placed)
    }

    /// 기록의 줄 조각 배제를 바꾼다(자리차지 개체: 줄을 막는 띠는 단 전폭).
    pub(crate) fn set_line(&mut self, para_index: usize, control_index: usize, line: Option<FrameExclusion>) {
        if let Some(found) = self
            .entries
            .iter_mut()
            .find(|e| e.para_index == para_index && e.control_index == control_index)
        {
            found.line = line;
        }
    }

    /// [hwpx-cowork] 2026-11-28 구조 정리 K11a: 기록 차례 `index` 의 차지 상자 기록을 쓴다(`TypesetState::fill_object_boxes` 만 부름).
    pub(crate) fn set_object_box_at(&mut self, index: usize, object_box: crate::renderer::object_alignment::ObjectBox) {
        if let Some(entry) = self.entries.get_mut(index) {
            entry.object_box = Some(object_box);
        }
    }

    pub(crate) fn remove(&mut self, para_index: usize, control_index: usize) {
        self.entries
            .retain(|e| !(e.para_index == para_index && e.control_index == control_index));
    }

    /// 겹침 피하기 — 새 개체의 차지 상자 위끝(쪽 절대 HU)을 돌려준다.
    ///
    /// 대상(내려가는 쪽): 세로 기준 문단 + 본문 제한, 글 뒤/앞 아님(글자처럼은 목록 밖). 쪽 목록을 처음부터
    /// 걸으며 ① 글 뒤/앞 아님 ② 면제 아님(면제 = 앞 개체도 문단 기준 + 본문 제한이고 겹침 허용 — 보통 둘 중 하나,
    /// 호환 `overlapBothAllowOverlap` 이면 둘 다) ③ 두 차지 상자가 가로·세로 모두 겹침(반열린 구간)
    /// ④ 문서 순서로 앞인 기록을 만나면 `위끝 = max(그 기록 위끝 + 차지 높이, 그 기록 위끝 + 4)` 로 내리고
    /// 처음부터 다시 훑는다.
    pub(crate) fn push_below_earlier(&self, candidate: &PlacementCandidate, require_both_overlap: bool) -> i32 {
        let top = candidate.vertical.start;
        if !candidate.para_flow || candidate.wrap.is_layered() {
            return top;
        }
        let height = candidate.vertical.end - candidate.vertical.start;
        let earlier = |e: &PlacedObject| {
            (e.para_index, e.control_index) < (candidate.para_index, candidate.control_index)
        };
        let mut top = top;
        // 같은 기록이 다시 밀 수 없도록(각 이동은 위끝을 엄격히 내린다) 기록 수만큼만 되풀이한다.
        for _ in 0..=self.entries.len() {
            let blocker = self.entries.iter().find(|e| {
                if !earlier(e) || e.wrap.is_layered() {
                    return false;
                }
                let allowed = if require_both_overlap {
                    e.allow_overlap && candidate.allow_overlap
                } else {
                    e.allow_overlap || candidate.allow_overlap
                };
                if e.para_flow && allowed {
                    return false;
                }
                e.horizontal.start < candidate.horizontal.end
                    && candidate.horizontal.start < e.horizontal.end
                    && e.vertical.start < top + height
                    && top < e.vertical.end
            });
            let Some(blocker) = blocker else {
                break;
            };
            let next = blocker.vertical.end.max(blocker.vertical.start + 4);
            if next <= top {
                break;
            }
            top = next;
        }
        top
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::renderer::layout_frame::FrameExclusionPolicy;

    fn placed(pi: usize, ci: usize, wrap: PlacedWrap, z: i32, h: Range<i32>, v: Range<i32>) -> PlacedObject {
        PlacedObject {
            para_index: pi,
            control_index: ci,
            seq: 0,
            z_order: z,
            wrap,
            para_flow: true,
            allow_overlap: false,
            horizontal: h.clone(),
            vertical: v.clone(),
            line: Some(FrameExclusion { horizontal: h, vertical: v, policy: FrameExclusionPolicy::BothSides }),
            object_box: None,
        }
    }

    fn candidate(pi: usize, ci: usize, h: Range<i32>, v: Range<i32>) -> PlacementCandidate {
        PlacementCandidate {
            para_index: pi,
            control_index: ci,
            wrap: PlacedWrap::Square,
            para_flow: true,
            allow_overlap: false,
            horizontal: h,
            vertical: v,
        }
    }

    #[test]
    fn insert_orders_by_layer_then_zorder_then_insertion() {
        let s = crate::storage::Unbounded;
        let mut list = PagePlacementList::default();
        list.insert_with_storage(placed(1, 0, PlacedWrap::Square, 10, 0..10, 0..10), &s).unwrap();
        list.insert_with_storage(placed(2, 0, PlacedWrap::InFrontOfText, 1, 0..10, 0..10), &s).unwrap();
        list.insert_with_storage(placed(3, 0, PlacedWrap::BehindText, 50, 0..10, 0..10), &s).unwrap();
        list.insert_with_storage(placed(4, 0, PlacedWrap::Square, 10, 0..10, 0..10), &s).unwrap();
        list.insert_with_storage(placed(5, 0, PlacedWrap::TopAndBottom, 5, 0..10, 0..10), &s).unwrap();
        // 같은 기록을 다시 끼우면 그대로.
        assert!(!list.insert_with_storage(placed(4, 0, PlacedWrap::Square, 99, 0..10, 0..10), &s).unwrap());
        let order: Vec<_> = list.entries().iter().map(|e| e.para_index).collect();
        assert_eq!(order, vec![3, 5, 1, 4, 2]);
    }

    /// floats2 fl2-cross-square-pic(한/글 2022 값): 앞 문단 어울림 A(0..15000 × 1980..13980) 가 뒤 문단 어울림 B
    /// (0..20000, 문단 위 7920)를 A 아래 13980 으로 민다.
    #[test]
    fn earlier_square_object_of_previous_paragraph_pushes_later_object() {
        let s = crate::storage::Unbounded;
        let mut list = PagePlacementList::default();
        list.insert_with_storage(placed(26, 0, PlacedWrap::Square, 16, 0..15000, 1980..13980), &s).unwrap();
        let b = candidate(27, 0, 0..20000, 7920..11920);
        assert_eq!(list.push_below_earlier(&b, false), 13980);
        // 가로로 안 겹치면 제자리(fl2-cross-square-right).
        let right = candidate(27, 0, 15000..35000, 7920..11920);
        assert_eq!(list.push_below_earlier(&right, false), 7920);
        // 문서 순서로 뒤인 기록은 밀지 않는다.
        let earlier_doc = candidate(25, 0, 0..20000, 7920..11920);
        assert_eq!(list.push_below_earlier(&earlier_doc, false), 7920);
    }

    #[test]
    fn rescans_from_start_and_uses_plus_four_floor() {
        let s = crate::storage::Unbounded;
        let mut list = PagePlacementList::default();
        // 두 번째 기록이 목록에서 앞이어도, 첫 이동 뒤 처음부터 다시 훑어 아래 기록까지 내려간다.
        list.insert_with_storage(placed(1, 0, PlacedWrap::Square, 2, 0..10000, 5000..9000), &s).unwrap();
        list.insert_with_storage(placed(1, 1, PlacedWrap::Square, 1, 0..10000, 0..5000), &s).unwrap();
        let c = candidate(2, 0, 0..10000, 1000..3000);
        assert_eq!(list.push_below_earlier(&c, false), 9000);
        // 높이 0 기록: 위끝 + 4.
        let mut flat = PagePlacementList::default();
        flat.insert_with_storage(placed(1, 0, PlacedWrap::Square, 0, 0..10000, 1000..1000), &s).unwrap();
        let c0 = candidate(2, 0, 0..10000, 999..1999);
        assert_eq!(flat.push_below_earlier(&c0, false), 1004);
    }

    #[test]
    fn exemption_and_layered_objects() {
        let s = crate::storage::Unbounded;
        let mut list = PagePlacementList::default();
        let mut a = placed(1, 0, PlacedWrap::Square, 0, 0..10000, 0..5000);
        a.allow_overlap = true;
        list.insert_with_storage(a, &s).unwrap();
        list.insert_with_storage(placed(1, 1, PlacedWrap::BehindText, 0, 0..10000, 0..8000), &s).unwrap();
        // 앞 개체가 문단 기준 + 본문 제한 + 겹침 허용 → 면제(글 뒤 개체는 밀지 않음).
        let c = candidate(2, 0, 0..10000, 1000..2000);
        assert_eq!(list.push_below_earlier(&c, false), 1000);
        // MS_WORD(둘 다 허용해야 면제) → 민다.
        assert_eq!(list.push_below_earlier(&c, true), 5000);
        // 앞 개체가 본문 제한이 아니면 겹침 허용이어도 민다.
        let mut free = PagePlacementList::default();
        let mut f = placed(1, 0, PlacedWrap::Square, 0, 0..10000, 0..5000);
        f.allow_overlap = true;
        f.para_flow = false;
        free.insert_with_storage(f, &s).unwrap();
        assert_eq!(free.push_below_earlier(&c, false), 5000);
        // 내려가는 쪽이 본문 제한이 아니면 그대로.
        let mut c2 = candidate(2, 0, 0..10000, 1000..2000);
        c2.para_flow = false;
        assert_eq!(free.push_below_earlier(&c2, false), 1000);
    }

    /// [hwpx-cowork] 2026-11-26 R7A: 표 조각 기록 대조 — 8HU 안이면 같음, 넘으면 세고 읽기가 켜져 있을 때만 기록 위끝을 돌려준다.
    #[test]
    fn table_fragment_check_counts_and_reads_record_top() {
        let dpi = 96.0;
        let fragment = crate::renderer::pagination::TableFragmentRecord {
            index: 0,
            start_row: 0,
            end_row: 2,
            top_hu: 9920,
            height_hu: 9000,
            // [hwpx-cowork] 2026-11-28 표 조각 K10a-2: 기록에 행·칸 조각 칸이 더해짐(이 시험은 위끝·높이만 견준다).
            ..Default::default()
        };
        reset_record_stats();
        set_table_record_read(false);
        // 같은 자리(0.1px 반올림 몫 안).
        assert_eq!(table_fragment_check(&fragment, 1, 0, 9920.0 / 75.0 + 0.05, 120.0, dpi), None);
        // 위끝 918HU 다름 — 읽기 끔이면 세기만.
        assert_eq!(table_fragment_check(&fragment, 1, 0, 10838.0 / 75.0, 120.0, dpi), None);
        let stats = table_record_stats();
        assert_eq!((stats.fragments, stats.top_mismatches, stats.height_mismatches, stats.reads), (2, 1, 0, 0));
        assert_eq!(stats.first, Some((1, 0, 0, -918, 0)));
        // 읽기 켬이면 기록 위끝(px)을 돌려준다.
        set_table_record_read(true);
        let top = table_fragment_check(&fragment, 1, 0, 10838.0 / 75.0, 120.0, dpi).expect("기록 위끝");
        assert!((top - 9920.0 / 75.0).abs() < 1e-9);
        assert_eq!(table_record_stats().reads, 1);
        // 기본값(켬, R8T9)으로 되돌린다 — 값은 스레드 전역이라 같은 시험 스레드의 다음 시험이 물려받는다.
        set_table_record_read(true);
        reset_record_stats();
    }

    /// 같은 문단의 앞 개체도 문서 순서로 앞이면 민다 — fl2-same-square-both: A 1980..9980, B 9980.
    #[test]
    fn same_paragraph_earlier_control_pushes() {
        let s = crate::storage::Unbounded;
        let mut list = PagePlacementList::default();
        list.insert_with_storage(placed(38, 0, PlacedWrap::Square, 22, 0..20000, 1980..9980), &s).unwrap();
        let b = candidate(38, 1, 10000..30000, 1980..7980);
        assert_eq!(list.push_below_earlier(&b, false), 9980);
    }
}
