//! [hwpx-cowork] 2026-12-27 '다음 문단과 함께'(keepWithNext) — 한/글의 되감기와 같은 차례다: 일단 놓고, 뒤 문단이 이 단에 아무것도 놓지 못했으면 제목 묶음의
//! 처음으로 돌아가 다음 단에서 다시 놓는다.
//!
//! 놓기 전에 높이를 어림하면 뒤 문단의 꼴마다(쪽 끝에서 나뉘는 표의 첫 조각, 표만 다음 쪽으로 가는 앵커, 글자처럼 표가 든 여러 줄) 놓기와 같은 셈을 한 번 더 적어야 하고, 하나라도 다르면
//! 제목이 홀로 남거나 함께 넘어갔다(한/글 2022 시험지 `n6_keep`: 함께_앞제목 은 표가 통째로 넘어가 제목도 가고, 함께_제목둘 은 표의 첫 조각이 이 쪽에 들어 제목 둘도 남는다).
use super::*;
use crate::model::control::Control;
use crate::renderer::pagination::PageItem;
use std::sync::Arc;

/// 단의 자리 — (쪽 수, 그 쪽에서 닫은 단의 수).
type ColumnAt = (usize, usize);
/// 묶음의 첫 문단을 놓기 전의 사본.
type Back = (Arc<ReflowSnapshot>, merged_note_refill::MergedNoteRefill);

/// 한 단에 통째로 놓인 '다음 문단과 함께' 문단들.
#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub(super) struct KeepChain {
    head: usize,
    last: usize,
    column: ColumnAt,
    /// `None` = 단의 첫 문단부터 이어졌거나 이미 한 번 물렸다 — 더 물릴 데가 없다.
    back: Option<Back>,
}

/// 문단 하나를 놓기 전에 적어 둔 것.
pub(super) struct BeforeStep {
    at: usize,
    column: ColumnAt,
    moved: bool,
    back: Option<Back>,
}

fn column_now(st: &TypesetState) -> ColumnAt {
    (st.pages.len(), st.pages.last().map_or(0, |page| page.column_contents.len()))
}

/// 단 `from` 부터 지금 단까지에서 문단의 것(줄, 표 조각, 개체)이 처음 놓인 단. 숨기거나 거둔 빈 줄처럼 놓은 것이 없으면 `None`.
fn first_column_of(st: &TypesetState, from: ColumnAt, para: usize) -> Option<ColumnAt> {
    let holds = |items: &[PageItem]| items.iter().any(|item| item.para_index() == para);
    let closed = st.pages.iter().enumerate().skip(from.0.saturating_sub(1)).find_map(|(page, content)| {
        let skip = if page + 1 == from.0 { from.1 } else { 0 };
        let column = content.column_contents.iter().enumerate().skip(skip).find(|(_, column)| holds(&column.items))?;
        Some((page + 1, column.0))
    });
    closed.or_else(|| holds(&st.current_items).then(|| column_now(st)))
}

impl SectionTypesetJob {
    /// 문단 하나를 놓기 바로 앞. 묶음의 첫 문단일 수 있으면 돌아올 사본을 둔다.
    pub(super) fn before_step(&mut self, input: &SectionTypesetInput<'_>) -> Option<BeforeStep> {
        let at = self.next_para_idx;
        self.chain = self.chain.take().filter(|chain| chain.last + 1 == at);
        let heads = self.chain.is_none();
        if heads && !keeps_with_next(input, at) {
            return None;
        }
        let back = heads.then(|| {
            (Arc::new(ReflowSnapshot::capture(&mut self.state, at)), self.merged_note_refill.clone())
        });
        Some(BeforeStep { at, column: column_now(&self.state), moved: self.state.keep_break == Some(at), back })
    }

    /// 문단 하나를 놓은 바로 뒤. 앞 묶음이 홀로 남았으면 묶음의 처음으로 되돌린다.
    pub(super) fn after_step(&mut self, input: &SectionTypesetInput<'_>, before: BeforeStep) {
        let BeforeStep { at, column, moved, back } = before;
        // 단 맞춤이나 같은 쪽 다시 조판이 앞으로 되돌렸다.
        if self.next_para_idx != at + 1 {
            self.chain = self.chain.take().filter(|chain| chain.last < self.next_para_idx);
            return;
        }
        let began = first_column_of(&self.state, column, at);
        let now = column_now(&self.state);
        // 떠 있는 표의 첫 조각만 이 단에 놓고 나머지를 다음 단에 남긴 앵커도 두 단에 걸친 문단이다(한/글 2022 시험지 `x01_passed` 문단 519: 앞 쪽 49,500 에 남고
        // 뒤의 보호 문단은 이어진 조각 아래 16,800 에서 시작한다).
        let splits = self.state.queued_record_tables.iter().any(|entry| entry.para_index == at && entry.carry.is_some());
        if let Some(chain) = self.chain.take() {
            let opens = input.paragraphs[at].starts_flow_zone() || style_of(input, at).is_some_and(|style| style.page_break_before);
            if let Some((snapshot, notes)) = chain.back.as_ref().filter(|_| !opens && began.is_some_and(|began| began != chain.column)) {
                self.go_back(chain.head, snapshot, notes.clone());
                return;
            }
            if keeps_with_next(input, at) && !splits && began == Some(chain.column) && now == chain.column {
                self.chain = Some(KeepChain { last: at, ..chain });
                return;
            }
        }
        // 두 단에 걸쳐 나뉜 문단은 다음 문단과 함께 가지 않는다.
        if keeps_with_next(input, at) && !splits && began == Some(now) {
            let tops = self.state.first_lined_paragraph(input.paragraphs, input.styles).is_none_or(|first| first == at);
            self.chain = Some(KeepChain { head: at, last: at, column: now, back: back.filter(|_| !tops && !moved) });
        }
    }

    fn go_back(&mut self, head: usize, snapshot: &ReflowSnapshot, notes: merged_note_refill::MergedNoteRefill) {
        self.reflow.record_rewind(snapshot);
        self.reflow.drop_after(snapshot.page);
        snapshot.restore(&mut self.state);
        self.state.start_in_next_column(head);
        self.merged_note_refill = notes;
        self.next_para_idx = snapshot.next_para_idx;
    }
}

fn style_of<'a>(input: &SectionTypesetInput<'a>, at: usize) -> Option<&'a crate::renderer::style_resolver::ResolvedParaStyle> {
    input.styles.para_styles.get(usize::from(input.paragraphs.get(at)?.para_shape_id))
}

/// 각주가 달린 문단은 이 속성도 문단 보호도 지키지 않는다 — 쪽에 올린 각주는 되감지 않는다(한/글 2022 시험지 `n4s2_rebuild`: 각주 없는 문단만 통째로 넘어가고, 각주 있는
/// 다섯 문단은 '함께'면 남고 '보호'면 1+3·2+2 로 나뉜다).
fn keeps_with_next(input: &SectionTypesetInput<'_>, at: usize) -> bool {
    let noted = |para: &Paragraph| para.controls.iter().any(|control| matches!(control, Control::Footnote(_)));
    at + 1 < input.paragraphs.len() && !noted(&input.paragraphs[at]) && style_of(input, at).is_some_and(|style| style.keep_with_next)
}
