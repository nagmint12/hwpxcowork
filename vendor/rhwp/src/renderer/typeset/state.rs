//! 조판 상태의 조회 입력과 확정 결과 반영 경계.
//! inline 흐름, 문단 fit의 1회성 보정 소비와 일반 전체/분할 배치 반영을 소유한다.
//! 지연 표 큐의 인출·복원과 배치 후 vpos 반영도 이 경계에서 수행한다.
//! 빈 호스트 float의 예산 조회와 항목·lane·흐름 확정도 담당한다.
//! 표 문단의 비표 개체 조회 입력과 항목·흐름 확정도 담당한다.
//! 배치 후 TAC 높이 보정의 사다리 상태와 최종 높이 확정도 담당한다.
//! 데코레이션 host 텍스트는 trim 상태를 바꾸지 않고 항목/전진량만 반영한다.
//! 장식 표의 Shape 발행과 이어받기 예약/현재 단 컷·앵커 확정도 담당한다.
//! 일반 표 배치 전 float 배타 영역 소비와 배치 후 지연 판단의 페이지 관측도 담당한다.
//! 표 소유 문단의 진입 진단·배타 영역 소비 후 너비·배치 전 흐름 관측도 담당한다.
//! 상태 데이터는 private이며 관측면에는 DerefMut을 제공하지 않는다.


use crate::model::paragraph::Paragraph;
use crate::renderer::inline_flow::InlineFlowPlan;
use crate::renderer::page_layout::LayoutRect;
use crate::renderer::pagination::PageItem;

impl TypesetState {
    pub(super) fn has_fragment_queued_table_footnotes(
        &self,
        para_idx: usize,
        ctrl_idx: usize,
    ) -> bool {
        self.data
            .fragment_queued_table_footnotes
            .contains(&(para_idx, ctrl_idx))
    }

    /// hide_empty_line 경로에 진입했을 때만 페이지별 횟수를 초기화한다.
    pub(super) fn begin_empty_paragraph_page(&mut self) {
        // [hwpx-cowork] 2026-12-27 '빈 줄 감추기'의 둘까지는 단마다 센다(한/글 2022 시험지 `h1_cols`: 두 단의 끝에 빈 줄 둘씩이면 넷 다 감춘다). 쪽마다 세면 첫 단에서 둘을 감춘 뒤 둘째 단의 빈 줄이 다음 쪽을 열었다(공개 문서
        // `issue7826` 문단 48·49: 9 → 10쪽). 떠 있는 종류를 켠 문서만.
        let current_page_idx = (self.data.pages.len(), self.data.current_column);
        if current_page_idx != self.data.hidden_empty_page_idx {
            self.data.hidden_empty_lines = 0;
            self.data.hidden_empty_page_idx = current_page_idx;
        }
    }

    /// [hwpx-cowork] 2026-12-27 '빈 줄 감추기'는 글자가 하나도 없는 문단만 감춘다 — 빈칸만 든 문단은 글이다(한/글 2022 기록: 공개 문서 117개에서 쪽 끝에 감춰진 문단 309개가 모두 글자 없음,
    /// 빈칸만 든 것 0). 저장 자리를 따르는 문서는 종전 그대로다.
    pub(super) fn keeps_blank_text(&self, para: &Paragraph) -> bool {
        para.text.chars().any(|c| !c.is_control())
    }

    /// [hwpx-cowork] 2026-12-26 '빈 줄 감추기'를 켠 구역에서, 이 단에 안 드는 이 빈 문단을 높이 없이 이 쪽에 두는가 — 한 쪽에 둘까지다(`paragraph/empty.rs hide_overflowing_empty` 와 같은 규칙).
    pub(super) fn hides_overflowing_empty_line(&mut self, para: &Paragraph) -> bool {
        if !self.data.hide_empty_line || !para.controls.is_empty() || self.keeps_blank_text(para) || para.text.chars().any(|c| !c.is_control() && !c.is_whitespace()) {
            return false;
        }
        self.begin_empty_paragraph_page();
        !self.data.current_items.is_empty() && self.data.hidden_empty_lines < 2
    }

pub(super) fn hide_empty_paragraph_with_storage<S: crate::storage::Storage>(
        &mut self,
        para_idx: usize,
        storage: &S,
    ) -> Result<(), S::Error> {
        storage.insert_set(&mut self.data.hidden_empty_paras, para_idx)?;

        Ok(())
    }

    pub(super) fn commit_counted_hidden_paragraph_with_storage<S: crate::storage::Storage>(
        &mut self,
        para_idx: usize,
        storage: &S,
    ) -> Result<(), S::Error> {
        self.data.hidden_empty_lines += 1;
        storage.insert_set(&mut self.data.hidden_empty_paras, para_idx)?;
        // height=0 으로 page 진행 — fit 분기에서 추가 처리하지 않음
        self.note_flow_top(&PageItem::FullParagraph { para_index: para_idx });
        storage.push(
            &mut self.data.current_items,
            PageItem::FullParagraph {
                para_index: para_idx,
            },
        )?;
        self.trace_last_item();

        Ok(())
    }


    pub(super) fn inline_flow_column(&self) -> LayoutRect {
        self.column_frame(self.data.current_column)
    }

    /// 지금 영역의 `index` 번째 단.
    pub(super) fn column_frame(&self, index: u16) -> LayoutRect {
        let layout = self
            .data
            .current_zone_layout
            .as_ref()
            .unwrap_or(&self.data.layout);
        let mut column = layout
            .column_areas
            .get(index as usize)
            .copied()
            .unwrap_or(layout.body_area);
        column.y += self.data.current_zone_y_offset;
        column.height = (column.height - self.data.current_zone_y_offset).max(0.0);
        column
    }

    /// [hwpx-cowork] 2026-12-27 지금 놓는 개체가 기대는 (쪽, 종이). 미주 안에서는 둘 다 이 단의 첫 미주부터 본문 아래끝까지, 가로는 본문 폭이다(한/글 2022 조판 회귀 A 미주 120:
    /// 종이 왼쪽 = 본문 왼쪽, 쪽·종이 위 = 첫 미주 줄, 가운데 = 그 틀의 가운데, 아래 = 본문 아래끝).
    pub(in crate::renderer::typeset) fn object_sheets(&self) -> (crate::renderer::page_layout::LayoutRect, crate::renderer::page_layout::LayoutRect) {
        use crate::renderer::page_layout::LayoutRect;
        let layout = &self.data.layout;
        let body = layout.body_area;
        let Some((at, start)) = self.data.endnote_top else {
            return (body, LayoutRect { x: 0.0, y: 0.0, width: layout.page_width, height: layout.page_height });
        };
        let here = at == (self.data.pages.len(), self.data.current_column);
        let top = self.inline_flow_column().y + if here { start } else { 0.0 };
        let own = LayoutRect { y: top, height: (body.y + body.height - top).max(0.0), ..body };
        (own, own)
    }

    /// 지금 흐름부터 미주다.
    pub(in crate::renderer::typeset) fn start_endnote_area(&mut self) {
        self.data.endnote_top = Some(((self.data.pages.len(), self.data.current_column), self.data.current_height));
    }

    pub(super) fn commit_inline_flow_with_storage<S: crate::storage::Storage>(
        &mut self,
        para_index: usize,
        para: &Paragraph,
        plan: InlineFlowPlan,
        storage: &S,
    ) -> Result<(), S::Error> {
        self.note_flow_top(&PageItem::FullParagraph { para_index });
        storage.push(
            &mut self.data.current_items,
            PageItem::FullParagraph { para_index },
        )?;
        self.data.current_height = plan.end;
        self.data.inline_box_flow_bottom = self.data.inline_box_flow_bottom.max(plan.end);
        storage.insert_map(&mut self.data.inline_flow_plans, para_index, plan)?;

        Ok(())
    }

    /// [hwpx-cowork] 2026-12-01 K9e 줄 범위: 줄 고리가 두 단에 나눈 계획의 이 단 몫을 확정한다 — 쪽 항목은 줄 범위
    /// (`PartialParagraph`), 계획은 이 단 기록(`inline_flow_plans` — 그리기가 `line_range` 의 줄만 그림), 흐름은 그 몫의 끝.
    /// 글 계획만(개체·도형 없는 계획 — 부르는 쪽이 가름).
    pub(super) fn commit_inline_flow_rows_with_storage<S: crate::storage::Storage>(
        &mut self,
        para_index: usize,
        _para: &Paragraph,
        plan: InlineFlowPlan,
        start_line: usize,
        end_line: usize,
        storage: &S,
    ) -> Result<(), S::Error> {
        self.note_flow_top(&PageItem::PartialParagraph { para_index, start_line, end_line });
        storage.push(
            &mut self.data.current_items,
            PageItem::PartialParagraph { para_index, start_line, end_line },
        )?;
        self.data.current_height = plan.end;
        self.data.inline_box_flow_bottom = self.data.inline_box_flow_bottom.max(plan.end);
        storage.insert_map(&mut self.data.inline_flow_plans, para_index, plan)?;
        Ok(())
    }

}

mod commands;
mod computed_float_line;
mod data;
pub(super) mod band_fill;
pub(super) mod finalize;
mod footnote_frames;
mod notes;
mod object_records;
pub(super) use notes::ColumnNoteFit;
pub(super) use notes::note_list_accepts;
mod paragraph_fragment;
pub(super) mod record_notes;
pub(super) mod record_queue;
mod frames_behind; // [hwpx-cowork] 2026-12-27
mod saved_sides;
mod transition;
mod whole_float_successor;
// [hwpx-cowork] 2026-11-26: 흐름 관계 판정·다시 조판 기록(구역 고리·문단 흐름이 쓴다).
pub(super) use data::{PageBandRecord, PageBandVerdict, ReflowSnapshotPages};

#[derive(Clone, serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub(super) struct TypesetState {
    data: Revised<data::StateView>,
}

impl std::ops::Deref for TypesetState {
    type Target = data::StateView;
    fn deref(&self) -> &Self::Target {
        &self.data
    }
}

impl TypesetState {
    /// [hwpx-cowork] 2026-11-20 끝 조각 간격·문단 원점처럼 뒤 문단을 보고 확정할 보류가 남았는가(체크포인트 판정용).
    pub(in crate::renderer::typeset) fn has_pending_origin_or_terminal_gap(&self) -> bool {
        self.data.pending_table_terminal_gap.is_some()
            || self.data.page_start_pile_picture.is_some()
    }

}

/// 쓰기 접근마다 프로세스 전역에서 새 세대를 받는 값.
///
/// 상태의 쓰기는 모두 `DerefMut`를 거치므로 세대가 같은 두 시점의 내용은 같다.
/// 복제본도 다음 쓰기에서 다른 세대를 받으므로 서로의 세대와 겹치지 않는다.
#[derive(Clone)]
struct Revised<T> {
    value: T,
    revision: u64,
}

static NEXT_STATE_REVISION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

fn next_state_revision() -> u64 {
    NEXT_STATE_REVISION.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
}

impl<T> Revised<T> {
    fn new(value: T) -> Self {
        Self {
            value,
            revision: next_state_revision(),
        }
    }
}

// [hwpx-cowork] 2026-12-22 조판 묶음: 세대 번호는 받은 엔진이 새로 매긴다.
impl<T: serde::Serialize> serde::Serialize for Revised<T> {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.value.serialize(serializer)
    }
}

impl<'de, T: serde::Deserialize<'de>> serde::Deserialize<'de> for Revised<T> {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        T::deserialize(deserializer).map(Self::new)
    }
}

impl<T> std::ops::Deref for Revised<T> {
    type Target = T;
    fn deref(&self) -> &T {
        &self.value
    }
}

impl<T> std::ops::DerefMut for Revised<T> {
    fn deref_mut(&mut self) -> &mut T {
        self.revision = next_state_revision();
        &mut self.value
    }
}
