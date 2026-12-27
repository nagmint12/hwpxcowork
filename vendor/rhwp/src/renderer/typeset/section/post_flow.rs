//! 구역 문단 처리의 finish_paragraph_anchor_state 단계. 조건·예약·발행 순서를 유지한다.
use crate::renderer::typeset::{
    ComposedParagraph,
    Issue2424TypesetProfile, MeasuredTable, PageDef, Paragraph, ResolvedStyleSet,
    TypesetEngine, TypesetState,
};

impl TypesetEngine {
    #[allow(clippy::too_many_arguments)]
    pub(super) fn finish_paragraph_anchor_state(
        &self,
        st: &mut TypesetState,
        composed: &[ComposedParagraph],
        styles: &ResolvedStyleSet,
        measured_tables: &[MeasuredTable],
        page_def: &PageDef,
        para_idx: usize,
        para: &Paragraph,
        paragraphs: &[Paragraph],
        has_table: bool,
        issue2424_ts_enabled: bool,
        issue2424_prof: &mut Issue2424TypesetProfile,
    ) {
        // 비-TAC Picture/Shape Square wrap: engine.rs:380-397 동일 시멘틱.
        // 그림의 첫 lineseg cs가 0일 수 있어 any_seg_matches 허용 플래그 활성화.
        let issue2424_tail_started = issue2424_ts_enabled.then(std::time::Instant::now);
        self.typeset_no_table_paragraph_tail(
            st, page_def, para, paragraphs, composed, styles, para_idx, has_table,
        );
        Issue2424TypesetProfile::add(&mut issue2424_prof.para_tail, issue2424_tail_started);

    }
}
