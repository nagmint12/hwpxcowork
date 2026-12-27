//! [hwpx-cowork] 2026-12-27 켜는 판에서 고친 자리. 자료와 기대값은 모두 한/글 2022(12.0.0.3146)가 새로 짓거나 저장한 줄 자리다(`samples/hwpx/record-floats/*.lines.txt` — 문단 쪽:자리).
use super::hangul_tests::{assert_lines, body_lines, opened};
use crate::document_core::DocumentCore;

/// '빈 줄 감추기' 구역에서 단 끝에 넘친 빈 줄은 단마다 둘까지 감춘다. 쪽마다 세면 둘째 단의 빈 줄이 다음 쪽을 열었고(공개 문서 `issue7826` 9 → 10쪽), 셋째 빈 줄은 다음 단의 첫 줄로 보인다.
#[test]
fn blank_lines_are_hidden_two_for_each_column() {
    assert_lines("hide_cols", &[]);
}

/// 단이나 쪽의 맨 위에 온 빈 줄은 감추지 않는다 — 단 나누기·쪽 나누기 뒤, 제목과 함께 넘어온 것, 표 아래.
#[test]
fn blank_lines_at_the_top_of_a_column_stay() {
    assert_lines("hide_tops", &[]);
}

/// 표를 넘긴 빈 앵커의 줄도 안 들어 그 표가 선 쪽으로 가면 줄은 쪽 위끝에 폭 0 으로 남는다. 표 아래에 두면 뒤 글이 한 줄 낮았다(공개 문서 `issue6032` 6,164 ↔ 8,725).
#[test]
fn an_anchor_line_that_follows_its_table_to_the_next_page_takes_no_room() {
    assert_lines("edge_anchor", &[]);
}

/// 글자처럼 표에 행 넷을 넣어 뒤의 빈 줄이 본문을 38 넘는다. 다음 문단이 쪽 나누기여도 한/글은 그 빈 줄에 한 쪽을 준다(같은 표를 처음부터 그려 둔 둘째 사례가 기대값이다).
#[test]
fn a_blank_line_pushed_past_the_body_opens_a_page() {
    let mut core = opened("tail_blank");
    for _ in 0..4 {
        core.insert_table_row_native(0, 29, 0, 0, true).unwrap();
    }
    core.paginate_if_needed();
    let mut again = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
    again.paginate_if_needed();
    for (when, core) in [("화면", &core), ("다시 연 문서", &again)] {
        let (lines, _) = body_lines(core);
        let first = |para: usize| lines[&para][0];
        // 첫 사례의 문단 29~31 은 둘째 사례의 63~65 와 같아졌다.
        let (table, blank, broken) = (first(29).1, first(30), first(31));
        assert!((table - 55_440).abs() <= 10, "이 시험의 전제: 표 줄 {table}");
        assert_eq!((blank, broken), ((2, blank.1), (3, broken.1)), "{when}: 빈 줄 · 쪽 나눈 글의 쪽");
        assert!(blank.1.abs() <= 10 && broken.1.abs() <= 10, "{when}: {blank:?} {broken:?}");
    }
}

/// 쪽 끝까지 이어지는 어울림 표와 겹치는 자리차지 그림·글상자는 개체만 다음 쪽으로 가서 표의 남은 조각 아래에 선다. 그 문단과 뒤 글은 표 옆에 남는다.
#[test]
fn a_shape_pushed_out_by_a_table_waits_behind_it() {
    assert_lines("push_behind", &[]);
    // 기다리는 것이 둘 · 조각과 함께 안 드는 높이 60,000 · 쪽 나누기 앞 · 각주 · 두 단 · 문서의 끝.
    assert_lines("push_end", &[]);
}
