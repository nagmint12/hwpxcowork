//! 저장 각주 줄의 소유·분할·본문 충돌 Query. 입력의 기존 유효성 조건을 유지한다.

use crate::renderer::typeset::{
    compose_paragraph, hwpunit_to_px, Control, Footnote, FootnoteFragment, FormattedParagraph, Paragraph, TypesetState,
};

/// [hwpx-cowork] 각주 줄 높이·줄간격(px) — 각주 문단을 이어 한 줄씩. 빈 문단은 400HU 안내 줄.
pub(in crate::renderer::typeset) fn footnote_line_metrics(
    footnote: &Footnote,
    dpi: f64,
) -> Vec<(f64, f64)> {
    let mut lines = Vec::new();
    for para in &footnote.paragraphs {
        let composed = compose_paragraph(para);
        if composed.lines.is_empty() {
            lines.push((hwpunit_to_px(400, dpi), 0.0));
        }
        for line in &composed.lines {
            lines.push((
                hwpunit_to_px(line.line_height, dpi),
                hwpunit_to_px(line.line_spacing, dpi),
            ));
        }
    }
    lines
}

/// [hwpx-cowork] 앞 `k` 줄 각주 조각의 내용 높이(마지막 줄 뒤 줄간격 제외).
pub(in crate::renderer::typeset) fn footnote_prefix_height(lines: &[(f64, f64)], k: usize) -> f64 {
    let k = k.min(lines.len());
    lines[..k]
        .iter()
        .enumerate()
        .map(|(index, (height, spacing))| height + if index + 1 < k { *spacing } else { 0.0 })
        .sum()
}

/// [hwpx-cowork] 저장 쪽 나눔을 따르지 않는 문서(새로 만든·편집한 문서)에서, 쪽의 각주 자리를 표시 줄을
/// 놓는 때에 잡는다. 한/글 2022 회귀 F(본문, 여러 줄 표시 문단): 표시 줄 아래에 들어가는 만큼(가능하면
/// 통째, 아니면 앞 몇 줄) 각주를 먼저 두고, 표시 문단의 뒤 줄은 그 각주 위에 들어갈 때만 이 쪽에 둔다 —
/// 채움 26·각주 3줄은 각주 3줄이 0쪽·표시 문단 둘째 줄부터 1쪽, 채움 28·각주 3줄은 각주 첫 줄만 0쪽.
/// 종전에는 문단을 다 놓은 뒤 각주를 등록해 뒤 줄이 각주 자리를 먼저 차지했다(각주가 통째로 다음 쪽
/// 이거나, 남은 자리 없이 본문 위에 겹침). 돌려주는 값은 다음 쪽에서 시작할 줄. 저장 경계 경로
/// (`native_hwp5_first_footnote_overlap_break_line`)가 먼저 보고, HWP5 저장 쪽 나눔은 건드리지 않는다.
pub(in crate::renderer::typeset) fn first_footnote_reserve_break_line(
    st: &TypesetState,
    para_idx: usize,
    para: &Paragraph,
    fmt: &FormattedParagraph,
    available: f64,
    dpi: f64,
) -> Option<usize> {
    let line_count = fmt.line_heights.len();
    if st.profile.hwp5_stored_pagination_layout()
        || st.col_count != 1
        || line_count < 2
        || para.line_segs.len() < line_count
    {
        return None;
    }
    // 문단 안 각주를 표시 순서대로 — (표시 줄, 각주 줄 높이들).
    let positions = para.control_text_positions();
    // [hwpx-cowork] 2026-12-22 ups093: 표시 줄과 통째 높이는 이 쪽에 실제로 잡고 그리는 측정값(`own_line_notes`)을 쓴다. 저장 줄 시작은 조판
    // 부호 폭(8)을 포함한 위치라 글자 번호(`control_text_positions`)와 견주면 각주가 여럿인 문단의 뒤 각주가 앞 줄로 잡혀 자리가
    // 부풀고, 들어가는 끝 줄을 다음 쪽으로 넘겼다(issue10520 문단 781: 끝 줄 아래끝 48540 + 앞 각주 15368 ≤ 64630 — 한/글 2022 는
    // 그 쪽, 엔진은 뒤 3천여 줄이 한 쪽씩 밀렸다).
    let measured = |index: usize| {
        st.own_line_notes
            .iter()
            .find(|note| note.para_index == para_idx && note.control_index == index)
            .map(|note| (note.line, note.content_height))
    };
    let notes: Vec<(usize, Vec<(f64, f64)>, Option<f64>)> = para
        .controls
        .iter()
        .enumerate()
        .filter_map(|(index, control)| match control {
            Control::Footnote(footnote) => {
                let position = *positions.get(index)?;
                let marker_line = para.line_segs[..line_count]
                    .iter()
                    .rposition(|line| line.text_start as usize <= position)?;
                let own = measured(index).filter(|(line, _)| *line < line_count);
                Some((
                    own.map_or(marker_line, |(line, _)| line),
                    footnote_line_metrics(footnote, dpi),
                    own.map(|(_, height)| height),
                ))
            }
            _ => None,
        })
        .filter(|(_, lines, _)| !lines.is_empty())
        .collect();
    let first_marker = notes.iter().map(|(line, _, _)| *line).min()?;
    if first_marker + 1 >= line_count {
        return None;
    }
    let bottom = |line: usize| {
        st.current_height
            + fmt.spacing_before
            + fmt.line_advances_sum(0..line)
            + fmt.line_heights[line]
    };
    if bottom(first_marker) > available + 0.5 {
        return None;
    }
    let fits = |height: f64, body_bottom: f64| {
        st.footnote_fragment_fits_body_bottom(height, true, false, body_bottom, false)
    };
    // 줄마다: 앞서 잡은 각주 자리 위에 줄이 들어가는지 보고, 그 줄의 표시 각주를 들어가는 만큼 잡는다.
    // 한 각주가 앞 몇 줄만 들어가면 같은 쪽의 뒤 각주는 자리를 갖지 못한다(다음 쪽으로 이어진다).
    let mut reserved = 0.0_f64;
    let mut reserved_count = 0usize;
    let mut closed = false;
    for line in first_marker..line_count {
        if line > first_marker && reserved_count > 0 && !fits(reserved, bottom(line)) {
            return Some(line);
        }
        for (_, lines, whole) in notes.iter().filter(|(marker, _, _)| *marker == line) {
            let height = |k: usize| match whole {
                Some(whole) if k == lines.len() => *whole,
                Some(whole) => footnote_prefix_height(lines, k).min(*whole),
                None => footnote_prefix_height(lines, k),
            };
            if closed {
                continue;
            }
            let between = if reserved_count > 0 {
                st.footnote_between_notes_margin
            } else {
                0.0
            };
            let taken = (1..=lines.len()).rev().find(|&k| {
                fits(
                    reserved + between + height(k),
                    bottom(line),
                )
            });
            match taken {
                Some(k) => {
                    reserved += between + height(k);
                    reserved_count += 1;
                    closed = k < lines.len();
                }
                None => closed = true,
            }
        }
    }
    None
}

/// RowBreak 표가 쪽 경계를 넘을 때 순서대로 배치할 셀 각주.
///
/// 일반 표는 표 조판 뒤 한 페이지에 모아 등록하는 기존 계약을 유지한다. 표 본체와
/// 모든 각주가 새 쪽 하나에는 들어가지만 현재 잔여에는 전부 들어가지 않는 작은
/// RowBreak 표만 이 정보를 이용해 fragment별 각주 예약을 늦춘다.
#[derive(Debug, Clone, Copy)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub(in crate::renderer::typeset) struct NativeHwp5FootnoteFragmentSplit {
    pub(in crate::renderer::typeset) prefix: FootnoteFragment,
    pub(in crate::renderer::typeset) prefix_height: f64,
    pub(in crate::renderer::typeset) suffix: FootnoteFragment,
    pub(in crate::renderer::typeset) suffix_height: f64,
    /// 첫 두 stored line이 모두 `vpos=0`인 명시적 다음 physical page 시작.
    pub(in crate::renderer::typeset) force_next_page: bool,
}
crate::storage::clone_copy!(NativeHwp5FootnoteFragmentSplit);

