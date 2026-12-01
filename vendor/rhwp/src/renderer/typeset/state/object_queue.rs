//! [hwpx-cowork] 2026-11-28 구조 정리 K5l( K5: 다음 쪽·다음 단 개체 대기열(다음 쪽 대기열 넣기 넣기 · 대기 개체 먼저 놓기
//! 놓기)의 한 들머리. 지금 엔진은 대기열이 열 벌로 흩어져 있다(`data.rs`) — 1단계는 그 열 벌을 한 자리에서 보게 하는 어댑터만 두고
//! (넣기·비우기 차례·내용은 그대로), 2단계에서 소비자가 이 자리를 읽게 바꾼 뒤 3단계에서 하나의 `ObjectQueue` 로 합친다.
//! 각주 대기열(`deferred_next_page_footnotes`)은 주석 몫이라 넣지 않는다. 부르는 자리 바꾸기는 K5p(단).
use super::data::PageBandRecord;
use crate::renderer::typeset::{
    DeferredSquarePictureControl, DeferredStoredFrameControl, DeferredTableControl, TypesetState,
};

/// 개체 대기열 열 벌을 빌려 보는 꼴(읽기만). 칸 이름은 `data.rs` 필드 그대로.
#[allow(dead_code)] // K5p 가 부르기 전까지 쓰는 곳 없음
pub(in crate::renderer::typeset) struct ObjectQueueView<'a> {
    pub(in crate::renderer::typeset) deferred_table_controls: &'a [DeferredTableControl],
    pub(in crate::renderer::typeset) deferred_column_shapes_len: usize,
    pub(in crate::renderer::typeset) deferred_next_page_square_pictures: &'a [DeferredSquarePictureControl],
    pub(in crate::renderer::typeset) deferred_next_page_stored_frames: &'a [DeferredStoredFrameControl],
    pub(in crate::renderer::typeset) deferred_next_column_stored_frames: &'a [DeferredStoredFrameControl],
    pub(in crate::renderer::typeset) page_start_square_pictures: &'a [DeferredSquarePictureControl],
    pub(in crate::renderer::typeset) pending_picture_pile: &'a [(usize, usize)],
    pub(in crate::renderer::typeset) page_start_pile_picture: Option<(usize, usize)>,
    pub(in crate::renderer::typeset) page_band_queue: &'a [PageBandRecord],
    pub(in crate::renderer::typeset) page_tail_spilled_floats: &'a std::collections::HashSet<(usize, usize)>,
}

impl TypesetState {
    /// 개체 대기열 열 벌을 한 자리에서 본다 — 값은 `data.rs` 필드 그대로(빌림만).
    #[allow(dead_code)] // K5p 가 부르기 전까지 쓰는 곳 없음
    pub(in crate::renderer::typeset) fn object_queue(&self) -> ObjectQueueView<'_> {
        ObjectQueueView {
            deferred_table_controls: &self.data.deferred_table_controls,
            deferred_column_shapes_len: self.data.deferred_column_shapes.len(),
            deferred_next_page_square_pictures: &self.data.deferred_next_page_square_pictures,
            deferred_next_page_stored_frames: &self.data.deferred_next_page_stored_frames,
            deferred_next_column_stored_frames: &self.data.deferred_next_column_stored_frames,
            page_start_square_pictures: &self.data.page_start_square_pictures,
            pending_picture_pile: &self.data.pending_picture_pile,
            page_start_pile_picture: self.data.page_start_pile_picture,
            page_band_queue: &self.data.page_band_queue,
            page_tail_spilled_floats: &self.data.page_tail_spilled_floats,
        }
    }

    /// [hwpx-cowork] 2026-11-28 구조 정리 K5l( `drain_object_queue` — 쪽 처음 ·
    /// 단 처음): 대기열을 첫 줄보다 먼저 놓는 들머리. 1단계는 지금 두 비우기(`transition.rs` — 쪽 처음
    /// `drain_page_start_queues_with_storage`, 단 처음 `drain_column_start_queues_with_storage`)를 그대로 부르는 감싸기만이다
    /// (두 비우기 안의 각주 몫은 주석 — 3단계에서 가른다). `#[track_caller]` 는 두 비우기와 같게 둬 판단 기록 자리가 그대로다.
    #[allow(dead_code)] // K5p 가 부르기 전까지 쓰는 곳 없음
    #[track_caller]
    pub(in crate::renderer::typeset) fn drain_object_queue<S: crate::storage::Storage>(
        &mut self,
        at_page_start: bool,
        storage: &S,
    ) -> Result<(), S::Error> {
        if at_page_start {
            self.drain_page_start_queues_with_storage(storage)
        } else {
            self.drain_column_start_queues_with_storage(storage)
        }
    }
}
