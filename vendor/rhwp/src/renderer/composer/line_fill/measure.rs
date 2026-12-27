//! [hwpx-cowork] 2026-11-28 단 K3c(구조 정리 1단계 — 결과 그대로): `composer/line_breaking.rs` 에서 옮긴 단 몫
//!
//! 모듈 자리는 `composer::line_breaking` 의 하위 모듈(`line_breaking.rs` 의 `#[path]`) — 몸통은 옮기기만 했다:
//! 보이는 범위를 그대로 두려고 `fn`·`struct`·`const`→`pub(super) …`, `pub(super)`→`pub(in crate::renderer::composer)`,
//! 이 파일에서만 보이던 구조체 칸·고유 impl 메서드 → `pub(super)`, 몸통의 `super::` 이어짐마다 `super::` 하나를 더 적었다.
//! 예전 이름은 `line_breaking` 의 glob 다시 내보내기가 살린다.

use super::*;

/// 모든 토큰 분기가 원문 슬롯을 보존하며 동일한 표시 글리프를 측정한다.
pub(super) fn reflow_scalar_width(ch: char, style: &crate::renderer::TextStyle) -> f64 {
    let display = super::super::verified_pua_replay_scalar(ch).unwrap_or(ch);
    let mut bytes = [0u8; 4];
    estimate_text_width_unrounded(display.encode_utf8(&mut bytes), style)
}

/// Scalar display uses the shared mapping without per-glyph heap strings.
pub(super) fn metric_display<'a, S: crate::renderer::style_resolver::storage::Storage>(
    chars: &[char],
    single: &'a mut [u8; 4],
    storage: &S,
) -> Result<std::borrow::Cow<'a, str>, S::Error> {
    if let [scalar] = chars {
        let scalar = super::super::verified_pua_replay_scalar(*scalar).unwrap_or(*scalar);
        return Ok(std::borrow::Cow::Borrowed(scalar.encode_utf8(single)));
    }
    Ok(std::borrow::Cow::Owned(
        storage.chars(
            chars
                .iter()
                .copied()
                .map(|c| super::super::verified_pua_replay_scalar(c).unwrap_or(c)),
        )?,
    ))
}

/// 토큰 전체 폭과, **그 합을 이루는 글자별 폭**을 함께 낸다.
///
/// 줄 나눔은 토큰이 통째로 들어갈 때는 합만 쓰고, 안 들어갈 때는 글자 단위 폴백에서
/// 개별 폭을 쓴다. 두 값이 같은 순회에서 나와야 한 토큰을 두 잣대로 재지 않는다.
/// 합은 종전 `measure_token_width` 와 같은 순서로 누적하므로 값이 바뀌지 않는다.
pub(super) fn try_measure_token_chars<S: crate::renderer::style_resolver::storage::Storage>(
    metric_scope: &ParagraphMetricScope,
    chars: &[char],
    start_char_idx: usize,
    char_offsets: &[u32],
    char_shapes: &[CharShapeRef],
    styles: &ResolvedStyleSet,
    default_lang: usize,
    inline_controls: &[FlowInlineControl],
    retain_widths: bool,
    storage: &S,
) -> Result<(f64, Vec<f64>), S::Error> {
    let mut total = 0.0;
    let mut char_widths = if retain_widths {
        storage.vec(chars.len())?
    } else {
        Vec::new()
    };
    let mut current_lang = default_lang;
    let mut offset = 0;
    let mut run = super::super::supplemental_clusters::StyleRun::default(); // [hwpx-cowork] 2026-12-24
    while offset < chars.len() {
        let ch = chars[offset];
        let idx = start_char_idx + offset;
        // [#7702] 첫가끝 자모 묶음은 한 글자 폭을 첫 자모에 주고 나머지는 0 으로 둔다
        // (글자별 폭 배열의 칸 수는 글자 수와 같아야 한다).
        let cluster_end = hangul_jamo_cluster_end(&chars, offset);
        let utf16_pos = if idx < char_offsets.len() {
            char_offsets[idx]
        } else {
            idx as u32
        };
        let style_id = find_active_char_shape(char_shapes, utf16_pos);
        let lang = if is_lang_neutral(ch) {
            current_lang
        } else {
            let detected = detect_lang_category(ch);
            current_lang = detected;
            detected
        };
        let ts = metric_scope.try_style_in(&mut run, styles, style_id, lang, idx, storage)?;
        // 원문과 언어 슬롯은 유지하고 paint와 같은 1:1 표시 글리프로 잰다.
        let mut single = [0u8; 4];
        let display = metric_display(&chars[offset..cluster_end], &mut single, storage)?;
        let width = estimate_text_width_unrounded(&display, ts)
            + inline_width_px_at(inline_controls, idx, styles);
        total += width;
        if retain_widths {
            char_widths.push(width);
        }
        for tail in offset + 1..cluster_end {
            let tail_width = inline_width_px_at(inline_controls, start_char_idx + tail, styles);
            total += tail_width;
            if retain_widths {
                char_widths.push(tail_width);
            }
        }
        offset = cluster_end;
    }
    Ok((total, char_widths))
}

/// [#7702] `start` 에서 시작하는 첫가끝 자모 묶음(초성 + 중성 (+ 종성))의 끝 (배타).
/// 초성으로 시작하지 않거나 중성이 따르지 않으면 한 글자다. 그리기의 클러스터
/// (`split_into_clusters`)와 같은 묶음이다.
pub(super) fn hangul_jamo_cluster_end(chars: &[char], start: usize) -> usize {
    let is_choseong =
        |c: char| ('\u{1100}'..='\u{115F}').contains(&c) || ('\u{A960}'..='\u{A97F}').contains(&c);
    let is_jungseong =
        |c: char| ('\u{1160}'..='\u{11A7}').contains(&c) || ('\u{D7B0}'..='\u{D7C6}').contains(&c);
    let is_jongseong =
        |c: char| ('\u{11A8}'..='\u{11FF}').contains(&c) || ('\u{D7CB}'..='\u{D7FB}').contains(&c);
    if !chars.get(start).is_some_and(|&c| is_choseong(c)) {
        return start + 1;
    }
    let mut end = start + 1;
    if chars.get(end).is_some_and(|&c| is_jungseong(c)) {
        end += 1;
        if chars.get(end).is_some_and(|&c| is_jongseong(c)) {
            end += 1;
        }
    }
    end
}

pub(super) fn inline_width_px_at(
    inline_controls: &[FlowInlineControl],
    char_idx: usize,
    styles: &ResolvedStyleSet,
) -> f64 {
    // 스타일의 px 메트릭과 같은 배율로 원본 제어문의 HWPUNIT을 해소한다.
    let dpi = styles.resolved_dpi.unwrap_or(crate::renderer::DEFAULT_DPI);
    inline_controls
        .iter()
        .filter(|control| control.char_position == char_idx)
        .map(|control| hwpunit_to_px(control.width_hwp, dpi))
        .sum()
}
