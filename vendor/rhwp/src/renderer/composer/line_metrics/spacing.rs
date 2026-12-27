//! [hwpx-cowork] 2026-11-28 줄 메트릭 K3b(구조 정리 1단계 — 결과 그대로): `composer/line_breaking.rs` 에서 옮긴 줄 메트릭 몫
//!
//! 모듈 자리는 `composer::line_breaking` 의 하위 모듈(`line_breaking.rs` 의 `#[path]`) — 몸통은 옮기기만 했다:
//! 보이는 범위를 그대로 두려고 `fn`→`pub(super) fn`, `pub(super)`→`pub(in crate::renderer::composer)`,
//! 이 파일에서만 보이던 구조체·칸·메서드 → `pub(super)`, 몸통의 `super::`(composer)→`super::super::` 로만 적었다.
//! 예전 이름은 `line_breaking` 의 glob 다시 내보내기가 살린다.

use super::*;

/// font_size(px)를 LineSeg의 line_height(HWPUNIT)로 변환한다.
/// HWP의 LineSeg.line_height = 폰트 크기 (HWPUNIT).
/// 실증 데이터: 10pt → lh=1000, 12pt → lh=1200, 25pt → lh=2500
pub(super) fn font_size_to_line_height(font_size_px: f64, dpi: f64) -> i32 {
    // Round, don't truncate. `px_to_hwpunit` is `(px * 7200 / dpi) as i32`,
    // which floors toward zero, and the px it is handed came from a HWPUNIT
    // font size in the first place — so the round trip loses a unit whenever
    // the division is inexact. Measured over 1,133,228 admitted rows, that
    // truncation is 5,012 of the 5,215 `line_height` disagreements against
    // HWP's stored records, every one of them exactly -1.
    round_px_to_hwpunit(font_size_px, dpi)
}

/// `px_to_hwpunit` with round-half-away-from-zero instead of truncation.
pub(super) fn round_px_to_hwpunit(px: f64, dpi: f64) -> i32 {
    (px * 7_200.0 / dpi).round() as i32
}

/// ParaPr의 줄간격 설정으로부터 LineSeg.line_spacing(HWPUNIT)을 계산한다.
///
/// line_spacing = 현재 줄 하단 → 다음 줄 상단 사이의 추가 간격.
/// Y advance = line_height + line_spacing.
///
/// [hwpx-cowork] 2026-11-26 R5C: 줄 간격 한 식 — 줄 간격 종류는 한 번 정하고 줄 간격·격자 계산에 같은 값을 쓴다.
/// 종전 엔진은 같은 일을 두 갈래로 했다: 조판 부호 없는 HWP201X 글줄만 `plain_text_line_spacing`
/// (퍼센트 = 4·round(⌊H/4⌋·(p−100)/100), 고정 = F − H) 이고, 조판 부호가 있는 문단·구판 변환·WORD 고정은 이 함수
/// (퍼센트 = H 를 4 로 내리지 않음, 고정 = max(0, F − H)) 였다. 한/글 2022 값 probe_objects_r5cline: 줄 간격에 영향
/// 주는 글자처럼 그림 2003 줄 간격 1600(종전 1604), 고정 800 + 그림 문단의 글자 줄 간격 −300(종전 0 — 줄 0·800·1600).
/// 한/글 재저장 줄 3,000 파일(regression·rhwp-091 측정)에서 두 퍼센트 식이 갈리는 줄의 저장값은 한/글 식 15·종전 식 0.
pub(crate) fn compute_line_spacing_hwp(
    ls_type: LineSpacingType,
    ls_value: f64,
    line_height_hwp: i32,
    dpi: f64,
) -> i32 {
    match ls_type {
        LineSpacingType::Percent => {
            // ls_value = 비율값 (예: 160 = 160%)
            // 전체 줄 피치 = line_height * percent / 100
            // line_spacing = 전체 줄 피치 - line_height
            // [#2279] sub-100% 퍼센트는 음수 gap(압축)으로 존중 — 한글은
            // line=60% 를 advance 13.6px(=lh×0.6)로 렌더한다 (36398700 pi20
            // 한글 재저장 anchor 1020HU 실측). 종전 .max(0) 클램프는 fresh
            // 합성을 lh 그대로(+9px/문단) 팽창시켰다.
            // **0% 는 한컴이 실제로 쓰는 값이다.** `secPr`·`colPr`·`pageNum`
            // 만 든 구역정의 첫 문단에 `PERCENT 0` 을 주어 advance 0(높이 없음)으로 만든다.
            // 한글 저장본도 `spacing = -vertsize` 로 같은 값을 적는다(실측 26/26 일치,
            // 본 문서 paraPr 43: vertsize 1500 · spacing −1500 · 다음 문단 vertpos 0).
            // 종전 `> 0.0` 가드가 이를 결손으로 보고 0 으로 깎아 **재조판 시 본문이 20px
            // 내려갔다**(원본 130.8 ↔ 재조판 150.8px, 변형 4종으로 잔차 0.000 확인).
            // 한컴은 퍼센트 줄간격을 **4 HWPUNIT 배수로** 반올림한다(half away from zero).
            // 165%×1400 → 910 이 아니라 912, 145%×600 → 272, 145%×500 → 224.
            // 코퍼스 101,321줄(개체 없는 문단): 현재식 75.2% ↔ 4배수 스냅 98.9% 일치.
            // [hwpx-cowork] 2026-11-26 R5C: 높이를 먼저 4HU 단위로 내린 뒤 (p − 100)% 를 곱해 반올림하고 4 를 곱한다
            // (예: 1150HU·199% → 1136, 2003HU·180% → 1600).
            // [hwpx-cowork] 2026-11-27 줄 메트릭: 비율 S = 4 × mul_div(⌊H/4⌋, p − 100, 100) 한 식.
            // 값이 음수일 때 0 으로 두던 가드와 f64 반올림은 지웠다(정수 비례식은 0.5 를
            // 0 에서 먼 쪽으로 — grid::mul_div 와 같은 mul_div).
            let percent = ls_value.round() as i32;
            crate::renderer::typeset::paragraph::grid::mul_div(
                line_height_hwp / 4,
                percent.saturating_sub(100),
                100,
            )
            .saturating_mul(4)
        }
        LineSpacingType::Fixed => {
            // ls_value = 고정 줄 피치 (px, resolver가 HWPUNIT→px 변환 완료)
            // line_spacing = 고정값 - line_height
            let fixed_hwp = round_px_to_hwpunit(ls_value, dpi);
            // [hwpx-cowork] 2026-11-26 R5C: 고정 F 는 F − H(음수면 다음 줄이 겹친다;
            // 고정 0 이면 900·1150HU 글줄 모두 다음 줄과 위끝이 같다).
            // [hwpx-cowork] 2026-11-27 줄 메트릭: 값이 음수여도 같은 S = F − H — F 의 부호와 관계없이
            // 같은 식이다. 음수 값만 0 아래를 자르던 가드를 지웠다.
            fixed_hwp.saturating_sub(line_height_hwp)
        }
        LineSpacingType::SpaceOnly => {
            // ls_value = 줄 사이 추가 간격만 (px)
            round_px_to_hwpunit(ls_value, dpi)
        }
        LineSpacingType::Minimum => {
            // 최소값: 콘텐츠가 최소값보다 크면 추가 간격 없음
            let min_hwp = round_px_to_hwpunit(ls_value, dpi);
            (min_hwp - line_height_hwp).max(0)
        }
    }
}

// [hwpx-cowork] 2026-11-28 줄 메트릭 K3b-2(구조 정리 1단계 — 결과 그대로): `line_build/vpos_chain.rs` 의
// `recalculate_section_vpos`·`paragraph_flow_end` 안에 있던 줄 메트릭 간격·전진 셈 세 자리를 이 두 함수로 뽑았다(식·차례 그대로).
// 줄 기록 y 를 차례로 잇는 사슬과 리셋 감지는 줄 조각 `vpos_chain` 에 남는다(지휘 결정 '간격 셈 줄 메트릭 / y 이어 쓰기 줄 조각').
// 2단계에서 줄 기록 `total_h`·`spacing`을 읽게 바꿀 자리(지금 식은 '>' 만이라
// vertsize < textheight 줄은 틀림, 바꾸지 않음).

/// 줄 전진량 — 로드 경로(document.rs 의 vpos 체인)와 동일한 TAC th-관례. saturating: 조작 파일의 극단
/// spacing/좌표로 i32 가 넘치지 않게 한다 (release wasm 은 overflow-check 가
/// 없어 무음 랩 → 전 문단 오판으로 이어진다).
pub(crate) fn line_advance(ls: &LineSeg) -> i32 {
    let height = if ls.line_height > ls.text_height && ls.text_height > 0 { ls.text_height } else { ls.standing_height() };
    height.saturating_add(ls.line_spacing)
}

/// 문단 경계 gap (HWPUNIT) = 앞 문단 spacing_after + 뒤 문단 spacing_before.
/// recalculate_cell_paragraph_vpos 의 boundary_gaps 와 동일 산식.
pub(crate) fn paragraph_boundary_gap(
    prev: &Paragraph,
    curr: &Paragraph,
    styles: &ResolvedStyleSet,
    dpi: f64,
    is_hwp3_variant: bool,
) -> i32 {
    let spacing_after = styles
        .para_styles
        .get(prev.para_shape_id as usize)
        .map(|style| style.spacing_after)
        .unwrap_or(0.0);
    let spacing_before = styles
        .para_styles
        .get(curr.para_shape_id as usize)
        .map(|style| style.spacing_before)
        .unwrap_or(0.0);
    let spacing_before =
        crate::renderer::hwp3_variant_flow_spacing_before(spacing_before, is_hwp3_variant);
    px_to_hwpunit(spacing_after + spacing_before, dpi)
}

// [hwpx-cowork] 2026-11-28 줄 메트릭 K5m(구조 정리 1단계 — 결과 그대로 K5: 단 채우기가 쓰는
// 줄 간격 들머리(수용 앞 · 확정 뒤 · 다음 줄). 지금 함수를 그대로
// 부르는 감싸기만 — 부르는 자리 바꾸기는 K5p(단). 2단계에서 줄 기록(`LineRecordspacing`·`grid_top_pad`·`y`)을 채우는 자리가 된다.

/// 줄 간격 S(= [`compute_line_spacing_hwp`] 한 식).
#[allow(dead_code)]
pub(crate) fn spacing(ls_type: LineSpacingType, ls_value: f64, line_height_hwp: i32, dpi: f64) -> i32 {
    compute_line_spacing_hwp(ls_type, ls_value, line_height_hwp, dpi)
}

/// 줄 격자 걸음·본체·위 덧붙임 grid_top_pad(줄 격자). = `typeset::paragraph::grid::line_cell`(grid.rs 는 고치지 않음).
#[allow(dead_code)]
pub(crate) fn advance(
    rule: crate::renderer::typeset::paragraph::grid::LineGridRule,
    line: crate::renderer::typeset::paragraph::grid::LineGridLine,
) -> crate::renderer::typeset::paragraph::grid::LineCell {
    crate::renderer::typeset::paragraph::grid::line_cell(rule, line)
}

/// [hwpx-cowork] 2026-12-26 저장된 줄 `row` 가 제 글로 차지하는 높이. 한/글은 글자처럼 표·그림이 안 들어가 뒤 줄로 넘어간 줄에도 그 개체의 높이를 `vertsize` 로 적는다(글 높이는 `textheight`, 다음 줄은 `textheight` 만큼만
/// 내려간다 — 한/글 2022 시험지 `p1_cross`: 63,360 · 4,600 · 1,100 다음 줄 0 · 4,600 · 4,600). 그 사이에 같은 꼴의 줄이 더 있을 수 있다.
pub(crate) fn own_row_height(lines: &[LineSeg], row: usize) -> i32 {
    let Some(line) = lines.get(row) else { return 0 };
    if line.text_height <= 0 || line.line_height <= line.text_height {
        return line.line_height;
    }
    let owner = lines[row + 1..].iter().find(|next| next.text_height != line.text_height || next.line_height != line.line_height);
    if owner.is_some_and(|next| next.text_height == line.line_height) { line.text_height } else { line.line_height }
}
