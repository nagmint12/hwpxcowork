//! [hwpx-cowork] 2026-12-01 K9e: 빈 누름틀(ClickHere) 안내문(Direction)은 화면 조판에서 글처럼 자리를 차지한다.
//!
//! 한/글 2022(12.0.0.3146) 실측 — 저장 줄 없는 사용자 문서 두 개(구역 1 문단 27·26, 글 10자 + 빈 누름틀 + 글 34자,
//! 안내문 15자)를 한/글 COM 으로 다시 저장·PDF:
//! - 한/글이 다시 저장한 줄이 2줄(textpos 0·66, vertpos 50869·52849). textpos 66 은 안내문 15자를
//!   글자 축에 넣은 값이다(10 + 필드 부호 16 + 15 + 25). 한/글은 저장할 때 안내문을 필드 안 빨간 글로 써 넣는다
//!   (우리 파서는 그 잔재를 빈 필드로 정규화한다 — `Field::guide_residue`).
//! - PDF 는 안내문을 찍지 않고 그 문단을 1줄로 다시 짠다(남은 차이: 인쇄 조판은 따로 두지 않는다 — 엔진은 화면 조판).
//!
//! 그래서 안내문은 줄 나눔(흐름 인라인 폭 `FlowInlineControl`), 합성 줄(필드 자리의 삽입 런), 그리기(그 런을 빨간 기울임
//! 편집 전용으로 칠함 — `paragraph_layout::layout_click_here_and_bookmark_markers`)가 같은 글자·같은 폭을 읽는다.
//! 필드에 글이 들어가면(필드 범위가 비지 않으면) 안내문은 사라지고 문단이 다시 짜인다. 누름틀이 활성이어도 자리는 그대로다.

use super::{insert_control_text_run, ComposedParagraph, ComposedTextRun, SpaceMetric};
use crate::model::control::{Control, FieldType};
use crate::model::paragraph::Paragraph;
use crate::renderer::style_resolver::ResolvedStyleSet;

/// 빈 누름틀 하나의 안내문 자리.
pub(crate) struct ClickHereGuide<'a> {
    /// `para.controls` 안 필드 시작 컨트롤 번호.
    pub(crate) control_index: usize,
    /// 안내문이 놓이는 글자 자리(필드 시작 = 끝, `para.text` 글자 축).
    pub(crate) char_position: usize,
    /// 필드 시작 컨트롤의 UTF-16 자리(글자 모양 찾기).
    pub(crate) utf16_position: u32,
    pub(crate) text: &'a str,
    /// 필드 자리의 글자 모양 — 안내문 폭과 그리기가 같은 모양을 쓴다.
    pub(crate) char_style_id: u32,
}

/// 글이 없는 누름틀(메모 제외)의 안내문 목록(글자 자리 차례).
pub(crate) fn empty_click_here_guides(para: &Paragraph) -> Vec<ClickHereGuide<'_>> {
    if para.field_ranges.is_empty() {
        return Vec::new();
    }
    let utf16 = para.control_utf16_positions();
    let mut guides: Vec<_> = para
        .field_ranges
        .iter()
        .filter_map(|range| {
            let Some(Control::Field(field)) = para.controls.get(range.control_idx) else {
                return None;
            };
            if field.field_type != FieldType::ClickHere || range.start_char_idx != range.end_char_idx {
                return None;
            }
            let text = field.guide_text().filter(|text| !text.is_empty())?;
            let utf16_position = utf16.get(range.control_idx).copied().unwrap_or(0);
            Some(ClickHereGuide {
                control_index: range.control_idx,
                char_position: range.start_char_idx,
                utf16_position,
                text,
                char_style_id: super::find_active_char_shape(&para.char_shapes, utf16_position),
            })
        })
        .collect();
    guides.sort_by_key(|guide| (guide.char_position, guide.control_index));
    guides
}

/// 안내문 폭(px) — 자동 번호 표시 문자열과 같은 셈(글자마다 언어 글꼴, 반올림 없음).
pub(crate) fn guide_width_px(guide: &ClickHereGuide<'_>, styles: &ResolvedStyleSet) -> f64 {
    guide
        .text
        .chars()
        .map(|ch| {
            let style = crate::renderer::layout::resolved_to_text_style(
                styles,
                guide.char_style_id,
                crate::renderer::style_resolver::detect_lang_category(ch),
            );
            let mut bytes = [0u8; 4];
            crate::renderer::layout::estimate_text_width_unrounded(ch.encode_utf8(&mut bytes), &style)
        })
        .sum()
}

/// 합성 줄의 필드 자리에 안내문 런을 끼운다(원문 글자 축은 그대로 — 삽입 런은 글자 수 0).
pub(super) fn project(composed: &mut ComposedParagraph, para: &Paragraph) {
    for guide in empty_click_here_guides(para).into_iter().rev() {
        let run = ComposedTextRun {
            text: guide.text.to_string(),
            char_style_id: guide.char_style_id,
            inserted_control_text: true,
            space_metric: SpaceMetric::Stored,
            regenerated_font_metrics: super::text_metric_origin::regenerated_row(para, 0),
            literal_figure_space: false,
            literal_soft_hyphen: false,
            ..Default::default()
        };
        for run in super::split_runs_by_lang(vec![run]) {
            insert_control_text_run(composed, guide.char_position, run);
        }
    }
}
