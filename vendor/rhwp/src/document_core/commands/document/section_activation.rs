//! 단 정의가 없는 파일의 유효 용지를 로드 단계에서 정한다.
//!
//! [hwpx-cowork] 2026-12-27 줄은 건드리지 않는다. 저장 세로 자리는 읽지 않으므로 옛 쪽 원점을 새로 매길 일이 없고, 줄 나눔은 줄마다 지금 자리에서 깎아 본 폭과 견주어
//! 받는다 — 한/글 2022 는 이런 문서의 줄도 폭이 맞으면 받는다(공개 문서 `square_picture_band_host`: 그림 옆 29,015 는 받고, 단보다 넓은 48,188 은 새로 짓는다).
use crate::model::{
    control::Control, document::Document, page::PageDef,
};
use crate::parser::FileFormat;

/// 저수준 파서는 선언 속성을 보존한다. 한컴이 실제로 활성화하는 기본 용지는
/// 파일을 여는 공통 경로에서만 적용하며, 셀 안의 단 정의를 본문 단으로 보지 않는다.
pub(super) fn activate_page_geometry(document: &mut Document, format: FileFormat) -> Vec<usize> {
    if !matches!(format, FileFormat::Hwp | FileFormat::Hwpx)
        || document.layout_profile().hwp3_layout()
    {
        return Vec::new();
    }
    let mut activated = Vec::new();
    for (index, section) in document.sections.iter_mut().enumerate() {
        let controls = || {
            section
                .paragraphs
                .iter()
                .flat_map(|paragraph| &paragraph.controls)
        };
        if !controls().any(|control| matches!(control, Control::SectionDef(_)))
            || controls().any(|control| matches!(control, Control::ColumnDef(_)))
        {
            continue;
        }
        let page = PageDef::a4_default();
        section.section_def.page_def = page.clone();
        for paragraph in &mut section.paragraphs {
            for control in &mut paragraph.controls {
                if let Control::SectionDef(definition) = control {
                    definition.page_def = page.clone();
                }
            }
        }
        activated.push(index);
    }
    activated
}
