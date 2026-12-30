//! 내부 클립보드 + HTML 내보내기 관련 native 메서드

use crate::document_core::layout_coordinator::LayoutChange;
use super::super::helpers::{
    clipboard_color_to_css, clipboard_escape_html, detect_clipboard_image_mime,
    logical_paragraph_length, logical_to_text_offset, utf16_pos_to_char_idx,
};
use super::section_structure::section_break_defs;
use crate::document_core::{ClipboardData, DocumentCore};
use crate::error::HwpError;
use crate::model::control::Control;
use crate::model::event::DocumentEvent;
use crate::model::paragraph::{tab_ext_is_placeholder, FieldRange, LineSeg, Paragraph};

/// [Task #1161] 떠 있는 개체 반복 붙여넣기 cascade 1 회당 위치 오프셋(HWPUNIT).
/// 약 2mm (1mm = 7200/25.4 ≈ 283.46 HWPUNIT). 한컴 정합은 작업지시자 시각 대조로 미세조정.
const PASTE_CASCADE_STEP_HU: u32 = 567;

/// [#4413] 셀 안 컨트롤을 HTML로 변환하는 재귀(표 안의 표 안의 표…)의 깊이 상한.
/// `table_extract::MAX_NEST_DEPTH`/`explain::MAX_NEST_DEPTH`/`hidden_text::MAX_NEST_DEPTH`와
/// 같은 값·형태 — 병적으로 깊은 중첩 문서에서 export 재귀가 스택을 태우지 않게 막는다.
const MAX_NEST_DEPTH: usize = 8;

/// [#4275] HTML 내보내기에 쓸 셀 BorderFill — `table.zones` 가 덮어쓴 유효 값.
/// 셀 고유 `border_fill_id` 만 보면 cellzone 회색 헤더 등이 빠진다.
fn html_cell_border_fill_id(
    table: &crate::model::table::Table,
    cell: &crate::model::table::Cell,
) -> u16 {
    table
        .zones
        .iter()
        .rev()
        .find(|zone| {
            zone.border_fill_id > 0
                && zone.start_row <= cell.row
                && cell.row <= zone.end_row
                && zone.start_col <= cell.col
                && cell.col <= zone.end_col
        })
        .map(|zone| zone.border_fill_id)
        .unwrap_or(cell.border_fill_id)
}

/// 셀 HTML 내보내기에서 지원하지 않는 컨트롤을 경고 주석에 남기기 위한 표시 이름.
/// `Control::Table`/`Control::Picture`는 `control_to_html`이 직접 처리하므로 이 경로를
/// 타지 않지만, 매치 순서가 바뀌어도 무해한 이름을 반환하도록 모든 변형을 다룬다.
fn control_kind_label(control: &Control) -> &'static str {
    match control {
        Control::SectionDef(_) => "SectionDef",
        Control::ColumnDef(_) => "ColumnDef",
        Control::Table(_) => "Table",
        Control::Shape(_) => "Shape",
        Control::Picture(_) => "Picture",
        Control::Header(_) => "Header",
        Control::Footer(_) => "Footer",
        Control::Footnote(_) => "Footnote",
        Control::Endnote(_) => "Endnote",
        Control::AutoNumber(_) => "AutoNumber",
        Control::NewNumber(_) => "NewNumber",
        Control::PageNumberPos(_) => "PageNumberPos",
        Control::Bookmark(_) => "Bookmark",
        Control::IndexMark(_) => "IndexMark",
        Control::PageNumCtrl(_) => "PageNumCtrl",
        Control::Hyperlink(_) => "Hyperlink",
        Control::Ruby(_) => "Ruby",
        Control::CharOverlap(_) => "CharOverlap",
        Control::PageHide(_) => "PageHide",
        Control::HiddenComment(_) => "HiddenComment",
        Control::Equation(_) => "Equation",
        Control::Field(_) => "Field",
        Control::Form(_) => "Form",
        Control::Unknown(_) => "Unknown",
    }
}

/// [#2550] 압축 해제 상한 초과 항목(deflate bomb 포함)에 대한 공통 오류.
///
/// 범위 초과(`범위 초과`)와 같은 `RenderError` 계열이라 호출부 처리 경로가 같다.
fn bin_data_over_limit_error(bin_data_id: u16) -> HwpError {
    HwpError::RenderError(format!(
        "바이너리 데이터 {} 압축 해제 상한 {}MB 초과",
        bin_data_id,
        crate::model::bin_data::MAX_BIN_DATA_BYTES / (1024 * 1024)
    ))
}

pub(super) fn has_only_inline_forms(para: &Paragraph) -> bool {
    para.field_ranges.is_empty()
        && para.orphan_field_ends.is_empty()
        && para.controls.iter().any(|c| matches!(c, Control::Form(_)))
        && para.controls.iter().all(|c| {
            matches!(c, Control::SectionDef(_) | Control::ColumnDef(_))
                || matches!(c, Control::Form(form) if form.common.treat_as_char)
        })
}

fn clipboard_paragraphs_contain_field(paragraphs: &[Paragraph]) -> bool {
    paragraphs.iter().any(|para| {
        !para.field_ranges.is_empty()
            || para
                .controls
                .iter()
                .any(|ctrl| matches!(ctrl, Control::Field(field) if crate::document_core::queries::memo_query::is_memo_field(field)))
    })
}

fn clipboard_control_char_code(ctrl: &Control) -> u16 {
    match ctrl {
        Control::SectionDef(_) | Control::ColumnDef(_) => 0x0002,
        Control::Field(_) => 0x0003,
        Control::Table(_)
        | Control::Shape(_)
        | Control::Picture(_)
        | Control::Hyperlink(_)
        | Control::Ruby(_)
        | Control::Equation(_)
        | Control::Form(_)
        | Control::Unknown(_) => 0x000B,
        Control::HiddenComment(_) => 0x000F,
        Control::Header(_) | Control::Footer(_) => 0x0010,
        Control::Footnote(_) | Control::Endnote(_) => 0x0011,
        Control::AutoNumber(_) | Control::NewNumber(_) => 0x0012,
        Control::PageNumberPos(_) | Control::PageHide(_) => 0x0015,
        Control::Bookmark(_) | Control::IndexMark(_) => 0x0016,
        Control::PageNumCtrl(_) => 0x0015,
        Control::CharOverlap(_) => 0x0017,
    }
}

/// [hwpx-cowork] 2026-12-15 논리 자리 `logical` 틈의 폭 없는 부호 가운데 `keep(차례)` 가 거짓인 것을 사본에서 뺀다(복사 범위 밖 부호).
/// 필드는 두 표지가 이 틈에 함께 있는 글 없는 필드만(글을 감싼 필드는 범위 복사 규칙 그대로), 구역·단 정의는 빼지 않는다. 뺐으면 true.
/// [hwpx-cowork] 2026-12-15 캐럿(논리 자리 + 틈 자리, None = 틈 끝)이 안에 든 필드(같은 문단에서 닫히는 것)의 시작·끝 표지를 빼고 글만 남긴다 —
/// 복사 범위의 한쪽 끝이 필드 안이면 그 필드의 시작이나 끝 부호가 고른 범위 밖이다. 한/글 2022 실측(save-cmp 붙여넣기 — 메모 안 '마'·문서 정보
/// 필드 안 '2' 를 한 칸 골라 복사해 붙이면 글만 붙는다, 필드째 고르면 필드째). 선택 지우기의 '부호가 범위 안' 규칙(`remove_field_markers`)과 같다.
/// → 뺀 필드의 (빼기 전) 컨트롤 번호
fn unwrap_cut_fields(para: &mut Paragraph, logical: usize, gap: Option<usize>) -> Vec<usize> {
    if para.field_ranges.is_empty() {
        return Vec::new();
    }
    let text_pos = logical_to_text_offset(para, logical).0;
    let sides = para.caret_code_sides(logical, text_pos, gap);
    let mut cut: Vec<usize> = para
        .field_ranges
        .iter()
        .filter(|fr| {
            let (begin_before, end_after) = sides.field(fr);
            begin_before && end_after
        })
        .map(|fr| fr.control_idx)
        .collect();
    cut.sort_unstable_by(|a, b| b.cmp(a));
    cut.retain(|&ci| para.remove_field_markers(ci));
    cut
}

fn drop_gap_codes(para: &mut Paragraph, logical: usize, keep: impl Fn(usize) -> bool) -> bool {
    use crate::model::code_gaps::GapCodeItem;
    let gap = para.gap_codes_at(logical);
    if gap.is_empty() {
        return false;
    }
    let mut drop = vec![false; para.controls.len()];
    for (rank, code) in gap.iter().enumerate() {
        if keep(rank) {
            continue;
        }
        let ci = code.item.control_idx();
        let field = matches!(para.controls.get(ci), Some(Control::Field(_)));
        let both_here = gap.iter().any(|o| o.item == GapCodeItem::FieldEnd(ci))
            && gap.iter().any(|o| o.item == GapCodeItem::Control(ci));
        if ci < drop.len() && (!field || both_here) {
            drop[ci] = true;
        }
    }
    for (ci, ctrl) in para.controls.iter().enumerate() {
        if matches!(ctrl, Control::SectionDef(_) | Control::ColumnDef(_)) {
            drop[ci] = false;
        }
    }
    drop_marked_controls(para, drop)
}

/// [hwpx-cowork] 2026-12-15 붙일 문단에서 문서에 이미 있는 이름의 책갈피를 뺀다 — 한/글 2022 실측(save-cmp, 보기 켬·끔 모두):
/// 책갈피를 담은 범위를 복사해 붙이면 붙인 자리에 책갈피가 생기지 않고(이름이 문서 안에서 하나여야 하는 표지), 잘라 붙이면 책갈피도 함께
/// 옮겨진다(h-sel.json codes_hangul_all p10 cut — 잘라 낸 뒤 문서에 그 이름이 없다). 복사본(클립보드)에는 그대로 둔다 — 붙이는 사본에만.
fn drop_pasted_bookmarks(paras: &mut [Paragraph], existing: &std::collections::HashSet<String>) {
    let mut taken = existing.clone();
    for para in paras.iter_mut() {
        let drop = para
            .controls
            .iter()
            .map(|c| match c {
                // 같은 조각 안에서 겹친 이름도 하나만 남긴다
                Control::Bookmark(b) => !taken.insert(b.name.clone()),
                _ => false,
            })
            .collect();
        drop_marked_controls(para, drop);
    }
}

/// `drop[ci]` 이 참인 컨트롤을 뺀다(구역·단 정의는 늘 남긴다) — 글자 자리·필드 범위·컨트롤 기록을 함께 맞춘다. → 뺐는가
pub(super) fn drop_marked_controls(para: &mut Paragraph, mut drop: Vec<bool>) -> bool {
    drop.resize(para.controls.len(), false);
    for (ci, ctrl) in para.controls.iter().enumerate() {
        if matches!(ctrl, Control::SectionDef(_) | Control::ColumnDef(_)) {
            drop[ci] = false;
        }
    }
    if !drop.iter().any(|&d| d) {
        return false;
    }
    let text_len = para.text.chars().count();
    let positions = para.control_text_positions();
    let old_controls = std::mem::take(&mut para.controls);
    let old_records = std::mem::take(&mut para.ctrl_data_records);
    let mut map: Vec<Option<usize>> = vec![None; old_controls.len()];
    let mut kept_positions = Vec::new();
    for (ci, ctrl) in old_controls.into_iter().enumerate() {
        if drop[ci] {
            continue;
        }
        map[ci] = Some(para.controls.len());
        kept_positions.push(positions.get(ci).copied().unwrap_or(text_len));
        para.ctrl_data_records.push(old_records.get(ci).cloned().flatten());
        para.controls.push(ctrl);
    }
    para.field_ranges.retain_mut(|range| match map.get(range.control_idx).copied().flatten() {
        Some(idx) => {
            range.control_idx = idx;
            true
        }
        None => false,
    });
    para.rebuild_char_offsets(&kept_positions);
    para.control_mask = recompute_clipboard_control_mask(para);
    true
}

fn recompute_clipboard_control_mask(para: &Paragraph) -> u32 {
    // [hwpx-cowork] These bits preserve whether a nonbreaking space or soft
    // hyphen came from a control element. Rebuilding the object mask must not
    // silently turn those elements into literal characters (or vice versa).
    let mut mask = 0u32;
    if para.text.contains('\u{00A0}') {
        mask |= para.control_mask & (1u32 << 0x001E);
    }
    if para.text.contains('\u{00AD}') {
        mask |= para.control_mask & (1u32 << 0x0018);
    }
    for ctrl in &para.controls {
        mask |= 1u32 << clipboard_control_char_code(ctrl);
    }
    if !para.field_ranges.is_empty() {
        mask |= 1u32 << 0x0004;
    }
    if para.text.contains('\t') {
        mask |= 1u32 << 0x0009;
    }
    if para.text.contains('\n') {
        mask |= 1u32 << 0x000A;
    }
    mask
}

pub(super) fn strip_structural_controls_for_text_clipboard(para: &mut Paragraph) {
    // [#4149] clip 사본이지만 다중 문단 붙여넣기에서 중간 문단이 통째로 문서에
    // 스플라이스되어 렌더 입력이 될 수 있다 — 컨트롤 제거로 compose 입력이
    // 바뀌므로 단일줄 과밀 memo 를 무효화한다.
    para.invalidate_layout_inputs();
    let leading_defs = para
        .controls
        .iter()
        .take_while(|c| matches!(c, Control::SectionDef(_) | Control::ColumnDef(_)))
        .count();
    let old_controls = std::mem::take(&mut para.controls);
    let old_records = std::mem::take(&mut para.ctrl_data_records);
    let mut index_map = vec![None; old_controls.len()];
    let mut new_controls = Vec::new();
    let mut new_records = Vec::new();

    for (old_idx, ctrl) in old_controls.into_iter().enumerate() {
        if matches!(ctrl, Control::SectionDef(_) | Control::ColumnDef(_)) {
            continue;
        }
        index_map[old_idx] = Some(new_controls.len());
        new_records.push(old_records.get(old_idx).cloned().flatten());
        new_controls.push(ctrl);
    }

    para.field_ranges = para
        .field_ranges
        .drain(..)
        .filter_map(|mut fr| {
            let new_idx = index_map.get(fr.control_idx).and_then(|idx| *idx)?;
            fr.control_idx = new_idx;
            Some(fr)
        })
        .collect();
    para.controls = new_controls;
    para.ctrl_data_records = new_records;
    // 구역 첫 문단을 0 부터 복사하면 secd/cold 의 선행 자리(16)가 char_offsets 에 남는다.
    para.release_leading_extended_control_slots(leading_defs);
    para.control_mask = recompute_clipboard_control_mask(para);
}

/// `after_control` 이면 `text_offset` 자리에 놓인 개체 뒤를 가리킨다.
pub(super) fn text_to_split_logical_offset(
    para: &Paragraph,
    text_offset: usize,
    after_control: bool,
) -> usize {
    let control_positions = para.control_text_positions();
    if control_positions.is_empty() {
        return text_offset;
    }
    // [hwpx-cowork] A number placeholder is itself selected text. With a
    // trailing field boundary the generic position can point AFTER its space;
    // count the number at the placeholder so splitting includes its control.
    let slots = para.code_slots();

    // 클립보드 range trimming 은 곧바로 Paragraph::split_at()을 호출한다.
    // 따라서 split_at()이 한 칸으로 세는 컨트롤과 같은 기준으로 변환해야
    // 앞에 놓인 개체 때문에 범위가 한 글자씩 밀리지 않는다.
    let before_count = para
        .controls
        .iter()
        .enumerate()
        .filter(|(_, ctrl)| Paragraph::occupies_split_slot(ctrl))
        .filter_map(|(ci, _)| slots.iter().find(|s| s.control_idx == ci && s.placeholder)
            .map(|s| s.char_pos).or_else(|| control_positions.get(ci).copied()))
        .filter(|&pos| pos < text_offset || (after_control && pos == text_offset))
        .count();
    text_offset + before_count
}

/// 글자 `end` 뒤에 있으면서 문단을 나눌 때 따라가지 않는 컨트롤(머리말·꼬리말·책갈피 따위)을
/// 뺀다. 나누면 앞 문단 끝에 남아 선택 끝에 붙은 컨트롤처럼 복사된다.
///
/// 누름틀 시작은 범위로 고르고, 구역·단 정의는 문단 맨 앞이라 그대로 둔다. 뺀 컨트롤의
/// 슬롯은 `end` 뒤 갭에 있어 이어지는 `end` 나누기가 함께 버린다.
fn drop_fixed_controls_after(para: &mut Paragraph, end: usize) {
    let positions = para.control_text_positions();
    let dropped = |ci: usize, ctrl: &Control| {
        positions.get(ci).is_some_and(|&pos| pos > end)
            && !Paragraph::is_split_movable_control(ctrl)
            && !matches!(
                ctrl,
                Control::Field(_) | Control::SectionDef(_) | Control::ColumnDef(_)
            )
    };
    if !para
        .controls
        .iter()
        .enumerate()
        .any(|(ci, ctrl)| dropped(ci, ctrl))
    {
        return;
    }
    let old_controls = std::mem::take(&mut para.controls);
    let old_records = std::mem::take(&mut para.ctrl_data_records);
    let mut index_map = Vec::with_capacity(old_controls.len());
    for (ci, ctrl) in old_controls.into_iter().enumerate() {
        if dropped(ci, &ctrl) {
            index_map.push(None);
            continue;
        }
        index_map.push(Some(para.controls.len()));
        para.ctrl_data_records
            .push(old_records.get(ci).cloned().flatten());
        para.controls.push(ctrl);
    }
    for range in &mut para.field_ranges {
        if let Some(&Some(idx)) = index_map.get(range.control_idx) {
            range.control_idx = idx;
        }
    }
}

pub(super) fn clip_paragraph_text_range_for_clipboard(
    source: &Paragraph,
    start_char_offset: usize,
    end_char_offset: usize,
) -> Paragraph {
    // 글자 위치 경계는 시작 자리의 개체를 담고, 끝이 문단 끝이면 뒤에 붙은 개체도 담는다.
    let end_after_control = end_char_offset >= source.text.chars().count();
    clip_paragraph_caret_range_for_clipboard(
        source,
        (start_char_offset, false),
        (end_char_offset, end_after_control),
    )
}

thread_local! {
    /// [hwpx-cowork] 2026-12-15 틈 자리 복사 동안만 참 — 끝 자르기가 끝 틈의 부호·떠 있는 개체를 앞 조각(복사본)에 남긴다
    static CLIP_END_TAKES_GAP: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// [#7444] 캐럿 경계 `(글자 위치, 그 자리 개체 뒤인가)` 로 문단을 자른다.
/// 시작이 개체 뒤면 그 개체를 빼고, 끝이 개체 뒤면 그 개체를 담는다.
fn clip_paragraph_caret_range_for_clipboard(
    source: &Paragraph,
    (start_char_offset, start_after_control): (usize, bool),
    (end_char_offset, end_after_control): (usize, bool),
) -> Paragraph {
    let text_len = source.text.chars().count();
    let start = start_char_offset.min(text_len);
    let end = end_char_offset.min(text_len).max(start);

    let mut clipped = source.clone();
    drop_fixed_controls_after(&mut clipped, end);
    let end_logical = text_to_split_logical_offset(&clipped, end, end_after_control);
    // 문단 끝 개체까지 담는 끝이면 자를 것이 없다.
    if end_logical < text_to_split_logical_offset(&clipped, text_len, true) {
        // [hwpx-cowork] 2026-12-15 틈 자리 복사(copy_selection_code_gaps_native)의 끝 = 그 틈의 남은 부호·떠 있는 개체를 모두 담는 자리 —
        // 보통 자르기는 그 자리의 떠 있는 개체(선·표·그림·도형)를 뒤 조각으로 보내 빠뜨렸다(한/글 2022 실측 save-cmp 보기 끔
        // '가나[표]다라' 의 '나' 고르기 → '나[표]'). 캐럿 자리 자르기(틈 자리 = 틈 끝)로 앞 조각에 남긴다.
        if end_after_control && CLIP_END_TAKES_GAP.with(|c| c.get()) {
            crate::model::code_gaps::set_pending_split_keep(Some(usize::MAX));
        }
        let _ = clipped.split_at(end_logical);
    }
    if start == 0 && !start_after_control {
        return clipped;
    }

    let control_positions = clipped.control_text_positions();
    let code_slots = clipped.code_slots();
    let old_controls = clipped.controls.clone();
    let old_records = clipped.ctrl_data_records.clone();
    let old_ranges = clipped.field_ranges.clone();

    let start_logical = text_to_split_logical_offset(&clipped, start, start_after_control);
    let mut suffix = clipped.split_at(start_logical);
    let mut keep_control = vec![false; old_controls.len()];

    for range in &old_ranges {
        if range.start_char_idx >= start
            && range.end_char_idx <= end
            && range.control_idx < keep_control.len()
        {
            keep_control[range.control_idx] = true;
        }
    }

    for (idx, ctrl) in old_controls.iter().enumerate() {
        if matches!(
            ctrl,
            Control::SectionDef(_) | Control::ColumnDef(_) | Control::Field(_)
        ) {
            continue;
        }
        let pos = code_slots.iter().find(|s| s.control_idx == idx && s.placeholder)
            .map(|s| s.char_pos).unwrap_or_else(|| control_positions.get(idx).copied().unwrap_or(text_len));
        let after_start = pos > start || (pos == start && !start_after_control);
        if after_start && pos <= end {
            keep_control[idx] = true;
        }
    }

    let mut index_map = vec![None; old_controls.len()];
    let mut new_controls = Vec::new();
    let mut new_records = Vec::new();
    let mut kept_positions = Vec::new();
    for (old_idx, ctrl) in old_controls.into_iter().enumerate() {
        if !keep_control.get(old_idx).copied().unwrap_or(false) {
            continue;
        }
        index_map[old_idx] = Some(new_controls.len());
        new_records.push(old_records.get(old_idx).cloned().flatten());
        new_controls.push(ctrl);
        let pos = control_positions.get(old_idx).copied().unwrap_or(text_len);
        kept_positions.push(pos.saturating_sub(start));
    }

    let new_field_ranges: Vec<FieldRange> = old_ranges
        .into_iter()
        .filter_map(|mut range| {
            if range.start_char_idx < start || range.end_char_idx > end {
                return None;
            }
            let new_control_idx = index_map.get(range.control_idx).and_then(|idx| *idx)?;
            range.start_char_idx -= start;
            range.end_char_idx -= start;
            range.control_idx = new_control_idx;
            Some(range)
        })
        .collect();

    suffix.controls = new_controls;
    suffix.ctrl_data_records = new_records;
    suffix.field_ranges = new_field_ranges;
    suffix.control_mask = recompute_clipboard_control_mask(&suffix);
    // 남긴 컨트롤과 누름틀 표지를 원래 글자 자리 앞 갭에 둔다 — 나눈 문단의 갭에는 버린
    // 컨트롤과 앞 문단에 남은 슬롯이 섞여 있다.
    if !suffix.field_ranges.is_empty() {
        suffix.rebuild_char_offsets(&kept_positions);
    }
    suffix
}

/// [hwpx-cowork] 복사 조각의 문단(본문 줄의 그림)에서 원본 본문보다 넓거나 높은 그림에 '크기 고정'을 붙인다 —
/// 한/글 붙여넣기의 단 폭 맞춤을 피해 크기 그대로 옮긴다(`export_clipboard_hwpx_native` 의 설명).
fn mark_oversized_pictures_size_protected(paragraphs: &mut [Paragraph], body_width: i32, body_height: i32) {
    if body_width <= 0 || body_height <= 0 {
        return;
    }
    for para in paragraphs {
        for control in &mut para.controls {
            if let Control::Picture(pic) = control {
                let (w, h) = (pic.common.width as i64, pic.common.height as i64);
                if w > i64::from(body_width) || h > i64::from(body_height) {
                    pic.common.size_protect = true;
                }
            }
        }
    }
}

/// [hwpx-cowork] 복사가 원본 구역 정의를 싣는가 — 한글은 구역 전체(모두 선택)를 복사할 때만 싣는다.
/// 구역 첫머리부터 일부만 복사해도 '새 문서' 기본 구역이다(한글 2022 실측: 바탕쪽 없음, 쪽 너비 59528).
fn clipboard_carries_section(clip: &ClipboardData) -> bool {
    clip.section_start
}

/// [hwpx-cowork] 2026-12-28 배치 결과를 한 번 훑어 얻은 문단의 쪽(문서 전체 번호).
struct ParagraphPages {
    first: u64,
    last: u64,
    /// 배치 항목이 모두 이 문단의 줄이고 첫 줄부터 빠짐없이 이어진다. 표·개체·어울림이 끼거나 빈 조각이 있으면 거짓이다.
    lines_only: bool,
    next_line: usize,
}

impl ParagraphPages {
    /// 캐럿을 재지 않아도 첫 글자와 끝 글자의 쪽이 확실한가.
    fn settles(&self, para: &Paragraph, hide_empty_line: bool) -> bool {
        let plain = para.field_ranges.is_empty()
            && para.controls.iter().all(|control| matches!(control, Control::SectionDef(_) | Control::ColumnDef(_)));
        if !self.lines_only || !plain {
            return false;
        }
        let shown = |c: char| !c.is_whitespace() && !c.is_control() && c != '\u{fffc}';
        if self.first == self.last {
            // 쪽이 하나면 줄이 그려지는지만 확실하면 된다.
            return para.text.chars().any(shown)
                || (para.text.is_empty() && para.controls.is_empty() && !hide_empty_line);
        }
        // 쪽을 넘는 문단은 첫 글자가 첫 줄에, 끝 글자가 끝 줄에 그려질 때만.
        let ends = (para.text.chars().next(), para.text.chars().next_back());
        matches!(ends, (Some(head), Some(tail)) if shown(head) && shown(tail))
    }
}

/// [hwpx-cowork] 2026-12-28 문단 `first..=last` 이 놓인 첫 쪽과 끝 쪽. 문단마다 캐럿을 재면 그 쪽의 그림을 모두 만들었다
/// (1,002쪽 전체 복사 8.3초 중 6.5초). 쪽의 첫 항목이 아니라 문단마다 모든 항목을 보며, `find_pages_for_paragraph` 와 같은 항목을 센다.
/// 배치에 없는 문단은 None 이다.
fn paragraph_page_spans(core: &DocumentCore, section_idx: usize, first: usize, last: usize) -> Vec<Option<ParagraphPages>> {
    use crate::renderer::pagination::PageItem;
    let mut spans: Vec<Option<ParagraphPages>> = Vec::new();
    spans.resize_with(last - first + 1, || None);
    let Some(result) = core.pagination.get(section_idx) else { return spans };
    // 미룬 조판이 남았으면 쪽 목록의 줄 번호가 지금 글과 다를 수 있다 — 쪽 범위만 쓰고 글자의 쪽은 캐럿으로 잰다.
    let settled = !core.interactive_layout.pending && !core.typeset_tail_pending();
    let before: usize = core.pagination[..section_idx].iter().map(|result| result.pages.len()).sum();
    let mut put = |para: usize, page: u64, lines: Option<(usize, usize)>| {
        let Some(slot) = para.checked_sub(first).and_then(|at| spans.get_mut(at)) else { return };
        let span = slot.get_or_insert(ParagraphPages { first: page, last: page, lines_only: settled, next_line: 0 });
        span.last = page;
        match lines {
            Some((start, end)) if start == span.next_line && end > start => span.next_line = end,
            _ => span.lines_only = false,
        }
    };
    for (page, content) in (before as u64..).zip(&result.pages) {
        for column in &content.column_contents {
            for item in &column.items {
                match item {
                    PageItem::FullParagraph { para_index } => put(*para_index, page, Some((0, usize::MAX))),
                    PageItem::PartialParagraph { para_index, start_line, end_line } => {
                        put(*para_index, page, Some((*start_line, *end_line)));
                    }
                    PageItem::Table { para_index, .. }
                    | PageItem::PartialTable { para_index, .. }
                    | PageItem::Shape { para_index, .. } => put(*para_index, page, None),
                    PageItem::EndnoteSeparator { .. } => {}
                }
            }
            for wrapped in &column.wrap_around_paras {
                put(wrapped.para_index, page, None);
                put(wrapped.table_para_index, page, None);
            }
        }
    }
    spans
}

/// [hwpx-cowork] HTML 표시 사본에 쓸 화면의 자동 쪽 시작을 계산한다. 한글의 HTML 붙여넣기는
/// 저장 LineSeg를 전달받지 않으므로 자동 쪽 경계를 다시 계산해 다음 쪽의 제목을
/// 앞 쪽으로 당길 수 있다. 문단 처음에서 시작하는 쪽만 명시적 쪽 나눔으로 보낸다.
/// 이어지는 문단/표 조각, 다단의 다음 단, 첫 쪽은 새 쪽 나눔이 아니다.
/// [hwpx-cowork] 복사한 문단(`first..=last`)만 잰다 — 구역 전체 문단의 캐럿 위치를 재면 차례 36문단을
/// 복사해도 582문단 문서 전체를 재서 복사 한 번에 0.8초가 걸렸다(2026-11-03 실측). 붙는 문단의 쪽은
/// 앞 문단 끝 쪽보다 뒤이므로, 선택 앞 문단까지 견주던 이전 셈과 결과가 같다.
fn clipboard_page_starts(core: &DocumentCore, section_idx: usize, first: usize, last: usize) -> std::collections::HashSet<usize> {
    let mut starts = std::collections::HashSet::new();
    let Some(section) = core.document.sections.get(section_idx) else { return starts };
    if first > last || first >= section.paragraphs.len() {
        return starts;
    }
    let last = last.min(section.paragraphs.len() - 1);
    // 실제 캐럿 배치와 같은 쪽 정보를 쓴다. pagination의 첫 item만 보면 이전 쪽의
    // 빈 조각/어울림 개체가 선행하여, 화면에서 다음 쪽을 시작하는 제목을 놓친다.
    let page_at = |para, offset| -> Option<u64> {
        let json = core.get_cursor_rect_native(section_idx, para, offset).ok()?;
        serde_json::from_str::<serde_json::Value>(&json).ok()?.get("pageIndex")?.as_u64()
    };
    let spans = paragraph_page_spans(core, section_idx, first, last);
    let mut previous_end: Option<u64> = None;
    for (index, para) in section.paragraphs.iter().enumerate().take(last + 1).skip(first) {
        let span = spans.get(index - first).and_then(Option::as_ref);
        // [hwpx-cowork] 2026-12-28 앞 문단이 끝난 쪽을 넘지 않는 문단은 재어 보아도 답이 달라지지 않는다.
        if span.zip(previous_end).is_some_and(|(span, end)| span.last <= end) {
            continue;
        }
        let (start, end) = match span.filter(|span| span.settles(para, section.section_def.hide_empty_line)) {
            Some(span) => (span.first, span.last),
            None => {
                let Some(start) = page_at(index, 0) else { continue };
                let has_table = para.controls.iter().any(|control| matches!(control, Control::Table(_)));
                let end = match span {
                    // 표가 여러 쪽에 걸치면 셀 밖 캐럿은 표의 첫 쪽에 남을 수 있다.
                    Some(span) if has_table => span.last,
                    _ => page_at(index, para.text.chars().count()).unwrap_or(start),
                };
                (start, end)
            }
        };
        if previous_end.is_some_and(|end| start > end) {
            starts.insert(index);
        }
        previous_end = Some(previous_end.map_or(end, |previous| previous.max(end)));
    }
    starts
}

/// [hwpx-cowork] 한글 '새 문서' 구역 정의. 부분 복사 조각에 싣는다.
/// 내장 빈 문서(2010) 서식에서 한글 2022 새 문서와 다른 값(쪽 높이·미주 구분선·개요 번호 참조)만 고친다(실측).
fn blank_section_def() -> crate::model::document::SectionDef {
    thread_local! {
        static BLANK: crate::model::document::SectionDef = {
            let mut def = crate::parser::parse_hwp(include_bytes!("../../../saved/blank2010.hwp"))
                .ok()
                .and_then(|doc| doc.sections.into_iter().next())
                .map(|section| section.section_def)
                .unwrap_or_default();
            def.page_def.height = 84188;
            def.endnote_shape.separator_length = -4;
            def.endnote_shape.separator_margin_top = 850;
            def.outline_numbering_id = 0;
            def
        };
    }
    BLANK.with(|def| def.clone())
}

pub(super) fn is_single_text_fragment(paragraphs: &[Paragraph]) -> bool {
    let [para] = paragraphs else {
        return false;
    };
    !para.text.is_empty()
        && para.controls.is_empty()
        && para.field_ranges.is_empty()
        && para.orphan_field_ends.is_empty()
        && para.range_tags.is_empty()
        && para.title_marks.is_empty()
        && para.markpen_marks.is_empty()
        && para.ctrl_data_records.iter().all(Option::is_none)
        && para.tab_extended.iter().all(tab_ext_is_placeholder)
}
/// [hwpx-cowork] 2026-12-15 본문 붙여넣기 캐럿 — 논리 위치, 글만 붙일 때의 틈 넣기 자리, 나눌 때 앞 문단에 남길 부호 수
pub(crate) struct BodyCaret {
    logical: usize,
    plan: Option<crate::model::code_gaps::CodeGapInsert>,
    split_keep: usize,
}

impl DocumentCore {
    pub fn has_internal_clipboard_native(&self) -> bool {
        self.clipboard.is_some()
    }

    /// 글자 모양만 옮길 수 있는 실제 한 문단 조각인지 읽는다.
    pub fn clipboard_is_single_text_native(&self) -> bool {
        self.clipboard
            .as_ref()
            .is_some_and(|clipboard| is_single_text_fragment(&clipboard.paragraphs))
    }

    /// 내부 클립보드의 플레인 텍스트를 반환한다.
    pub fn get_clipboard_text_native(&self) -> String {
        self.clipboard
            .as_ref()
            .map(|c| c.plain_text.clone())
            .unwrap_or_default()
    }

    /// 내부 클립보드를 초기화한다.
    pub fn clear_clipboard_native(&mut self) {
        self.clipboard = None;
    }

    /// [hwpx-cowork] Portable copied paragraphs, controls, styles and image bytes.
    pub fn export_clipboard_hwpx_native(&self) -> Result<Vec<u8>, HwpError> {
        self.export_clipboard_hwpx_with_presentation(false, false)
    }

    /// [hwpx-cowork] 같은 PC 의 한/글 원본 형식(Hwp Native) 변환에 넘기는 조각 — 문단 스타일 정의를
    /// 붙여넣기 비교 기준으로 바꿔 글꼴·크기가 받는 문서 스타일로 바뀌지 않게 한다(`hancom_paste_styles`).
    pub fn export_clipboard_hwpx_hancom_native(&self) -> Result<Vec<u8>, HwpError> {
        self.export_clipboard_hwpx_with_presentation(false, true)
    }

    // [hwpx-cowork] 자동 쪽 경계는 HTML 대체 경로의 표시 사본에만 넣는다.
    // Native/portable HWPX와 내부 붙여넣기는 원본의 강제 쪽 나누기를 보존한다.
    fn export_clipboard_hwpx_with_presentation(&self, presentation: bool, hancom: bool) -> Result<Vec<u8>, HwpError> {
        let clip = self.clipboard.as_ref().ok_or_else(|| {
            HwpError::RenderError("클립보드가 비어 있습니다".to_string())
        })?;
        let mut doc = self.document.clone();
        let mut section = doc.sections.get(clip.section_idx).or(doc.sections.first()).cloned().unwrap_or_default();
        section.paragraphs = if presentation {
            clip.paragraphs.clone()
        } else {
            clip.source_section_paragraphs
                .as_ref()
                .unwrap_or(&clip.paragraphs)
                .clone()
        };
        if presentation {
            for &index in &clip.presentation_page_breaks {
                if let Some(para) = section.paragraphs.get_mut(index) {
                    para.set_break(false);
                }
            }
        }
        // [hwpx-cowork] 본문(쪽 여백 안)보다 큰 그림은 '크기 고정'으로 싣는다. 한/글은 붙여넣을 때 단 폭보다 큰 그림을 단 폭에 맞춰
        // 줄이고(한/글 자체 복사·붙여넣기도 같다 — 2025 보고서의 75668×59865 그림이 42519×33632 로), 크기 고정 그림만 그대로 둔다
        // (2026-10-29 한/글 2022 실측: protect="1" 이면 Hwp Native·문서모델 모두 75668×59865 그대로). 일부러 쪽보다 크게 둔 그림을
        // 그대로 옮기려는 것이다 — 본문 안에 드는 그림은 손대지 않는다.
        let body = crate::model::page::PageAreas::from_page_def(&section.section_def.page_def).body_area;
        mark_oversized_pictures_size_protected(&mut section.paragraphs, body.width(), body.height());
        if !clipboard_carries_section(clip) {
            // [hwpx-cowork] 한글은 구역 전체가 아닌 복사에 원본 구역 정의(쪽 설정·바탕쪽·쪽 테두리)를 싣지 않는다.
            // 원본 것을 실으면 빈 문서에 붙일 때 그 구역 설정과 바탕쪽 배경까지 덮어쓴다(실측) → 새 문서 기본값.
            // [hwpx-cowork] 엔진 간 부분 복사에서 '복사 데이터의 용지 포함'은
            // 원본 용지와 여백을 사용한다. 기본 구역으로 머리말·바탕쪽 등은 계속
            // 제외하고, 한/글용 Hwp Native·HTML은 한/글 2022 부분 복사 규칙을 유지한다.
            let mut fragment_def = blank_section_def();
            if !hancom && !presentation {
                fragment_def.page_def = section.section_def.page_def.clone();
            }
            section.section_def = fragment_def;
        }
        section.raw_stream = None;
        section.raw_provenance = None;
        // [hwpx-cowork] 실려 온 구역 나누기(구역을 넘는 복사)마다 구역을 나눈다 — 한/글 조각처럼 구역 파일이 여럿이고 뒤 구역은
        // 원본 정의(바탕쪽 포함)다(docs/SECTIONS.md)
        let mut sections = Vec::new();
        while let Some(at) = section.paragraphs.iter().skip(1).position(|p| p.has_section_break()).map(|i| i + 1) {
            let rest = section.paragraphs.split_off(at);
            let def = rest[0]
                .controls
                .iter()
                .find_map(|c| match c {
                    Control::SectionDef(d) => Some((**d).clone()),
                    _ => None,
                })
                .unwrap_or_default();
            // [hwpx-cowork] This is a new HWPX fragment section: no source HWP5
            // tail belongs to it. The original section retains its owned tail.
            let next = crate::model::document::Section { section_def: def, paragraphs: rest, trailing_lists: None, raw_stream: None, raw_provenance: None };
            sections.push(std::mem::replace(&mut section, next));
        }
        sections.push(section);
        doc.sections = sections;
        doc.preview = None;
        doc.extra_streams.clear();
        doc.hwpx_aux_entries.retain(|(path, _)| path == "version.xml");
        if hancom {
            super::hancom_paste_styles::adapt_styles_for_hancom_paste(&mut doc);
        }
        super::bin_data_prune::prune_unreferenced_bin_data(&mut doc);
        // [hwpx-cowork] Use legacy tab items for the COM conversion of old HWPX.
        // Portable and HTML copies keep the tab definition used by live saves.
        let bytes = if hancom && !presentation {
            crate::serializer::hwpx::serialize_hwpx_for_hancom_clipboard(&doc)
        } else {
            crate::serializer::serialize_hwpx(&doc)
        };
        bytes.map_err(|e| {
            HwpError::RenderError(format!("선택 영역 내보내기 실패: {}", e))
        })
    }

    /// [hwpx-cowork] 한글이 Ctrl+V 때 읽는 문서모델(hwpjson) 보드 HTML.
    /// 브라우저가 쓸 수 있는 HTML 형식에 실으므로 설치 없이 웹 → 한글 원본 구조 붙여넣기가 된다.
    /// 구역·단 정의는 한글처럼 늘 싣고, 원본 구역 정의(바탕쪽·메모 모양·개요 번호 참조)는 구역 전체를 복사할 때만 싣는다.
    pub fn export_clipboard_hancom_html_native(&self) -> Result<String, HwpError> {
        let clip = self.clipboard.as_ref().ok_or_else(|| {
            HwpError::RenderError("클립보드가 비어 있습니다".to_string())
        })?;
        let section_start = clipboard_carries_section(clip);
        let bytes = self.export_clipboard_hwpx_with_presentation(true, true)?;
        let out = crate::document_core::hwpjson::hwpx_package_to_hwpjson(&bytes, section_start)?;
        Ok(crate::document_core::hwpjson::hancom_board_html(&out.json))
    }

    /// 선택 영역을 내부 클립보드에 복사한다.
    ///
    /// 같은 구역 내 start ~ end 범위의 문단을 클립보드에 저장.
    /// 반환값: JSON `{"ok":true,"text":"<plain_text>"}`
    pub fn copy_selection_native(
        &mut self,
        section_idx: usize,
        start_para_idx: usize,
        start_char_offset: usize,
        end_para_idx: usize,
        end_char_offset: usize,
    ) -> Result<String, HwpError> {
        self.copy_selection_from_view_native(
            section_idx,
            (start_para_idx, start_char_offset),
            (end_para_idx, end_char_offset),
            false,
        )
    }

    /// [hwpx-cowork] 한/글 2022에서 부호를 숨기면 부호만 있는 줄의 시작이 부호 뒤에 놓인다.
    /// 그 자리에서 다음 문단까지 선택할 때 자리 차지 표·도형·책갈피 등은 범위 밖이다.
    pub fn copy_selection_from_view_native(
        &mut self,
        section_idx: usize,
        (start_para_idx, start_char_offset): (usize, usize),
        (end_para_idx, end_char_offset): (usize, usize),
        start_after_codes: bool,
    ) -> Result<String, HwpError> {
        // 글자 위치 경계는 끝이 문단 끝이면 뒤에 붙은 개체도 담는다.
        let end_after_control = self
            .document
            .sections
            .get(section_idx)
            .and_then(|section| section.paragraphs.get(end_para_idx))
            .is_some_and(|para| end_char_offset >= para.text.chars().count());
        self.copy_selection_range(
            section_idx,
            start_para_idx,
            (start_char_offset, start_after_codes),
            end_para_idx,
            (end_char_offset, end_after_control),
        )
    }

    /// [hwpx-cowork] 같은 캐럿 자리에 놓인 조판 부호를 번호 범위로 복사한다.
    /// 한/글 2022에서 부호 보기 켬 + Shift+→로 선택한 자리 차지 표·새 번호·책갈피를 블록 저장하면 해당 부호가 들어간다.
    pub fn copy_code_gap_native(
        &mut self,
        section_idx: usize,
        para_idx: usize,
        cell_path: &[(usize, usize, usize)],
        logical_offset: usize,
        gaps: std::ops::Range<usize>,
    ) -> Result<String, HwpError> {
        use crate::model::code_gaps::GapCodeItem;
        let source = self.resolve_control_para(section_idx, para_idx, cell_path)?;
        let codes: Vec<_> = source
            .gap_codes()
            .into_iter()
            .filter(|code| code.logical == logical_offset)
            .collect();
        let selected = codes
            .get(gaps)
            .filter(|codes| !codes.is_empty())
            .ok_or_else(|| HwpError::RenderError("복사할 조판 부호 범위가 올바르지 않습니다".into()))?;
        let mut fragment = Paragraph {
            para_shape_id: source.para_shape_id,
            style_id: source.style_id,
            ..Paragraph::default()
        };
        for code in selected {
            let GapCodeItem::Control(index) = code.item else { continue };
            let control = &source.controls[index];
            if matches!(control, Control::Field(_)) {
                // 짝이 없는 필드 표지는 그 자체로 완전한 필드가 아니다.
                if !selected.iter().any(|end| end.item == GapCodeItem::FieldEnd(index)) {
                    continue;
                }
                if let Some(range) = source.field_ranges.iter().find(|range| range.control_idx == index) {
                    fragment.field_ranges.push(FieldRange {
                        start_char_idx: 0,
                        end_char_idx: 0,
                        control_idx: fragment.controls.len(),
                        ..range.clone()
                    });
                }
            }
            fragment.controls.push(control.clone());
            fragment.ctrl_data_records.push(source.ctrl_data_records.get(index).cloned().flatten());
        }
        if fragment.controls.is_empty() {
            // [hwpx-cowork] 2026-12-15 짝이 없는 표지만 고른 복사 — 한/글 2022 실측(save-cmp 붙여넣기, 보기 켬·끔 모두):
            // · 빈 누름틀 안(안내문이 보이는 자리)에서 끝 표지를 넘겨 고르면 안내문이 글로 복사된다('여기에 입력' 이 글로 붙는다)
            // · 메모·누름틀 시작 표지 하나만 고르면 아무것도 붙지 않는다 — 앞 복사본을 남기지 않고 클립보드를 비운다
            let guide: String = selected
                .iter()
                .filter_map(|code| match code.item {
                    GapCodeItem::FieldEnd(index) if !selected.iter().any(|b| b.item == GapCodeItem::Control(index)) => {
                        let Some(Control::Field(field)) = source.controls.get(index) else { return None };
                        let empty = source
                            .field_ranges
                            .iter()
                            .any(|r| r.control_idx == index && r.start_char_idx == r.end_char_idx);
                        empty.then(|| field.guide_text().map(str::to_string)).flatten()
                    }
                    _ => None,
                })
                .collect();
            if guide.is_empty() {
                return Ok(self.store_clipboard(Vec::new()));
            }
            let at = logical_to_text_offset(source, logical_offset).0;
            fragment.text = guide;
            fragment.char_shapes = vec![crate::model::paragraph::CharShapeRef {
                start_pos: 0,
                char_shape_id: source.char_shape_id_at(at).unwrap_or(0),
            }];
            fragment.rebuild_char_offsets(&[]);
            fragment.char_count = fragment.text.chars().count() as u32 + 1;
            fragment.control_mask = recompute_clipboard_control_mask(&fragment);
            return Ok(self.store_clipboard(vec![fragment]));
        }
        fragment.rebuild_char_offsets(&vec![0; fragment.controls.len()]);
        fragment.control_mask = recompute_clipboard_control_mask(&fragment);
        Ok(self.store_clipboard(vec![fragment]))
    }

    /// [#7444] 선택 영역을 논리 오프셋(글자와 글자처럼 취급 개체·각주·미주를 한 칸씩
    /// 센다)으로 받아 내부 클립보드에 복사한다. 개체 바로 뒤에서 시작한 선택은 그 개체를
    /// 담지 않고, 개체 바로 뒤에서 끝난 선택은 담는다.
    ///
    /// 반환값: JSON `{"ok":true,"text":"<plain_text>"}`
    pub fn copy_selection_logical_native(
        &mut self,
        section_idx: usize,
        start_para_idx: usize,
        start_logical: usize,
        end_para_idx: usize,
        end_logical: usize,
    ) -> Result<String, HwpError> {
        self.copy_selection_logical_with(section_idx, start_para_idx, start_logical, end_para_idx, end_logical, false)
    }

    /// `end_takes_gap` — 끝 자리 틈의 조판 부호를 모두 담는다(틈 자리 복사가 캐럿 뒤 부호를 이미 뺀 사본일 때). 끝 자리 바로 뒤에
    /// 글자처럼 취급한 개체 칸이 있으면 그 개체까지 담게 되므로 그때는 종전대로 둔다.
    fn copy_selection_logical_with(
        &mut self,
        section_idx: usize,
        start_para_idx: usize,
        start_logical: usize,
        end_para_idx: usize,
        end_logical: usize,
        end_takes_gap: bool,
    ) -> Result<String, HwpError> {
        let para = |para_idx: usize| {
            self.document
                .sections
                .get(section_idx)
                .and_then(|section| section.paragraphs.get(para_idx))
        };
        if start_para_idx > end_para_idx
            || (start_para_idx == end_para_idx && start_logical > end_logical)
            || [(start_para_idx, start_logical), (end_para_idx, end_logical)]
                .into_iter()
                .any(|(index, offset)| {
                    para(index).is_none_or(|p| offset > logical_paragraph_length(p))
                })
        {
            return Err(HwpError::RenderError(
                "복사할 논리 범위가 올바르지 않습니다".into(),
            ));
        }
        // [hwpx-cowork] 2026-12-15 틈 자리 복사의 같은 자리 = 그 틈의 부호만 고른 선택(고르지 않은 부호는 이미 뺐다) — 한/글 2022 실측
        // save-cmp 보기 켬 '[쪽 번호]가나' 의 [쪽 번호] 하나만 골라 복사해 붙이면 [쪽 번호] 가 붙는다
        if start_para_idx == end_para_idx
            && start_logical == end_logical
            && !(end_takes_gap && para(end_para_idx).is_some_and(|p| !p.gap_codes_at(end_logical).is_empty()))
        {
            return Ok(super::super::helpers::json_ok_with("\"text\":\"\""));
        }
        if has_only_inline_forms(para(start_para_idx).unwrap())
            || has_only_inline_forms(para(end_para_idx).unwrap())
        {
            let mut selected = Vec::new();
            for index in start_para_idx..=end_para_idx {
                let paragraph = para(index).unwrap();
                if index != start_para_idx && index != end_para_idx {
                    selected.push(paragraph.clone());
                    continue;
                }
                let from = if index == start_para_idx {
                    start_logical
                } else {
                    0
                };
                let to = if index == end_para_idx {
                    end_logical
                } else {
                    logical_paragraph_length(paragraph)
                };
                if has_only_inline_forms(paragraph) {
                    // 같은 글자 자리의 양식도 문단 경계에서 각 논리 칸으로 나눈다.
                    let mut fragment = paragraph.clone();
                    fragment.split_at(to);
                    if from > 0 {
                        fragment = fragment.split_at(from);
                    }
                    selected.push(fragment);
                } else {
                    let start = logical_to_text_offset(paragraph, from);
                    let mut end = logical_to_text_offset(paragraph, to);
                    end.1 |= to == logical_paragraph_length(paragraph);
                    selected.push(clip_paragraph_caret_range_for_clipboard(
                        paragraph, start, end,
                    ));
                }
            }
            return Ok(self.store_clipboard(selected));
        }
        let start = para(start_para_idx).map_or((start_logical, false), |p| {
            logical_to_text_offset(p, start_logical)
        });
        let mut end = para(end_para_idx).map_or((end_logical, false), |p| {
            logical_to_text_offset(p, end_logical)
        });
        // 문단 논리 끝에서 끝나면 copySelection 처럼 문단 끝에 붙은 개체(글자처럼 취급하지
        // 않는 도형·그림·표 등)도 담는다. 이 개체들은 논리 오프셋에 칸이 없다.
        end.1 |= para(end_para_idx).is_some_and(|p| end_logical >= logical_paragraph_length(p));
        // [hwpx-cowork] 2026-12-15 틈 자리 복사: 끝 틈에 남은 부호(캐럿 앞 = 고른 부호)는 개체(그림·표·선 등 글자처럼 취급하지 않는 것)도 담는다 —
        // 한/글 2022 실측 save-cmp 보기 끔 '가나[표]다라' 의 '나' 고르기(끝 = 틈 끝) → 붙이면 '나[표]'
        end.1 |= end_takes_gap
            && para(end_para_idx).is_some_and(|p| {
                !p.gap_codes_at(end_logical).is_empty()
                    && !(end_logical < logical_paragraph_length(p) && logical_to_text_offset(p, end_logical + 1).1)
            });
        self.copy_selection_range(section_idx, start_para_idx, start, end_para_idx, end)
    }

    /// [hwpx-cowork] 2026-12-15 캐럿 두 자리 `(문단, 논리 자리, 틈 자리)` 로 고른 범위를 복사한다 — 고른 범위 밖의 조판 부호는 담지 않는다.
    /// 한/글 2022 실측(Shift+→ 한 칸 고르기 → 복사 → 문단 끝에 붙이기): '가나[감추기]다라' 의
    /// '나' 를 고르면(끝 = [감추기] 앞 틈) '나' 만, '다' 를 고르면(시작 = [감추기] 뒤) '다' 만 붙는다 — 예전에는 맞닿은 [감추기]·[새 번호]·
    /// [책갈피]·[표]·[메모] 가 함께 붙었다. 시작 틈에서는 캐럿 앞 부호(틈 자리 None = 틈 끝이면 모두)를, 끝 틈에서는 캐럿 뒤 부호를 뺀 사본으로
    /// 논리 범위 복사(`copy_selection_logical_native`)를 한다. 틈 부호는 논리 칸이 없어 빼도 논리 자리가 그대로다.
    pub fn copy_selection_code_gaps_native(
        &mut self,
        section_idx: usize,
        (start_para, start_logical, start_gap): (usize, usize, Option<usize>),
        (end_para, end_logical, end_gap): (usize, usize, Option<usize>),
    ) -> Result<String, HwpError> {
        let mut saved: Vec<(usize, Paragraph)> = Vec::new();
        // 끝 틈부터 — 끝에서 빼는 부호(캐럿 뒤)는 앞 차례를 바꾸지 않는다. 두 캐럿이 같은 틈이면(부호만 고른 선택) 끝에서 풀어 낸
        // 필드 표지 가운데 시작 캐럿 앞의 수만큼 시작 틈 자리를 당긴다.
        let same_gap = start_para == end_para && start_logical == end_logical;
        let picked = start_gap != end_gap;
        let mut start_gap = start_gap;
        if let Some(section) = self.document.sections.get_mut(section_idx) {
            for is_start in [false, true] {
                let (para_idx, logical, gap) =
                    if is_start { (start_para, start_logical, start_gap) } else { (end_para, end_logical, end_gap) };
                let Some(para) = section.paragraphs.get_mut(para_idx) else { continue };
                let mut copy = para.clone();
                // 캐럿이 안에 든 필드는 글만 남긴다(틈 차례가 바뀌므로 먼저 — 캐럿 앞에서 뺀 표지 수만큼 틈 자리를 당긴다)
                let before = copy.gap_codes_at(logical);
                let cut = unwrap_cut_fields(&mut copy, logical, gap);
                let shift = |rank: usize| {
                    before.iter().take(rank).filter(|c| cut.contains(&c.item.control_idx())).count()
                };
                let g = gap.map_or(usize::MAX, |g| g - shift(g));
                if !is_start && same_gap {
                    start_gap = start_gap.map(|s| s - shift(s));
                }
                // 시작 틈: 캐럿 앞(rank < gap) 부호를 뺀다 · 끝 틈: 캐럿 뒤(rank >= gap) 부호를 뺀다
                let dropped = drop_gap_codes(&mut copy, logical, |rank| if is_start { rank >= g } else { rank < g });
                if !cut.is_empty() || dropped {
                    if !saved.iter().any(|(i, _)| *i == para_idx) {
                        saved.push((para_idx, para.clone()));
                    }
                    *para = copy;
                }
            }
        }
        // 부호만 고른 선택에서 담을 것이 남지 않으면(반쯤 고른 필드의 표지 하나 등) 클립보드를 비운다 — 고른 것이 있는 복사는 앞 복사본을 남기지
        // 않는다(한/글 2022 실측 save-cmp 보기 켬 메모 시작 부호 하나만 골라 복사해 붙이면 아무것도 붙지 않는다)
        let nothing_left = same_gap
            && picked
            && self
                .document
                .sections
                .get(section_idx)
                .and_then(|s| s.paragraphs.get(start_para))
                .is_some_and(|p| p.gap_codes_at(start_logical).is_empty());
        let result = if nothing_left {
            Ok(self.store_clipboard(Vec::new()))
        } else {
            CLIP_END_TAKES_GAP.with(|c| c.set(true));
            let r = self.copy_selection_logical_with(section_idx, start_para, start_logical, end_para, end_logical, true);
            CLIP_END_TAKES_GAP.with(|c| c.set(false));
            r
        };
        if let Some(section) = self.document.sections.get_mut(section_idx) {
            for (para_idx, original) in saved {
                section.paragraphs[para_idx] = original;
            }
        }
        result
    }

    fn copy_selection_range(
        &mut self,
        section_idx: usize,
        start_para_idx: usize,
        start: (usize, bool),
        end_para_idx: usize,
        end: (usize, bool),
    ) -> Result<String, HwpError> {
        self.resolve_body_format_span(section_idx, start_para_idx, end_para_idx); // [hwpx-cowork] 복사하는 범위의 논리 모양
        self.copy_body_range(section_idx, start_para_idx, start, section_idx, end_para_idx, end)
    }

    /// [hwpx-cowork] 구역을 넘는 선택 영역을 내부 클립보드에 복사한다(모두 선택 등 — docs/SECTIONS.md).
    /// 같은 구역이면 copySelection 과 같다. 반환값: JSON `{"ok":true,"text":"<plain_text>"}`
    pub fn copy_selection_across_native(
        &mut self,
        start_section: usize,
        start_para_idx: usize,
        start_char_offset: usize,
        end_section: usize,
        end_para_idx: usize,
        end_char_offset: usize,
    ) -> Result<String, HwpError> {
        self.finish_range_source(); // [hwpx-cowork] 원본 문단 순서를 재편하는 작업 경계
        let end_after_control = self
            .document
            .sections
            .get(end_section)
            .and_then(|section| section.paragraphs.get(end_para_idx))
            .is_some_and(|para| end_char_offset >= para.text.chars().count());
        self.copy_body_range(
            start_section,
            start_para_idx,
            (start_char_offset, false),
            end_section,
            end_para_idx,
            (end_char_offset, end_after_control),
        )
    }

    /// [hwpx-cowork] 2026-12-15 구역을 넘는 본문 선택 영역의 틈 자리 복사 — 같은 구역이면 `copy_selection_code_gaps_native`,
    /// 구역이 다르면 시작·끝 경계 문단의 범위 밖 조판 부호를 사본에서 뺀 뒤 논리 오프셋으로 `copy_body_range` 를 호출한다.
    pub fn copy_selection_across_code_gaps_native(
        &mut self,
        (start_section, start_para, start_logical, start_gap): (usize, usize, usize, Option<usize>),
        (end_section, end_para, end_logical, end_gap): (usize, usize, usize, Option<usize>),
    ) -> Result<String, HwpError> {
        if start_section == end_section {
            return self.copy_selection_code_gaps_native(
                start_section,
                (start_para, start_logical, start_gap),
                (end_para, end_logical, end_gap),
            );
        }
        if start_section > end_section {
            return Err(HwpError::RenderError("시작 위치가 끝 위치보다 뒤에 있음".to_string()));
        }
        self.finish_range_source();
        let mut saved: Vec<(usize, usize, Paragraph)> = Vec::new();
        for (is_start, sec_idx, para_idx, logical, gap) in [
            (false, end_section, end_para, end_logical, end_gap),
            (true, start_section, start_para, start_logical, start_gap),
        ] {
            let Some(para) = self
                .document
                .sections
                .get_mut(sec_idx)
                .and_then(|s| s.paragraphs.get_mut(para_idx))
            else {
                continue;
            };
            let mut copy = para.clone();
            let before = copy.gap_codes_at(logical);
            let cut = unwrap_cut_fields(&mut copy, logical, gap);
            let shift = |rank: usize| {
                before.iter().take(rank).filter(|c| cut.contains(&c.item.control_idx())).count()
            };
            let g = gap.map_or(usize::MAX, |g| g - shift(g));
            let dropped = drop_gap_codes(&mut copy, logical, |rank| if is_start { rank >= g } else { rank < g });
            if !cut.is_empty() || dropped {
                saved.push((sec_idx, para_idx, para.clone()));
                *para = copy;
            }
        }
        let start = self
            .document
            .sections
            .get(start_section)
            .and_then(|s| s.paragraphs.get(start_para))
            .map_or((start_logical, false), |p| logical_to_text_offset(p, start_logical));
        let mut end = self
            .document
            .sections
            .get(end_section)
            .and_then(|s| s.paragraphs.get(end_para))
            .map_or((end_logical, false), |p| logical_to_text_offset(p, end_logical));
        end.1 |= self
            .document
            .sections
            .get(end_section)
            .and_then(|s| s.paragraphs.get(end_para))
            .is_some_and(|p| {
                end_logical >= logical_paragraph_length(p)
                    || (!p.gap_codes_at(end_logical).is_empty()
                        && !(end_logical < logical_paragraph_length(p)
                            && logical_to_text_offset(p, end_logical + 1).1))
            });
        CLIP_END_TAKES_GAP.with(|c| c.set(true));
        let result = self.copy_body_range(start_section, start_para, start, end_section, end_para, end);
        CLIP_END_TAKES_GAP.with(|c| c.set(false));
        for (sec_idx, para_idx, original) in saved {
            if let Some(para) = self
                .document
                .sections
                .get_mut(sec_idx)
                .and_then(|s| s.paragraphs.get_mut(para_idx))
            {
                *para = original;
            }
        }
        result
    }

    /// 본문 범위 (start_section, start_para, start) ~ (end_section, end_para, end) 를 내부 클립보드에 복사한다.
    /// [hwpx-cowork] 범위 안의 구역 나누기(뒤 구역 첫 문단 머리·파일 안 구역 나누기 문단)는 그 구역의 실제 구역·단 정의째 싣는다 —
    /// 한/글 2022 실측: 구역을 넘는 일부 복사도 넘는 구역 나누기는 원본 정의(가로 용지·바탕쪽 등)로 실리고, 붙이면 그 자리에서 구역이
    /// 나뉜다. 첫 구역 정의는 구역 처음부터 끝 구역 끝까지(모두 선택) 복사할 때만 원본이다(clipboard_carries_section).
    fn copy_body_range(
        &mut self,
        start_section: usize,
        start_para_idx: usize,
        start: (usize, bool),
        end_section: usize,
        end_para_idx: usize,
        end: (usize, bool),
    ) -> Result<String, HwpError> {
        // 인덱스 범위 검증
        let sections = &self.document.sections;
        if start_section >= sections.len() || end_section >= sections.len() {
            return Err(HwpError::RenderError(format!(
                "구역 인덱스 {} 범위 초과",
                start_section.max(end_section)
            )));
        }
        if start_para_idx >= sections[start_section].paragraphs.len()
            || end_para_idx >= sections[end_section].paragraphs.len()
        {
            return Err(HwpError::RenderError(format!(
                "문단 인덱스 범위 초과 (start={}, end={}, total={})",
                start_para_idx,
                end_para_idx,
                sections[start_section].paragraphs.len()
            )));
        }
        if (start_section, start_para_idx) > (end_section, end_para_idx) {
            return Err(HwpError::RenderError(
                "시작 위치가 끝 위치보다 뒤에 있음".to_string(),
            ));
        }
        // [hwpx-cowork] 한글은 구역 전체(모두 선택)를 복사할 때만 원본 구역 정의를 싣는다(실측)
        let last_section = &sections[end_section];
        let whole_section = start_para_idx == 0
            && start.0 == 0
            && end_para_idx + 1 == last_section.paragraphs.len()
            && end.0 >= last_section.paragraphs[end_para_idx].text.chars().count();

        let mut clip_paragraphs = Vec::new();
        let mut presentation_page_breaks = Vec::new();
        // 실을 구역 나누기: 클립 문단 번호 → 구역·단 정의(첫 클립 문단은 붙일 자리 구역에 이어지므로 싣지 않는다)
        let mut breaks: Vec<(usize, Vec<Control>)> = Vec::new();
        for s in start_section..=end_section {
            let section = &sections[s];
            // [hwpx-cowork] 튜토리얼의 시작~끝 표식 같은 부분 선택도 쪽을 넘는다.
            // 구역 정의를 싣는 whole_section 여부와 쪽 경계 보존은 별개다.
            let first = if s == start_section { start_para_idx } else { 0 };
            let last = if s == end_section { end_para_idx } else { section.paragraphs.len() - 1 };
            // [hwpx-cowork] 2026-12-28 구역 전체 복사는 아래에서 이 답을 쓰지 않으므로 구하지 않는다.
            let page_starts = if whole_section {
                std::collections::HashSet::new()
            } else {
                clipboard_page_starts(self, s, first, last)
            };
            for i in first..=last {
                let para = &section.paragraphs[i];
                let from = if s == start_section && i == start_para_idx { start } else { (0, false) };
                let to = if s == end_section && i == end_para_idx {
                    end
                } else {
                    (para.text.chars().count(), true)
                };
                if !clip_paragraphs.is_empty() && para.has_section_break() {
                    breaks.push((clip_paragraphs.len(), section_break_defs(section, i)));
                }
                let copied = if from == (0, false) && to.1 && to.0 >= para.text.chars().count() {
                    para.clone()
                } else {
                    clip_paragraph_caret_range_for_clipboard(para, from, to)
                };
                // [hwpx-cowork] HTML 표시 사본에만 자동 경계를 명시한다. 원본 문단과
                // portable 조각은 자동 경계를 강제 나누기로 바꾸지 않는다.
                // [hwpx-cowork] 2026-11-23 구역 전체 복사에는 싣지 않는다. 한/글은 그 복사에 원본 구역 정의를
                // 싣고 빈 문서에서 같은 쪽 설정으로 다시 조판하므로 강제 나누기가 필요 없다. 실으면 한/글이 붙일 때
                // 바꾼 스타일 때문에 자연 경계가 한 문단 앞당겨진 자리 뒤에 빈 쪽 하나가 더 생겼다(주간회의 문서:
                // 한/글 자체 복사·붙여넣기 8쪽, 우리 보드 9쪽이었다).
                if !whole_section && i > first && page_starts.contains(&i) && !copied.has_section_break() {
                    presentation_page_breaks.push(clip_paragraphs.len());
                }
                clip_paragraphs.push(copied);
            }
        }

        // [hwpx-cowork] A whole copied section retains its source frame in a
        // standalone portable document. Capture it before structural stripping
        // marks all body rows dirty for insertion into an existing document.
        let source_section_paragraphs = whole_section.then(|| clip_paragraphs.clone());
        // 구조적 컨트롤(SectionDef, ColumnDef 등) 제거 — 텍스트 복사에 불필요
        for para in &mut clip_paragraphs {
            strip_structural_controls_for_text_clipboard(para);
        }
        // [hwpx-cowork] 넘는 구역 나누기는 다시 싣는다(붙일 때 구역이 나뉜다)
        for (i, defs) in breaks {
            clip_paragraphs[i].put_section_break(defs);
        }
        let section_idx = start_section;

        // 플레인 텍스트 추출
        let plain_text: String = clip_paragraphs
            .iter()
            .map(super::code_controls::text_with_auto_numbers) // [hwpx-cowork] 자동 번호는 보이는 번호로
            .collect::<Vec<_>>()
            .join("\n");

        let escaped = super::super::helpers::json_escape(&plain_text);

        self.clipboard = Some(ClipboardData {
            source_section_paragraphs,
            paragraphs: clip_paragraphs,
            presentation_page_breaks,
            plain_text: plain_text.clone(),
            copied_table_text_reflowed: false,
            section_start: whole_section,
            section_idx,
        });

        Ok(super::super::helpers::json_ok_with(&format!("\"text\":\"{}\"", escaped)))
    }

    fn store_clipboard(&mut self, mut paragraphs: Vec<Paragraph>) -> String {
        for para in &mut paragraphs { strip_structural_controls_for_text_clipboard(para); }
        let plain_text = paragraphs.iter().map(super::code_controls::text_with_auto_numbers).collect::<Vec<_>>().join("\n");
        let escaped = super::super::helpers::json_escape(&plain_text);
        self.clipboard = Some(ClipboardData { source_section_paragraphs: None, paragraphs, presentation_page_breaks: Vec::new(), plain_text, copied_table_text_reflowed: false, section_start: false, section_idx: 0 });
        super::super::helpers::json_ok_with(&format!("\"text\":\"{}\"", escaped))
    }

    /// 표 셀 내부 선택 영역을 내부 클립보드에 복사한다.
    pub fn copy_selection_in_cell_native(
        &mut self,
        section_idx: usize,
        parent_para_idx: usize,
        control_idx: usize,
        cell_idx: usize,
        start_cell_para_idx: usize,
        start_char_offset: usize,
        end_cell_para_idx: usize,
        end_char_offset: usize,
    ) -> Result<String, HwpError> {
        let is_table = self
            .document
            .sections
            .get(section_idx)
            .and_then(|section| section.paragraphs.get(parent_para_idx))
            .is_some_and(|para| matches!(para.controls.get(control_idx), Some(Control::Table(_))));
        if !is_table {
            // [hwpx-cowork] 2026-11-24 글상자(그리기 개체의 글) 안 선택도 이 진입점으로 온다 — 편집기는 한 단계
            // 경로(표 칸·글상자)를 이 함수로 복사한다. 종전에는 '표가 아님'으로 멈춰 클립보드가 비었다(사용자 문서
            // 1쪽 제목 글상자 — 드래그·Ctrl+A 뒤 복사가 아무것도 싣지 않음). 표가 아니면 같은 자리를 가리키는
            // 경로 함수(글상자를 아는 `resolve_paragraph_by_path`)로 넘긴다.
            return self.copy_selection_in_cell_by_path_native(
                section_idx,
                parent_para_idx,
                &[(control_idx, cell_idx, start_cell_para_idx)],
                start_cell_para_idx,
                start_char_offset,
                end_cell_para_idx,
                end_char_offset,
            );
        }
        // 셀 문단 리스트 접근
        let cell_paragraphs = {
            let section =
                self.document.sections.get(section_idx).ok_or_else(|| {
                    HwpError::RenderError(format!("구역 {} 범위 초과", section_idx))
                })?;
            let para = section.paragraphs.get(parent_para_idx).ok_or_else(|| {
                HwpError::RenderError(format!("문단 {} 범위 초과", parent_para_idx))
            })?;
            let table = match para.controls.get(control_idx) {
                Some(Control::Table(t)) => t,
                _ => return Err(HwpError::RenderError("표가 아님".to_string())),
            };
            // [hwpx-cowork] 표 캡션(65534 — 캡션 편집 진입이 주는 평면 자리)도 복사한다(종전 '셀 65534 범위 초과')
            if cell_idx == crate::document_core::TABLE_CAPTION_CELL_SENTINEL {
                &table
                    .caption
                    .as_ref()
                    .ok_or_else(|| HwpError::RenderError("표에 캡션이 없습니다".to_string()))?
                    .paragraphs
            } else {
                let cell = table
                    .cells
                    .get(cell_idx)
                    .ok_or_else(|| HwpError::RenderError(format!("셀 {} 범위 초과", cell_idx)))?;
                &cell.paragraphs
            }
        };

        if start_cell_para_idx >= cell_paragraphs.len()
            || end_cell_para_idx >= cell_paragraphs.len()
        {
            return Err(HwpError::RenderError(
                "셀 문단 인덱스 범위 초과".to_string(),
            ));
        }

        let mut clip_paragraphs = Vec::new();
        // [hwpx-cowork] 복사 글(바깥에 붙일 글자)은 원문 문단에서 센다 — 자동 번호 자리표를 번호로
        let mut plains: Vec<String> = Vec::new();

        if start_cell_para_idx == end_cell_para_idx {
            let src = &cell_paragraphs[start_cell_para_idx];
            plains.push(super::code_controls::text_range_with_auto_numbers(src, start_char_offset, end_char_offset));
            clip_paragraphs.push(clip_paragraph_text_range_for_clipboard(src, start_char_offset, end_char_offset));
        } else {
            let first_text_len = cell_paragraphs[start_cell_para_idx].text.chars().count();
            plains.push(super::code_controls::text_range_with_auto_numbers(&cell_paragraphs[start_cell_para_idx], start_char_offset, first_text_len));
            clip_paragraphs.push(clip_paragraph_text_range_for_clipboard(
                &cell_paragraphs[start_cell_para_idx],
                start_char_offset,
                first_text_len,
            ));

            for i in (start_cell_para_idx + 1)..end_cell_para_idx {
                plains.push(super::code_controls::text_with_auto_numbers(&cell_paragraphs[i]));
                clip_paragraphs.push(cell_paragraphs[i].clone());
            }

            plains.push(super::code_controls::text_range_with_auto_numbers(&cell_paragraphs[end_cell_para_idx], 0, end_char_offset));
            clip_paragraphs.push(clip_paragraph_text_range_for_clipboard(
                &cell_paragraphs[end_cell_para_idx],
                0,
                end_char_offset,
            ));
        }

        for para in &mut clip_paragraphs {
            strip_structural_controls_for_text_clipboard(para);
        }

        let plain_text: String = plains.join("\n");

        let escaped = super::super::helpers::json_escape(&plain_text);

        self.clipboard = Some(ClipboardData {
            source_section_paragraphs: None,
            paragraphs: clip_paragraphs,
            plain_text: plain_text.clone(),
            copied_table_text_reflowed: false,
            section_start: false,
            presentation_page_breaks: Vec::new(),
            section_idx: 0,
        });

        Ok(super::super::helpers::json_ok_with(&format!(
            "\"text\":\"{}\"",
            escaped
        )))
    }

    /// 전체 cellPath가 가리키는 중첩 셀의 선택 영역을 내부 클립보드에 복사한다(#4272).
    pub fn copy_selection_in_cell_by_path_native(
        &mut self,
        section_idx: usize,
        parent_para_idx: usize,
        path: &[(usize, usize, usize)],
        start_cell_para_idx: usize,
        start_char_offset: usize,
        end_cell_para_idx: usize,
        end_char_offset: usize,
    ) -> Result<String, HwpError> {
        if path.is_empty() {
            return Err(HwpError::RenderError("경로가 비어있습니다".to_string()));
        }
        if start_cell_para_idx > end_cell_para_idx {
            return Err(HwpError::RenderError(
                "시작 위치가 끝 위치보다 뒤에 있음".to_string(),
            ));
        }

        let mut clip_paragraphs = Vec::new();
        let mut plains: Vec<String> = Vec::new();
        for cell_para_idx in start_cell_para_idx..=end_cell_para_idx {
            let mut para_path = path.to_vec();
            para_path.last_mut().unwrap().2 = cell_para_idx;
            let para = self.resolve_paragraph_by_path(section_idx, parent_para_idx, &para_path)?;
            let start = if cell_para_idx == start_cell_para_idx {
                start_char_offset
            } else {
                0
            };
            let end = if cell_para_idx == end_cell_para_idx {
                end_char_offset
            } else {
                para.text.chars().count()
            };
            // [hwpx-cowork] 복사 글은 원문 문단에서(자동 번호 자리표 → 번호)
            plains.push(super::code_controls::text_range_with_auto_numbers(para, start, end));
            clip_paragraphs.push(clip_paragraph_text_range_for_clipboard(para, start, end));
        }

        for para in &mut clip_paragraphs {
            strip_structural_controls_for_text_clipboard(para);
        }
        let plain_text = plains.join("\n");
        let escaped = super::super::helpers::json_escape(&plain_text);
        self.clipboard = Some(ClipboardData {
            source_section_paragraphs: None,
            paragraphs: clip_paragraphs,
            plain_text,
            copied_table_text_reflowed: false,
            section_start: false,
            presentation_page_breaks: Vec::new(),
            section_idx: 0,
        });

        Ok(super::super::helpers::json_ok_with(&format!(
            "\"text\":\"{}\"",
            escaped
        )))
    }

    /// [hwpx-cowork] 2026-12-15 표 칸·캡션·글상자 안 선택 영역의 틈 자리·논리 오프셋 복사.
    /// 같은 자리 틈 안 부호만 고른 경우 `copy_code_gap_native` 로, 그 밖에는 경계 틈 밖 부호를 뺀 사본으로
    /// 논리 오프셋 범위를 잘라 인라인 개체(차트·그림·표·수식)와 조판 부호를 정확히 담는다.
    pub fn copy_selection_in_cell_code_gaps_native(
        &mut self,
        section_idx: usize,
        parent_para_idx: usize,
        path: &[(usize, usize, usize)],
        (start_para, start_logical, start_gap): (usize, usize, Option<usize>),
        (end_para, end_logical, end_gap): (usize, usize, Option<usize>),
    ) -> Result<String, HwpError> {
        if path.is_empty() {
            return Err(HwpError::RenderError("경로가 비어있습니다".to_string()));
        }
        let order = |p: usize, l: usize, g: Option<usize>| (p, l, g.unwrap_or(usize::MAX));
        if order(start_para, start_logical, start_gap) > order(end_para, end_logical, end_gap) {
            return Err(HwpError::RenderError("시작 위치가 끝 위치보다 뒤에 있음".to_string()));
        }
        if start_para == end_para && start_logical == end_logical {
            let mut para_path = path.to_vec();
            para_path.last_mut().unwrap().2 = start_para;
            let n = self
                .resolve_paragraph_by_path(section_idx, parent_para_idx, &para_path)?
                .gap_codes_at(start_logical)
                .len();
            let a = start_gap.unwrap_or(n).min(n);
            let b = end_gap.unwrap_or(n).min(n);
            if a >= b {
                return Ok(super::super::helpers::json_ok_with("\"text\":\"\""));
            }
            return self.copy_code_gap_native(section_idx, parent_para_idx, &para_path, start_logical, a..b);
        }

        let mut clip_paragraphs = Vec::new();
        let mut plains: Vec<String> = Vec::new();
        for cell_para_idx in start_para..=end_para {
            let mut para_path = path.to_vec();
            para_path.last_mut().unwrap().2 = cell_para_idx;
            let orig = self.resolve_paragraph_by_path(section_idx, parent_para_idx, &para_path)?;
            let mut work = orig.clone();
            let mut adj_start_gap = start_gap;
            if cell_para_idx == end_para {
                let before_start = (cell_para_idx == start_para).then(|| work.gap_codes_at(start_logical));
                let before_end = work.gap_codes_at(end_logical);
                let cut = unwrap_cut_fields(&mut work, end_logical, end_gap);
                let shift_end = |rank: usize| {
                    before_end.iter().take(rank).filter(|c| cut.contains(&c.item.control_idx())).count()
                };
                if let Some(bs) = before_start {
                    adj_start_gap = adj_start_gap.map(|s| {
                        s - bs.iter().take(s).filter(|c| cut.contains(&c.item.control_idx())).count()
                    });
                }
                let g = end_gap.map_or(usize::MAX, |g| g - shift_end(g));
                drop_gap_codes(&mut work, end_logical, |rank| rank < g);
            }
            if cell_para_idx == start_para {
                let before_start = work.gap_codes_at(start_logical);
                let cut = unwrap_cut_fields(&mut work, start_logical, adj_start_gap);
                let shift_start = |rank: usize| {
                    before_start.iter().take(rank).filter(|c| cut.contains(&c.item.control_idx())).count()
                };
                let g = adj_start_gap.map_or(usize::MAX, |g| g - shift_start(g));
                drop_gap_codes(&mut work, start_logical, |rank| rank >= g);
            }
            let from_logical = if cell_para_idx == start_para { start_logical } else { 0 };
            let work_logical_len = logical_paragraph_length(&work);
            let to_logical = if cell_para_idx == end_para { end_logical.min(work_logical_len) } else { work_logical_len };
            let from = logical_to_text_offset(&work, from_logical.min(work_logical_len));
            let mut to = logical_to_text_offset(&work, to_logical);
            to.1 |= to_logical >= work_logical_len
                || (!work.gap_codes_at(to_logical).is_empty()
                    && !(to_logical < work_logical_len && logical_to_text_offset(&work, to_logical + 1).1));
            plains.push(super::code_controls::text_range_with_auto_numbers(&work, from.0, to.0));
            CLIP_END_TAKES_GAP.with(|c| c.set(true));
            let clipped = if from == (0, false) && to.1 && to.0 >= work.text.chars().count() {
                work
            } else {
                clip_paragraph_caret_range_for_clipboard(&work, from, to)
            };
            CLIP_END_TAKES_GAP.with(|c| c.set(false));
            clip_paragraphs.push(clipped);
        }

        for para in &mut clip_paragraphs {
            strip_structural_controls_for_text_clipboard(para);
        }
        let plain_text = plains.join("\n");
        let escaped = super::super::helpers::json_escape(&plain_text);
        self.clipboard = Some(ClipboardData {
            source_section_paragraphs: None,
            paragraphs: clip_paragraphs,
            plain_text,
            copied_table_text_reflowed: false,
            section_start: false,
            presentation_page_breaks: Vec::new(),
            section_idx: 0,
        });
        Ok(super::super::helpers::json_ok_with(&format!("\"text\":\"{}\"", escaped)))
    }

    /// 컨트롤 객체(표, 이미지, 도형)를 내부 클립보드에 복사한다.
    pub fn copy_control_native(
        &mut self,
        section_idx: usize,
        para_idx: usize,
        cell_path: &[(usize, usize, usize)],
        control_idx: usize,
    ) -> Result<String, HwpError> {
        let copied_table_text_reflowed = cell_path.is_empty()
            && self.table_text_reflowed_path_exists(section_idx, para_idx, control_idx);
        // [Task #1161] cell_path 가 비면 본문, 아니면 셀/글상자 안 문단.
        let para = self.resolve_control_para(section_idx, para_idx, cell_path)?;
        let control = para
            .controls
            .get(control_idx)
            .ok_or_else(|| HwpError::RenderError(format!("컨트롤 {} 범위 초과", control_idx)))?;

        // 컨트롤을 포함하는 단일 문단 생성
        // text는 비워둠 (serialize_para_text가 controls에서 확장 제어문자를 생성)
        // control_mask: 1 << ctrl_char_code (Table/Shape=0x000B→bit11=0x800 등)
        let ctrl_char_code = match control {
            Control::Table(_) | Control::Shape(_) | Control::Picture(_) | Control::Equation(_) => 0x000Bu16,
            Control::SectionDef(_) | Control::ColumnDef(_) => 0x0002u16,
            Control::Footnote(_) | Control::Endnote(_) => 0x0011u16,
            Control::Header(_) | Control::Footer(_) => 0x0010u16,
            Control::AutoNumber(_) | Control::NewNumber(_) => 0x0012u16,
            _ => 0x000Bu16,
        };
        // 컨트롤 치수에 맞는 line_segs 생성 (insert_picture_native 패턴)
        let ctrl_line_seg = {
            let ctrl_height = match control {
                Control::Picture(pic) => pic.common.height as i32,
                Control::Shape(shape) => shape.common().height as i32,
                _ => 0,
            };
            if ctrl_height > 0 {
                LineSeg {
                    text_start: 0,
                    line_height: ctrl_height,
                    text_height: ctrl_height,
                    baseline_distance: (ctrl_height * 850) / 1000,
                    line_spacing: 600,
                    tag: LineSeg::TAG_SINGLE_SEGMENT_LINE,
                    ..Default::default()
                }
            } else {
                LineSeg {
                    text_start: 0,
                    line_height: 400,
                    text_height: 400,
                    baseline_distance: 320,
                    tag: LineSeg::TAG_SINGLE_SEGMENT_LINE,
                    ..Default::default()
                }
            }
        };

        let clip_para = Paragraph {
            text: String::new(),
            char_count: 9, // 확장 제어문자(8 code units) + 문단끝(1)
            control_mask: 1u32 << ctrl_char_code,
            char_offsets: vec![],
            char_shapes: vec![crate::model::paragraph::CharShapeRef {
                start_pos: 0,
                // 원본 문단 첫 글자가 아니라 컨트롤 앵커 위치의 글자모양을 복사한다.
                char_shape_id: para
                    .char_shape_id_at(
                        para.control_text_positions()
                            .get(control_idx)
                            .copied()
                            .unwrap_or(0),
                    )
                    .unwrap_or(0),
            }],
            line_segs: vec![ctrl_line_seg],
            para_shape_id: para.para_shape_id,
            style_id: para.style_id,
            controls: vec![control.clone()],
            ctrl_data_records: vec![para.ctrl_data_records.get(control_idx).cloned().flatten()],
            has_para_text: true,
            ..Default::default()
        };

        let plain_text = match control {
            Control::Table(_) => "[표]".to_string(),
            Control::Picture(_) => "[그림]".to_string(),
            Control::Shape(_) => "[도형]".to_string(),
            _ => "[컨트롤]".to_string(),
        };

        self.clipboard = Some(ClipboardData {
            source_section_paragraphs: None,
            paragraphs: vec![clip_para],
            presentation_page_breaks: Vec::new(),
            plain_text: plain_text.clone(),
            copied_table_text_reflowed,
            section_start: false,
            section_idx,
        });
        // [Task #1161] 새 컨트롤 복사 → cascade 리셋(다음 첫 붙여넣기부터 누적 시작).
        self.paste_cascade_count = 0;

        Ok(super::super::helpers::json_ok_with(&format!(
            "\"text\":\"{}\"",
            plain_text
        )))
    }

    // [hwpx-cowork] Keep shared object anchors and preserve document order.
    pub fn copy_controls_native(
        &mut self, targets: &mut [(usize, usize, Vec<(usize, usize, usize)>, usize)],
    ) -> Result<String, HwpError> {
        if targets.is_empty() {
            return Ok("{\"ok\":false}".to_string());
        }
        targets.sort_unstable();
        let previous = self.clipboard.take();
        let result = (|| {
            let mut paragraphs: Vec<Paragraph> = Vec::new();
            let mut text = Vec::new();
            let mut last_anchor = None;
            for (sec, para, path, control) in targets.iter() {
                self.copy_control_native(*sec, *para, path, *control)?;
                let mut clip = self.clipboard.take().expect("copied control");
                let paragraph = clip.paragraphs.remove(0);
                let anchor = (*sec, *para, path);
                if last_anchor == Some(anchor) {
                    paragraphs.last_mut().expect("previous anchor").merge_from(&paragraph);
                } else {
                    paragraphs.push(paragraph);
                    last_anchor = Some(anchor);
                }
                text.push(clip.plain_text);
            }
            Ok(ClipboardData {
                source_section_paragraphs: None, paragraphs, plain_text: text.join("\n"),
                copied_table_text_reflowed: false, section_start: false,
                presentation_page_breaks: Vec::new(), section_idx: targets[0].0,
            })
        })();
        match result {
            Ok(clip) => {
                self.clipboard = Some(clip);
                Ok("{\"ok\":true}".to_string())
            }
            Err(error) => {
                self.clipboard = previous;
                Err(error)
            }
        }
    }

    pub fn export_clipboard_fragment_html_native(&self) -> Result<String, HwpError> {
        let clip = self.clipboard.as_ref().ok_or_else(|| {
            HwpError::RenderError("클립보드가 비어 있습니다".to_string())
        })?;
        let mut html = String::from("<html><body><!--StartFragment-->");
        for p in &clip.paragraphs {
            html.push_str(&self.paragraph_to_html(p, None, None));
        }
        html.push_str("<!--EndFragment--></body></html>");
        Ok(html)
    }

    /// 내부 클립보드의 내용을 캐럿 위치에 붙여넣는다 (본문 문단).
    pub fn paste_internal_native(
        &mut self,
        section_idx: usize,
        para_idx: usize,
        char_offset: usize,
    ) -> Result<String, HwpError> {
        // [hwpx-cowork] 2026-12-15 본문 캐럿은 논리 위치(글자처럼 취급한 개체 = 한 칸)다. 예전에는 글만 붙일 때 이 값을 글자 위치로
        // 써서, 글자처럼 취급한 표·그림·각주·수식이 든 문단 끝에 붙이면 문서 조각 길이 '범위 초과'로 아무것도 붙이지 않았고
        // 부호 틈 자리도 보지 않아 숨은 부호 뒤(틈 끝) 캐럿에서 글이 부호 앞에 들어갔다(한/글 2022 대조 codes_hangul_all 붙여넣기).
        let gap = crate::model::code_gaps::take_pending_paste_gap();
        self.paste_internal_body_native(section_idx, para_idx, char_offset, gap)
    }

    /// [hwpx-cowork] 2026-12-15 본문 붙여넣기 — 논리 위치 `logical` 의 틈 자리 `gap`(앞 부호 수, None = 모름)에 붙인다.
    /// 글만 붙이면 글자 입력과 같은 넣기 자리(`insert_gap_at` → `code_gap_insert`), 문단·개체를 붙이면 Enter 와 같은 나눔
    /// (캐럿 앞 부호는 앞 문단, 뒤 부호는 뒤 조각 — `split_paragraph_at_code_gap_native` 와 같은 한/글 2022 실측).
    pub fn paste_internal_body_native(
        &mut self,
        section_idx: usize,
        para_idx: usize,
        logical: usize,
        gap: Option<usize>,
    ) -> Result<String, HwpError> {
        let para = self
            .document
            .sections
            .get(section_idx)
            .and_then(|section| section.paragraphs.get(para_idx))
            .ok_or_else(|| HwpError::RenderError(format!("붙일 문단 {}/{} 범위 초과", section_idx, para_idx)))?;
        if logical > logical_paragraph_length(para) {
            return Err(HwpError::RenderError("붙일 캐럿 위치를 확인해 주세요".into()));
        }
        let (text, after_control) = logical_to_text_offset(para, logical);
        let target = super::code_controls::CodeTarget { sec: section_idx, para: para_idx, path: Vec::new() };
        let gap = self.insert_gap_at(&target, para, logical, gap);
        let caret = BodyCaret {
            logical,
            plan: para.code_gap_insert(logical, gap),
            split_keep: gap.unwrap_or(usize::MAX),
        };
        self.paste_internal_at_caret_native(section_idx, para_idx, text, after_control, Some(caret))
    }

    /// 순수 서식 글 조각은 본문 논리 캐럿과 일반 입력의 필드 소속을 따른다.
    pub fn paste_internal_text_logical_native(
        &mut self,
        section_idx: usize,
        para_idx: usize,
        logical_offset: usize,
    ) -> Result<String, HwpError> {
        if !self.clipboard_is_single_text_native() {
            return Ok("{\"ok\":false,\"error\":\"not a single text fragment\"}".into());
        }
        let para = self
            .document
            .sections
            .get(section_idx)
            .and_then(|section| section.paragraphs.get(para_idx))
            .ok_or_else(|| HwpError::RenderError("붙일 본문 위치를 확인해 주세요".into()))?;
        if logical_offset > logical_paragraph_length(para) {
            return Err(HwpError::RenderError(
                "붙일 캐럿 위치를 확인해 주세요".into(),
            ));
        }
        let (text, after_control) = logical_to_text_offset(para, logical_offset);
        self.paste_internal_at_caret_native(section_idx, para_idx, text, after_control, None)
    }

    fn paste_internal_at_caret_native(
        &mut self,
        section_idx: usize,
        para_idx: usize,
        char_offset: usize,
        after_control: bool,
        caret: Option<BodyCaret>,
    ) -> Result<String, HwpError> {
        self.finish_range_source(); // [hwpx-cowork] 원본 문단 순서를 재편하는 작업 경계
        let mut clip_paras = match &self.clipboard {
            Some(c) if !c.paragraphs.is_empty() => c.paragraphs.clone(),
            _ => return Ok("{\"ok\":false,\"error\":\"clipboard empty\"}".to_string()),
        };
        // 인덱스 검증
        if section_idx >= self.document.sections.len() {
            return Err(HwpError::RenderError(format!(
                "구역 {} 범위 초과",
                section_idx
            )));
        }
        if para_idx >= self.document.sections[section_idx].paragraphs.len() {
            return Err(HwpError::RenderError(format!(
                "문단 {} 범위 초과",
                para_idx
            )));
        }

        super::clone_identity::reidentify_clipboard(&self.document, &mut clip_paras)?;
        drop_pasted_bookmarks(&mut clip_paras, &self.bookmark_names()); // [hwpx-cowork] 2026-12-15
        // Reidentify prunes memo fragments; report what actually remains.
        let contains_field = clipboard_paragraphs_contain_field(&clip_paras);
        self.document.sections[section_idx].raw_stream = None;

        let clip_count = clip_paras.len();

        // [hwpx-cowork] 탭은 폭·채움·정렬 메타데이터가 있어 구조 병합 경로로 보낸다.
        if clip_count == 1 && clip_paras[0].controls.is_empty() && !clip_paras[0].text.contains('\t') {
            // 단일 문단 텍스트 붙여넣기 (컨트롤 없음)
            let clip_text = clip_paras[0].text.clone();
            let clip_char_shapes = clip_paras[0].char_shapes.clone();
            let clip_char_offsets = clip_paras[0].char_offsets.clone();
            let new_chars = clip_text.chars().count();

            // 텍스트 삽입 — [hwpx-cowork] 2026-12-15 부호 틈 가운데 캐럿이면 글자 입력과 같은 넣기 자리
            crate::model::code_gaps::set_pending_gap_insert(caret.as_ref().and_then(|c| c.plan.clone()));
            super::text_editing::insert_body_text_with_field_affinity(
                &mut self.document.sections[section_idx].paragraphs[para_idx],
                self.active_field.as_ref(),
                section_idx,
                para_idx,
                char_offset,
                after_control,
                &clip_paras[0],
            );
            crate::model::code_gaps::set_pending_gap_insert(None);

            // 클립보드의 글자 모양 적용
            self.apply_clipboard_char_shapes(
                section_idx,
                para_idx,
                char_offset,
                &clip_char_shapes,
                &clip_char_offsets,
                new_chars,
            );

            // [Task #2299] 리셋 판별용 — reflow 이전 저장 흐름 end 캡처.
            let stored_end_for_reset = crate::renderer::composer::paragraph_flow_end(
                &self.document.sections[section_idx].paragraphs[para_idx],
            );
            self.reflow_paragraph(section_idx, para_idx);
            // [Task #2299] 붙여넣기로 문단 높이가 변했으므로 하류 vpos 를 재연결한다.
            // 생략하면 후속 문단 first < 커진 end 세임이 저장돼 이후 편집의 리셋
            // 보존이 이를 단/쪽 경계로 오인한다.
            let doc_hwp3_layout = self.document.layout_profile().hwp3_layout();
            crate::renderer::composer::recalculate_section_vpos(
                &mut self.document.sections[section_idx].paragraphs,
                para_idx,
                None,
                stored_end_for_reset,
                &self.styles,
                self.dpi,
                doc_hwp3_layout,
            );
            self.recompose_paragraph(section_idx, para_idx);
            self.paginate_if_needed();

            // [hwpx-cowork] 2026-12-15 돌려주는 캐럿도 받은 축(논리 위치)으로
            let new_offset = caret.as_ref().map_or(char_offset, |c| c.logical) + new_chars;
            self.event_log.push(DocumentEvent::ContentPasted {
                section: section_idx,
                para: para_idx,
            });
            return Ok(super::super::helpers::json_ok_with(&format!(
                "\"paraIdx\":{},\"charOffset\":{},\"containsField\":{}",
                para_idx, new_offset, contains_field
            )));
        }

        // 다중 문단 또는 컨트롤 포함 붙여넣기
        // 1. 현재 문단을 캐럿 위치에서 분할
        // [hwpx-cowork] 2026-12-15 `split_at` 은 논리 위치를 받는다 — 본문 캐럿이면 그 논리 위치와 틈 자리(Enter 와 같은 나눔)
        let right_half = match &caret {
            Some(c) => {
                crate::model::code_gaps::set_pending_split_keep(Some(c.split_keep));
                let r = self.document.sections[section_idx].paragraphs[para_idx].split_at(c.logical);
                crate::model::code_gaps::set_pending_split_keep(None);
                r
            }
            None => self.document.sections[section_idx].paragraphs[para_idx].split_at(char_offset),
        };

        // 2. 왼쪽 절반에 첫 번째 클립보드 문단 병합
        self.document.sections[section_idx].paragraphs[para_idx].merge_from(&clip_paras[0]);

        // 3. 나머지 클립보드 문단 삽입
        let mut insert_idx = para_idx + 1;
        for i in 1..clip_count {
            self.document.sections[section_idx]
                .paragraphs
                .insert(insert_idx, clip_paras[i].clone());
            insert_idx += 1;
        }

        // 4. 마지막 삽입된 문단에 오른쪽 절반 병합
        let last_para_idx = insert_idx - 1;
        // [hwpx-cowork] 2026-12-15 붙인 뒤 캐럿 = 붙인 조각 끝의 논리 위치(글자 위치로 돌려주면 개체가 든 문단에서 캐럿이 앞으로 밀렸다)
        let left_logical = caret.as_ref().map(|_| {
            logical_paragraph_length(&self.document.sections[section_idx].paragraphs[last_para_idx])
        });
        let merge_point =
            self.document.sections[section_idx].paragraphs[last_para_idx].merge_from(&right_half);
        let merge_point = left_logical.unwrap_or(merge_point);

        // 5. 영향받는 모든 문단 리플로우
        for i in para_idx..=last_para_idx {
            self.reflow_paragraph(section_idx, i);
        }

        // [Task #2299] 삽입 문단들의 vpos 를 흐름에 연결한다. 클립보드 클론의
        // 원본 좌표/placeholder 를 방치하면 이후 편집의 vpos 재계산이 이를 저장
        // 단/쪽 리셋으로 오인해 영구 고착시킨다 — 신규 구간은 리셋 보존에서 제외.
        let doc_hwp3_layout = self.document.layout_profile().hwp3_layout();
        crate::renderer::composer::recalculate_section_vpos(
            &mut self.document.sections[section_idx].paragraphs,
            para_idx,
            Some(para_idx + 1..last_para_idx + 1),
            None,
            &self.styles,
            self.dpi,
            doc_hwp3_layout,
        );

        // 6. 선택적 재구성: 삽입된 문단 composed 추가 + 영향 문단 재구성
        self.recompose_paragraph(section_idx, para_idx);
        for i in para_idx + 1..=last_para_idx {
            self.insert_composed_paragraph(section_idx, i);
        }
        self.paginate_if_needed();

        self.event_log.push(DocumentEvent::ContentPasted {
            section: section_idx,
            para: para_idx,
        });
        // [hwpx-cowork] 실려 온 구역 나누기(구역을 넘는 복사)에서 구역을 나눈다 — 한/글처럼 붙인 자리 뒤 글은 마지막 구역에 든다
        let (sec_after, last_after) = self.split_sections_at_breaks(section_idx, para_idx, last_para_idx);
        if sec_after != section_idx {
            self.rebuild_after_section_structure_change();
        }
        Ok(super::super::helpers::json_ok_with(&format!(
            "\"secIdx\":{},\"paraIdx\":{},\"charOffset\":{},\"containsField\":{}",
            sec_after, last_after, merge_point, contains_field
        )))
    }

    pub(super) fn paste_paragraphs_into_cell_paragraphs(
        cell_paras: &mut Vec<Paragraph>,
        cell_para_idx: usize,
        char_offset: usize,
        after_inline_control: bool,
        clip_paras: &[Paragraph],
    ) -> Result<(usize, usize), HwpError> {
        if cell_para_idx >= cell_paras.len() {
            return Err(HwpError::RenderError(format!(
                "셀 문단 {} 범위 초과",
                cell_para_idx
            )));
        }

        let clip_count = clip_paras.len();
        // [hwpx-cowork] 본문과 같이 표 셀의 탭 확장 데이터도 함께 병합한다.
        if clip_count == 1 && clip_paras[0].controls.is_empty() && !clip_paras[0].text.contains('\t') {
            let clip_text = clip_paras[0].text.clone();
            let new_chars = clip_text.chars().count();

            cell_paras[cell_para_idx].insert_text_from_paragraph_at_caret(char_offset, &clip_paras[0], after_inline_control);

            let clip_char_shapes = clip_paras[0].char_shapes.clone();
            let clip_char_offsets = clip_paras[0].char_offsets.clone();
            Self::apply_clipboard_char_shapes_to_para(
                &mut cell_paras[cell_para_idx],
                char_offset,
                &clip_char_shapes,
                &clip_char_offsets,
                new_chars,
            );

            return Ok((cell_para_idx, char_offset + new_chars));
        }

        let split_offset =
            text_to_split_logical_offset(&cell_paras[cell_para_idx], char_offset, after_inline_control);
        let right_half = cell_paras[cell_para_idx].split_at(split_offset);
        cell_paras[cell_para_idx].merge_from(&clip_paras[0]);

        let mut insert_idx = cell_para_idx + 1;
        for clip_para in clip_paras.iter().skip(1) {
            let mut para = clip_para.clone();
            // [hwpx-cowork] 표 칸에는 구역 나누기가 없다 — 실려 온 구역 나누기(구역을 넘는 복사)는 빼고 글만 붙인다
            para.take_section_break();
            cell_paras.insert(insert_idx, para);
            insert_idx += 1;
        }

        let last_para_idx = insert_idx - 1;
        let merge_point = cell_paras[last_para_idx].merge_from(&right_half);
        Ok((last_para_idx, merge_point))
    }

    /// 내부 클립보드의 내용을 표 셀 내부에 붙여넣는다.
    pub fn paste_internal_in_cell_native(
        &mut self,
        section_idx: usize,
        parent_para_idx: usize,
        control_idx: usize,
        cell_idx: usize,
        cell_para_idx: usize,
        char_offset: usize,
    ) -> Result<String, HwpError> {
        self.paste_internal_in_cell_at_caret_native(section_idx, parent_para_idx, control_idx, cell_idx, cell_para_idx, char_offset, false)
    }

    /// [hwpx-cowork] 2026-12-30 `paste_internal_in_cell_native` 에 '같은 글자 번호의 개체 뒤에 붙이는가'를 더한 것(본문 붙이기와 같은 뜻).
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn paste_internal_in_cell_at_caret_native(
        &mut self,
        section_idx: usize,
        parent_para_idx: usize,
        control_idx: usize,
        cell_idx: usize,
        cell_para_idx: usize,
        char_offset: usize,
        after_inline_control: bool,
    ) -> Result<String, HwpError> {
        let mut clip_paras = match &self.clipboard {
            Some(c) if !c.paragraphs.is_empty() => c.paragraphs.clone(),
            _ => return Ok("{\"ok\":false,\"error\":\"clipboard empty\"}".to_string()),
        };
        super::clone_identity::reidentify_clipboard(&self.document, &mut clip_paras)?;
        drop_pasted_bookmarks(&mut clip_paras, &self.bookmark_names()); // [hwpx-cowork] 2026-12-15 칸 안도 본문과 같게
        self.reanchor_pasted_cell_objects(
            section_idx,
            parent_para_idx,
            &[(control_idx, cell_idx, cell_para_idx)],
            &mut clip_paras,
        );
        let contains_field = clipboard_paragraphs_contain_field(&clip_paras);

        let (last_para_idx, merge_point) = {
            let section =
                self.document.sections.get_mut(section_idx).ok_or_else(|| {
                    HwpError::RenderError(format!("구역 {} 범위 초과", section_idx))
                })?;
            let para = section.paragraphs.get_mut(parent_para_idx).ok_or_else(|| {
                HwpError::RenderError(format!("문단 {} 범위 초과", parent_para_idx))
            })?;
            let control = para.controls.get_mut(control_idx).ok_or_else(|| {
                HwpError::RenderError(format!("컨트롤 {} 범위 초과", control_idx))
            })?;
            let cell_paras = match control {
                // [hwpx-cowork] A table caption is an editable paragraph list,
                // addressed by the same sentinel used by copy and caret APIs.
                Control::Table(t) if cell_idx == crate::document_core::TABLE_CAPTION_CELL_SENTINEL => {
                    &mut t.caption.as_mut().ok_or_else(|| HwpError::RenderError("캡션 없음".to_string()))?.paragraphs
                }
                Control::Table(t) => {
                    &mut t
                        .cells
                        .get_mut(cell_idx)
                        .ok_or_else(|| HwpError::RenderError(format!("셀 {} 범위 초과", cell_idx)))?
                        .paragraphs
                }
                Control::Shape(s) => {
                    &mut super::super::helpers::get_textbox_at_mut(s, cell_idx)
                        .ok_or_else(|| HwpError::RenderError("글상자 없음".to_string()))?
                        .paragraphs
                }
                Control::Picture(p) => {
                    &mut p
                        .caption
                        .as_mut()
                        .ok_or_else(|| HwpError::RenderError("캡션 없음".to_string()))?
                        .paragraphs
                }
                _ => return Err(HwpError::RenderError("표/글상자/캡션이 아님".to_string())),
            };
            Self::paste_paragraphs_into_cell_paragraphs(
                cell_paras,
                cell_para_idx,
                char_offset,
                after_inline_control,
                &clip_paras,
            )?
        };

        for i in cell_para_idx..=last_para_idx {
            self.reflow_cell_paragraph(section_idx, parent_para_idx, control_idx, cell_idx, i);
        }
        self.mark_cell_control_dirty(section_idx, parent_para_idx, control_idx);
        self.document.sections[section_idx].raw_stream = None;
        self.mark_section_dirty_from(section_idx, parent_para_idx);
        self.paginate_if_needed();

        self.event_log.push(DocumentEvent::ContentPasted {
            section: section_idx,
            para: parent_para_idx,
        });
        Ok(super::super::helpers::json_ok_with(&format!(
            "\"cellParaIdx\":{},\"charOffset\":{},\"containsField\":{}",
            last_para_idx, merge_point, contains_field
        )))
    }

    /// 내부 클립보드의 내용을 cellPath가 가리키는 중첩 표 셀에 붙여넣는다.
    pub fn paste_internal_in_cell_by_path_native(
        &mut self,
        section_idx: usize,
        parent_para_idx: usize,
        path: &[(usize, usize, usize)],
        char_offset: usize,
    ) -> Result<String, HwpError> {
        self.paste_internal_in_cell_by_path_at_caret_native(section_idx, parent_para_idx, path, char_offset, false)
    }

    /// [hwpx-cowork] 2026-12-30 `paste_internal_in_cell_by_path_native` 에 '같은 글자 번호의 개체 뒤에 붙이는가'를 더한 것(본문 붙이기와 같은 뜻).
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn paste_internal_in_cell_by_path_at_caret_native(
        &mut self,
        section_idx: usize,
        parent_para_idx: usize,
        path: &[(usize, usize, usize)],
        char_offset: usize,
        after_inline_control: bool,
    ) -> Result<String, HwpError> {
        let mut clip_paras = match &self.clipboard {
            Some(c) if !c.paragraphs.is_empty() => c.paragraphs.clone(),
            _ => return Ok("{\"ok\":false,\"error\":\"clipboard empty\"}".to_string()),
        };
        if path.is_empty() {
            return Err(HwpError::RenderError("경로가 비어있습니다".to_string()));
        }
        super::clone_identity::reidentify_clipboard(&self.document, &mut clip_paras)?;
        drop_pasted_bookmarks(&mut clip_paras, &self.bookmark_names()); // [hwpx-cowork] 2026-12-15 칸 안도 본문과 같게
        self.reanchor_pasted_cell_objects(section_idx, parent_para_idx, path, &mut clip_paras);
        let contains_field = clipboard_paragraphs_contain_field(&clip_paras);

        let cell_para_idx = path[path.len() - 1].2;
        let (last_para_idx, merge_point) = {
            let cell_paras =
                self.get_cell_paragraphs_mut_by_path(section_idx, parent_para_idx, path)?;
            Self::paste_paragraphs_into_cell_paragraphs(
                cell_paras,
                cell_para_idx,
                char_offset,
                after_inline_control,
                &clip_paras,
            )?
        };

        // [#2825] flat 형제 paste_internal_in_cell_native 는 붙여넣기 직후
        // reflow_cell_paragraph 로 셀 폭 기준 재래핑을 하지만, path 버전은 이 호출이
        // 없어 깊이 ≥2 중첩 셀에 붙여넣은 문단이 이전 line_segs 를 그대로 유지했다.
        // #2755 가 delete/split/merge by_path 에 도입한 reflow_cell_paragraph_by_path
        // 를 붙여넣기 경로에도 동일하게 적용한다.
        for i in cell_para_idx..=last_para_idx {
            self.reflow_cell_paragraph_by_path(section_idx, parent_para_idx, path, i);
        }

        let outer_ctrl = path[0].0;
        self.mark_cell_control_dirty(section_idx, parent_para_idx, outer_ctrl);
        self.document.sections[section_idx].raw_stream = None;
        self.mark_section_dirty_from(section_idx, parent_para_idx);
        self.paginate_if_needed();

        self.event_log.push(DocumentEvent::ContentPasted {
            section: section_idx,
            para: parent_para_idx,
        });
        Ok(super::super::helpers::json_ok_with(&format!(
            "\"cellParaIdx\":{},\"charOffset\":{},\"containsField\":{}",
            last_para_idx, merge_point, contains_field
        )))
    }

    /// 클립보드의 글자 모양(CharShape)을 삽입된 텍스트 범위에 적용한다.
    pub(crate) fn apply_clipboard_char_shapes(
        &mut self,
        section_idx: usize,
        para_idx: usize,
        insert_offset: usize,
        clip_char_shapes: &[crate::model::paragraph::CharShapeRef],
        clip_char_offsets: &[u32],
        inserted_chars: usize,
    ) {
        Self::apply_clipboard_char_shapes_to_para(
            &mut self.document.sections[section_idx].paragraphs[para_idx],
            insert_offset,
            clip_char_shapes,
            clip_char_offsets,
            inserted_chars,
        );
    }

    /// 클립보드의 글자 모양을 특정 문단에 적용한다 (정적 메서드).
    pub(crate) fn apply_clipboard_char_shapes_to_para(
        para: &mut Paragraph,
        insert_offset: usize,
        clip_char_shapes: &[crate::model::paragraph::CharShapeRef],
        clip_char_offsets: &[u32],
        inserted_chars: usize,
    ) {
        if clip_char_shapes.is_empty() {
            return;
        }

        for i in 0..clip_char_shapes.len() {
            let cs = &clip_char_shapes[i];

            // UTF-16 위치를 char 인덱스로 변환
            // [hwpx-cowork] 2026-11-24 글 끝에서 시작하는 모양(한/글이 문단 끝에 남기는 빈 run — 예:
            // `<hp:run charPrIDRef="51"><hp:t>…</hp:t></hp:run><hp:run charPrIDRef="52"/>`)은 붙인 글자에
            // 닿지 않는다. 종전 `unwrap_or(0)` 은 그 run 을 글 맨 앞부터 끝까지 덮어, 문단 전체를 복사해
            // 붙이면 글자가 모두 문단 끝 모양(사용자 문서 1쪽 제목: 22pt → 17pt)이 되었다. 다른 변환
            // (`utf16_pos_to_char_idx`·조판 runs)과 같이 '글 끝'으로 본다.
            let start_char_idx = clip_char_offsets
                .iter()
                .position(|&off| off >= cs.start_pos)
                .unwrap_or(inserted_chars);

            let end_char_idx = if i + 1 < clip_char_shapes.len() {
                clip_char_offsets
                    .iter()
                    .position(|&off| off >= clip_char_shapes[i + 1].start_pos)
                    .unwrap_or(inserted_chars)
            } else {
                inserted_chars
            };

            if start_char_idx < end_char_idx && end_char_idx <= inserted_chars {
                para.apply_char_shape_range(
                    insert_offset + start_char_idx,
                    insert_offset + end_char_idx,
                    cs.char_shape_id,
                );
            }
        }
    }

    /// 내부 클립보드에 붙여넣기 가능한 개체 컨트롤(표/그림/도형)이 포함되어 있는지 확인한다.
    /// SectionDef, ColumnDef 등 구조적 컨트롤은 개체가 아니므로 제외한다.
    pub fn clipboard_has_control_native(&self) -> bool {
        self.clipboard
            .as_ref()
            .map(|c| {
                c.paragraphs
                    .as_slice()
                    .first()
                    .is_some_and(|p| c.paragraphs.len() == 1 && p.text.is_empty()
                        && matches!(p.controls.as_slice(), [Control::Table(_) | Control::Picture(_)
                            | Control::Shape(_) | Control::Equation(_)]))
            })
            .unwrap_or(false)
    }

    /// 내부 클립보드의 컨트롤 객체를 캐럿 위치에 붙여넣는다 (본문).
    ///
    /// 클립보드에 컨트롤이 없으면 `{"ok":false}` 반환.
    /// 반환값: JSON `{"ok":true,"paraIdx":<idx>,"controlIdx":0}`
    pub fn paste_control_native(
        &mut self,
        section_idx: usize,
        para_idx: usize,
        char_offset: usize,
    ) -> Result<String, HwpError> {
        self.finish_range_source(); // [hwpx-cowork] 원본 문단 순서를 재편하는 작업 경계
        let inherit_table_text_reflow = self
            .clipboard
            .as_ref()
            .is_some_and(|clipboard| clipboard.copied_table_text_reflowed);
        // 클립보드에서 컨트롤 문단 확인
        let mut clip_para = match &self.clipboard {
            Some(c) => match c.paragraphs.first() {
                Some(p) if !p.controls.is_empty() => p.clone(),
                _ => return Ok("{\"ok\":false,\"error\":\"no control in clipboard\"}".to_string()),
            },
            None => return Ok("{\"ok\":false,\"error\":\"clipboard empty\"}".to_string()),
        };

        // Validate before touching either the document or cascade state.
        if section_idx >= self.document.sections.len() {
            return Err(HwpError::RenderError(format!(
                "구역 {} 범위 초과",
                section_idx
            )));
        }
        if para_idx >= self.document.sections[section_idx].paragraphs.len() {
            return Err(HwpError::RenderError(format!(
                "문단 {} 범위 초과",
                para_idx
            )));
        }
        super::clone_identity::reidentify_clipboard(
            &self.document,
            std::slice::from_mut(&mut clip_para),
        )?;

        // [Task #1161] 떠 있는 개체(treat_as_char=false) 반복 붙여넣기 시 한컴처럼
        // cascade 오프셋을 누적해 동일 위치 겹침을 방지한다. inline(글자처럼 취급)은
        // 텍스트 흐름이 위치를 정하므로 제외(첫 붙여넣기부터 +1*step).
        {
            let cascade = self.paste_cascade_count.saturating_add(1);
            let common = match clip_para.controls.first_mut() {
                Some(Control::Picture(p)) if !p.common.treat_as_char => Some(&mut p.common),
                Some(Control::Shape(s)) if !s.common().treat_as_char => Some(s.common_mut()),
                _ => None,
            };
            if let Some(common) = common {
                let off = cascade.saturating_mul(PASTE_CASCADE_STEP_HU);
                common.vertical_offset = common.vertical_offset.saturating_add(off);
                common.horizontal_offset = common.horizontal_offset.saturating_add(off);
                self.paste_cascade_count = cascade;
            }
        }

        self.document.sections[section_idx].raw_stream = None;

        // 커서 위치 문단의 속성 상속 (빈 문단 생성용) — 커서 offset 의 글자모양 기준.
        let current_para = &self.document.sections[section_idx].paragraphs[para_idx];
        let default_char_shape_id: u32 = current_para.char_shape_id_at(char_offset).unwrap_or(0);
        let default_para_shape_id: u16 = current_para.para_shape_id;

        // 편집 영역 폭
        let pd = &self.document.sections[section_idx].section_def.page_def;
        let content_width =
            (pd.width as i32 - pd.margin_left as i32 - pd.margin_right as i32).max(7200) as u32;

        // 삽입 위치 결정 (create_shape_control_native 패턴)
        let para = &self.document.sections[section_idx].paragraphs[para_idx];
        let is_empty_para = para.text.is_empty() && para.controls.is_empty();

        let insert_para_idx;
        // [Task #2299] 분할 삽입이면 우측 절반까지 신규 구간에 포함해야 한다.
        let mut did_split_for_control = false;
        if is_empty_para && char_offset == 0 {
            self.document.sections[section_idx].paragraphs[para_idx] = clip_para;
            insert_para_idx = para_idx;
        } else if char_offset == 0 && para.controls.is_empty() {
            self.document.sections[section_idx]
                .paragraphs
                .insert(para_idx, clip_para);
            insert_para_idx = para_idx;
        } else {
            if char_offset > 0 && !para.text.is_empty() {
                did_split_for_control = true;
                let new_para =
                    self.document.sections[section_idx].paragraphs[para_idx].split_at(char_offset);
                self.document.sections[section_idx]
                    .paragraphs
                    .insert(para_idx + 1, new_para);
                self.document.sections[section_idx]
                    .paragraphs
                    .insert(para_idx + 1, clip_para);
                insert_para_idx = para_idx + 1;
            } else {
                self.document.sections[section_idx]
                    .paragraphs
                    .insert(para_idx + 1, clip_para);
                insert_para_idx = para_idx + 1;
            }
        }

        if inherit_table_text_reflow {
            self.mark_table_text_reflowed_after_edit(section_idx, insert_para_idx, 0)?;
        }

        // 삽입된 문단의 line_segs 보정: 컨트롤 치수 반영
        // copy_control_native()에서 line_segs가 기본값(line_height:400, segment_width:0)으로
        // 하드코딩되므로, 실제 컨트롤 크기에 맞게 재설정한다.
        // (insert_picture_native 패턴: line_height=pic.height, segment_width=content_width)
        {
            let inserted = &mut self.document.sections[section_idx].paragraphs[insert_para_idx];
            let ctrl_height = inserted
                .controls
                .first()
                .map(|ctrl| match ctrl {
                    Control::Picture(pic) => pic.common.height as i32,
                    Control::Shape(shape) => shape.common().height as i32,
                    _ => 0,
                })
                .unwrap_or(0);
            if let Some(ls) = inserted.line_segs.first_mut() {
                ls.segment_width = content_width as i32;
                if ctrl_height > 0 {
                    ls.line_height = ctrl_height;
                    ls.text_height = ctrl_height;
                    ls.baseline_distance = (ctrl_height * 850) / 1000;
                    ls.line_spacing = 600;
                }
            }
        }

        // 컨트롤 아래에 빈 문단 추가 (HWP 표준)
        let mut empty_raw = vec![0u8; 10];
        empty_raw[0..2].copy_from_slice(&1u16.to_le_bytes());
        empty_raw[4..6].copy_from_slice(&1u16.to_le_bytes());
        let empty_para = Paragraph {
            text: String::new(),
            char_count: 1,
            char_count_msb: false,
            control_mask: 0,
            para_shape_id: default_para_shape_id,
            style_id: 0,
            char_shapes: vec![crate::model::paragraph::CharShapeRef {
                start_pos: 0,
                char_shape_id: default_char_shape_id,
            }],
            line_segs: vec![LineSeg {
                text_start: 0,
                line_height: 1000,
                text_height: 1000,
                baseline_distance: 850,
                line_spacing: 600,
                segment_width: content_width as i32,
                tag: LineSeg::TAG_SINGLE_SEGMENT_LINE,
                ..Default::default()
            }],
            has_para_text: false,
            raw_header_extra: empty_raw,
            ..Default::default()
        };
        self.document.sections[section_idx]
            .paragraphs
            .insert(insert_para_idx + 1, empty_para);

        // [Task #2299] 신규 문단들(컨트롤 host·이웃 빈 문단·분할 우측)의 placeholder
        // vpos 를 흐름에 연결한다 — 방치하면 이후 편집의 vpos 재계산이 저장 단/쪽
        // 리셋으로 오인해 영구 고착시킨다. 분할 좌측은 높이가 바뀌어 reflow 한다.
        let fresh_end = insert_para_idx + 2 + usize::from(did_split_for_control);
        if did_split_for_control {
            // [Task #2299] 리셋 판별용 — reflow 이전 저장 흐름 end 캡처.
            let stored_end_for_reset = crate::renderer::composer::paragraph_flow_end(
                &self.document.sections[section_idx].paragraphs[para_idx],
            );
            self.reflow_paragraph(section_idx, para_idx);
        }
        let doc_hwp3_layout = self.document.layout_profile().hwp3_layout();
        crate::renderer::composer::recalculate_section_vpos(
            &mut self.document.sections[section_idx].paragraphs,
            para_idx,
            Some(insert_para_idx..fresh_end),
            None,
            &self.styles,
            self.dpi,
            doc_hwp3_layout,
        );

        // 리플로우 + 페이지네이션
        self.recompose_changed(section_idx, LayoutChange::From(para_idx));
        self.paginate_if_needed();

        self.event_log.push(DocumentEvent::ContentPasted {
            section: section_idx,
            para: insert_para_idx,
        });
        Ok(super::super::helpers::json_ok_with(&format!(
            "\"paraIdx\":{},\"controlIdx\":0",
            insert_para_idx
        )))
    }

    // === 클립보드 HTML 생성 ===

    /// 선택 영역을 HTML 문자열로 변환한다 (본문).
    pub fn export_selection_html_native(
        &self,
        section_idx: usize,
        start_para_idx: usize,
        start_char_offset: usize,
        end_para_idx: usize,
        end_char_offset: usize,
    ) -> Result<String, HwpError> {
        let section = self
            .document
            .sections
            .get(section_idx)
            .ok_or_else(|| HwpError::RenderError(format!("구역 {} 범위 초과", section_idx)))?;

        if start_para_idx >= section.paragraphs.len() || end_para_idx >= section.paragraphs.len() {
            return Err(HwpError::RenderError("문단 범위 초과".to_string()));
        }

        let mut html = String::from("<html><body>\n<!--StartFragment-->\n");

        for pi in start_para_idx..=end_para_idx {
            let para = &section.paragraphs[pi];
            let start = if pi == start_para_idx {
                Some(start_char_offset)
            } else {
                None
            };
            let end = if pi == end_para_idx {
                Some(end_char_offset)
            } else {
                None
            };
            html.push_str(&self.paragraph_to_html(para, start, end));
        }

        html.push_str("<!--EndFragment-->\n</body></html>");
        Ok(html)
    }

    /// 선택 영역을 HTML 문자열로 변환한다 (셀 내부).
    pub fn export_selection_in_cell_html_native(
        &self,
        section_idx: usize,
        parent_para_idx: usize,
        control_idx: usize,
        cell_idx: usize,
        start_cell_para_idx: usize,
        start_char_offset: usize,
        end_cell_para_idx: usize,
        end_char_offset: usize,
    ) -> Result<String, HwpError> {
        let section = self
            .document
            .sections
            .get(section_idx)
            .ok_or_else(|| HwpError::RenderError(format!("구역 {} 범위 초과", section_idx)))?;
        let para = section
            .paragraphs
            .get(parent_para_idx)
            .ok_or_else(|| HwpError::RenderError(format!("문단 {} 범위 초과", parent_para_idx)))?;
        let table = match para.controls.get(control_idx) {
            Some(Control::Table(t)) => t,
            _ => {
                // [hwpx-cowork] 2026-11-24 글상자(그리기 개체의 글) 안 선택도 이 진입점으로 온다 — 편집기는 한 단계
                // 경로(표 칸·글상자)를 이 함수로 복사한다. 종전에는 '표가 아님'으로 멈춰 클립보드가 비었다(사용자 문서
                // 1쪽 제목 글상자 — 드래그·Ctrl+A 뒤 복사가 아무것도 싣지 않음). 표가 아니면 같은 자리를 가리키는
                // 경로 함수(글상자를 아는 `resolve_paragraph_by_path`)로 넘긴다.
                return self.export_selection_in_cell_html_by_path_native(
                    section_idx,
                    parent_para_idx,
                    &[(control_idx, cell_idx, start_cell_para_idx)],
                    start_cell_para_idx,
                    start_char_offset,
                    end_cell_para_idx,
                    end_char_offset,
                );
            }
        };
        // [hwpx-cowork] Caption editing uses the same sentinel as native copy.
        let paragraphs = if cell_idx == crate::document_core::TABLE_CAPTION_CELL_SENTINEL {
            &table.caption.as_ref().ok_or_else(|| HwpError::RenderError("표에 캡션이 없습니다".to_string()))?.paragraphs
        } else {
            &table.cells.get(cell_idx)
                .ok_or_else(|| HwpError::RenderError(format!("셀 {} 범위 초과", cell_idx)))?.paragraphs
        };

        let mut html = String::from("<html><body>\n<!--StartFragment-->\n");

        for pi in start_cell_para_idx..=end_cell_para_idx {
            if pi >= paragraphs.len() {
                break;
            }
            let cpara = &paragraphs[pi];
            let start = if pi == start_cell_para_idx {
                Some(start_char_offset)
            } else {
                None
            };
            let end = if pi == end_cell_para_idx {
                Some(end_char_offset)
            } else {
                None
            };
            // [#4413] 이 셀은 본문 직속(depth 0) 표의 셀이므로 그 안 문단에
            // 붙은 컨트롤(중첩 표·그림 등)은 depth 1부터 검사한다.
            html.push_str(&self.cell_paragraph_to_html(cpara, start, end, 1));
        }

        html.push_str("<!--EndFragment-->\n</body></html>");
        Ok(html)
    }

    /// 전체 cellPath가 가리키는 중첩 셀의 선택 영역을 HTML로 변환한다(#4272).
    pub fn export_selection_in_cell_html_by_path_native(
        &self,
        section_idx: usize,
        parent_para_idx: usize,
        path: &[(usize, usize, usize)],
        start_cell_para_idx: usize,
        start_char_offset: usize,
        end_cell_para_idx: usize,
        end_char_offset: usize,
    ) -> Result<String, HwpError> {
        if path.is_empty() {
            return Err(HwpError::RenderError("경로가 비어있습니다".to_string()));
        }
        if start_cell_para_idx > end_cell_para_idx {
            return Err(HwpError::RenderError(
                "시작 위치가 끝 위치보다 뒤에 있음".to_string(),
            ));
        }

        let mut html = String::from("<html><body>\n<!--StartFragment-->\n");
        // [#4413] path 의 각 항목이 표 중첩 한 단계이므로, 그 안 문단의
        // 컨트롤은 path.len() 깊이(= 이 셀 자체가 이미 path.len()번 중첩된
        // 지점)에서부터 검사한다. cell_path 가 1개면 depth 1부터 시작하는
        // `export_selection_in_cell_html_native`와 같은 규칙이다.
        let control_depth = path.len();
        for cell_para_idx in start_cell_para_idx..=end_cell_para_idx {
            let mut para_path = path.to_vec();
            para_path.last_mut().unwrap().2 = cell_para_idx;
            let para = self.resolve_paragraph_by_path(section_idx, parent_para_idx, &para_path)?;
            let start = (cell_para_idx == start_cell_para_idx).then_some(start_char_offset);
            let end = (cell_para_idx == end_cell_para_idx).then_some(end_char_offset);
            html.push_str(&self.cell_paragraph_to_html(para, start, end, control_depth));
        }
        html.push_str("<!--EndFragment-->\n</body></html>");
        Ok(html)
    }

    /// 컨트롤 객체를 HTML 문자열로 변환한다.
    pub fn export_control_html_native(
        &self,
        section_idx: usize,
        para_idx: usize,
        cell_path: &[(usize, usize, usize)],
        control_idx: usize,
    ) -> Result<String, HwpError> {
        // [Task #1161] cell_path 가 비면 본문, 아니면 셀/글상자 안 문단.
        let para = self.resolve_control_para(section_idx, para_idx, cell_path)?;
        let control = para
            .controls
            .get(control_idx)
            .ok_or_else(|| HwpError::RenderError(format!("컨트롤 {} 범위 초과", control_idx)))?;

        let mut html = String::from("<html><body>\n<!--StartFragment-->\n");
        // 직접 선택해 내보내는 컨트롤은 문서 안 실제 중첩 위치와 무관하게 새
        // export 루트로 취급한다 — depth 0부터 MAX_NEST_DEPTH 예산을 새로 받는다.
        html.push_str(&self.control_to_html(control, 0));
        html.push_str("<!--EndFragment-->\n</body></html>");
        Ok(html)
    }

    /// 단일 문단을 HTML로 변환한다 (선택적 범위 지정).
    pub(crate) fn paragraph_to_html(
        &self,
        para: &Paragraph,
        start_offset: Option<usize>,
        end_offset: Option<usize>,
    ) -> String {
        self.paragraph_to_html_at_depth(para, start_offset, end_offset, 0)
    }

    // [hwpx-cowork] Export text and anchored objects in source order, including
    // object-only paragraphs. Cells and body selections use the same path.
    fn paragraph_to_html_at_depth(
        &self,
        para: &Paragraph,
        start_offset: Option<usize>,
        end_offset: Option<usize>,
        depth: usize,
    ) -> String {
        let chars: Vec<char> = para.text.chars().collect();
        let start_idx = start_offset.unwrap_or(0).min(chars.len());
        let end_idx = end_offset.unwrap_or(chars.len()).min(chars.len());
        if start_idx > end_idx {
            return String::new();
        }
        let para_css = self.para_style_to_css(para.para_shape_id);
        let open = format!("<p style=\"margin:0;{}\">", para_css);
        let mut html = open.clone();
        let positions = para.control_text_positions();
        let slots = para.code_slots();
        let style_ranges = self.get_char_style_ranges(para, start_idx, end_idx);
        let mut objects = std::collections::BTreeMap::<usize, Vec<&Control>>::new();
        for (ci, ctrl) in para.controls.iter().enumerate() {
            // [hwpx-cowork] Keep unsupported controls in the HTML traversal too:
            // the portable carrier preserves them, while HTML needs its existing
            // omission warning. AutoNumber already contributes displayed text.
            if !matches!(ctrl, Control::AutoNumber(_)) {
                // Empty object paragraphs can report successive logical positions
                // even though all of their controls are at the end of the text.
                let position = positions.get(ci).copied().unwrap_or(chars.len()).min(chars.len());
                objects.entry(position).or_default().push(ctrl);
            }
        }
        let numbers: std::collections::BTreeMap<usize, String> = slots.iter()
            .filter(|s| s.placeholder)
            .filter_map(|s| match para.controls.get(s.control_idx) {
                Some(Control::AutoNumber(an)) => Some((s.char_pos, super::code_controls::auto_number_text(an))),
                _ => None,
            }).collect();
        let mut style_idx = 0;
        let mut run = String::new();
        let mut run_style = None;
        let flush = |html: &mut String, run: &mut String, style: Option<u32>| {
            if !run.is_empty() {
                html.push_str(&format!("<span style=\"{}\">{}</span>",
                    self.char_style_to_css(style.unwrap_or(0)), clipboard_escape_html(run)));
                run.clear();
            }
        };
        for pos in start_idx..=end_idx {
            let include_end = pos < end_idx || end_idx == chars.len();
            if include_end {
                for ctrl in objects.get(&pos).into_iter().flatten() {
                    // [hwpx-cowork] An unsupported field emits only an HTML
                    // comment; it must not split an otherwise continuous text
                    // span (caption/memo boundary). Portable XML retains it.
                    if !matches!(ctrl, Control::Field(_)) {
                        flush(&mut html, &mut run, run_style);
                    }
                    if matches!(ctrl, Control::Table(_) | Control::Picture(_) | Control::Shape(_)) {
                        html.push_str("</p>\n");
                        html.push_str(&self.control_to_html(ctrl, depth));
                        html.push_str(&open);
                    } else {
                        // A comment is inline and must not create empty paragraphs.
                        html.push_str(&self.control_to_html(ctrl, depth));
                    }
                }
            }
            if pos == end_idx { break; }
            while style_idx < style_ranges.len() && style_ranges[style_idx].1 <= pos { style_idx += 1; }
            let style = style_ranges.get(style_idx).map(|(_, _, id)| *id);
            if style != run_style { flush(&mut html, &mut run, run_style); run_style = style; }
            if let Some(number) = numbers.get(&pos) {
                run.push_str(number);
            } else if !chars[pos].is_control() || chars[pos] == '\t' {
                run.push(chars[pos]);
            }
        }
        flush(&mut html, &mut run, run_style);
        html.push_str("</p>\n");
        html
    }

    /// 문단 내 char 인덱스 범위에서 CharShapeRef 경계를 기준으로 (start, end, char_shape_id) 목록을 반환한다.
    pub(crate) fn get_char_style_ranges(
        &self,
        para: &Paragraph,
        start_idx: usize,
        end_idx: usize,
    ) -> Vec<(usize, usize, u32)> {
        if para.char_shapes.is_empty() {
            return vec![(start_idx, end_idx, 0)];
        }

        // CharShapeRef의 start_pos (UTF-16) → char index 변환
        let mut boundaries: Vec<(usize, u32)> = Vec::new();
        for cs in &para.char_shapes {
            let char_idx = utf16_pos_to_char_idx(&para.char_offsets, cs.start_pos);
            boundaries.push((char_idx, cs.char_shape_id));
        }

        let mut ranges = Vec::new();
        for i in 0..boundaries.len() {
            let (bound_start, shape_id) = boundaries[i];
            let bound_end = if i + 1 < boundaries.len() {
                boundaries[i + 1].0
            } else {
                end_idx
            };

            // 범위와 교차하는 부분만 포함
            let rs = bound_start.max(start_idx);
            let re = bound_end.min(end_idx);
            if rs < re {
                ranges.push((rs, re, shape_id));
            }
        }

        // 시작점 이전에 스타일이 없으면 첫 CharShapeRef의 스타일 사용
        if ranges.is_empty() && !boundaries.is_empty() {
            let last_before = boundaries
                .iter()
                .rev()
                .find(|(idx, _)| *idx <= start_idx)
                .map(|(_, id)| *id)
                .unwrap_or(boundaries[0].1);
            ranges.push((start_idx, end_idx, last_before));
        }

        ranges
    }

    /// CharShape ID → CSS 인라인 스타일 문자열 변환.
    pub(crate) fn char_style_to_css(&self, char_shape_id: u32) -> String {
        let cs = match self.styles.char_styles.get(char_shape_id as usize) {
            Some(s) => s,
            None => return String::new(),
        };

        let mut css = String::new();

        // font-family (한국어 + 영어 폰트 목록)
        let mut fonts: Vec<&str> = Vec::new();
        if !cs.font_family.is_empty() {
            fonts.push(&cs.font_family);
        }
        if cs.font_families.len() > 1
            && !cs.font_families[1].is_empty()
            && cs.font_families[1] != cs.font_family
        {
            fonts.push(&cs.font_families[1]);
        }
        if !fonts.is_empty() {
            let font_list: Vec<String> = fonts
                .iter()
                .map(|f| format!("'{}'", clipboard_escape_html(f)))
                .collect();
            css.push_str(&format!("font-family:{};", font_list.join(",")));
        }

        // font-size (px → pt 변환: pt = px * 72 / 96)
        if cs.font_size > 0.0 {
            let pt = cs.font_size * 72.0 / self.dpi;
            css.push_str(&format!("font-size:{:.1}pt;", pt));
        }

        // font-weight / font-style
        if cs.bold {
            css.push_str("font-weight:bold;");
        }
        if cs.italic {
            css.push_str("font-style:italic;");
        }

        // color
        let color = clipboard_color_to_css(cs.text_color);
        css.push_str(&format!("color:{};", color));

        // text-decoration
        let has_underline = !matches!(cs.underline, crate::model::style::UnderlineType::None);
        if has_underline && cs.strikethrough {
            css.push_str("text-decoration:underline line-through;");
        } else if has_underline {
            css.push_str("text-decoration:underline;");
        } else if cs.strikethrough {
            css.push_str("text-decoration:line-through;");
        }

        // letter-spacing (0이 아닌 경우만)
        if cs.letter_spacing.abs() > 0.1 {
            css.push_str(&format!("letter-spacing:{:.1}px;", cs.letter_spacing));
        }

        css
    }

    /// ParaShape ID → CSS 인라인 스타일 문자열 변환.
    pub(crate) fn para_style_to_css(&self, para_shape_id: u16) -> String {
        let ps = match self.styles.para_styles.get(para_shape_id as usize) {
            Some(s) => s,
            None => return String::new(),
        };

        let mut css = String::new();

        // text-align
        let align = match ps.alignment {
            crate::model::style::Alignment::Left => "left",
            crate::model::style::Alignment::Right => "right",
            crate::model::style::Alignment::Center => "center",
            crate::model::style::Alignment::Justify => "justify",
            crate::model::style::Alignment::Distribute => "justify",
            crate::model::style::Alignment::Split => "justify",
        };
        css.push_str(&format!("text-align:{};", align));

        // margin-left / margin-right (px)
        if ps.margin_left > 0.1 {
            css.push_str(&format!("margin-left:{:.1}px;", ps.margin_left));
        }
        if ps.margin_right > 0.1 {
            css.push_str(&format!("margin-right:{:.1}px;", ps.margin_right));
        }

        // text-indent
        if ps.indent.abs() > 0.1 {
            css.push_str(&format!("text-indent:{:.1}px;", ps.indent));
        }

        // line-height
        match ps.line_spacing_type {
            crate::model::style::LineSpacingType::Percent => {
                css.push_str(&format!("line-height:{:.0}%;", ps.line_spacing));
            }
            crate::model::style::LineSpacingType::Fixed => {
                css.push_str(&format!("line-height:{:.1}px;", ps.line_spacing));
            }
            _ => {}
        }

        css
    }

    /// Control 객체를 HTML로 변환한다.
    ///
    /// `depth`는 이 컨트롤을 담은 셀의 표 중첩 깊이(0 = 최상위 표 바로 안)다.
    /// `Control::Table`이 `depth >= MAX_NEST_DEPTH`이면 재귀를 멈추고 생략
    /// 사실을 주석으로 남긴다 — `table_extract::MAX_NEST_DEPTH`와 같은 값·형태.
    /// `Control::Table`/`Control::Picture` 외 변형은 아직 셀 안에서 내보내기를
    /// 지원하지 않는다 [#4413]. 지원 범위 확장은 #4414 소관이라 여기서는 조용히
    /// 버리지 않고 어떤 컨트롤이 생략됐는지 HTML 주석 경고로 남긴다.
    pub(crate) fn control_to_html(&self, control: &Control, depth: usize) -> String {
        match control {
            Control::Table(table) => {
                if depth >= MAX_NEST_DEPTH {
                    return format!(
                        "<!-- rhwp: 표 중첩 깊이 상한({})을 넘어 생략됨 -->\n",
                        MAX_NEST_DEPTH
                    );
                }
                self.table_to_html_at_depth(table, depth)
            }
            Control::Picture(pic) => {
                let image = self.picture_to_html(pic);
                if let Some(caption) = &pic.caption {
                    let text: String = caption.paragraphs.iter()
                        .map(|p| self.paragraph_to_html_at_depth(p, None, None, depth + 1)).collect();
                    if matches!(caption.direction, crate::model::shape::CaptionDirection::Top) {
                        format!("<figure><figcaption>{}</figcaption>{}</figure>", text, image)
                    } else {
                        format!("<figure>{}<figcaption>{}</figcaption></figure>", image, text)
                    }
                } else { image }
            },
            other => format!(
                "<!-- rhwp: 셀 안 {} 컨트롤은 클립보드 HTML 내보내기 미지원 - 경고: 내용 생략됨 -->\n",
                control_kind_label(other)
            ),
        }
    }

    /// 최상위 Table 컨트롤을 HTML <table>로 변환한다.
    ///
    /// 재귀 깊이는 내부 구현에서만 관리해, 기존 최상위 변환 진입점의 계약을
    /// 유지한다.
    pub(crate) fn table_to_html(&self, table: &crate::model::table::Table) -> String {
        self.table_to_html_at_depth(table, 0)
    }

    /// Table 컨트롤을 현재 중첩 깊이의 HTML <table>로 변환한다.
    /// `depth`는 이 표 자체의 중첩 깊이(0 = 최상위) — 셀 안 문단의 컨트롤을
    /// 처리할 때는 `depth + 1`을 넘겨, 그 컨트롤이 표이면 `control_to_html`이
    /// 상한을 검사한 뒤 그 값으로 재귀한다.
    fn table_to_html_at_depth(&self, table: &crate::model::table::Table, depth: usize) -> String {
        let mut html = String::from(
            "<table style=\"border-collapse:collapse;\" cellpadding=\"0\" cellspacing=\"0\">\n",
        );

        // [hwpx-cowork] Include captions and their displayed automatic numbers.
        if let Some(caption) = &table.caption {
            let side = if matches!(caption.direction, crate::model::shape::CaptionDirection::Top) { "top" } else { "bottom" };
            html.push_str(&format!("<caption style=\"caption-side:{};\">", side));
            for para in &caption.paragraphs {
                html.push_str(&self.paragraph_to_html_at_depth(para, None, None, depth + 1));
            }
            html.push_str("</caption>\n");
        }

        // 행별로 그룹화
        let max_row = table.cells.iter().map(|c| c.row).max().unwrap_or(0);
        for row in 0..=max_row {
            html.push_str("<tr>\n");
            let mut row_cells: Vec<&crate::model::table::Cell> =
                table.cells.iter().filter(|c| c.row == row).collect();
            row_cells.sort_by_key(|c| c.col);

            for cell in &row_cells {
                // 병합된 셀은 첫 번째 셀만 출력 (rowspan/colspan 은 merge 된 셀 정보)
                let mut td_style = String::new();

                // 셀 배경/테두리 (BorderFill) — border_fill_id는 1-based
                // (styles.border_styles는 0-based). 다른 소비처(예:
                // renderer/layout/table_layout.rs, document_core/queries/hidden_text.rs)와
                // 동일하게 -1 보정한다. [#4412]
                // [#4275] cellzone overlay 가 있으면 그 유효 id 를 쓴다.
                let fill_id = html_cell_border_fill_id(table, cell);
                if fill_id > 0 {
                    let idx = (fill_id as usize).saturating_sub(1);
                    if let Some(bs) = self.styles.border_styles.get(idx) {
                        self.apply_border_fill_css(&mut td_style, bs);
                    }
                }

                // 셀 패딩
                td_style.push_str("padding:1px 5px;");

                // vertical-align
                td_style.push_str("vertical-align:top;");

                let mut td_attrs = format!("style=\"{}\"", td_style);
                if cell.col_span > 1 {
                    td_attrs.push_str(&format!(" colspan=\"{}\"", cell.col_span));
                }
                if cell.row_span > 1 {
                    td_attrs.push_str(&format!(" rowspan=\"{}\"", cell.row_span));
                }

                html.push_str(&format!("<td {}>\n", td_attrs));

                // 셀 내부 문단들 — 텍스트뿐 아니라 문단에 붙은 컨트롤(중첩
                // 표·그림 등)도 함께 내보낸다 [#4413]. 이 표 자체는 depth이므로
                // 그 셀 문단의 컨트롤은 depth+1에서 검사한다.
                for cpara in &cell.paragraphs {
                    html.push_str(&self.cell_paragraph_to_html(cpara, None, None, depth + 1));
                }

                html.push_str("</td>\n");
            }
            html.push_str("</tr>\n");
        }

        html.push_str("</table>\n");
        html
    }

    /// 셀 안 문단을 HTML로 변환한다 — 텍스트(`paragraph_to_html`)에 더해
    /// `para.controls`(중첩 표·그림 등)도 순회해 이어붙인다.
    ///
    /// [#4413] 셀 내용 내보내기가 `para.controls`를 전혀 보지 않아 표 셀 안의
    /// 중첩 표·이미지가 경고 없이 통째로 사라지던 결함 수정. `paragraph_to_html`
    /// 자체는 본문(셀 밖) 선택 내보내기와도 공유하므로 그대로 두고, 셀 전용
    /// 진입점에서만 컨트롤을 이어붙인다.
    ///
    /// `depth`는 이 문단을 담은 셀이 속한 표의 중첩 깊이다 — `control_to_html`에
    /// 그대로 전달해 `MAX_NEST_DEPTH` 상한을 적용한다.
    pub(crate) fn cell_paragraph_to_html(
        &self,
        para: &Paragraph,
        start_offset: Option<usize>,
        end_offset: Option<usize>,
        depth: usize,
    ) -> String {
        self.paragraph_to_html_at_depth(para, start_offset, end_offset, depth)
    }

    /// BorderFill 스타일을 CSS로 변환하여 추가한다.
    pub(crate) fn apply_border_fill_css(
        &self,
        css: &mut String,
        bs: &crate::renderer::style_resolver::ResolvedBorderStyle,
    ) {
        // 배경색
        if let Some(fill_color) = bs.fill_color {
            if fill_color != 0xFFFFFF && fill_color != 0 {
                css.push_str(&format!(
                    "background-color:{};",
                    clipboard_color_to_css(fill_color)
                ));
            }
        }

        // 테두리 (좌, 우, 상, 하)
        let sides = ["left", "right", "top", "bottom"];
        for (i, side) in sides.iter().enumerate() {
            let bl = &bs.borders[i];
            if bl.width > 0 {
                let color = clipboard_color_to_css(bl.color);
                let px = (bl.width as f64).max(1.0);
                css.push_str(&format!("border-{}:{:.1}px solid {};", side, px, color));
            }
        }
    }

    /// Picture 컨트롤을 HTML <img>로 변환한다.
    pub(crate) fn picture_to_html(&self, pic: &crate::model::image::Picture) -> String {
        use base64::Engine;

        // [hwpx-cowork] Retain the occupied box when a source is absent or cannot
        // be shown in ordinary HTML; never emit an empty/foreign image path.
        let placeholder = |label: &str| format!(
            "<span role=\"img\" aria-label=\"{}\" style=\"display:inline-block;box-sizing:border-box;width:{:.0}px;height:{:.0}px;border:1px dashed #b91c1c;color:#b91c1c;overflow:hidden\">{}</span>\n",
            label,
            crate::renderer::hwpunit_to_px(pic.common.width as i32, self.dpi),
            crate::renderer::hwpunit_to_px(pic.common.height as i32, self.dpi),
            label
        );

        let bin_data_id = pic.image_attr.bin_data_id;
        if bin_data_id == 0 {
            return placeholder("그림 원본 없음");
        }

        // 이미지 데이터 찾기 (bin_data_id는 1-indexed 순번)
        let image_data = if bin_data_id > 0 {
            self.document
                .bin_data_content
                .get((bin_data_id - 1) as usize)
        } else {
            None
        };

        // [#2550] 상한 초과(deflate bomb 포함)는 이미지 누락과 같은 빈 조각으로 접는다.
        if let Some(bytes) = image_data.and_then(|bdc| {
            bdc.data
                .load_limited(crate::model::bin_data::MAX_BIN_DATA_BYTES)
        }) {
            if bytes.is_empty() { return placeholder("그림 원본 없음"); }
            // [hwpx-cowork] Plain HTML accompanies the Hancom model. Compact its
            // BMP data too, or a 1.5 MiB document still makes 140 MiB of CF_HTML.
            let bytes = crate::document_core::hwpjson::compact_clipboard_bitmap(&bytes).unwrap_or(bytes);
            let base64_data = base64::engine::general_purpose::STANDARD.encode(&bytes);
            let mime_type = detect_clipboard_image_mime(&bytes);

            // 크기 계산 (HWPUNIT → px)
            let w = crate::renderer::hwpunit_to_px(pic.common.width as i32, self.dpi);
            let h = crate::renderer::hwpunit_to_px(pic.common.height as i32, self.dpi);

            format!(
                "<img src=\"data:{};base64,{}\" width=\"{:.0}\" height=\"{:.0}\" />\n",
                mime_type, base64_data, w, h
            )
        } else {
            placeholder("그림 원본 없음")
        }
    }

    /// 컨트롤의 이미지 바이너리 데이터를 반환한다.
    /// Picture 컨트롤만 지원하며, 다른 타입은 에러를 반환한다.
    pub fn get_control_image_data_native(
        &self,
        section_idx: usize,
        para_idx: usize,
        cell_path: &[(usize, usize, usize)],
        control_idx: usize,
    ) -> Result<Vec<u8>, HwpError> {
        // [Task #1161] cell_path 가 비면 본문, 아니면 셀/글상자 안 문단.
        let para = self.resolve_control_para(section_idx, para_idx, cell_path)?;
        let control = para
            .controls
            .get(control_idx)
            .ok_or_else(|| HwpError::RenderError(format!("컨트롤 {} 범위 초과", control_idx)))?;

        let pic = match control {
            Control::Picture(p) => p,
            _ => {
                return Err(HwpError::RenderError(
                    "Picture 컨트롤이 아닙니다".to_string(),
                ))
            }
        };

        let bin_data_id = pic.image_attr.bin_data_id;
        if bin_data_id == 0 {
            return Err(HwpError::RenderError(
                "이미지 데이터 없음 (bin_data_id=0)".to_string(),
            ));
        }

        let bdc = self
            .document
            .bin_data_content
            .get((bin_data_id - 1) as usize)
            .ok_or_else(|| {
                HwpError::RenderError(format!("바이너리 데이터 {} 범위 초과", bin_data_id))
            })?;

        bdc.data
            .load_limited(crate::model::bin_data::MAX_BIN_DATA_BYTES)
            .ok_or_else(|| bin_data_over_limit_error(bin_data_id))
    }

    /// 컨트롤의 이미지 MIME 타입을 반환한다.
    pub fn get_control_image_mime_native(
        &self,
        section_idx: usize,
        para_idx: usize,
        cell_path: &[(usize, usize, usize)],
        control_idx: usize,
    ) -> Result<String, HwpError> {
        // [Task #1161] cell_path 가 비면 본문, 아니면 셀/글상자 안 문단.
        let para = self.resolve_control_para(section_idx, para_idx, cell_path)?;
        let control = para
            .controls
            .get(control_idx)
            .ok_or_else(|| HwpError::RenderError(format!("컨트롤 {} 범위 초과", control_idx)))?;

        let pic = match control {
            Control::Picture(p) => p,
            _ => {
                return Err(HwpError::RenderError(
                    "Picture 컨트롤이 아닙니다".to_string(),
                ))
            }
        };

        let bin_data_id = pic.image_attr.bin_data_id;
        if bin_data_id == 0 {
            return Err(HwpError::RenderError(
                "이미지 데이터 없음 (bin_data_id=0)".to_string(),
            ));
        }

        let bdc = self
            .document
            .bin_data_content
            .get((bin_data_id - 1) as usize)
            .ok_or_else(|| {
                HwpError::RenderError(format!("바이너리 데이터 {} 범위 초과", bin_data_id))
            })?;

        let bytes = bdc
            .data
            .load_limited(crate::model::bin_data::MAX_BIN_DATA_BYTES)
            .ok_or_else(|| bin_data_over_limit_error(bin_data_id))?;
        Ok(detect_clipboard_image_mime(&bytes).to_string())
    }

    /// BinData ID(1-based)로 이미지 바이너리 데이터를 반환한다.
    pub fn get_bin_data_image_data_native(&self, bin_data_id: u16) -> Result<Vec<u8>, HwpError> {
        if bin_data_id == 0 {
            return Err(HwpError::RenderError(
                "이미지 데이터 없음 (bin_data_id=0)".to_string(),
            ));
        }
        let bdc = self
            .document
            .bin_data_content
            .get((bin_data_id - 1) as usize)
            .ok_or_else(|| {
                HwpError::RenderError(format!("바이너리 데이터 {} 범위 초과", bin_data_id))
            })?;
        bdc.data
            .load_limited(crate::model::bin_data::MAX_BIN_DATA_BYTES)
            .ok_or_else(|| bin_data_over_limit_error(bin_data_id))
    }

    /// BinData ID(1-based)로 이미지 MIME 타입을 반환한다.
    pub fn get_bin_data_image_mime_native(&self, bin_data_id: u16) -> Result<String, HwpError> {
        if bin_data_id == 0 {
            return Err(HwpError::RenderError(
                "이미지 데이터 없음 (bin_data_id=0)".to_string(),
            ));
        }
        let bdc = self
            .document
            .bin_data_content
            .get((bin_data_id - 1) as usize)
            .ok_or_else(|| {
                HwpError::RenderError(format!("바이너리 데이터 {} 범위 초과", bin_data_id))
            })?;
        let bytes = bdc
            .data
            .load_limited(crate::model::bin_data::MAX_BIN_DATA_BYTES)
            .ok_or_else(|| bin_data_over_limit_error(bin_data_id))?;
        Ok(detect_clipboard_image_mime(&bytes).to_string())
    }

    // === 클립보드 HTML 붙여넣기 ===
}

#[cfg(test)]
mod char_shape_inherit_tests {
    use crate::document_core::DocumentCore;
    use crate::model::paragraph::CharShapeRef;

    /// 혼합 글자모양 문단: 텍스트 20자, 글자 인덱스 0~9 는 34, 10~ 는 37.
    fn core_with_mixed_shape_paragraph() -> DocumentCore {
        let mut core = DocumentCore::new_empty();
        core.create_blank_document_native().unwrap();
        core.insert_text_native(0, 0, 0, "0123456789abcdefghij")
            .unwrap();
        let para = &mut core.document.sections[0].paragraphs[0];
        // 컨트롤(SectionDef 등)이 UTF-16 앞자리를 차지하므로 경계는 char_offsets 로 계산.
        let boundary = para.char_offsets[10];
        para.char_shapes = vec![
            CharShapeRef {
                start_pos: 0,
                char_shape_id: 34,
            },
            CharShapeRef {
                start_pos: boundary,
                char_shape_id: 37,
            },
        ];
        core
    }

    /// 혼합 문단 offset 12(글자모양 37 구간)에 인라인 표를 만들고 복사하면,
    /// 클립보드 문단은 문단 첫 글자모양(34)이 아니라 컨트롤 앵커 위치의
    /// 글자모양(37)을 가져야 한다.
    #[test]
    fn copy_control_uses_char_shape_at_control_anchor() {
        let mut core = core_with_mixed_shape_paragraph();
        let res = core
            .create_table_ex_native(0, 0, 12, 1, 1, true, None, None)
            .unwrap();
        let ctrl_idx: usize = res
            .split("\"controlIdx\":")
            .nth(1)
            .and_then(|s| s.split([',', '}']).next())
            .and_then(|s| s.trim().parse().ok())
            .unwrap();

        core.copy_control_native(0, 0, &[], ctrl_idx).unwrap();

        let clip_para = core
            .clipboard
            .as_ref()
            .and_then(|c| c.paragraphs.first())
            .expect("클립보드 문단");
        assert_eq!(
            clip_para.char_shapes.first().map(|cs| cs.char_shape_id),
            Some(37),
            "클립보드 문단이 컨트롤 앵커 글자모양(37)이 아닌 값을 가짐"
        );
    }

    /// 혼합 문단 offset 10 에 컨트롤을 붙여넣으면, 컨트롤 아래에 생성되는
    /// 빈 문단은 커서 offset 글자모양(37)을 상속해야 한다.
    #[test]
    fn paste_control_empty_neighbor_inherits_char_shape_at_cursor_offset() {
        let mut core = core_with_mixed_shape_paragraph();
        let res = core
            .create_table_ex_native(0, 0, 12, 1, 1, true, None, None)
            .unwrap();
        let ctrl_idx: usize = res
            .split("\"controlIdx\":")
            .nth(1)
            .and_then(|s| s.split([',', '}']).next())
            .and_then(|s| s.trim().parse().ok())
            .unwrap();
        core.copy_control_native(0, 0, &[], ctrl_idx).unwrap();

        let res = core.paste_control_native(0, 0, 10).unwrap();
        let insert_para_idx: usize = res
            .split("\"paraIdx\":")
            .nth(1)
            .and_then(|s| s.split([',', '}']).next())
            .and_then(|s| s.trim().parse().ok())
            .unwrap();

        let empty_neighbor = &core.document.sections[0].paragraphs[insert_para_idx + 1];
        assert_eq!(
            empty_neighbor
                .char_shapes
                .first()
                .map(|cs| cs.char_shape_id),
            Some(37),
            "붙여넣기 후 빈 이웃 문단이 커서 offset 글자모양(37)이 아닌 값을 상속"
        );
    }
}

/// [#2825] `paste_internal_in_cell_by_path_native` 가 깊이 ≥2 중첩 셀에서도
/// 최내곽 셀 폭으로 재래핑(reflow)하는지 검증한다.
#[cfg(test)]
mod nested_cell_paste_reflow_tests {
    use crate::document_core::{ClipboardData, DocumentCore};
    use crate::model::control::Control;
    use crate::model::document::{Document, Section, SectionDef};
    use crate::model::page::PageDef;
    use crate::model::paragraph::{CharShapeRef, Paragraph};
    use crate::model::table::{Cell, Table};

    /// 바깥 표(셀 폭 5000, 넉넉함) 문단 안에 안쪽 표(셀 폭 200, 좁음)를 중첩시키고,
    /// 안쪽 셀에는 빈 문단 하나만 둔다. path 는 [(outer,0,0),(inner,0,0)].
    fn core_with_nested_narrow_empty_cell() -> (DocumentCore, Vec<(usize, usize, usize)>) {
        let inner_para = Paragraph::default();

        let inner_table = Table {
            row_count: 1,
            col_count: 1,
            cells: vec![Cell {
                row: 0,
                col: 0,
                col_span: 1,
                row_span: 1,
                width: 200, // 최내곽 셀 폭
                paragraphs: vec![inner_para],
                ..Default::default()
            }],
            ..Default::default()
        };

        let mut outer_cell_para = Paragraph::default();
        outer_cell_para
            .controls
            .push(Control::Table(Box::new(inner_table)));
        let inner_ctrl_idx = outer_cell_para.controls.len() - 1;

        let outer_table = Table {
            row_count: 1,
            col_count: 1,
            cells: vec![Cell {
                row: 0,
                col: 0,
                col_span: 1,
                row_span: 1,
                width: 5000, // 바깥 셀은 넉넉히 — 안쪽 셀 폭이 실제 리플로우 기준임을 분리
                paragraphs: vec![outer_cell_para],
                ..Default::default()
            }],
            ..Default::default()
        };

        let mut body_para = Paragraph::default();
        body_para
            .controls
            .push(Control::Table(Box::new(outer_table)));
        let outer_ctrl_idx = body_para.controls.len() - 1;

        let mut section = Section {
            section_def: SectionDef {
                page_def: PageDef {
                    width: 59528,
                    height: 84188,
                    margin_left: 8504,
                    margin_right: 8504,
                    margin_top: 5668,
                    margin_bottom: 4252,
                    margin_header: 4252,
                    margin_footer: 4252,
                    ..Default::default()
                },
                ..Default::default()
            },
            ..Default::default()
        };
        section.paragraphs.push(body_para);
        let mut doc = Document::default();
        doc.sections.push(section);

        let mut core = DocumentCore::new_empty();
        core.document = doc;
        core.composed = vec![Vec::new()];
        core.dirty_sections = vec![true];
        core.dirty_paragraphs = vec![None];
        let path = vec![(outer_ctrl_idx, 0, 0), (inner_ctrl_idx, 0, 0)];
        (core, path)
    }

    /// [#2825] red→green: 40자 텍스트를 내부 클립보드로 채운 뒤 폭 200 최내곽 셀에
    /// 붙여넣으면, 붙여넣기 직후 셀 폭 기준으로 재래핑돼 여러 줄이어야 한다.
    /// 수정 전에는 `paste_internal_in_cell_by_path_native` 가 재래핑을 호출하지
    /// 않아 `line_segs` 가 1줄(insert_text_at 직후 미보정 상태)로 남았다.
    #[test]
    fn paste_in_nested_cell_by_path_reflows_inner_cell() {
        let (mut core, path) = core_with_nested_narrow_empty_cell();
        let text = "A".repeat(40);
        core.clipboard = Some(ClipboardData {
            source_section_paragraphs: None,
            paragraphs: vec![Paragraph {
                text: text.clone(),
                char_offsets: (0..text.chars().count() as u32).collect(),
                char_count: text.chars().count() as u32,
                char_shapes: vec![CharShapeRef {
                    start_pos: 0,
                    char_shape_id: 0,
                }],
                has_para_text: true,
                ..Default::default()
            }],
            plain_text: text,
            copied_table_text_reflowed: false,
            presentation_page_breaks: Vec::new(),
            section_start: false,
            section_idx: 0,
        });

        core.paste_internal_in_cell_by_path_native(0, 0, &path, 0)
            .expect("중첩 셀 붙여넣기가 성공해야 함");

        let paras = core.get_cell_paragraphs_mut_by_path(0, 0, &path).unwrap();
        assert!(
            paras[0].line_segs.len() > 1,
            "폭 200 최내곽 셀에 40자를 붙여넣으면 여러 줄로 재래핑돼야 함 (실제 {}줄)",
            paras[0].line_segs.len()
        );
    }
}

/// [#4412] `table_to_html`(문서 간 복사·붙여넣기 HTML 경로)이 `cell.border_fill_id`를
/// 1-based 보정 없이 `styles.border_styles`(0-based)에 그대로 인덱싱해, 실제 BorderFill보다
/// 한 칸 뒤(id 기준 +1)의 BorderFill 색상이 붙던 결함의 회귀 테스트.
#[cfg(test)]
mod clipboard_border_fill_offset_tests {
    use crate::document_core::DocumentCore;
    use crate::model::style::{BorderFill, BorderLine, BorderLineType, Fill, FillType, SolidFill};
    use crate::model::table::{Cell, Table};

    /// 4방향 동일한 실선 테두리 + 단색 채우기를 갖는 BorderFill을 만든다.
    fn border_fill(border_color: u32, fill_color: u32) -> BorderFill {
        let line = BorderLine {
            line_type: BorderLineType::Solid,
            width: 2,
            color: border_color,
        };
        BorderFill {
            borders: [line, line, line, line],
            fill: Fill {
                fill_type: FillType::Solid,
                solid: Some(SolidFill {
                    background_color: fill_color,
                    pattern_color: 0,
                    pattern_type: 0,
                }),
                ..Default::default()
            },
            ..Default::default()
        }
    }

    /// border_fills = [default0, default1, decoy(회색), REAL(녹/청), decoy2(주황/자홍)].
    /// `cell.border_fill_id = 4`(1-based)는 index 3(REAL)을 가리켜야 하며, 색이 한 칸
    /// 밀려 index 4(decoy2)를 가리키면 안 된다.
    #[test]
    fn table_to_html_uses_correct_border_fill_for_1_based_id() {
        let mut core = DocumentCore::new_empty();
        core.create_blank_document_native().unwrap();

        core.document.doc_info.border_fills = vec![
            border_fill(0x000000, 0x000000), // index 0 → id 1 (default0)
            border_fill(0x000000, 0x000000), // index 1 → id 2 (default1)
            border_fill(0xC0C0C0, 0xC0C0C0), // index 2 → id 3 (decoy, 회색)
            border_fill(0x00FF00, 0xFFFF00), // index 3 → id 4 (REAL, 테두리#00ff00/배경#00ffff)
            border_fill(0x008CFF, 0xFF00FF), // index 4 → id 5 (decoy2, 테두리#ff8c00/배경#ff00ff)
        ];
        core.rebuild_resolved_styles();

        let table = Table {
            row_count: 1,
            col_count: 1,
            cells: vec![Cell {
                row: 0,
                col: 0,
                col_span: 1,
                row_span: 1,
                width: 2000,
                border_fill_id: 4,
                ..Default::default()
            }],
            ..Default::default()
        };

        let html = core.table_to_html(&table);

        assert!(
            html.contains("border-left:2.0px solid #00ff00"),
            "REAL(id=4, index 3)의 테두리색(#00ff00)이 출력되지 않음:\n{html}"
        );
        assert!(
            html.contains("background-color:#00ffff"),
            "REAL(id=4, index 3)의 배경색(#00ffff)이 출력되지 않음:\n{html}"
        );
        assert!(
            !html.contains("#ff8c00") && !html.contains("#ff00ff"),
            "decoy2(id=5, index 4)의 색상이 한 칸 밀려 출력됨:\n{html}"
        );
    }
}

/// #4413: `paragraph_to_html`이 `para.text`만 읽고 `para.controls`를 보지 않아
/// 표 셀 안의 중첩 표·이미지가 문서 간 복사에서 통째로 사라지던 결함의 회귀 테스트.
#[cfg(test)]
mod cell_control_export_tests {
    use super::MAX_NEST_DEPTH;
    use crate::document_core::DocumentCore;
    use crate::model::control::{Bookmark, Control};
    use crate::model::document::{Document, Section};
    use crate::model::image::{ImageAttr, Picture};
    use crate::model::paragraph::Paragraph;
    use crate::model::shape::CommonObjAttr;
    use crate::model::table::{Cell, Table};

    /// 본문 문단 하나에 표 컨트롤(1x1)을 붙이고, 그 유일한 셀의 문단으로
    /// `outer_cell_para`를 넣는다. 반환값은 (core, parent_para_idx, control_idx, cell_idx).
    fn core_with_body_table(outer_cell_para: Paragraph) -> (DocumentCore, usize, usize, usize) {
        let outer_table = Table {
            row_count: 1,
            col_count: 1,
            cells: vec![Cell {
                row: 0,
                col: 0,
                col_span: 1,
                row_span: 1,
                width: 5000,
                paragraphs: vec![outer_cell_para],
                ..Default::default()
            }],
            ..Default::default()
        };

        let mut body_para = Paragraph::default();
        body_para
            .controls
            .push(Control::Table(Box::new(outer_table)));

        let mut section = Section::default();
        section.paragraphs.push(body_para);
        let mut doc = Document::default();
        doc.sections.push(section);

        let mut core = DocumentCore::new_empty();
        core.document = doc;

        (core, 0, 0, 0)
    }

    fn make_inner_table_with_marker(marker: &str) -> Table {
        let mut inner_para = Paragraph::default();
        inner_para.text = marker.to_string();
        inner_para.char_offsets = (0..inner_para.text.chars().count() as u32).collect();

        Table {
            row_count: 1,
            col_count: 1,
            cells: vec![Cell {
                row: 0,
                col: 0,
                col_span: 1,
                row_span: 1,
                width: 2000,
                paragraphs: vec![inner_para],
                ..Default::default()
            }],
            ..Default::default()
        }
    }

    /// [적대적 검증 대조군] 내부 클립보드(같은 문서)는 원래 셀의 컨트롤을
    /// 보존한다 — 이슈 #4413이 명시한 대조군. `copy_selection_in_cell_native`는
    /// `Paragraph::clone()`으로 셀 문단을 통째로 복사하고, `strip_structural_
    /// controls_for_text_clipboard`가 SectionDef/ColumnDef만 제거하므로
    /// `Control::Table`은 그대로 남는다.
    #[test]
    fn internal_clipboard_preserves_nested_table_in_cell_control_group() {
        let mut outer_cell_para = Paragraph::default();
        outer_cell_para
            .controls
            .push(Control::Table(Box::new(make_inner_table_with_marker(
                "INNERMARK",
            ))));

        let (mut core, parent_para_idx, control_idx, cell_idx) =
            core_with_body_table(outer_cell_para);

        core.copy_selection_in_cell_native(0, parent_para_idx, control_idx, cell_idx, 0, 0, 0, 0)
            .expect("내부 클립보드 복사가 성공해야 함");

        let clip = core.clipboard.as_ref().expect("클립보드가 채워져야 함");
        assert_eq!(clip.paragraphs.len(), 1);
        assert!(
            matches!(clip.paragraphs[0].controls.first(), Some(Control::Table(_))),
            "내부 클립보드(같은 문서 안 복사)는 중첩 표 컨트롤을 보존해야 함(대조군). 실제 controls: {:?}",
            clip.paragraphs[0].controls
        );
    }

    /// #4413 red→green: 셀 문단에 붙은 `Control::Table`(중첩 표)이 셀 내용 HTML
    /// 내보내기에서 사라지면 안 된다. 수정 전에는 `export_selection_in_cell_html_native`가
    /// `paragraph_to_html`만 호출해(controls 미참조) 안쪽 표가 전혀 나타나지 않았다.
    #[test]
    fn nested_table_in_cell_is_exported_to_html() {
        let mut outer_cell_para = Paragraph::default();
        outer_cell_para
            .controls
            .push(Control::Table(Box::new(make_inner_table_with_marker(
                "INNERMARK",
            ))));

        let (core, parent_para_idx, control_idx, cell_idx) = core_with_body_table(outer_cell_para);

        let html = core
            .export_selection_in_cell_html_native(
                0,
                parent_para_idx,
                control_idx,
                cell_idx,
                0,
                0,
                0,
                0,
            )
            .expect("셀 내용 HTML 내보내기가 성공해야 함");

        assert_eq!(
            html.matches("<table").count(),
            1,
            "셀 안 중첩 표가 <table 하나로 내보내져야 함. 실제 HTML: {html}"
        );
        assert!(
            html.contains("INNERMARK"),
            "안쪽 표 셀 텍스트가 내보낸 HTML에 있어야 함. 실제 HTML: {html}"
        );
    }

    /// #4413 red→green, cellPath 버전(#4272): `export_selection_in_cell_html_by_path_native`도
    /// 같은 결함을 공유했다 — cellPath 하나짜리 얕은 셀도 컨트롤을 보지 않았다.
    #[test]
    fn nested_table_in_cell_by_path_is_exported_to_html() {
        let mut outer_cell_para = Paragraph::default();
        outer_cell_para
            .controls
            .push(Control::Table(Box::new(make_inner_table_with_marker(
                "INNERMARK",
            ))));

        let (core, parent_para_idx, control_idx, cell_idx) = core_with_body_table(outer_cell_para);
        let path = vec![(control_idx, cell_idx, 0)];

        let html = core
            .export_selection_in_cell_html_by_path_native(0, parent_para_idx, &path, 0, 0, 0, 0)
            .expect("cellPath 셀 내용 HTML 내보내기가 성공해야 함");

        assert!(
            html.contains("<table"),
            "cellPath 경로로 내보내도 셀 안 중첩 표가 나와야 함. 실제 HTML: {html}"
        );
        assert!(
            html.contains("INNERMARK"),
            "cellPath 경로로 내보내도 안쪽 표 셀 텍스트가 있어야 함. 실제 HTML: {html}"
        );
    }

    /// #4413 red→green: 셀 문단에 붙은 `Control::Picture`(셀 안 이미지)가 셀 내용
    /// HTML 내보내기에서 사라지면 안 된다.
    #[test]
    fn picture_in_cell_is_exported_to_html() {
        let mut outer_cell_para = Paragraph::default();
        outer_cell_para
            .controls
            .push(Control::Picture(Box::new(Picture {
                common: CommonObjAttr {
                    treat_as_char: true,
                    width: 1000,
                    height: 1000,
                    ..Default::default()
                },
                image_attr: ImageAttr {
                    bin_data_id: 1,
                    ..Default::default()
                },
                ..Default::default()
            })));

        let (mut core, parent_para_idx, control_idx, cell_idx) =
            core_with_body_table(outer_cell_para);
        core.document
            .bin_data_content
            .push(crate::model::bin_data::BinDataContent {
                id: 1,
                data: crate::model::bin_data::BinDataBytes::from_shared(vec![
                    0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A,
                ]),
                extension: "png".to_string(),
            });

        let html = core
            .export_selection_in_cell_html_native(
                0,
                parent_para_idx,
                control_idx,
                cell_idx,
                0,
                0,
                0,
                0,
            )
            .expect("셀 내용 HTML 내보내기가 성공해야 함");

        assert!(
            html.contains("<img"),
            "셀 안 이미지가 <img>로 내보내져야 함. 실제 HTML: {html}"
        );
    }

    /// [본문 대조군] 본문(셀 밖) 그림은 애초에 문제가 없었다 — 직접 컨트롤을
    /// 선택해 내보내는 `export_control_html_native` 경로는 셀 순회와 무관하게
    /// 항상 `control_to_html`을 탔다. 위치(셀 안 vs 본문 직접 선택)에 결함이
    /// 국한됨을 확정하는 대조군.
    #[test]
    fn body_level_picture_export_via_control_html_was_already_fine() {
        let pic = Picture {
            common: CommonObjAttr {
                treat_as_char: true,
                width: 1000,
                height: 1000,
                ..Default::default()
            },
            image_attr: ImageAttr {
                bin_data_id: 1,
                ..Default::default()
            },
            ..Default::default()
        };

        let mut body_para = Paragraph::default();
        body_para.controls.push(Control::Picture(Box::new(pic)));

        let mut section = Section::default();
        section.paragraphs.push(body_para);
        let mut doc = Document::default();
        doc.sections.push(section);
        doc.bin_data_content
            .push(crate::model::bin_data::BinDataContent {
                id: 1,
                data: crate::model::bin_data::BinDataBytes::from_shared(vec![
                    0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A,
                ]),
                extension: "png".to_string(),
            });

        let mut core = DocumentCore::new_empty();
        core.document = doc;

        let html = core
            .export_control_html_native(0, 0, &[], 0)
            .expect("본문 컨트롤 HTML 내보내기가 성공해야 함");

        assert!(
            html.contains("<img"),
            "본문에서 직접 선택한 그림은 원래도 <img>로 내보내져야 함. 실제 HTML: {html}"
        );
    }

    /// #4413 수정: `Control::Table`/`Control::Picture` 외의 셀 안 컨트롤(예: 책갈피)은
    /// 아직 지원 대상이 아니다(#4414 소관) — 조용히 버리지 않고 HTML 주석 경고를
    /// 남겨야 한다.
    #[test]
    fn unsupported_cell_control_leaves_warning_comment_not_silent_drop() {
        let mut outer_cell_para = Paragraph::default();
        outer_cell_para
            .controls
            .push(Control::Bookmark(Bookmark::default()));

        let (core, parent_para_idx, control_idx, cell_idx) = core_with_body_table(outer_cell_para);

        let html = core
            .export_selection_in_cell_html_native(
                0,
                parent_para_idx,
                control_idx,
                cell_idx,
                0,
                0,
                0,
                0,
            )
            .expect("셀 내용 HTML 내보내기가 성공해야 함");

        assert!(
            html.contains("<!--") && html.contains("Bookmark"),
            "지원하지 않는 셀 컨트롤은 조용히 버리지 말고 어떤 컨트롤이 생략됐는지 \
             HTML 주석 경고를 남겨야 함. 실제 HTML: {html}"
        );
    }

    /// #4413 수정: 표 중첩 HTML 변환 재귀에 `MAX_NEST_DEPTH` 상한이 실제로 걸린다.
    /// `MAX_NEST_DEPTH + 4`단 깊이로 표를 중첩시키고 최상위에서 내보내면, 가장
    /// 안쪽(마커 포함) 표는 상한을 넘어 렌더링되지 않고 생략 주석만 남아야 한다.
    /// 상한이 없으면 병적으로 깊은 중첩 문서에서 export 재귀가 스택을 태울 수 있다.
    #[test]
    fn nested_table_recursion_is_capped_at_max_depth() {
        const LEVELS: usize = MAX_NEST_DEPTH + 4;

        let mut table = make_inner_table_with_marker("DEEPMARK");
        for _ in 0..LEVELS {
            let mut wrapper_para = Paragraph::default();
            wrapper_para.controls.push(Control::Table(Box::new(table)));
            table = Table {
                row_count: 1,
                col_count: 1,
                cells: vec![Cell {
                    row: 0,
                    col: 0,
                    col_span: 1,
                    row_span: 1,
                    width: 2000,
                    paragraphs: vec![wrapper_para],
                    ..Default::default()
                }],
                ..Default::default()
            };
        }

        let mut body_para = Paragraph::default();
        body_para.controls.push(Control::Table(Box::new(table)));

        let mut section = Section::default();
        section.paragraphs.push(body_para);
        let mut doc = Document::default();
        doc.sections.push(section);

        let mut core = DocumentCore::new_empty();
        core.document = doc;

        let html = core
            .export_control_html_native(0, 0, &[], 0)
            .expect("최상위 표 컨트롤 HTML 내보내기가 성공해야 함");

        assert!(
            !html.contains("DEEPMARK"),
            "깊이 상한을 넘는 가장 안쪽 표는 렌더링되면 안 됨. 실제 HTML: {html}"
        );
        assert!(
            html.contains("깊이 상한"),
            "깊이 상한에 걸리면 생략 사실을 주석으로 남겨야 함. 실제 HTML: {html}"
        );
    }
}
