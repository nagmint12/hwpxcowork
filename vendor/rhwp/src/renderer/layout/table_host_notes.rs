//! [hwpx-cowork] 2026-12-26 글 없이 안쪽 표와 각주·미주 번호만 든 칸 문단의 번호.
//!
//! 번호는 줄 그리기가 부호가 든 줄에 그린다. 그런데 이런 문단은 표 배치만 부르고 줄 그리기를 건너뛰는 갈래가 있어(쪽을 넘는 표의 칸 전부, 한 쪽에 드는 표의
//! 떠 있는 표 문단) 번호가 한 번도 안 그려졌다. 한/글 2022 는 글자처럼 표면 표와 같은 줄에 부호 차례대로, 떠 있는 표면 표 아래 첫 줄에 한 번 그린다
//! (시험지 `n07_host`). 칸이 나뉘면 그 줄이 든 조각에만 그린다.
use super::super::composer::ComposedParagraph;
use super::*;

pub(super) fn has_notes(para: &Paragraph) -> bool {
    para.controls.iter().any(|control| matches!(control, Control::Footnote(_) | Control::Endnote(_)))
}

/// 글 조각이 없는 문단에 번호와 글자처럼 표가 함께 있는가 — 표 배치와 줄 그리기가 한 자(`inline_control_pen`)로 놓는다.
pub(super) fn notes_beside_tables(para: &Paragraph, composed: &ComposedParagraph) -> bool {
    has_notes(para)
        && composed.lines.iter().all(|line| line.runs.is_empty())
        && para.controls.iter().any(|control| matches!(control, Control::Table(table) if table.common.treat_as_char))
}

/// 줄 소속을 답하지 못하는 문단(손댄 줄·없는 줄)의 개체마다의 줄.
pub(super) fn control_lines(para: &Paragraph) -> Vec<usize> {
    (0..para.controls.len()).map(|index| control_line_seg_index(para, index).unwrap_or(0)).collect()
}

