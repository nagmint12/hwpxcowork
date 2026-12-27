//! 표 포맷의 읽기 전용 준비·결과 조립과 측정 결과 수용 Query.
//! host 간격은 하위 Query가, 각주 예약·분할/배치는 호출자가 소유한다.

use crate::model::control::Control;

// [hwpx-cowork] 2026-11-27: 표 조각 조판 노드 — 판단은 HU 정수로 이 모듈 한 곳에.
pub(crate) mod piece;
pub(super) mod record_place;
// [hwpx-cowork] C-09. 완전 배치와 조각 배치가 같은 저장 근거를 사용한다.

