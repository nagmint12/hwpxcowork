//! 외부 소비자에게 전달할 문단 줄 캐시의 유효성.

use crate::model::paragraph::{tab_ext_is_placeholder, LineSeg, Paragraph};

/// 원본 저장 위치의 스냅샷은 현재 줄 수와 대응할 때만 유효하다.
pub(super) fn source_vertical_positions(para: &Paragraph) -> Option<&[i32]> {
    para.source_line_seg_vertical_pos
        .as_deref()
        .filter(|positions| positions.len() == para.line_segs.len())
}

/// 편집/재조판 결과의 미계산 탭은 소비자가 다시 계산하도록 캐시를 생략한다.
/// 원본에서 읽은 정상 줄 분할은 미계산 탭 하나만으로 폐기하지 않는다.
/// `layout_space_metrics`는 줄 구성 결과와 함께 게시되는 재조판 출처이며,
/// 원본 저장 행에는 없다. dirty 행과 실제 재생성 행의 계약을 구분한다.
pub(super) fn can_serialize_line_partition(para: &Paragraph) -> bool {
    if para.stored_text_partition_is_dirty() {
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

/// 재구성된 축의 단독 표 줄은 문자 분할이 없고 원본 쪽 좌표도 아니다.
/// HWPX 소비자가 표의 물리 상자로 줄을 다시 구성하도록 해당 캐시만 생략한다.
pub(super) fn can_serialize_hwpx_line_partition(para: &Paragraph) -> bool {
    can_serialize_line_partition(para) && !para.rebased_single_table_row()
}

/// [hwpx-cowork] 2026-12-23 저장기가 이 문단의 줄을 파일에 적는가 — 새 표 조판의 저장 되쓰기가 같은 규칙을 본다(`queries/record_save.rs`).
pub(crate) fn keeps_line_partition(para: &Paragraph, hwpx: bool) -> bool {
    if hwpx {
        can_serialize_hwpx_line_partition(para)
    } else {
        can_serialize_line_partition(para)
    }
}

/// [hwpx-cowork] 계산한 흐름 좌표로 원본의 줄 크기·기준선·간격을 덮어쓰지 않는다.
/// 편집으로 줄 구성이나 출처가 바뀌면 일반 저장 경로로 돌려보낸다.
pub(super) fn hwpx_original_body_line(para: &Paragraph) -> Option<&LineSeg> {
    let source = para.layout_original_body_line.as_deref()?;
    let [current] = para.line_segs.as_slice() else {
        return None;
    };
    (para.layout_source_text_partition && can_serialize_hwpx_line_partition(para)
        && current.text_start == source.text_start
        && current.text_height == source.text_height
        && current.line_spacing == source.line_spacing
        && current.baseline_distance == source.baseline_distance
        && current.segment_width == source.segment_width)
        .then_some(source)
}
