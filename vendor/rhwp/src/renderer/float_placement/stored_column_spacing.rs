//! 저장 선행 간격의 공통 원점: 측정과 실제 배치가 같은 경계를 소비한다.

/// A saved first line fixes both the column origin and retained before-space.
/// Pagination and paint consume this same frame instead of rebasing separately.
#[derive(Clone, Copy, Debug)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub struct StoredColumnTopSpacing {
    pub before: f64,
    pub source_origin_hu: i32,
}
crate::storage::clone_copy!(StoredColumnTopSpacing);

