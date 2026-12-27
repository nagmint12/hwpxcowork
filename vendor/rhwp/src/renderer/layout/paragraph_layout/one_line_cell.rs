//! [hwpx-cowork] 2026-12-25 새 표 길의 '한 줄로 입력'(SQUEEZE·KEEP) 칸에서 넘친 줄을 줄 폭에 맞추는 식.
//!
//! 양쪽 정렬의 넘친 줄과 같은 규칙이다([`super::justification_spacing::compress`]): 빈칸을 가장 좁은 빈칸 폭의 20% 까지 똑같이 줄이고, 남은 넘침을 글자 **사이**에 고르게
//! 나눈다(겹쳐도 된다). **글자 사이가 하나도 없으면**(빈칸 + 글자 하나, 그림과 빈칸뿐) 넘침을 모두 빈칸이 나눠 진다 — 20% 한도가 없고 빈칸 폭이 음수여도 된다.
//! 줄이 글자로 끝나면 그 글자 뒤는 줄이지 않고 자간도 빼서 오른끝이 줄 오른끝에 닿는다. 다른 것으로 끝나면 마지막 글자 뒤도 줄인다. 줄 끝 빈칸은 세지 않는다.
//! 개체·탭·묶음 빈칸·고정폭 빈칸·각주 번호·자동 번호·글자 겹침은 줄이기 전의 폭을 지킨다. 전각 빈칸은 빈칸이다. 묶음·고정폭 빈칸은 조판 부호로 든 것만이다 — 글에 글자로 든
//! U+00A0·U+2007 은 여느 글자라 글자 사이로 함께 준다(한/글 2022 시험지 `z4_nb`·`z5_nb`: U+00A0 스물넷 + 글자 하나 + 그림이면 글자가 그림 바로 앞에 보인다).
//! 강제 줄바꿈으로 갈린 문단은 줄마다 따로 셈하고, 줄어든 줄은 문단 정렬을 타지 않는다.
//!
//! 근거: 한/글 2022 기록의 글자처럼 그림 x(시험지 `u1_squeeze`·`u9_tight`·`u12_blanks`·`u13_wide`·`u14_ends`, 11pt 자간 −3: 한글 996 · 빈칸 532 · 전각 빈칸 964,
//! 줄 폭 8,980). `앞 글[그림 3,000]가나다라 마바사아 …`(글자 30·빈칸 8) = 532: 넘침 28,187 − 빈칸 8×106 = 27,339 를 29 사이에 943 → 2×53 + 426.
//! `가 나 다 라 [그림]마` = 4,952: 넘침 1,159 − 424 = 735 를 4 사이에 184 → 4×812 + 4×426. `가나다라마바사아[그림]자차카타파하` = 3,048: 615 → 8×381.
//! 글이 개체로 끝나면 마지막 글자 뒤도 줄인다(`end-pic` 6,006 = 28×108 + 7×426). 탭은 `가나<탭 → 4,000>다라 …` 에서 2,008 그대로다. 글은 들고 끝 빈칸만 넘친 줄은 안 줄인다.
//! 묶음·고정폭 빈칸은 줄이지도 겹치지도 않는다(`가<묶음>나<묶음>다[그림]…` 1,189 · 고정폭 675 — 빈칸처럼 줄이면 1,154).
//! 글자 사이가 없는 줄: `[3,000]␣(20pt 1,000)[3,000]␣(532)[3,000]␣(30pt 1,500)[1,000]` 의 그림 x 2,650 · 4,832 · 7,982 = 빈칸마다 똑같이 1,350, `␣␣[12,000]` 의 그림
//! −3,020, `␣<탭>␣[3,000]␣␣[3,500]` 은 탭 2,468 을 지키고 빈칸 넷이 779 씩.
use super::*;

/// 줄어든 줄의 간격.
pub(super) struct Tight {
    /// 글자 하나가 더 받는 폭(음수 px)과, 빈칸이 그 위에 더 받아 제 몫만 줄게 하는 폭.
    pub letter: f64,
    pub word: f64,
    /// 줄 안 탭마다 '왼쪽, 폭 얼마' 로 굳힌 값.
    pub tabs: Vec<[u16; 7]>,
    /// 간격을 달리 받는 조각을 떼어 낸 줄과 그 조각들의 갈래.
    pub line: ComposedLine,
    parts: Vec<Part>,
}

impl Tight {
    pub fn is_wide_blank(&self, run: usize) -> bool {
        self.parts.get(run) == Some(&Part::WideBlank)
    }
    /// 런마다 제 폭을 지키는가.
    pub fn fixed_runs(&self) -> Vec<bool> {
        self.parts.iter().map(|part| *part == Part::Fixed).collect()
    }
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Part {
    /// 글자와 여느 빈칸.
    Text,
    /// 전각 빈칸 — 빈칸 몫만큼 준다.
    WideBlank,
    /// 제 폭을 지키는 것.
    Fixed,
}

fn blank(c: char) -> bool {
    matches!(c, ' ' | '\u{3000}')
}

/// `at` = 문단 글에서의 글자 번호.
fn part_of(para: Option<&Paragraph>, c: char, at: usize) -> Part {
    match c {
        '\u{3000}' => Part::WideBlank,
        // 묶음 빈칸과 고정폭 빈칸. 글자로 적힌 것은 여느 글자다.
        '\u{A0}' if para.is_none_or(|p| p.nb_space_is_control_at(at)) => Part::Fixed,
        '\u{2007}' if para.is_none_or(|p| p.literal_figure_spaces.binary_search(&at).is_err()) => Part::Fixed,
        _ => Part::Text,
    }
}

/// 글자 겹침, 본문 글자가 아닌 부호가 낸 글, 부호 한 칸에 보이는 번호·필드 값. 한/글은 이것을 개체처럼 한 덩이로 잰다(`u14_ends` 의 `an0`·`cx1`, `u15_guide` 의 `an2`).
fn whole(run: &ComposedTextRun) -> bool {
    let mut source = run.text.chars();
    let sign = run.display_text.is_some() && source.next().is_some_and(|c| c.is_control() || matches!(c, ' ' | '\u{FFFC}')) && source.next().is_none();
    run.char_overlap.is_some() || run.inserted_control_text || sign
}

/// 이 런이 본문에서 차지하는 글자 자리 수 — 개체 자리와 같은 자(`estimate_line_run_widths`)로 센다.
fn source_slots(run: &ComposedTextRun) -> usize {
    match &run.char_overlap {
        _ if run.inserted_control_text => 0,
        Some(_) => crate::renderer::composer::char_overlap_advance_units(&run.text.chars().collect::<Vec<_>>()),
        None => run.text.chars().count(),
    }
}

/// 줄 끝 빈칸이 시작하는 글자 자리(`end`)로도 가른 줄과 조각마다의 갈래.
fn split(para: Option<&Paragraph>, line: &ComposedLine, end: usize) -> (ComposedLine, Vec<Part>) {
    let (mut made, mut parts) = (line.clone(), Vec::new());
    made.runs.clear();
    let mut at = line.char_start;
    for run in &line.runs {
        let own = source_slots(run);
        if whole(run) || run.display_text.is_some() || run.text.is_empty() {
            made.runs.push(run.clone());
            parts.push(if whole(run) { Part::Fixed } else { Part::Text });
            at += own;
            continue;
        }
        let part = |(index, c): (usize, char)| if at + index >= end && blank(c) { Part::Fixed } else { part_of(para, c, at + index) };
        let mut rest = run.text.char_indices().enumerate().map(|(index, (byte, c))| (byte, part((index, c)))).peekable();
        while let Some((start, kind)) = rest.next() {
            while rest.next_if(|(_, next)| *next == kind).is_some() {}
            let mut piece = run.clone();
            piece.text = run.text[start..rest.peek().map_or(run.text.len(), |(byte, _)| *byte)].to_owned();
            made.runs.push(piece);
            parts.push(kind);
        }
        at += own;
    }
    (made, parts)
}

/// 줄의 한 자리에 있는 것. 빈칸은 (제 폭)을 든다.
enum Item {
    Letter,
    Blank(f64),
    /// 제 폭을 지키는 것(탭도).
    Whole,
}

/// 줄이 넘쳤으면 그 간격. `start` = 줄이 시작하는 자리(탭 정지의 기준), `notes` = 줄 안 각주·미주 번호의 (마지막 글자 자리, 폭의 합), `prepare` = 그 줄 몇째 탭부터인지 받아
/// 글자 모양에 탭 정지를 얹는 것.
///
/// 자연 폭은 여기서 다시 더한다 — 줄 폭 어림(`estimate_line_run_widths`)은 글자 겹침 뒤에 잇달아 놓인 개체를 빠뜨려, 그런 줄이 드는 줄로 보였다(`u14_ends` 의 `cx0`).
#[allow(clippy::too_many_arguments)]
pub(super) fn fit(
    para: Option<&Paragraph>,
    line: &ComposedLine,
    objects: &[(usize, f64, usize)],
    (last_note, notes): (Option<usize>, f64),
    (available, start): (f64, f64),
    styles: &ResolvedStyleSet,
    prepare: impl Fn(&mut TextStyle, usize),
    pending: impl Fn(&str, usize, &TextStyle) -> bool,
) -> Option<Tight> {
    let (mut x, mut at, mut tabs) = (0.0, line.char_start, Vec::new());
    let mut items: Vec<(usize, Item)> = Vec::new();
    for run in &line.runs {
        let mut style = run.text_style(styles);
        prepare(&mut style, tabs.len());
        style.line_x_offset = start + x + objects.iter().filter(|(own, ..)| *own <= at).map(|(_, width, _)| width).sum::<f64>();
        let text = effective_text_for_metrics(run);
        if let Some(overlap) = &run.char_overlap {
            x += crate::renderer::char_overlap::advance(&run.text, overlap, &style);
        } else if run.text.contains('\t') {
            // 오른쪽·가운데 탭은 뒤 글을 정지에 맞추므로 넘친 줄에서는 자리가 남지 않는다. 그 밖의 탭은 자연 줄에서의 폭이다.
            let positions = compute_char_positions(&run.text, &style);
            let count = run.text.matches('\t').count();
            let held = pending(&run.text, count - 1, &style);
            let ends = run.text.trim_end_matches(' ').ends_with('\t');
            let (mut seen, mut dropped) = (0, 0.0);
            for (index, _) in run.text.chars().enumerate().filter(|(_, c)| *c == '\t') {
                seen += 1;
                let width = (positions[index + 1] - positions[index]).max(0.0);
                let flat = held && ends && seen == count;
                dropped += if flat { width } else { 0.0 };
                let hu = if flat { 0 } else { px_to_hwpunit(width, crate::renderer::DEFAULT_DPI).clamp(0, 0xFFFF) as u16 };
                // 넷째 값은 '저장 폭 없음'(`tab_ext_is_placeholder`)과 가르려고 둔다.
                tabs.push([hu, 0, 0x0100, 1, 0, 0, 9]);
            }
            x += positions.last().copied().unwrap_or(0.0) - dropped;
        } else {
            x += estimate_text_width_exact(text, &style);
        }
        let own = source_slots(run);
        if whole(run) {
            items.push((at, Item::Whole));
        } else {
            items.extend(text.chars().enumerate().map(|(index, c)| {
                let item = match c {
                    _ if blank(c) => Item::Blank(estimate_text_width_exact(c.encode_utf8(&mut [0; 4]), &style)),
                    '\t' => Item::Whole,
                    _ if part_of(para, c, at + index) == Part::Fixed => Item::Whole,
                    _ => Item::Letter,
                };
                (at + index.min(own.saturating_sub(1)), item)
            }));
        }
        at += own;
    }
    let natural = x + notes + objects.iter().map(|(_, width, _)| width).sum::<f64>();
    // 줄 끝(마지막 글자나 개체 뒤)의 빈칸은 보이지 않는다.
    let after_objects = objects.iter().map(|(own, ..)| *own).chain(last_note).max().map_or(0, |last| items.partition_point(|(own, _)| *own < last));
    let end = items.iter().rposition(|(_, item)| !matches!(item, Item::Blank(_))).map_or(0, |last| last + 1).max(after_objects);
    let ends_with_letter = end > after_objects && matches!(items[end - 1].1, Item::Letter);
    let width = |(_, item): &(usize, Item)| if let Item::Blank(width) = item { *width } else { 0.0 };
    let trailing: f64 = items[end..].iter().map(width).sum();
    let tracking = if ends_with_letter { terminal_tracking_for_distribution(line, styles, usize::MAX) } else { 0.0 };
    let slack = available - (natural - trailing - tracking);
    if slack >= -0.5 {
        return None;
    }
    let (line, parts) = split(para, line, items.get(end).map_or(usize::MAX, |(own, _)| *own));
    // 글자 사이는 실제로 간격을 받는 자리로 센다 — 첫가끝 글자처럼 여러 글자가 한 자리이거나 폭이 없는 글자도 있다.
    let slots = |run: &ComposedTextRun| -> f64 {
        let mut style = run.text_style(styles);
        style.cell_squeeze_overlap = true;
        let mut spread = style.clone();
        spread.extra_char_spacing = 1.0;
        let grown = |text: &str| estimate_text_width_exact(text, &spread) - estimate_text_width_exact(text, &style);
        let text = effective_text_for_metrics(run);
        text.split('\t').map(grown).sum::<f64>().round() - text.matches(' ').count() as f64
    };
    let letters: f64 = line.runs.iter().zip(&parts).filter(|(_, part)| **part == Part::Text).map(|(run, _)| slots(run)).sum();
    let gaps = letters - f64::from(u8::from(ends_with_letter));
    let inner = || items[..end].iter().filter(|(_, item)| matches!(item, Item::Blank(_)));
    let (count, narrowest) = (inner().count() as f64, inner().map(width).fold(f64::INFINITY, f64::min));
    let shrink = match count > 0.0 {
        false => 0.0,
        true if gaps > 0.0 => (slack / count).max(-narrowest * 0.2),
        true => slack / count,
    };
    let letter = if gaps > 0.0 { (slack - shrink * count) / gaps } else { 0.0 };
    Some(Tight { letter, word: shrink - letter, tabs, line, parts })
}
