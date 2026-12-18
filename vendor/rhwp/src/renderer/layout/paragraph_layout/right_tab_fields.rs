//! 오른쪽 탭의 동적 필드 상자는 표시값(과 필드 종류에 따른 뒤 칸)까지 정렬 폭에 포함한다.
//! 같은 조회를 런 폭 측정과 실제 문자 배치에 적용한다.
//!
//! [hwpx-cowork] 2026-12-09 C5(lane S): 쪽 번호·전체 쪽 수 자동 번호 뒤에는 반각 칸이 없다 — 한/글 2022 PDF 글자 기준점
//! (lane M 시험지 fl_heur2 `c5-rt-{literal,pagenum,totalpage,pagenum-tail}`, 원본·재저장 두 번 같은 값,
//! `artifacts/firstline-ref-20261208/: 오른쪽 탭(40000) 뒤 쪽 번호 끝 글자가 글자 숫자 "12" 끝과 같은
//! x(50400)이고, 번호 뒤 '쪽'은 번호에 붙는다. 그래서 그 둘의 뒤 칸은 0 이다. 다만 블록 폭은 그대로 표시값(자동 번호 표시 글자 —
//! `effective_text_for_metrics`)으로 잰다 — 뒤 칸만 빼고 블록 폭 덮어쓰기까지 건너뛰면 기본 길이 자리표시 글자를 재어
//! '번호 + 쪽'의 차례가 뒤집혔다(m1). 그 밖의 동적 필드(U+0015–0017·경로 필드)는 잰 적이 없어 종전 반각 칸 그대로.

use super::*;
use crate::model::control::{AutoNumberType, FieldType};
use std::ops::Range;

pub(super) fn tail_space(
    para: Option<&Paragraph>,
    range: Range<usize>,
    styles: &ResolvedStyleSet,
) -> f64 {
    dynamic_field_slot(para, range, styles).unwrap_or(0.0)
}

/// 범위 안에 동적 필드가 하나 있으면 그 뒤 칸 폭(쪽 번호·전체 쪽 수 = 0, 그 밖 = 반각), 없거나 여럿이면 `None`.
fn dynamic_field_slot(
    para: Option<&Paragraph>,
    range: Range<usize>,
    styles: &ResolvedStyleSet,
) -> Option<f64> {
    let para = para?;
    let mut positions: Vec<usize> = para
        .text
        .chars()
        .enumerate()
        .filter_map(|(position, character)| {
            (range.contains(&position) && matches!(character, '\u{0015}'..='\u{0017}'))
                .then_some(position)
        })
        .collect();
    let mut page_numbers: Vec<usize> = Vec::new();
    for kind in [AutoNumberType::Page, AutoNumberType::TotalPage] {
        page_numbers.extend(
            LayoutEngine::resolve_auto_number_placeholder_positions(para, kind)
                .into_iter()
                .filter(|position| range.contains(position)),
        );
    }
    positions.extend(page_numbers.iter().copied());
    for field in &para.field_ranges {
        if range.contains(&field.start_char_idx)
            && matches!(para.controls.get(field.control_idx),
                Some(Control::Field(control)) if control.field_type == FieldType::Path)
        {
            positions.push(field.start_char_idx);
        }
    }
    positions.sort_unstable();
    positions.dedup();
    let [position] = positions.as_slice() else {
        return None;
    };
    if page_numbers.contains(position) {
        return Some(0.0);
    }
    Some(
        para.char_shape_id_at(*position)
            .and_then(|id| styles.char_styles.get(id as usize))
            .map_or(0.0, |style| style.font_size * 0.5),
    )
}

pub(super) fn apply_block_width(
    style: &mut TextStyle,
    line: &ComposedLine,
    run_index: usize,
    para: Option<&Paragraph>,
    styles: &ResolvedStyleSet,
) {
    let run = &line.runs[run_index];
    let model_chars: Vec<char> = run.text.chars().collect();
    let Some(tab) = model_chars.iter().rposition(|character| *character == '\t') else {
        return;
    };
    if line
        .runs
        .iter()
        .skip(run_index + 1)
        .any(|run| run.text.contains('\t'))
    {
        return;
    }
    let start = line.char_start
        + line
            .runs
            .iter()
            .take(run_index)
            .map(|run| run.text.chars().count())
            .sum::<usize>();
    let end = start
        + line
            .runs
            .iter()
            .skip(run_index)
            .map(|run| run.text.chars().count())
            .sum::<usize>();
    let Some(padding) = dynamic_field_slot(para, start + tab + 1..end, styles) else {
        return;
    };
    let displayed = effective_text_for_metrics(run);
    let Some((before, after)) = displayed.rsplit_once('\t') else {
        return;
    };
    let mut measured = style.clone();
    measured.right_tab_block_width_override = None;
    let before_width = estimate_text_width(before, &measured);
    let (_, tab_type, _) = find_next_tab_stop(
        style.line_x_offset + before_width,
        &style.tab_stops,
        if style.default_tab_width > 0.0 {
            style.default_tab_width
        } else {
            48.0
        },
        style.auto_tab_right,
        style.available_width,
        style.text_start_offset,
    );
    if tab_type != 1 {
        return;
    }
    let width = estimate_text_width(after, &measured)
        + line
            .runs
            .iter()
            .skip(run_index + 1)
            .map(|run| {
                estimate_text_width(effective_text_for_metrics(run), &run.text_style(styles))
            })
            .sum::<f64>();
    style.right_tab_block_width_override = Some(width + padding);
}
