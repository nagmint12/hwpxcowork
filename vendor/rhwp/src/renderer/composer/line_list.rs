//! [hwpx-cowork] 2026-12-23 목록 조판(표 칸·캡션)의 줄 짓기 — 한/글 2022 의 차례 그대로: 줄 상자 높이 → 깎기 →
//! 조각 채우기 → 줄 집계.
//!
//! 본문의 채움(`line_fill`)은 토큰을 이어 붙이며 끊는 자리를 미리 적어 두는 꼴이고, 한/글은 글자마다 쌓다가 넘친 뒤에 되물린다. 둘은
//! 어절 단위의 한자·기호, 부호 옆, 줄 앞 공백 뒤의 긴 낱말, 탭 뒤의 글에서 갈린다. 여기는 뒤쪽을 옮겼다. 글자 폭·글꼴·격자·깎기는 본문과
//! 같은 함수를 부른다 — 한/글은 본문과 칸을 같은 방식으로 짓는다.
//!
//! 조판 부호도 모두 줄 항목 하나다(폭 0 이라도 끊는 자리·줄 높이·첫 항목 판정에 든다). 그래서 문단을 부호마다 U+FFFC 한 자리로 투영한다.

use super::*;
use crate::model::control::AutoNumberType;
use crate::renderer::list_layout::Push;
use crate::renderer::style_resolver::ResolvedCharStyle;
use crate::renderer::typeset::paragraph::grid::mul_div;

#[path = "forbidden_words.rs"]
pub(crate) mod forbidden_words;

/// 이어 지을 자리. `utf16` = 원시 글자 자리(앞 줄의 끝), `head` = 문단의 0번째 줄인가 — 앞 줄이 부호만 품고
/// 끝났으면 첫 보이는 글자에서 시작해도 0번째 줄이 아니다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct FillFrom {
    pub utf16: u32,
    pub head: bool,
}

/// `inline` = 글자처럼 개체의 (조판 부호 번호, 차지 폭, 차지 높이) HU. 여기 적힌 개체는 줄 층이 다시 재지 않는다.
#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct FillOptions<'a> {
    pub no_soft_wrap: bool,
    /// 단 폭(HU). 문단 상자가 최소 폭으로 넓어졌거나 여백이 음수면 상자보다 좁다 — 줄이 담는 범위는 이 폭으로도 한 번 더 막힌다.
    pub column: Option<i32>,
    pub inline: &'a [(u16, i32, i32)],
}

/// 줄 하나를 받은 쪽의 답.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum FillStep {
    Next,
    Stop,
}

/// `Pushed` = 이 줄부터 다음 조각(밀림 상태 2) — 그 줄은 짓지 않았고 이미 넘긴 줄은 틀에 남아 있다. `Unusable` 은 틀을 부르기 전으로
/// 되돌린다(이미 넘긴 줄은 부르는 쪽이 버린다).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RowsEnd {
    Finished,
    Stopped,
    Pushed,
    Unusable,
}

/// 줄을 실제로 짓지 않고, 이 채움이 문단을 받는지. 개체 종류나 저장 줄로는 가리지 않는다. 원시 글자 자리가 글자마다 하나씩 차례로 있어야
/// (아예 없으면 글자 폭으로 셈) 문단 중간에서 이어 지을 자리를 찾을 수 있다.
pub(crate) fn list_fill_supported(para: &Paragraph) -> bool {
    para.char_offsets.is_empty()
        || (para.char_offsets.len() == para.text.chars().count()
            && para.char_offsets.windows(2).all(|pair| pair[0] < pair[1]))
}

// ── 줄 항목 ──────────────────────────────────────────────────────
// 조판 부호의 글자 값(한/글 문단 글의 부호 번호). 이름 없는 부호는 `CONTROL` 하나로 둔다 — 규칙이 가르지 않는다.
const SECTION: u32 = 0x02;
const FIELD_BEGIN: u32 = 0x03;
const FIELD_END: u32 = 0x04;
const TAB: u32 = 0x09;
const LINE_FEED: u32 = 0x0a;
const OBJECT: u32 = 0x0b;
const PARAGRAPH_END: u32 = 0x0d;
const NOTE: u32 = 0x11;
const CONTROL: u32 = 0x15;
const HYPHEN: u32 = 0x18;
const BOUND_BLANK: u32 = 0x1e;
const FIXED_BLANK: u32 = 0x1f;

#[derive(Debug, Clone, Copy, Default)]
struct Item {
    raw: u32,
    code: u32,
    /// 자간을 뺀 전진폭과 자간 덧폭(HU). 들어가는지는 앞의 것으로, 다음 자리는 둘의 합으로 센다.
    width: i32,
    spacing: i32,
    /// 부호 0x18 이 줄 끝에 설 때의 하이픈 폭.
    hyphen: i32,
    /// 항목 높이(테두리 몫 앞)와 기준선. `percent` 가 0 이 아니면 기준선 = 높이(위 테두리 포함) × percent%.
    height: i32,
    baseline: i32,
    percent: i32,
    /// 줄 간격에 들지 않는 글자처럼 개체의 간격 기준(그 자리 글자 모양의 크기).
    spacing_height: Option<i32>,
    border: u16,
    /// 글자처럼 개체인가.
    object: bool,
    /// 줄 상자 높이를 재는 훑기에서 '놓인 항목'인가 — 이 뒤에 넘치는 항목은 그 줄 것이 아니다.
    placed: bool,
}

/// 공백류.
fn blank(code: u32) -> bool {
    matches!(code, 0x20 | 0x3000 | 0x2000..=0x200b | TAB | LINE_FEED | PARAGRAPH_END | FIXED_BLANK)
}
/// 낱말 글자. 교정 부호·메타 태그 같은 특수 필드의 시작·끝도 한/글은 낱말 글자로 보지만 모델에 그 구별이 없다.
fn word(code: u32) -> bool {
    match code {
        BOUND_BLANK | HYPHEN => true,
        0..=0x20 => false,
        _ => char::from_u32(code).is_some_and(hangul_word_char),
    }
}
fn closing_period(code: u32) -> bool {
    matches!(char::from_u32(code), Some('.' | ',' | '?' | '!'))
}

fn hu(px: f64, dpi: f64) -> i32 {
    round_px_to_hwpunit(px, dpi)
}

/// 조판 부호마다의 원시 자리. `control_utf16_positions` 는 같은 틈에 필드 끝 부호가 있으면 앞의 부호를 뒤로 민 값을
/// 낸다(부호를 틈의 오른쪽에 붙여 센다). 목록 조판은 이 자리로 줄 시작·개체 앵커를 견주므로 틈 안의 차례대로 센다: 앞 글을 닫는 필드 끝 →
/// 부호 차례대로, 같은 자리에서 열고 닫는 필드의 끝은 제 부호(와 그 안의 부호) 바로 뒤.
pub(crate) fn control_marks(para: &Paragraph) -> Vec<u32> {
    let mut marks = para.control_utf16_positions();
    // [hwpx-cowork] 2026-12-27 글 없는 문단의 부호는 차례대로 여덟 칸씩이다. 표를 둔 빈 문단에 그림을 달면 문단 길이(`char_count`)가 그대로라 셈이 부호를 모두 0 에 두었고, 줄마다 개체를 못 찾아 그림 둘이 모두 마지막 줄에 나란히 섰다(둘째는 종이 밖 —
    // 다시 열면 맞음. 한/글 2022 기록 review/on/od/hw/p-b.re: 줄 둘에 그림 하나씩).
    if para.text.is_empty() && para.char_offsets.is_empty() {
        marks.iter_mut().enumerate().for_each(|(index, mark)| *mark = index as u32 * CTRL_CHAR_CODE_UNITS);
    }
    if para.field_ranges.is_empty() && para.orphan_field_ends.is_empty() {
        return marks;
    }
    let chars: Vec<char> = para.text.chars().collect();
    let mut positions = para.control_text_positions();
    positions.iter_mut().for_each(|position| *position = (*position).min(chars.len()));
    if para.char_offsets.len() != chars.len() {
        return marks;
    }
    let end_of = |index: usize| para.char_offsets[index] + Paragraph::char_stream_len(chars[index]);
    let mut from = 0;
    while from < positions.len() {
        let at = positions[from];
        let to = from + positions[from..].iter().take_while(|position| **position == at).count();
        let start = at.checked_sub(1).map_or(0, end_of);
        let next = para.char_offsets.get(at).copied().unwrap_or(para.char_count.saturating_sub(1));
        // 앞 문단에서 연 필드의 끝은 파일에 적힌 차례대로 — 앞에 둔 부호가 있으면 그 부호 바로 뒤다.
        let ends = || para.orphan_field_ends.iter().filter(|end| end.char_idx == at).map(|end| end.controls_before.unwrap_or(0).min(to));
        // [hwpx-cowork] 2026-12-28 앞에서 연 필드가 이 틈의 개체를 감싸면(`inner_slot_count`) 그 끝은 마지막으로 감싼 개체 바로 뒤다. 틈의 맨 앞에 두면 누름틀 [빈칸][표] 의 표가 여덟 칸 뒤로 밀려,
        // 저장 줄(표에서 시작)의 첫 자리가 빈 줄이 되고 표가 한 줄 아래로 간다(한/글 2022 시험지 `x12_field` 안_빈칸표: 9 ↔ 17. 공개 문서 `issue8641` 문단 5).
        let last_inside = |r: &crate::model::paragraph::FieldRange| {
            Some(r.control_idx + r.inner_slot_count).filter(|last| r.start_char_idx < at && r.inner_slot_count > 0 && (from..to).contains(last))
        };
        let closing = para.field_ranges.iter().filter(|r| r.end_char_idx == at && r.start_char_idx < at && last_inside(r).is_none()).count()
            + ends().filter(|before| *before <= from).count();
        let own_ends = |control: usize| {
            ends().filter(|before| *before > from && *before == control + 1).count() + para.field_ranges
                .iter()
                .filter(|r| r.end_char_idx == at && r.start_char_idx == at)
                .filter(|r| (from..to).contains(&r.control_idx) && r.control_idx + r.inner_slot_count.min(to - 1 - r.control_idx) == control)
                .count()
                + para.field_ranges.iter().filter(|r| r.end_char_idx == at && last_inside(r) == Some(control)).count()
        };
        let slots = to - from + closing + (from..to).map(own_ends).sum::<usize>();
        // 센 수가 틈과 맞을 때만 고친다(제목 표지처럼 모르는 것이 섞인 틈은 종전 값).
        if start + slots as u32 * CTRL_CHAR_CODE_UNITS == next {
            let mut slot = closing;
            for control in from..to {
                marks[control] = start + slot as u32 * CTRL_CHAR_CODE_UNITS;
                slot += 1 + own_ends(control);
            }
        }
        from = to;
    }
    marks
}

/// 목록 조판의 수식 기준선 — 차지 높이 × baseLine% 를 반올림한다(한/글 2022 줄 기록: 2,760 × 66% = 1,822,
/// 1,350 × 71% = 959). 열 때 다시 재는 수식은 잰 값 그대로다. 본문 길의 셈(버림)은 그대로 둔다.
pub(crate) fn object_baseline(control: &Control, height: i32) -> Option<i32> {
    use crate::renderer::equation::{effective_baseline_percent, equation_remeasured_on_open};
    match control {
        Control::Equation(equation) if !equation_remeasured_on_open(equation) => {
            let percent = i32::from(effective_baseline_percent(equation));
            Some(crate::renderer::typeset::paragraph::grid::mul_div(height, percent, 100)).filter(|b| *b > 0)
        }
        _ => flow_inline_baseline_hwp(control, height),
    }
}

/// 부호를 U+FFFC 한 자리로 끼운 문단과, 그 글자마다의 부호(원래 글자면 `None`).
struct Projection {
    para: Paragraph,
    marks: Vec<Mark>,
}
#[derive(Debug, Clone, Copy, PartialEq)]
enum Mark {
    /// 원래 글자(원래 글자 번호, 제 자리표를 가진 부호면 그 번호).
    Text(usize, Option<usize>),
    /// 글에 자리가 없는 부호(부호 번호). 부호 목록에 없는 8유닛 자리면 `None`.
    Control(Option<usize>),
}

fn project(source: &Paragraph) -> Projection {
    let chars: Vec<char> = source.text.chars().collect();
    let plain = |para: Paragraph| Projection {
        marks: (0..para.text.chars().count()).map(|index| Mark::Text(index, None)).collect(),
        para,
    };
    // [hwpx-cowork] 2026-12-28 제목 차례 표시도 여덟 칸짜리 부호라 줄 항목이 되고, 그 자리 글자 모양의 크기가 줄 높이에 든다(한/글 2022 시험지 `x1_marks` 제목차례: 22pt 표시와 11pt 글 → 2,000. 다른
    // 부호 15가지는 이미 그렇다). 공개 문서 `issue8483` 문단 194·`issue4599` 문단 245.
    if source.controls.is_empty() && source.field_ranges.is_empty() && source.orphan_field_ends.is_empty() && source.title_marks.is_empty() {
        return plain(source.clone());
    }
    let offsets = &source.char_offsets;
    let has_offsets = offsets.len() == chars.len();
    let raws = control_marks(source);
    let positions = source.control_text_positions();
    let owner = |raw: u32| raws.iter().position(|mark| *mark == raw);
    // (글자 번호, 원시 자리, 부호 번호)
    let mut slots: Vec<(usize, u32, Option<usize>)> = positions
        .iter()
        .zip(&raws)
        .enumerate()
        // 자동 번호·글자 겹침처럼 글에 제 자리표가 있는 부호는 그 글자가 자리다.
        .filter(|(_, (_, raw))| !has_offsets || offsets.binary_search(raw).is_err())
        .map(|(index, (position, raw))| ((*position).min(chars.len()), *raw, Some(index)))
        .collect();
    if has_offsets {
        // 부호 목록에 없는 8유닛 자리(필드 끝 등).
        let mut end = 0;
        for position in 0..=chars.len() {
            let next = offsets.get(position).copied().unwrap_or(source.char_count.saturating_sub(1));
            while end + CTRL_CHAR_CODE_UNITS <= next {
                if !raws.contains(&end) {
                    slots.push((position, end, None));
                }
                end += CTRL_CHAR_CODE_UNITS;
            }
            if let Some(&character) = chars.get(position) {
                // 자동 번호는 자리표 한 글자가 8유닛을 갖는다.
                let own = if raws.contains(&next) { CTRL_CHAR_CODE_UNITS } else { Paragraph::char_stream_len(character) };
                end = next + own;
            }
        }
    }
    slots.sort_by_key(|slot| (slot.0, slot.1));
    if slots.is_empty() {
        return Projection {
            marks: (0..chars.len()).map(|at| Mark::Text(at, offsets.get(at).and_then(|raw| owner(*raw)))).collect(),
            para: source.clone(),
        };
    }
    let mut para = source.clone();
    para.text.clear();
    para.char_offsets.clear();
    para.layout_field_values.clear();
    para.literal_figure_spaces.clear();
    let mut marks = Vec::with_capacity(chars.len() + slots.len());
    let mut slots = slots.into_iter().peekable();
    for position in 0..=chars.len() {
        while let Some((_, raw, control)) = slots.next_if(|slot| slot.0 == position) {
            para.text.push('\u{FFFC}');
            para.char_offsets.push(raw);
            marks.push(Mark::Control(control));
        }
        let Some(&character) = chars.get(position) else { break };
        let raw = char_index_to_utf16_offset(source, position);
        if let Some((_, value)) = source.layout_field_values.iter().find(|(at, _)| *at == position) {
            para.layout_field_values.push((marks.len(), value.clone()));
        }
        if source.literal_figure_spaces.contains(&position) {
            para.literal_figure_spaces.push(marks.len());
        }
        para.text.push(character);
        para.char_offsets.push(raw);
        marks.push(Mark::Text(position, owner(raw).filter(|_| has_offsets)));
    }
    Projection { para, marks }
}

fn unbounded<T>(value: Result<T, std::convert::Infallible>) -> T {
    match value {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

/// 줄을 지을 문단 — 줄을 비우고 개체를 뺀 사본. 안쪽 표를 통째로 베끼지 않으려는 것이다(투영이 이 사본을 다시 베낀다). 부호는 종류와 번호만
/// 쓰므로 개체 자리에는 크기 없는 양식 개체를 둔다.
fn lean(para: &Paragraph) -> Paragraph {
    let controls = para
        .controls
        .iter()
        .map(|control| match crate::renderer::page_placement_list::control_common(control) {
            Some(common) => {
                let mut form = crate::model::control::FormObject::default();
                form.common.treat_as_char = common.treat_as_char;
                Control::Form(Box::new(form))
            }
            None => match control {
                // 목록을 품은 부호는 종류만 남긴다.
                Control::Header(_) | Control::Footer(_) | Control::HiddenComment(_) => {
                    Control::Unknown(Default::default())
                }
                _ => control.clone(),
            },
        })
        .collect();
    // 글 없는 문단의 끝은 마지막 부호 뒤다(`control_marks` 의 첫 갈래와 같은 까닭).
    let least = if para.text.is_empty() && para.char_offsets.is_empty() { para.controls.len() as u32 * CTRL_CHAR_CODE_UNITS + 1 } else { 0 };
    Paragraph {
        char_count: para.char_count.max(least),
        control_mask: para.control_mask,
        para_shape_id: para.para_shape_id,
        text: para.text.clone(),
        char_offsets: para.char_offsets.clone(),
        literal_figure_spaces: para.literal_figure_spaces.clone(),
        nb_space_control_indices: para.nb_space_control_indices.clone(),
        char_shapes: para.char_shapes.clone(),
        layout_field_values: para.layout_field_values.clone(),
        layout_cell_grid: para.layout_cell_grid.clone(),
        field_ranges: para.field_ranges.clone(),
        orphan_field_ends: para.orphan_field_ends.clone(),
        tab_extended: para.tab_extended.clone(),
        title_marks: para.title_marks.clone(),
        numbering_marker: para.numbering_marker.clone(),
        controls,
        ..Default::default()
    }
}

/// 문단 하나의 줄 항목과 줄마다 다시 묻는 문단 성질.
struct Lines<'a> {
    /// 마지막 항목은 문단 끝 표지다.
    items: Vec<Item>,
    styles: &'a ResolvedStyleSet,
    style: Option<&'a ResolvedParaStyle>,
    dpi: f64,
    /// 줄 폭으로 끊지 않음 — 글자(칸·문단 SQUEEZE)와 공백류(칸 SQUEEZE·KEEP, 문단 SQUEEZE).
    squeeze: bool,
    /// 문단 KEEP — 글자는 보통 문단처럼 끊고, 넘친 공백은 모두 그 줄에 쌓는다.
    keep: bool,
    latin_by_char: bool,
    by_char: bool,
    condense: i32,
    /// 첫 줄 들여쓰기·내어쓰기(HU, 부호 그대로).
    indent: i32,
    marker: Option<Marker>,
    minimum_width: i32,
    /// 단 폭(문단 여백 포함)과 문단 왼 여백.
    column_width: i32,
    margin_left: i32,
}
/// 머리표가 첫 줄에서 차지하는 폭과 높이, 그 앞에 남는 들여쓰기(`lead`), 뒤 줄이 더 들어가는 폭(`rest`). 자동 내어쓰기면 들여쓰기가 머리표
/// 폭을 품는다(머리표 폭과 들여쓰기 폭을 따로 낸다).
#[derive(Clone, Copy)]
struct Marker {
    area: i32,
    lead: i32,
    rest: i32,
    height: i32,
}

/// 조각 하나를 채운 끝. `next` = 다음 항목, `row_end` = 줄바꿈·문단 끝을 먹었는가, `empty` = 첫 항목도 안 들어감.
struct Piece {
    next: usize,
    row_end: bool,
    empty: bool,
}
/// 조각 하나의 자리: 단 기준 왼쪽, 글이 시작하는 자리(머리표·들여쓰기 뒤), 쓸 폭.
#[derive(Clone, Copy)]
struct Room {
    origin: i32,
    avail: i32,
    /// 다시 볼 y 가 없어 첫 항목을 폭과 상관없이 받는다.
    must: bool,
    line0: bool,
    /// 줄 표지 — 이 조각이 실제로 들여 쓴 폭과 머리표 폭이 있는가.
    tag: u32,
}

const BORDER_LEFT: usize = 0;
const BORDER_RIGHT: usize = 1;
const BORDER_TOP: usize = 2;
const BORDER_BOTTOM: usize = 3;
/// 1mm 와 선 굵기 번호 → HU(283 HU 에서 정수로 나눈 값).
fn border_thickness(width: u8) -> i32 {
    const HU: [i32; 16] = [28, 33, 42, 56, 70, 84, 113, 141, 169, 198, 283, 424, 567, 850, 1134, 1417];
    HU.get(usize::from(width)).copied().unwrap_or(0)
}

impl Lines<'_> {
    fn border(&self, id: u16, side: usize) -> i32 {
        usize::from(id)
            .checked_sub(1)
            .and_then(|index| self.styles.border_styles.get(index))
            .map(|style| style.borders[side])
            .filter(|line| line.line_type != crate::model::style::BorderLineType::None)
            .map_or(0, |line| border_thickness(line.width))
    }

    /// 글자 테두리가 바뀌는 자리의 덧폭 = 닫는 테두리의 오른 선 + 여는 테두리의 왼 선.
    fn border_width(&self, state: &mut u16, item: &Item, width: i32) -> i32 {
        if *state == item.border || width == 0 {
            return 0;
        }
        let extra = self.border(*state, BORDER_RIGHT) + self.border(item.border, BORDER_LEFT);
        *state = item.border;
        extra
    }

    /// 테두리가 바뀌는 항목의 위·아래 선. 여는 자리는 그 선, 이어지는 두 테두리는 굵은 쪽, 닫는 자리는 위 전체와 아래 절반.
    fn border_height(&self, state: &mut u16, item: &Item) -> (i32, i32) {
        let (from, to) = (*state, item.border);
        if from == to {
            return (0, 0);
        }
        *state = to;
        if item.height == 0 {
            return (0, 0);
        }
        let of = |id, side| self.border(id, side);
        let top = of(from, BORDER_TOP).max(of(to, BORDER_TOP));
        let bottom = if to == 0 {
            of(from, BORDER_BOTTOM) / 2
        } else {
            of(from, BORDER_BOTTOM).max(of(to, BORDER_BOTTOM))
        };
        (top, bottom)
    }

    /// 줄을 채우기 전에 단 폭으로 줄 시작부터 쌓아 본 범위 — (항목 높이의 최댓값 = 줄 상자 높이, 범위의 끝 항목). 채우기도 이 끝을
    /// 넘지 않는다(한/글 2022 가 새로 지은 줄: 왼 여백이 −200·−1,300 인 문단과 최소 폭 1,440 으로 넓어진 칸 문단).
    fn line_range(&self, start: usize, line0: bool, single_shape: bool) -> (i32, usize) {
        let flow = self.styles.flow_options;
        let items = &self.items;
        let heading = self.style.is_some_and(|style| style.head_type != HeadType::None);
        // 글자 모양이 하나이고 머리표·글꼴 줄 높이가 없으며 남은 글에 글자처럼 개체가 없으면 그 글자 모양의 크기다. 폭을 재지 않는다.
        if single_shape
            && !heading
            && !self.style.is_some_and(|style| style.font_line_height)
            && !flow.adjust_lineheight_to_font
            && !items[start..].iter().any(|item| item.object)
        {
            return (items[items.len() - 1].height.max(1), items.len());
        }
        let (mut x, mut height) = match self.marker.filter(|_| line0) {
            Some(marker) => (marker.area, marker.height),
            None => (0, 0),
        };
        let (mut text_height, mut text_baseline) = (0, 0);
        let (mut spaces, mut placed, mut border) = (0, false, 0u16);
        let mut end = items.len();
        for (index, item) in items.iter().enumerate().skip(start) {
            let (top, _) = self.border_height(&mut border, item);
            let item_height = item.height + top;
            if item.code >= 0x20 {
                text_height = text_height.max(item_height);
                text_baseline = text_baseline.max(item.baseline);
            }
            let mut width = item.width;
            if item.code == TAB {
                (width, spaces) = (0, 0);
            }
            if matches!(item.code, 0x20 | 0x3000) {
                spaces += width;
            }
            let limit = self.column_width + self.condense * spaces / 100;
            let hang = x <= limit && self.hangs(item.code);
            if !self.squeeze && placed && index > start && limit < x + width && !hang && !blank(item.code) {
                end = index + usize::from(item.code < 0x20);
                break;
            }
            placed |= item.placed;
            x += width + item.spacing;
            height = height.max(item_height);
        }
        if flow.bottom_object_baseline && text_height < height {
            height += text_height - text_baseline;
        }
        (height.max(1), end)
    }

    /// 앞까지는 들고 이 글자만 넘칠 때 넘친 채 받는가.
    fn hangs(&self, code: u32) -> bool {
        let flow = self.styles.flow_options;
        (flow.do_not_align_last_period && closing_period(code))
            || (flow.do_not_align_last_forbidden && self.head_forbidden(code))
    }

    /// 줄 머리에 못 오는 항목 — 필드 끝·각주 부호와 금칙 글자. 문서의 금칙 글자 목록(`hh:forbiddenWordList`)이 있는 칸은 기본값 대신 그
    /// 목록이다(한/글 2022 실측 `sg8`).
    fn head_forbidden(&self, code: u32) -> bool {
        head_forbidden(self.styles, code)
    }
    /// 줄 꼬리에 못 오는 항목 — 필드 시작 부호와 금칙 글자.
    fn tail_forbidden(&self, code: u32) -> bool {
        tail_forbidden(self.styles, code)
    }

    /// 조각 하나를 채운다.
    fn fill_piece(&self, start: usize, range_end: usize, room: Room) -> Piece {
        let items = &self.items;
        let flow = self.styles.flow_options;
        let (mut p, mut x, mut spaces, mut placed, mut border) = (start, 0, 0, false, 0u16);
        // 조각 첫머리부터 항목마다의 x.
        let mut at: Vec<i32> = Vec::new();
        // 문단 첫머리의 구역·단 정의와 그 뒤 첫 항목까지는 첫 항목이다(1EB60).
        let first = if start == 0 { items.iter().take_while(|item| item.code == SECTION).count() } else { start };
        let mut tab: Option<PendingTab> = None;
        loop {
            // ── 글자 ──
            let (run, run_x) = (p, x);
            let limit = room.avail + self.condense * spaces / 100;
            // 줄 끝에 설 하이픈의 폭은 그 부호 뒤로 이 덩이의 글자마다 함께 넣어 본다(한/글 2022 실측 `rv7_hypen`).
            let (mut hyphen, mut closed) = (0, false);
            while !blank(items[p].code) {
                let item = &items[p];
                at.push(x);
                if item.code == HYPHEN {
                    hyphen = item.hyphen;
                }
                let width = item.width + self.border_width(&mut border, item, item.width + hyphen);
                if let Some(tab) = tab.as_mut().filter(|_| item.code == u32::from('.')) {
                    tab.dot = Some(x);
                }
                let judged = !room.must || run_x > 0 || p > first;
                let fits = p < range_end
                    && (!judged
                        || x + width + hyphen <= limit
                        || (x + hyphen <= limit && self.hangs(item.code)));
                if !self.squeeze && !fits {
                    if run_x == 0 && p == start {
                        return Piece { next: start, row_end: false, empty: true };
                    }
                    // 끊은 자리 바로 뒤가 공백류면(앞 줄에 남긴 필드 끝 다음의 빈칸·문단 끝) 아래에서 그 줄이 먹는다.
                    (p, closed) = (self.break_at(start, run, p, &at), true);
                    break;
                }
                x += width + item.spacing;
                p += 1;
                // 문단 첫머리의 구역 정의 앞까지는 '놓인 글자'가 아니다.
                placed |= items[p].code != SECTION;
            }
            // ── 공백류 ──
            let mut count = 0;
            while blank(items[p].code) {
                let item = &items[p];
                at.push(x);
                count += 1;
                let row_end = matches!(item.code, LINE_FEED | PARAGRAPH_END);
                let mut width = match item.code {
                    0x20 | 0x3000 => {
                        if placed {
                            spaces += item.width;
                        }
                        item.width + item.spacing
                    }
                    FIXED_BLANK => {
                        placed = true;
                        item.width + item.spacing
                    }
                    TAB => {
                        (placed, spaces) = (true, 0);
                        0
                    }
                    _ => 0,
                };
                width += self.border_width(&mut border, item, width);
                if !closed {
                    if let Some(pending) = tab.take_if(|_| item.code == TAB || row_end) {
                        let stop = self.tab_stop(room, &pending, x);
                        let gap = stop.map_or(0, |(position, kind)| match kind {
                            0 => position - pending.x,
                            1 => position - x,
                            2 => position - (pending.x + x) / 2,
                            _ => position - pending.dot.unwrap_or(x),
                        });
                        x += if room.avail <= x + gap { (room.avail - x).max(0) } else { gap };
                    }
                    if item.code == TAB {
                        let pending = PendingTab { x, dot: None };
                        match self.tab_stop(room, &pending, x) {
                            // [hwpx-cowork] #9156 한/글 2022: 워드 호환에서 새 줄 맨 앞의 줄 밖 정지는 폭이 없다.
                            Some((position, 0)) if self.styles.word_compat_target && p == start && position > room.avail => {}
                            Some((position, 0)) => x = position,
                            _ => tab = Some(pending),
                        }
                    }
                    let stacks = self.squeeze
                        || self.keep
                        || x < room.avail
                        || (flow.hang_spaces && (!flow.break_tab_over_line || item.code != TAB));
                    if stacks {
                        x += width;
                    } else {
                        closed = true;
                    }
                }
                if closed && (matches!(item.code, TAB | FIXED_BLANK) || count > 2) && start < p {
                    return Piece { next: p + usize::from(row_end), row_end, empty: false };
                }
                p += 1;
                if row_end {
                    return Piece { next: p, row_end: true, empty: false };
                }
            }
            if closed {
                return Piece { next: p, row_end: false, empty: false };
            }
        }
    }

    /// 항목 `over` 가 넘쳤을 때 줄이 끊기는 자리. `run` = 앞 공백 뒤 첫 항목. 낱말 단위인 글자는 낱말 머리로, 어절 단위 문단은
    /// 공백까지 되물리고, 그 자리의 x 가 0 이면(줄에 앞서 놓인 것이 없음) 되물리지 않는다. 글자 단위면 금칙을 두 번까지(금칙 목록이 있으면 끝까지) 물린다.
    fn break_at(&self, start: usize, run: usize, over: usize, x: &[i32]) -> usize {
        let items = &self.items;
        let is_word = |at: usize| word(items[at].code);
        let is_blank = |at: usize| blank(items[at].code);
        let mut at = over;
        if run < over {
            let mut in_word = is_word(over);
            loop {
                if in_word {
                    if self.latin_by_char {
                        break;
                    }
                    // 낱말 머리. 줄 끝에만 서는 하이픈 뒤도 끊는 자리다.
                    while at > start && items[at - 1].code != HYPHEN && is_word(at - 1) && !is_blank(at - 1) {
                        at -= 1;
                    }
                    if at <= run || is_word(at - 1) {
                        break;
                    }
                }
                if self.by_char {
                    break;
                }
                while at > start && !is_word(at - 1) && !is_blank(at - 1) {
                    at -= 1;
                }
                if at <= run {
                    break;
                }
                in_word = true;
            }
            if x[at - start] == 0 {
                at = over;
            } else if run < at && (self.latin_by_char || self.by_char) {
                // 문서에 금칙 글자 목록이 있으면 두 번이 아니라 끝까지 물린다(한/글 2022 실측 `rv2_kinA`·`rv3_kinB`).
                let most = if self.styles.forbidden_words.is_some() { usize::MAX } else { 2 };
                for _ in 0..most {
                    if at <= run
                        || x[at - 1 - start] == 0
                        || !(self.head_forbidden(items[at].code) || self.tail_forbidden(items[at - 1].code))
                    {
                        break;
                    }
                    at -= 1;
                }
            }
        }
        // 필드 끝 부호는 앞 줄에 남는다.
        at + usize::from(items[at].code == FIELD_END)
    }

    /// 탭 자리에서 닿는 정지(줄 안 자리, 종류). `now` = 지금 x. 정지·여백은 단 기준이고 줄 안 자리로 바꿔 낸다.
    fn tab_stop(&self, room: Room, tab: &PendingTab, now: i32) -> Option<(i32, u8)> {
        let style = self.style?;
        let hu = |px: f64| hu(px, self.dpi);
        let (from, now, dot) = (room.origin + tab.x, room.origin + now, room.origin + tab.dot.unwrap_or(now));
        let left = (style.auto_tab_left && self.indent < 0).then(|| self.margin_left + self.indent.abs());
        let right = style.auto_tab_right.then(|| self.column_width - hu(style.margin_right));
        let line = |position: i32, kind: u8| Some((position - room.origin, kind));
        for stop in &style.tab_stops {
            let position = hu(stop.position);
            if let Some(left) = left.filter(|left| from < *left && *left < position) {
                return line(left, 0);
            }
            if let Some(right) = right.filter(|right| now < *right && *right < position) {
                return line(right, 1);
            }
            let reach = match stop.tab_type {
                0 => from,
                1 => now,
                2 => (from + now) / 2,
                _ => dot,
            };
            if from < position && reach < position {
                return line(position, stop.tab_type);
            }
        }
        if let Some(left) = left.filter(|left| from < *left) {
            return line(left, 0);
        }
        if let Some(right) = right.filter(|right| now < *right) {
            return line(right, 1);
        }
        let step = hu(self.styles.default_tab_width(style.default_tab_width));
        let step = if step > 0 { step } else { hu(48.0) };
        line((from.div_euclid(step) + 1) * step, 0)
    }

    /// 조각의 첫머리 자리. 들여쓰기는 줄의 첫 조각만, 머리표는 줄의 첫 조각이 차지한다(K01·K02).
    fn room(&self, lane: &Range<i32>, index: usize, line0: bool, must: bool) -> Room {
        let width = lane.end - lane.start;
        let (mut indent, mut marker) = (0, 0);
        if index == 0 {
            (indent, marker) = match (self.marker, line0) {
                (Some(marker), true) => (marker.lead, marker.area),
                (None, true) => (self.indent.max(0), 0),
                (marker, false) => ((-self.indent).max(0) + marker.map_or(0, |marker| marker.rest), 0),
            };
            if must && width - indent < self.minimum_width {
                indent = 0;
            }
        }
        // 들여 쓴 폭이 있으면 들여쓰기, 머리표 폭이 있으면 문단 머리 표지. 뒤 줄이 머리표 폭만큼 들어간 것은 들여쓰기다.
        let mut tag = 0;
        if indent != 0 {
            tag |= LineSeg::TAG_INDENTATION;
        }
        if marker != 0 {
            tag |= LineSeg::TAG_PARAGRAPH_HEAD;
        }
        Room { origin: lane.start + indent + marker, avail: width - indent - marker, must, line0, tag }
    }

    /// 항목 `from..to` 로 된 줄의 높이·기준선·간격.
    fn metrics(&self, from: usize, to: usize, line0: bool) -> FrameRowMetrics {
        let flow = self.styles.flow_options;
        let marker = self.marker.filter(|_| line0).map_or(0, |marker| marker.height);
        let (mut height, mut spacing_height, mut text_height) = (marker, marker, marker);
        let mut baseline = mul_div(marker, 85, 100);
        let mut text_baseline = baseline;
        // 문단 끝 표지는 다른 항목이 없는 문단에서만 글자 높이에 든다.
        let bare = self.items[..self.items.len() - 1].iter().all(|item| item.code == SECTION);
        let (mut border, mut none_yet) = (0u16, true);
        for item in &self.items[from..to] {
            let (top, bottom) = self.border_height(&mut border, item);
            let (item_height, item_spacing) = match item.spacing_height {
                Some(own) => (item.height + top, own + if own > 0 { bottom } else { 0 }),
                None => (item.height + top + bottom, item.height + top + bottom),
            };
            if flow.ignore_space_height && !none_yet && blank(item.code) {
                continue;
            }
            none_yet &= item_height <= 0;
            let item_baseline =
                if item.percent > 0 { mul_div(item.height + top, item.percent, 100) } else { item.baseline };
            height = height.max(item_height);
            spacing_height = spacing_height.max(item_spacing);
            baseline = baseline.max(item_baseline);
            if item.code >= 0x20 || (item.code == PARAGRAPH_END && bare) {
                text_height = text_height.max(item_height);
                text_baseline = text_baseline.max(item_baseline);
            }
        }
        if flow.bottom_object_baseline && text_height < height {
            height += text_height - text_baseline;
        }
        let (kind, value) =
            self.style.map_or((LineSpacingType::Percent, 160.0), |style| (style.line_spacing_type, style.line_spacing));
        // 한/글 2007 호환 문서의 '최소' 줄 간격은 값과 상관없이 100% 다(한/글 2022 실측 `rv6_al2007`).
        let (kind, value) = match kind {
            LineSpacingType::Minimum if flow.at_least_as_percent => (LineSpacingType::Percent, 100.0),
            _ => (kind, value),
        };
        let base = if kind == LineSpacingType::Percent { spacing_height } else { height };
        FrameRowMetrics {
            vertical_pos: 0,
            line_height: height,
            text_height: height,
            baseline_distance: match self.style.map_or(0, |style| style.vertical_alignment) {
                1 => 0,
                2 => height / 2,
                3 => height,
                _ => baseline,
            },
            line_spacing: line_spacing::spacing(kind, value, base, self.dpi),
        }
    }
}

/// 뒤 글을 보아야 폭이 정해지는 탭(오른쪽·가운데·소수점): 탭의 줄 안 자리와 그 뒤 첫 마침표의 자리.
struct PendingTab {
    x: i32,
    dot: Option<i32>,
}

/// 줄 머리에 못 오는 부호·글자. 편집 뒤 어느 줄부터 새로 지을지(`list_layout::settle_file_rows`)도 같은 표로 정한다.
pub(crate) fn head_forbidden(styles: &ResolvedStyleSet, code: u32) -> bool {
    let list = styles.forbidden_words.as_deref();
    list.and_then(|list| list.head_controls(code)).unwrap_or(matches!(code, FIELD_END | NOTE))
        || list.and_then(|list| list.head(code)).unwrap_or_else(|| {
            code > 0x20 && char::from_u32(code).is_some_and(hangul_default_line_head_forbidden)
        })
}
/// 줄 꼬리에 못 오는 부호·글자.
pub(crate) fn tail_forbidden(styles: &ResolvedStyleSet, code: u32) -> bool {
    let list = styles.forbidden_words.as_deref();
    list.and_then(|list| list.tail_controls(code)).unwrap_or(code == FIELD_BEGIN)
        || list.and_then(|list| list.tail(code)).unwrap_or_else(|| {
            code > 0x20 && char::from_u32(code).is_some_and(hangul_default_line_tail_forbidden)
        })
}

// ── 항목 만들기 ───────────────────────────────────────────────────
/// 자간 덧폭 = 4 × 반올림(⌊폭 ÷ 4⌋ × 자간%).
fn tracked(width: i32, percent: i32) -> i32 {
    mul_div(width / 4, percent, 100) * 4
}

/// 항목 글자의 글꼴 슬롯 자간(%)과 그 자간을 이미 담은 폭에서 뺄 몫(px).
fn spacing_percent(style: &ResolvedCharStyle, lang: usize) -> i32 {
    let base = if style.font_size > 0.0 { style.font_size } else { 12.0 };
    (style.letter_spacing_for_lang(lang) / base * 100.0).round() as i32
}

/// 글자 하나를 `lang` 슬롯의 글자 모양으로 쓴 폭(HU, 자간 없음).
fn glyph_width(styles: &ResolvedStyleSet, id: u32, lang: usize, ch: char, dpi: f64) -> i32 {
    let mut style = crate::renderer::layout::resolved_to_text_style(styles, id, lang);
    style.letter_spacing = 0.0;
    if let Some(latin) = style.ascii_punct_latin.as_mut() {
        latin.letter_spacing = 0.0;
    }
    let mut bytes = [0u8; 4];
    hu(estimate_text_width_unrounded(ch.encode_utf8(&mut bytes), &style), dpi)
}

/// 글자 겹침의 폭 = 바탕 글자와 겹친 글자 하나하나 가운데 가장 넓은 것. 모두 부호가 놓인 자리의 글자 모양으로 재고 자간은 붙지 않는다 —
/// 안쪽 글자 크기·안쪽 글자 모양·글자 수는 폭을 바꾸지 않는다(한/글 2022 실측 `q61`·`q63`·`q64`: 폭 482항목과 1HU 줄 판정 다름 0).
/// 바탕 = 테두리 글자, 테두리 없이 펼치면 전각 공백, 겹치면 없음. 겹친 글은 첫 빈칸에서 끊기고, 바탕 없이 한자 조합 기호로 시작하면 0 이다.
fn overlap_width(
    overlap: &crate::model::control::CharOverlap,
    styles: &ResolvedStyleSet,
    id: u32,
    dpi: f64,
) -> i32 {
    use crate::model::control::CharOverlap;
    let base = CharOverlap::border_glyph(overlap.border_type).or_else(|| (overlap.expansion == 0).then_some('\u{3000}'));
    let inner = overlap.chars.iter().copied().take_while(|ch| *ch != ' ').filter(|ch| !ch.is_control());
    if base.is_none() && matches!(overlap.chars.first(), Some('\u{2FF0}'..='\u{2FFF}')) {
        return 0;
    }
    base.into_iter()
        .chain(inner)
        .map(|ch| glyph_width(styles, id, detect_lang_category(ch), ch, dpi))
        .max()
        .unwrap_or(0)
}

/// 자동 번호의 폭 = 번호 글자들의 폭(부호 자리의 글자 모양). 쪽 번호·총 쪽수와 위 첨자 번호는 여기서 정하지 않는다.
fn auto_number_width(
    number: &crate::model::control::AutoNumber,
    styles: &ResolvedStyleSet,
    id: u32,
    dpi: f64,
) -> Option<i32> {
    if number.superscript || matches!(number.number_type, AutoNumberType::Page | AutoNumberType::TotalPage) {
        return None;
    }
    let label = super::super::auto_number_projection::label(number);
    let mut bytes = [0u8; 4];
    let width: f64 = label
        .chars()
        .map(|ch| {
            let style = crate::renderer::layout::resolved_to_text_style(styles, id, detect_lang_category(ch));
            estimate_text_width_unrounded(ch.encode_utf8(&mut bytes), &style)
        })
        .sum();
    Some(hu(width, dpi))
}

/// 문단의 줄 항목들. 폭은 본문과 같은 토큰 측정에서 읽고, 한/글이 다르게 재는 글자(부호 빈칸·첨자·보충 기호)만 다시 잰다.
fn items(
    source: &Paragraph,
    projection: &Projection,
    styles: &ResolvedStyleSet,
    options: &FillOptions<'_>,
    dpi: f64,
) -> Vec<Item> {
    let para = &projection.para;
    let mut text: Vec<char> = para.text.chars().collect();
    // 필드는 공백을 건너뛰는 줄 경계가 아닌 원자 항목이다.
    for (position, _) in &para.layout_field_values {
        if let Some(character) = text.get_mut(*position) {
            *character = '\u{0015}';
        }
    }
    let style = styles.para_styles.get(usize::from(para.para_shape_id));
    // 폭을 가진 부호: 글자처럼 개체·각주 부호·덧말.
    let raws = &para.char_offsets;
    let mut controls = Vec::new();
    for (index, mark) in projection.marks.iter().enumerate() {
        let Mark::Control(Some(control)) = *mark else { continue };
        let size = match &source.controls[control] {
            Control::Ruby(ruby) => inline_control_flow::ruby_flow_size(para, ruby, raws[index], styles)
                .map(|(width, height, baseline)| (width, height, Some(baseline))),
            // 높이는 제 자리 글자 모양의 크기다.
            Control::CharOverlap(overlap) => {
                let host = find_active_char_shape(&para.char_shapes, raws[index]);
                Some((overlap_width(overlap, styles, host, dpi), 0, None))
            }
            Control::Footnote(_) | Control::Endnote(_) => {
                crate::renderer::layout::note_marker_list_advance_px(source, styles, control)
                    .map(|width| (hu(width, dpi), 0, None))
            }
            object if object.is_treat_as_char_object() => {
                let given = options.inline.iter().find(|(at, _, _)| usize::from(*at) == control);
                let size = given.map(|(_, w, h)| (*w, *h)).or_else(|| inline_control_size_hwp(object));
                size.map(|(width, height)| (width, height, object_baseline(object, height)))
            }
            _ => None,
        };
        let (width_hwp, height_hwp, baseline_distance_hwp) = size.unwrap_or((0, 0, None));
        controls.push(FlowInlineControl {
            char_position: index,
            utf16_position: raws[index],
            width_hwp,
            height_hwp,
            baseline_distance_hwp,
            spacing_height_hwp: None,
        });
    }
    let soft_hyphen = para.control_mask & (1 << 0x18) != 0;
    let mut tokens = unbounded(try_tokenize_paragraph_with_regenerated_space_metric(
        &text,
        &para.char_offsets,
        &para.char_shapes,
        styles,
        style.map_or(0, |style| style.english_break_unit),
        style.map_or(0, |style| style.korean_break_unit),
        SpaceMetric::Stored,
        &controls,
        soft_hyphen,
        &para.literal_figure_spaces,
        &Unbounded,
    ));
    unbounded(apply_resolved_field_tokens_with_storage(para, styles, &controls, &mut tokens, &Unbounded));
    // 커닝을 켠 글자 모양의 짝 보정은 글자 폭에 든 채로 쌓인다.
    if let Some(prepared) = prepare_paragraph_kerning(para, &text, styles, SpaceMetric::Stored, &controls) {
        let _ = apply_paragraph_kerning_to_tokens(&mut tokens, &prepared.measurement);
    }
    let spacing =
        unbounded(try_resolved_paragraph_letter_spacing(para, &text, styles, SpaceMetric::Stored, &Unbounded));

    let count = text.len();
    let mut raw = 0;
    let mut out: Vec<Item> = Vec::with_capacity(count + 1);
    let mut lang = 0usize;
    let scope = ParagraphMetricScope::new(&text, styles).with_literal_figure_spaces(&para.literal_figure_spaces);
    // 글자처럼 개체의 자리 높이, 글자 모양 크기.
    // [hwpx-cowork] 2026-12-27 글자 모양이 하나도 없는 문서(`createEmpty`)는 다른 줄 채움과 같은 기본 크기(12px)로 잰다 — 0 이면 칸의 줄이 모두 한 자리에 겹쳤다.
    let missing = if styles.char_styles.is_empty() { hu(12.0, dpi) } else { 0 };
    let size_of = |id: u32| styles.char_styles.get(id as usize).map_or(missing, |style| hu(style.font_size, dpi));
    let shape_at = |raw: u32| find_active_char_shape(&para.char_shapes, raw);
    let control_metrics = |item: &mut Item, id: u32| {
        // 글리프 없는 항목: 줄바꿈·문단 끝만 글꼴 메트릭을 타고, 그 밖의 부호는 워드 호환에서 높이가 없다.
        if styles.flow_options.adjust_lineheight_to_font && !matches!(item.code, LINE_FEED | PARAGRAPH_END) {
            return;
        }
        let found = word_line_metrics::text_item_metrics_in(para, styles, id, None, true, dpi)
            .filter(|_| styles.flow_options.adjust_lineheight_to_font);
        match found {
            Some((height, baseline)) => (item.height, item.baseline) = (height, baseline),
            None => (item.height, item.percent) = (size_of(id), 85),
        }
    };
    let mut widths = vec![0.0f64; count];
    let mut naturals: Vec<Option<f64>> = vec![None; count];
    let mut hyphens = vec![0.0f64; count];
    for token in &tokens {
        match token {
            BreakToken::Text { start_idx, end_idx, base_width, width, base_char_widths, char_widths, .. } => {
                let n = end_idx - start_idx;
                let own = if char_widths.len() == n { char_widths } else { base_char_widths };
                if own.len() == n && n > 1 {
                    widths[*start_idx..*end_idx].copy_from_slice(own);
                    widths[*end_idx - 1] += if char_widths.len() == n { 0.0 } else { width - base_width };
                } else if n > 0 {
                    widths[*start_idx] = *width;
                }
            }
            BreakToken::Space { idx, width, condense_base, .. } => {
                widths[*idx] = *width;
                naturals[*idx] = Some(*condense_base);
            }
            BreakToken::DiscretionaryHyphen { idx, width, .. } => hyphens[*idx] = *width,
            BreakToken::Tab { .. } | BreakToken::LineBreak { .. } => {}
        }
    }
    for index in 0..count {
        let ch = text[index];
        let at = para.char_offsets.get(index).copied().unwrap_or(raw);
        raw = at + Paragraph::char_stream_len(ch);
        let id = shape_at(at);
        let shape = styles.char_styles.get(id as usize);
        let control = match projection.marks[index] {
            Mark::Control(control) | Mark::Text(_, control) => control.map(|control| &source.controls[control]),
        };
        let code = match (projection.marks[index], control) {
            (_, Some(Control::SectionDef(_) | Control::ColumnDef(_))) => SECTION,
            (_, Some(Control::Field(_))) => FIELD_BEGIN,
            (_, Some(Control::Footnote(_) | Control::Endnote(_))) => NOTE,
            (_, Some(object)) if crate::renderer::page_placement_list::control_common(object).is_some() => OBJECT,
            (_, Some(_)) => CONTROL,
            // 부호 목록에 없는 자리는 필드 끝이다. 제목 차례 표시가 든 문단에서는 가르지 못해 보통 부호로 둔다.
            (Mark::Control(None), _) if para.title_marks.is_empty() => FIELD_END,
            (Mark::Control(_), _) => CONTROL,
            (Mark::Text(source_index, _), _) => match ch {
                '\u{0015}' => CONTROL,
                '\u{00AD}' if soft_hyphen => HYPHEN,
                '\u{00A0}' if source.nb_space_is_control_at(source_index) => BOUND_BLANK,
                '\u{2007}' if para.literal_figure_spaces.binary_search(&index).is_err() => FIXED_BLANK,
                _ => u32::from(ch),
            },
        };
        let mut item = Item { raw: at, code, border: shape.map_or(0, |shape| shape.border_fill_id), ..Item::default() };
        let inline = controls.iter().find(|control| control.char_position == index);
        // 앞 글자의 언어를 잇는 셈은 모든 글자가 거친다.
        let slot_lang = char_lang_slot(ch, &mut lang, punct_latin_slot(styles, id));
        // ── 폭 ──
        if code >= 0x20 {
            let enclosing = matches!(ch, '\u{20D0}'..='\u{20FF}');
            let slot =
                if enclosing { 5 } else { super::super::punctuation_slots::metric_slot(ch, slot_lang, styles, id) };
            let percent = shape.map_or(0, |shape| spacing_percent(shape, slot));
            let script = shape.is_some_and(|shape| shape.superscript || shape.subscript);
            // 보충 기호는 표시 글자가 아니라 원래 글자의 글리프 폭이고, 첨자의 자간은 줄인 크기의 폭에서 센다.
            // 전각 공백은 앞 글자가 아니라 기호 슬롯의 글꼴로 잰다(공개 문서 `issue9239` 캡션 안 표 34칸 — 기호 슬롯 한컴바탕의 전각 공백은 0.5em).
            let own = super::super::verified_pua_replay_scalar(ch).is_some() || ch == '\u{3000}';
            let natural = if crate::renderer::conjoining_jamo::is_mark(ch) {
                // 초성 없이 놓인 가운뎃소리·끝소리는 글꼴과 상관없이 나아가지 않는다(한/글 2022 실측 `q66`: U+119E, 글꼴 셋 9).
                0.0
            } else if enclosing {
                // 기호용 결합 부호는 기호 슬롯의 글꼴로 잰다 — HFT 면 제 글자(⃝·⃞ 는 전각), TTF 면 나아가지 않는다(실측 `q66`, 공개 문서
                // `issue8382`).
                let hft = shape.is_some_and(|shape| shape.source_hft_for_lang(5));
                if hft { f64::from(glyph_width(styles, id, 5, ch, dpi)) * dpi / 7200.0 } else { 0.0 }
            } else if own || (script && percent != 0 && naturals[index].is_none()) {
                let mut style = unbounded(scope.try_style(styles, id, slot_lang, index, &Unbounded));
                style.letter_spacing = 0.0;
                if let Some(latin) = style.ascii_punct_latin.as_mut() {
                    latin.letter_spacing = 0.0;
                }
                let mut bytes = [0u8; 4];
                estimate_text_width_unrounded(ch.encode_utf8(&mut bytes), &style)
            } else {
                naturals[index].unwrap_or(widths[index] - spacing[index])
            };
            item.width = hu(natural, dpi);
            // 글꼴 공백폭을 안 쓰는 빈칸은 한글 슬롯 크기의 절반 — 첨자도 줄이지 않은 글자 크기로 센다.
            if let (' ', Some(shape)) = (ch, shape.filter(|shape| shape.font_space_em.is_none())) {
                let ratio = (shape.ratio_for_lang(0) * 100.0).round() as i32;
                item.width = mul_div(hu(shape.font_size_for_lang(0), dpi) / 8, ratio, 100) * 4;
            }
            item.spacing = tracked(item.width, percent);
        } else if matches!(code, BOUND_BLANK | FIXED_BLANK) {
            // 묶음 빈칸은 글자 크기의 절반, 고정폭 빈칸은 4분의 1(한글 슬롯의 상대 크기·장평). 자간은 고정폭 빈칸만 받는다(영문 슬롯).
            if let Some(shape) = shape {
                let size = hu(shape.font_size_for_lang(0), dpi);
                let ratio = (shape.ratio_for_lang(0) * 100.0).round() as i32;
                let unit = if code == BOUND_BLANK { size / 8 } else { size / 16 };
                item.width = mul_div(unit, ratio, 100) * 4;
                if code == FIXED_BLANK {
                    item.spacing = tracked(item.width, spacing_percent(shape, 1));
                }
            }
        } else if code == HYPHEN {
            item.hyphen = hu(hyphens[index], dpi);
        } else if let (Mark::Text(..), Some(Control::AutoNumber(number))) = (projection.marks[index], control) {
            // 본문의 토큰 고침은 자리표를 다시 찾는데, 부호마다 한 자리를 끼운 이 사본에서는 앞의 부호를 짚는다. 여기는 그 부호의 항목이다.
            item.width = auto_number_width(number, styles, id, dpi).unwrap_or_else(|| hu(widths[index], dpi));
        } else if !matches!(code, TAB | LINE_FEED) {
            item.width = inline.map_or_else(|| hu(widths[index], dpi), |control| control.width_hwp);
        }
        // 줄 상자 높이에 드는 항목: 글자와 글자에 준하는 부호(탭·줄바꿈·하이픈·빈칸), 필드의 시작과 끝, 각주·미주 부호, 자동 번호,
        // 글자 겹침, 글자처럼 개체. 책갈피·새 번호·감추기·쪽 번호 위치·찾아보기·머리말·숨은 설명·단 정의·떠 있는 개체는 아니다
        // (한/글 2022 실측 `rv4`·`rv8`·`sg4`·`sg6`).
        let char_like = matches!(
            code,
            TAB | LINE_FEED | HYPHEN | BOUND_BLANK | FIXED_BLANK | FIELD_BEGIN | FIELD_END | NOTE
        );
        item.placed = code >= 0x20
            || char_like
            || matches!(control, Some(Control::AutoNumber(_) | Control::CharOverlap(_)));
        // ── 높이 ──
        item.object = control.is_some_and(Control::is_treat_as_char_object) || matches!(control, Some(Control::Ruby(_)));
        item.placed |= item.object;
        if let (true, Some(control), Some(slot)) = (item.object, control, inline) {
            item.height = slot.height_hwp;
            match slot.baseline_distance_hwp {
                Some(baseline) => item.baseline = baseline,
                None => item.percent = if styles.flow_options.bottom_object_baseline { 100 } else { 85 },
            }
            let counts = matches!(control, Control::Ruby(_))
                || inline_control_spacing_height_hwp(control, item.height).is_some();
            item.spacing_height = (!counts).then(|| size_of(id));
        } else if code >= 0x20 {
            match word_line_metrics::text_item_metrics_in(para, styles, id, Some(ch), true, dpi) {
                Some((height, baseline)) => (item.height, item.baseline) = (height, baseline),
                None => {
                    item.height = size_of(id);
                    item.baseline = mul_div(item.height, 85, 100);
                }
            }
        } else {
            control_metrics(&mut item, id);
            // 떠 있는 개체의 기준 문자도 줄 간격에 들게 한 개체가 아니면 위 테두리 몫을 간격 기준에서 뺀다(공개 문서 `issue5734`: 1,128 → 660).
            if let (OBJECT, Some(control)) = (code, control) {
                let counts = crate::renderer::page_placement_list::control_common(control)
                    .is_some_and(|common| common.affect_line_spacing);
                item.spacing_height = (!counts).then(|| size_of(id));
            }
        }
        out.push(item);
    }
    let end = para.char_count.saturating_sub(1).max(if para.char_offsets.is_empty() { raw } else { 0 });
    let id = shape_at(end);
    let mut last = Item {
        raw: end,
        code: PARAGRAPH_END,
        border: styles.char_styles.get(id as usize).map_or(0, |shape| shape.border_fill_id),
        ..Item::default()
    };
    control_metrics(&mut last, id);
    out.push(last);
    out
}

/// 머리표가 차지하는 폭과 높이. 너비를 글자에 맞추지 않는 글머리표의 칸은 글리프 폭이 아니라 글자 크기(라틴 글자면
/// 절반)이고, 높이는 머리 글자 모양의 크기 — 없으면 문단 끝 글자 모양의 크기다.
fn marker(para: &Paragraph, styles: &ResolvedStyleSet, dpi: f64) -> Option<Marker> {
    use crate::model::paragraph::NumberingMarker;
    let style = styles.para_styles.get(usize::from(para.para_shape_id))?;
    if style.head_type == HeadType::None {
        return None;
    }
    let end = find_active_char_shape(&para.char_shapes, para.char_count.saturating_sub(1));
    // 머리 모양이 글자 모양을 고르지 않으면 머리표는 첫 글자가 아니라 **문단 끝** 글자 모양으로 잰다 — 높이와 폭이 같은
    // 함수로 고른다. 한/글 새 줄: 글 12pt·끝 10pt 인 글머리표(`issue6782`)는 뒤 줄 자리가 1,800 이 아니라 1,500, 글 12pt·끝 14pt
    // (`issue10528`)는 2,100, 글 11pt·끝 10pt 인 번호(`issue10447`)는 10pt 의 폭이다.
    let para = &Paragraph {
        para_shape_id: para.para_shape_id,
        char_count: para.char_count,
        char_shapes: vec![CharShapeRef { start_pos: 0, char_shape_id: end }],
        numbering_marker: para.numbering_marker.clone(),
        ..Default::default()
    };
    let geometry = crate::renderer::layout::list_marker_geometry(para, styles)?;
    let mut area = geometry.area_px;
    let bullet = (style.head_type == HeadType::Bullet)
        .then(|| crate::renderer::layout::bullet_marker_text(style, styles))
        .flatten();
    let head = match (&bullet, &para.numbering_marker) {
        (Some((_, head)), _) => Some(*head),
        (None, NumberingMarker::Text(_, head)) => Some(*head),
        _ => None,
    };
    if let Some(head) = head.filter(|head| bullet.is_some() && head.attr & (1 << 2) == 0) {
        let source = style.numbering_id.checked_sub(1).and_then(|id| styles.bullets.get(usize::from(id)));
        let latin = source.is_some_and(|bullet| hangul_word_char(bullet.bullet_char));
        let size = geometry.line_font_size_px;
        let unit = |value: i16| hwpunit_to_px(i32::from(value), crate::renderer::DEFAULT_DPI);
        let distance = if head.attr & (1 << 4) != 0 {
            unit(head.text_distance)
        } else {
            size * f64::from(head.text_distance) / 100.0
        };
        let cell = if latin { size / 2.0 } else { size };
        area = (cell + unit(head.width_adjust) + distance).max(0.0);
    }
    let size_of = |id: u32| styles.char_styles.get(id as usize).map(|style| hu(style.font_size, dpi)).filter(|s| *s > 0);
    let own = head.map(|head| head.char_shape_id).filter(|id| *id != u32::MAX).and_then(|id| {
        // 0 은 참조 없음으로 적는 기본 머리 모양이라 글자 모양을 안 고른 것으로 본다(글머리표). 번호는 적힌 대로다.
        (bullet.is_none() || id != 0).then(|| size_of(if (id as usize) < styles.char_styles.len() { id } else { 0 })).flatten()
    });
    let height = geometry.marker_visible.then(|| own.or_else(|| size_of(end)).unwrap_or(0)).unwrap_or(0);
    let (area, indent) = (hu(area, dpi), hu(style.indent, dpi).max(0));
    let hangs = head.is_some_and(|head| head.attr & (1 << 3) != 0);
    let (lead, rest) = if hangs { ((indent - area).max(0), (area - indent).max(0)) } else { (indent, 0) };
    Some(Marker { area, lead, rest, height })
}

/// 문단의 글자 모양이 하나인가. 한/글은 이어진 같은 글자 모양을 한 구간으로 합치고 글자 없는 구간을 두지 않는다.
fn single_char_shape(para: &Paragraph) -> bool {
    let shapes = &para.char_shapes;
    let mut ids = shapes.iter().enumerate().filter_map(|(index, shape)| {
        let next = shapes.get(index + 1).map_or(para.char_count.max(1), |next| next.start_pos);
        (shape.start_pos < next).then_some(shape.char_shape_id)
    });
    let first = ids.next();
    ids.all(|id| Some(id) == first)
}

/// 문단의 항목과 줄마다 묻는 성질을 모은다. `width`·`minimum_width` = 틀의 폭과 최소 폭.
fn lines_of<'a>(
    para: &Paragraph,
    styles: &'a ResolvedStyleSet,
    dpi: f64,
    options: FillOptions<'_>,
    width: i32,
    minimum_width: i32,
) -> Lines<'a> {
    let projection = project(&lean(para));
    let style = styles.para_styles.get(usize::from(para.para_shape_id));
    let px = |px: f64| hu(px, dpi);
    let (margin_left, margin_right) = style.map_or((0, 0), |s| (px(s.margin_left), px(s.margin_right)));
    Lines {
        items: items(para, &projection, styles, &options, dpi),
        styles,
        style,
        dpi,
        squeeze: options.no_soft_wrap || style.is_some_and(|style| style.line_wrap_squeeze),
        keep: style.is_some_and(|style| style.line_wrap_keep),
        latin_by_char: style.is_some_and(|style| style.english_break_unit == 2),
        by_char: style.is_some_and(|style| style.korean_break_unit == 1),
        condense: style.map_or(0, |style| i32::from(style.condense_min_space)),
        indent: style.map_or(0, |style| px(style.indent)),
        marker: marker(para, styles, dpi),
        minimum_width,
        column_width: options
            .column
            .filter(|_| !styles.flow_options.range_by_margins)
            .unwrap_or(width + if styles.flow_options.range_by_margins { 0 } else { margin_left + margin_right }),
        margin_left,
    }
}

/// [hwpx-cowork] 2026-12-26 줄을 채우지 않고 집계만 한 줄의 높이·기준선·간격. 줄은 원시 자리 `from` 에서 `until` 앞까지(없으면 문단 끝까지)다. 이미 있는
/// 저장 줄에서 글자처럼 개체의 크기만 바뀌었을 때 그 줄의 값을 채움과 같은 식으로 다시 낸다(`tac_host_rows`).
pub(crate) fn row_metrics(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    dpi: f64,
    from: u32,
    until: Option<u32>,
    inline: &[(u16, i32, i32)],
) -> Option<FrameRowMetrics> {
    if !list_fill_supported(para) {
        return None;
    }
    let lines = lines_of(para, styles, dpi, FillOptions { inline, ..Default::default() }, 0, 0);
    let at = |raw: u32| lines.items.partition_point(|item| item.raw < raw);
    let (start, end) = (at(from), until.map_or(lines.items.len(), at));
    (start < end).then(|| lines.metrics(start, end, from == 0))
}

/// 줄 고리를 줄마다 되부르는 꼴 — 물리 줄 하나를 틀에 확정할 때마다 `on_row(틀, 줄 번호, 문단 끝)` 을 부르고, `Stop` 이면 거기서
/// 멈춘다. 받은 쪽은 `LayoutFrame::settle_last_row` 로 다음 줄 위끝을 고칠 수 있다.
pub(crate) fn fill_rows(
    para: &Paragraph,
    frame: &mut LayoutFrame,
    styles: &ResolvedStyleSet,
    dpi: f64,
    from: FillFrom,
    options: FillOptions<'_>,
    on_row: &mut dyn FnMut(&mut LayoutFrame, usize, bool) -> FillStep,
) -> RowsEnd {
    if !list_fill_supported(para) {
        return RowsEnd::Unusable;
    }
    let lines = lines_of(para, styles, dpi, options, frame.horizontal.end - frame.horizontal.start, frame.minimum_width);
    let items = &lines.items;
    let end = items.len() - 1;
    let single_shape = single_char_shape(para);
    let head = from.head;
    if !head {
        // 빈 앵커 줄 특례는 문단의 0번째 줄에만 있다.
        frame.empty_anchor_exclusion = None;
    }
    let first_row = frame.row_count();
    let checkpoint = frame.append_checkpoint();
    let tag = LineSeg::TAG_IMPLEMENTATION_PROPERTY;
    let mut at = items.partition_point(|item| item.raw < from.utf16).min(end);
    loop {
        let line0 = head && frame.row_count() == first_row;
        let (height, range_end) = lines.line_range(at, line0, single_shape);
        let lanes = frame.carve(height).to_vec();
        // 밀림 상태 2: 깎은 뒤 이 상태면 줄을 짓지 않고 끝낸다.
        if frame.push() == Some(Push::Next) {
            return RowsEnd::Pushed;
        }
        if !frame.carved_row_is_usable() {
            frame.restore_owned_append_checkpoint(checkpoint);
            return RowsEnd::Unusable;
        }
        let retry = frame.next_geometry_event.filter(|event| *event > frame.top);
        let mut segments = Vec::with_capacity(lanes.len());
        let (mut p, mut row_end, mut filled) = (at, false, false);
        for (index, lane) in lanes.into_iter().enumerate() {
            let raw = |p: usize| if p == 0 && line0 { 0 } else { items[p.min(end)].raw };
            let start = raw(p);
            if !row_end {
                let room = lines.room(&lane, index, line0, retry.is_none());
                // 머리표와 들여쓰기만으로 찬 조각은 비운다.
                let blocked = room.line0 && !room.must && lines.marker.is_some() && index == 0 && room.avail <= 0;
                let piece = if blocked {
                    Piece { next: p, row_end: false, empty: true }
                } else {
                    lines.fill_piece(p, range_end, room)
                };
                if !piece.empty {
                    (p, row_end, filled) = (piece.next, piece.row_end, true);
                    let hyphen = if items[p - 1].code == HYPHEN { LineSeg::TAG_AUTO_HYPHENATION } else { 0 };
                    segments.push(RowSegment::new(start..raw(p), lane, tag | room.tag | hyphen));
                    continue;
                }
            }
            segments.push(RowSegment::new(start..start, lane, tag | LineSeg::TAG_EMPTY_SEGMENT));
        }
        if !filled {
            // 어느 조각에도 첫 항목이 안 들면 그 줄은 개체가 제안한 다음 y 에서 다시 깎는다.
            match retry {
                Some(event) => {
                    frame.top = event;
                    continue;
                }
                None => {
                    frame.restore_owned_append_checkpoint(checkpoint);
                    return RowsEnd::Unusable;
                }
            }
        }
        let finished = p > end;
        if p <= at {
            // 한 항목도 나아가지 못했다 — 규칙대로면 오지 않는다.
            frame.restore_owned_append_checkpoint(checkpoint);
            return RowsEnd::Unusable;
        }
        let metrics = lines.metrics(at, p, line0);
        let Some(row) = frame.commit_carved_row(metrics, segments) else {
            frame.restore_owned_append_checkpoint(checkpoint);
            return RowsEnd::Unusable;
        };
        at = p;
        let step = on_row(frame, row, finished);
        if step == FillStep::Stop {
            return RowsEnd::Stopped;
        }
        if finished {
            return RowsEnd::Finished;
        }
    }
}

/// 줄마다 되부르는 채움(`fill_rows`)의 규칙. 한/글 근거는 자리마다 적었다(`q…` = 한/글 2022 실측 시험지).
#[cfg(test)]
mod fill_rows_tests {
    use super::*;
    use crate::model::shape::TextWrap;
    use crate::renderer::layout_frame::PhysicalRow;
    use crate::renderer::line_pieces::{CarveRecord, TextFlow};
    use crate::renderer::list_layout::{Blocker, ObjKey, Wrap};
    use crate::renderer::style_resolver::{ResolvedCharStyle, ResolvedParaStyle};

    const DPI: f64 = 96.0;
    const WIDTH: i32 = 12_000;
    const TOP: FillFrom = FillFrom { utf16: 0, head: true };

    fn styles(para: ResolvedParaStyle) -> ResolvedStyleSet {
        let char_style = |font_size| ResolvedCharStyle { font_size, ratio: 1.0, ..Default::default() };
        ResolvedStyleSet {
            char_styles: vec![char_style(12.0), char_style(24.0)],
            para_styles: vec![para],
            ..Default::default()
        }
    }

    fn paragraph(text: &str) -> Paragraph {
        let mut at = 0;
        let char_offsets = text
            .chars()
            .map(|ch| {
                let offset = at;
                at += Paragraph::char_stream_len(ch);
                offset
            })
            .collect();
        Paragraph {
            text: text.into(),
            char_offsets,
            char_count: at + 1,
            char_shapes: vec![CharShapeRef { start_pos: 0, char_shape_id: 0 }],
            ..Default::default()
        }
    }

    /// 글자 `at` 앞에 부호 하나(8유닛)를 끼운다.
    fn insert_control(para: &mut Paragraph, at: usize, control: Control) {
        for offset in &mut para.char_offsets[at..] {
            *offset += CTRL_CHAR_CODE_UNITS;
        }
        para.char_count += CTRL_CHAR_CODE_UNITS;
        para.controls.push(control);
    }

    fn table(treat_as_char: bool) -> Control {
        let mut table = crate::model::table::Table::default();
        table.common.treat_as_char = treat_as_char;
        table.common.text_wrap = TextWrap::TopAndBottom;
        (table.common.width, table.common.height) = (3_000, 777);
        Control::Table(Box::new(table))
    }

    fn frame(top: i32) -> LayoutFrame {
        ParagraphBox::content(0..WIDTH).frame(top)
    }

    fn blocker(y: i32, h: i32, more: bool) -> CarveRecord {
        let key = ObjKey { para: 0, control: 0 };
        let blocker = Blocker { key, x: 0, y, w: WIDTH, h, wrap: Wrap::TopBottom, more };
        CarveRecord::from_blocker(&blocker, TextFlow::BothSides).unwrap()
    }

    fn fill(
        para: &Paragraph,
        frame: &mut LayoutFrame,
        styles: &ResolvedStyleSet,
        from: FillFrom,
        options: FillOptions<'_>,
        on_row: &mut dyn FnMut(&mut LayoutFrame, usize, bool) -> FillStep,
    ) -> RowsEnd {
        fill_rows(para, frame, styles, DPI, from, options, on_row)
    }

    fn rows(frame: &LayoutFrame) -> Vec<PhysicalRow> {
        (0..frame.row_count()).map(|index| frame.row(index).unwrap().clone()).collect()
    }

    fn fill_all(para: &Paragraph, styles: &ResolvedStyleSet, options: FillOptions<'_>) -> Vec<PhysicalRow> {
        let mut frame = frame(0);
        let mut ends = Vec::new();
        let end = fill(para, &mut frame, styles, TOP, options, &mut |_, row, last| {
            ends.push((row, last));
            FillStep::Next
        });
        assert_eq!(end, RowsEnd::Finished, "{:?}", para.text);
        // 줄마다 한 번, 문단 끝 표지는 마지막 줄에만.
        let count = frame.row_count();
        assert_eq!(ends, (0..count).map(|row| (row, row + 1 == count)).collect::<Vec<_>>());
        // 줄 끝은 곧 다음 줄 시작이다(사이의 공백·부호가 빠지지 않는다).
        let rows = rows(&frame);
        for pair in rows.windows(2) {
            assert_eq!(end_of(&pair[0]), pair[1].segments()[0].text_range.start, "{:?}", para.text);
        }
        rows
    }

    fn end_of(row: &PhysicalRow) -> u32 {
        row.segments().last().unwrap().text_range.end
    }

    /// 어느 줄에서 다시 시작해도 처음부터 지은 줄과 같다.
    fn assert_resumes(para: &Paragraph, styles: &ResolvedStyleSet, options: FillOptions<'_>) -> usize {
        let whole = fill_all(para, styles, options);
        for at in 1..whole.len() {
            let from = FillFrom { utf16: end_of(&whole[at - 1]), head: false };
            let mut frame = frame(whole[at].metrics().vertical_pos);
            let end = fill(para, &mut frame, styles, from, options, &mut |_, _, _| FillStep::Next);
            assert_eq!(end, RowsEnd::Finished);
            assert_eq!(rows(&frame), whole[at..], "{:?} 줄 {at} 부터", para.text);
        }
        whole.len()
    }

    // 글자 겹침의 폭은 바탕 글자와 겹친 글자 가운데 가장 넓은 것이고 자간은 안 붙는다. 첫 빈칸에서 끊기고, 바탕 없는 한자 조합 기호는 0
    // (한/글 2022 실측 `q61`·`q64`).
    #[test]
    fn an_overlap_is_as_wide_as_its_widest_glyph() {
        use crate::model::control::CharOverlap;
        let mut styles = styles(ResolvedParaStyle::default());
        styles.char_styles[0].letter_spacing = -2.0;
        let width = |chars: &str, border_type: u8, expansion: u8| {
            let overlap = CharOverlap { chars: chars.chars().collect(), border_type, expansion, ..Default::default() };
            overlap_width(&overlap, &styles, 0, DPI)
        };
        let plain = |ch: char| glyph_width(&styles, 0, detect_lang_category(ch), ch, DPI);
        assert!(plain('1') < plain('가'));
        assert_eq!(width("1", 0, 1), plain('1'));
        assert_eq!(width("123", 0, 1), plain('1'));
        assert_eq!(width("1가", 0, 1), plain('가'));
        assert_eq!(width("1 가", 0, 1), plain('1'));
        assert_eq!(width("1", 0, 0), plain('\u{3000}').max(plain('1')));
        assert_eq!(width("1", 3, 1), plain('□').max(plain('1')));
        assert_eq!((width("", 0, 1), width("⿰가나", 0, 1)), (0, 0));
        assert_eq!(width("⿰가나", 3, 1), plain('□').max(plain('⿰')).max(plain('가')));
    }

    // 각주 부호의 폭은 줄이지 않은 크기로 잰 글자 폭의 0.75배이고, 첨자 글자 모양이면 첨자 폭에서 센다(한/글 2022 실측 `q65`).
    #[test]
    fn a_note_mark_in_a_script_run_is_measured_at_the_script_size() {
        use crate::model::footnote::Footnote;
        let mut styles = styles(ResolvedParaStyle::default());
        styles.char_styles[1] = ResolvedCharStyle { superscript: true, ..styles.char_styles[0].clone() };
        let width = |shape: u32| {
            let mut para = paragraph("가");
            para.char_shapes[0].char_shape_id = shape;
            let note = Footnote { number: 12, after_decoration_letter: 41, ..Default::default() };
            insert_control(&mut para, 1, Control::Footnote(Box::new(note)));
            let glyphs: i32 = "12)".chars().map(|ch| glyph_width(&styles, shape, 1, ch, DPI)).sum();
            let mark = crate::renderer::layout::note_marker_list_advance_px(&para, &styles, 0).unwrap();
            (hu(mark, DPI), mul_div(glyphs, 3, 4))
        };
        let (plain, script) = (width(0), width(1));
        assert_eq!((plain.0, script.0), (plain.1, script.1));
        assert!(script.0 < plain.0);
    }

    const KOREAN: &str = "가나다 라마바사 아자차카 타파하 가나다라 마바사아자차 카타파하 가나 다라마바 사아자차카타";
    const MIXED: &str = "한글 with English words, 1234567890 and 가나다😀라마바사 끝 supercalifragilisticexpialidocious 다";

    #[test]
    fn a_fill_resumed_at_any_line_repeats_the_whole_fill() {
        let para_styles = [
            ResolvedParaStyle::default(),
            ResolvedParaStyle { indent: 20.0, ..Default::default() },
            ResolvedParaStyle { indent: -20.0, alignment: crate::model::style::Alignment::Justify, ..Default::default() },
            ResolvedParaStyle { condense_min_space: 25, korean_break_unit: 1, ..Default::default() },
        ];
        for style in para_styles {
            let styles = styles(style);
            let options = FillOptions::default();
            for text in [KOREAN, MIXED] {
                assert!(assert_resumes(&paragraph(text), &styles, options) >= 3);
            }
            assert!(assert_resumes(&paragraph("가나\t다라\n\n마바사\n"), &styles, options) >= 4);
            // 원시 자리가 없는 문단은 글자 폭으로 센다.
            let bare = Paragraph { char_offsets: Vec::new(), ..paragraph(MIXED) };
            assert!(assert_resumes(&bare, &styles, options) >= 3);
        }
    }

    #[test]
    fn a_fill_resumes_past_control_gaps_and_inline_objects() {
        let styles = styles(ResolvedParaStyle::default());
        let mut para = paragraph(KOREAN);
        insert_control(&mut para, 0, table(false));
        insert_control(&mut para, 12, table(true));
        insert_control(&mut para, 13, table(true));
        insert_control(&mut para, 30, table(false));
        let inline = [(1u16, 5_000, 4_000), (2, 11_000, 2_500)];
        let options = FillOptions { inline: &inline, ..Default::default() };
        assert!(assert_resumes(&para, &styles, options) >= 4);
        let heights: Vec<i32> =
            fill_all(&para, &styles, options).iter().map(|row| row.metrics().line_height).collect();
        assert!(heights.contains(&4_000) && heights.contains(&2_500), "{heights:?}");
    }

    #[test]
    fn stopping_keeps_the_rows_already_taken() {
        let styles = styles(ResolvedParaStyle::default());
        let para = paragraph(KOREAN);
        let whole = fill_all(&para, &styles, FillOptions::default());
        let mut frame = frame(0);
        let end = fill(&para, &mut frame, &styles, TOP, FillOptions::default(), &mut |_, row, _| {
            if row == 1 { FillStep::Stop } else { FillStep::Next }
        });
        assert_eq!(end, RowsEnd::Stopped);
        assert_eq!(rows(&frame), whole[..2]);
    }

    // 본문 껍데기와 목록 목적이 개체 없는 문단에서는 같은 줄을 낸다.
    #[test]
    fn a_plain_paragraph_gets_the_same_rows_as_the_body_route() {
        let styles = styles(ResolvedParaStyle { indent: 20.0, ..Default::default() });
        for text in ["", KOREAN, MIXED, "가나\n다라"] {
            let para = paragraph(text);
            let mut body = frame(0);
            assert!(layout_paragraph_in_frame(&para, &mut body, &styles, DPI).is_some());
            let list = fill_all(&para, &styles, FillOptions::default());
            // 줄 끝만 다를 수 있다(본문은 넘친 공백을 건너뛴다).
            let shape = |rows: &[PhysicalRow]| -> Vec<_> {
                let segments = |row: &PhysicalRow| -> Vec<_> {
                    row.segments().iter().map(|s| (s.text_range.start, s.horizontal.clone(), s.source_tag)).collect()
                };
                rows.iter().map(|row| (row.metrics(), row.body(), row.box_height(), segments(row))).collect()
            };
            assert_eq!(shape(&list), shape(&rows(&body)), "{text:?}");
        }
    }

    // 저장 줄은 보지 않는다 — 있어도 없는 문단과 같은 줄이다.
    #[test]
    fn stored_rows_do_not_change_the_list_fill() {
        let styles = styles(ResolvedParaStyle { indent: 20.0, ..Default::default() });
        let mut para = paragraph(KOREAN);
        insert_control(&mut para, 5, table(true));
        let inline = [(0u16, 5_000, 4_000)];
        let options = FillOptions { inline: &inline, ..Default::default() };
        let fresh = fill_all(&para, &styles, options);
        para.line_segs = vec![LineSeg { line_height: 900, segment_width: 100, ..Default::default() }];
        assert_eq!(fill_all(&para, &styles, options), fresh);
    }

    // 줄 간격 기준에 드는 개체 높이는 대역이 아니라 원래 개체의 속성(affectLSpacing)을 따른다.
    #[test]
    fn the_stand_in_keeps_the_objects_own_spacing_rule() {
        let styles = styles(ResolvedParaStyle::default());
        let spacing = |affects: bool| {
            let mut para = paragraph("가");
            let mut object = table(true);
            if let Control::Table(table) = &mut object {
                table.common.affect_line_spacing = affects;
            }
            insert_control(&mut para, 0, object);
            let inline = [(0u16, 5_000, 4_000)];
            let rows = fill_all(&para, &styles, FillOptions { inline: &inline, ..Default::default() });
            assert_eq!((rows.len(), rows[0].metrics().line_height), (1, 4_000));
            rows[0].metrics().line_spacing
        };
        assert!(spacing(true) > spacing(false));
    }

    // 한/글 2022 실측 `q03 a-CELL`·`j`: 표가 일부라도 들어간 조각에서 빈 앵커 줄은 폭 0 으로 소비되고, 글 있는 앵커(`c-texthost-CELL`)는
    // 앵커 줄째 다음 조각으로 간다.
    #[test]
    fn an_empty_anchor_stays_but_a_text_anchor_moves_on() {
        let styles = styles(ResolvedParaStyle::default());
        let mut empty = paragraph("");
        insert_control(&mut empty, 0, table(false));
        let run = |para: &Paragraph, own: Option<usize>, from: FillFrom| {
            let mut frame = frame(500);
            frame.blockers = vec![blocker(500, 30_000, true)];
            frame.empty_anchor_exclusion = own;
            let end = fill(para, &mut frame, &styles, from, FillOptions::default(), &mut |_, _, _| FillStep::Next);
            (end, frame)
        };
        let (end, frame) = run(&empty, Some(0), TOP);
        assert_eq!((end, frame.push(), frame.row_count()), (RowsEnd::Finished, Some(Push::Down), 1));
        let row = frame.row(0).unwrap();
        assert_eq!((row.metrics().vertical_pos, row.segments()[0].horizontal.clone()), (500, 0..0));

        // 글 있는 앵커와 남의 표: 줄을 짓지 않는다.
        for (para, own, from) in [
            (&paragraph("가나"), None, TOP),
            (&empty, None, TOP),
            // 특례는 문단의 0번째 줄에만 있다.
            (&empty, Some(0), FillFrom { utf16: 8, head: false }),
        ] {
            let (end, frame) = run(para, own, from);
            assert_eq!((end, frame.push(), frame.row_count()), (RowsEnd::Pushed, Some(Push::Next), 0));
        }
    }

    // 다 놓인 자리차지 개체는 빈 앵커 줄도 글 줄도 밀림 1 이다: 빈 앵커는 제자리 폭 0, 글은 개체 아래.
    #[test]
    fn a_finished_object_only_pushes_text_down() {
        let styles = styles(ResolvedParaStyle::default());
        let mut frame = frame(500);
        frame.blockers = vec![blocker(500, 3_000, false)];
        let end =
            fill(&paragraph("가"), &mut frame, &styles, TOP, FillOptions::default(), &mut |_, _, _| FillStep::Next);
        assert_eq!((end, frame.push()), (RowsEnd::Finished, Some(Push::Down)));
        let row = frame.row(0).unwrap();
        assert_eq!((row.metrics().vertical_pos, row.segments()[0].horizontal.clone()), (3_500, 0..WIDTH));
    }

    // 문단 가운데 줄이 '더 있음' 표에 걸리면 앞줄은 이 조각에 남고, 다음 조각은 그 줄부터 이어진다.
    #[test]
    fn a_push_in_mid_paragraph_hands_the_rest_to_the_next_piece() {
        let styles = styles(ResolvedParaStyle::default());
        let para = paragraph(KOREAN);
        let whole = fill_all(&para, &styles, FillOptions::default());
        let y = whole[2].metrics().vertical_pos;
        let mut head = frame(0);
        head.blockers = vec![blocker(y, 9_000, true)];
        let mut taken = 0;
        let end = fill(&para, &mut head, &styles, TOP, FillOptions::default(), &mut |_, _, _| {
            taken += 1;
            FillStep::Next
        });
        assert_eq!((end, taken), (RowsEnd::Pushed, 2));
        assert_eq!(rows(&head), whole[..2]);

        let mut tail = frame(0);
        let from = FillFrom { utf16: end_of(&whole[1]), head: false };
        let end = fill(&para, &mut tail, &styles, from, FillOptions::default(), &mut |_, _, _| FillStep::Next);
        assert_eq!(end, RowsEnd::Finished);
        assert_eq!(tail.row_count(), whole.len() - 2);
        for (moved, original) in rows(&tail).iter().zip(&whole[2..]) {
            assert_eq!(moved.metrics().vertical_pos, original.metrics().vertical_pos - y);
            assert_eq!(moved.segments(), original.segments());
        }
    }

    // 받은 쪽이 고친 다음 줄 위끝에서 이어 깎는다 — 옮긴 자리에 개체가 있으면 그 개체를 만난다.
    #[test]
    fn the_receiver_moves_the_next_line() {
        let styles = styles(ResolvedParaStyle::default());
        let para = paragraph(KOREAN);
        let whole = fill_all(&para, &styles, FillOptions::default());
        let mut frame = frame(0);
        frame.next_y_grid = 1_200;
        frame.blockers = vec![blocker(20_000, 1_000, false)];
        let end = fill(&para, &mut frame, &styles, TOP, FillOptions::default(), &mut |frame, row, _| {
            if row == 0 {
                frame.settle_last_row(20_100);
            }
            FillStep::Next
        });
        assert_eq!(end, RowsEnd::Finished);
        assert_eq!(frame.row(0).unwrap().metrics().vertical_pos, 20_100 - whole[0].pitch());
        // 20,100 → 격자 20,400 → 개체 아래 21,000 → 격자 21,600.
        assert_eq!(frame.row(1).unwrap().metrics().vertical_pos, 21_600);
        assert_eq!(frame.row(1).unwrap().segments(), whole[1].segments());
    }

    #[test]
    fn at_most_two_overflowing_blanks_hang_on_a_line() {
        let styles = styles(ResolvedParaStyle::default());
        let lines = |text: &str| {
            let para = paragraph(text);
            let rows = fill_all(&para, &styles, FillOptions::default());
            assert_eq!(end_of(rows.last().unwrap()), para.char_count - 1, "{text:?}");
            rows.len()
        };
        // 폭 12,000 에 900 글자 열셋(11,700) — 한/글 2022 실측 q29: 낱말 뒤에서 처음 넘친 공백은 둘까지 매달리고 셋째부터 새 줄이다.
        // 문단 끝이어도 같다. 묶음을 넘는 수의 줄은 같은 규칙으로 되풀이된다.
        let full = "가".repeat(13);
        assert_eq!([1, 2, 3].map(|n| lines(&format!("{full}{}", " ".repeat(n)))), [1, 1, 2]);
        assert!(lines(&format!("가나{}", " ".repeat(60))) >= 2);
        // 강제 줄바꿈 뒤의 공백은 제 줄을 갖는다.
        assert_eq!(lines(&format!("{full}\n  ")), 2);
        assert_eq!(lines("가나\n"), 2);
    }

    // 폭 12,000 에 900 글자 열셋(11,700) 뒤의 마침표, 글자 단위 나눔. '끝 마침표 정렬 안 함'(doNotAlignLastPeriod)이면 넘친 채 그 줄에 걸고, 꺼지면
    // 마침표는 줄 머리에 못 오므로 앞 글자를 데리고 내려간다. 걸 수 있는 것은 `. , ? !` 뿐이다.
    #[test]
    fn a_closing_period_hangs_only_when_the_document_lets_it() {
        let lines = |tail: &str, lets: bool| {
            let mut styles = styles(ResolvedParaStyle { korean_break_unit: 1, ..Default::default() });
            styles.flow_options.do_not_align_last_period = lets;
            starts(&fill_all(&paragraph(&format!("{}{tail}", "가".repeat(13))), &styles, FillOptions::default()))
        };
        // 폭이 좁은 `.`·`,` 는 둘째가 넘친다.
        for tail in ["..", ",,", "?", "!"] {
            assert_eq!((lines(tail, true), lines(tail, false)), (vec![0], vec![0, 12]), "{tail}");
        }
        assert_eq!((lines("。", true), lines("=", true)), (vec![0, 12], vec![0, 13]));
    }

    // 간격은 글자와 줄 간격에 들게 한 개체 가운데 가장 큰 높이 하나로 정한다 — 차례에 상관없고, 100% 미만은 음수 간격이 높이만큼 커진다.
    #[test]
    fn the_tallest_member_of_a_line_sets_its_spacing() {
        let spacing = |percent: f64, heights: &[i32]| {
            let styles = styles(ResolvedParaStyle { line_spacing: percent, ..Default::default() });
            let mut para = paragraph("가");
            for height in heights {
                let mut object = table(true);
                if let Control::Table(table) = &mut object {
                    table.common.affect_line_spacing = true;
                    table.common.height = *height as u32;
                }
                insert_control(&mut para, 0, object);
            }
            let inline: Vec<_> = heights.iter().enumerate().map(|(index, height)| (index as u16, 3_000, *height)).collect();
            let rows = fill_all(&para, &styles, FillOptions { inline: &inline, ..Default::default() });
            assert_eq!(rows.len(), 1);
            rows[0].metrics().line_spacing
        };
        assert_eq!(spacing(160.0, &[500]), spacing(160.0, &[]));
        for heights in [&[10_000][..], &[10_000, 1_000], &[1_000, 10_000]] {
            assert_eq!((spacing(160.0, heights), spacing(80.0, heights)), (6_000, -2_000), "{heights:?}");
        }
    }

    // 줄 꼬리에 못 오는 글자. ASCII 큰따옴표는 한글 앞에서 갈릴 수 있고, 방향이 있는 여는 따옴표는 못 갈린다.
    #[test]
    fn an_opening_mark_never_ends_a_line() {
        let styles = styles(ResolvedParaStyle::default());
        let stays = |ch: char| tail_forbidden(&styles, u32::from(ch));
        assert!(['(', '[', '$', '\u{20A9}', '\u{201C}', '\u{300C}'].into_iter().all(stays));
        assert!(!['가', 'A', '"'].into_iter().any(stays));
    }

    fn starts(rows: &[PhysicalRow]) -> Vec<u32> {
        rows.iter().map(|row| row.segments()[0].text_range.start).collect()
    }

    // 한/글 2022 가 저장 줄 없이 지은 공개 문서(`issue10087`·`issue10204`): 앞 공백 뒤의 낱말이 줄보다 길면 공백만 든 줄이 하나 남는다. 줄 맨 앞의
    // 긴 낱말은 바로 글자로 가른다.
    #[test]
    fn leading_blanks_keep_a_line_before_an_overlong_word() {
        let styles = styles(ResolvedParaStyle::default());
        let word = "가".repeat(20);
        assert_eq!(starts(&fill_all(&paragraph(&word), &styles, FillOptions::default())), [0, 13]);
        assert_eq!(starts(&fill_all(&paragraph(&format!("  {word}")), &styles, FillOptions::default())), [0, 2, 15]);
    }

    // 부호 빈칸의 폭: 묶음 빈칸 = 크기의 절반(자간 없음), 고정폭 빈칸 = 4분의 1(영문 슬롯 자간). 9pt·자간 −10%.
    #[test]
    fn coded_blanks_have_their_own_widths() {
        let mut styles = styles(ResolvedParaStyle::default());
        styles.char_styles[0].letter_spacing = -1.2;
        let mut para = paragraph("가\u{a0}\u{2007}나");
        para.nb_space_control_indices = Some(vec![1]);
        let items = items(&para, &project(&lean(&para)), &styles, &FillOptions::default(), DPI);
        let widths: Vec<_> = items.iter().map(|item| (item.code, item.width, item.spacing)).collect();
        assert_eq!(widths[1..3], [(BOUND_BLANK, 448, 0), (FIXED_BLANK, 224, -24)]);
        assert_eq!(widths[0], (0xac00, 900, -92));
    }

    // 글자 테두리: 위아래 0.1mm(28) → 줄 상자 900, 줄 높이 956, 기준선은 글자 크기의 85% 그대로(공개 문서 1000 → 1000/1056/850).
    #[test]
    fn a_character_border_raises_the_line_but_not_its_box_or_baseline() {
        let mut styles = styles(ResolvedParaStyle::default());
        styles.border_styles = vec![crate::renderer::style_resolver::ResolvedBorderStyle::default()];
        styles.char_styles[0].border_fill_id = 1;
        let row = fill_all(&paragraph("가"), &styles, FillOptions::default()).remove(0);
        let metrics = row.metrics();
        assert_eq!((row.box_height(), metrics.line_height, metrics.baseline_distance), (900, 956, 765));
        assert_eq!(metrics.line_spacing, 572);
    }

    // 줄이 담는 범위는 단 폭으로도 막힌다 — 문단 상자가 단보다 넓은 문단(음수 여백, 최소 폭으로 넓어진 칸). 글자 모양이 하나면 폭을 재지 않는다.
    #[test]
    fn the_column_caps_a_box_wider_than_itself() {
        let styles = styles(ResolvedParaStyle { korean_break_unit: 1, ..Default::default() });
        let mut para = paragraph(&"가".repeat(13));
        let options = FillOptions { column: Some(5_000), ..Default::default() };
        assert_eq!(starts(&fill_all(&para, &styles, options)), [0]);
        para.char_shapes.push(CharShapeRef { start_pos: 12, char_shape_id: 1 });
        assert_eq!(starts(&fill_all(&para, &styles, options)), [0, 5, 10]);
        // 같은 글자 모양이 이어 적혀 있으면 하나다.
        para.char_shapes[1].char_shape_id = 0;
        assert_eq!(starts(&fill_all(&para, &styles, options)), [0]);
    }

    // 공개 문서 `issue1891`: 필드 시작 부호는 줄 꼬리에 못 와 다음 줄로 가고, 다른 부호는 앞 줄에 남는다.
    #[test]
    fn a_field_start_never_ends_a_line() {
        let styles = styles(ResolvedParaStyle { korean_break_unit: 1, ..Default::default() });
        let broken = |control: Control| {
            let mut para = paragraph(&format!("{} 나다", "가".repeat(12)));
            insert_control(&mut para, 13, control);
            starts(&fill_all(&para, &styles, FillOptions::default()))
        };
        assert_eq!(broken(Control::Field(Default::default())), [0, 13]);
        assert_eq!(broken(Control::Bookmark(Default::default())), [0, 21]);
    }

    // 줄 밖의 소수점 탭은 오른쪽 탭처럼 뒤 글을 줄 끝에 맞추고, 왼쪽 탭은 탭 앞뒤로 줄을 가른다(공개 문서 `issue9833`·#9156).
    #[test]
    fn a_decimal_tab_beyond_the_line_keeps_its_text() {
        let rows = |tab_type: u8| {
            let stop = crate::renderer::TabStop { position: 1_000.0, tab_type, fill_type: 0 };
            let styles = styles(ResolvedParaStyle { tab_stops: vec![stop], ..Default::default() });
            starts(&fill_all(&paragraph("가\t12"), &styles, FillOptions::default())).len()
        };
        assert_eq!([rows(3), rows(1), rows(0)], [1, 1, 3]);
    }

    // '글꼴에 어울리는 줄 높이' 문단의 HFT 글자: 줄 기준선 0.8배, 문단 끝 표지가 든 끝 줄은 0.85배.
    #[test]
    fn hft_lines_sit_on_four_fifths() {
        let mut styles = styles(ResolvedParaStyle { font_line_height: true, ..Default::default() });
        styles.char_styles[0].font_families_source_hft = vec![true; 7];
        let rows = fill_all(&paragraph(&"가".repeat(14)), &styles, FillOptions::default());
        let metrics: Vec<_> = rows.iter().map(|r| (r.metrics().line_height, r.metrics().baseline_distance)).collect();
        assert_eq!(metrics, [(900, 720), (900, 765)]);
    }

    // 머리표의 폭은 높이처럼 문단 끝 글자 모양의 크기에서 나온다(한/글 새 줄: 글 12pt·끝 10pt → 1,500, 글 12pt·끝 14pt → 2,100).
    #[test]
    fn a_marker_is_measured_with_the_shape_of_the_paragraph_end() {
        let style = ResolvedParaStyle { head_type: HeadType::Bullet, numbering_id: 1, ..Default::default() };
        let mut styles = styles(style);
        let bullet = crate::model::style::Bullet {
            bullet_char: '◦',
            attr: 1 << 3,
            text_distance: 50,
            char_shape_id: u32::MAX,
            ..Default::default()
        };
        styles.bullets = vec![bullet];
        let widths = |styles: &ResolvedStyleSet, text: f64, end: f64| {
            let mut styles = styles.clone();
            styles.char_styles[0].font_size = text * DPI / 72.0;
            styles.char_styles[1].font_size = end * DPI / 72.0;
            let mut para = paragraph("가나다");
            para.char_shapes.push(CharShapeRef { start_pos: 3, char_shape_id: 1 });
            let marker = marker(&para, &styles, DPI).unwrap();
            (marker.area, marker.rest, marker.height)
        };
        assert_eq!(widths(&styles, 12.0, 10.0), (1_500, 1_500, 1_000));
        assert_eq!(widths(&styles, 12.0, 14.0), (2_100, 2_100, 1_400));
        // 머리 모양이 글자 모양을 고르면 그 크기다.
        styles.char_styles.push(ResolvedCharStyle { font_size: 20.0 * DPI / 72.0, ..styles.char_styles[0].clone() });
        styles.bullets[0].char_shape_id = 2;
        assert_eq!(widths(&styles, 12.0, 10.0), (3_000, 3_000, 2_000));
    }

    // 탭도 놓인 항목이다 — 탭 뒤에서 넘치는 글자처럼 표는 첫 줄의 상자 높이에 들지 않는다(공개 문서 `issue8483__research-536`: 1,000).
    #[test]
    fn an_object_pushed_off_a_tab_line_does_not_raise_its_box() {
        let styles = styles(ResolvedParaStyle::default());
        let boxes = |text: &str| {
            let mut para = paragraph(text);
            insert_control(&mut para, text.chars().count(), table(true));
            let options = FillOptions { inline: &[(0, WIDTH + 24, 5_527)], ..Default::default() };
            fill_all(&para, &styles, options).iter().map(PhysicalRow::box_height).collect::<Vec<_>>()
        };
        assert_eq!(boxes("\t"), [900, 5_527]);
        assert_eq!(boxes("가"), [900, 5_527]);
        assert_eq!(boxes(""), [5_527]);
    }

    // 초성 없는 가운뎃소리와, HFT 가 아닌 기호 글꼴의 결합 부호는 나아가지 않는다(한/글 2022 실측 `q66`).
    #[test]
    fn isolated_vowel_jamo_and_enclosing_marks_do_not_advance() {
        let styles = styles(ResolvedParaStyle::default());
        let para = paragraph("가\u{119E}가\u{20DE}");
        let items = items(&para, &project(&lean(&para)), &styles, &FillOptions::default(), DPI);
        let widths: Vec<_> = items.iter().map(|item| item.width).collect();
        assert_eq!(widths[..4], [900, 0, 900, 0]);
    }

    // 칸의 '한 줄로 입력': 폭으로는 끊지 않고 강제 줄바꿈으로만 나뉜다(줄을 짓기 전에 정한다).
    #[test]
    fn no_soft_wrap_breaks_only_at_forced_breaks() {
        let styles = styles(ResolvedParaStyle::default());
        let options = FillOptions { no_soft_wrap: true, ..Default::default() };
        assert_eq!(fill_all(&paragraph(KOREAN), &styles, options).len(), 1);
        let two = fill_all(&paragraph(&format!("{KOREAN}\n{KOREAN}")), &styles, options);
        assert_eq!(two.len(), 2);
        assert!(two.iter().all(|row| row.segments()[0].horizontal == (0..WIDTH)));
    }

    #[test]
    fn a_paragraph_without_usable_offsets_is_refused_before_any_row() {
        let styles = styles(ResolvedParaStyle::default());
        let mut para = paragraph("가나다");
        assert!(list_fill_supported(&para));
        para.char_offsets.pop();
        assert!(!list_fill_supported(&para));
        let mut frame = frame(0);
        let end = fill(&para, &mut frame, &styles, TOP, FillOptions::default(), &mut |_, _, _| FillStep::Next);
        assert_eq!((end, frame.row_count()), (RowsEnd::Unusable, 0));
        assert!(list_fill_supported(&Paragraph { char_offsets: Vec::new(), ..para.clone() }));
        para.char_offsets = vec![0, 2, 1];
        assert!(!list_fill_supported(&para));
    }

    fn forbidden(words: [&str; 4]) -> Option<std::sync::Arc<forbidden_words::ForbiddenWords>> {
        forbidden_words::ForbiddenWords::read(words).map(Into::into)
    }

    // 자동 번호의 폭은 그 부호의 자리에 붙는다 — 앞의 책갈피가 가져가지 않는다(한/글 2022 실측 `rv12_auto`).
    #[test]
    fn an_automatic_number_keeps_its_width_behind_other_codes() {
        let styles = styles(ResolvedParaStyle::default());
        let widths = |bookmark: bool| {
            let mut para = paragraph(" 가");
            let number = crate::model::control::AutoNumber {
                number_type: AutoNumberType::Picture,
                assigned_number: 12,
                ..Default::default()
            };
            // 자리표 한 글자가 부호의 8자리다.
            (para.char_offsets, para.char_count) = (vec![0, 8], 10);
            para.controls = vec![Control::AutoNumber(number)];
            if bookmark {
                (para.char_offsets, para.char_count) = (vec![8, 16], 18);
                para.controls.insert(0, Control::Bookmark(Default::default()));
            }
            let items = items(&para, &project(&lean(&para)), &styles, &FillOptions::default(), DPI);
            items.iter().map(|item| item.width).collect::<Vec<_>>()
        };
        let plain = widths(false);
        assert_eq!((plain[0] > 450, plain[1]), (true, 900));
        assert_eq!(widths(true), [&[0], &plain[..]].concat());
    }

    // 문서에 금칙 글자 목록이 있으면 되물림이 두 번에서 그치지 않는다(한/글 2022 실측 `rv2_kinA`). 목록이 있는 칸은 기본값을 대신한다(`sg8`).
    #[test]
    fn a_forbidden_word_list_rewinds_all_the_way() {
        let mut styles = styles(ResolvedParaStyle { korean_break_unit: 1, ..Default::default() });
        let mut second = |words: Option<[&str; 4]>, text: &str| {
            styles.forbidden_words = words.and_then(forbidden);
            starts(&fill_all(&paragraph(text), &styles, FillOptions::default()))[1]
        };
        // 13자가 드는 줄. 여덟 자 뒤로 줄 꼬리 금칙이 이어진다.
        let open = format!("{}{}나나", "가".repeat(8), "\u{ff1c}".repeat(8));
        assert_eq!(second(None, &open), 11);
        assert_eq!(second(Some([" ", " ", " ", " "]), &open), 11);
        assert_eq!(second(Some([" ", " ", "다", " "]), &open), 8);
        assert_eq!(second(Some([" ", " ", " ", "다"]), &open), 13);
        let close = format!("{}{}나나", "가".repeat(12), "다".repeat(3));
        assert_eq!((second(None, &close), second(Some([" ", " ", "다", " "]), &close)), (13, 11));
    }

    // 줄 끝에 설 하이픈의 폭은 그 부호 뒤의 글자마다 함께 넣어 본다(한/글 2022 실측 `rv7_hypen`). 하이픈에서 끝난 줄에는 표지를 단다.
    #[test]
    fn a_hyphen_reserves_its_width_for_the_rest_of_the_run() {
        let styles = styles(ResolvedParaStyle { korean_break_unit: 1, ..Default::default() });
        let rows = |text: &str| {
            let mut para = paragraph(text);
            para.control_mask = 1 << 0x18;
            fill_all(&para, &styles, FillOptions::default())
        };
        assert_eq!(starts(&rows(&"가".repeat(20)))[1], 13);
        let early = rows(&format!("가\u{ad}{}", "가".repeat(20)));
        // 한 자 줄어 열두 자(와 하이픈)만 든다.
        assert_eq!(starts(&early)[1], 13);
        let tag = |row: &PhysicalRow| row.segments()[0].source_tag & LineSeg::TAG_AUTO_HYPHENATION != 0;
        assert!(!tag(&early[0]));
        let at_end = rows(&format!("{}\u{ad}가가", "가".repeat(12)));
        assert_eq!((starts(&at_end), tag(&at_end[0]), tag(&at_end[1])), (vec![0, 13], true, false));
    }

    // 문단 KEEP 은 넘친 공백을 모두 그 줄에 쌓는다. 글자는 보통 문단처럼 끊는다(한/글 2022 실측 `rv4_misc`).
    #[test]
    fn a_keep_paragraph_stacks_every_trailing_blank() {
        let starts_of = |line_wrap_keep: bool| {
            let styles =
                styles(ResolvedParaStyle { korean_break_unit: 1, line_wrap_keep, ..Default::default() });
            let text = format!("{}{}{}", "가".repeat(12), " ".repeat(10), "나".repeat(14));
            starts(&fill_all(&paragraph(&text), &styles, FillOptions::default()))
        };
        assert_eq!(starts_of(true), [0, 22, 35]);
        assert!(starts_of(false)[1] < 22);
    }

    // 한/글 2007 호환 문서의 '최소' 줄 간격은 100% 다(한/글 2022 실측 `rv6_al2007`: 3,000 에서 간격 0).
    #[test]
    fn a_2007_document_reads_at_least_spacing_as_one_hundred_percent() {
        let style = ResolvedParaStyle {
            line_spacing_type: LineSpacingType::Minimum,
            line_spacing: 40.0,
            ..Default::default()
        };
        let mut styles = styles(style);
        let spacing = |styles: &ResolvedStyleSet| {
            fill_all(&paragraph("가"), styles, FillOptions::default())[0].metrics().line_spacing
        };
        assert_eq!(spacing(&styles), 3_000 - 900);
        styles.flow_options.at_least_as_percent = true;
        assert_eq!(spacing(&styles), 0);
    }

    // 넘치는 개체 앞의 줄: 필드·각주·글자 겹침은 놓인 항목이라 그 줄의 상자에 뒤 개체가 들지 않는다. 책갈피·감추기는 아니다(한/글 2022 실측
    // `rv8_ctrl`·`sg4_placed`). 앞 줄에 남은 필드 끝 다음의 문단 끝은 따로 줄이 되지 않는다.
    #[test]
    fn only_some_codes_shield_a_line_from_the_object_after_them() {
        let styles = styles(ResolvedParaStyle::default());
        let options = FillOptions { inline: &[(1, WIDTH + 24, 5_527)], ..Default::default() };
        let codes = |control: Control| {
            let mut para = paragraph("");
            para.controls = vec![control, table(true)];
            para.char_count = 17;
            para
        };
        let boxes = |control: Control| {
            fill_all(&codes(control), &styles, options).iter().map(PhysicalRow::box_height).collect::<Vec<_>>()
        };
        assert_eq!(boxes(Control::Field(Default::default())), [900, 5_527]);
        assert_eq!(boxes(Control::Footnote(Default::default())), [900, 5_527]);
        assert_eq!(boxes(Control::CharOverlap(Default::default())), [900, 5_527]);
        assert_eq!(boxes(Control::Bookmark(Default::default())), [5_527, 5_527]);
        assert_eq!(boxes(Control::PageHide(Default::default())), [5_527, 5_527]);

        let mut field = codes(Control::Field(Default::default()));
        field.char_count += 8;
        field.field_ranges.push(crate::model::paragraph::FieldRange {
            start_char_idx: 0,
            end_char_idx: 0,
            control_idx: 0,
            inner_slot_count: 1,
            ..Default::default()
        });
        assert_eq!(starts(&fill_all(&field, &styles, options)), [0, 8]);
    }

    // 줄 표지: 실제로 들여 쓴 줄에 들여쓰기, 머리표가 자리를 차지한 첫 줄에 문단 머리.
    #[test]
    fn tags_say_what_the_line_really_gave_up() {
        let tags = |indent: f64| {
            let styles = styles(ResolvedParaStyle { korean_break_unit: 1, indent, ..Default::default() });
            let rows = fill_all(&paragraph(&"가".repeat(20)), &styles, FillOptions::default());
            rows.iter().map(|row| row.segments()[0].source_tag & LineSeg::TAG_INDENTATION != 0).collect::<Vec<_>>()
        };
        assert_eq!((tags(10.0), tags(-10.0), tags(0.0)), (vec![true, false], vec![false, true], vec![false, false]));
    }
}
