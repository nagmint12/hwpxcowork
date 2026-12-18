//! 해소한 구두점 언어 슬롯을 측정과 실제 표시가 함께 소비하는 run에 반영한다.

use super::{ComposedLine, ComposedTextRun, ResolvedStyleSet};
use crate::renderer::style_resolver::ResolvedCharStyle;

/// 반각 공백의 전진은 한글 슬롯(0)의 크기·장평이 정하고, 자간은 영문 슬롯을 쓴다.
/// 글꼴 자체의 공백 폭을 선언한 경로는 그 독립 계약을 유지한다.
/// [hwpx-cowork] 2026-12-10 한/글 2022 실측(공백은 글자 모양 장평[0]·상대 크기[0];
/// 장평이 슬롯마다 다른 시험지 7묶음 × 공백 38개 모두 한글 장평 반각):
/// 앞 글자가 영문·기호여도 한글 슬롯 값이다(종전 '상속한 언어' 규칙은 한글 뒤 공백에서만 맞았다).
/// NBSP(U+00A0)는 그 분기를 거치지 않는다 — 종전 규칙 그대로.
fn space_origin(ch: char, inherited: usize, style: Option<&ResolvedCharStyle>) -> Option<usize> {
    let style = style?;
    if style.font_space_em.is_some() {
        return None;
    }
    let differs = |lang: usize| style.font_size_for_lang(lang) != style.font_size_for_lang(0)
        || style.ratio_for_lang(lang) != style.ratio_for_lang(0);
    match ch {
        ' ' => (differs(inherited) || differs(1)).then_some(0),
        '\u{00a0}' => (inherited != 1
            && (style.font_size_for_lang(inherited) != style.font_size_for_lang(1)
                || style.ratio_for_lang(inherited) != style.ratio_for_lang(1)))
            .then_some(inherited),
        _ => None,
    }
}

pub(super) fn apply_space_origin(
    output: &mut super::TextStyle,
    styles: &ResolvedStyleSet,
    style_id: u32,
    origin: usize,
) {
    let Some(source) = styles.char_styles.get(style_id as usize) else {
        return;
    };
    let em = output.font_size * output.ratio;
    if output.font_space_em.is_some() && !output.inherited_half_space_em {
        // [hwpx-cowork] 2026-12-10 글꼴 공백폭 공백: 같은 조각 안 앞 글자 슬롯의 크기·장평(`try_font_space_context`).
        output.font_space_origin =
            Some((source.font_size_for_lang(origin), source.ratio_for_lang(origin)));
        return;
    }
    if output.font_space_em.is_none() && em > 0.0 {
        // font_space_em은 현재 표시 슬롯 em의 비율이다. 전진의 원래 em만
        // 환산하므로 영문 자간·글자 위치와 원본 글자모양을 바꾸지 않는다.
        output.font_space_em =
            Some(0.5 * source.font_size_for_lang(origin) * source.ratio_for_lang(origin) / em);
        output.inherited_half_space_em = true;
        output.half_space_origin =
            Some((source.font_size_for_lang(origin), source.ratio_for_lang(origin)));
    }
}

/// [hwpx-cowork] 2026-12-10 한/글 2022 실측 — 글꼴 공백폭(useFontSpace) 공백을 잴 크기·장평 슬롯.
///
/// 한/글 2022 는 문단 글을 한 번에 재는 조각으로 끊는다. 같은 글자 모양에서 글자를 잇되
/// 공백(U+0020·U+3000) 앞에서 끊는다 — 지금 호출이 UTF-16 4 단위 미만이면 공백도 잇는다. 제어 문자(본문에서 빠진
/// 조판 부호·탭·줄바꿈)·글자 모양 바뀜·0x80 단위에서도 끊는다(숨은 한/글 실측: 여러 줄·글자 모양 바뀜·탭·128 상한·
/// 서로게이트를 넣은 시험지의 조각 880개 모두 이 규칙).
/// 조각 안 공백은 영문 슬롯 글꼴의 공백 글리프로, 앞 글자 슬롯의 글자 크기·장평으로 잰다(조각 첫 공백은
/// 영문 슬롯 값) — 상대 크기·장평·기호 슬롯 글꼴만 다른 시험지 8묶음 실측. 자간은 공백 자신의 언어라 바꾸지 않는다.
/// 돌려주는 값: 글자 차례마다 영문(1)이 아닌 크기·장평 슬롯. 해당 글자가 없으면 빈 목록.
pub(crate) fn font_space_context(
    chars: &[char],
    offsets: &[u32],
    shapes: &[crate::model::paragraph::CharShapeRef],
    styles: &ResolvedStyleSet,
) -> Vec<Option<u8>> {
    match try_font_space_context(chars, offsets, shapes, styles, &crate::storage::Unbounded) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(crate) fn try_font_space_context<S: crate::renderer::style_resolver::storage::Storage>(
    chars: &[char],
    offsets: &[u32],
    shapes: &[crate::model::paragraph::CharShapeRef],
    styles: &ResolvedStyleSet,
    storage: &S,
) -> Result<Vec<Option<u8>>, S::Error> {
    let uses = |id: u32| styles.char_styles.get(id as usize).is_some_and(|s| s.font_space_em.is_some());
    if !chars.contains(&' ') || !shapes.iter().any(|r| uses(r.char_shape_id)) {
        return storage.vec(0);
    }
    let mut out = storage.vec(chars.len())?;
    let (mut carry, mut run_len, mut run_shape, mut prev) = (0usize, 0u32, u32::MAX, 1usize);
    let mut expect: Option<u32> = None;
    for (i, &ch) in chars.iter().enumerate() {
        let pos = offsets.get(i).copied().unwrap_or(i as u32);
        if expect.is_some_and(|e| e != pos) {
            run_len = 0; // 본문에서 빠진 조판 부호 = 제어 문자
        }
        let units = ch.len_utf16() as u32;
        expect = Some(pos + units);
        let id = super::find_active_char_shape(shapes, pos);
        let punct_latin = styles.char_styles.get(id as usize).is_some_and(|s| s.ascii_punct_latin_slot);
        let lang = super::char_lang_slot(ch, &mut carry, punct_latin);
        if (ch as u32) < 0x20 {
            run_len = 0;
            out.push(None);
            continue;
        }
        let space = matches!(ch, ' ' | '\u{3000}');
        let joins = run_len > 0 && run_len + units < 0x80 && id == run_shape && (!space || run_len < 4);
        if joins {
            run_len += units;
        } else {
            (run_len, run_shape) = (units, id);
        }
        let mut slot = metric_slot(ch, lang, styles, id);
        let mut origin = None;
        if ch == ' ' && uses(id) {
            slot = if joins { prev } else { 1 };
            // 크기·장평이 영문 슬롯과 같으면 폭도 같다 — run 을 나누지 않는다.
            let differs = styles.char_styles.get(id as usize).is_some_and(|s| {
                s.font_size_for_lang(slot) != s.font_size_for_lang(1)
                    || s.ratio_for_lang(slot) != s.ratio_for_lang(1)
            });
            origin = (slot != 1 && differs).then_some(slot as u8);
        }
        prev = slot;
        out.push(origin);
    }
    Ok(out)
}

pub(super) fn character_style(
    ch: char,
    inherited: usize,
    styles: &ResolvedStyleSet,
    id: u32,
) -> super::TextStyle {
    match try_character_style(
        ch,
        inherited,
        styles,
        id,
        &crate::renderer::style_resolver::storage::Unbounded,
    ) {
        Ok(style) => style,
        Err(never) => match never {},
    }
}

pub(super) fn try_character_style<S: crate::renderer::style_resolver::storage::Storage>(
    ch: char,
    inherited: usize,
    styles: &ResolvedStyleSet,
    style_id: u32,
    storage: &S,
) -> Result<super::TextStyle, S::Error> {
    let origin = space_origin(ch, inherited, styles.char_styles.get(style_id as usize));
    let lang = metric_slot(ch, inherited, styles, style_id);
    let mut output =
        crate::renderer::layout::try_resolved_to_text_style(styles, style_id, lang, storage)?;
    if let Some(origin) = origin {
        apply_space_origin(&mut output, styles, style_id, origin);
    }
    Ok(output)
}

fn slot(
    ch: char,
    inherited: usize,
    regenerated: bool,
    style: Option<&ResolvedCharStyle>,
    styles: &ResolvedStyleSet,
) -> usize {
    let Some(style) = style else {
        return inherited;
    };
    // 같은 face여도 중립 문자의 표시·자간에 쓰는 영문 속성은 한글과 다를 수 있다.
    // 공백 전진의 원래 em은 space_origin에서 보존한다.
    let explicit_metrics_differ = style.font_size_for_lang(inherited)
        != style.font_size_for_lang(1)
        || style.letter_spacing_for_lang(inherited) != style.letter_spacing_for_lang(1)
        || style.ratio_for_lang(inherited) != style.ratio_for_lang(1);
    // 한글 3.0에서 상속된 한글 프로그램에 구두점이 없고 원문의 영문
    // 프로그램에 있으면, 그 글리프를 공급하는 슬롯이 측정과 paint를 함께 소유한다.
    // 양쪽 프로그램이 확인되지 않으면 기존 원본 폭 계약을 유지한다.
    let supplied_latin_punctuation = styles.source_hwp3_native
        && inherited != 1
        && ch.is_ascii_punctuation()
        && styles
            .native_pua_fonts
            .get_otf(
                style.font_family_for_lang(inherited),
                style.bold,
                style.italic,
            )
            .is_some_and(|font| !font.has_glyph(ch))
        && styles
            .native_pua_fonts
            .get_otf(style.font_family_for_lang(1), style.bold, style.italic)
            .is_some_and(|font| font.has_glyph(ch));
    if supplied_latin_punctuation {
        1
    } else if style.explicit_latin_slot && super::is_latin_slot_punct(ch) {
        1
    } else if explicit_metrics_differ
        && (matches!(ch, ' ' | '\u{00a0}') || ch.is_ascii_punctuation())
    {
        1
    } else if !style.ascii_punct_latin_slot {
        inherited
    } else if ch.is_ascii_punctuation() {
        1
    } else {
        // [hwpx-cowork] 저장 줄 나눔(regenerated=false)도 글자의 글꼴 슬롯을 바꾸지 않는다 —
        // 한/글 2022 일곱 슬롯 COM 실측: 한글 뒤 구두점도 영문 슬롯. 측정(metric_slot)과
        // 그리기(run 분할)가 같은 슬롯을 쓴다.
        let _ = regenerated;
        super::reflow_punctuation_slot(ch, inherited, true)
    }
}

/// 줄 채움과 실제 run 분할이 동일한 중립 문자 슬롯을 소비한다.
pub(super) fn metric_slot(
    ch: char,
    inherited: usize,
    styles: &ResolvedStyleSet,
    style_id: u32,
) -> usize {
    slot(
        ch,
        inherited,
        false,
        styles.char_styles.get(style_id as usize),
        styles,
    )
}

pub(super) fn try_resolve_run_slots<S: crate::storage::Storage>(
    lines: &mut [ComposedLine],
    styles: &ResolvedStyleSet,
    regenerated: bool,
    font_space: &[Option<u8>],
    storage: &S,
) -> Result<(), S::Error> {
    for line in lines {
        let mut resolved = storage.vec(0)?;
        let mut at = line.char_start;
        for run in std::mem::take(&mut line.runs) {
            let style = styles.char_styles.get(run.char_style_id as usize);
            let count = run.text.chars().count();
            let scalars = run.source_scalar_count();
            let base = (scalars == count).then_some(at);
            at += scalars;
            // [hwpx-cowork] 2026-12-10: 글꼴 공백폭 공백의 크기·장평 슬롯도 run 경계다.
            let origin_at = |ch: char, k: usize| space_origin(ch, run.lang_index, style).or_else(|| {
                (ch == ' ').then(|| base.and_then(|b| font_space.get(b + k).copied().flatten()))
                    .flatten().map(usize::from)
            });
            if run.char_overlap.is_some()
                || !run.text.chars().enumerate().any(|(k, ch)| {
                    slot(ch, run.lang_index, regenerated, style, styles) != run.lang_index
                        // [hwpx-cowork] 2026-12-10: 영문 run 안 공백도 반각 원천(한글 슬롯)이 다르면 나눈다.
                        || origin_at(ch, k) != run.neutral_space_origin
                })
            {
                storage.push(&mut resolved, run)?;
                continue;
            }
            // 원문 글자를 바꾸지 않고 같은 run의 언어 경계만 나눈다. 공백도
            // 명시한 영문 속성이 다르면 그 슬롯을 쓰되 뒤 글자의 상속 언어는 유지한다.
            // 겹침 문자·PUA 표시 변환은 이 구성 결과 뒤에서 한 번 수행된다.
            let mut start = 0;
            let mut model_start = 0;
            let mut lang = run.lang_index;
            let mut origin = run.neutral_space_origin;
            for (scalar, (byte, ch)) in run.text.char_indices().enumerate() {
                let next = slot(ch, run.lang_index, regenerated, style, styles);
                let next_origin = origin_at(ch, scalar);
                if (next, next_origin) != (lang, origin) {
                    if byte > start {
                        storage.push(
                            &mut resolved,
                            ComposedTextRun {
                                text: storage.string(&run.text[start..byte])?,
                                display_text: run.try_display_for_model_range(
                                    model_start,
                                    scalar,
                                    storage,
                                )?,
                                lang_index: lang,
                                neutral_space_origin: origin,
                                ..run.try_clone(storage)?
                            },
                        )?;
                    }
                    start = byte;
                    model_start = scalar;
                    lang = next;
                    origin = next_origin;
                }
            }
            if start < run.text.len() {
                storage.push(
                    &mut resolved,
                    ComposedTextRun {
                        display_text: run.try_display_for_model_range(
                            model_start,
                            run.text.chars().count(),
                            storage,
                        )?,
                        text: storage.string(&run.text[start..])?,
                        lang_index: lang,
                        neutral_space_origin: origin,
                        ..run
                    },
                )?;
            }
        }
        line.runs = resolved;
    }
    Ok(())
}
