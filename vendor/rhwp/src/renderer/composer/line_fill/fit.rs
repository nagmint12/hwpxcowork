//! [hwpx-cowork] 2026-11-28 단 K3c(구조 정리 1단계 — 결과 그대로): `composer/line_breaking.rs` 에서 옮긴 단 몫
//!
//! 모듈 자리는 `composer::line_breaking` 의 하위 모듈(`line_breaking.rs` 의 `#[path]`) — 몸통은 옮기기만 했다:
//! 보이는 범위를 그대로 두려고 `fn`·`struct`·`const`→`pub(super) …`, `pub(super)`→`pub(in crate::renderer::composer)`,
//! 이 파일에서만 보이던 구조체 칸·고유 impl 메서드 → `pub(super)`, 몸통의 `super::` 이어짐마다 `super::` 하나를 더 적었다.
//! 예전 이름은 `line_breaking` 의 glob 다시 내보내기가 살린다.

use super::*;

/// px를 HWPUNIT(i32)로 변환 (내림, DPI=96 기준: px * 75)
///
/// [#7702] 정수 HWPUNIT 인 폭(예: 880 HU = 11.7333…px)이 부동소수 오차로 그 아래에
/// 놓이면 절삭이 한 단위를 잃는다. 오차 범위 안이면 그 정수로 본다.
#[inline]
pub(super) fn to_hwp(px: f64) -> i32 {
    let scaled = px * 75.0;
    let nearest = scaled.round();
    if (scaled - nearest).abs() <= 1e-6 {
        nearest as i32
    } else {
        scaled as i32
    }
}

/// [#7418] 이 공백 앞에 같은 줄의 글자가 하나도 없는가 — 줄 맨 앞 공백.
///
/// 한/글은 줄 맨 앞 공백을 condense 로 줄이지 않는다. 문단 첫 줄의 들여 쓴 공백
/// 0·2·4·6 개를 condense 50·75 로 바꾼 합성 문단 8개의 줄 끊음을 한/글 2024 가
/// 저장한 줄과 맞대면, 맨 앞 공백을 줄이지 않는 모형만 8/8 로 맞는다(줄이는 모형 2/8).
pub(super) fn space_is_line_leading(text_chars: &[char], line_start: usize, space_idx: usize) -> bool {
    text_chars
        .get(line_start..space_idx)
        .is_none_or(|before| before.iter().all(|c| *c == ' '))
}

/// 공백 하나를 condense 로 줄일 수 있는 폭. `space_width_hwp` 는 자간 **적용 전** 폭이다
/// (`BreakToken::Space::condense_base`).
pub(super) fn condense_space_savings_hwp(space_width_hwp: i32, condense_min_space: u8) -> i32 {
    if condense_min_space == 0 || space_width_hwp <= 0 {
        return 0;
    }
    let shrink_percent = condense_min_space.min(75) as i32;
    space_width_hwp * shrink_percent / 100
}

/// 실제 배치도 줄 수용과 같은 원본 HU 공백 예산을 소비한다.
pub(crate) fn condense_space_savings_px(space_width_px: f64, percent: u8, dpi: f64) -> f64 {
    let source_width = to_hwp(space_width_px * crate::renderer::DEFAULT_DPI / dpi);
    crate::renderer::hwpunit_to_px(condense_space_savings_hwp(source_width, percent), dpi)
}

pub(super) fn condensed_line_width_hwp(width_hwp: i32, space_savings_hwp: i32) -> i32 {
    width_hwp - space_savings_hwp
}

/// 낱말 사이 첫 구분 공백은 뒤의 작성 공백과 같은 종료 컷이 아니다.
/// 독립 한컴 Print의 맑은 고딕/HFT 대조에서는 첫 구분 공백이 넘쳐도
/// 다음 공백까지 앞줄에 걸고, 나머지 작성 공백만 다음 줄에서 전진한다.
/// 문단 끝·명시적 개행·앞줄에서 이월된 공백과 개체 슬롯은 기존 계약을 유지한다.
pub(super) fn first_interword_separator(
    tokens: &[BreakToken],
    token_index: usize,
    text_chars: &[char],
    line_start: usize,
) -> bool {
    let Some(BreakToken::Space {
        idx, inline_width, ..
    }) = tokens.get(token_index)
    else {
        return false;
    };
    if *idx <= line_start
        || *inline_width != 0.0
        || text_chars.get(*idx) != Some(&' ')
        || !text_chars
            .get(idx - 1)
            .is_some_and(|ch| !ch.is_whitespace() && !ch.is_control() && *ch != '\u{FFFC}')
    {
        return false;
    }
    let mut next_index = idx + 1;
    let mut additional_space = false;
    for token in tokens.iter().skip(token_index + 1) {
        match token {
            BreakToken::Space {
                idx, inline_width, ..
            } if *idx == next_index
                && *inline_width == 0.0
                && text_chars.get(*idx) == Some(&' ') =>
            {
                additional_space = true;
                next_index += 1;
            }
            BreakToken::Text {
                start_idx,
                end_idx,
                width,
                ..
            } => {
                return additional_space
                    && *start_idx == next_index
                    && end_idx > start_idx
                    && *width > 0.0;
            }
            _ => return false,
        }
    }
    false
}

/// [hwpx-cowork] 2026-12-01 줄·틀: 넘친 공백 무리 가운데 줄 끝에 거는(폭 0 으로 그 줄에 남기는) 공백 수의 한도 — 줄 채우기 두 길
/// (옛 줄 채우기 `fill.rs` 와 줄 계획 `inline_flow` 의 뒤에 흐름 없는 공백)이 이 한 판정을 읽는다. 낱말·개체 바로 뒤에서 처음 넘친 공백
/// 무리는 둘까지(#8639 — 셋째부터 다음 줄), 공백 사이에서 처음 넘친 무리는 하나. 한/글 근거: #7418·#8639 재저장 줄(42자 + 공백 2
/// → 1줄, 공백 3 → 2줄), 한/글 2022 줄 기록 tacsq2(`[넓은 글자처럼 표][공백 3]` — 공백 둘 뒤에서 끊음, `[넓은 표][공백]` 한 줄)·
/// mwu2xx1g9127bb 구역 3 문단 150.
pub(crate) fn overflow_space_hang_limit(follows_content: bool) -> usize {
    if follows_content {
        2
    } else {
        1
    }
}

/// Hancom absorbs the first overflowing blank at the end of the row, then
/// continues the remaining blanks on the next row . A visible inline
/// object at that offset must instead move with its space. Both fill paths use
/// this cut so ownership is not guessed separately during projection.
pub(crate) fn overflowing_space_cut(
    line_start: usize,
    space_idx: usize,
    width_hwp: i32,
    savings_hwp: i32,
    available_hwp: i32,
    // 공백 앞에 놓인 개체의 끝(개체가 없으면 None)과 그 시점까지의 condense 절감.
    inline_object_end: Option<(i32, i32)>,
) -> Option<usize> {
    if condensed_line_width_hwp(width_hwp, savings_hwp) <= available_hwp {
        None
    } else if inline_object_end.is_none_or(|(object_end_hwp, object_savings_hwp)| {
        // [#7840] 개체 자체는 줄 끝에 걸 수 없지만, 개체가 상자 안에 들어가면 넘치는 것은
        // 뒤따르는 공백뿐이고 그 공백은 다른 공백처럼 줄 끝에 건다 — 156465345 꼬리말:
        // 로고 셋이 48112 HU 로 48190 상자 안에 들지만 마지막 공백 432 HU 까지 더해
        // 넘친다고 판정해 셋째 로고를 둘째 줄로 내렸다(한/글은 한 줄, x=632.5px).
        condensed_line_width_hwp(object_end_hwp, object_savings_hwp) <= available_hwp
    }) {
        Some(space_idx + 1)
    } else if space_idx > line_start {
        Some(space_idx)
    } else {
        // Oversized first objects still belong to the object overflow policy.
        None
    }
}

// 한컴은 HWPUNIT 정수 양자화 시 미세한 반올림 차이를 허용한다.
// 이 값 이내의 초과는 줄에 포함한다.
//
// 15 는 실측보다 작았다. 한컴이 저장한 조판을 우리 폭 지표로 되재면, 한컴이 **받아들인**
// 줄들이 상자를 38·113·188 HWPUNIT 씩 넘는다(간격 75 HU = 1px — 줄 안 run 수에 따른
// 추정 오차 누적으로 보인다). 줄바꿈은 실제 글꼴이 아니라 엔진의 폭 **추정**으로 정해지므로
// 이 여유가 그 추정 오차를 흡수하는 자리다. 15 에서는 한컴이 담은 줄을 우리가 잘라
// 줄마다 마지막 글자가 밀렸다.
// 실측 스윕(재조판 ↔ 한컴 저장 조판 줄 단위 일치율): 15·40 → 65.0% / **50 → 82.3%** /
// 60~100 → 81.6% / 150 → 79.7% / 300 → 74.4%. 너무 키우면 반대로 과하게 담는다.
//
// 🔴 그 50 은 **본문 폭 38,640 HWPUNIT 짜리 줄에서 잰 값**이다. 오차가 줄 안 run 수를 따라
// 쌓이는 것이므로 여유도 상자 폭에 비례해야 한다. 상수로 두면 폭이 14배 좁은 표 칸
// (2,720 HU)에서 글자 폭의 5.5% 나 되는 **진짜 초과**까지 삼켜, 한컴이 두 줄로 쪼개는 문단이
// 한 줄로 남는다(셀 안 여백을 키운 뒤 재조판). 하한 15 는 종전 상수값이라 어떤 상자도
// 그보다 빡빡해지지 않는다.
pub(super) const LINE_BREAK_TOLERANCE_MIN_HWP: i32 = 15;
pub(super) const LINE_BREAK_TOLERANCE_MAX_HWP: i32 = 50;
/// 여유 1 HWPUNIT 당 상자 폭 — 38,640 / 50 ≈ 760.
pub(super) const LINE_BREAK_TOLERANCE_WIDTH_PER_HWP: i32 = 760;

/// 상자 폭에 비례하는 줄바꿈 여유(HWPUNIT).
#[inline]
pub(super) fn line_break_tolerance_hwp(box_width_hwp: i32) -> i32 {
    (box_width_hwp.max(0) / LINE_BREAK_TOLERANCE_WIDTH_PER_HWP)
        .clamp(LINE_BREAK_TOLERANCE_MIN_HWP, LINE_BREAK_TOLERANCE_MAX_HWP)
}

/// 이 토큰이 줄 안에서 **새 낱말을 시작**하면, 그 앞 공백들 직전까지의 자연폭.
///
/// 바로 앞 토큰이 이 줄의 공백이 아니면 이어지는 글자이므로 `None` 이다.
/// 이월 재확인처럼 채움 상태가 없는 자리에서 토큰으로 다시 계산한다.
pub(super) fn new_word_natural_before_hwp(
    tokens: &[BreakToken],
    token_idx: usize,
    line_start: usize,
) -> Option<i32> {
    let mut k = token_idx;
    while k > 0 {
        match &tokens[k - 1] {
            BreakToken::Space { idx, .. } if *idx >= line_start => k -= 1,
            _ => break,
        }
    }
    if k == token_idx {
        return None;
    }
    let width = recalc_width_hwp(tokens, k, line_start);
    (width > 0).then_some(width)
}

/// Letter spacing is excluded from the fit test and included in the pen.
///
/// The pen already carries every earlier glyph's letter spacing. The fit
/// comparison omits only the candidate token's trailing letter space—one per
/// candidate, not one per character.
///
/// Dropping it from every character instead — the reading a summary of this
/// divergence invites — is arithmetically the single-shape blindness of
/// `compose_lines`' NO_LS fallback, which measures a paragraph with
/// `char_shapes[0]`'s spacing throughout. Measured, it reproduced the retired
/// cell wrap character for character against Hancom's own PDF and cost 12 tests
/// across six unrelated fixture families. At this stage the suite is unchanged.
///
/// Negative spacing is legal, so the sign is not fixed. For non-negative 자간
/// the candidate becomes narrower; under compressed 자간 the omission makes
/// the candidate wider and the fit stricter (`76076_regulatory_analysis` runs
/// `-0.16…-1.76` px).
/// Forced to 0 under an active character grid, which is inert here: every
/// corpus section has `char_grid == 0`.
/// [#7418] 이 글자 모양의 ASCII 구두점을 영문 슬롯으로 재는가
/// ([`ResolvedCharStyle::ascii_punct_latin_slot`]).
///
/// [`ResolvedCharStyle::ascii_punct_latin_slot`]: crate::renderer::style_resolver::ResolvedCharStyle::ascii_punct_latin_slot
pub(super) fn punct_latin_slot(styles: &ResolvedStyleSet, style_id: u32) -> bool {
    styles
        .char_styles
        .get(style_id as usize)
        .is_some_and(|style| style.ascii_punct_latin_slot)
}

pub(super) fn fit_test_letter_spacing_trim_hwp(letter_spacing_px: &[f64], token_end_idx: usize) -> i32 {
    if token_end_idx == 0 {
        return 0;
    }
    letter_spacing_px
        .get(token_end_idx - 1)
        .map(|spacing| to_hwp(*spacing))
        .unwrap_or(0)
}

/// 원문 문자별 실제 글리프 자간이다. 선언된 글꼴 크기 비율과 구분한다.
/// 줄 채움과 최종 정렬이 동일한 표시 문자·슬롯·측정 함수를 소비한다.
pub(super) fn resolved_letter_spacing_px(
    chars: &[char],
    offsets: &[u32],
    shapes: &[CharShapeRef],
    styles: &ResolvedStyleSet,
    space: SpaceMetric,
    literal_figure_spaces: &[usize],
) -> Vec<f64> {
    match try_resolved_letter_spacing_px(
        chars,
        offsets,
        shapes,
        styles,
        space,
        literal_figure_spaces,
        &Unbounded,
    ) {
        Ok(values) => values,
        Err(never) => match never {},
    }
}

pub(super) fn try_resolved_letter_spacing_px<S: Storage>(
    text_chars: &[char],
    char_offsets: &[u32],
    char_shapes: &[CharShapeRef],
    styles: &ResolvedStyleSet,
    space_metric: SpaceMetric,
    literal_figure_spaces: &[usize],
    storage: &S,
) -> Result<Vec<f64>, S::Error> {
    let mut lang = 0usize;
    // [hwpx-cowork] 2026-12-10 글꼴 공백폭 공백의 크기·장평 슬롯 — 줄 구성(`try_resolve_run_slots`)과 같은 규칙.
    let font_space = super::super::punctuation_slots::try_font_space_context(
        text_chars, char_offsets, char_shapes, styles, storage,
    )?;
    let metric_scope = ParagraphMetricScope::try_new(text_chars, styles, storage)?
        .with_space_metric(space_metric)
        .with_literal_figure_spaces(literal_figure_spaces)
        .with_font_space_context(&font_space);
    let mut values = storage.vec(text_chars.len())?;
    for (idx, ch) in text_chars.iter().enumerate() {
        let utf16_pos = char_offsets.get(idx).copied().unwrap_or(idx as u32);
        let style_id = find_active_char_shape(char_shapes, utf16_pos);
        // [#7418] 영문 슬롯으로 재는 구두점은 자간도 영문 슬롯 값이다(`char_width_decision`).
        let char_lang = char_lang_slot(*ch, &mut lang, punct_latin_slot(styles, style_id));
        let spacing_lang = super::super::punctuation_slots::metric_slot(*ch, char_lang, styles, style_id);
        // [hwpx-cowork] 한/글 실측 4HU 격자 자간을 storage 경로에서도 공유한다.
        if let Some(px) = local_grid_letter_spacing_px(styles, style_id, spacing_lang, *ch) {
            values.push(px);
            continue;
        }
        // 자간이 없는 대부분의 문자에서는 스타일 복제와 재측정을 피한다.
        if resolved_letter_spacing(styles, style_id, spacing_lang) == 0.0 {
            values.push(0.0);
            continue;
        }
        let style = metric_scope.try_style(styles, style_id, char_lang, idx, storage)?;
        values.push(glyph_letter_spacing_advance(
            ch.encode_utf8(&mut [0; 4]),
            &style,
        ));
    }
    Ok(values)
}

pub(super) fn resolved_paragraph_letter_spacing(
    para: &Paragraph,
    chars: &[char],
    styles: &ResolvedStyleSet,
    space: SpaceMetric,
) -> Vec<f64> {
    match try_resolved_paragraph_letter_spacing(para, chars, styles, space, &Unbounded) {
        Ok(values) => values,
        Err(never) => match never {},
    }
}

pub(super) fn try_resolved_paragraph_letter_spacing<S: Storage>(
    para: &Paragraph,
    text_chars: &[char],
    styles: &ResolvedStyleSet,
    space_metric: SpaceMetric,
    storage: &S,
) -> Result<Vec<f64>, S::Error> {
    let mut values = try_resolved_letter_spacing_px(
        text_chars,
        &para.char_offsets,
        &para.char_shapes,
        styles,
        space_metric,
        &para.literal_figure_spaces,
        storage,
    )?;
    for (position, value) in &para.layout_field_values {
        if let Some(spacing) = values.get_mut(*position) {
            let shape = para.char_shape_id_at(*position).unwrap_or(0);
            let lang = value.chars().next().map(detect_lang_category).unwrap_or(0);
            *spacing = resolved_letter_spacing(styles, shape, lang);
        }
    }
    Ok(values)
}

/// fit test 에 쓰는 후보 폭. 펜이 전진하는 폭과 **다른 값**이다.
///
/// [#5678] 종전에는 두 값이 다 `i32` 라 호출부가 아무거나 넘길 수 있었고, 실제로
/// 한 자리만 자간을 뺀 값을 넘겼다. 자간이 0 인 문단에서는 두 값이 같아 어떤 테스트도
/// 차이를 잡지 못했다. 이제 원시 정수는 이 함수에 들어가지 못하고, 호출부는 생성자
/// 이름으로 어느 쪽인지 밝혀야 한다.
///
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct FitWidthHwp(pub(super) i32);

impl FitWidthHwp {
    /// 후보 토큰의 마지막 글자 뒤 자간을 뺀 폭. 실사용 fill 이 쓰는 값이다.
    ///
    /// 줄 끝에 오는 글자의 뒤 자간은 그려지지 않으므로 들어가는지 따질 때 빼고 잰다.
    /// 펜은 전체 폭만큼 전진한다.
    pub(super) fn trimmed(token_width_hwp: i32, letter_spacing_px: &[f64], token_end_idx: usize) -> Self {
        Self(token_width_hwp - fit_test_letter_spacing_trim_hwp(letter_spacing_px, token_end_idx))
    }

    /// 커닝 경계쌍 보정을 fit 판정 폭에 더한다 (#4439 커닝 세션과의 병합점).
    /// 펜 전진 폭에는 더하지 않는다 — fit 판정 전용 축이다.
    pub(super) fn with_pair_adjustment(self, adjustment_hwp: i32) -> Self {
        Self(self.0 + adjustment_hwp)
    }
}

/// [#7418] 목록 마커를 얹은 줄 나눔 상자: `(가용폭에서 뺄 양, 들여쓰기)`.
/// 마커가 없으면 문단 들여쓰기 그대로다.
pub(super) fn list_marker_breaker_box(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    indent_px: f64,
) -> (f64, f64) {
    crate::renderer::layout::list_marker_geometry(para, styles)
        .map_or((0.0, indent_px), |geometry| geometry.breaker_box(indent_px))
}

/// 토큰이 줄에 들어가는가 — 문단 `condense`(공백 최소값) 규칙 포함.
///
/// [#7418] 한/글은 공백을 condense% 까지 줄여 **이미 시작한 낱말**의 글자를 더 담는다.
/// 그러나 **새 낱말은 앞 줄이 자연폭으로 상자보다 좁을 때만** 시작한다 — 이미 공백을
/// 줄여야 하거나 자연폭으로 꽉 찬 줄에는 새 낱말을 들이지 않는다.
/// `new_word_natural_before_hwp` 는 이 토큰이 새 낱말을 시작할 때 그 앞 공백 직전까지의
/// 자연폭이다(이어지는 글자면 `None`).
///
/// 독립 근거는 한/글 2024 출력이다. condense 0·15·30·50·75, 낱말 길이, 글자/낱말 단위,
/// 글꼴(맑은 고딕·함초롬바탕·한양신명조), 본문/표 칸을 바꾼 합성 문단의 줄 끊음을 이 규칙이
/// 전부 재현한다(본문 208/208, 칸 211/211). 앞 줄이 상자를 **꼭 채운** 경우를 허용하면(≤)
/// 칸 문단이 148/211 로 떨어진다. 종전의 "남은 틈 2.5em 이상일 때만 condense" 문턱은
/// 68/208 줄만 맞았다.
pub(super) fn text_token_fits_line_hwp(
    current_width_hwp: i32,
    token_width: FitWidthHwp,
    space_savings_hwp: i32,
    effective_width_hwp: i32,
    new_word_natural_before_hwp: Option<i32>,
) -> bool {
    text_token_fits_in_line_with_tolerance_hwp(
        current_width_hwp,
        token_width,
        space_savings_hwp,
        effective_width_hwp,
        new_word_natural_before_hwp,
        line_break_tolerance_hwp(effective_width_hwp),
    )
}

pub(super) fn text_token_fits_in_line_with_tolerance_hwp(
    current_width_hwp: i32,
    token_width: FitWidthHwp,
    space_savings_hwp: i32,
    effective_width_hwp: i32,
    new_word_natural_before_hwp: Option<i32>,
    tolerance_hwp: i32,
) -> bool {
    let natural_candidate = current_width_hwp + token_width.0;
    let condensed_candidate = condensed_line_width_hwp(natural_candidate, space_savings_hwp);
    let limit_hwp = effective_width_hwp + tolerance_hwp;
    if natural_candidate <= limit_hwp {
        return true;
    }
    // 공백을 줄여야 들어가는 경우 — 줄바꿈 여유(자연폭 추정 오차 흡수용)를 얹지 않는다.
    // 한/글은 줄인 폭이 상자를 넘으면 받지 않는다: 합성 문단에서 상자를 5·30 HWPUNIT
    // 넘는 줄(여유 50 안)과 80168 49쪽 `…투자ㆍ운` + `용`(여유 31 안)을 모두 거절한다.
    if condensed_candidate > effective_width_hwp {
        return false;
    }
    !new_word_natural_before_hwp.is_some_and(|w| w >= effective_width_hwp)
}

/// Greedy line-fill continuation.
///
/// A visible-text boundary does not always identify the next token: a long
/// `Text` token can continue after an emitted row. Keep the complete state so
/// callers can fill one interval at a time without rediscovering a boundary.
#[derive(Debug, Clone)]
pub(super) struct FillCursor {
    pub(super) token_index: usize,
    pub(super) fallback_char_idx: Option<usize>,
    pub(super) initial_start_idx: usize,
    pub(super) line_start_idx: usize,
    pub(super) lw: i32,
    pub(super) line_space_savings: i32,
    pub(super) line_max_fs: f64,
    pub(super) is_first_line: bool,
    pub(super) last_break_token_idx: Option<usize>,
    pub(super) last_break_char_idx: usize,
    pub(super) width_at_last_break: i32,
    pub(super) space_savings_at_last_break: i32,
    pub(super) fs_at_last_break: f64,
    /// [#7418] 마지막으로 소비한 토큰이 이 줄의 공백이면, 그 공백 묶음 직전까지의 자연폭.
    /// 다음 글자 토큰이 새 낱말을 시작하는지와 그때 줄이 자연폭 안인지를 판정한다.
    pub(super) word_gap_natural_hwp: Option<i32>,
    /// 물리 프레임의 폭이 확정되면 추정 메트릭의 초과 허용을 얹지 않는다.
    pub(super) allow_metric_tolerance: bool,
    /// 등간격 탭 격자가 속한 단/셀 좌표계의 현재 줄 원점.
    pub(super) tab_grid_origin_px: Option<f64>,
    pub(super) finished: bool,
    pub(super) emitted_any: bool,
}

impl FillCursor {
    pub(super) fn new(initial_start_idx: usize, initial_is_first_line: bool) -> Self {
        Self {
            token_index: 0,
            fallback_char_idx: None,
            initial_start_idx,
            line_start_idx: initial_start_idx,
            lw: 0,
            line_space_savings: 0,
            line_max_fs: 0.0,
            is_first_line: initial_is_first_line,
            last_break_token_idx: None,
            last_break_char_idx: 0,
            width_at_last_break: 0,
            space_savings_at_last_break: 0,
            fs_at_last_break: 0.0,
            word_gap_natural_hwp: None,
            allow_metric_tolerance: true,
            tab_grid_origin_px: None,
            finished: false,
            emitted_any: false,
        }
    }

    pub(super) fn replay_from_boundary(tokens: &[BreakToken], boundary: usize, first_line: bool) -> Self {
        let mut cursor = Self::new(boundary, first_line);
        cursor.token_index = tokens.partition_point(|token| match token {
            BreakToken::Text { end_idx, .. } => *end_idx <= boundary,
            BreakToken::DiscretionaryHyphen { idx, .. }
            | BreakToken::Space { idx, .. }
            | BreakToken::Tab { idx, .. }
            | BreakToken::LineBreak { idx } => *idx < boundary,
        });
        if let Some(BreakToken::Text { start_idx, .. }) = tokens.get(cursor.token_index) {
            if boundary > *start_idx {
                cursor.fallback_char_idx = Some(boundary);
            }
        }
        cursor
    }
}

/// [#7702] 줄 나눔이 탭을 전진하는 규칙. 그리기(`text_measurement` 의 탭 전진)와 같은 규칙이다 —
/// 문단 탭 정지는 **단 시작 기준 절대 위치**이고, 정지를 다 지나면 기본 등간격 탭도 단 기준이다.
///
/// 종전 줄 나눔은 탭 정지를 무시하고 줄 시작부터 기본 간격으로만 쟀다. 그래서 문단 왼쪽
/// 여백이나 사용자 탭 정지가 있으면 줄 나눔이 잰 탭 폭과 그려지는 탭 폭이 달랐다
/// (HWP5-nopassword 14쪽: 여백 12.65px · 탭 정지 3328HU 에서 그리기 31.7px, 줄 나눔 47.9px).
///
/// 오른쪽·가운데 탭은 뒤 글의 폭을 알아야 자리가 정해지므로 종전대로 줄 시작 기준 기본
/// 간격으로 잰다.
#[derive(Clone, Copy)]
pub(super) struct TabFill<'a> {
    pub(super) default_width_px: f64,
    pub(super) stops: &'a [crate::renderer::TabStop],
    pub(super) auto_tab_right: bool,
    /// 첫 줄·다음 줄의 줄 상자 시작 (단 시작 기준 px) — 문단 왼쪽 여백 + 그 줄의 들여쓰기.
    pub(super) line_origin_px: [f64; 2],
    pub(super) available_width_px: f64,
    pub(super) word_compat_target: bool,
    /// [hwpx-cowork] 2026-11-27: 호환 문단 비트 21 doNotAlignLastPeriod(`FlowOptions`).
    pub(super) hang_last_period: bool,
    /// [hwpx-cowork] 2026-12-01 L-linebreak: 영문 줄 나눔이 낱말 유지(KEEP_WORD — `ResolvedParaStyle::latin_keep_word`)인가.
    /// 기호가 뒤 영문·숫자에 붙는 규칙(`char_mode_allows_break_after`)은 이때만 — 한/글 2022 재저장 probe_objects_breakmodes:
    /// 영문 BREAK_WORD 문단은 `+12`·`ab12+cd` 를 기호 뒤·숫자 사이에서도 끊는다 — 그 갈래는 `latin_char_mode`(2026-12-18).
    pub(super) latin_word_mode: bool,
    /// [hwpx-cowork] 2026-12-18 영문 줄 나눔이 글자 단위(HWP5 attr1 bit5–6 = 2, HWPX breakLatinWord BREAK_WORD)인가 — 넘친 줄의 끝 자리를
    /// 한/글 규칙(`hangul_overflow_break`)으로 고른다(낱말 머리로 되감지 않음).
    pub(super) latin_char_mode: bool,
}

impl<'a> TabFill<'a> {
    pub(super) fn default_only(default_width_px: f64) -> Self {
        Self {
            default_width_px,
            stops: &[],
            auto_tab_right: false,
            line_origin_px: [0.0, 0.0],
            available_width_px: 0.0,
            word_compat_target: false,
            hang_last_period: false,
            latin_word_mode: true,
            latin_char_mode: false,
        }
    }

    pub(super) fn for_paragraph(
        para_style: Option<&'a ResolvedParaStyle>,
        indent_px: f64,
        available_width_px: f64,
    ) -> Self {
        let Some(style) = para_style else {
            return Self::default_only(0.0);
        };
        Self {
            default_width_px: style.default_tab_width,
            stops: &style.tab_stops,
            auto_tab_right: style.auto_tab_right,
            line_origin_px: [
                style.margin_left + indent_px.max(0.0),
                style.margin_left + (-indent_px).max(0.0),
            ],
            available_width_px,
            word_compat_target: false,
            hang_last_period: false,
            latin_word_mode: style.latin_keep_word,
            latin_char_mode: style.english_break_unit == 2,
        }
    }

    pub(super) fn with_word_compat_target(mut self, styles: &ResolvedStyleSet) -> Self {
        self.word_compat_target = styles.word_compat_target;
        self.hang_last_period = styles.flow_options.do_not_align_last_period;
        self
    }

    pub(super) fn default_width(&self) -> f64 {
        if self.default_width_px > 0.0 {
            self.default_width_px
        } else {
            48.0
        }
    }

    /// 줄 안 위치 `lw_hwp` 의 탭이 끝나는 줄 안 위치(HWPUNIT).
    pub(super) fn next_hwp(&self, lw_hwp: i32, first_line: bool, origin_override: Option<f64>) -> i32 {
        let lw_px = lw_hwp as f64 / 75.0;
        let origin = origin_override.unwrap_or(self.line_origin_px[usize::from(!first_line)]);
        let (position, tab_type, _) = crate::renderer::layout::find_next_tab_stop(
            origin + lw_px,
            self.stops,
            self.default_width(),
            self.auto_tab_right,
            self.available_width_px,
            // 그리기의 `text_start_offset`(문단 왼쪽 여백 + 그 줄의 들여쓰기)과 같은 값이다.
            origin,
        );
        match tab_type {
            0 | 3 => to_hwp(position - origin).max(lw_hwp),
            _ => to_hwp(((lw_px / self.default_width()).floor() + 1.0) * self.default_width()),
        }
    }

    /// [hwpx-cowork] 2026-11-30 L-linebreak: 줄 안 위치 `lw_hwp` 의 탭이 오른쪽 정렬 정지(명시 오른쪽 정지 — 줄 끝 밖이면
    /// 줄 끝으로 당긴 것 — 또는 자동 오른쪽 탭)에 닿는가. 그리기와 같은 정지 고르기(`find_next_tab_stop`)를 쓴다.
    pub(super) fn next_is_right_aligned(&self, lw_hwp: i32, first_line: bool, origin_override: Option<f64>) -> bool {
        let origin = origin_override.unwrap_or(self.line_origin_px[usize::from(!first_line)]);
        let (_, tab_type, _) = crate::renderer::layout::find_next_tab_stop(
            origin + lw_hwp as f64 / 75.0,
            self.stops,
            self.default_width(),
            self.auto_tab_right,
            self.available_width_px,
            origin,
        );
        tab_type == 1
    }

    /// 줄 안 위치 `lw_hwp` 다음의 명시적 왼쪽·가운데·소수점 정지가 줄 오른쪽 끝(`line_width_hwp`)
    /// 밖에 있는가. 정지 좌표는 단 시작 기준이고 줄 오른쪽 끝은 줄 상자 시작 + 줄 폭이다.
    pub(super) fn explicit_stop_beyond_line(
        &self,
        lw_hwp: i32,
        first_line: bool,
        origin_override: Option<f64>,
        line_width_hwp: i32,
    ) -> bool {
        let origin = origin_override.unwrap_or(self.line_origin_px[usize::from(!first_line)]);
        let x = origin + lw_hwp as f64 / 75.0;
        let right_edge = origin + line_width_hwp as f64 / 75.0;
        crate::renderer::layout::explicit_non_right_stop_beyond_edge(self.stops, x, right_edge)
    }
}

/// 내어쓰기 자동 탭의 문단 기준 도착점을 줄 채우기 토큰에 전달한다.
pub(super) fn apply_auto_left_tab_targets(
    tokens: &mut [BreakToken],
    style: Option<&super::super::super::style_resolver::ResolvedParaStyle>,
) {
    let target = style
        .filter(|style| style.auto_tab_left)
        .map(|style| -style.indent)
        .filter(|target| *target > 0.0);
    for token in tokens {
        if let BreakToken::Tab {
            auto_left_target, ..
        } = token
        {
            *auto_left_target = target;
        }
    }
}
