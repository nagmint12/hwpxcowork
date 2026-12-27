//! 문단/표에서 참조한 각주와 구역/문서 끝 미주의 처리 경계.
//! footnotes는 내용 측정·소유 쪽 선택, reservation은 쪽 예산 반영,
//! endnotes는 참조 순서·준비·측정·수용 Query·배치를 담당한다.
//! 표 fragment 큐의 수명은 table/continuation이 계속 소유한다.

pub(super) mod endnotes;
pub(super) mod footnotes;
pub(super) mod table; // [hwpx-cowork] 2026-11-28 N7 K5j — 표 칸 각주 등록·높이(table/footnotes.rs 에서 옮김)
pub(super) mod queue; // [hwpx-cowork] 2026-11-28 N7 K5o — 다음 쪽·단 각주 대기열 감싸는 자리(대기열 둘)
pub(super) mod record_cells; // [hwpx-cowork] 2026-12-24 새 길 표의 칸 안 각주(9b)
pub(super) mod area; // [hwpx-cowork] 2026-11-28 N7 K13a — 각주 영역 기록 NoteArea(P61·P62·P63, 아무도 안 읽음)


