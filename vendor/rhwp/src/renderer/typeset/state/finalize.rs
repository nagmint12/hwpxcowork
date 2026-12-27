//! 확정 페이지의 빈 꼬리·머리말·꼬리말·쪽 번호를 마무리한다.
use crate::renderer::typeset::{
    HeaderFooterApply, HeaderFooterRef,
    PageContent, PageItem, Paragraph,
};
/// 페이지 번호 + 머리말/꼬리말 최종 할당 (기존 Paginator::finalize_pages와 동일)
pub(in crate::renderer::typeset) fn finalize_pages(
    pages: &mut [PageContent],
    hf_entries: &[(usize, HeaderFooterRef, bool, HeaderFooterApply)],
    page_number_pos: &Option<crate::model::control::PageNumberPos>,
    paragraphs: &[Paragraph],
) {
    match finalize_pages_with_storage(
        pages,
        hf_entries,
        page_number_pos,
        paragraphs,
        &crate::storage::Unbounded,
    ) {
        Ok(()) => (),
        Err(never) => match never {},
    }
}
pub(in crate::renderer::typeset) fn finalize_pages_with_storage<S: crate::storage::Storage>(
    pages: &mut [PageContent],
    hf_entries: &[(usize, HeaderFooterRef, bool, HeaderFooterApply)],
    page_number_pos: &Option<crate::model::control::PageNumberPos>,
    paragraphs: &[Paragraph],
    storage: &S,
) -> Result<(), S::Error> {
    // 쪽번호: PageNumberAssigner 가 NewNumber 1회 적용 + 단조 증가를 보장 (Issue #353)
    // 머리말/꼬리말 선택은 engine.rs 와 같은 규칙을 쓴다 — 종류별로 누적하고 쪽 홀짝에
    // 더 구체적인 것을 고른다. 한 변수에 덮어쓰면 등장 순서가 구체성을 이긴다 (#3234).
    let mut active_hf = crate::renderer::pagination::ActiveHeaderFooter::default();
    let events = crate::renderer::page_number::PageControlEvents::collect_with_storage(
        pages, paragraphs, storage,
    )?;
    let mut assigner =
        crate::renderer::page_number::PageNumberAssigner::new_for_pages(&events.new_numbers, 1);

    for (i, page) in pages.iter_mut().enumerate() {
        let page_num = assigner.assign_with_storage(page, storage)?;

        // 이 페이지에 속하는 머리말/꼬리말 갱신
        let page_last_para = page
            .column_contents
            .iter()
            .flat_map(|col| col.items.iter())
            .filter_map(|item| match item {
                PageItem::FullParagraph { para_index } => Some(*para_index),
                PageItem::PartialParagraph { para_index, .. } => Some(*para_index),
                PageItem::Table { para_index, .. } => Some(*para_index),
                PageItem::PartialTable { para_index, .. } => Some(*para_index),
                PageItem::Shape { para_index, .. } => Some(*para_index),
                PageItem::EndnoteSeparator { .. } => None,
            })
            .max();

        if let Some(last_pi) = page_last_para {
            active_hf.accumulate_with_storage(hf_entries, last_pi, storage)?;
        }

        page.page_number = page_num;
        page.page_number_restarted = assigner.last_restarted();
        let (current_header, current_footer) = active_hf.active_with_storage(page_num, storage)?;
        page.active_header = current_header;
        page.active_footer = current_footer;
        if !events.positions.is_empty() {
            page.page_number_pos = events
                .active_position(i)
                .map(|value| crate::storage::try_clone(value, storage))
                .transpose()?;
        } else if !assigner.should_hide_page_number() {
            page.page_number_pos = crate::storage::try_clone(page_number_pos, storage)?;
        }

        // 한 컨트롤의 감추기는 소스 위치가 매핑된 한 쪽에만 적용한다.
        if let Some((_, hide)) = events.hides.iter().rev().find(|(target, _)| *target == i) {
            page.page_hide = Some(crate::storage::try_clone(hide, storage)?);
        }
    }
    Ok(())
}
