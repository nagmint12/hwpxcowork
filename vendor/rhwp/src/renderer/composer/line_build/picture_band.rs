//! [hwpx-cowork] 2026-11-28 줄 조각 K3a(구조 정리 1단계 — 결과 그대로): `composer/line_breaking.rs` 에서 옮긴 줄 조각 몫
//! (그림 앵커 틀) — `layout_picture_band*`.
//! 모듈 자리는 `composer::line_breaking::picture_band`(`line_breaking.rs` 의 `#[path]`) — 몸통은 옮기기만 했다:
//! 보이는 범위를 그대로 두려고 `fn`→`pub(super) fn`, `pub(super)`→`pub(in crate::renderer::composer)`,
//! 몸통의 `super::`(composer)→`super::super::` 로만 적었다. 예전 이름은 `line_breaking` 의 glob 다시 내보내기가 살린다.

use super::*;

// [hwpx-cowork] 2026-11-28 단 K3d( — 결과 그대로): `line_breaking.rs` 머리에서 옮긴 꼴 — PictureBandLayout.
/// A complete, source-independent projection of one supported Picture wrap
/// band. The document layer owns the one-shot publication of every paragraph
/// in this range.
#[derive(Debug, Clone)]
pub(crate) struct PictureBandLayout {
    pub(crate) paragraph_range: Range<usize>,
    pub(crate) line_segs: Vec<Vec<LineSeg>>,
    pub(crate) space_metrics: Vec<Vec<(u32, SpaceMetric)>>,
    pub(crate) preserved_stored: Vec<bool>,
}

/// This mirrors `float_placement::horizontal_range`'s `HorzRelTo::Para`
/// rule: the host's left paragraph margin shifts the object reference, but
/// the right text margin does not shrink it.
pub(super) fn picture_band_paragraph_reference(
    column_horizontal: &Range<i32>,
    host_margin_left: i32,
) -> Option<Range<i32>> {
    let start = column_horizontal.start.saturating_add(host_margin_left);
    (start < column_horizontal.end).then_some(start..column_horizontal.end)
}

/// Lay out one proven non-TAC Picture/Square band without reading stored
/// `LineSeg` geometry. One `LayoutFrame` remains live from the Picture's
/// source anchor through the first full-width paragraph boundary.
///
/// This is intentionally a fail-closed transaction. It accepts one host
/// Picture, treats only TAC Equations as inline flow, and rejects any
/// paragraph boundary that would require another layout owner.
///
/// Takes the column width in **pixels**, because that is what makes the
/// paragraph box here the same object the body path builds. It used to take
/// HWPUNIT and derive its own horizontal range as
/// `column_width_hwp - px_to_hwpunit(margin_right)`, where `ParagraphBox::body`
/// computes `px_to_hwpunit(column_width_px - margin_right_px)` — one truncation
/// against two. Those disagree by one HWPUNIT often enough to matter, and the
/// geometry pitch turns a one-unit disagreement into **four** whenever it
/// straddles a multiple of the pitch, because flooring `x - 1` where `x ≡ 0`
/// gives `x - 4`. Both routes publish `line_segs` that are persisted, so the
/// same paragraph could be written to disk with two different
/// `segment_width`s depending on whether a float was in its band.
///
/// The *column* box stays a local range rather than becoming a `ParagraphBox`:
/// float placement needs the column's own edges, unindented by paragraph
/// margins ([`picture_band_paragraph_reference`],
/// `float_placement::resolve_picture_exclusion`), and that is not what
/// `ParagraphBox` models. Stretching the type to cover both would put the
/// two coordinate systems back into one object, which is the confusion it
/// exists to prevent.
pub(crate) fn layout_picture_band(
    paragraphs: &[Paragraph],
    host_index: usize,
    column_width_px: f64,
    styles: &ResolvedStyleSet,
    dpi: f64,
    // [#6202] 용지 기준(`Paper`/`Page`) 어울림 개체를 재는 데 필요한 본문 상자의 용지 원점.
    paper_origin_px: (f64, f64),
) -> Option<PictureBandLayout> {
    layout_picture_band_impl(
        paragraphs,
        host_index,
        column_width_px,
        styles,
        dpi,
        paper_origin_px,
        false,
    )
}

/// Container flows carry the actual exclusion geometry, so stored rows can be
/// admitted against that frame instead of being treated as full-width text.
pub(crate) fn layout_container_picture_band(
    paragraphs: &[Paragraph],
    host_index: usize,
    column_width_px: f64,
    styles: &ResolvedStyleSet,
    dpi: f64,
    admit_stored: bool,
) -> Option<PictureBandLayout> {
    layout_picture_band_impl(
        paragraphs,
        host_index,
        column_width_px,
        styles,
        dpi,
        (0.0, 0.0),
        admit_stored,
    )
}

pub(super) fn layout_picture_band_impl(
    paragraphs: &[Paragraph],
    host_index: usize,
    column_width_px: f64,
    styles: &ResolvedStyleSet,
    dpi: f64,
    paper_origin_px: (f64, f64),
    admit_stored: bool,
) -> Option<PictureBandLayout> {
    let host = paragraphs.get(host_index)?;
    let column_horizontal = 0..px_to_hwpunit(column_width_px, dpi);
    let margins_for = |paragraph: &Paragraph| {
        let style = styles.para_styles.get(paragraph.para_shape_id as usize);
        (
            style.map(|value| value.margin_left).unwrap_or(0.0),
            style.map(|value| value.margin_right).unwrap_or(0.0),
        )
    };
    // `body_for_style`, like every other body route. An earlier revision used
    // bare `body` here on the argument that the list-origin blocker was a
    // separate decision — that was scope deferral, not a reason, and it left
    // this route publishing a different origin from the edit route for the same
    // list paragraph.
    let box_for = |paragraph: &Paragraph| {
        let paragraph_box = ParagraphBox::body_for_style(
            column_width_px,
            styles.para_styles.get(paragraph.para_shape_id as usize),
            dpi,
        );
        // Supersedes the old `(start < end)` test, and is strictly stronger:
        // that one ran before the geometry pitch, so a base of width 1..3 with
        // a misaligned left edge passed it and then inverted.
        paragraph_box.is_usable().then_some(paragraph_box)
    };
    let host_box = box_for(host)?;
    let host_horizontal = host_box.effective();
    let host_margin_left = px_to_hwpunit(margins_for(host).0, dpi);
    let host_paragraph_horizontal =
        picture_band_paragraph_reference(&column_horizontal, host_margin_left)?;

    // 그림은 한 장만 받는다. [#8399] 어울림 도형은 개수와 관계없이 각자 밴드를 더한다.
    let band_objects: Vec<(usize, &Control)> = host
        .controls
        .iter()
        .enumerate()
        .filter(|(_, control)| control_owns_body_band(control))
        .collect();
    if band_objects.is_empty()
        || band_objects
            .iter()
            .filter(|(_, control)| matches!(control, Control::Picture(_)))
            .count()
            > 1
    {
        return None;
    }

    // A paragraph-relative Picture starts at its control's raw UTF-16 stream
    // position, not necessarily at the first visible character. Lay out a
    // clean, full-width host first so the anchor row has no stored-LineSeg
    // dependency.
    let mut anchor_input = host.clone();
    anchor_input.line_segs.clear();
    let mut anchor_frame = host_box.frame(0);
    let anchor_rows = layout_paragraph_in_frame(&anchor_input, &mut anchor_frame, styles, dpi)?;
    let raw_positions = host.control_utf16_positions();
    let paper = crate::renderer::float_placement::PaperOrigin {
        body_left: px_to_hwpunit(paper_origin_px.0, dpi),
        body_top: px_to_hwpunit(paper_origin_px.1, dpi),
        // 밴드는 host 문단에서 시작한다 — 그 문단의 저장 절대 위치가 로컬 원점이다.
        band_abs_top: host
            .line_segs
            .iter()
            .find(|seg| seg.tag & 0x8000_0000 == 0)
            .map(|seg| seg.vertical_pos)
            .unwrap_or(0),
    };
    let mut exclusions = Vec::with_capacity(band_objects.len());
    for (control_index, control) in band_objects {
        let raw_start = raw_positions.get(control_index).copied()?;
        let anchor_top = anchor_rows
            .iter()
            .rfind(|row| row.text_start <= raw_start)
            .map(|row| row.vertical_pos)?;
        let exclusion = match control {
            Control::Picture(picture) => {
                crate::renderer::float_placement::resolve_picture_exclusion(
                    picture,
                    column_horizontal.clone(),
                    host_paragraph_horizontal.clone(),
                    anchor_top,
                    paper,
                )
            }
            Control::Shape(shape) => crate::renderer::float_placement::resolve_shape_exclusion(
                shape.common(),
                column_horizontal.clone(),
                host_paragraph_horizontal.clone(),
                anchor_top,
                paper,
            ),
            _ => None,
        }?;
        exclusions.push(exclusion);
    }
    let exclusion_end = exclusions
        .iter()
        .map(|exclusion| exclusion.vertical.end)
        .max()?;
    let mut frame = host_box.frame_with(0, exclusions);
    let mut line_segs = Vec::new();
    let mut space_metrics = Vec::new();
    let mut preserved_stored = Vec::new();

    for (paragraph_index, paragraph) in paragraphs.iter().enumerate().skip(host_index) {
        if frame.top >= exclusion_end {
            break;
        }

        let paragraph_style = styles.para_styles.get(paragraph.para_shape_id as usize);
        // [#8399] host 앞의 나눔(구역 첫 문단의 구역 나눔 등)은 밴드가 시작하기 전의 경계다.
        // 밴드 안에서 새 단·쪽을 여는 것은 뒤 문단의 나눔뿐이다.
        let successor = paragraph_index != host_index;
        // [hwpx-cowork] host 의 문단 위 간격은 받는다 — 문단 기준 개체의 세로 원점은 간격 **전** 문단 위이고
        // , host 줄만 그 간격 아래에서 시작한다. 한/글 2022 재저장 줄(조판 회귀 regression-20261104
        // W cell pic SQUARE straddle textPrev, 위 간격 830·그림 오프셋 2000): host 위 49500, host 줄 50330,
        // 뒤 문단 71500 = 49500+2000+20000. 뒤 문단의 간격·host 의 아래 간격은 종전대로 사양한다.
        let host_spacing_before_hu = if successor
            || frame.top != 0
            || !crate::renderer::para_has_no_stored_line_segs(paragraph)
        {
            0
        } else {
            paragraph_style
                .map(|style| style.spacing_before)
                .filter(|before| *before > f64::EPSILON)
                .map_or(0, |before| px_to_hwpunit(before, dpi))
        };
        if (successor && paragraph.column_type != ColumnBreakType::None)
            || paragraph_style.is_some_and(|style| {
                (style.spacing_before.abs() > f64::EPSILON && host_spacing_before_hu == 0)
                    || style.spacing_after.abs() > f64::EPSILON
                    || (successor && style.page_break_before)
            })
            || box_for(paragraph)?.effective() != host_horizontal
            || (successor && paragraph.controls.iter().any(control_owns_body_band))
        {
            return None;
        }

        let mut input = paragraph.clone();
        // A picture-band projection is freshly computed implementation state,
        // even when the source paragraph had authentic cached rows. Clearing
        // the cache prevents row-local flags from leaking and keeps vpos ladder
        // repair from treating the fresh zero-origin row as a saved reset.
        let first_row = frame.row_count();
        let preserved = if admit_stored && !crate::renderer::para_has_no_stored_line_segs(paragraph)
        {
            resolve_stored_line_segs_in_frame(
                paragraph,
                &mut frame,
                styles,
                dpi,
                false,
                StoredRowMissPolicy::Reflow,
                paragraph.stored_text_partition_is_dirty(),
                &[],
                true,
            )? == StoredRowResolution::Stored
        } else {
            input.line_segs.clear();
            false
        };
        // [hwpx-cowork] 글자가 하나도 없는 host 의 줄은 개체 옆에 자리가 없어도 개체 아래로 밀리지 않는다 —
        // 한/글은 그 줄을 host 위치(폭 0)에 두고 뒤 문단만 띠 아래로 보낸다. 한/글 2022 재저장 줄(조판 회귀
        // regression-20261104 W pic SQUARE top empty host): 칸 host 줄 vpos 0·horzsize 0, 뒤 문단 20566(그림 띠 끝),
        // 본문 빈 host 뒤 문단 = 앵커 + 띠(24526). 공백 host(공백도 글)는 글 host 처럼 띠 아래로 간다(28486).
        if !preserved && host_spacing_before_hu > 0 {
            frame.top = frame.top.saturating_add(host_spacing_before_hu);
        }
        let empty_host_row = !preserved && paragraph_index == host_index && paragraph.text.is_empty();
        let (paragraph_lines, paragraph_spaces) = if preserved {
            (paragraph.line_segs.clone(), frame.project_space_metrics_since(first_row))
        } else if empty_host_row {
            let mut open = host_box.frame(frame.top);
            layout_paragraph_in_frame(&input, &mut open, styles, dpi)?;
            frame.top = frame.top.max(open.top);
            (open.project_line_segs_since(0), open.project_space_metrics_since(0))
        } else {
            layout_paragraph_in_frame(&input, &mut frame, styles, dpi)?;
            (
                frame.project_line_segs_since(first_row),
                frame.project_space_metrics_since(first_row),
            )
        };
        space_metrics.push(paragraph_spaces);
        line_segs.push(paragraph_lines);
        preserved_stored.push(preserved);
    }

    // 구역의 마지막 문단에서 끝난 밴드는 더 깎을 줄이 없다 — 남은 배제 높이는 흐름에 영향이
    // 없다(#8399: 한/글도 마지막 문단만 깎고 끝낸다). 다만 글이 있는 줄을 하나도 깎지 않았으면 밴드가
    // 흐름을 바꾸지 않는다 — 그 문단들의 줄은 평범한 소유자(빈 그림 문단은 #1151)가 낸다.
    let band_closed = frame.top >= exclusion_end
        || (host_index + line_segs.len() == paragraphs.len()
            && paragraphs[host_index..]
                .iter()
                .zip(&line_segs)
                .any(|(paragraph, rows)| {
                    paragraph.text.chars().any(|ch| !ch.is_whitespace())
                        && rows.iter().any(|row| {
                            row_is_carved_from_box(
                                row.column_start,
                                row.segment_width,
                                &host_horizontal,
                            )
                        })
                }));
    (!line_segs.is_empty() && band_closed).then_some(PictureBandLayout {
        paragraph_range: host_index..host_index + line_segs.len(),
        line_segs,
        space_metrics,
        preserved_stored,
    })
}
