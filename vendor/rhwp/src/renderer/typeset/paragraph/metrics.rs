//! 문단 구성 결과와 기존 흐름 높이 조회.
//!
//! fit 높이·전체 높이·줄 전진량은 서로 다른 의미를 유지한다. 원본 IR이나
//! 페이지 상태를 변경하지 않는다. 기존 환경 변수 기반 진단 출력은 유지한다.


/// 문단 format() 결과: 문단의 실제 렌더링 높이 정보
#[derive(Debug, Clone)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub(in crate::renderer::typeset) struct FormattedParagraph {
    /// 물리 개체 없는 재조판 줄의 높이·간격을 배치와 동일하게 수용한 결과다.
    pub(in crate::renderer::typeset) exact_reflow_text_box: bool,
    /// 같은 폭에서 재구성하고 줄 메트릭까지 확인한 일반 본문 결과.
    pub(in crate::renderer::typeset) computed_paragraph:
        Option<crate::renderer::composer::ComposedParagraph>,
    /// 총 높이 (spacing 포함)
    pub(in crate::renderer::typeset) total_height: f64,
    /// 줄별 콘텐츠 높이 (line_height만)
    pub(in crate::renderer::typeset) line_heights: Vec<f64>,
    /// 줄별 줄간격 (line_spacing)
    pub(in crate::renderer::typeset) line_spacings: Vec<f64>,
    /// spacing_before
    pub(in crate::renderer::typeset) spacing_before: f64,
    /// spacing_after
    pub(in crate::renderer::typeset) spacing_after: f64,
    /// 마지막 줄간격과 문단 뒤 간격을 제외한 물리 점유의 판단용 높이
    pub(in crate::renderer::typeset) height_for_fit: f64,
    /// `total_height` 에 섞어 넣은 TAC 표 바깥 여백(세로). 저장 사다리 지문처럼
    /// **생성기가 쓴 값과 대조하는** 계산에서는 이 몫을 도로 빼야 한다.
    pub(in crate::renderer::typeset) tac_outer_margin_v_px: f64,
}

impl FormattedParagraph {

    /// 특정 줄의 advance 높이 (콘텐츠 + 줄간격)
    ///
    /// Issue #3780: 연속 페이지 재배치에서 기록된 줄 인덱스가 새 레이아웃 줄 수를
    /// 넘는 off-by-one(len 31, index 31 실측 패닉)이 들어올 수 있다 — 존재하지
    /// 않는 줄의 advance 는 0.0 으로 방어해 렌더를 지속한다.
    #[inline]
    pub(in crate::renderer::typeset) fn line_advance(&self, line_idx: usize) -> f64 {
        if line_idx >= self.line_count() {
            return 0.0;
        }
        self.line_heights[line_idx] + self.line_spacings[line_idx]
    }

    /// 두 벡터가 함께 인덱싱되는 자리의 안전 상한 (구성은 zip 이라 보통 같다).
    #[inline]
    pub(in crate::renderer::typeset) fn line_count(&self) -> usize {
        self.line_heights.len().min(self.line_spacings.len())
    }

    /// 수용 범위의 끝 줄이 발행한 간격이다. 원본 높이에서 다시 계산하지 않는다.
    pub(in crate::renderer::typeset) fn line_tail_spacing(&self, end_line: usize) -> Option<f64> {
        end_line
            .checked_sub(1)
            .and_then(|index| self.line_spacings.get(index))
            .copied()
    }

    /// 줄 범위의 advance 합계 (Issue #3780 — 범위를 실제 줄 수로 클램프)
    pub(in crate::renderer::typeset) fn line_advances_sum(
        &self,
        range: std::ops::Range<usize>,
    ) -> f64 {
        let end = range.end.min(self.line_count());
        let start = range.start.min(end);
        (start..end)
            .map(|i| self.line_heights[i] + self.line_spacings[i])
            .sum()
    }

    /// 구성한 줄의 실제 점유 끝이다. fit 예산의 cap이나 문단 뒤 간격에서 역산하지 않는다.
    /// 음수 줄간격도 이미 점유한 앞 줄 상자를 지우지 않는다.
    pub(in crate::renderer::typeset) fn line_content_height(
        &self,
        range: std::ops::Range<usize>,
        leading: f64,
    ) -> f64 {
        let end = range.end.min(self.line_count());
        let mut top = leading;
        let mut bottom = leading;
        for line in range.start.min(end)..end {
            bottom = bottom.max(top + self.line_heights[line]);
            top += self.line_advance(line);
        }
        bottom
    }

}


