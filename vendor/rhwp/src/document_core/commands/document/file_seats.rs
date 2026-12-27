//! [hwpx-cowork] 2026-12-27 저장 줄의 세로 자리(`vertpos`)는 조판의 입력이 아니다.
//!
//! 한/글 2022 는 저장 줄에서 줄 나눔·높이·기준선·간격만 받고 세로 자리는 읽지 않는다. y 는 앞에서부터 새로 센다(걸음 = 글 높이 + 간격). 실측: 칸 조각 454개의
//! 세로 자리에 777 을 더해도 결과가 같고, 공개 문서 8개에서 모든 세로 자리를 아무 값으로 바꿔도 쪽 수와 낱말 8,410개의 자리가 같다.
//! `.hwp` 도 같다(문서 59개, 낱말 155,130개). HWP3 파일에는 세로 자리가 없다 — 읽는 쪽이 지어 넣은 값이다.
//!
//! 그래서 문서를 여는 자리에서 파일의 값을 버리고 우리가 센 값으로 덮어쓴다. 뒤의 코드는 파일의 값을 볼 길이 없다. '저장된 쪽을 언제 믿을까'를 묻는 코드를 더하지
//! 않는다 — 한/글에는 그 물음이 없다.
use crate::model::control::Control;
use crate::model::document::Section;
use crate::model::paragraph::{LineSeg, Paragraph};
use crate::model::shape::ShapeObject;
use crate::renderer::composer::line_spacing::{line_advance, paragraph_boundary_gap};
use crate::renderer::style_resolver::ResolvedStyleSet;

/// 모든 목록의 세로 자리를 새로 세고, 본문의 줄은 '줄 나눔은 파일의 것, 자리는 우리가 센 것'으로 적는다.
pub(super) fn forget(sections: &mut [Section], styles: &ResolvedStyleSet, dpi: f64) {
    for section in sections {
        for master in &mut section.section_def.master_pages {
            recount(&mut master.paragraphs, styles, dpi, 0);
        }
        recount(&mut section.paragraphs, styles, dpi, 0);
        for para in &mut section.paragraphs {
            // 줄 기록이 없던 문단의 자리 표시(rhwp 가 HWP 에서 옮겨 적은 빈 줄)는 파일의 줄이 아니다.
            if para.line_segs.iter().any(LineSeg::is_built) {
                continue;
            }
            para.layout_source_text_partition = !para.line_segs.is_empty() && !para.stored_text_partition_is_dirty();
            for line in &mut para.line_segs {
                line.tag |= LineSeg::TAG_IMPLEMENTATION_PROPERTY | LineSeg::TAG_FILE_LINE;
            }
        }
    }
}

/// 목록과 그 안 개체의 목록을 모두 새로 센다. 파일의 값은 저장할 때 도로 적도록 따로 둔다 — 조판은 그 칸을 읽지 않는다.
fn recount(paragraphs: &mut [Paragraph], styles: &ResolvedStyleSet, dpi: f64, depth: usize) {
    if depth >= 32 {
        return;
    }
    for para in &mut *paragraphs {
        para.file_vertical_pos = (!para.line_segs.is_empty()).then(|| para.line_segs.iter().map(|line| line.vertical_pos).collect());
        for control in &mut para.controls {
            recount_inside(control, styles, dpi, depth + 1);
        }
    }
    count(paragraphs, styles, dpi);
}

/// 목록의 줄을 위에서부터 차례로 세어 넣는다. 쪽을 연 줄이 어디였는지는 남지 않는다.
pub(super) fn count(paragraphs: &mut [Paragraph], styles: &ResolvedStyleSet, dpi: f64) {
    // 목록의 첫 문단도 문단 위 간격 아래에서 시작한다(한/글 2022 기록: 캡션 1,527개 가운데 위 간격이 있는 412개의 첫 줄이 그 간격에 선다. 본문·칸도 같다).
    let lead = paragraphs.first().and_then(|para| styles.para_styles.get(usize::from(para.para_shape_id))).map_or(0.0, |style| style.spacing_before);
    let mut y = crate::renderer::px_to_hwpunit(lead.max(0.0), dpi);
    for at in 0..paragraphs.len() {
        if let Some(above) = at.checked_sub(1) {
            y = y.saturating_add(paragraph_boundary_gap(&paragraphs[above], &paragraphs[at], styles, dpi, false));
        }
        let para = &mut paragraphs[at];
        // 개체 옆으로 나뉜 한 줄의 조각들은 y 가 같다. 첫 조각 표지가 하나도 없는 문단은 조각마다 한 줄이다.
        let flagged = para.line_segs.iter().any(|line| line.tag & LineSeg::TAG_FIRST_SEGMENT != 0);
        let mut step = 0;
        for line in &mut para.line_segs {
            if !flagged || line.tag & LineSeg::TAG_FIRST_SEGMENT != 0 {
                y = y.saturating_add(step);
            }
            line.vertical_pos = y;
            step = line_advance(line);
        }
        y = y.saturating_add(step);
    }
}

/// 본문이 아닌 목록의 줄도 파일의 것이라고 적는다. 자리를 근거로 쓰는 갈래가 본문에만 있어 합성 표지는 달지 않는다.
fn keep_file_lines(paragraphs: &mut [Paragraph]) {
    for line in paragraphs.iter_mut().flat_map(|para| &mut para.line_segs) {
        line.tag |= LineSeg::TAG_FILE_LINE;
    }
}

fn recount_inside(control: &mut Control, styles: &ResolvedStyleSet, dpi: f64, depth: usize) {
    match control {
        Control::Table(table) => {
            for cell in &mut table.cells {
                recount(&mut cell.paragraphs, styles, dpi, depth);
            }
            if let Some(caption) = table.caption.as_mut() {
                recount(&mut caption.paragraphs, styles, dpi, depth);
            }
        }
        Control::Picture(picture) => {
            if let Some(caption) = picture.caption.as_mut() {
                recount(&mut caption.paragraphs, styles, dpi, depth);
            }
        }
        Control::Equation(equation) => {
            if let Some(caption) = equation.caption.as_mut() {
                recount(&mut caption.paragraphs, styles, dpi, depth);
            }
        }
        Control::Shape(shape) => recount_shape(shape, styles, dpi, depth),
        Control::Header(header) => recount(&mut header.paragraphs, styles, dpi, depth),
        Control::Footer(footer) => recount(&mut footer.paragraphs, styles, dpi, depth),
        Control::Footnote(note) => {
            recount(&mut note.paragraphs, styles, dpi, depth);
            keep_file_lines(&mut note.paragraphs);
        }
        Control::Endnote(note) => {
            recount(&mut note.paragraphs, styles, dpi, depth);
            keep_file_lines(&mut note.paragraphs);
        }
        Control::HiddenComment(comment) => recount(&mut comment.paragraphs, styles, dpi, depth),
        _ => {}
    }
}

fn recount_shape(shape: &mut ShapeObject, styles: &ResolvedStyleSet, dpi: f64, depth: usize) {
    if depth >= 32 {
        return;
    }
    if let Some(caption) = shape.caption_mut() {
        recount(&mut caption.paragraphs, styles, dpi, depth);
    }
    if let ShapeObject::Group(group) = shape {
        for child in &mut group.children {
            recount_shape(child, styles, dpi, depth + 1);
        }
        return;
    }
    if let Some(text) = shape.drawing_mut().and_then(|drawing| drawing.text_box.as_mut()) {
        recount(&mut text.paragraphs, styles, dpi, depth);
    }
}
