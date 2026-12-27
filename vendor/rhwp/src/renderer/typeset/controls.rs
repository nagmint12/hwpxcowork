//! 소유 문단 안의 컨트롤 배치 경로 조정.
//!
//! 저장 TAC 줄의 수용·계산은 stored_tac, 확정 좌표와 흐름 반영은 state가 소유한다.
//! 일반 TAC의 배치 전 판단은 tac_fit, 공유 판별은 tac_flow가 소유한다.
//! 컨트롤 순서와 첫/마지막 표 선택은 order가 소유한다.
//! 같은 문단의 형제 표 이월 판별·후보 선택·flush 시점 조회는 deferred가 소유한다.
//! 지연 큐 순회는 이 모듈이, 큐·vpos 상태 반영은 state가 소유한다.
//! 빈 호스트 float lane 조회는 empty_float가, 확정 예약은 state가 소유한다.
//! 표 문단의 그림·도형·수식 흐름 조회는 shape_flow가 소유하고 이 모듈이 배치를 조정한다.
//! 배치 후 TAC 높이 보정은 tac_reconcile 조회와 state 확정을 이 모듈에서 조정한다.
//! 데코레이션 host 텍스트의 항목/전진량은 decoration_host가 조회하고 state가 확정한다.
//! 표 진입의 저장 줄 이월·데코레이션 선택은 table_entry가 조회하고 이 모듈이 순서를 조정한다.
//! 장식 표의 컷/예약량은 decoration_table이 조회하고 이 모듈이 발행·포맷·확정을 조정한다.
//! 일반/TAC 표의 포맷·배치 선택과 후행 표 지연 등록은 flow_table이 조정한다.
//! 표 소유 문단 전체의 진입·컨트롤 순회·후처리는 paragraph_flow가 연결한다.
//! 표 없는 host 밴드 준비는 host_wrap의 조회와 state 적용을 순서대로 연결한다.
//! 후속 문단의 저장 어울림 매칭·그림 anchor 조회는 wrap_match가 소유한다.
//! 표 옆 문단의 흡수 기록·저장 끝점 조회는 wrap_absorption이, 적용은 state가 소유한다.
//! 전폭 꼬리와 매칭 실패의 저장 쪽 경계는 wrap_tail이 조회한다.
//! 후속 문단의 매칭·흡수·꼬리 배치 연결 순서는 wrap_flow가 조정한다.
//! 다음 쪽 Square 그림 후보와 저장 밴드 소유 문단 조회는 deferred_picture가 담당한다.
//! 표 포맷/분할 본체와 나머지 float 경로는 상위 구현에 남아 있다.

pub(super) mod host_wrap;
pub(super) mod paragraph_flow;
pub(super) mod stored_tac;
pub(super) mod wrap_absorption;
pub(super) mod wrap_flow;
pub(super) mod wrap_match;
pub(super) mod wrap_tail;

use super::TypesetState;
use crate::model::control::Control;
use crate::model::paragraph::Paragraph;
use crate::renderer::style_resolver::ResolvedStyleSet;

/// 저장 밴드 적용 → 자기 anchor 등록 → 비활성 상태의 유도 lane 준비.
pub(super) fn prepare_no_table_host_wrap(
    st: &mut TypesetState,
    page_def: &crate::model::page::PageDef,
    para: &Paragraph,
    para_idx: usize,
    has_table: bool,
) {
    if !has_table {
        if let Some(band) = host_wrap::stored_candidate(para) {
            let col_w_hu = st.host_wrap_column_width_hu();
            if host_wrap::can_arm(band, col_w_hu) {
                st.arm_stored_host_wrap(para_idx, band);
                if let Some(anchor) = host_wrap::host_anchor(para, page_def, para_idx, band) {
                    st.register_host_wrap_anchor(para_idx, anchor);
                }
            }
        }

        // [#6175] 저장 밴드를 적용하지 못했고 기존 밴드도 없을 때만 자기 기하로 유도한다.
        // 저장 cs/sw와 달리 any_seg를 켜지 않으며, 그룹 개체도 기존 helper가 판별한다.
        if st.host_wrap_needs_derived_lane() {
            let col_w_hu = st.host_wrap_column_width_hu();
            if let Some(lane) = super::square_float_left_lane_width(para, col_w_hu) {
                st.arm_derived_host_wrap(para_idx, lane);
            }
        }
    }
}

/// 표와 한 문단인 그림·도형·수식의 쪽 항목. 흐름은 나아가지 않는다 — 줄은 줄 고리가 이미 놓았다.
#[allow(clippy::too_many_arguments)]
pub(super) fn place_table_host_shape_with_storage<S: crate::storage::Storage>(
    st: &mut TypesetState,
    para_idx: usize,
    ctrl_idx: usize,
    ctrl: &Control,
    para: &Paragraph,
    para_start_height: f64,
    styles: &ResolvedStyleSet,
    dpi: f64,
    storage: &S,
) -> Result<(), S::Error> {
    // [#8660] 쪽 영역 안으로 제한한 문단 기준 개체가 본문 아래 끝을 넘으면 개체만 다음 쪽
    // 본문 맨 위에 놓는다. 표를 품은 기준 문단도 본문 문단과 같다(표 칸 안 개체는 무관).
    let overflow = || {
        crate::renderer::float_placement::overflow_para_object_next_page_placement(
            ctrl,
            para_start_height,
            st.object_room(styles),
            dpi,
        )
    };
    if let Some(placement) = (st.col_count == 1).then(overflow).flatten() {
        // [hwpx-cowork] 2026-11-27 T1: 옛 경로 넘김 기록 — N2.defer.table_host_shape
        st.trace_fallback(para_idx, "object.defer.table_host_shape");
        st.defer_stored_frame(super::DeferredStoredFrameControl {
            following_body_para_index: None,
            side: None,
            kind: super::DeferredStoredFrameKind::Picture,
            para_index: para_idx,
            control_index: ctrl_idx,
            placement,
        });
        return Ok(());
    }
    st.append_item_with_storage(crate::renderer::pagination::PageItem::Shape { para_index: para_idx, control_index: ctrl_idx }, storage)?;
    st.register_side_wrap_picture(para_idx, ctrl_idx, para, Some(para_start_height), styles, false);
    Ok(())
}
