//! 문단의 줄을 놓은 뒤 남은 조판 부호: 글자처럼 개체의 항목, 떠 있는 양식 개체, 미주 모으기, 줄이 싣지 않은 각주.
//! 떠 있는 표·그림·도형·수식은 줄 고리가 줄과 함께 놓는다(`table/record_place/free.rs`).
use crate::renderer::typeset::{
    estimate_footnote_note_height, Control, FootnoteRef, FootnoteSource, PageItem, Paragraph, ResolvedStyleSet, TypesetEngine, TypesetState,
};

impl TypesetEngine {
    #[allow(clippy::too_many_arguments)]
    pub(super) fn place_line_controls<S: crate::storage::Storage>(
        &self,
        st: &mut TypesetState,
        para_idx: usize,
        para: &Paragraph,
        paragraphs: &[Paragraph],
        styles: &ResolvedStyleSet,
        section_index: usize,
        has_table: bool,
        storage: &S,
    ) -> Result<(), S::Error> {
        // [#7860] 표 셀(중첩 표 포함) 안 미주도 소유 경로와 함께 문서 순서로 모은다.
        let endnote_refs = crate::renderer::pagination::paragraph_endnote_refs_with_storage(section_index, para_idx, para, storage)?;
        for (ctrl_idx, ctrl) in para.controls.iter().enumerate() {
            // [Task #836] 미주 수집 — 문서 끝에 모아서 렌더
            for (en_ref, _) in endnote_refs.iter().filter(|(en_ref, _)| en_ref.control_index == ctrl_idx) {
                st.collect_endnote(en_ref.clone());
            }
            match ctrl {
                // [#6266] 비-TAC 양식 개체는 자기 배치(기준·정렬·오프셋)를 갖는 개체다.
                Control::Form(form) if !form.common.treat_as_char => {
                    st.append_item_with_storage(PageItem::Shape { para_index: para_idx, control_index: ctrl_idx }, storage)?;
                }
                Control::Shape(_) | Control::Picture(_) | Control::Equation(_) if !has_table && ctrl.is_treat_as_char_object() => {
                    // 제 줄이 놓인 (쪽, 단)의 항목이다.
                    let item = PageItem::Shape { para_index: para_idx, control_index: ctrl_idx };
                    match crate::renderer::typeset::table::record_place::objects::seated_column(st, para_idx, para, ctrl_idx).flatten() {
                        Some((page, column)) => st.append_routed_item(page, column, item),
                        None => st.append_item_with_storage(item, storage)?,
                    }
                    if let Control::Shape(shape) = ctrl {
                        self.register_inline_shape_notes(st, shape, para_idx, ctrl_idx, storage)?;
                    }
                }
                // [hwpx-cowork] 2026-12-24 9b: 글과 한 줄에 놓인 글자처럼 표의 칸 안 각주(한/글 2022 `n01_notes` k · `n02_anchor` l 은 그 줄의 쪽에 놓는다).
                Control::Table(table) if table.common.treat_as_char && st.col_count == 1 => {
                    self.leave_unclaimed_cell_notes(st, para, (para_idx, ctrl_idx), table, styles);
                }
                Control::Footnote(note) if !st.line_registered_notes.contains(&(para_idx, ctrl_idx)) => {
                    self.register_body_footnote(st, para_idx, para, paragraphs, ctrl_idx, note, styles);
                    self.reserve_current_body_note_area(st, paragraphs, styles);
                }
                _ => {}
            }
        }
        Ok(())
    }

    /// [Task #1052] 글자처럼 글상자(묶음 안 글상자 포함)의 각주 — 이 쪽 아래에 둔다(공개 문서 `issue9833__agri` 구역 7 문단 2894, 각주 몫 3,489).
    fn register_inline_shape_notes<S: crate::storage::Storage>(
        &self,
        st: &mut TypesetState,
        shape: &crate::model::shape::ShapeObject,
        para_index: usize,
        shape_control_index: usize,
        storage: &S,
    ) -> Result<(), S::Error> {
        let boxes = (0..shape.textbox_shape_count()).filter_map(|index| Some((index, shape.textbox_shape_at(index)?.drawing()?.text_box.as_ref()?)));
        for (tb_index, text_box) in boxes {
            for (tb_para_index, own) in text_box.paragraphs.iter().enumerate() {
                for (tb_control_index, control) in own.controls.iter().enumerate() {
                    let Control::Footnote(note) = control else { continue };
                    if st.pages.is_empty() {
                        continue;
                    }
                    let source = FootnoteSource::ShapeTextBox { para_index, shape_control_index, tb_index, tb_para_index, tb_control_index };
                    st.record_current_footnote_with_storage(FootnoteRef { column_index: 0, number: note.number, source, fragment: None }, storage)?;
                    st.add_footnote_height(estimate_footnote_note_height(note, self.dpi));
                }
            }
        }
        Ok(())
    }
}
