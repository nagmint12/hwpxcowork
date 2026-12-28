//! [hwpx-cowork] 2026-12-28 편집기 플러그인의 '내 수정' 짝짓기(`studio/plugin/align.ts`)가 바뀐 문단만 다시 읽게 하는 창구.
//!
//! 문단 하나를 고쳐도 플러그인은 본문 문단과 표 칸의 글을 모두 다시 읽었다(9,497문단·9,000칸 약 0.1초, 1,001쪽 표 0.66초).
//! 여기서 문단마다 '플러그인이 읽는 것 전부'의 지문을 한 번에 준다 — 지문이 같은 문단은 앞서 읽은 것을 그대로 쓴다.
//! 무엇이 바뀌었는지 알림에 기대지 않고 지금 모델에서 바로 구하므로 붙여넣기·되돌리기·표 구조·원격 반영에도 맞다.
use super::HwpDocument;
use crate::document_core::helpers::get_textbox_at;
use crate::model::control::Control;
use crate::model::paragraph::Paragraph;
use crate::model::table::Table;
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use wasm_bindgen::prelude::*;

/// 표 캡션을 가리키는 칸 번호(`get_cell_paragraph_ref` 와 같은 약속).
const CAPTION_CELL: usize = 65534;

fn hash_texts(paragraphs: &[Paragraph], h: &mut DefaultHasher) {
    paragraphs.len().hash(h);
    for p in paragraphs {
        p.text.hash(h);
    }
}

fn hash_table(table: &Table, h: &mut DefaultHasher) {
    (table.row_count, table.col_count, table.cells.len()).hash(h);
    match table.caption.as_ref() {
        Some(caption) => hash_texts(&caption.paragraphs, h),
        None => usize::MAX.hash(h),
    }
    for cell in &table.cells {
        (cell.row, cell.col, cell.row_span, cell.col_span).hash(h);
        hash_texts(&cell.paragraphs, h);
    }
}

/// 표가 아닌 컨트롤에서 플러그인이 읽는 문단: 글상자(0번)·그림 캡션.
fn object_paragraphs(control: &Control) -> Option<&[Paragraph]> {
    match control {
        Control::Shape(shape) => get_textbox_at(shape, 0).map(|t| t.paragraphs.as_slice()),
        Control::Picture(picture) => picture.caption.as_ref().map(|c| c.paragraphs.as_slice()),
        _ => None,
    }
}

/// 본문 문단 하나의 지문 — 글, 컨트롤의 수와 종류, 표의 크기·칸 자리·칸 글, 캡션·글상자 글.
fn paragraph_stamp(paragraph: &Paragraph) -> f64 {
    let mut h = DefaultHasher::new();
    paragraph.text.hash(&mut h);
    if !paragraph.controls.is_empty() {
        paragraph.control_text_positions().len().hash(&mut h);
        for control in &paragraph.controls {
            std::mem::discriminant(control).hash(&mut h);
            match control {
                Control::Table(table) => hash_table(table, &mut h),
                other => match object_paragraphs(other) {
                    Some(paragraphs) => hash_texts(paragraphs, &mut h),
                    None => usize::MAX.hash(&mut h),
                },
            }
        }
    }
    // JS 수가 정확히 담는 53비트
    (h.finish() >> 11) as f64
}

#[wasm_bindgen]
impl HwpDocument {
    /// 구역의 본문 문단마다 글·표 구조·칸 글의 지문(문단 차례). 지문이 같으면 플러그인이 읽는 값이 모두 같다.
    #[wasm_bindgen(js_name = getParagraphTextStamps)]
    pub fn get_paragraph_text_stamps(&self, section_idx: u32) -> Vec<f64> {
        self.document
            .sections
            .get(section_idx as usize)
            .map(|section| section.paragraphs.iter().map(paragraph_stamp).collect())
            .unwrap_or_default()
    }

    /// 본문 문단 하나의 1단 중첩 문단을 한 번에 — 차례와 값은 `web/refmap.js` 의 `rhwpNestedList` 와 같다.
    /// JSON `[[컨트롤, 칸, 칸 문단, 종류(0 칸·1 캡션·2 글상자/그림 캡션), 표 순번, 행, 열, 행 병합, 열 병합, 글], …]`.
    #[wasm_bindgen(js_name = getNestedParagraphTexts)]
    pub fn get_nested_paragraph_texts(&self, section_idx: u32, para_idx: u32) -> String {
        type Row<'a> = (usize, usize, usize, u8, usize, u16, u16, u16, u16, &'a str);
        let mut rows: Vec<Row> = Vec::new();
        let paragraph = self
            .document
            .sections
            .get(section_idx as usize)
            .and_then(|section| section.paragraphs.get(para_idx as usize));
        let mut table_ord = 0;
        for (ci, control) in paragraph.iter().flat_map(|p| p.controls.iter()).enumerate() {
            if let Control::Table(table) = control {
                let caption = table.caption.iter().flat_map(|c| c.paragraphs.iter());
                rows.extend(caption.enumerate().map(|(k, p)| {
                    (ci, CAPTION_CELL, k, 1, table_ord, 0, 0, 0, 0, p.text.as_str())
                }));
                for (c, cell) in table.cells.iter().enumerate() {
                    let at = (cell.row, cell.col, cell.row_span, cell.col_span);
                    rows.extend(cell.paragraphs.iter().enumerate().map(|(k, p)| {
                        (ci, c, k, 0, table_ord, at.0, at.1, at.2, at.3, p.text.as_str())
                    }));
                }
                table_ord += 1;
            } else if let Some(paragraphs) = object_paragraphs(control) {
                rows.extend(paragraphs.iter().enumerate().map(|(k, p)| {
                    (ci, 0, k, 2, 0, 0, 0, 0, 0, p.text.as_str())
                }));
            }
        }
        serde_json::to_string(&rows).expect("중첩 문단 글은 JSON 으로 쓸 수 있다")
    }
}
