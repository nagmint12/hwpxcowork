//! [hwpx-cowork] 2026-11-28 단 K3c(구조 정리 1단계 — 결과 그대로): `composer/line_breaking.rs` 에서 옮긴 단 몫
//!
//! 모듈 자리는 `composer::line_breaking` 의 하위 모듈(`line_breaking.rs` 의 `#[path]`) — 몸통은 옮기기만 했다:
//! 보이는 범위를 그대로 두려고 `fn`·`struct`·`const`→`pub(super) …`, `pub(super)`→`pub(in crate::renderer::composer)`,
//! 이 파일에서만 보이던 구조체 칸·고유 impl 메서드 → `pub(super)`, 몸통의 `super::` 이어짐마다 `super::` 하나를 더 적었다.
//! 예전 이름은 `line_breaking` 의 glob 다시 내보내기가 살린다.

use super::*;

// [hwpx-cowork] 2026-11-28 단 K3d( — 결과 그대로): `line_breaking.rs` 머리에서 옮긴 꼴 — BreakToken.
/// 줄 나눔 토큰
#[derive(Debug, Clone)]
pub(crate) enum BreakToken {
    /// 제어 soft-hyphen은 중간 전진 없이, 하이픈이 fit하는 줄 끝만 제공한다.
    DiscretionaryHyphen {
        idx: usize,
        width: f64,
        max_font_size: f64,
    },
    /// 분할 불가 텍스트 조각 (어절/단어/글자)
    /// char_widths: 글자별 px 폭 (char_level_break용, 단일 글자 토큰은 비어있음)
    Text {
        start_idx: usize,
        end_idx: usize,
        /// K0 scalar pen width. Dynamic space/tab accounting and boundary
        /// pair correction are applied against this invariant base.
        base_width: f64,
        /// Owned paragraph-position token total. K0에서는 base_width와 같다.
        width: f64,
        max_font_size: f64,
        base_char_widths: Vec<f64>,
        char_widths: Vec<f64>,
    },
    /// 공백 (줄 바꿈 가능 지점, 줄 끝에서 흡수)
    Space {
        idx: usize,
        width: f64,
        /// [#7418] 자간을 적용하기 **전**의 공백 폭(px). 공백 최소값(condense)은 이 폭의
        /// c% 만큼 줄인다 — 한/글 2024 합성 실험(자간 −20·−12·−6·+10% × condense 0~75,
        /// 777줄)에서 자간 적용 후 폭을 기준으로 하면 음수 자간 문단이 한 줄에 덜 담았다.
        condense_base: f64,
        max_font_size: f64,
        /// 이 자리에 함께 놓인 글자처럼 취급 개체의 폭(px, 없으면 0). `width` 에 들어 있다.
        /// 개체는 줄 끝에 걸 수 없지만 그 뒤 공백은 다른 공백처럼 줄 끝에 건다.
        inline_width: f64,
    },
    /// 탭 (줄 바꿈 가능 지점, 폭은 줄 위치에 따라 동적)
    Tab {
        idx: usize,
        max_font_size: f64,
        auto_left_target: Option<f64>,
    },
    /// 강제 줄 바꿈 (\n)
    LineBreak { idx: usize },
}

/// 줄 머리 금칙: 줄 시작에 올 수 없는 문자
pub(crate) fn is_line_start_forbidden(ch: char) -> bool {
    matches!(
        ch,
        ')' | ']'
            | '}'
            | ','
            | '.'
            | '!'
            | '?'
            | ';'
            | ':'
            // [hwpx-cowork] ASCII `'` 는 금칙이 아니다 — 한/글은 `…서비스` | `'(▲0.19)…` 처럼 줄 머리에,
            // `…(4.15점)'` | `이가…` 처럼 줄 끝에도 둔다(`2025년_전체종합보고서.hwpx` 한/글 PDF 5+6곳).
            | '"'
            | '\u{3001}'
            | '\u{3002}'
            | '\u{2026}'
            // ONE DOT LEADER도 앞 글자와 줄을 함께 소유한다. UAX #14 IN/LB22와
            // 독립 한컴 Print의 `흡|기․냉각수`처럼 점만 다음 줄 머리로 보내지 않는다.
            | '\u{2024}'
            | '\u{00B7}'
            // ‧ HYPHENATION POINT — 한컴 저장 조판 실측: 줄머리 0건 · 줄끝 2건.
            // `·`(U+00B7)는 이미 있는데 이것만 빠져 있어 줄 머리로 내려갔다.
            | '\u{2027}'
            | '\u{2015}'
            | '\u{30FC}'
            | '\u{300B}'
            | '\u{300D}'
            | '\u{300F}'
            | '\u{3011}'
            | '\u{FF09}'
            | '\u{FF5D}'
            | '\u{3015}'
            | '\u{3009}'
            | '\u{FF1E}'
            | '\u{226B}'
            | '\u{FF3D}'
            | '\u{FE5E}'
            | '\u{301E}'
            | '\u{2019}'
            | '\u{201D}'
            | '\u{FF0C}'
            | '\u{FF0E}'
            | '\u{FF01}'
            | '\u{FF1F}'
            | '\u{FF1B}'
            | '\u{FF1A}'
            | '%'
            | '\u{2030}'
            | '\u{2103}'
            | '\u{00B0}'
            | '\u{FF05}'
    )
}

/// [hwpx-cowork] 2026-12-01 줄 시작 2: `idx` 의 여는 괄호(`(`·`[`·`{`)가 영문 낱말(영문·숫자·ASCII 기호) 바로 뒤에 붙어 있고 괄호
/// 뒤 글자가 영문 낱말 글(영문·숫자·`stays_in_latin_word`)도 공백도 아니면, 낱말은 괄호 앞에서 끝나고 괄호 앞이 줄 끝 자리다(글자 단위
/// 문단). 한/글 2022 줄 기록 probe_objects_symrun2(한글 n 자 + ` 999(가나`·` 999×9(가나`·` abcdefg=[…])`, n = 30–41): 줄 끝 =
/// 괄호 앞(`999`·`999×9`·`abcdefg=` 는 앞 줄에), 엔진(종전)은 낱말째 다음 줄로. 괄호 뒤가 영문이면(`ab12(cd` — probe_objects_breaklatin)
/// 종전처럼 한 낱말이다. 사용자 문서 mwn9gwlfa6a7f9 구역 0 문단 179·224 같은 자리.
pub(super) fn opening_bracket_leaves_word(text_chars: &[char], idx: usize) -> bool {
    if idx == 0 || !matches!(text_chars.get(idx), Some('(' | '[' | '{')) {
        return false;
    }
    let previous = text_chars[idx - 1];
    if previous.is_whitespace() || !(is_latin(previous) || stays_in_latin_word(previous)) {
        return false;
    }
    text_chars.get(idx + 1).is_some_and(|next| {
        !next.is_whitespace() && !is_latin(*next) && !stays_in_latin_word(*next)
    })
}

/// 독립 Print에서 낱말 유지 문단도 한점 리더·분철점 뒤에서 나뉜다.
/// 같은 폭의 U+00B7·ASCII 마침표는 라틴 낱말을 유지한다. 글꼴 슬롯과
/// 줄 경계는 별도 계약이며, 이미 분리한 기호 토큰의 끝을 공통 소비한다.
/// [hwpx-cowork] 2026-12-01 줄 시작 3: 한/글 2022 가 줄 끝 자리를 고를 때 낱말로 묶는 글자
///
/// 라틴 = U+0021–02AF, U+1200–1FFF, U+2018–201F(곡선 따옴표), 보충 평면 U+10000–1FFFF.
/// 말줄임표(U+2026)·그리스 글자·기호 블록·한글·PUA 는 낱말 글자가 아니다.
pub(super) fn hangul_word_char(ch: char) -> bool {
    let c = ch as u32;
    if matches!(c, 0x1E | 0x18 | 0xA0 | 0xFEFF | 0x2011) {
        return true;
    }
    if c <= 0x20 {
        return false;
    }
    if c >= 0x10000 {
        return c < 0x20000;
    }
    c < 0x2B0 || (0x1200..0x2000).contains(&c) || (0x2018..=0x201F).contains(&c)
}

/// [hwpx-cowork] 2026-12-01 줄 시작 3: 한/글 2022 기본 줄 머리 금칙 글자(
/// 문서가 금칙 글자를 바꾸지 않았을 때의 값). 엔진 `is_line_start_forbidden` 과 다르다
/// (ASCII `"` 없음, `>`·`^`·백틱·`~`·`‥`·`′`·`″`·작은 가나 등 있음) — 이 표는 `hangul_overflow_break` 만 쓴다.
pub(super) fn hangul_default_line_head_forbidden(ch: char) -> bool {
    matches!(
        ch as u32,
        0x21 | 0x25 | 0x29 | 0x2C | 0x2E | 0x3A | 0x3B | 0x3E | 0x3F | 0x5D | 0x5E | 0x60 | 0x7D | 0x7E | 0xB0 | 0xB7
            | 0x3009 | 0x300B | 0x300D | 0x300F | 0x3011 | 0x3015 | 0x3017 | 0x3019 | 0x301B | 0x30FB
            | 0xFF01 | 0xFF05 | 0xFF09 | 0xFF0C | 0xFF0E | 0xFF1A | 0xFF1B | 0xFF1E | 0xFF1F | 0xFF3D | 0xFF3E | 0xFF40
            | 0xFF5D | 0xFF5E | 0xFF65
            | 0x3041 | 0x3043 | 0x3045 | 0x3047 | 0x3049 | 0x3063 | 0x3083 | 0x3085 | 0x3087 | 0x308E
            | 0x30A1 | 0x30A3 | 0x30A5 | 0x30A7 | 0x30A9 | 0x30C3 | 0x30E3 | 0x30E5 | 0x30E7 | 0x30EE | 0x30F5 | 0x30F6
            | 0x3001 | 0x3002 | 0x3003 | 0x3005 | 0x30FC | 0x309B | 0x309C | 0x309D | 0x309E | 0x30FD | 0x30FE
            | 0x2019 | 0x201D | 0x2024 | 0x2025 | 0x2026 | 0x2030 | 0x2031 | 0x2032 | 0x2033 | 0x2034 | 0x2035 | 0x2036
            | 0x2037 | 0x2103 | 0x2109
    )
}

/// [hwpx-cowork] 2026-12-01 줄 시작 3: 한/글 2022 기본 줄 꼬리 금칙 글자 — 문서가 바꾸지 않았을 때의 기본값.
/// `hangul_overflow_break` 만 쓴다.
pub(super) fn hangul_default_line_tail_forbidden(ch: char) -> bool {
    matches!(
        ch as u32,
        0x28 | 0x3C | 0x5B | 0x5C | 0x7B | 0xA7 | 0x2018 | 0x201C | 0x3008 | 0x300A | 0x300C | 0x300E | 0x3010
            | 0x3014 | 0x3016 | 0x3018 | 0x301A | 0xFF04 | 0xFF08 | 0xFF1C | 0xFF3B | 0xFF3C | 0xFF5B | 0xFFE0
            | 0xFFE1 | 0xFFE5 | 0xFFE6 | 0x24 | 0xA2 | 0xA3 | 0xA4 | 0xA5 | 0x9F2 | 0x9F3 | 0xE3F
            | 0x20A0..=0x20AC
    )
}

/// 한글 음절/자모 여부 (옛한글 확장 자모 포함)
pub(super) fn is_hangul(ch: char) -> bool {
    ('\u{AC00}'..='\u{D7A3}').contains(&ch)       // 한글 음절
        || ('\u{1100}'..='\u{11FF}').contains(&ch) // 한글 자모
        || ('\u{3130}'..='\u{318F}').contains(&ch) // 한글 호환 자모 (ㆍ U+318D 포함)
        || ('\u{A960}'..='\u{A97F}').contains(&ch) // 한글 자모 확장-A (옛한글 초성)
        || ('\u{D7B0}'..='\u{D7FF}').contains(&ch) // 한글 자모 확장-B (옛한글 중/종성)
}

/// 라틴 문자 여부 (영문+숫자)
/// 영문 낱말을 이루는 글자. 영문 슬롯 기호(`·`·`°`·곡선 따옴표)는 글꼴만 영문
/// 슬롯이고 낱말 글자가 아니다.
pub(super) fn is_latin(ch: char) -> bool {
    // [hwpx-cowork] `±`(U+00B1)는 fork 0.8.7 처럼 영문 낱말 글자다(`detect_lang_category` 의 fork
    // 영문 슬롯 규칙과 같은 분류). 한/글 2022 재저장 줄: regression-20261103 N 기호 문단 20건에서
    // `±×÷` 사이는 한 번도 끊기지 않는다(같은 줄의 `÷|≠`·`≤|≥` 는 끊김). 0.9.0 은 `±` 를 낱말 밖
    // 낱글자로 두어 N-0e4d9818dc0f·N-d2bc894e145a 에서 `±` 하나를 앞 줄 끝에 남겨 6줄을 5줄로 만들었다.
    detect_lang_category(ch) == 1 && (!is_latin_slot_symbol(ch) || ch == '\u{00B1}')
}

/// 영문 낱말 안에 머무는 글자 — 언어 중립 문자와, 중립 문자이던 Latin-1 기호(U+00A1–00BF,
/// `·`·`°` 포함 — #7702·#8136). 글꼴만 영문 슬롯으로 옮겼고 낱말 경계는 바꾸지 않는다.
/// 곡선·아래 따옴표는 종전처럼 낱말을 끊는다.
pub(super) fn stays_in_latin_word(ch: char) -> bool {
    is_lang_neutral(ch) || matches!(ch, '\u{00A1}'..='\u{00BF}')
}

/// 한글 글자 단위 조판에서 비라틴 줄머리 금칙 앞의 숫자는 영문 낱말이 아니다.
/// 독립 한컴 Print는 `140℃`를 `14|0℃`로 나누지만 `140%`와 `ABC℃`는
/// 낱말째 이월한다. 마지막 숫자와 금칙 문자는 기존 글자 토큰의 흡수 규칙이
/// 함께 소유한다. 글꼴 슬롯이나 숫자의 실제 전진폭은 바꾸지 않는다.
pub(super) fn numeric_run_before_non_latin_closer(chars: &[char], start: usize) -> Option<usize> {
    let end = start
        + chars[start..]
            .iter()
            .take_while(|ch| ch.is_ascii_digit())
            .count();
    chars
        .get(end)
        .filter(|ch| is_line_start_forbidden(**ch) && !is_latin(**ch) && !stays_in_latin_word(**ch))
        .map(|_| end)
}

/// CJK 문자 여부 (한자/일본어 — 개별 분할 대상)
pub(super) fn is_cjk_ideograph(ch: char) -> bool {
    let lang = detect_lang_category(ch);
    lang == 2 || lang == 3 // Chinese or Japanese
}

/// 문단 텍스트를 줄 나눔 토큰으로 분할한다.
pub(crate) fn tokenize_paragraph(
    text_chars: &[char],
    char_offsets: &[u32],
    char_shapes: &[CharShapeRef],
    styles: &ResolvedStyleSet,
    english_break_unit: u8,
    korean_break_unit: u8,
) -> Vec<BreakToken> {
    tokenize_paragraph_with_regenerated_space_metric(
        text_chars,
        char_offsets,
        char_shapes,
        styles,
        english_break_unit,
        korean_break_unit,
        SpaceMetric::Stored,
        &[],
        false,
        &[],
    )
}

impl SpaceMetric {
    /// 줄 채움과 실제 run 배치가 소비하는 동일한 공백 규칙.
    pub(crate) fn apply_to_style(self, style: &mut crate::renderer::TextStyle) {
        match self {
            Self::Stored => {}
            Self::HancomRegenerated => {
                if hancom_regenerated_space_width(style).is_some() {
                    style.layout_half_space = true;
                }
            }
            Self::HalfCell => {
                // [hwpx-cowork] The ordinary half-cell rule does not override
                // an explicit useFontSpace advance resolved from the Latin
                // font slot. Measurement and paint consume this same policy.
                style.layout_half_space = style.font_space_em.is_none();
            }
            Self::KoPubJustified => {
                if let Some(em) = kopub_space_advance_em(style) {
                    style.font_space_em = Some(em);
                }
            }
        }
    }

    pub(super) fn space_advance(self, style: &crate::renderer::TextStyle) -> f64 {
        let mut selected = style.clone();
        self.apply_to_style(&mut selected);
        estimate_text_width_unrounded(" ", &selected)
    }
}

/// `space_metric` 은 공백 advance 규칙이다. 일반 HWP/HWPX tokenization 은 저장
/// `LINE_SEG` 호환성을 위해 [`SpaceMetric::Stored`] 를 쓴다.
/// 상대 크기는 글리프 폭과 표시 크기이며 기본 줄 상자를 바꾸지 않는다.
/// 원본 LineSeg도 상대 크기 95%(줄이기)·106%(키우기, #7398 `exam_eng.hwp`
/// 라틴 문단 `lh = th = 1150`) 모두 기준 크기의 textheight를 보존한다.
pub(super) fn token_line_font_size(styles: &ResolvedStyleSet, style_id: u32) -> f64 {
    styles
        .char_styles
        .get(style_id as usize)
        .map(|s| s.font_size)
        .filter(|size| *size > 0.0)
        .unwrap_or(12.0)
}

pub(super) fn tokenize_paragraph_with_regenerated_space_metric(
    text_chars: &[char],
    char_offsets: &[u32],
    char_shapes: &[CharShapeRef],
    styles: &ResolvedStyleSet,
    english_break_unit: u8,
    korean_break_unit: u8,
    space_metric: SpaceMetric,
    inline_controls: &[FlowInlineControl],
    soft_hyphen_control: bool,
    literal_figure_spaces: &[usize],
) -> Vec<BreakToken> {
    match try_tokenize_paragraph_with_regenerated_space_metric(
        text_chars,
        char_offsets,
        char_shapes,
        styles,
        english_break_unit,
        korean_break_unit,
        space_metric,
        inline_controls,
        soft_hyphen_control,
        literal_figure_spaces,
        &crate::renderer::style_resolver::storage::Unbounded,
    ) {
        Ok(tokens) => tokens,
        Err(never) => match never {},
    }
}

pub(super) fn try_tokenize_paragraph_with_regenerated_space_metric<
    S: crate::renderer::style_resolver::storage::Storage,
>(
    text_chars: &[char],
    char_offsets: &[u32],
    char_shapes: &[CharShapeRef],
    styles: &ResolvedStyleSet,
    english_break_unit: u8,
    korean_break_unit: u8,
    space_metric: SpaceMetric,
    inline_controls: &[FlowInlineControl],
    soft_hyphen_control: bool,
    literal_figure_spaces: &[usize],
    storage: &S,
) -> Result<Vec<BreakToken>, S::Error> {
    let text_len = text_chars.len();
    if text_len == 0 {
        return Ok(Vec::new());
    }

    let mut tokens = Vec::new();
    let mut i = 0;
    // [hwpx-cowork] 2026-12-10 글꼴 공백폭 공백의 크기·장평 슬롯 — 줄 구성(`try_resolve_run_slots`)과 같은 규칙.
    let font_space = super::super::punctuation_slots::try_font_space_context(
        text_chars, char_offsets, char_shapes, styles, storage,
    )?;
    let metric_scope = ParagraphMetricScope::try_new(text_chars, styles, storage)?
        .with_space_metric(space_metric)
        .with_literal_figure_spaces(literal_figure_spaces)
        .with_font_space_context(&font_space);
    let mut current_lang: usize = 0;
    // 같은 숫자열의 끝은 한 번만 찾는다. 긴 숫자열을 글자마다 재탐색하지 않는다.
    let mut numeric_closer_end = 0;
    // [hwpx-cowork] 2026-12-24 줄 크기만 읽는 자리에서는 글자 스타일을 만들지 않고, 같은 조건의 공백 폭은 한 번만 잰다.
    let mut run = super::super::supplemental_clusters::StyleRun::default();
    let mut space_widths: Option<(super::super::supplemental_clusters::StyleKey, f64, f64)> = None;

    while i < text_len {
        storage.reserve(&mut tokens, 1)?;
        let ch = text_chars[i];

        if soft_hyphen_control && ch == '\u{00AD}' {
            let position = char_offsets.get(i).copied().unwrap_or(i as u32);
            let shape = find_active_char_shape(char_shapes, position);
            let style = metric_scope.try_style(styles, shape, current_lang, i, storage)?;
            storage.push(
                &mut tokens,
                BreakToken::DiscretionaryHyphen {
                    idx: i,
                    width: estimate_text_width_unrounded("-", &style),
                    max_font_size: token_line_font_size(styles, shape),
                },
            )?;
            i += 1;
            continue;
        }

        // 강제 줄 바꿈
        if ch == '\n' {
            storage.push(&mut tokens, BreakToken::LineBreak { idx: i })?;
            i += 1;
            continue;
        }

        // 탭
        if ch == '\t' {
            let utf16_pos = if i < char_offsets.len() {
                char_offsets[i]
            } else {
                i as u32
            };
            let style_id = find_active_char_shape(char_shapes, utf16_pos);
            let font_size = token_line_font_size(styles, style_id);
            storage.push(
                &mut tokens,
                BreakToken::Tab {
                    idx: i,
                    max_font_size: font_size,
                    auto_left_target: None,
                },
            )?;
            i += 1;
            continue;
        }

        // 공백 (줄 바꿈 지점) — NonBreakingSpace(\u{00A0})는 제외
        // 개체 슬롯은 뒤 글자와 별개의 분할 불가 토큰이다. 글꼴 글리프의
        // 폭은 없으며 공통 측정 결과가 제공한 물리 폭만 소비한다.
        if ch == '\u{FFFC}'
            && inline_controls
                .iter()
                .any(|control| control.char_position == i)
        {
            let width = inline_width_px_at(inline_controls, i, styles);
            let style_id = find_active_char_shape(
                char_shapes,
                char_offsets.get(i).copied().unwrap_or(i as u32),
            );
            storage.push(
                &mut tokens,
                BreakToken::Text {
                    start_idx: i,
                    end_idx: i + 1,
                    base_width: width,
                    width,
                    max_font_size: token_line_font_size(styles, style_id),
                    base_char_widths: storage.collect([width])?,
                    char_widths: storage.collect([width])?,
                },
            )?;
            i += 1;
            continue;
        }
        //
        //
        // 매단다. 종전에는 글자 토큰이라 넘치면 다음 줄로 내려 칸에 빈 둘째 줄이 생겼다(사용자 문서 mwoip 구역 3 표 328·330 의
        // 폭 2512 칸: 한/글 한 줄 1602, 엔진 두 줄 2025). 공백 토큰으로 두어 `overflowing_space_cut` 이 판정하게 한다.
        // 폭은 이 글자의 실제 전진폭(`reflow_scalar_width`), 줄머리 공백 건너뛰기·첫 구분 공백 규칙은 0x20 만 그대로.
        if ch == '\u{3000}' {
            let utf16_pos = if i < char_offsets.len() {
                char_offsets[i]
            } else {
                i as u32
            };
            let style_id = find_active_char_shape(char_shapes, utf16_pos);
            let ts = metric_scope.try_style(styles, style_id, current_lang, i, storage)?;
            let font_size = token_line_font_size(styles, style_id);
            let inline_width = inline_width_px_at(inline_controls, i, styles);
            let unspaced = crate::renderer::TextStyle {
                letter_spacing: 0.0,
                ..ts.clone()
            };
            storage.push(
                &mut tokens,
                BreakToken::Space {
                    idx: i,
                    width: reflow_scalar_width(ch, &ts) + inline_width,
                    condense_base: reflow_scalar_width(ch, &unspaced),
                    max_font_size: font_size,
                    inline_width,
                },
            )?;
            i += 1;
            continue;
        }
        if ch == ' ' {
            let utf16_pos = if i < char_offsets.len() {
                char_offsets[i]
            } else {
                i as u32
            };
            let style_id = find_active_char_shape(char_shapes, utf16_pos);
            let key = metric_scope.style_key(styles, style_id, current_lang, i);
            let (advance, condense_base) = match space_widths.filter(|(before, ..)| key == Some(*before)) {
                Some((_, advance, base)) => (advance, base),
                None => {
                    let mut ts = metric_scope.try_style(styles, style_id, current_lang, i, storage)?;
                    let advance = space_metric.space_advance(&ts);
                    ts.letter_spacing = 0.0;
                    let base = space_metric.space_advance(&ts);
                    space_widths = key.map(|key| (key, advance, base));
                    (advance, base)
                }
            };
            let font_size = token_line_font_size(styles, style_id);
            let inline_width = inline_width_px_at(inline_controls, i, styles);
            storage.push(
                &mut tokens,
                BreakToken::Space {
                    idx: i,
                    width: advance + inline_width,
                    condense_base,
                    max_font_size: font_size,
                    inline_width,
                },
            )?;
            i += 1;
            continue;
        }

        // 한글 어절 또는 글자.
        // [#2185] bit7=1(KEEP_WORD)이 **글자 단위**, bit7=0(BREAK_WORD)이
        // 어절 단위 — 스키마 명목과 반대 (한컴 통제 실측 3중 확증: #2169
        // kbu 사다리, 80168 r10, #2185 giant-cell LINE_SEG [0,44,84,122]
        // 보존 대조). 종전 == 1 어절 분기는 역해석 (0da18bbc 회귀).
        if korean_break_unit == 1 && ch.is_ascii_digit() && i >= numeric_closer_end {
            numeric_closer_end = numeric_run_before_non_latin_closer(text_chars, i).unwrap_or(i);
        }
        let numeric_closer =
            korean_break_unit == 1 && ch.is_ascii_digit() && i < numeric_closer_end;
        if is_hangul(ch) || is_cjk_ideograph(ch) || numeric_closer {
            if korean_break_unit == 0 && is_hangul(ch) {
                // 어절 모드: 연속 한글 + 후행 금칙 문자를 하나의 토큰으로
                let start = i;
                let mut max_fs = 0.0f64;

                while i < text_len {
                    let c = text_chars[i];
                    if soft_hyphen_control && c == '\u{00AD}' {
                        break;
                    }
                    // [hwpx-cowork] 2026-11-30 전각 공백(U+3000)도 공백 토큰(위 갈래)이라 어절을 끝낸다.
                    if c == ' ' || c == '\u{3000}' || c == '\n' || c == '\t' || c == '\u{FFFC}' {
                        break;
                    }
                    // 한글이 아니고 라틴이면 다른 토큰으로 분리
                    if !is_hangul(c) && is_latin(c) {
                        break;
                    }
                    // CJK 한자/일본어는 개별 토큰
                    if is_cjk_ideograph(c) {
                        break;
                    }

                    let utf16_pos = if i < char_offsets.len() {
                        char_offsets[i]
                    } else {
                        i as u32
                    };
                    let style_id = find_active_char_shape(char_shapes, utf16_pos);
                    if !is_lang_neutral(c) {
                        current_lang = detect_lang_category(c);
                    }
                    let fs = token_line_font_size(styles, style_id);
                    if fs > max_fs {
                        max_fs = fs;
                    }
                    i += 1;
                }

                // 후행 금칙 문자 (줄 머리 금칙) 흡수
                while i < text_len
                    && is_line_start_forbidden(text_chars[i])
                    && text_chars[i] != '\n'
                    && text_chars[i] != '\t'
                {
                    let c = text_chars[i];
                    let utf16_pos = if i < char_offsets.len() {
                        char_offsets[i]
                    } else {
                        i as u32
                    };
                    let style_id = find_active_char_shape(char_shapes, utf16_pos);
                    if !is_lang_neutral(c) {
                        current_lang = detect_lang_category(c);
                    }
                    let fs = token_line_font_size(styles, style_id);
                    if fs > max_fs {
                        max_fs = fs;
                    }
                    i += 1;
                }

                if i > start {
                    // 토큰 폭과 **그 합을 이루는 글자별 폭**을 한 번에 받는다.
                    //
                    // 종전에는 글자별 폭을 inline control 이 있는 토큰에만 채웠다.
                    // 그러면 한 줄에 안 들어가는 보통의 한글 토큰이 글자 단위 폴백으로
                    // 내려갔을 때 `base_char_widths` 가 비어, 폴백이 측정과 무관한 상수
                    // (`line_max_fs.max(12.0)`) 로 글자를 잘랐다 — 같은 토큰을 재는 자가
                    // 둘이 된다. `#7407` 대상 셀(연속 줄 38208 HWPUNIT, 9pt 장평 95%)에서
                    // 실제 전진폭은 11.400px 인데 폴백은 12.000px 로 세어 줄마다 42자만
                    // 담았다 — 43번째 글자는 19px 을 남기고 들어가는데도 거부됐다.
                    // 한/글 출력은 같은 줄에 44자를 담는다.
                    let (width, char_widths) = try_measure_token_chars(
                        &metric_scope,
                        &text_chars[start..i],
                        start,
                        char_offsets,
                        char_shapes,
                        styles,
                        current_lang,
                        inline_controls,
                        true,
                        storage,
                    )?;
                    storage.push(
                        &mut tokens,
                        BreakToken::Text {
                            start_idx: start,
                            end_idx: i,
                            base_width: width,
                            width,
                            max_font_size: max_fs,
                            base_char_widths: storage.copy_slice(&char_widths)?,
                            char_widths,
                        },
                    )?;
                }
                continue;
            } else {
                // 글자 모드: 한글·CJK의 한 글자와 뒤따르는 줄머리 금칙을 함께 소유한다.
                // CJK도 독립 Print의 `滴下|物)`처럼 닫는 괄호를 앞 글자와 묶는다.
                let utf16_pos = if i < char_offsets.len() {
                    char_offsets[i]
                } else {
                    i as u32
                };
                let style_id = find_active_char_shape(char_shapes, utf16_pos);
                current_lang = detect_lang_category(ch);
                let ts = metric_scope.try_style_in(&mut run, styles, style_id, current_lang, i, storage)?;
                let fs = token_line_font_size(styles, style_id);
                // [#7702] 첫가끝 자모(초성+중성(+종성))는 한 글자다 — 옛한글 `ᄒᆞᆫ` 을 자모마다
                // 한 글자 폭으로 재면 줄을 두 글자 일찍 끊는다. 그리기(`split_into_clusters`)처럼
                // 묶어 잰다.
                let cluster_end = hangul_jamo_cluster_end(text_chars, i);
                let mut single = [0u8; 4];
                let display = metric_display(&text_chars[i..cluster_end], &mut single, storage)?;
                let mut w = estimate_text_width_unrounded(&display, ts)
                    + (i..cluster_end)
                        .map(|idx| inline_width_px_at(inline_controls, idx, styles))
                        .sum::<f64>();
                // 글자 모드에서도 **줄 머리 금칙**을 지킨다.
                //
                // 어절 모드(위 분기)만 후행 금칙 문자를 앞 토큰에 흡수하고 있어, 글자 모드
                // 문단은 쉼표·가운뎃점이 다음 줄 첫 글자로 내려갔다. 한글은 같은 문단 설정에서도
                // 그렇게 조판하지 않는다 — 실측: 원본 파일 284줄 중 줄머리 금칙 0건,
                // 우리 재조판 291줄 중 6건(", 생산성 정체를…" · "·경쟁하면서…").
                // 저장된 사다리가 있는 문서는 그 값을 쓰므로 영향이 없고, 편집·붙여넣기처럼
                // 다시 조판하는 경우에만 달라진다.
                let start = i;
                i = cluster_end;
                // [hwpx-cowork] 2026-12-01 K9e: 글자별 폭 — 첫 글자 = 이 글자(첫가끝 묶음) 폭, 묶음의 나머지 자모 0, 흡수한 꼬리 금칙 글자는 아래에서
                // 잰 값. 토큰 폭(합)은 그대로다. 줄 채우기가 이 토큰을 글자 단위로 다시 채울 때(`fill` fallback — 금칙 풀기 뒤 꼬리 `)·` 부터)
                // 어림(글자 크기 × 0.5) 대신 이 값을 쓴다. 사용자 문서 mwn9gwlfa6a7f9 구역 0 문단 72 셋째 줄(161 ↔ 엔진 159 — 어림이 `)`·`·` 를
                // 넓게 잡아 두 글자가 덜 듦).
                let mut glyph_widths: Vec<f64> = Vec::with_capacity(cluster_end - start + 2);
                glyph_widths.push(w);
                glyph_widths.extend(std::iter::repeat(0.0).take(cluster_end - start - 1));
                while i < text_len
                    && is_line_start_forbidden(text_chars[i])
                    && text_chars[i] != '\n'
                    && text_chars[i] != '\t'
                    // 🔴 금칙 문자 바로 뒤에 라틴/숫자 낱말이 이어지면 앞 글자에 붙이지 않는다.
                    // 한컴은 `한다.111…` 에서 `.` 을 앞의 `다` 가 아니라 뒤의 숫자 낱말에 붙여
                    // 통째로 다음 줄로 내린다(#2214 핀: 줄 시작 129 = `.`). 뒤가 공백·한글·끝이면
                    // 종전대로 앞 글자에 흡수한다(`, 생산성`·`‧기업` — 정답지 284줄 줄머리 금칙 0건).
                    && !text_chars
                        .get(i + 1)
                        .is_some_and(|next| next.is_ascii_alphanumeric())
                {
                    let follow_pos = if i < char_offsets.len() {
                        char_offsets[i]
                    } else {
                        i as u32
                    };
                    let follow_style = find_active_char_shape(char_shapes, follow_pos);
                    // [#7702] 흡수한 글자도 제 슬롯으로 잰다 — `·` 는 앞 글자가 한글이어도
                    // 영문 슬롯이다(어절 모드 갈래와 같은 규칙).
                    let follow_lang = if is_lang_neutral(text_chars[i]) {
                        current_lang
                    } else {
                        detect_lang_category(text_chars[i])
                    };
                    let follow_ts =
                        metric_scope.try_style(styles, follow_style, follow_lang, i, storage)?;
                    let follow_w = reflow_scalar_width(text_chars[i], &follow_ts)
                        + inline_width_px_at(inline_controls, i, styles);
                    w += follow_w;
                    glyph_widths.push(follow_w);
                    i += 1;
                }
                storage.push(
                    &mut tokens,
                    BreakToken::Text {
                        start_idx: start,
                        end_idx: i,
                        base_width: w,
                        width: w,
                        max_font_size: fs,
                        // 줄 짓기 첫 글자 폭(`line_build` — char_widths.first)은 종전 그대로 두려고 base 쪽에만 싣는다.
                        base_char_widths: glyph_widths,
                        char_widths: vec![],
                    },
                )?;
                continue;
            }
        }

        // 라틴 단어 또는 글자
        if is_latin(ch) {
            if english_break_unit == 0 || english_break_unit == 1 {
                // 단어/하이픈 모드: 연속 라틴 문자를 하나의 토큰으로
                let start = i;
                let mut max_fs = 0.0f64;

                while i < text_len {
                    let c = text_chars[i];
                    if soft_hyphen_control && c == '\u{00AD}' {
                        break;
                    }
                    if c == ' ' || c == '\n' || c == '\t' {
                        break;
                    }
                    if !is_latin(c) && !stays_in_latin_word(c) {
                        break;
                    }
                    // [hwpx-cowork] 2026-12-01 줄 시작 2: 낱말 안 여는 괄호 뒤가 영문 낱말 글이 아니면(한글·`…` 등) 낱말은 괄호 앞에서
                    // 끝난다 — 괄호는 뒤 글에 붙고 그 앞이 줄 끝 자리다(`opening_bracket_leaves_word`).
                    if korean_break_unit == 1 && i > start && opening_bracket_leaves_word(text_chars, i) {
                        break;
                    }
                    // 하이픈 모드: 하이픈에서 분할 (하이픈 포함 후 분리)
                    if english_break_unit == 1 && c == '-' && i > start {
                        let utf16_pos = if i < char_offsets.len() {
                            char_offsets[i]
                        } else {
                            i as u32
                        };
                        let style_id = find_active_char_shape(char_shapes, utf16_pos);
                        let fs = token_line_font_size(styles, style_id);
                        if fs > max_fs {
                            max_fs = fs;
                        }
                        i += 1;
                        break; // 하이픈 뒤에서 분할
                    }

                    let utf16_pos = if i < char_offsets.len() {
                        char_offsets[i]
                    } else {
                        i as u32
                    };
                    let style_id = find_active_char_shape(char_shapes, utf16_pos);
                    if !is_lang_neutral(c) {
                        current_lang = 1; // English
                    }
                    let fs = token_line_font_size(styles, style_id);
                    if fs > max_fs {
                        max_fs = fs;
                    }
                    i += 1;
                }

                if i > start {
                    let (width, _) = try_measure_token_chars(
                        &metric_scope,
                        &text_chars[start..i],
                        start,
                        char_offsets,
                        char_shapes,
                        styles,
                        current_lang,
                        inline_controls,
                        false,
                        storage,
                    )?;
                    // 개별 글자 폭 수집 (char_level_break용)
                    let mut cw = storage.vec(i - start)?;
                    for ci in start..i {
                        let c = text_chars[ci];
                        let u16p = if ci < char_offsets.len() {
                            char_offsets[ci]
                        } else {
                            ci as u32
                        };
                        let sid = find_active_char_shape(char_shapes, u16p);
                        let lang = if is_lang_neutral(c) { current_lang } else { 1 };
                        let ts = metric_scope.try_style_in(&mut run, styles, sid, lang, ci, storage)?;
                        cw.push(
                            reflow_scalar_width(c, ts)
                                + inline_width_px_at(inline_controls, ci, styles),
                        );
                    }
                    storage.push(
                        &mut tokens,
                        BreakToken::Text {
                            start_idx: start,
                            end_idx: i,
                            base_width: width,
                            width,
                            max_font_size: max_fs,
                            base_char_widths: storage.copy_slice(&cw)?,
                            char_widths: cw,
                        },
                    )?;
                }
                continue;
            } else {
                // 글자 모드
                let utf16_pos = if i < char_offsets.len() {
                    char_offsets[i]
                } else {
                    i as u32
                };
                let style_id = find_active_char_shape(char_shapes, utf16_pos);
                current_lang = 1;
                let ts = metric_scope.try_style(styles, style_id, current_lang, i, storage)?;
                let fs = token_line_font_size(styles, style_id);
                let w =
                    reflow_scalar_width(ch, &ts) + inline_width_px_at(inline_controls, i, styles);
                storage.push(
                    &mut tokens,
                    BreakToken::Text {
                        start_idx: i,
                        end_idx: i + 1,
                        base_width: w,
                        width: w,
                        max_font_size: fs,
                        base_char_widths: vec![],
                        char_widths: vec![],
                    },
                )?;
                i += 1;
                continue;
            }
        }

        // 기타 문자 (기호, NonBreakingSpace 등): 개별 Text 토큰
        {
            let utf16_pos = if i < char_offsets.len() {
                char_offsets[i]
            } else {
                i as u32
            };
            let style_id = find_active_char_shape(char_shapes, utf16_pos);
            let lang = if is_lang_neutral(ch) {
                current_lang
            } else {
                let detected = detect_lang_category(ch);
                current_lang = detected;
                detected
            };
            let ts = metric_scope.try_style(styles, style_id, lang, i, storage)?;
            let fs = token_line_font_size(styles, style_id);
            let w = reflow_scalar_width(ch, &ts) + inline_width_px_at(inline_controls, i, styles);
            storage.push(
                &mut tokens,
                BreakToken::Text {
                    start_idx: i,
                    end_idx: i + 1,
                    base_width: w,
                    width: w,
                    max_font_size: fs,
                    base_char_widths: vec![],
                    char_widths: vec![],
                },
            )?;
            i += 1;
        }
    }

    Ok(tokens)
}
