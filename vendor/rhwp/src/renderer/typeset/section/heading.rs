//! 문단 모양 '다음 문단과 함께'·'문단 보호'로 문단을 묶어 두는 단계.
use crate::renderer::typeset::{Paragraph, TypesetEngine, TypesetState};

impl TypesetEngine {
    /// [hwpx-cowork] 문단 모양 '다음 문단과 함께'(keepWithNext)·'문단 보호'(keepLines) — 저장 줄 없는 문단.
    /// 저장 줄이 있으면 한/글이 정한 쪽 나눔(vpos 되감김)을 따르므로 손대지 않는다. 생성기·편집기 문서는 저장 줄이 없어
    /// rhwp 가 직접 쪽을 나누는데, 이 두 속성을 보지 않아 한/글과 쪽이 갈렸다(재수강 분석보고서: 쪽 끝의 제목
    /// '2) 재수강의 정의와 판정'(다음 문단과 함께)을 한/글은 다음 쪽 첫머리로, rhwp 는 쪽 끝에 홀로 두었다).
    /// - 다음 문단과 함께: 이 문단(과 이어지는 '함께' 문단들) 뒤에 다음 문단의 첫 줄이 이 쪽에 들어가지 않으면 이 문단부터
    ///   다음 쪽으로. 다음 문단이 표를 단 문단이면 캡션과 표 첫 줄까지.
    /// - 문단 보호: 문단이 이 쪽에 다 들어가지 않으면 나누지 않고 통째로 다음 쪽으로.
    /// [hwpx-cowork]·. 38줄 글 문단과 35문단 글 연쇄는 먼저 이월하고 빈 쪽에서 나눈다.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn keep_synthetic_paragraph_together(
        &self,
        st: &mut TypesetState,
        para_idx: usize,
        paragraphs: &[Paragraph],
        composed: &[crate::renderer::composer::ComposedParagraph],
        styles: &crate::renderer::style_resolver::ResolvedStyleSet,
        measured_tables: &[crate::renderer::height_measurer::MeasuredTable],
    ) {
        // [hwpx-cowork] 2026-12-26 저장된 자리를 떠난 다단도 — 거기서는 저장된 단 경계가 이 두 속성을 말해 주지 않는다(시험지 `t06_col` 문단 15).
        if st.current_items.is_empty() || st.wrap_around_cs >= 0 || st.col_count != 1 {
            return;
        }
        let synthetic = |p: &Paragraph| {
            !p.line_segs.is_empty()
        };
        let style = |p: &Paragraph| styles.para_styles.get(p.para_shape_id as usize);
        let Some(para) = paragraphs.get(para_idx) else {
            return;
        };
        if !synthetic(para) || !style(para).is_some_and(|s| s.keep_lines || s.keep_with_next) {
            return;
        }
        // 앞 단에서 이어 온 떠 있는 표뿐인 단이면 이 문단이 단의 첫 문단이다 — 물릴 데가 없다.
        let Some(lined) = st.first_lined_paragraph(paragraphs, styles) else {
            return;
        };
        let col_w = st
            .layout
            .column_areas
            .get(st.current_column as usize)
            .map(|a| a.width)
            .unwrap_or(st.layout.body_area.width);
        let avail = st.available_height();
        let fresh = st.base_available_height();
        // [hwpx-cowork]·. 24개 격자 줄 다음의 세 제목은 끝 글줄과 함께 이월한다.
        // 예상 위치에서 구한 같은 본체·피치·앞 여백을 연쇄와 실제 배치가 소비한다.
        let format_at = |p: &Paragraph, index, height| {
            let natural = self.format_paragraph(p, composed.get(index), styles, Some(col_w));
            match super::super::paragraph::grid::at_height(
                st, height, &natural, p, paragraphs, styles, self.dpi, &crate::storage::Unbounded,
            ) {
                Ok(projected) => projected.unwrap_or(natural),
                Err(never) => match never {},
            }
        };
        let own = format_at(para, para_idx, st.current_height);
        // [hwpx-cowork] 2026-12-26 6종 표 옆의 문단은 줄 고리가 짓고 문단 보호도 거기서 건다(`record_place/free.rs`) — 단 폭으로 잰 높이로 여기서 미리 넘기면 표 옆에서 늘어난 줄과, 남은
        // 조각에 밀려 나뉘는 문단(한/글 2022 시험지 `z6_kl` p12-ft15)이 틀린다.
        let looped = st.beside_free_records() && super::super::table::record_place::objects::lines_hold_all(st, para_idx, para);
        let keep_lines = !looped && style(para).is_some_and(|s| s.keep_lines) && own.line_count() > 1;
        // [hwpx-cowork] 글자처럼 취급한 개체(표·그림·도형)만 든 문단도 문단 보호를 지킨다 — 개체는 제 줄을 차지하는
        // 글자다. 표준서식 생성 보고서의 「표 + 줄 바꿈 + 주: …」 문단(문단 보호)은 한/글 2022 에서 표와 주석 일부가
        // 쪽에 들어가도 문단 통째로 다음 쪽에 놓였다(2026-11-16 COM, 본문 306·384번 문단). 종전에는 글 문단만 보았다.
        let only_inline_objects = holds_only_line_objects(para);
        if keep_lines
            && only_inline_objects
            && st.current_height + own.height_for_fit > avail
            // [hwpx-cowork]. 글 38줄은 25줄 뒤에서 다음 쪽으로, 빈 쪽에서는 33+5.
            && (para.controls.is_empty() || own.height_for_fit <= fresh)
        {
            st.advance_column_or_new_page();
            return;
        }
        // [hwpx-cowork] 2026-12-27 저장된 자리 없이 놓는 문서는 어림하지 않고 놓아 본 뒤 되돌린다(`keep_chain.rs`).
        return;
    }
}

/// 줄에 앉는 것(글자처럼 개체와 폭 없는 부호)만 든 문단인가.
pub(in crate::renderer::typeset) fn holds_only_line_objects(para: &Paragraph) -> bool {
    use crate::model::control::Control;
    para.controls.iter().all(|control| match control {
        Control::Table(table) => table.common.treat_as_char,
        Control::Picture(picture) => picture.common.treat_as_char,
        Control::Shape(shape) => shape.common().treat_as_char,
        Control::Equation(eq) => eq.common.treat_as_char,
        Control::Form(form) => form.common.treat_as_char,
        other => crate::renderer::composer::control_is_width_neutral_marker(other),
    })
}
