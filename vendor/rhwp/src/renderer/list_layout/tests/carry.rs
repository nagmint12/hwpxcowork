//! 이어받기 비교: 뒤 조각이 같아지는 조건.
use super::super::*;

/// 글자 자리와 줄 번호가 같아도 앞에서 쓴 가로 조각 수가 다르면 뒤 조각의 기록(`ParaRec.first_seg`)이 달라진다.
#[test]
fn a_different_segment_count_is_a_different_future() {
    let carry = |k, seg| {
        let start = LineStart {
            para: 0,
            line: 2,
            utf16: 20,
            seg,
            stored: false,
        };
        let list = ListCarry {
            piece: 1,
            start: Some(start),
            queue: vec![],
            tried: vec![],
            built: Default::default(),
        };
        TableCarry {
            k,
            lists: vec![(0, list)],
            ..Default::default()
        }
    };
    assert!(carry(1, 4).same_future(&carry(2, 4)));
    assert!(!carry(1, 4).same_future(&carry(1, 2)));
}
