//! 줄 수용에서 확정한 ASCII 공백 압축. 문서 속성과 글자 자간은 바꾸지 않는다.

#[derive(Debug, Clone, PartialEq)]
pub struct SpaceCompression {
    pub(crate) start: usize,
    pub(crate) end: usize,
    pub(crate) reduction_px: f64,
    /// [hwpx-cowork] 2026-12-24 한/글 격자 폭으로 재는 글꼴(`local_font_char_width`)의 빈칸도 줄인다. 새 표 조판의 글줄만 켠다 — 본문과 옛 칸 길은
    /// 그 글꼴에서 줄인 몫을 잃어 줄이 상자를 넘지만(왼쪽 정렬 + 최소 공백) 결과를 바꾸지 않으려고 그대로 둔다.
    pub(crate) on_grid: bool,
}
crate::storage::clone_fields!(SpaceCompression, {start, end, reduction_px, on_grid});

impl SpaceCompression {
    pub(crate) fn reduction_at(&self, scalar: usize) -> f64 {
        if (self.start..self.end).contains(&scalar) {
            self.reduction_px
        } else {
            0.0
        }
    }

    pub(crate) fn for_fragment(&self, start: usize) -> Self {
        Self {
            start: self.start.saturating_sub(start),
            end: self.end.saturating_sub(start),
            reduction_px: self.reduction_px,
            on_grid: self.on_grid,
        }
    }
}
