//! [hwpx-cowork] 2026-12-25 이 세션에서 고친 본문 문단 — 문서를 연 때의 문단([`OpenedSeat`])과 지금 문단을 견준다. 저장이 줄 자리를 새로 적을 곳을 정한다
//! (`document_core/placed_lines.rs`).
//!
//! 고치는 명령마다 표시를 세우지 않고 값을 견준다. 넣었다 도로 지워 처음과 같아지면 고친 자리도 없어진다. 앞에서 늘거나 준 만큼 옮겨진 것은 고친 것이 아니다.
use crate::model::control::Control;
use crate::model::document::Document;
use crate::model::paragraph::{LineSeg, OpenedSeat, Paragraph};
use crate::renderer::composer::line_spacing::line_advance;

fn seat_of(p: &Paragraph, index: usize) -> OpenedSeat {
    let top = p.line_segs.first().map_or(0, |line| line.vertical_pos);
    let height = p.line_segs.last().map_or(0, |line| line.vertical_pos.saturating_add(line_advance(line)).saturating_sub(top));
    OpenedSeat { index: index as u32, height, shape: p.para_shape_id, objects: objects_of(p) }
}

/// 여는 단계가 끝난 문서에 적는다.
pub(crate) fn stamp(document: &mut Document) {
    for section in &mut document.sections {
        for (index, p) in section.paragraphs.iter_mut().enumerate() {
            p.opened_seat = Some(seat_of(p, index));
        }
    }
}

/// 문단 `index` 를 고쳤는가: 새로 생겼거나, 바로 앞에 문단을 넣거나 지웠거나, 줄·모양·개체·각주가 연 때와 다르다.
pub(crate) fn rewritten(paragraphs: &[Paragraph], index: usize) -> bool {
    let Some(p) = paragraphs.get(index) else { return false };
    let Some(seat) = p.opened_seat else { return true };
    let before = index.checked_sub(1).and_then(|before| paragraphs.get(before));
    let follows = before.map_or(seat.index == 0, |before| before.opened_seat.is_none_or(|before| before.index + 1 == seat.index));
    let lost = p.file_vertical_pos.is_none() && p.line_segs.iter().any(LineSeg::is_file_line);
    !follows || lost || seat_of(p, seat.index as usize) != seat
}

fn objects_of(p: &Paragraph) -> u64 {
    if p.controls.is_empty() {
        return 0;
    }
    let mut sum = 0xcbf2_9ce4_8422_2325_u64;
    let mut put = |value: i64| sum = (sum ^ value as u64).wrapping_mul(0x0000_0100_0000_01b3).rotate_left(23);
    let notes = |paragraphs: &[Paragraph]| paragraphs.iter().map(|p| p.text.len() as i64 + 1 + ((p.line_segs.len() as i64) << 32)).fold(0, i64::wrapping_add);
    for control in &p.controls {
        put(match control {
            Control::Table(_) => 1,
            Control::Picture(_) => 2,
            Control::Shape(_) => 3,
            Control::Footnote(_) => 4,
            Control::Endnote(_) => 5,
            _ => 6,
        });
        if let Some(common) = crate::renderer::page_placement_list::control_common(control) {
            // 표의 높이는 칸이 정한다 — 쪽 나눔이 적은 높이가 고친 것으로 보이지 않게 여기서는 세지 않는다.
            let height = if matches!(control, Control::Table(_)) { 0 } else { common.height };
            for value in [common.width, height, common.horizontal_offset, common.vertical_offset, common.prevent_page_break as u32] {
                put(i64::from(value));
            }
            for flag in [common.treat_as_char, common.flow_with_text] {
                put(i64::from(flag));
            }
            put(common.text_wrap as i64);
            put(common.vert_rel_to as i64);
        }
        match control {
            Control::Table(table) => {
                put(i64::from(table.row_count) << 16 | i64::from(table.col_count));
                put(i64::from(crate::renderer::typeset::cells_were_edited(control)));
                put(i64::from(table.outer_margin_top) << 32 | i64::from(table.outer_margin_bottom));
            }
            Control::Footnote(note) => put(notes(&note.paragraphs)),
            Control::Endnote(note) => put(notes(&note.paragraphs)),
            _ => {}
        }
    }
    sum
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paragraph(tops: &[i32]) -> Paragraph {
        let line = |&top: &i32| LineSeg { vertical_pos: top, line_height: 1_000, text_height: 1_000, line_spacing: 600, segment_width: 42_520, ..Default::default() };
        Paragraph { text: "글".to_string(), line_segs: tops.iter().map(line).collect(), ..Paragraph::new_empty() }
    }
    fn document(paragraphs: Vec<Paragraph>) -> Document {
        let mut document = Document::default();
        document.sections.push(crate::model::document::Section { paragraphs, ..Default::default() });
        stamp(&mut document);
        document
    }

    /// 늘거나 준 문단과, 문단을 넣거나 지운 바로 뒤가 고친 문단이다. 앞에서 밀려 자리만 옮겨진 것은 아니고, 처음 값으로 돌아와도 아니다.
    #[test]
    fn what_differs_from_the_opened_document_is_rewritten() {
        let mut document = document(vec![paragraph(&[0]), paragraph(&[1_600]), paragraph(&[3_200, 4_800]), paragraph(&[6_400])]);
        let paragraphs = &mut document.sections[0].paragraphs;
        let places = |paragraphs: &[Paragraph]| (0..paragraphs.len()).filter(|at| rewritten(paragraphs, *at)).collect::<Vec<_>>();
        assert!(places(paragraphs).is_empty());
        let own = paragraphs[1].clone();
        paragraphs[1].line_segs.push(LineSeg { vertical_pos: 3_200, ..own.line_segs[0].clone() });
        paragraphs[2].line_segs.iter_mut().for_each(|line| line.vertical_pos += 1_600);
        assert_eq!(places(paragraphs), [1]);
        paragraphs[1] = own;
        assert!(places(paragraphs).is_empty(), "되돌린 편집");
        let removed = paragraphs.remove(1);
        assert_eq!(places(paragraphs), [1], "지운 자리 바로 뒤");
        paragraphs.insert(1, Paragraph { opened_seat: None, ..removed });
        assert_eq!(places(paragraphs), [1], "새 문단");
        paragraphs[3].para_shape_id = 7;
        assert_eq!(places(paragraphs), [1, 3], "문단 모양");
    }
}
