//! 수용한 본문 조각의 물리 점유 끝과 실제 흐름 종료점을 함께 보존한다.

use crate::renderer::float_placement::StoredColumnFrame;

#[derive(Clone, Copy)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub(in crate::renderer::typeset) struct ParagraphFragmentBounds {
    pub content_bottom: f64,
    pub flow_end: f64,
    /// 내용 하단과 같은 구성 결과가 발행한 마지막 줄간격.
    pub last_line_spacing: Option<f64>,
    /// 실제 조각 원점과 같은 저장 축 및 단 앵커다. 재조판 줄은 발행하지 않는다.
    pub stored_frame: Option<StoredColumnFrame>,
}

