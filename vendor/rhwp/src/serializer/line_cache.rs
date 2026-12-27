//! 외부 소비자에게 전달할 문단 줄 캐시의 유효성.

use crate::model::paragraph::{tab_ext_is_placeholder, LineSeg, Paragraph};

/// 원본 저장 위치의 스냅샷은 현재 줄 수와 대응할 때만 유효하다.
pub(super) fn source_vertical_positions(para: &Paragraph) -> Option<&[i32]> {
    para.positions_to_save()
        .map(Vec::as_slice)
        .filter(|positions| positions.len() == para.line_segs.len())
}

/// 편집/재조판 결과의 미계산 탭은 소비자가 다시 계산하도록 캐시를 생략한다.
/// 원본에서 읽은 정상 줄 분할은 미계산 탭 하나만으로 폐기하지 않는다.
/// `layout_space_metrics`는 줄 구성 결과와 함께 게시되는 재조판 출처이며,
/// 원본 저장 행에는 없다. dirty 행과 실제 재생성 행의 계약을 구분한다.
/// [hwpx-cowork] 2026-12-23 새 표 조판의 저장 되쓰기도 같은 규칙을 본다(`queries/record_save.rs`).
pub(crate) fn can_serialize_line_partition(para: &Paragraph) -> bool {
    if para.stored_text_partition_is_dirty() {
        return false;
    }
    // [hwpx-cowork] 2026-12-27 서식은 원문에 적혔고 줄은 아직 다시 나누지 않은 문단(범위 서식·용지 변경에서 화면 뒤쪽에 남은 문단)의 줄은
    // 옛 서식으로 나눈 것이다. 저장이 조판을 기다리지 않으므로(`finish_interactive_layout_for_export`) 이런 문단이 그대로 파일에 나갈 수 있다.
    // 한/글 2022 는 파일에 줄이 있으면 그 줄 나눔·줄 높이·줄 간격을 그대로 쓴다 — 실측(12, 0, 0, 3146): 한/글이 저장한 15쪽 문서의 본문을
    // 10 → 14pt 로 바꾸고 옛 줄을 적은 파일은 16쪽(줄 높이 1000·한 줄 59자 그대로), 줄을 뺀 파일은 26쪽(1400·42자). 줄 간격 160 → 200% 도
    // 같았다(15쪽·줄 간격 800 ↔ 16쪽·1000). 적지 않아 읽는 쪽이 새로 짓게 한다 — 다시 나눈 뒤의 줄도 어차피 적지 않는다(`is_built`).
    // 줄 나눔을 지키는 서식(밑줄·문단 위아래 간격 — `interactive_format_reflow` 가 거짓)은 줄이 그대로 맞으므로 적는다.
    if para.interactive_format_dirty && para.interactive_format_reflow {
        return false;
    }
    if para.layout_space_metrics.is_empty() {
        return true;
    }
    !para
        .text
        .chars()
        .filter(|&ch| ch == '\t')
        .enumerate()
        .any(|(index, _)| {
            para.tab_extended
                .get(index)
                .is_none_or(tab_ext_is_placeholder)
        })
}

/// [hwpx-cowork] 계산한 흐름 좌표로 원본의 줄 크기·기준선·간격을 덮어쓰지 않는다.
/// 편집으로 줄 구성이나 출처가 바뀌면 일반 저장 경로로 돌려보낸다.
pub(super) fn hwpx_original_body_line(para: &Paragraph) -> Option<&LineSeg> {
    let source = para.layout_original_body_line.as_deref()?;
    let [current] = para.line_segs.as_slice() else {
        return None;
    };
    (para.layout_source_text_partition && can_serialize_line_partition(para)
        && current.text_start == source.text_start
        && current.text_height == source.text_height
        && current.line_spacing == source.line_spacing
        && current.baseline_distance == source.baseline_distance
        && current.segment_width == source.segment_width)
        .then_some(source)
}
