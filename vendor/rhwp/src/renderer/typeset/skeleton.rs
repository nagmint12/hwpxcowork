//! [hwpx-cowork] 2026-11-28 구조 정리 — 바깥 고리(쪽 고리·단 고리·단 채우기)의 형과 자리.
//! 설계 함수표 결과값 기록 꼴). 1단계는 결과 그대로:
//! 여기 둔 형·함수는 지금 rhwp 자리를 그대로 부르는 어댑터이고, 값을 새로 셈하지 않는다.

// [hwpx-cowork] 2026-11-28 K0: 단 몫 기록 꼴(쪽 기록·단 기록 —).
pub(in crate::renderer::typeset) mod records;

///
///
/// 만드는 코드가 단 ② 단 고리 교체(3단계)에서 들어오므로 그때 변종을 더한다(쓰이지 않는 변종을 미리 두지 않음).
/// `Snapshot` 은 그 쪽을 처음부터 다시 조판할 사본(지금 `typeset/section.rs ReflowSnapshot`).
pub(in crate::renderer::typeset) enum ColumnLoopOutcome<Snapshot> {
    ///
    /// 생략한다. 받아 다시 채우는 쪽은 주석.
    NoteRefill(std::sync::Arc<Snapshot>),
    ///
    SamePageReflow(super::PageBandRecord, std::sync::Arc<Snapshot>),
    /// [hwpx-cowork] 2026-12-26 고친 다단 띠의 단 맞춤 — 띠를 연 문단부터 다음 걸음의 높이로 다시 채운다.
    BandRefill(super::state::band_fill::BandFill, std::sync::Arc<Snapshot>),
}
