//! 저장 각주 줄의 소유·분할·본문 충돌 Query. 입력의 기존 유효성 조건을 유지한다.

use crate::renderer::typeset::FootnoteFragment;

/// RowBreak 표가 쪽 경계를 넘을 때 순서대로 배치할 셀 각주.
///
/// 일반 표는 표 조판 뒤 한 페이지에 모아 등록하는 기존 계약을 유지한다. 표 본체와
/// 모든 각주가 새 쪽 하나에는 들어가지만 현재 잔여에는 전부 들어가지 않는 작은
/// RowBreak 표만 이 정보를 이용해 fragment별 각주 예약을 늦춘다.
#[derive(Debug, Clone, Copy)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub(in crate::renderer::typeset) struct NativeHwp5FootnoteFragmentSplit {
    pub(in crate::renderer::typeset) prefix: FootnoteFragment,
    pub(in crate::renderer::typeset) prefix_height: f64,
    pub(in crate::renderer::typeset) suffix: FootnoteFragment,
    pub(in crate::renderer::typeset) suffix_height: f64,
    /// 첫 두 stored line이 모두 `vpos=0`인 명시적 다음 physical page 시작.
    pub(in crate::renderer::typeset) force_next_page: bool,
}
crate::storage::clone_copy!(NativeHwp5FootnoteFragmentSplit);

