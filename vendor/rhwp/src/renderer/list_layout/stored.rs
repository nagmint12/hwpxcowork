//! [hwpx-cowork] 2026-12-23 문단의 저장 줄 가운데 한/글이 받는 것. 칸이 쓰고, 본문도 같은 함수를 쓴다(한/글은 두 목록을 같은 방식으로 짓는다).
//!
//! 여기서는 지금 자리를 몰라도 정해지는 것만 거른다. 조각 수·가로 자리의 대조는 줄을 도는 고리가 [`same_spans`] 로 한다. 줄 높이·기준선·간격·
//! 글자 경계는 틀려도 저장값 그대로다 — 0·음수, 되풀이·뒤바뀐 시작 글자, 0 이 아닌 첫 줄까지(한/글 2022 실측 `stored7`: 본문과 칸이 같다).
//! '이상하면 버림'을 더하면 한/글과 달라진다.
use super::facts::{grid_rule, paragraph_end, style_of};
use super::*;
use crate::model::paragraph::{LineSeg, Paragraph};
use crate::model::style::HeadType;
use crate::renderer::composer::build_line::{head_forbidden, tail_forbidden};
use crate::renderer::style_resolver::ResolvedStyleSet;
use crate::renderer::typeset::paragraph::grid::{line_cell, LineGridLine};

/// 저장 줄을 문서째 버리지 않는가: 변경 추적 설정(`trackchageConfig flags`)의 비트 3(값 8)이 꺼진 문서는 한/글이 모든 줄을 새로 짓는다
/// (한/글 2022 실측: 같은 시험지에서 값만 바꿔 0·1·4·16·32·48 은 새로 지음, 8·9·10·12·56·60·원소 없음은 틀린 저장 줄 그대로).
pub(crate) fn keeps_stored_lines(info: &crate::model::document::DocInfo) -> bool {
    info.track_change_flags() & 8 != 0
}

/// 깎아 본 조각(왼쪽, 폭)이 저장 줄의 조각과 같은가. 허용치는 없다(1HU 만 달라도 그 줄부터 새로 짓는다).
pub(crate) fn same_spans(carved: &[(Hu, Hu)], line: &[Span]) -> bool {
    carved.len() == line.len() && carved.iter().zip(line).all(|(a, b)| *a == (b.x, b.w))
}

/// 글을 고친 문단의 `Paragraph::file_rows` 를 한/글이 새로 짓기 시작하는 줄까지 더 줄인다(598B60 의 뒷부분). 편집이 적은 값은 고친 줄의 앞 줄
/// 까지인데, 그 줄이 세 글자 자리 이하이고 첫 글자가 줄 꼬리에 못 오거나 둘째 글자가 줄 머리에 못 오면 앞 줄에 붙을 수 있어 한 줄씩 더 앞에서
/// 시작한다(한/글 2022 실측 `v7_short`, 본문·칸 20번). 줄을 새로 짓기 **전에** 부른다.
pub(crate) fn settle_file_rows(p: &mut Paragraph, styles: &ResolvedStyleSet) {
    let Some(mut rows) = p.file_rows.filter(|&rows| rows > 0) else {
        return;
    };
    let starts: Vec<u32> = p.physical_rows().map(|row| p.line_seg_text_start(row.start)).collect();
    let char_at = |raw: u32| {
        let at = p.char_offsets.binary_search(&raw).ok()?;
        p.text.chars().nth(at).map(u32::from)
    };
    while let Some(&start) = starts.get(rows as usize).filter(|_| rows > 0) {
        let end = starts.get(rows as usize + 1).copied().unwrap_or(p.char_count);
        let joins = char_at(start).is_some_and(|code| tail_forbidden(styles, code))
            || char_at(start + 1).is_some_and(|code| head_forbidden(styles, code));
        // 뒤바뀐 시작 글자는 뺄셈이 넘쳐 '세 글자 넘음'이 된다.
        if end.wrapping_sub(start) > 3 || !joins {
            break;
        }
        rows -= 1;
    }
    p.file_rows = Some(rows);
}

/// 원시 자리가 글자나 부호(8유닛)의 첫 자리인가.
fn on_boundary(p: &Paragraph, at: u32) -> bool {
    let next = p.char_offsets.partition_point(|&offset| offset <= at);
    let Some(prev) = next.checked_sub(1) else {
        return at % 8 == 0;
    };
    let offset = p.char_offsets[prev];
    if offset == at {
        return true;
    }
    let Some(ch) = p.text.chars().nth(prev) else {
        return false;
    };
    let end = offset + Paragraph::char_stream_len(ch);
    at >= end && (at - end) % 8 == 0
}

/// 앞의 `count` 조각 가운데 시작 글자가 문단 길이(끝 표지까지)를 넘거나 8자리 부호의 한가운데인 것이 있는가. 하나라도 있으면 한/글은 문단의 저장 줄을
/// 모두 버린다(본문과 칸이 같다).
pub(crate) fn broken_starts(p: &Paragraph, count: usize) -> bool {
    (0..count).any(|i| {
        let start = p.line_seg_text_start(i);
        start > p.char_count.max(1) || (start < paragraph_end(p) && !on_boundary(p, start))
    })
}

/// 문단째 버리는가. `segs` = 이 문단의 줄 조각 가운데 파일에서 온 앞부분.
fn drops_all(cx: &ListCx<'_>, p: &Paragraph, segs: &[LineSeg]) -> bool {
    // 번호·개요 머리 문단은 열 때 번호를 매기면서 줄을 버린다. 글머리표는 받는다.
    let numbered = style_of(p, cx.styles)
        .is_some_and(|style| matches!(style.head_type, HeadType::Number | HeadType::Outline));
    !cx.stored_lines
        || numbered
        || p.stored_text_partition_is_dirty()
        || p.cell_format_vpos_dirty
        || !segs.iter().any(LineSeg::is_first_segment)
        || segs.iter().any(|seg| seg.is_built())
        || broken_starts(p, segs.len())
}

/// 받아들일 수 있는 저장 줄을 물리 줄마다 하나로, 문단 첫 줄부터. `inline` = 글자처럼 개체의 원시 자리들 — 그 개체가 든 줄부터 문단 끝까지는 열
/// 때 다시 짓는다(한/글 `q24`). `list_axis` 로 글자 축을 맞춘 문단을 준다.
pub(crate) fn stored_rows(
    cx: &ListCx<'_>,
    para: u32,
    p: &Paragraph,
    inline: impl Iterator<Item = u32> + Clone,
) -> Vec<Line> {
    // 편집 뒤에는 앞의 몇 줄만 파일에서 온 것이다. 나머지는 엔진의 옛 채움이 지은 줄(또는 낡은 줄)이라 저장 줄로 읽지 않는다.
    let all = &p.line_segs;
    let segs = &all[..p.file_segment_count()];
    if drops_all(cx, p, segs) {
        return Vec::new();
    }
    let (rule, end) = (grid_rule(cx, p), paragraph_end(p));
    let start = |i: usize| p.line_seg_text_start(i);
    // 번호가 새로 매겨진 부호가 든 줄의 앞 줄부터 버린다.
    let stale = p.file_lines.as_ref().and_then(|file| file.stale_at);
    let (mut out, mut at) = (Vec::<Line>::new(), 0);
    while at < segs.len() {
        // '빈 조각이면서 줄 첫 조각'으로 적힌 줄은 지금 조각이 하나면 한/글도 다시 짓는다.
        if segs[at].is_empty_segment() {
            break;
        }
        // 줄은 '마지막 조각' 표지에서 끝난다. '첫 조각' 표지가 한 줄에만 빠진 것은 상관없다.
        let count = segs[at..]
            .iter()
            .position(LineSeg::is_last_segment)
            .map_or(segs.len() - at, |last| last + 1);
        let (from, last) = (start(at), at + count == all.len());
        let to = if last { end } else { start(at + count) };
        if inline.clone().any(|mark| (from..to).contains(&mark) || (last && mark >= from)) {
            break;
        }
        if stale.is_some_and(|mark| (from..to).contains(&mark)) {
            out.pop();
            break;
        }
        let seg = &segs[at];
        let (body, pitch, top_extra) = match style_of(p, cx.styles).filter(|_| !rule.is_inert()) {
            Some(style) => {
                let line = LineGridLine::of_style(
                    seg.text_height,
                    seg.line_spacing,
                    seg.baseline_distance,
                    style,
                    cx.dpi,
                );
                let cell = line_cell(rule, line);
                (cell.body, cell.pitch, cell.top_extra)
            }
            None => (
                seg.text_height,
                seg.text_height.saturating_add(seg.line_spacing),
                0,
            ),
        };
        out.push(Line {
            para,
            line: out.len() as u32,
            first_seg: 0,
            utf16: from,
            end: to,
            y: 0,
            box_h: seg.line_height,
            text_h: seg.text_height,
            baseline: seg.baseline_distance,
            spacing: seg.line_spacing,
            body,
            pitch,
            top_extra,
            spans: (at..at + count)
                .map(|i| Span {
                    utf16: start(i),
                    x: segs[i].column_start,
                    w: segs[i].segment_width,
                    tag: segs[i].tag,
                })
                .collect(),
            last,
        });
        at += count;
    }
    out
}
