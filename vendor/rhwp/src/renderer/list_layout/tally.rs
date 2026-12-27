//! [hwpx-cowork] 2026-12-23 0 이어야 하는 셈. 시험과 진단(`tableLayoutStats`)이 읽는다.
use super::Halt;
use std::cell::RefCell;

/// 하나라도 0 이 아니면 조판이 스스로 멈췄거나 그릴 기록이 없었던 것이다.
pub(crate) const TALLIES: [&str; 7] = [
    "late_halt",
    "list.stalled",
    "piece.stalled",
    "line.build_end",
    "inline_height_split",
    "record_missing",
    // 그리려던 기록이 지금 표의 것이 아니었다(`WholeTable::fits`). 미룬 편집이 기록을 다시 짜지 않은 것이다.
    "record_stale",
];
thread_local! {
    static TALLY: RefCell<[u64; TALLIES.len()]> = const { RefCell::new([0; TALLIES.len()]) };
}
/// 스레드 전역 누적.
pub(crate) fn tally(name: &'static str) {
    let at = TALLIES.iter().position(|known| *known == name);
    debug_assert!(at.is_some(), "셈 표에 없는 이름: {name}");
    if let Some(at) = at {
        TALLY.with_borrow_mut(|counts| counts[at] += 1);
    }
}
pub(crate) fn tallies() -> [(&'static str, u64); TALLIES.len()] {
    TALLY.with_borrow(|counts| std::array::from_fn(|at| (TALLIES[at], counts[at])))
}
#[cfg(test)]
pub(crate) fn reset_tallies() {
    TALLY.set(Default::default());
}
/// 진단 사본이 제 셈을 따로 모으는 동안 제품의 셈을 빼 둔다. 사라질 때(오류로 빠져나갈 때도) 되돌려, 진단이 낸 멈춤이 제품의 셈에 섞이지 않는다.
pub(crate) struct OwnTallies([u64; TALLIES.len()]);
impl OwnTallies {
    pub(crate) fn begin() -> Self {
        Self(TALLY.replace(Default::default()))
    }
}
impl Drop for OwnTallies {
    fn drop(&mut self) {
        TALLY.set(self.0);
    }
}

/// 고리가 스스로 멈췄으면(`Halt::ALL`) 센다. 줄 층이 못 짓는 문단 따위는 고리의 잘못이 아니다.
pub(crate) fn halted(halt: Halt) {
    if Halt::ALL.contains(&halt) {
        tally(halt.0);
    }
}
