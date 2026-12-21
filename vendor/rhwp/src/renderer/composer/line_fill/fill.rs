//! [hwpx-cowork] 2026-11-28 단 K3c(구조 정리 1단계 — 결과 그대로): `composer/line_breaking.rs` 에서 옮긴 단 몫
//!
//! 모듈 자리는 `composer::line_breaking` 의 하위 모듈(`line_breaking.rs` 의 `#[path]`) — 몸통은 옮기기만 했다:
//! 보이는 범위를 그대로 두려고 `fn`·`struct`·`const`→`pub(super) …`, `pub(super)`→`pub(in crate::renderer::composer)`,
//! 이 파일에서만 보이던 구조체 칸·고유 impl 메서드 → `pub(super)`, 몸통의 `super::` 이어짐마다 `super::` 하나를 더 적었다.
//! 예전 이름은 `line_breaking` 의 glob 다시 내보내기가 살린다.

use super::*;

// [hwpx-cowork] 2026-11-28 단 K3d( — 결과 그대로): `line_breaking.rs` 머리에서 옮긴 꼴 — LineBreakResult, FillTermination, FilledInterval.
/// 줄 채움 결과
#[derive(Debug, Clone, PartialEq)]
pub(super) struct LineBreakResult {
    pub(super) start_idx: usize,
    pub(super) end_idx: usize, // exclusive
    pub(super) max_font_size: f64,
    pub(super) has_line_break: bool, // 강제 줄 바꿈 여부
}

/// Why one carved interval stopped receiving text.
///
/// A false `has_line_break` alone is ambiguous: a segment can stop because it
/// reached its interval, or because it finished the paragraph. Frame layout
/// needs the distinction to decide whether the next horizontal interval is
/// part of the same physical row.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum FillTermination {
    IntervalFull,
    ForcedBreak,
    ParagraphEnd,
}

#[derive(Debug, Clone, PartialEq)]
pub(super) struct FilledInterval {
    pub(super) line: LineBreakResult,
    pub(super) termination: FillTermination,
}

/// Fill all scalar intervals through the resumable greedy continuation.
pub(super) fn fill_lines(
    tokens: &[BreakToken],
    text_chars: &[char],
    available_width_px: f64,
    indent_px: f64,
    tabs: TabFill<'_>,
    korean_break_unit: u8,
    condense_min_space: u8,
    letter_spacing_px: &[f64],
    initial_start_idx: usize,
    initial_is_first_line: bool,
    allow_metric_tolerance: bool,
    kerning: Option<&mut crate::renderer::kerning::KerningParagraphBreakSession<'_, '_, '_>>,
) -> Vec<LineBreakResult> {
    match try_fill_lines(
        tokens,
        text_chars,
        available_width_px,
        indent_px,
        tabs,
        korean_break_unit,
        condense_min_space,
        letter_spacing_px,
        initial_start_idx,
        initial_is_first_line,
        allow_metric_tolerance,
        kerning,
        &Unbounded,
    ) {
        Ok(lines) => lines,
        Err(never) => match never {},
    }
}

pub(super) fn try_fill_lines<S: Storage>(
    tokens: &[BreakToken],
    text_chars: &[char],
    available_width_px: f64,
    indent_px: f64,
    tabs: TabFill<'_>,
    korean_break_unit: u8,
    condense_min_space: u8,
    letter_spacing_px: &[f64],
    initial_start_idx: usize,
    initial_is_first_line: bool,
    allow_metric_tolerance: bool,
    mut kerning: Option<&mut crate::renderer::kerning::KerningParagraphBreakSession<'_, '_, '_>>,
    storage: &S,
) -> Result<Vec<LineBreakResult>, S::Error> {
    let mut cursor = FillCursor::new(initial_start_idx, initial_is_first_line);
    cursor.allow_metric_tolerance = allow_metric_tolerance;
    let mut results = Vec::new();

    while let Some(interval) = fill_one_interval(
        tokens,
        text_chars,
        available_width_px,
        indent_px,
        tabs,
        korean_break_unit,
        condense_min_space,
        letter_spacing_px,
        &mut cursor,
        kerning.as_deref_mut(),
    ) {
        storage.push(&mut results, interval.line)?;
    }

    Ok(results)
}

/// Fill at most one logical row and retain the greedy continuation state.
pub(super) fn fill_one_interval(
    tokens: &[BreakToken],
    text_chars: &[char],
    available_width_px: f64,
    indent_px: f64,
    tabs: TabFill<'_>,
    korean_break_unit: u8,
    condense_min_space: u8,
    letter_spacing_px: &[f64],
    cursor: &mut FillCursor,
    mut kerning: Option<&mut crate::renderer::kerning::KerningParagraphBreakSession<'_, '_, '_>>,
) -> Option<FilledInterval> {
    let allow_metric_tolerance = cursor.allow_metric_tolerance;
    let fits_physical_line = |current, token, savings, width, word| {
        text_token_fits_in_line_with_tolerance_hwp(
            current,
            token,
            savings,
            width,
            word,
            if allow_metric_tolerance {
                line_break_tolerance_hwp(width)
            } else {
                0
            },
        )
    };
    if cursor.finished {
        return None;
    }

    if tokens.is_empty() {
        cursor.finished = true;
        cursor.emitted_any = true;
        return Some(FilledInterval {
            line: LineBreakResult {
                start_idx: cursor.initial_start_idx,
                end_idx: cursor.initial_start_idx,
                max_font_size: 0.0,
                has_line_break: false,
            },
            termination: FillTermination::ParagraphEnd,
        });
    }

    let eff_w = |first: bool| -> i32 {
        if indent_px > 0.0 {
            if first {
                to_hwp((available_width_px - indent_px).max(1.0))
            } else {
                to_hwp(available_width_px)
            }
        } else if indent_px < 0.0 {
            if first {
                to_hwp(available_width_px)
            } else {
                to_hwp((available_width_px + indent_px).max(1.0))
            }
        } else {
            to_hwp(available_width_px)
        }
    };

    loop {
        if cursor.token_index >= tokens.len() {
            cursor.finished = true;
            let last_end = tokens
                .last()
                .map(|token| match token {
                    BreakToken::Text { end_idx, .. } => *end_idx,
                    BreakToken::DiscretionaryHyphen { idx, .. }
                    | BreakToken::Space { idx, .. }
                    | BreakToken::Tab { idx, .. }
                    | BreakToken::LineBreak { idx } => *idx + 1,
                })
                .unwrap_or(text_chars.len());

            if cursor.line_start_idx <= last_end {
                cursor.emitted_any = true;
                return Some(FilledInterval {
                    line: LineBreakResult {
                        start_idx: cursor.line_start_idx,
                        end_idx: last_end,
                        max_font_size: cursor.line_max_fs,
                        has_line_break: false,
                    },
                    termination: FillTermination::ParagraphEnd,
                });
            }

            if !cursor.emitted_any {
                cursor.emitted_any = true;
                return Some(FilledInterval {
                    line: LineBreakResult {
                        start_idx: cursor.initial_start_idx,
                        end_idx: text_chars.len(),
                        max_font_size: 0.0,
                        has_line_break: false,
                    },
                    termination: FillTermination::ParagraphEnd,
                });
            }
            return None;
        }

        let ti = cursor.token_index;
        match &tokens[ti] {
            BreakToken::DiscretionaryHyphen {
                idx,
                width,
                max_font_size,
            } => {
                let size = cursor.line_max_fs.max(*max_font_size);
                if *idx > cursor.line_start_idx
                    && fits_physical_line(
                        cursor.lw,
                        FitWidthHwp(to_hwp(*width)),
                        cursor.line_space_savings,
                        eff_w(cursor.is_first_line),
                        None,
                    )
                {
                    cursor.last_break_token_idx = Some(ti);
                    cursor.last_break_char_idx = *idx + 1;
                    // 전진은 0이다. 다음 줄로 넘길 때 표시 하이픈 폭을 빼지 않는다.
                    cursor.width_at_last_break = cursor.lw;
                    cursor.space_savings_at_last_break = cursor.line_space_savings;
                    cursor.fs_at_last_break = size;
                }
                cursor.line_max_fs = size;
                cursor.token_index += 1;
            }
            BreakToken::LineBreak { idx } => {
                let result = LineBreakResult {
                    start_idx: cursor.line_start_idx,
                    end_idx: *idx + 1,
                    max_font_size: cursor.line_max_fs,
                    has_line_break: true,
                };
                cursor.line_start_idx = *idx + 1;
                cursor.lw = 0;
                cursor.line_space_savings = 0;
                cursor.line_max_fs = 0.0;
                cursor.is_first_line = false;
                cursor.last_break_token_idx = None;
                cursor.token_index += 1;
                cursor.emitted_any = true;
                return Some(FilledInterval {
                    line: result,
                    termination: FillTermination::ForcedBreak,
                });
            }
            BreakToken::Tab {
                idx,
                max_font_size,
                auto_left_target,
            } => {
                cursor.word_gap_natural_hwp = None;
                let origin_override = cursor.tab_grid_origin_px.map(|origin| {
                    origin
                        + if (indent_px > 0.0 && cursor.is_first_line)
                            || (indent_px < 0.0 && !cursor.is_first_line)
                        {
                            indent_px.abs()
                        } else {
                            0.0
                        }
                });
                let next_tab_hwp = auto_left_target
                    .filter(|target| cursor.is_first_line && to_hwp(*target) > cursor.lw)
                    .map(to_hwp)
                    .unwrap_or_else(|| {
                        tabs.next_hwp(cursor.lw, cursor.is_first_line, origin_override)
                    });
                if *max_font_size > cursor.line_max_fs {
                    cursor.line_max_fs = *max_font_size;
                }

                // [hwpx-cowork] #9156 한/글 2022: 가와 X의 y 차는 30px다.
                // 다음 명시적 왼쪽·가운데 정지가 줄 오른쪽 끝 밖이고 탭 뒤에 글이 이어지면, 한컴은
                // 탭 앞의 글과 탭 뒤의 글을 같은 줄에 두지 않는다(웹한글기안기 인쇄: 줄 폭 5500 HU 에
                // 정지 8840 HU, `가`+탭+`X` 는 `가` / 탭 / `X` 세 줄이고 `X` 는 줄 처음). 탭 앞에 글이
                // 있으면 탭을 다음 줄로 보낸다. 워드 호환에서는 새 줄 맨 앞의
                // 바깥 탭 폭이 0이고 뒤의 글을 그 줄에 둔다(한/글 2022 재저장).
                // [hwpx-cowork] 2026-11-29 K9d: 문단 끝 탭(뒤에 글 없음)도 탭 앞에 글이 있으면 탭을 다음 줄로 보낸다 — 줄 처음이 된 탭은
                // 그 줄에 남는다(아래 갈래는 뒤에 글이 있을 때만 줄을 닫으므로 다시 읽은 탭은 보통 길로 놓인다). mwn49vw0018158 문단 2
                // `1⇥2⇥3⇥`(줄 폭 5500): 저장 줄·옛 길 6줄, 한/글 PDF 도 그 뒤 줄 자리가 6줄과 맞음 — 계획 길(fill_frame)이 끝 탭을 `3` 줄에 붙여 5줄.
                let trailing_tab_after_text = tokens.len() == ti + 1 && cursor.line_start_idx != *idx;
                if auto_left_target.is_none()
                    && (tokens.len() > ti + 1 || trailing_tab_after_text)
                    && tabs.explicit_stop_beyond_line(
                        cursor.lw,
                        cursor.is_first_line,
                        origin_override,
                        eff_w(cursor.is_first_line),
                    )
                {
                    let tab_leads_line = cursor.line_start_idx == *idx;
                    if tab_leads_line && tabs.word_compat_target {
                        cursor.token_index += 1;
                        continue;
                    }
                    let end_idx = if tab_leads_line { *idx + 1 } else { *idx };
                    let result = LineBreakResult {
                        start_idx: cursor.line_start_idx,
                        end_idx,
                        max_font_size: cursor.line_max_fs,
                        has_line_break: false,
                    };
                    cursor.line_start_idx = end_idx;
                    cursor.lw = 0;
                    cursor.line_space_savings = 0;
                    cursor.line_max_fs = 0.0;
                    cursor.is_first_line = false;
                    cursor.last_break_token_idx = None;
                    if tab_leads_line {
                        // 탭은 이 줄에 남는다. 탭 앞에 글이 있던 경우는 탭을 다음 줄 처음에서
                        // 다시 읽어 위 규칙(줄 처음의 탭)으로 끝낸다.
                        cursor.token_index += 1;
                    }
                    cursor.emitted_any = true;
                    return Some(FilledInterval {
                        line: result,
                        termination: FillTermination::IntervalFull,
                    });
                }

                // [hwpx-cowork] 2026-11-30 L-linebreak: 오른쪽 정렬 탭은 줄 앞부터 쌓인 x < 쓸 폭이면 받는다 — 탭 뒤 글은
                // 정지(줄 끝 밖이면 줄 끝)에 오른쪽을 맞추므로 들어가는지는 '쌓인 x + 뒤 글 폭 ≤ 쓸 폭' 하나다(탭은 맞춤에 0 폭).
                // 뒤 글이 넘치면 탭은 이 줄 끝에 남고 뒤 글부터 다음 줄(끊는 자리 = 탭 뒤). 종전에는 기본 탭 칸 자리로 재어 탭 앞에서
                // 끊었다. 한/글 2022 재저장 줄 `probe_objects_righttab`(줄 폭 36848·정지 85040 줄 끝 밖, 숫자 2·4자): 앞 한글 33–35자는
                // 한 줄(엔진 탭 앞에서 둘), 36자(4자 뒤 글은 35자)는 탭 뒤에서 끊음(textpos = 탭 + 8). 정지가 줄 안(60000)이면 그대로
                // 한 줄. 사용자 문서 mwu2xx 구역 2 문단 87(차례 줄) 같은 꼴.
                if auto_left_target.is_none()
                    && cursor.lw < eff_w(cursor.is_first_line)
                    && tabs.next_is_right_aligned(cursor.lw, cursor.is_first_line, origin_override)
                {
                    cursor.last_break_token_idx = Some(ti);
                    cursor.last_break_char_idx = *idx + 1;
                    cursor.width_at_last_break = cursor.lw;
                    cursor.space_savings_at_last_break = cursor.line_space_savings;
                    cursor.fs_at_last_break = cursor.line_max_fs;
                    cursor.token_index += 1;
                    continue;
                }

                if next_tab_hwp > eff_w(cursor.is_first_line) && cursor.line_start_idx < *idx {
                    let result = if cursor.last_break_token_idx.is_some() {
                        let result = LineBreakResult {
                            start_idx: cursor.line_start_idx,
                            end_idx: cursor.last_break_char_idx,
                            max_font_size: cursor.fs_at_last_break,
                            has_line_break: false,
                        };
                        cursor.line_start_idx = cursor.last_break_char_idx;
                        cursor.lw -= cursor.width_at_last_break;
                        cursor.line_space_savings -= cursor.space_savings_at_last_break;
                        result
                    } else {
                        let result = LineBreakResult {
                            start_idx: cursor.line_start_idx,
                            end_idx: *idx,
                            max_font_size: cursor.line_max_fs,
                            has_line_break: false,
                        };
                        cursor.line_start_idx = *idx;
                        cursor.lw = 0;
                        cursor.line_space_savings = 0;
                        cursor.line_max_fs = *max_font_size;
                        result
                    };
                    cursor.is_first_line = false;
                    cursor.last_break_token_idx = None;
                    cursor.lw = tabs.next_hwp(
                        cursor.lw,
                        cursor.is_first_line,
                        cursor
                            .tab_grid_origin_px
                            .map(|origin| origin + (-indent_px).max(0.0)),
                    );
                    cursor.token_index += 1;
                    cursor.emitted_any = true;
                    return Some(FilledInterval {
                        line: result,
                        termination: FillTermination::IntervalFull,
                    });
                }

                // [hwpx-cowork] 2026-12-01 L-linebreak: 줄 안 정지로 간 탭도 줄 앞부터 차례로 이 줄에 쌓인다 — 뒤 글이 넘치면 끊는 자리는
                // 탭 **뒤**(탭은 이 줄 끝에 남음). 위 오른쪽 정렬 탭 갈래와 같은 규칙. 근거 한/글 2022 재저장 줄: 시험지
                // probe_objects_righttab6(xmlVersion 1.2 — 오른쪽 정지를 절반 자리로 읽어 탭 앞 x 가 그보다 크면 기본 왼쪽 탭 4000 간격)
                // 앞 한글 33–35자: 다음 줄 textpos = 탭 뒤(41·42·43), 사용자 문서 mwu30tgd600152 구역 2 문단 87 = 49(탭 뒤). 종전 엔진은 탭 앞.
                cursor.last_break_token_idx = Some(ti);
                cursor.last_break_char_idx = *idx + 1;
                cursor.width_at_last_break = next_tab_hwp;
                cursor.space_savings_at_last_break = cursor.line_space_savings;
                cursor.fs_at_last_break = cursor.line_max_fs;
                cursor.lw = next_tab_hwp;
                cursor.token_index += 1;
            }
            BreakToken::Space {
                idx,
                width,
                condense_base,
                max_font_size,
                inline_width,
            } => {
                let previous_line_max_fs = cursor.line_max_fs;
                if *max_font_size > cursor.line_max_fs {
                    cursor.line_max_fs = *max_font_size;
                }
                let space_hwp = to_hwp(*width);
                // [#7418] 줄 맨 앞 공백은 condense 로 줄지 않는다.
                let leading = space_is_line_leading(text_chars, cursor.line_start_idx, *idx);
                let space_savings = if leading {
                    0
                } else {
                    condense_space_savings_hwp(to_hwp(*condense_base), condense_min_space)
                };
                if let Some(cut) = overflowing_space_cut(
                    cursor.line_start_idx,
                    *idx,
                    cursor.lw + space_hwp,
                    cursor.line_space_savings + space_savings,
                    eff_w(cursor.is_first_line),
                    (*inline_width > 0.0)
                        .then(|| (cursor.lw + to_hwp(*inline_width), cursor.line_space_savings)),
                )
                .filter(|_| {
                    !first_interword_separator(tokens, ti, text_chars, cursor.line_start_idx)
                }) {
                    let absorbed = cut > *idx;
                    let mut cut = cut;
                    let mut hanging_space_tokens = 0;
                    // [hwpx-cowork] #8639 한/글 2022: 첫 공백부터 넘친 낱말은
                    // 공백 두 개까지 현재 줄에 걸고, 셋째나 다음 글에서 새 줄을 연다.
                    // 둘째 공백에서 처음 넘치는 기존 #7418 조건에는 적용하지 않는다.
                    // [hwpx-cowork] 2026-12-01: 거는 수의 한도는 `overflow_space_hang_limit` 하나(줄 계획 길과 같은 판정).
                    let hang_limit = overflow_space_hang_limit(
                        *idx > cursor.line_start_idx
                            && text_chars.get(*idx - 1).is_some_and(|c| !c.is_whitespace()),
                    );
                    while absorbed && 1 + hanging_space_tokens < hang_limit {
                        let Some(BreakToken::Space {
                            idx: next_idx,
                            max_font_size: next_size,
                            ..
                        }) = tokens.get(ti + 1 + hanging_space_tokens)
                        else {
                            break;
                        };
                        if *next_idx != cut {
                            break;
                        }
                        cursor.line_max_fs = cursor.line_max_fs.max(*next_size);
                        cut = *next_idx + 1;
                        hanging_space_tokens += 1;
                    }
                    // [#7418] 줄 끝에 건 공백이 문단의 마지막 글자면 문단이 여기서 끝난다 —
                    // 종전에는 글자 없는 빈 행을 하나 더 게시했다. 한/글은 넘친 공백 **하나**만
                    // 줄 끝에 걸고 그 뒤 공백은 새 줄로 넘긴다(42자+공백 2 → 1줄, 공백 3 → 2줄;
                    // `trailing_space_synthetic`). 그래서 뒤에 공백이 더 남은 경우는 종전대로 끊는다.
                    if absorbed && ti + 1 + hanging_space_tokens == tokens.len() {
                        cursor.finished = true;
                        cursor.emitted_any = true;
                        cursor.token_index = tokens.len();
                        return Some(FilledInterval {
                            line: LineBreakResult {
                                start_idx: cursor.line_start_idx,
                                end_idx: cut,
                                max_font_size: cursor.line_max_fs,
                                has_line_break: false,
                            },
                            termination: FillTermination::ParagraphEnd,
                        });
                    }
                    // [hwpx-cowork] A forced break immediately after a separator
                    // absorbed at the row boundary ends that same row. Posting a
                    // second empty row makes a native two-line title three lines.
                    // Extra spaces still belong to the next row; leading/repeated
                    // breaks and the terminal empty row keep their normal path.
                    let forced_end = if absorbed {
                        match tokens.get(ti + 1 + hanging_space_tokens) {
                            Some(BreakToken::LineBreak { idx }) if *idx == cut => Some(*idx + 1),
                            _ => None,
                        }
                    } else {
                        None
                    };
                    let line_end = forced_end.unwrap_or(cut);
                    let line = LineBreakResult {
                        start_idx: cursor.line_start_idx,
                        end_idx: line_end,
                        max_font_size: if absorbed {
                            cursor.line_max_fs
                        } else {
                            previous_line_max_fs
                        },
                        has_line_break: forced_end.is_some(),
                    };
                    cursor.line_start_idx = line_end;
                    cursor.lw = if absorbed { 0 } else { space_hwp };
                    // 넘어간 공백은 새 줄의 맨 앞 공백이다.
                    cursor.line_space_savings = 0;
                    cursor.line_max_fs = if absorbed { 0.0 } else { *max_font_size };
                    cursor.is_first_line = false;
                    cursor.last_break_token_idx = None;
                    cursor.word_gap_natural_hwp = None;
                    cursor.token_index += 1 + hanging_space_tokens + usize::from(forced_end.is_some());
                    cursor.emitted_any = true;
                    // The terminal separator was consumed by this row. The
                    // cursor is at paragraph end, not at a new empty line.
                    // A terminal forced break still leaves its authored empty row.
                    let at_end = absorbed
                        && forced_end.is_none()
                        && cursor.token_index == tokens.len();
                    cursor.finished = at_end;
                    return Some(FilledInterval {
                        line,
                        termination: if forced_end.is_some() {
                            FillTermination::ForcedBreak
                        } else if at_end {
                            FillTermination::ParagraphEnd
                        } else {
                            FillTermination::IntervalFull
                        },
                    });
                }
                cursor.last_break_token_idx = Some(ti);
                cursor.last_break_char_idx = *idx;
                cursor.width_at_last_break = cursor.lw;
                cursor.space_savings_at_last_break = cursor.line_space_savings;
                cursor.fs_at_last_break = cursor.line_max_fs;
                if cursor.word_gap_natural_hwp.is_none() && !leading {
                    cursor.word_gap_natural_hwp = Some(cursor.lw);
                }
                cursor.lw += space_hwp;
                cursor.line_space_savings += space_savings;
                cursor.token_index += 1;
            }
            BreakToken::Text {
                start_idx,
                end_idx,
                base_width,
                max_font_size,
                base_char_widths,
                ..
            } => {
                // [#7418] 바로 앞이 이 줄의 공백이었으면 이 토큰이 새 낱말을 시작한다.
                let new_word_natural = cursor
                    .word_gap_natural_hwp
                    .take()
                    .filter(|_| *start_idx > cursor.line_start_idx);
                if let Some(next_char_idx) = cursor.fallback_char_idx {
                    debug_assert!(*start_idx <= next_char_idx && next_char_idx <= *end_idx);
                    let mut ci = next_char_idx;
                    while ci < *end_idx {
                        let rel_idx = ci - *start_idx;
                        let char_w = base_char_widths
                            .get(rel_idx)
                            // 한 글자 토큰의 폭은 이미 같은 글리프·속성으로 측정됐다.
                            // 빈 세부 배열을 반각 추정으로 바꾸면 앞선 fit 거절을
                            // 뒤집어 넓은 기호나 보충 평면 문자를 넘치는 줄에 남긴다.
                            .copied()
                            .or_else(|| (*end_idx == *start_idx + 1).then_some(*base_width))
                            .map(to_hwp)
                            .unwrap_or_else(|| {
                                let ch = text_chars[ci];
                                let char_w_px = if is_cjk_char(ch) {
                                    cursor.line_max_fs.max(12.0)
                                } else {
                                    cursor.line_max_fs.max(12.0) * 0.5
                                };
                                to_hwp(char_w_px)
                            });
                        let current_width = eff_w(cursor.is_first_line);
                        // [hwpx-cowork] 2026-12-01 L-linebreak: 글자 단위로 가르는 긴 낱말도 줄 끝 글자는 뒤 자간을 뺀 폭으로 잰다
                        // (끈 길 — 위 `w_hwp_fit` 와 같은 규칙). 한/글 2022 재저장 probe_objects_fwthresh `가나다가나다`·`3.5%3.5%`
                        // (공백 없는 낱말, 93% −9%): 한 줄 최소 폭 = 엔진 + 72(마지막 글자 뒤 자간). 옛 추정 길은 종전 그대로.
                        let candidate_base = cursor.lw
                            + char_w
                            - if cursor.allow_metric_tolerance {
                                0
                            } else {
                                fit_test_letter_spacing_trim_hwp(letter_spacing_px, ci + 1)
                            };
                        let candidate_width = if let Some(session) = kerning.as_deref_mut() {
                            candidate_base
                                + to_hwp(
                                    session
                                        .boundary_pair_adjustment(cursor.line_start_idx, ci + 1)?,
                                )
                        } else {
                            candidate_base
                        };
                        // [hwpx-cowork] 2026-11-27: 넘침 허용 글자 — 넘친 글자가
                        // `.` `,` `?` `!` 이고 doNotAlignLastPeriod 이며 그 글자 앞 x 가 쓸 폭 안(≤)이면 넘친 채 받는다.
                        // 한/글 2022 값 probe_objects_line_kinsokuh(Hunmin) `뒤.`·`뒤,` 한 줄, line_kinsoku(HWP201X)
                        // malgun14-dot-1680 은 비트가 꺼져 둘째 줄.
                        let hangs = tabs.hang_last_period
                            && hangs_as_last_period(text_chars[ci])
                            && cursor.lw <= current_width;
                        if candidate_width > current_width && ci > cursor.line_start_idx && !hangs {
                            let result = LineBreakResult {
                                start_idx: cursor.line_start_idx,
                                end_idx: ci,
                                max_font_size: cursor.line_max_fs,
                                has_line_break: false,
                            };
                            cursor.line_start_idx = ci;
                            cursor.lw = char_w;
                            cursor.is_first_line = false;
                            cursor.fallback_char_idx = Some(ci + 1);
                            cursor.emitted_any = true;
                            return Some(FilledInterval {
                                line: result,
                                termination: FillTermination::IntervalFull,
                            });
                        }
                        cursor.lw += char_w;
                        ci += 1;
                    }
                    cursor.fallback_char_idx = None;
                    cursor.token_index += 1;
                    continue;
                }

                // [hwpx-cowork] 2026-12-01 줄 시작 2: 낱말 안 여는 괄호 앞 줄 끝(`opening_bracket_leaves_word`)은 괄호까지 이 줄에
                // 들어갈 때만 — 한/글은 낱말 경계(괄호 뒤)에서 끊고 줄 꼬리 금칙 괄호를 다음 줄로 넘기는 꼴이라, 괄호 폭이 넘치면
                // 낱말째 넘긴다. 한/글 2022 줄 기록 probe_objects_symrun2 dig-paren-h(한글 40 자 + ` 999(가나`): `999` 는 남은
                // 폭 4.1px 에 들지만 `(` 는 못 들어 `999(` 째 다음 줄, 한글 39 자(남은 17.4px)는 `(` 앞에서 끊음.
                let bracket_break_pending = korean_break_unit == 1
                    && *start_idx > cursor.line_start_idx
                    && !text_chars[*start_idx - 1].is_whitespace()
                    && opening_bracket_leaves_word(text_chars, *start_idx);
                let bracket_break_at = (cursor.lw, cursor.line_space_savings, cursor.line_max_fs);
                if !bracket_break_pending
                    && break_before_text_token(
                        text_chars,
                        *start_idx,
                        cursor.line_start_idx,
                        korean_break_unit,
                    )
                {
                    cursor.last_break_token_idx = Some(ti - 1);
                    cursor.last_break_char_idx = *start_idx;
                    cursor.width_at_last_break = cursor.lw;
                    cursor.space_savings_at_last_break = cursor.line_space_savings;
                    cursor.fs_at_last_break = cursor.line_max_fs;
                }
                if *max_font_size > cursor.line_max_fs {
                    cursor.line_max_fs = *max_font_size;
                }

                let w_hwp = to_hwp(*base_width);
                let effective_width = eff_w(cursor.is_first_line);
                // 전진폭은 유지하며 일반 자동 줄 경계 비교에서만 후보의 끝 자간을 뺀다.
                // 작성된 줄바꿈 또는 문단 끝의 압축 자간은 전진폭으로 판정한다.
                // 음수 자간을 되돌리면 이미 상자 안에 담긴 마지막 글자만 다음 줄로
                // 밀리고 작성된 줄바꿈 앞에 빈약한 추가 줄이 생긴다. 실제 전진폭
                // 초과와 일반 자동 줄바꿈의 마지막 자간 판정은 그대로 검사한다.
                // 문단 끝 공백은 마지막 가시 글자의 압축 자간 계약을 바꾸지 않는다.
                // 공백의 실제 이월·보존은 Space 분기가 결정한다. 개체가 차지한 공백과
                // 탭은 건너뛰지 않아 뒤의 실제 배치 소유를 잃지 않는다.
                let at_written_line_end = tokens[ti + 1..]
                    .iter()
                    .find(|token| {
                        !matches!(token, BreakToken::Space { inline_width, .. } if *inline_width == 0.0)
                    })
                    .is_none_or(|token| matches!(token, BreakToken::LineBreak { .. }));
                // [hwpx-cowork] 2026-12-01 L-linebreak: 작성된 줄 끝(문단 끝·강제 줄 바꿈)의 음수 자간 예외는 옛 추정 길
                //
                // 다른 줄 끝처럼 뒤 자간을 뺀 폭(`trimmed` — 음수 자간이면 넓어짐)으로 잰다. 한/글 2022 재저장 문턱 시험지
                // probe_objects_fwthresh(KoPubWorld돋움체 Light 10pt 93% −9%, 칸 글 하나 — `3.5% 가나다`·`가나다가나다`·`3.5%3.5%`·
                // `가 가 가 가`, 줄 폭 4HU 씩): 한 줄에 드는 가장 좁은 폭이 네 글 모두 엔진 + 72(= 마지막 글자 뒤 자간), 대조군(100%·0)은
                // 같음. probe_objects_fontwidth 칸 7사례(마지막 낱말을 한/글은 다음 줄로)도 이 갈래.
                let w_hwp_fit = if at_written_line_end
                    && cursor.allow_metric_tolerance
                    && fit_test_letter_spacing_trim_hwp(letter_spacing_px, *end_idx) < 0
                    && cursor.lw + w_hwp
                        <= effective_width + line_break_tolerance_hwp(effective_width)
                {
                    FitWidthHwp(w_hwp)
                } else {
                    FitWidthHwp::trimmed(w_hwp, letter_spacing_px, *end_idx)
                };
                let pair_adjustment_hwp = if let Some(session) = kerning.as_deref_mut() {
                    to_hwp(session.boundary_pair_adjustment(cursor.line_start_idx, *end_idx)?)
                } else {
                    0
                };
                let token_fits = fits_physical_line(
                    cursor.lw,
                    w_hwp_fit.with_pair_adjustment(pair_adjustment_hwp),
                    cursor.line_space_savings,
                    effective_width,
                    new_word_natural,
                );
                if bracket_break_pending && token_fits {
                    cursor.last_break_token_idx = Some(ti - 1);
                    cursor.last_break_char_idx = *start_idx;
                    cursor.width_at_last_break = bracket_break_at.0;
                    cursor.space_savings_at_last_break = bracket_break_at.1;
                    cursor.fs_at_last_break = bracket_break_at.2;
                }

                // 단일 문자 CJK/한글 토큰의 줄바꿈 가능 지점 처리
                // 이 글자를 포함한 후 break point 갱신 (end_idx 사용)
                // → 초과 시 이 글자까지 L0에 포함하고 다음 토큰부터 다음 줄
                //
                // **One predicate governs.** This used to ask its own question —
                // the condensed width against the box, without
                // `condense_pull_allowed` — so a glyph the fit test refused could
                // still be registered as a legal line end, and the emitted row
                // runs to the registered point, which put the refused glyph on
                // the line anyway. Measured on `76076_regulatory_analysis` p81
                // (`직접비용 근거설명`, box 36572 HWPUNIT): the fit test refuses
                // at pen 35566 + 1400 = 36966 > 36572, while the recorder
                // admitted the same glyph on 36966 − 980 = 35708 ≤ 36587. Sharing
                // `text_token_fits_line_hwp` makes all six rows of that cell
                // character-identical to the HWP 2024 PDF.
                let tail_all_line_start_forbidden = text_chars[*start_idx + 1..*end_idx]
                    .iter()
                    .all(|c| is_line_start_forbidden(*c));
                if tail_all_line_start_forbidden && *start_idx > cursor.line_start_idx && token_fits
                {
                    // 글자 모드의 후행 금칙 흡수분도 같은 "줄 끝 자리"로 본다.
                    //
                    // 한컴은 줄 끝 금칙 문자를 상자 밖에 매달지 않고 **그 줄 안에** 넣는다
                    // (실측: 정렬줄 중 금칙으로 끝나는 21줄 전부가 상자 안, 줄머리 금칙 0건).
                    // 종전 `== 1` 가드는 흡수가 만든 2글자 묶음(`력·`)을 폭 판정에 통과하고도
                    // 줄 끝 후보에서 배제해, 줄이 묶음 **앞** 한 글자로 되감겼다 — 원본이
                    // `…상호 협력·` 로 끝내는 자리에서 우리는 `…상호 협` 으로 끝나 두 글자를 잃었다.
                    // 1글자 토큰은 아래 슬라이스가 비어 `all()` 이 참이라 종전 동작 그대로다.
                    let allow_break = char_mode_allows_break_after(
                        text_chars,
                        *start_idx,
                        *end_idx,
                        korean_break_unit,
                        tabs.latin_word_mode,
                    );
                    if allow_break {
                        cursor.last_break_token_idx = Some(ti);
                        cursor.last_break_char_idx = *end_idx; // 이 글자 다음 (이 글자 포함)
                        cursor.width_at_last_break = cursor.lw + w_hwp; // 이 글자 폭 포함
                        cursor.space_savings_at_last_break = cursor.line_space_savings;
                        cursor.fs_at_last_break = cursor.line_max_fs;
                    }
                }
                if !token_fits {
                    // [hwpx-cowork] 2026-12-01 줄 시작 3: 한/글 2022 의 넘친 줄 끝 자리(`hangul_overflow_break`)를
                    // 한글 글자 단위 ∧ 영문 낱말 단위 문단에서 이 엔진의 등록된 줄 끝 자리보다 먼저 쓴다. 넘친 글자 = 이 토큰에서 처음으로
                    // 줄에 안 드는 글자(같은 들어감 판정). 한/글은 넘친 글자의 '낱말'(라틴 글자 — `…`·한글은 아님) 머리에서 금칙을 두 번까지
                    // 글자 단위로 되감아 낱말 안에서도 끊는다(`:…}],`·`=[…])`+백틱). 근거·실측은 `hangul_overflow_break` 주석. 커닝 세션·꼬리
                    // 마침표 넘침(Hunmin 호환)은 이 셈 밖 — 종전 그대로.
                    // [hwpx-cowork] 2026-12-18 영문 글자 단위(HWPX breakLatinWord BREAK_WORD) 문단도 같은 한/글 규칙으로 끊는다 — 낱말 머리
                    // 찾기는 그 문단의 낱말 단위 쪽만(`HangulWordUnits`): 영문은 넘친 글자 자리, 한글 어절이면 한글 낱말 머리. 종전에는 영문 글자를
                    // 낱글자 토큰으로 나누고도 그 사이를 줄 끝 자리로 올리지 않아, 영문·숫자 덩이째 또는 앞 기호 뒤에서 끊었다(한/글 2022 재저장
                    // 줄 — 시험지 breakmodes 10문단·numbreak 10문단, 기관 서식 결과 23 `6,0|00억`: 엔진 `6,|000억`). 앞에 줄 끝 자리가 없어도
                    // 넘친 글자 자리로 끊는다(낱글자 토큰이라 줄 끝 자리가 등록되지 않았을 수 있다).
                    let hangul_words = if korean_break_unit == 1
                        && tabs.latin_word_mode
                        && cursor.last_break_token_idx.is_some()
                    {
                        Some(HangulWordUnits { latin: true, hangul: false })
                    } else if tabs.latin_char_mode {
                        Some(HangulWordUnits { latin: false, hangul: korean_break_unit == 0 })
                    } else {
                        None
                    };
                    // 한/글 셈은 글자 자리만 본다 — 영문 글자 단위 문단은 줄 첫머리에서 시작한 긴 토큰(한글 어절 + 붙은 기호 `가…가~가나다`)이
                    // 넘쳐도 같은 셈이다(시험지 breakmodes B/B tilde·pct: 한/글 `…가~|가나다`·`…가|가~12`, 엔진 종전 `…~가|나다`·`…가가|~12`).
                    if (*start_idx > cursor.line_start_idx || tabs.latin_char_mode)
                        && hangul_words.is_some()
                        && !tabs.hang_last_period
                        && kerning.is_none()
                    {
                        let n = *end_idx - *start_idx;
                        let widths: Option<Vec<f64>> = if base_char_widths.len() == n {
                            Some(base_char_widths.to_vec())
                        } else if n == 1 {
                            Some(vec![*base_width])
                        } else {
                            None
                        };
                        let overflow = widths.and_then(|ws| {
                            let mut acc = 0.0f64;
                            ws.iter().enumerate().find_map(|(k, w)| {
                                acc += *w;
                                let ci = *start_idx + k;
                                (!fits_physical_line(
                                    cursor.lw,
                                    FitWidthHwp::trimmed(to_hwp(acc), letter_spacing_px, ci + 1),
                                    cursor.line_space_savings,
                                    effective_width,
                                    new_word_natural,
                                ))
                                .then_some(ci)
                            })
                        });
                        let skip_spaces = |mut i: usize| {
                            while i < text_chars.len() && text_chars[i] == ' ' {
                                i += 1;
                            }
                            i
                        };
                        if let Some(hangul_break) = overflow
                            .and_then(|o| hangul_overflow_break(text_chars, o, cursor.line_start_idx, hangul_words?))
                        {
                            let next_start = skip_spaces(hangul_break);
                            if next_start != skip_spaces(cursor.last_break_char_idx)
                                && next_start > cursor.line_start_idx
                                && next_start <= *end_idx
                            {
                                if let Some(restart) = tokens[..=ti].iter().rposition(|token| match token {
                                    BreakToken::Text { start_idx: s, end_idx: e, .. } => *s <= next_start && next_start < *e,
                                    BreakToken::DiscretionaryHyphen { idx, .. }
                                    | BreakToken::Space { idx, .. }
                                    | BreakToken::Tab { idx, .. }
                                    | BreakToken::LineBreak { idx } => *idx == next_start,
                                }) {
                                    let result = LineBreakResult {
                                        start_idx: cursor.line_start_idx,
                                        end_idx: next_start,
                                        max_font_size: cursor.line_max_fs,
                                        has_line_break: false,
                                    };
                                    let (restart_start, restart_fs) = match &tokens[restart] {
                                        BreakToken::Text { start_idx: s, max_font_size: fs, .. } => (*s, *fs),
                                        _ => (next_start, cursor.line_max_fs),
                                    };
                                    cursor.line_start_idx = next_start;
                                    cursor.lw = 0;
                                    cursor.line_space_savings = 0;
                                    cursor.line_max_fs = restart_fs;
                                    cursor.is_first_line = false;
                                    cursor.last_break_token_idx = None;
                                    cursor.word_gap_natural_hwp = None;
                                    cursor.token_index = restart;
                                    cursor.fallback_char_idx = (restart_start < next_start).then_some(next_start);
                                    cursor.emitted_any = true;
                                    return Some(FilledInterval {
                                        line: result,
                                        termination: FillTermination::IntervalFull,
                                    });
                                }
                            }
                        }
                    }
                    if *start_idx > cursor.line_start_idx {
                        if let Some(break_token_idx) = cursor.last_break_token_idx {
                            let result = LineBreakResult {
                                start_idx: cursor.line_start_idx,
                                end_idx: cursor.last_break_char_idx,
                                max_font_size: cursor.fs_at_last_break,
                                has_line_break: false,
                            };
                            let mut next_start = cursor.last_break_char_idx;
                            while next_start < text_chars.len() && text_chars[next_start] == ' ' {
                                next_start += 1;
                            }
                            cursor.line_start_idx = next_start;
                            cursor.lw = recalc_width_hwp(tokens, ti, next_start);
                            cursor.line_space_savings = recalc_space_savings_hwp(
                                tokens,
                                ti,
                                next_start,
                                condense_min_space,
                            );
                            cursor.line_max_fs = *max_font_size;
                            cursor.is_first_line = false;
                            cursor.last_break_token_idx = None;

                            // 현재 단일 CJK/한글 토큰 자체가 break point였던 기존 경로는
                            // 이미 위 결과에 포함됐으므로 동작을 바꾸지 않는다.
                            if break_token_idx == ti {
                                cursor.lw += w_hwp;
                                cursor.token_index += 1;
                                cursor.emitted_any = true;
                                return Some(FilledInterval {
                                    line: result,
                                    termination: FillTermination::IntervalFull,
                                });
                            }

                            // [#3822] 이전 break 뒤로 옮긴 현재 토큰이 새 줄에도
                            // 들어가는지 다시 확인한다. 종전에는 토큰 전체 폭을 무조건
                            // 더하고 continue하여, 긴 영문·숫자 토큰의 글자 단위 fallback을
                            // 건너뛰었다.
                            // [#5678] 주 판정과 같은 피연산자(`w_hwp_fit`)를 쓴다. 종전에는
                            // 이 자리만 `w_hwp` 를 넘겨, 같은 토큰이 한 반복 안에서 두 방식으로
                            // 측정됐다 — 자간이 0 이 아닌 문단에서만 갈리므로 어떤 테스트도
                            // 이 차이를 잡지 못했다. 펜은 여기서도 전체 폭을 그대로 전진한다.
                            if fits_physical_line(
                                cursor.lw,
                                w_hwp_fit.with_pair_adjustment(
                                    if let Some(session) = kerning.as_deref_mut() {
                                        to_hwp(session.boundary_pair_adjustment(
                                            cursor.line_start_idx,
                                            *end_idx,
                                        )?)
                                    } else {
                                        0
                                    },
                                ),
                                cursor.line_space_savings,
                                eff_w(false),
                                new_word_natural_before_hwp(tokens, ti, cursor.line_start_idx),
                            ) {
                                cursor.lw += w_hwp;
                                cursor.token_index += 1;
                                cursor.emitted_any = true;
                                return Some(FilledInterval {
                                    line: result,
                                    termination: FillTermination::IntervalFull,
                                });
                            }

                            cursor.line_space_savings = 0;
                            cursor.last_break_token_idx = None;
                            cursor.fallback_char_idx = Some(*start_idx);
                            cursor.emitted_any = true;
                            return Some(FilledInterval {
                                line: result,
                                termination: FillTermination::IntervalFull,
                            });
                        }
                    }

                    // [hwpx-cowork] 2026-12-01 K9e 낱말 덩이: 줄 머리 금칙 기호로 시작하는 낱말 덩이에 끌려 이 줄을 시작한 한글(`char_mode_allows_break_after`
                    // 한글 갈래가 그 한글 뒤를 막음)이 있고 그 덩이가 한 줄보다 길면(이 줄에 앞 줄 끝 자리가 없이 넘침), 한/글은 금칙을 풀어 그 한글
                    // 하나만 이 줄에 두고 덩이는 다음 줄에서 시작해 줄 폭에서 자른다. 한/글 2022 재저장 줄 probe_objects_wordpunct wp-long-close·
                    // probe_objects_wordpunct2 wq-long-close·wq-long-dot·wq-long-mid(한글 + `)`·`)·`+백틱·`·`+백틱 + 약 100글자 덩이): 그 한글만 한 줄,
                    // 다음 줄이 `)`·`·` 로 시작. 사용자 문서 mwn9gwlfa6a7f9 구역 0 문단 72 같은 자리(한/글 줄 [75,76)).
                    if *start_idx > cursor.line_start_idx
                        && overlong_word_releases_hangul(
                            text_chars,
                            cursor.line_start_idx,
                            *start_idx,
                            korean_break_unit,
                            tabs.latin_word_mode,
                        )
                    {
                        if let Some(hangul_token) = tokens[..ti].iter().rposition(|token| {
                            matches!(token, BreakToken::Text { start_idx: s, end_idx: e, .. }
                                if *s <= cursor.line_start_idx && cursor.line_start_idx < *e)
                        }) {
                            let release_idx = cursor.line_start_idx + 1;
                            let result = LineBreakResult {
                                start_idx: cursor.line_start_idx,
                                end_idx: release_idx,
                                max_font_size: cursor.line_max_fs,
                                has_line_break: false,
                            };
                            cursor.line_start_idx = release_idx;
                            cursor.lw = 0;
                            cursor.line_space_savings = 0;
                            cursor.is_first_line = false;
                            cursor.last_break_token_idx = None;
                            cursor.token_index = hangul_token;
                            cursor.fallback_char_idx = Some(release_idx);
                            cursor.emitted_any = true;
                            return Some(FilledInterval {
                                line: result,
                                termination: FillTermination::IntervalFull,
                            });
                        }
                    }
                    // 토큰에 저장된 개별 글자 폭을 HWPUNIT로 변환
                    cursor.line_space_savings = 0;
                    cursor.last_break_token_idx = None;
                    cursor.fallback_char_idx = Some(*start_idx);
                    continue;
                }

                cursor.lw += w_hwp;
                cursor.token_index += 1;
            }
        }
    }
}

/// Frozen scalar implementation used only to prove cursor equivalence.
#[cfg(test)]
pub(super) fn fill_lines_before_cursor(
    tokens: &[BreakToken],
    text_chars: &[char],
    available_width_px: f64,
    indent_px: f64,
    default_tab_width: f64,
    korean_break_unit: u8,
    condense_min_space: u8,
    initial_start_idx: usize,
    initial_is_first_line: bool,
) -> Vec<LineBreakResult> {
    if tokens.is_empty() {
        return vec![LineBreakResult {
            start_idx: initial_start_idx,
            end_idx: initial_start_idx,
            max_font_size: 0.0,
            has_line_break: false,
        }];
    }

    let tab_w_hwp = to_hwp(if default_tab_width > 0.0 {
        default_tab_width
    } else {
        48.0
    });
    let tab_w_px = if default_tab_width > 0.0 {
        default_tab_width
    } else {
        48.0
    };
    let mut results = Vec::new();
    let mut line_start_idx = initial_start_idx;
    let mut lw = 0i32; // HWPUNIT 정수 누적
    let mut line_space_savings = 0i32;
    let mut line_max_fs = 0.0f64;
    let mut is_first_line = initial_is_first_line;

    let mut last_break_token_idx: Option<usize> = None;
    let mut last_break_char_idx: usize = 0;
    let mut width_at_last_break = 0i32;
    let mut space_savings_at_last_break = 0i32;
    let mut fs_at_last_break = 0.0f64;

    let eff_w = |first: bool| -> i32 {
        if indent_px > 0.0 {
            if first {
                to_hwp((available_width_px - indent_px).max(1.0))
            } else {
                to_hwp(available_width_px)
            }
        } else if indent_px < 0.0 {
            if first {
                to_hwp(available_width_px)
            } else {
                to_hwp((available_width_px + indent_px).max(1.0))
            }
        } else {
            to_hwp(available_width_px)
        }
    };

    for (ti, token) in tokens.iter().enumerate() {
        match token {
            BreakToken::DiscretionaryHyphen {
                idx,
                width,
                max_font_size,
            } => {
                line_max_fs = line_max_fs.max(*max_font_size);
                if *idx > line_start_idx
                    && lw + to_hwp(*width) - line_space_savings <= eff_w(is_first_line)
                {
                    last_break_token_idx = Some(ti);
                    last_break_char_idx = *idx + 1;
                    width_at_last_break = lw;
                    space_savings_at_last_break = line_space_savings;
                    fs_at_last_break = line_max_fs;
                }
            }
            BreakToken::LineBreak { idx } => {
                results.push(LineBreakResult {
                    start_idx: line_start_idx,
                    end_idx: *idx + 1,
                    max_font_size: line_max_fs,
                    has_line_break: true,
                });
                line_start_idx = *idx + 1;
                lw = 0;
                line_space_savings = 0;
                line_max_fs = 0.0;
                is_first_line = false;
                last_break_token_idx = None;
            }
            BreakToken::Tab {
                idx, max_font_size, ..
            } => {
                // 탭 계산은 px로 수행 후 HWPUNIT 변환 (정밀도 유지)
                let lw_px = lw as f64 / 75.0;
                let next_tab_px = ((lw_px / tab_w_px).floor() + 1.0) * tab_w_px;
                let next_tab_hwp = to_hwp(next_tab_px);
                if *max_font_size > line_max_fs {
                    line_max_fs = *max_font_size;
                }

                if next_tab_hwp > eff_w(is_first_line) && line_start_idx < *idx {
                    if let Some(_) = last_break_token_idx {
                        results.push(LineBreakResult {
                            start_idx: line_start_idx,
                            end_idx: last_break_char_idx,
                            max_font_size: fs_at_last_break,
                            has_line_break: false,
                        });
                        line_start_idx = last_break_char_idx;
                        lw = lw - width_at_last_break;
                        line_space_savings -= space_savings_at_last_break;
                    } else {
                        results.push(LineBreakResult {
                            start_idx: line_start_idx,
                            end_idx: *idx,
                            max_font_size: line_max_fs,
                            has_line_break: false,
                        });
                        line_start_idx = *idx;
                        lw = 0;
                        line_space_savings = 0;
                        line_max_fs = *max_font_size;
                    }
                    is_first_line = false;
                    last_break_token_idx = None;
                    let lw_px2 = lw as f64 / 75.0;
                    let next_tab2 = ((lw_px2 / tab_w_px).floor() + 1.0) * tab_w_px;
                    lw = to_hwp(next_tab2);
                } else {
                    // [hwpx-cowork] 2026-12-01 위 fill_one_interval 과 같게 — 탭 뒤가 끊는 자리.
                    last_break_token_idx = Some(ti);
                    last_break_char_idx = *idx + 1;
                    width_at_last_break = next_tab_hwp;
                    space_savings_at_last_break = line_space_savings;
                    fs_at_last_break = line_max_fs;
                    lw = next_tab_hwp;
                }
            }
            BreakToken::Space {
                idx,
                width,
                condense_base,
                max_font_size,
                ..
            } => {
                if *max_font_size > line_max_fs {
                    line_max_fs = *max_font_size;
                }
                last_break_token_idx = Some(ti);
                last_break_char_idx = *idx;
                width_at_last_break = lw;
                space_savings_at_last_break = line_space_savings;
                fs_at_last_break = line_max_fs;
                let space_hwp = to_hwp(*width);
                lw += space_hwp;
                if !space_is_line_leading(text_chars, line_start_idx, *idx) {
                    line_space_savings +=
                        condense_space_savings_hwp(to_hwp(*condense_base), condense_min_space);
                }
            }
            BreakToken::Text {
                start_idx,
                end_idx,
                width,
                max_font_size,
                ref char_widths,
                ..
            } => {
                // 위 `fill_one_interval` 과 같은 계약 — 낱말 안 여는 괄호 앞 줄 끝은 괄호까지 들어갈 때만.
                let bracket_break_pending = korean_break_unit == 1
                    && *start_idx > line_start_idx
                    && !text_chars[*start_idx - 1].is_whitespace()
                    && opening_bracket_leaves_word(text_chars, *start_idx);
                let bracket_break_at = (lw, line_space_savings, line_max_fs);
                if !bracket_break_pending
                    && break_before_text_token(
                        text_chars,
                        *start_idx,
                        line_start_idx,
                        korean_break_unit,
                    )
                {
                    last_break_token_idx = Some(ti - 1);
                    last_break_char_idx = *start_idx;
                    width_at_last_break = lw;
                    space_savings_at_last_break = line_space_savings;
                    fs_at_last_break = line_max_fs;
                }
                if *max_font_size > line_max_fs {
                    line_max_fs = *max_font_size;
                }

                let w_hwp = to_hwp(*width);

                // 단일 문자 CJK/한글 토큰의 줄바꿈 가능 지점 처리
                // 이 글자를 포함한 후 break point 갱신 (end_idx 사용)
                // → 초과 시 이 글자까지 L0에 포함하고 다음 토큰부터 다음 줄
                let effective_width = eff_w(is_first_line);
                let new_word_natural = new_word_natural_before_hwp(tokens, ti, line_start_idx);
                let token_fits = text_token_fits_line_hwp(
                    lw,
                    FitWidthHwp(w_hwp),
                    line_space_savings,
                    effective_width,
                    new_word_natural,
                );
                if bracket_break_pending && token_fits {
                    last_break_token_idx = Some(ti - 1);
                    last_break_char_idx = *start_idx;
                    width_at_last_break = bracket_break_at.0;
                    space_savings_at_last_break = bracket_break_at.1;
                    fs_at_last_break = bracket_break_at.2;
                }
                // Same single predicate as the live fill — see the note there.
                let tail_all_line_start_forbidden = text_chars[*start_idx + 1..*end_idx]
                    .iter()
                    .all(|c| is_line_start_forbidden(*c));
                // 위 `fill_one_interval` 과 같은 계약(흡수 묶음도 줄 끝 후보).
                if tail_all_line_start_forbidden && *start_idx > line_start_idx && token_fits {
                    let allow_break = char_mode_allows_break_after(
                        text_chars,
                        *start_idx,
                        *end_idx,
                        korean_break_unit,
                        true,
                    );
                    if allow_break {
                        last_break_token_idx = Some(ti);
                        last_break_char_idx = *end_idx; // 이 글자 다음 (이 글자 포함)
                        width_at_last_break = lw + w_hwp; // 이 글자 폭 포함
                        space_savings_at_last_break = line_space_savings;
                        fs_at_last_break = line_max_fs;
                    }
                }
                if !text_token_fits_line_hwp(
                    lw,
                    FitWidthHwp(w_hwp),
                    line_space_savings,
                    effective_width,
                    new_word_natural,
                ) {
                    if *start_idx > line_start_idx {
                        if let Some(break_token_idx) = last_break_token_idx {
                            results.push(LineBreakResult {
                                start_idx: line_start_idx,
                                end_idx: last_break_char_idx,
                                max_font_size: fs_at_last_break,
                                has_line_break: false,
                            });
                            let mut next_start = last_break_char_idx;
                            while next_start < text_chars.len() && text_chars[next_start] == ' ' {
                                next_start += 1;
                            }
                            line_start_idx = next_start;
                            lw = recalc_width_hwp(tokens, ti, next_start);
                            line_space_savings = recalc_space_savings_hwp(
                                tokens,
                                ti,
                                next_start,
                                condense_min_space,
                            );
                            line_max_fs = *max_font_size;
                            is_first_line = false;
                            last_break_token_idx = None;

                            // 현재 단일 CJK/한글 토큰 자체가 break point였던 기존 경로는
                            // 이미 위 결과에 포함됐으므로 동작을 바꾸지 않는다.
                            if break_token_idx == ti {
                                lw += w_hwp;
                                continue;
                            }

                            // [#3822] 이전 break 뒤로 옮긴 현재 토큰이 새 줄에도
                            // 들어가는지 다시 확인한다. 종전에는 토큰 전체 폭을 무조건
                            // 더하고 continue하여, 긴 영문·숫자 토큰의 글자 단위 fallback을
                            // 건너뛰었다.
                            if text_token_fits_line_hwp(
                                lw,
                                FitWidthHwp(w_hwp),
                                line_space_savings,
                                eff_w(false),
                                new_word_natural_before_hwp(tokens, ti, line_start_idx),
                            ) {
                                lw += w_hwp;
                                continue;
                            }
                        }
                    }
                    // 토큰에 저장된 개별 글자 폭을 HWPUNIT로 변환
                    let cw_hwp: Vec<i32> = char_widths.iter().map(|w| to_hwp(*w)).collect();
                    let (results_part, remaining_w, remaining_fs) = char_level_break_hwp(
                        text_chars,
                        *start_idx,
                        *end_idx,
                        &mut line_start_idx,
                        lw,
                        line_max_fs,
                        eff_w(is_first_line),
                        eff_w(false),
                        is_first_line,
                        &cw_hwp,
                    );
                    for r in results_part {
                        results.push(r);
                        is_first_line = false;
                    }
                    lw = remaining_w;
                    line_space_savings = 0;
                    line_max_fs = remaining_fs;
                    last_break_token_idx = None;
                    continue;
                } else {
                    lw += w_hwp;
                }
            }
        }
    }

    let last_end = tokens
        .last()
        .map(|t| match t {
            BreakToken::Text { end_idx, .. } => *end_idx,
            BreakToken::DiscretionaryHyphen { idx, .. }
            | BreakToken::Space { idx, .. }
            | BreakToken::Tab { idx, .. }
            | BreakToken::LineBreak { idx } => *idx + 1,
        })
        .unwrap_or(text_chars.len());

    if line_start_idx <= last_end {
        results.push(LineBreakResult {
            start_idx: line_start_idx,
            end_idx: last_end,
            max_font_size: line_max_fs,
            has_line_break: false,
        });
    }

    if results.is_empty() {
        results.push(LineBreakResult {
            start_idx: initial_start_idx,
            end_idx: text_chars.len(),
            max_font_size: 0.0,
            has_line_break: false,
        });
    }

    results
}

/// 줄 바꿈 지점 이후 토큰의 누적 폭 재계산 (HWPUNIT)
pub(super) fn recalc_width_hwp(tokens: &[BreakToken], current_token_idx: usize, new_line_start: usize) -> i32 {
    let mut w = 0i32;
    for t in &tokens[..current_token_idx] {
        match t {
            BreakToken::Text {
                start_idx,
                base_width,
                ..
            } if *start_idx >= new_line_start => {
                w += to_hwp(*base_width);
            }
            BreakToken::Space { idx, width, .. } if *idx >= new_line_start => {
                w += to_hwp(*width);
            }
            _ => {}
        }
    }
    w
}

/// 줄 바꿈 지점 이후 공백 압축 가능 폭 재계산 (HWPUNIT)
pub(super) fn recalc_space_savings_hwp(
    tokens: &[BreakToken],
    current_token_idx: usize,
    new_line_start: usize,
    condense_min_space: u8,
) -> i32 {
    let mut w = 0i32;
    // [#7418] 줄 맨 앞 공백(첫 글자 토큰 앞)은 줄지 않는다.
    let mut line_has_text = false;
    for t in &tokens[..current_token_idx] {
        match t {
            BreakToken::Space {
                idx, condense_base, ..
            } if *idx >= new_line_start && line_has_text => {
                w += condense_space_savings_hwp(to_hwp(*condense_base), condense_min_space);
            }
            BreakToken::Text { start_idx, .. } if *start_idx >= new_line_start => {
                line_has_text = true;
            }
            _ => {}
        }
    }
    w
}

///
pub(super) fn hangs_as_last_period(ch: char) -> bool {
    matches!(ch, '.' | ',' | '?' | '!')
}

/// 긴 단어 폴백: 글자 단위 분할 (HWPUNIT)
/// char_widths_hwp: 토큰 내 각 글자의 HWPUNIT 폭 (None이면 휴리스틱)
#[cfg(test)]
pub(super) fn char_level_break_hwp(
    text_chars: &[char],
    token_start: usize,
    token_end: usize,
    line_start_idx: &mut usize,
    mut lw: i32,
    line_max_fs: f64,
    first_line_w: i32,
    normal_w: i32,
    mut is_first_line: bool,
    char_widths_hwp: &[i32], // 토큰 내 글자별 HWPUNIT 폭
) -> (Vec<LineBreakResult>, i32, f64) {
    let mut results = Vec::new();
    let mut current_w = if is_first_line {
        first_line_w
    } else {
        normal_w
    };

    for ci in token_start..token_end {
        let rel_idx = ci - token_start;
        let char_w = if rel_idx < char_widths_hwp.len() {
            char_widths_hwp[rel_idx]
        } else {
            let ch = text_chars[ci];
            let char_w_px = if is_cjk_char(ch) {
                line_max_fs.max(12.0)
            } else {
                line_max_fs.max(12.0) * 0.5
            };
            to_hwp(char_w_px)
        };

        if lw + char_w > current_w && ci > *line_start_idx {
            results.push(LineBreakResult {
                start_idx: *line_start_idx,
                end_idx: ci,
                max_font_size: line_max_fs,
                has_line_break: false,
            });
            *line_start_idx = ci;
            lw = char_w;
            is_first_line = false;
            current_w = normal_w;
        } else {
            lw += char_w;
        }
    }

    (results, lw, line_max_fs)
}
