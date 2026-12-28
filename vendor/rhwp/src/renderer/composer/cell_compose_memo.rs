//! [hwpx-cowork] 문단의 **내용 지문**(2026-11-18). 글·글자 모양·저장 줄이 같은 문단은 같은 폭에서 같은 줄 구성을 내므로, 조판의 기억들(`ListMemo`·문단 구성·저장 줄 투영)이 이것을 열쇠로 쓴다.
//!
//! 지문은 문단의 모든 필드를 빠짐없이 풀어 쓴다 — 필드가 늘면 컴파일이 멈춘다. 주소가 아니라 내용이 열쇠라 문단이 옮겨지거나 사본이어도 맞다.

use std::hash::{Hash, Hasher};

use super::ComposedParagraph;
use crate::model::paragraph::{NumberingMarker, Paragraph};

/// 보관하는 평문 문단의 줄·런·글·프레임 데이터 크기(할당기 오버헤드 제외).
/// 별도 복합 데이터를 소유하는 결과는 문서 수명으로 연장하지 않는다.
fn payload_bytes(composed: &ComposedParagraph) -> Option<usize> {
    use std::mem::{size_of, size_of_val};
    if composed.horizontal_shaping.is_some()
        || composed.numbering_text.is_some()
        || !composed.inline_controls.is_empty()
        || !composed.tac_controls.is_empty()
        || !composed.footnote_positions.is_empty()
        || !composed.tab_extended.is_empty()
    {
        return None;
    }
    let mut bytes = size_of::<ComposedParagraph>() + size_of_val(composed.lines.as_slice());
    for line in &composed.lines {
        bytes += size_of_val(line.runs.as_slice());
        for run in &line.runs {
            if run.char_overlap.is_some() {
                return None;
            }
            bytes += run.text.len() + run.display_text.as_ref().map_or(0, String::len);
        }
    }
    if let Some(frame) = &composed.frame_geometry {
        // 프레임은 Arc이므로 기존 벡터의 여유 공간까지 살아남는다.
        bytes += size_of_val(frame.as_ref())
            + frame.line_segs.capacity() * size_of::<crate::model::paragraph::LineSeg>()
            + frame.space_metrics.capacity()
                * size_of::<(u32, crate::model::paragraph::SpaceMetric)>()
            + frame.inline_table_heights.capacity() * size_of::<(usize, u32)>();
    }
    Some(bytes)
}

/// 두 개의 독립 64비트 상태를 한 번에 섞는 지문 해시(충돌 여유 128비트, 암호용 아님).
///
/// [hwpx-cowork] 2026-11-19: 예전에는 `DefaultHasher`(SipHash) 둘에 값을 따로 넣었다. 지문은 작은 값을 수없이
/// 이어 쓰는데 SipHash 는 기록마다 버퍼를 챙기는 값이 커서, 조판 기억을 쓴 쪽 나눔의 1/5 이 이 해시였다
/// (59쪽 보고서 17ms 중 3ms). 값 하나를 64비트 낱말 하나로 바로 섞는다. 두 상태는 서로 다른 섞기를 쓴다
/// (a: xxHash64 의 누산 단계, b: xor-곱-xorshift) — 한쪽의 우연한 충돌이 다른 쪽에서도 날 일은 사실상 없다.
/// 지문은 한 실행 안에서만 견주므로 값이 판마다 달라져도 된다.
struct Fingerprint {
    a: u64,
    b: u64,
    words: u64,
}

impl Fingerprint {
    fn new() -> Self {
        Self {
            a: 0x243F_6A88_85A3_08D3,
            b: 0x1319_8A2E_0370_7344,
            words: 0,
        }
    }

    #[inline]
    fn mix(&mut self, word: u64) {
        self.a = self
            .a
            .wrapping_add(word.wrapping_mul(0xC2B2_AE3D_27D4_EB4F))
            .rotate_left(31)
            .wrapping_mul(0x9E37_79B1_85EB_CA87);
        let b = (self.b ^ word).wrapping_mul(0xD6E8_FEB8_6659_FD93);
        self.b = b ^ (b >> 32);
        self.words = self.words.wrapping_add(1);
    }

    fn put<T: Hash + ?Sized>(&mut self, value: &T) {
        value.hash(self);
    }

    /// 마지막 눈사태(murmur3 fmix64) — 낱말 수도 섞는다.
    fn digest(self) -> (u64, u64) {
        fn avalanche(mut h: u64) -> u64 {
            h ^= h >> 33;
            h = h.wrapping_mul(0xFF51_AFD7_ED55_8CCD);
            h ^= h >> 33;
            h = h.wrapping_mul(0xC4CE_B9FE_1A85_EC53);
            h ^ (h >> 33)
        }
        (
            avalanche(self.a ^ self.words),
            avalanche(self.b.wrapping_add(self.words.wrapping_mul(0x9E37_79B9_7F4A_7C15))),
        )
    }
}

impl Hasher for Fingerprint {
    fn finish(&self) -> u64 {
        // `Hash` 구현이 부르지 않는다(지문은 `digest` 로 읽는다) — 트레이트 계약만 채운다.
        self.a ^ self.b.rotate_left(32)
    }

    fn write(&mut self, bytes: &[u8]) {
        let mut chunks = bytes.chunks_exact(8);
        for chunk in &mut chunks {
            let mut word = [0_u8; 8];
            word.copy_from_slice(chunk);
            self.mix(u64::from_le_bytes(word));
        }
        let rest = chunks.remainder();
        if !rest.is_empty() {
            let mut word = [0_u8; 8];
            word[..rest.len()].copy_from_slice(rest);
            self.mix(u64::from_le_bytes(word));
        }
        // 길이를 따로 섞는다 — 이어 쓴 두 바이트열의 경계가 달라지면 다른 지문이다.
        self.mix(bytes.len() as u64 ^ 0x5851_F42D_4C95_7F2D);
    }

    #[inline]
    fn write_u8(&mut self, value: u8) {
        self.mix(u64::from(value));
    }

    #[inline]
    fn write_u16(&mut self, value: u16) {
        self.mix(u64::from(value));
    }

    #[inline]
    fn write_u32(&mut self, value: u32) {
        self.mix(u64::from(value));
    }

    #[inline]
    fn write_u64(&mut self, value: u64) {
        self.mix(value);
    }

    #[inline]
    fn write_u128(&mut self, value: u128) {
        self.mix(value as u64);
        self.mix((value >> 64) as u64);
    }

    #[inline]
    fn write_usize(&mut self, value: usize) {
        self.mix(value as u64);
    }
}

/// [hwpx-cowork] 지문을 쓰는 자리. 무엇을 기억하지 않을지와 저장 줄의 세로 좌표를 어떻게 읽을지가 다르다.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum FingerprintScope {
    /// [hwpx-cowork] 같은 폭에서 실제로 한 줄이었던 단순 영숫자 단어의 세로 조판만 비교한다.
    /// 호출자는 기존 줄 수·높이·여백도 대조하며 이 키로 글자나 그리기 결과를 재사용하지 않는다.
    MeasuredSingleLine,
    /// [hwpx-cowork] 2026-12-23 한도 없이 짠 칸 목록(`list_layout::memo`). 저장 줄의 세로 자리는 새 조판이 읽지 않으므로 넣지 않고(표를
    /// 옮기거나 앞 문단이 늘어도 같은 결과다), 저장 줄의 가로 자리와 메트릭은 넣는다.
    ListLines,
    /// [hwpx-cowork] 같은 칸 조판의 원문·모양은 모두 대조하고 저장 ID는 0/실재 여부를 구분한다.
    CellLayout,
    /// 본문·칸 흐름의 저장 줄 투영(`render_normalization::stored_word_tail`). 번호 머리·탭·표지는 값으로 넣고
    /// 저장 줄의 세로 좌표는 그대로(절대값) 넣는다 — 결과 줄이 그 좌표를 싣는다.
    FlowExact,
    /// 조판의 문단 구성(`typeset::paragraph::format`). `FlowExact` 와 같되, **합성 줄만 가진 문단**
    /// (저장 줄 없음 — `para_has_no_stored_line_segs`)은 세로 좌표를 문단 첫 줄 기준 상대값으로 넣는다.
    /// 그 문단의 구성은 줄을 비운 사본으로 다시 짜고(`recompose_stored_lines_in_frame…` 의 `fresh_body`),
    /// 줄 메트릭의 저장 좌표 판정은 원본 줄(합성 표시 없음)에만 걸리므로 합성 좌표는 결과에 쓰이지 않는다.
    /// 앞 문단이 한 줄 늘어 뒤 문단의 합성 좌표가 모두 밀려도(`recalculate_section_vpos`) 같은 결과를 찾는다.
    FlowFormat,
    /// [hwpx-cowork] 2026-12-23 화면 글자 폭 요청(`canvas_metric_requests`). 요청은 글·글자 모양과 줄이 시작하는 글자 자리
    /// (`compose_paragraph_for_metric_requests` 가 읽는 것)에서만 나오므로 문단 모양·스타일 번호와 줄의 좌표·높이·표시는 넣지
    /// 않는다 — 1,002쪽 문서 전체에 가운데 정렬을 주면 9,500 문단이 모두 새 문단이 되어 화면이 1.1~1.6초 멈췄다.
    MetricRequests,
    /// [hwpx-cowork] 2026-12-28 문단 구성(`compose_paragraph_with_horizontal_shaping`)을 다시 지을지 가른다(`document_core::composed_reuse`).
    /// `FlowExact` 와 같되 저장 줄의 세로 자리는 넣지 않는다 — 개체 없는 문단의 구성은 그 값을 읽지 않는다.
    Composition,
    /// [hwpx-cowork] 2026-12-28 줄 고리가 짓는 본문 문단의 줄(`inline_flow::rows_memo`). 번호 머리·탭·표지는 값으로 넣고, 줄의 세로 좌표는 첫 줄
    /// 기준 상대값으로 넣는다 — 줄 짓기는 저장 줄의 세로 자리를 읽지 않으므로 앞 문단이 늘어 뒤가 통째로 밀려도 같은 줄이다.
    BodyRows,
}

/// 문단 내용 지문. 기억하지 않는 문단은 `None`(무엇이 해당하는지는 `scope` 가 정한다).
///
/// 필드를 하나도 빠뜨리지 않게 `..` 없이 풀어 쓴다 — `Paragraph` 에 필드가 생기면 여기서 컴파일이 멈춘다.
/// 줄 구성과 무관해 보이는 필드도 넣는다(무관한지 따지다 틀리는 것보다 덜 맞는 편이 안전하다).
pub(crate) fn paragraph_fingerprint(
    para: &Paragraph,
    scope: FingerprintScope,
) -> Option<(u64, u64)> {
    let Paragraph {
        char_count,
        control_mask,
        para_shape_id,
        hwpx_missing_para_shape,
        interactive_format_dirty: _, // [hwpx-cowork] 스케줄러 상태, 원본 입력은 아래 각 필드에 포함된다.
        interactive_format_spacing: _, // [hwpx-cowork] 원문 속성은 별도로 판정한다.
        interactive_format_reflow: _, // [hwpx-cowork] 원본 글·서식은 별도로 지문화한다.
        interactive_format_fresh: _, // [hwpx-cowork] 2026-12-16 스타일 범위 서식의 일시 표시
        style_id,
        column_type,
        raw_break_type,
        page_break_synthesized,
        text,
        text_element_origins,
        char_offsets,
        literal_figure_spaces,
        nb_space_control_indices,
        char_shapes,
        line_segs,
        hwp3_saved_space_corrections,
        layout_space_metrics,
        layout_object_projection,
        layout_float_band,
        layout_field_values,
        hwpx_axis_shift,
        layout_only_fill_lines,
        file_vertical_pos: _, // 저장할 때만 읽는다
        hidden_change_content: _, // 떠 있는 개체가 든 문단만 읽는다(그런 문단은 기억하지 않는다)
        layout_source_text_partition,
        layout_original_body_line: _,
        file_lines,
        file_rows,
        unread_objects,
        layout_cell_grid,
        range_tags,
        field_ranges,
        orphan_field_ends,
        controls,
        ctrl_data_records,
        char_count_msb,
        raw_header_extra,
        has_para_text,
        tab_extended,
        title_marks,
        markpen_marks,
        numbering_restart,
        stored_text_partition_dirty,
        cell_format_vpos_dirty,
        cell_vpos_reset,
        opened_seat: _,
        numbering_marker,
    } = para;
    // 개체·누름틀·동적 필드 값·원고지 격자가 있으면 어느 자리에서도 기억하지 않는다
    // (쪽 소속·개체 크기 같은 문단 밖 상태를 읽을 수 있는 것들).
    if !controls.is_empty()
        || !ctrl_data_records.is_empty()
        || !field_ranges.is_empty()
        || !orphan_field_ends.is_empty()
        || !layout_field_values.is_empty()
        || layout_cell_grid.is_some()
    {
        return None;
    }
    let metrics = scope == FingerprintScope::MetricRequests;
    let flow = metrics
        || matches!(
            scope,
            FingerprintScope::FlowExact | FingerprintScope::FlowFormat | FingerprintScope::Composition | FingerprintScope::BodyRows
        );
    if flow {
        // 번호를 아직 정하지 않은 문단은 배치가 자기 계수기로 번호를 만든다(문단 밖 상태).
        if matches!(numbering_marker, NumberingMarker::Unresolved) {
            return None;
        }
    } else if !range_tags.is_empty()
        || !title_marks.is_empty()
        || !markpen_marks.is_empty()
        || !tab_extended.is_empty()
        || numbering_restart.is_some()
        || matches!(numbering_marker, NumberingMarker::Text(..))
        || text.contains('\t')
    {
        // 칸 문단 줄 구성: 영역 표지·제목/형광펜 표지·번호 머리·탭이 있으면 기억하지 않는다(종전 그대로).
        return None;
    }
    let mut fp = Fingerprint::new();
    // 번호 머리가 없는 두 상태(아직 안 정함·번호 문단 아님)는 구별해 둔다.
    fp.put(&matches!(numbering_marker, NumberingMarker::Absent));
    // 합성 줄만 가진 문단의 세로 좌표는 조판의 문단 구성에 쓰이지 않는다 — 첫 줄 기준 상대값으로 넣는다.
    let relative_vpos = scope == FingerprintScope::FlowFormat
        && !line_segs.is_empty()
        && line_segs.iter().all(|seg| {
            seg.tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY != 0
        })
        && !*layout_source_text_partition;
    // [hwpx-cowork] 2026-12-28 줄 고리의 줄은 원본 줄이든 지은 줄이든 세로 좌표를 읽지 않는다.
    let relative_vpos = relative_vpos || scope == FingerprintScope::BodyRows && !line_segs.is_empty();
    let vpos_base = if relative_vpos {
        line_segs[0].vertical_pos
    } else {
        0
    };
    if flow {
        // 흐름 지문은 칸 지문과 섞이지 않게 하고, 칸 지문이 거절하던 값들을 내용으로 넣는다.
        fp.put(&(if metrics { 2_u8 } else if scope == FingerprintScope::BodyRows { 3_u8 } else { 1_u8 }, relative_vpos));
        fp.put(&range_tags.len());
        for tag in range_tags {
            let crate::model::paragraph::RangeTag { start, end, tag } = tag;
            fp.put(&(*start, *end, *tag));
        }
        fp.put(&title_marks.len());
        for mark in title_marks {
            let crate::model::paragraph::TitleMark { char_idx, ignore } = mark;
            fp.put(&(*char_idx, *ignore));
        }
        fp.put(&markpen_marks.len());
        for mark in markpen_marks {
            let crate::model::paragraph::MarkpenMark {
                char_idx,
                color,
                utf16_pos,
            } = mark;
            fp.put(char_idx);
            fp.put(color);
            fp.put(utf16_pos);
        }
        fp.put(tab_extended);
        match numbering_restart {
            None => fp.put(&0_u8),
            Some(crate::model::paragraph::NumberingRestart::ContinuePrevious) => fp.put(&1_u8),
            Some(crate::model::paragraph::NumberingRestart::NewStart(start)) => {
                fp.put(&(2_u8, *start))
            }
        }
        if let NumberingMarker::Text(marker, head) = numbering_marker {
            let crate::model::paragraph::MarkerHead {
                attr,
                width_adjust,
                text_distance,
                char_shape_id,
                reference_half_ems,
            } = head;
            fp.put(marker.as_str());
            fp.put(&(
                *attr,
                *width_adjust,
                *text_distance,
                *char_shape_id,
                *reference_half_ems,
            ));
        }
    }
    fp.put(char_count);
    fp.put(control_mask);
    if !metrics {
        fp.put(para_shape_id);
        fp.put(hwpx_missing_para_shape);
        fp.put(style_id);
    }
    fp.put(&std::mem::discriminant(column_type));
    fp.put(raw_break_type);
    fp.put(page_break_synthesized);
    if scope == FingerprintScope::MeasuredSingleLine && !text.is_empty()
        && text.bytes().all(|ch| ch.is_ascii_alphanumeric()) && char_shapes.len() <= 1 {
        fp.put(&0x100u16);
    } else {
        fp.put(text.as_str());
    }
    fp.put(text_element_origins);
    fp.put(char_offsets);
    fp.put(literal_figure_spaces);
    fp.put(nb_space_control_indices);
    fp.put(&char_shapes.len());
    for shape in char_shapes {
        let crate::model::paragraph::CharShapeRef {
            start_pos,
            char_shape_id,
        } = shape;
        fp.put(start_pos);
        fp.put(char_shape_id);
    }
    fp.put(&line_segs.len());
    for seg in line_segs {
        let crate::model::paragraph::LineSeg {
            text_start,
            vertical_pos,
            line_height,
            text_height,
            baseline_distance,
            line_spacing,
            column_start,
            segment_width,
            tag,
        } = seg;
        if metrics {
            fp.put(text_start);
            continue;
        }
        fp.put(&(
            *text_start,
            // 합성 줄만 가진 문단(`FlowFormat`)은 첫 줄 기준 상대 좌표, 그 밖은 저장 좌표 그대로.
            if matches!(scope, FingerprintScope::ListLines | FingerprintScope::Composition) { 0 } else { vertical_pos.wrapping_sub(vpos_base) },
            *line_height,
            *text_height,
            *baseline_distance,
            *line_spacing,
            *column_start,
            *segment_width,
            *tag,
        ));
    }
    fp.put(hwp3_saved_space_corrections);
    fp.put(&layout_space_metrics.len());
    for (start, metric) in layout_space_metrics {
        fp.put(start);
        fp.put(&std::mem::discriminant(metric));
    }
    fp.put(layout_object_projection);
    fp.put(layout_float_band);
    fp.put(hwpx_axis_shift);
    fp.put(layout_only_fill_lines);
    fp.put(layout_source_text_partition);
    fp.put(char_count_msb);
    // [hwpx-cowork] HWPX hp:p id는 저장용 문단 인스턴스 번호다. 쪼갠 빈 칸 여부를 가르는
    // 한/글 조판의 0/실재 구분은 보존한다. 원본·공동편집·저장에 쓰는 번호는 바꾸지 않는다.
    if matches!(scope, FingerprintScope::CellLayout | FingerprintScope::MeasuredSingleLine) && raw_header_extra.len() == 10 {
        fp.put(&raw_header_extra[..6]);
        fp.put(&(raw_header_extra[6..10] != [0; 4]));
    } else {
        fp.put(raw_header_extra);
    }
    fp.put(has_para_text);
    if !metrics {
        fp.put(stored_text_partition_dirty); // 칸 재조판·개체 줄 판정만 읽는다
    }
    if !metrics {
        fp.put(cell_format_vpos_dirty);
        fp.put(cell_vpos_reset);
    }
    // [hwpx-cowork] 2026-12-23 파일 줄과 못 읽은 개체는 새 표 조판만 읽는다. 드물어서 열쇠에 넣지 않고 기억하지 않는다.
    if matches!(scope, FingerprintScope::ListLines | FingerprintScope::Composition) && (file_lines.is_some() || !unread_objects.is_empty()) {
        return None;
    }
    // [hwpx-cowork] 2026-12-23 줄 가운데 저장 줄로 읽는 수. 지금 길의 기억은 이 값을 모른다(넣으면 적중이 달라진다).
    if matches!(scope, FingerprintScope::ListLines | FingerprintScope::Composition) {
        fp.put(file_rows);
    }
    // [hwpx-cowork] 2026-12-28 본문 줄은 앞쪽 몇 줄이 파일의 것인지(`file_segment_count`)를 읽는다. 못 읽은 개체가 있으면 기억하지 않는다.
    if scope == FingerprintScope::BodyRows {
        if !unread_objects.is_empty() {
            return None;
        }
        fp.put(file_rows);
        fp.put(&file_lines.is_some());
    }
    Some(fp.digest())
}

/// [hwpx-cowork] 기억에 넣을 줄 구성의 데이터 크기. 별도 복합 데이터를 가진 구성은 `None`(기억하지 않는다).
pub(crate) fn composed_payload_bytes(composed: &ComposedParagraph) -> Option<usize> {
    payload_bytes(composed)
}

/// [hwpx-cowork] 줄 구성의 요약 지문 — 문단 지문과 함께 조판 기억(`renderer::layout_memo`)의 열쇠가 된다.
///
/// 구성은 문단과 스타일에서 나오므로 문단 지문이 같으면 같아야 하지만, 호출부가 다른 구성을 넘기는
/// 경로(정규화본·임시 구성)를 열쇠에서 갈라 두려고 줄·런의 값을 모두 넣는다. 필드는 `..` 없이 풀어 쓴다.
pub(crate) fn composed_digest(composed: &ComposedParagraph) -> u64 {
    let ComposedParagraph {
        grid_spacing,
        line_top_extra,
        cell_line_wrap_squeeze,
        lines,
        para_style_id,
        inline_controls,
        numbering_text,
        tac_controls,
        footnote_positions,
        tab_extended,
        frame_geometry,
        horizontal_shaping,
        source: _, // 구성의 값이 아니라 지은 원문의 표지
    } = composed;
    let mut hasher = Fingerprint::new();
    // [hwpx-cowork]. 확정 격자 원점도 구성 결과의 일부다.
    grid_spacing.map(|(a,b)| (a.to_bits(), b.to_bits())).hash(&mut hasher);
    // [hwpx-cowork] 2026-11-26 R6C: 격자 줄 위 덧붙임도 구성 결과의 일부다.
    line_top_extra.hash(&mut hasher);
    cell_line_wrap_squeeze.hash(&mut hasher);
    para_style_id.hash(&mut hasher);
    inline_controls.len().hash(&mut hasher);
    for control in inline_controls {
        let super::InlineControl {
            line_index,
            control_index,
            control_type,
        } = control;
        (*line_index, *control_index, std::mem::discriminant(control_type)).hash(&mut hasher);
    }
    match numbering_text {
        None => 0_u8.hash(&mut hasher),
        Some((text, head)) => {
            let crate::model::paragraph::MarkerHead {
                attr,
                width_adjust,
                text_distance,
                char_shape_id,
                reference_half_ems,
            } = head;
            (1_u8, text.as_str()).hash(&mut hasher);
            (
                *attr,
                *width_adjust,
                *text_distance,
                *char_shape_id,
                *reference_half_ems,
            )
                .hash(&mut hasher);
        }
    }
    tac_controls.hash(&mut hasher);
    footnote_positions.hash(&mut hasher);
    tab_extended.hash(&mut hasher);
    match frame_geometry {
        None => 0_u8.hash(&mut hasher),
        Some(frame) => {
            let super::frame_geometry::FrameGeometry {
                line_segs,
                space_metrics,
                inline_table_heights,
                stored_partition,
            } = frame.as_ref();
            (1_u8, line_segs.len(), *stored_partition).hash(&mut hasher);
            for seg in line_segs {
                let crate::model::paragraph::LineSeg {
                    text_start,
                    vertical_pos,
                    line_height,
                    text_height,
                    baseline_distance,
                    line_spacing,
                    column_start,
                    segment_width,
                    tag,
                } = seg;
                (
                    *text_start,
                    *vertical_pos,
                    *line_height,
                    *text_height,
                    *baseline_distance,
                    *line_spacing,
                    *column_start,
                    *segment_width,
                    *tag,
                )
                    .hash(&mut hasher);
            }
            space_metrics.len().hash(&mut hasher);
            for (start, metric) in space_metrics {
                (*start, std::mem::discriminant(metric)).hash(&mut hasher);
            }
            inline_table_heights.hash(&mut hasher);
        }
    }
    horizontal_shaping.is_some().hash(&mut hasher);
    lines.len().hash(&mut hasher);
    for line in lines {
        let super::ComposedLine {
            runs,
            line_height,
            baseline_distance,
            segment_width,
            column_start,
            line_spacing,
            has_line_break,
            char_start,
        } = line;
        (
            *line_height,
            *baseline_distance,
            *segment_width,
            *column_start,
            *line_spacing,
            *has_line_break,
            *char_start,
            runs.len(),
        )
            .hash(&mut hasher);
        for run in runs {
            let super::ComposedTextRun {
                literal_soft_hyphen,
                literal_figure_space,
                text,
                char_style_id,
                lang_index,
                neutral_space_origin,
                char_overlap,
                footnote_marker,
                display_text,
                supplemental_metrics_blocked,
                inserted_control_text,
                space_metric,
                regenerated_font_metrics,
            } = run;
            text.as_str().hash(&mut hasher);
            (
                *literal_soft_hyphen,
                *literal_figure_space,
                *char_style_id,
                *lang_index,
                *neutral_space_origin,
                char_overlap.is_some(),
                *footnote_marker,
                *supplemental_metrics_blocked,
                *inserted_control_text,
                std::mem::discriminant(space_metric),
                *regenerated_font_metrics,
            )
                .hash(&mut hasher);
            display_text.hash(&mut hasher);
        }
    }
    let (first, second) = hasher.digest();
    first ^ second.rotate_left(32)
}

#[cfg(test)]
mod tests {
    //! 계약 시험(합성 입력): 같은 내용·같은 폭이면 한 번만 계산하고, 내용·폭·정책이 달라지면 다시 계산하며,
    //! 기억하지 않는 문단은 늘 계산하고, 쪽 나눔 경계·환경 변화에서 비우는지. 조판 좌표는 다루지 않는다.
    use crate::model::provenance::StoredGeometryPolicy;
    use super::*;
    use crate::model::control::Control;
    use crate::model::paragraph::LineSeg;

    fn para(text: &str) -> Paragraph {
        Paragraph {
            text: text.to_string(),
            char_count: text.chars().count() as u32,
            ..Default::default()
        }
    }

    fn composed(lines: usize) -> ComposedParagraph {
        let mut out = crate::renderer::composer::compose_paragraph_in_context(
            &para("x"),
            &crate::renderer::style_resolver::ResolvedStyleSet::default(),
        );
        out.para_style_id = lines as u16;
        out
    }

    /// 새 길의 칸 기억(`ListMemo`)도 글꼴을 등록하면 쪽 나눔 전에 비운다.
    #[test]
    fn exact_font_registration_empties_the_list_memo_before_batch_pagination() {
        let mut core = crate::document_core::DocumentCore::new_empty();
        core.create_blank_document_native().unwrap();
        core.create_table_native(0, 0, 0, 2, 2).unwrap();
        assert!(core.list_memo.stats().entries > 0);
        core.begin_batch_native().unwrap();
        let font = include_bytes!("../../../tests/fixtures/fonts/RHWPExactKerningSmoke.ttf");
        core.register_exact_font_source_native(0, 1, font, 0).unwrap();
        assert_eq!(core.list_memo.stats().entries, 0);
    }

}
