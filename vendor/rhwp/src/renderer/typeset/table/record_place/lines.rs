//! [hwpx-cowork] 2026-12-25 새 길로 놓은 표가 달린 문단의 글줄을 줄 고리처럼 한 줄씩 받는다.
//!
//! 앞서는 계획 전체를 한 번에 확정하는 함수(`commit_host_plan_with_storage`)를 빌려 썼는데, 그 함수는 각주가 든 문단·외톨이줄 보호·문단 보호를 나누지 않고 통째로
//! 놓는다. 새 길에서는 표를 놓는 일과 글줄을 놓는 일이 갈라져 있어 넘친 줄이 쪽 아래 밖에 남았다(옛 길은 문단 나눔이 다시 받는다).
//!
//! 규칙은 한/글 2022 실측이다(시험지 `n03_rewind`·`n04_lines`·`n05_keep`·`n06_keep2`·`n07_keep3`):
//! - 줄을 받으면 그 줄의 각주를 줄 아래에 놓고(드는 줄까지, 나머지는 다음 쪽) 뒤 줄은 줄어든 한도로 견준다.
//! - 외톨이줄 보호: 끝 줄만 넘치면 앞줄도 함께 넘긴다. 첫 줄만 남으면 문단째 넘긴다. 문단 보호: 한 줄이라도 넘치면 문단째 넘긴다.
//! - 문단째 넘길 때 통째로 놓인 표와 대기열의 표도 함께 거둔다. 본문 제한을 끈 표는 그 자리에 남고 글만 간다.
//! - 단의 첫 문단이거나 이 문단의 표가 나뉘어 이어지면 문단째 넘길 수 없고, 그때는 보호를 걸지 않는다(한 줄만 남아도 그대로다). 마지막 조각 아래에서도 '끝 줄만
//!   넘침'은 앞줄과 함께 넘긴다.
use crate::model::paragraph::Paragraph;
use crate::renderer::style_resolver::ResolvedStyleSet;

/// 줄에 기대는 개체를 놓을 문단([`TypesetEngine::place_row_objects`]).
#[derive(Clone, Copy)]
pub(super) struct RowHost<'a> {
    pub para_idx: usize,
    pub para: &'a Paragraph,
    pub styles: &'a ResolvedStyleSet,
    /// 떠 있는 표가 달린 문단인가.
    pub beside_floats: bool,
}

