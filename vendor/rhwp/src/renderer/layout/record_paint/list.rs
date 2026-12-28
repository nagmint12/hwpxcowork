//! 칸·캡션 안 글줄 — 기록의 문단 몫마다 줄 그리기(`layout_composed_paragraph_in_frame`)를 한 번 부른다.
//!
//! 글은 줄을 끊은 그 축(**목록 축**, `list_axis` 의 사본 — 안내 글과 상호 참조의 번호가 글자로 들어 있다)으로 구성해 글꼴 고르기와 폭이 조판과 같게
//! 한다. 그런 다음 끼운 글을 '글자 수 0 인 조각'으로 바꿔 **모델 문단·모델 글자 번호**로 그린다. 쪽 나무로 나가는 글자 번호는 늘 모델의 것이라
//! 캐럿·선택·필드 범위가 그대로 맞는다.
use super::super::*;
use super::floats::{occupy_seats, Floats};
use super::objects::{seats, Seat};
use super::{note, PieceAt, PieceHost};
use crate::model::control::Control;
use crate::model::paragraph::{LineSeg, MarkerHead, NumberingMarker, Paragraph};
use crate::model::shape::Caption;
use crate::model::table::Table;
use crate::renderer::composer::{
    compose_paragraph_in_context, project_caption_auto_numbers, ComposedTextRun,
};
use crate::renderer::list_layout::{
    axis_inserts, cell_padding, column_width, list_axis, model_control, to_model, AxisInsert, Hu, LineRec, ListHost,
    ListKind, ListPiece, NestedTable, ObjectRec, ParaRec,
};
use crate::renderer::style_resolver::detect_lang_category;
use std::collections::HashMap;

/// 줄 그리기가 지금 그리는 문단 몫에 대해 기록에서 더 알아야 하는 것. 줄 그리기의 세 자리가 읽는다.
#[derive(Debug)]
pub(crate) struct RecordLines {
    /// 이 상태가 듣는 문단. 줄 안 개체의 글(캡션 등)을 그리느라 줄 그리기가 다시 불려도 그 문단에는 듣지 않는다.
    owner: CellContext,
    /// 구성의 앞에 더한 머리 줄 수와, 기록 첫 줄이 문단의 몇째 가로 조각인가.
    head: usize,
    first_seg: usize,
    /// 지금 그리는 구성 줄.
    line: usize,
    fields: Vec<GuideField>,
    /// 문단의 세로 정렬(0 = 글꼴 기준)과, 이 몫의 줄마다 줄 위끝에서 정렬점까지의 거리(px).
    align: u8,
    points: Vec<f64>,
    /// [hwpx-cowork] 2026-12-24 글자처럼 개체가 든 줄과 줄 그리기가 띄울 폭. 캡션은 비어 있다 — 캡션의 그림·수식은 줄 그리기가 그린다.
    seats: Vec<Seat>,
}
impl RecordLines {
    pub(super) fn seats(&self, ctx: Option<&CellContext>) -> &[Seat] {
        if Some(&self.owner) == ctx { &self.seats } else { &[] }
    }
}
/// 목록 축에 글을 끼운 필드.
#[derive(Debug)]
pub(in crate::renderer::layout) struct GuideField {
    control: usize,
    guide: bool,
    /// 필드 시작 부호가 놓인 구성 줄 — 폭 0 캐럿 마디는 여기에만 둔다.
    begins: usize,
    /// 끼운 글이 든 줄마다 (구성 줄, 그 줄에 앞서 놓이는 글자 수, 글자 수).
    pieces: Vec<(usize, usize, usize)>,
}
/// 지금 그리는 줄에서 한 필드가 갖는 것.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct FieldInLine {
    /// 필드 시작 부호가 이 줄에 있는가.
    pub begins: bool,
    /// 이 줄에 든 안내 글 — 줄의 글 마디를 차례로 이었을 때의 글자 자리.
    pub guide: Option<(usize, usize)>,
}

/// 그릴 문단 목록 하나 — 칸 조각의 내용이나 캡션.
pub(super) struct PaintList<'a> {
    pub paragraphs: &'a [Paragraph],
    pub list: &'a ListPiece,
    /// 내용 왼쪽 위(쪽 px, 세로 정렬까지 끝난 값).
    pub content: (f64, f64),
    /// 줄을 채운 단 폭. 줄 안 탭의 기준 폭도 이것이다.
    pub column: Hu,
    /// 칸의 '한 줄로 입력'(SQUEEZE·KEEP).
    pub squeeze: bool,
    /// 이 목록의 칸 번호(캡션은 `CAPTION_CELL`)와 글자 방향.
    pub cell: usize,
    pub text_direction: u8,
    /// 캡션이면 줄마다 적을 주인 표.
    pub owner: Option<CaptionOwner>,
    /// 문단 테두리·배경이 잘리는 아래끝(쪽 px). 칸은 칸 마디가 스스로 자르므로 없다.
    pub floor: Option<f64>,
    /// 문단 번호의 계수기에 드는 목록인가(적혀 있지 않은 번호를 그리면서 센다). 캡션과 글상자의 문단은 들지 않는다.
    pub counts: bool,
}
/// 캡션을 칸 경로로 부르는 번호(편집기·질의와 함께 쓰는 약속).
pub(super) const CAPTION_CELL: usize = crate::document_core::TABLE_CAPTION_CELL_SENTINEL;

/// 개체를 그릴 문단 — 목록 안 차례, 줄에 적는 문단 번호, 칸 경로.
#[derive(Clone, Copy)]
pub(super) struct PaintPart<'a> {
    pub para: u32,
    pub para_index: usize,
    pub ctx: &'a CellContext,
}

/// 그릴 준비가 된 문단 몫.
pub(super) struct PaintPara {
    pub composed: ComposedParagraph,
    /// 모델 문단의 사본 — 줄만 기록의 것이고 글자 자리는 모델 축이다.
    pub para: Paragraph,
    /// 그릴 구성 줄.
    pub lines: std::ops::Range<usize>,
    pub head: usize,
    fields: Vec<GuideField>,
    pub seats: Vec<Seat>,
}

/// 문단 안 글자 자리마다의 원시 자리. 자리표가 없는 문단은 글자 폭으로 센다.
fn raw_at(p: &Paragraph) -> Vec<u32> {
    if p.char_offsets.len() == p.text.chars().count() {
        return p.char_offsets.clone();
    }
    let mut at = 0;
    p.text
        .chars()
        .map(|ch| {
            let raw = at;
            at += Paragraph::char_stream_len(ch);
            raw
        })
        .collect()
}

/// 기록의 줄 → 문단 전체의 줄 배열과 그 가운데 기록 줄의 자리. 앞 조각이 그린 글과 뒤 조각이 그릴 글에도 줄을 하나 이상 둔다 — 글자 번호·끝 줄 맞춤·
/// 문단 끝 표시가 문단 전체를 기준으로 정해진다. 구성은 강제 줄바꿈마다 줄을 나누므로 그 자리마다 하나씩 두어야 줄 번호가 맞는다.
fn line_segs(own: &Paragraph, rec: &ParaRec, lines: &[LineRec]) -> (Vec<LineSeg>, usize) {
    let Some(first) = lines.first() else {
        return (Vec::new(), 0);
    };
    let real = |line: &LineRec| LineSeg {
        text_start: line.utf16,
        vertical_pos: line.y,
        line_height: line.box_h,
        text_height: line.text_h,
        baseline_distance: line.baseline,
        line_spacing: line.spacing,
        column_start: line.x,
        segment_width: line.w,
        tag: line.tag,
    };
    // 그리지 않는 줄. 저장 줄인지 새로 지은 줄인지의 표지만 기록 줄과 같게 둔다.
    let filler = |line: &LineRec, text_start: u32| LineSeg {
        text_start,
        tag: LineSeg::TAG_SINGLE_SEGMENT_LINE | (line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY),
        ..real(line)
    };
    let raw = raw_at(own);
    let breaks: Vec<u32> =
        own.text.chars().zip(&raw).filter(|(ch, _)| *ch == '\n').map(|(_, at)| at + 1).collect();
    let mut segs = Vec::with_capacity(lines.len() + 2);
    if rec.first_seg > 0 || first.utf16 > 0 {
        segs.push(filler(first, 0));
        segs.extend(breaks.iter().filter(|at| **at < first.utf16).map(|at| filler(first, *at)));
    }
    let head = segs.len();
    segs.extend(lines.iter().map(real));
    // 이어지는지는 끝 글자로 알 수 없다 — 줄바꿈으로 끝나는 문단의 빈 끝 줄만 넘어가면 두 몫의 끝이 같다.
    if let Some(last) = lines.last().filter(|_| rec.more) {
        segs.push(filler(last, rec.end));
        segs.extend(breaks.iter().filter(|at| **at > rec.end).map(|at| filler(last, *at)));
    }
    (segs, head)
}

/// 문단 몫 하나를 구성한다. `objects` = 이 목록의 개체(글자처럼 표의 폭을 읽는다). `None` = 그릴 줄이 없다.
pub(super) fn compose_piece(
    model: &Paragraph,
    rec: &ParaRec,
    lines: &[LineRec],
    objects: &[ObjectRec],
    styles: &ResolvedStyleSet,
    before: impl FnOnce(&Paragraph, &mut ComposedParagraph),
) -> Option<PaintPara> {
    if lines.is_empty() {
        return None;
    }
    let inserts = axis_inserts(model);
    let mut own = list_axis(model).unwrap_or_else(|| model.clone());
    let (segs, head) = line_segs(&own, rec, lines);
    let count = segs.len();
    let seats = seats(&own, rec.para, &segs, objects, &inserts);
    // 줄과 함께 축 보정값·파일 줄 사본도 지운다(남기면 줄 시작이 두 번 올라간다).
    own.replace_line_segs(segs);
    let tables = shell_inline_tables(&mut own, rec.para, objects);
    let mut composed = compose_paragraph_in_context(&own, styles);
    seat_shells(&mut composed, &mut own, &tables);
    if composed.lines.len() != count {
        note("line_split");
    }
    project_caption_auto_numbers(&mut composed, &own);
    before(&own, &mut composed);
    note_overlaps(&composed, &own, styles);
    composed.line_top_extra = vec![0; head];
    composed.line_top_extra.extend(lines.iter().map(|line| line.top_extra));
    composed.line_top_extra.resize(composed.lines.len().max(count), 0);
    let lines = head..(head + lines.len()).min(composed.lines.len());
    if inserts.is_empty() {
        return Some(PaintPara { composed, para: own, lines, head, fields: Vec::new(), seats });
    }
    let fields = to_model_axis(&mut composed, &inserts, &own);
    let mut para = model.clone();
    for (control, _) in &tables {
        if let Some(at) = to_model_control(&inserts, *control) {
            para.controls[at] = own.controls[*control].clone();
        }
    }
    let mut segs = std::mem::take(&mut own.line_segs);
    for seg in &mut segs {
        seg.text_start = to_model(&inserts, seg.text_start).0;
    }
    para.replace_line_segs(segs);
    Some(PaintPara { composed, para, lines, head, fields, seats })
}

/// 목록 축으로 짠 구성을 모델 축으로 되돌린다: 끼운 글은 글자 수 0 인 조각(`inserted_control_text`)이 되고, 줄·개체·각주의 글자 번호와 부호 차례는
/// 모델의 것이 된다.
pub(in crate::renderer::layout) fn to_model_axis(composed: &mut ComposedParagraph, inserts: &[AxisInsert], own: &Paragraph) -> Vec<GuideField> {
    let raw = raw_at(own);
    // 끼운 글마다 목록 축의 글자 범위와 시작 원시 자리.
    let mut before = 0;
    let spans: Vec<(std::ops::Range<usize>, u32, &AxisInsert)> = inserts
        .iter()
        .map(|insert| {
            let at = insert.raw + before;
            before += insert.units;
            let start = raw.partition_point(|raw| *raw < at);
            (start..start + insert.chars as usize, at, insert)
        })
        .collect();
    let mut fields: Vec<GuideField> = spans
        .iter()
        .filter(|(span, ..)| !span.is_empty())
        .map(|(_, at, insert)| {
            // 필드 시작 부호는 끼운 글 바로 앞 8유닛이다. 문단이 끝난 뒤 남은 빈 조각은 글을 품지 않는다.
            let mark = at.saturating_sub(crate::model::control::CTRL_CHAR_CODE_UNITS);
            let holds = |seg: &LineSeg| seg.text_start <= mark && !seg.is_empty_segment();
            GuideField {
                control: usize::from(insert.control),
                guide: insert.guide,
                begins: own.line_segs.iter().rposition(holds).unwrap_or(0),
                pieces: Vec::new(),
            }
        })
        .collect();
    let spans: Vec<_> = spans.into_iter().map(|(span, ..)| span).filter(|span| !span.is_empty()).collect();
    let model = |char: usize| {
        let dropped: usize = spans.iter().map(|span| char.clamp(span.start, span.end) - span.start).sum();
        char - dropped
    };
    for (index, line) in composed.lines.iter_mut().enumerate() {
        let (mut at, mut emitted) = (line.char_start, 0);
        let mut runs = Vec::with_capacity(line.runs.len());
        for run in line.runs.drain(..) {
            let count = run.text.chars().count();
            // 글자 겹침·덧말처럼 이미 글 밖의 조각은 문단 글자가 아니다.
            if run.inserted_control_text {
                emitted += count;
                runs.push(run);
                continue;
            }
            let end = at + count;
            let mut from = at;
            while from < end {
                let hit = spans.iter().position(|span| span.contains(&from));
                let to = match hit {
                    Some(hit) => spans[hit].end.min(end),
                    None => spans.iter().map(|span| span.start).filter(|start| *start > from).min().unwrap_or(end).min(end),
                };
                let mut part = part_of(&run, from - at, to - at);
                if let Some(hit) = hit {
                    part.inserted_control_text = true;
                    // 한 줄 안에서 언어·글자 모양으로 갈린 조각은 이어 붙여 하나로 적는다.
                    match fields[hit].pieces.last_mut().filter(|(line, start, count)| (*line, start + count) == (index, emitted)) {
                        Some(piece) => piece.2 += to - from,
                        None => fields[hit].pieces.push((index, emitted, to - from)),
                    }
                }
                emitted += to - from;
                runs.push(part);
                from = to;
            }
            at = end;
        }
        line.runs = runs;
        line.char_start = model(line.char_start);
    }
    composed.tac_controls = std::mem::take(&mut composed.tac_controls)
        .into_iter()
        .filter_map(|(at, width, control)| Some((model(at), width, to_model_control(inserts, control)?)))
        .collect();
    composed.footnote_positions = std::mem::take(&mut composed.footnote_positions)
        .into_iter()
        .filter_map(|(at, number, control)| Some((model(at), number, to_model_control(inserts, control)?)))
        .collect();
    composed.inline_controls.retain_mut(|inline| match to_model_control(inserts, inline.control_index) {
        Some(control) => {
            inline.control_index = control;
            true
        }
        None => {
            note("objects");
            false
        }
    });
    fields
}
pub(super) fn to_model_control(inserts: &[AxisInsert], control: usize) -> Option<usize> {
    model_control(inserts, u16::try_from(control).ok()?).map(usize::from)
}

/// 글 조각의 `[from, to)` 글자.
fn part_of(run: &ComposedTextRun, from: usize, to: usize) -> ComposedTextRun {
    if from == 0 && to == run.text.chars().count() {
        return run.clone();
    }
    ComposedTextRun {
        text: run.text.chars().skip(from).take(to - from).collect(),
        display_text: run.display_for_model_range(from, to),
        ..run.clone()
    }
}

/// 조판과 폭이 다르게 놓이는 글자 겹침을 센다. 조판은 바탕 글자와 겹친 글자 하나하나 가운데 가장 넓은 폭을 주고 자간을 붙이지 않는다(한/글 2022
/// 실측 `q61`·`q63`·`q64`, `composer/line_list.rs overlap_width`). 그리기의 폭은 바탕 글자 하나 + 자간이고 본문도 같은 함수를 쓰므로 여기서 못 바꾼다.
fn note_overlaps(composed: &ComposedParagraph, own: &Paragraph, styles: &ResolvedStyleSet) {
    let mut overlaps = own.controls.iter().filter(|c| matches!(c, Control::CharOverlap(_) | Control::Ruby(_)));
    let runs = composed.lines.iter().flat_map(|line| &line.runs);
    for run in runs.filter(|run| run.inserted_control_text) {
        let Some(info) = &run.char_overlap else { continue };
        let Some(Control::CharOverlap(overlap)) = overlaps.next() else { continue };
        let drawn = info.composition.as_ref().map(|composition| composition.advance_px());
        if drawn.is_none_or(|drawn| (drawn - overlap_width(overlap, styles, run.char_style_id)).abs() > 0.05) {
            note("overlap_width");
        }
    }
}
fn overlap_width(overlap: &crate::model::control::CharOverlap, styles: &ResolvedStyleSet, host: u32) -> f64 {
    use crate::model::control::CharOverlap;
    let base =
        CharOverlap::border_glyph(overlap.border_type).or_else(|| (overlap.expansion == 0).then_some('\u{3000}'));
    if base.is_none() && matches!(overlap.chars.first(), Some('\u{2FF0}'..='\u{2FFF}')) {
        return 0.0;
    }
    let inner = overlap.chars.iter().copied().take_while(|ch| *ch != ' ').filter(|ch| !ch.is_control());
    base.into_iter().chain(inner).fold(0.0, |widest: f64, ch| {
        let mut style = resolved_to_text_style(styles, host, detect_lang_category(ch));
        style.letter_spacing = 0.0;
        if let Some(latin) = style.ascii_punct_latin.as_mut() {
            latin.letter_spacing = 0.0;
        }
        widest.max(estimate_text_width_unrounded(ch.encode_utf8(&mut [0; 4]), &style))
    })
}

/// 번호 꼴에 남은 `^` 는 그리지 않는다 — 조판이 빼고 잰다(`composer/line_list.rs marker`).
fn drop_carets(text: &mut Option<(String, MarkerHead)>, para: &mut Paragraph, bullet: bool) {
    if bullet {
        return;
    }
    if let Some((text, _)) = text.as_mut().filter(|(text, _)| text.contains('^')) {
        *text = text.replace('^', "");
    }
    if let NumberingMarker::Text(text, _) = &mut para.numbering_marker {
        if text.contains('^') {
            *text = text.replace('^', "");
        }
    }
}

struct RecordLinesScope<'a>(&'a LayoutEngine, Option<RecordLines>);
impl Drop for RecordLinesScope<'_> {
    fn drop(&mut self) {
        *self.0.record_cell.borrow_mut() = self.1.take();
    }
}

impl LayoutEngine {
    // ── 줄 그리기가 읽는 것 ───────────────────────────────────────
    /// 지금 이 문단을 기록으로 그리는가.
    pub(in crate::renderer::layout) fn record_lines_on(&self, ctx: Option<&CellContext>) -> bool {
        self.record_cell.borrow().as_ref().is_some_and(|lines| Some(&lines.owner) == ctx)
    }

    /// [hwpx-cowork] 2026-12-26 번호뿐인 줄에 앞 캐럿 자리를 적는가 — 칸 각주를 켠 문서만이다. 번호를 줄마다 가르는 자는 기록이 있든 없든 하나다(`NoteLineSlots`).
    pub(in crate::renderer::layout) fn record_notes_on(&self, ctx: Option<&CellContext>) -> bool {
        self.record_lines_on(ctx)
    }

    /// [hwpx-cowork] 2026-12-24 글자 배경·글자 테두리 상자의 위끝(줄 위끝에서의 px). 상자는 글자 크기만 한 네모이고, 글꼴 기준 문단이면 기준선에서 위로
    /// 0.85, 위·가운데·아래 정렬 문단이면 상자의 위·가운데·아래가 정렬점에 온다. 글은 따로 제 글꼴의 위·아래 몫으로 놓여 상자 안에서 조금 내려가거나
    /// 올라간다(한/글 2022 그림: 16pt 와 섞인 7pt·10pt 의 테두리). 기록으로 그리는 중이 아니면 `None`.
    pub(in crate::renderer::layout) fn record_char_box_top(&self, ctx: Option<&CellContext>, baseline: f64, size: f64) -> Option<f64> {
        let state = self.record_cell.borrow();
        let lines = state.as_ref().filter(|lines| Some(&lines.owner) == ctx)?;
        let point = lines.line.checked_sub(lines.head).and_then(|line| lines.points.get(line)).copied();
        Some(match (lines.align, point) {
            (1, Some(point)) => point,
            (2, Some(point)) => point - size / 2.0,
            (3, Some(point)) => point - size,
            _ => baseline - 0.85 * size,
        })
    }

    /// 구성 줄 번호 → 문단의 가로 조각 번호(나뉜 문단에서도 이어진다). 기록으로 그리는 중이 아니면 받은 값 그대로다. 이 줄을 '지금 그리는 줄'로
    /// 적어 두므로 줄마다 한 번 부른다.
    pub(in crate::renderer::layout) fn record_line_index(&self, ctx: Option<&CellContext>, line: usize) -> usize {
        match self.record_cell.borrow_mut().as_mut().filter(|lines| Some(&lines.owner) == ctx) {
            Some(lines) => {
                lines.line = line;
                (line + lines.first_seg).saturating_sub(lines.head)
            }
            None => line,
        }
    }

    /// 지금 그리는 줄에서 빈 필드 `control` 이 갖는 것. 기록이 끼운 글이 없는 필드면(또는 기록으로 그리는 중이 아니면) `None`.
    pub(in crate::renderer::layout) fn record_field(&self, ctx: Option<&CellContext>, control: usize) -> Option<FieldInLine> {
        let state = self.record_cell.borrow();
        let lines = state.as_ref().filter(|lines| Some(&lines.owner) == ctx)?;
        let field = lines.fields.iter().find(|field| field.control == control)?;
        let piece = field.pieces.iter().find(|(line, ..)| *line == lines.line);
        Some(FieldInLine {
            begins: field.begins == lines.line,
            guide: piece.filter(|_| field.guide).map(|(_, at, count)| (*at, *count)),
        })
    }

    // ── 문단 목록 ─────────────────────────────────────────────────
    /// 칸 조각의 글줄. `content` = 내용 왼쪽 위(쪽 px, 세로 정렬까지 끝난 값), `width` = 칸 상자의 폭.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn paint_cell_list(
        &self,
        tree: &mut PageLayoutContext,
        node: &mut RenderNode,
        table: &Table,
        cell_index: usize,
        list: &ListPiece,
        content: (f64, f64),
        width: Hu,
        styles: &ResolvedStyleSet,
        host: &PieceHost<'_>,
    ) {
        let cell = &table.cells[cell_index];
        let pad = cell_padding(cell, table);
        // 줄 안 탭의 기준 폭도 조판과 같은 단 폭(4HU 로 내린 값)이다.
        let column = column_width(&ListHost {
            kind: ListKind::TableCell,
            width: width - Hu::from(pad.left) - Hu::from(pad.right),
            pad_left: Hu::from(pad.left),
            pad_right: Hu::from(pad.right),
            limit: None,
            closed: true,
            may_reject: false,
        });
        let list = PaintList {
            paragraphs: &cell.paragraphs,
            list,
            content,
            column,
            // [hwpx-cowork] 2026-12-25 KEEP 도 SQUEEZE 와 똑같이 줄인다(한/글 2022 쪽 그림: 시험지 `u1_squeeze` 의 두 값이 열한 사례 모두 같다). 전에는 SQUEEZE 만 줄여
            // KEEP 칸의 긴 글이 칸 밖(폭 9,490 자리에 48,728)으로 나가 잘렸다.
            squeeze: cell.line_wrap != 0,
            cell: cell_index,
            text_direction: cell.text_direction,
            owner: None,
            floor: None,
            counts: true,
        };
        self.paint_list(tree, node, &list, styles, host);
    }

    /// 문단 목록의 글줄. `node` 의 자식은 이 목록이 그린 것뿐이어야 한다(문단 배경을 넣을 자리와 각주 번호를 자식에서 찾는다).
    pub(super) fn paint_list(
        &self,
        tree: &mut PageLayoutContext,
        node: &mut RenderNode,
        own: &PaintList<'_>,
        styles: &ResolvedStyleSet,
        host: &PieceHost<'_>,
    ) {
        let PaintList { paragraphs, list, content, column, .. } = *own;
        let px = |hu: Hu| hwpunit_to_px(hu, self.dpi);
        let area = LayoutRect { x: content.0, y: content.1, width: px(column), height: px(list.used) };
        let background = node.children.len();
        // [hwpx-cowork] 2026-12-24 앞 조각의 문단이 앵커인 개체(이어진 안쪽 표, 앞 조각에 못 든 그림)는 이 조각에 그 문단의 줄이 없다 — 글보다 먼저 놓였다.
        let mut floats = Floats::default();
        self.paint_carried(tree, node, own, styles, host, &mut floats);
        let mut done = 0;
        for rec in &list.paras {
            let Some(model) = paragraphs.get(rec.para as usize) else { continue };
            let lines = &list.lines[rec.lines.start as usize..rec.lines.end as usize];
            let Some(first) = lines.first() else { continue };
            let pages = |own: &Paragraph, composed: &mut ComposedParagraph| {
                self.substitute_auto_numbers_in_composed(
                    own,
                    composed,
                    self.current_page_number.get(),
                    self.total_pages.get(),
                );
            };
            let Some(mut made) = compose_piece(model, rec, lines, &list.objects, styles, pages) else { continue };
            made.composed.cell_line_wrap_squeeze = own.squeeze;
            if own.cell == CAPTION_CELL {
                made.seats.clear();
            } else {
                occupy_seats(&mut made, model, rec.para, &list.objects);
            }
            made.keep_recorded_rows(lines);
            note_hidden_guides(model, &made.fields);
            let style = styles.para_styles.get(usize::from(model.para_shape_id));
            // 번호 글은 문단의 첫 몫에서 한 번만 정한다 — 적혀 있지 않은 번호는 계수기를 문서 차례로 한 칸 옮긴다.
            let counted = own.counts || !matches!(model.numbering_marker, NumberingMarker::Unresolved);
            let bullet = style.is_some_and(|s| s.head_type == HeadType::Bullet);
            if rec.first_seg == 0 && (counted || bullet) {
                if let Some(numbered) = self.apply_paragraph_numbering(
                    Some(&made.composed),
                    &made.para,
                    styles,
                    host.outline_numbering_id,
                ) {
                    made.composed = numbered;
                }
            }
            drop_carets(&mut made.composed.numbering_text, &mut made.para, bullet);

            let ctx = self.cell_context(host, own.cell, rec.para as usize, own.text_direction);
            // 문단 테두리의 위끝은 앞 간격까지다(줄의 위끝은 간격 아래).
            let before = if rec.first_seg == 0 { style.map_or(0.0, |s| s.spacing_before) } else { 0.0 };
            let top = (px(first.y) - before).max(px(done.min(first.y)));
            let last = rec.para as usize + 1 == paragraphs.len() && !rec.more;
            let state = RecordLines {
                owner: ctx.clone(),
                head: made.head,
                first_seg: rec.first_seg as usize,
                line: made.lines.start,
                fields: std::mem::take(&mut made.fields),
                align: style.map_or(0, |style| style.vertical_alignment),
                seats: made.seats.clone(),
                points: lines.iter().map(|line| px(line.baseline + line.top_extra)).collect(),
            };
            let from = node.children.len();
            let boxes = self.para_border_ranges.borrow().len();
            // 캡션 줄의 문단 번호는 늘 0 이다 — 몇째 문단인지는 칸 경로와 `caption_owner` 가 말한다(옛 그리기와 같은 약속).
            let para_index = if own.cell == CAPTION_CELL { 0 } else { rec.para as usize };
            {
                let _scope = RecordLinesScope(self, self.record_cell.replace(Some(state)));
                self.layout_composed_paragraph_in_frame(
                    tree,
                    node,
                    &made.composed,
                    styles,
                    &area,
                    content.1 + top,
                    made.lines.start,
                    made.lines.end,
                    host.section,
                    para_index,
                    Some(ctx.clone()),
                    true,
                    last,
                    0.0,
                    None,
                    Some(&made.para),
                    Some(host.bins),
                    None,
                    true,
                    false,
                    Some(ParagraphVerticalSpacing { before: 0.0, after: 0.0 }),
                    Some(content.1),
                );
            }
            // [hwpx-cowork] 2026-12-24 문단 상자는 끝 줄의 줄 간격과 문단 아래 간격까지다. 목록의 끝 문단도 그렇고, 넘친 만큼은 칸·캡션이 자른다(한/글 2022 그림).
            for (at, range) in self.para_border_ranges.borrow_mut()[boxes..].iter_mut().enumerate() {
                range.9 = rec.para as usize;
                if at == 0 && !rec.more {
                    // '문단 여백 무시'인 상자는 글줄에서 끝난다. 다음 문단과 잇는 것은 한/글이 사이를 채우므로 그대로 둔다(한/글 2022 그림 r9 1쪽).
                    let after = style.filter(|s| !s.border_ignore_margin || s.border_connect).map_or(0.0, |s| s.spacing_after);
                    range.4 += after;
                    if let Some(band) = range.10.last_mut() {
                        band.bottom += after;
                    }
                }
            }
            for drawn in &mut node.children[from..] {
                if let Some(style) = style.filter(|style| style.vertical_alignment != 0) {
                    align_runs(drawn, rec, lines, style.vertical_alignment, styles, self.dpi);
                }
                note_overrun(drawn, rec, lines);
                if let (RenderNodeType::TextLine(line), Some(owner)) = (&mut drawn.node_type, own.owner) {
                    line.caption_owner = Some(CaptionOwner { caption_ordinal: rec.para as usize, ..owner });
                }
            }
            done = lines.last().map_or(done, |line| line.y + line.box_h + line.spacing);
            // [hwpx-cowork] 2026-12-26 각주·미주 번호는 줄 그리기가 부호가 든 줄에만 그린다. 조각마다 덧붙이던 것은 번호 없는 조각에도 번호를 하나 더 그렸다
            // (한/글 2022 는 부호가 있는 줄 하나에만 — 시험지 `n01_split` a·b·e).
            if own.cell == CAPTION_CELL {
                self.paint_inline_shapes(tree, node, model, rec.para as usize, &ctx, styles, host);
            } else {
                self.paint_inline_objects(tree, &mut node.children, from, model, rec, &made, own, &ctx, styles, host);
            }
            let part = PaintPart { para: rec.para, para_index, ctx: &ctx };
            self.paint_tables(tree, node, model, own, &part, styles, host, &mut floats);
            self.paint_floats(tree, node, model, own, &part, styles, host, &mut floats);
        }
        if !self.para_border_ranges.borrow().is_empty() {
            // 이웃 문단과 테두리를 잇는지는 이 조각에 없는 문단의 모양까지 본다. 읽는 것은 문단 모양 번호뿐이다.
            let shapes: Vec<_> = paragraphs.iter().map(|p| shape_only(p.para_shape_id)).collect();
            // [hwpx-cowork] 2026-12-24 자르는 자리를 넘는 상자는 아래 변이 보이지 않는다.
            let floor = own.floor.unwrap_or(f64::INFINITY);
            for range in self.para_border_ranges.borrow_mut().iter_mut() {
                range.8 |= range.4 + range.6 > floor + 0.1;
            }
            let area = LayoutRect { height: floor - area.y, ..area };
            // [hwpx-cowork] 2026-12-24 한/글은 문단 차례로 배경과 테두리를 그린다 — 테두리 간격 때문에 겹친 뒤 문단의 배경이 앞 문단의 아래 변을 덮는다
            // (한/글 2022 그림, 사방 간격 400 인 두 문단). 테두리를 잇지 않는 두 문단은 서로 영향이 없으므로 거기서 끊어 차례로 그린다.
            let connects = |para: usize| {
                let shape = paragraphs.get(para).and_then(|p| styles.para_styles.get(usize::from(p.para_shape_id)));
                shape.is_some_and(|style| style.border_connect)
            };
            let mut rest = std::mem::take(&mut *self.para_border_ranges.borrow_mut());
            let mut at = background;
            while !rest.is_empty() {
                let apart = |two: &[_]| two[0] != two[1] && !(connects(two[0]) && connects(two[1]));
                let owners: Vec<usize> = rest.iter().map(|range| range.9).collect();
                let end = owners.windows(2).position(apart).map_or(rest.len(), |last| last + 1);
                let next = rest.split_off(end);
                *self.para_border_ranges.borrow_mut() = std::mem::replace(&mut rest, next);
                let before = node.children.len();
                self.render_para_border_groups(tree, &shapes, node, styles, &area, host.bins, at);
                at += node.children.len() - before;
            }
            self.para_border_ranges.borrow_mut().clear();
        }
        floats.settle(node, background);
    }

    /// 캡션 안 글자처럼 도형. 줄 그리기는 자리만 적는다. 이 문단 몫에 없는 도형은 자리가 적히지 않아 건너뛴다.
    #[allow(clippy::too_many_arguments)]
    fn paint_inline_shapes(
        &self,
        tree: &mut PageLayoutContext,
        node: &mut RenderNode,
        model: &Paragraph,
        para: usize,
        ctx: &CellContext,
        styles: &ResolvedStyleSet,
        host: &PieceHost<'_>,
    ) {
        for (control, shape) in model.controls.iter().enumerate() {
            let Control::Shape(shape) = shape else { continue };
            let common = shape.common();
            if !common.treat_as_char {
                continue;
            }
            let Some((x, y)) = tree.get_inline_shape_position(host.section, 0, control, Some(ctx)) else { continue };
            let size = [common.width, common.height].map(|hu| hwpunit_to_px(hu as i32, self.dpi));
            self.layout_shape_object(
                tree, node, shape, x, y, size[0], size[1], host.section, para, control, styles, host.bins,
                &HashMap::new(), &[], None, false,
            );
        }
    }

    /// 문단 몫에 든 표를 제 기록으로 그린다. 자리도 기록의 값이다 — 글자처럼 표의 가로만 줄 그리기가 껍데기를 놓으며 적은 값을 읽는다(기록에 없다).
    #[allow(clippy::too_many_arguments)]
    pub(super) fn paint_tables(
        &self,
        tree: &mut PageLayoutContext,
        node: &mut RenderNode,
        model: &Paragraph,
        own: &PaintList<'_>,
        at: &PaintPart<'_>,
        styles: &ResolvedStyleSet,
        host: &PieceHost<'_>,
        floats: &mut Floats,
    ) {
        let (px, PaintPart { para_index, ctx, .. }) = (|hu: Hu| hwpunit_to_px(hu, self.dpi), *at);
        for object in own.list.objects.iter().filter(|object| object.key.para == at.para) {
            let Some(made) = &object.table else { continue };
            let inserts = axis_inserts(model);
            // 모델이 싣지 않은 개체의 표는 그릴 것이 모델에 없다.
            let Some(control) = to_model_control(&inserts, usize::from(object.key.control)) else { continue };
            let Some(Control::Table(table)) = model.controls.get(control) else { continue };
            // 기록의 자리와 틀은 차지 상자 기준이다. 줄 그리기가 적은 x 는 칸이면 차지 상자의 왼쪽 끝(`occupy_seats`), 캡션이면 바깥 왼 여백 뒤다.
            let left = if object.inline {
                let Some((x, _)) = tree.get_inline_shape_position(host.section, para_index, control, Some(ctx)) else {
                    note("objects");
                    continue;
                };
                x - if own.cell == CAPTION_CELL { px(Hu::from(table.outer_margin_left)) } else { 0.0 }
            } else {
                own.content.0 + px(object.x)
            };
            let origin = (left + px(made.frame.0), own.content.1 + px(object.y + made.frame.1));
            let first = node.children.len();
            self.paint_inner_table(tree, node, table, made, origin, ctx, (para_index, control), styles, host);
            if !object.inline {
                floats.take(node, first, &table.common);
            }
        }
    }

    /// 목록 문단(`ctx` = 그 문단의 칸 경로)에 든 표 하나와 그 캡션. `at` = 표 마디에 적을 문단 번호와 부호, `origin` = 표 틀 왼쪽 위(쪽 px).
    #[allow(clippy::too_many_arguments)]
    pub(super) fn paint_inner_table(
        &self,
        tree: &mut PageLayoutContext,
        node: &mut RenderNode,
        table: &Table,
        made: &NestedTable,
        origin: (f64, f64),
        ctx: &CellContext,
        at: (usize, usize),
        styles: &ResolvedStyleSet,
        host: &PieceHost<'_>,
    ) {
        let mut path = ctx.clone();
        // [hwpx-cowork] 2026-12-26 글상자에 바로 든 표의 칸은 글상자 문단이 아니다. 그 안쪽부터는 표의 칸을 그리는 것이다.
        let boxed = host.boxed.map(|boxed| super::text_box::Boxed { direct: ctx.in_textbox, ..boxed });
        path.in_textbox = false;
        path.path.push(CellPathEntry { control_index: at.1, cell_index: 0, cell_para_index: 0, text_direction: 0 });
        let inner = PieceHost {
            section: host.section,
            at: Some(at),
            cell_ctx: Some(path),
            styles,
            bins: host.bins,
            outline_numbering_id: host.outline_numbering_id,
            body_top: None,
            decorate: None,
            boxed,
            anchor: host.anchor,
        };
        let place = PieceAt { frame: made.frame, caption: made.caption, list: made.caption_list.as_deref() };
        self.paint_piece_with_caption(tree, node, table, &made.record, &place, origin, &inner);
    }

    pub(super) fn cell_context(&self, host: &PieceHost<'_>, cell: usize, para: usize, text_direction: u8) -> CellContext {
        let entry = |control_index: usize| CellPathEntry {
            control_index,
            cell_index: cell,
            cell_para_index: para,
            text_direction,
        };
        match &host.cell_ctx {
            // 칸 안 표의 경로는 끝 항목이 이 표를 가리킨다. 칸과 문단만 채운다.
            Some(outer) => {
                let mut ctx = outer.clone();
                if let Some(last) = ctx.path.last_mut() {
                    *last = entry(last.control_index);
                }
                // [hwpx-cowork] 2026-12-26 글상자에 바로 든 표의 캡션 줄은 글상자 안의 글로 적는다(옛 글상자 그리기의 약속).
                ctx.in_textbox |= cell == CAPTION_CELL && host.boxed.is_some_and(|boxed| boxed.direct);
                ctx
            }
            None => {
                let (parent, control) = host.at.unwrap_or_default();
                CellContext { parent_para_index: parent, path: vec![entry(control)], in_textbox: false }
            }
        }
    }
}

/// [hwpx-cowork] 2026-12-24 문단의 세로 정렬이 글꼴 기준이 아닌 줄: 기록의 기준선은 정렬점(위 0 · 가운데 절반 · 아래 전체)이고, 글자마다 제 상자의 위·가운데·아래를 거기에
/// 맞춘다. 한/글 2022 그림(글꼴 넷 × 크기 넷): 가운데는 상자 0.85/0.15 의 가운데, 위·아래는 글꼴의 위·아래 몫이다. 맑은 고딕의 위·아래 몫만 이
/// 셈과 다르다(0.96/0.19 ↔ 1.09/0.24 — 규칙을 찾지 못했다).
fn align_runs(drawn: &mut RenderNode, rec: &ParaRec, lines: &[LineRec], align: u8, styles: &ResolvedStyleSet, dpi: f64) {
    let RenderNodeType::TextLine(line) = &drawn.node_type else { return };
    let index = line.line_index.and_then(|index| index.checked_sub(rec.first_seg));
    let Some(own) = index.and_then(|index| lines.get(index as usize)) else { return };
    align_runs_to(drawn, hwpunit_to_px(own.baseline + own.top_extra, dpi), align, styles, dpi);
}

/// `point` = 줄 위끝에서 정렬점까지(px).
pub(in crate::renderer::layout) fn align_runs_to(drawn: &mut RenderNode, point: f64, align: u8, styles: &ResolvedStyleSet, dpi: f64) {
    let RenderNodeType::TextLine(line) = &drawn.node_type else { return };
    let now = line.baseline;
    for child in &mut drawn.children {
        let RenderNodeType::TextRun(run) = &mut child.node_type else { continue };
        let Some(style) = run.char_shape_id.and_then(|id| styles.char_styles.get(id as usize)) else { continue };
        let glyph = run.text.chars().find(|ch| !ch.is_whitespace());
        let word = styles.flow_options.adjust_lineheight_to_font;
        let (above, below) = crate::renderer::composer::font_rise_and_fall(style, glyph, word, dpi).unwrap_or((0.85, 0.15));
        let offset = match align {
            1 => above,
            // 줄 높이를 글꼴에 맞추는 호환 문서의 가운데는 그 위·아래 몫의 가운데다(한/글 2022 시험지 `r6cvpos`·`r6cvposg`: 1,101 + (1,409 − 794) / 2 = 1,409).
            2 if word => (above - below) / 2.0,
            2 => 0.35,
            _ => -below,
        };
        run.baseline += point + offset * style.font_size - now;
    }
}

/// 조판이 새로 지은 줄인데 그린 글(끝 빈칸 뺌)이 줄 상자를 1px 넘게 벗어나면 센다 — 채움과 그리기의 글자 폭 셈이 갈린 자리다. 저장 줄은 다른 글꼴로
/// 끊은 것일 수 있어 세지 않는다.
fn note_overrun(drawn: &RenderNode, rec: &ParaRec, lines: &[LineRec]) {
    let RenderNodeType::TextLine(line) = &drawn.node_type else { return };
    let index = line.line_index.and_then(|index| index.checked_sub(rec.first_seg));
    let built = index.and_then(|index| lines.get(index as usize));
    if built.is_none_or(|line| line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0) {
        return;
    }
    let last = drawn.children.iter().rev().find_map(|child| match &child.node_type {
        RenderNodeType::TextRun(run) => {
            let text = run.display_text.as_deref().unwrap_or(&run.text);
            let shown = text.trim_end().chars().count();
            let end = run.replay_positions_for(text).get(shown).copied();
            (shown > 0).then(|| child.bbox.x + end.unwrap_or(child.bbox.width).min(child.bbox.width))
        }
        _ => None,
    });
    if last.is_some_and(|end| end > drawn.bbox.x + drawn.bbox.width + 1.0) {
        note("line_width");
    }
}

/// 글자처럼 표를 칸 없는 껍데기로 바꾸고(그릴 사본에서만) 부호 차례와 표 폭을 낸다. 표는 제 기록으로 따로 그리므로 줄 그리기는 그 폭만큼 줄을 띄우고
/// 자리를 적기만 하면 된다. 구성은 폭과 높이로 '제 줄을 갖는 표'를 가려 줄을 더 나누므로 껍데기의 크기는 [`seat_shells`] 까지 1 이다.
fn shell_inline_tables(own: &mut Paragraph, para: u32, objects: &[ObjectRec]) -> Vec<(usize, Hu)> {
    let mut found = Vec::new();
    for (index, control) in own.controls.iter_mut().enumerate() {
        let Control::Table(table) = control else { continue };
        if !table.common.treat_as_char {
            continue;
        }
        let made = objects.iter().find(|o| (o.key.para, usize::from(o.key.control)) == (para, index));
        let width = made.and_then(|o| o.table.as_ref()).map_or_else(|| table.flow_width_hu() as Hu, |t| t.record.piece.w);
        let mut shell = Table {
            common: table.common.clone(),
            outer_margin_left: table.outer_margin_left,
            outer_margin_right: table.outer_margin_right,
            outer_margin_top: table.outer_margin_top,
            outer_margin_bottom: table.outer_margin_bottom,
            // 옆 캡션의 폭도 줄에서 차지한다. 그 글은 표와 함께 그린다.
            caption: table.caption.as_ref().map(|c| Caption { paragraphs: Vec::new(), ..c.clone() }),
            ..Default::default()
        };
        (shell.common.width, shell.common.height, shell.common.hwpx_size_rule) = (1, 1, false);
        **table = shell;
        found.push((index, width));
    }
    found
}
/// 구성에 껍데기의 진짜 폭을 적는다. 구성은 글 없는 문단에 혼자 든 표를 줄 안 개체로 치지 않으므로 빠진 것은 여기서 넣는다.
fn seat_shells(composed: &mut ComposedParagraph, own: &mut Paragraph, tables: &[(usize, Hu)]) {
    if tables.is_empty() {
        return;
    }
    let at = own.control_text_positions();
    for &(control, width) in tables {
        match composed.tac_controls.iter_mut().find(|(_, _, index)| *index == control) {
            Some(seat) => seat.1 = width,
            None => composed.tac_controls.push((at.get(control).copied().unwrap_or(0), width, control)),
        }
        if let Control::Table(shell) = &mut own.controls[control] {
            shell.common.width = width.max(0) as u32;
        }
    }
    composed.tac_controls.sort_by_key(|(at, _, control)| (*at, *control));
}

/// 줄 없이 문단 모양 번호만 든 구성.
fn shape_only(para_style_id: u16) -> ComposedParagraph {
    ComposedParagraph {
        cell_line_wrap_squeeze: false,
        grid_spacing: None,
        line_top_extra: Vec::new(),
        lines: Vec::new(),
        para_style_id,
        inline_controls: Vec::new(),
        numbering_text: None,
        tac_controls: Vec::new(),
        footnote_positions: Vec::new(),
        tab_extended: Vec::new(),
        frame_geometry: None,
        horizontal_shaping: None,
        source: Default::default(),
    }
}

/// 옛 구성은 안내 글을 그리지만 한/글이 폭을 주지 않는 빈 누름틀(고친 적 있음, 또는 `Prop` 인자가 있음). 겹쳐 그리지 않으려고 빼고 센다.
fn note_hidden_guides(p: &Paragraph, fields: &[GuideField]) {
    for range in p.field_ranges.iter().filter(|range| range.start_char_idx == range.end_char_idx) {
        let Some(Control::Field(field)) = p.controls.get(range.control_idx) else { continue };
        let hidden = field.field_type == crate::model::control::FieldType::ClickHere
            && field.guide_text().is_some_and(|text| !text.is_empty())
            && fields.iter().all(|f| f.control != range.control_idx);
        if hidden {
            note("guide_hidden");
        }
    }
}

/// 줄의 글 마디에서 `at` 번째 글자부터 `count` 글자를 안내 글 꼴(빨간 기울임, 편집 전용)로 바꾸고 (왼쪽, 폭)을 낸다. 마디는 적힌 글 조각의 차례대로
/// 놓이므로 글자 번호나 안내 글의 내용과 견주지 않는다(파일의 안내 글이 필드의 것과 다를 수 있고, 줄 끝의 안내 글은 다음 줄 첫 글자와 번호가 같다).
pub(crate) fn mark_guide(line: &mut RenderNode, at: usize, count: usize) -> Option<(f64, f64)> {
    let (mut from, mut span) = (0, None::<(f64, f64)>);
    let mut marked = 0;
    for child in &mut line.children {
        let RenderNodeType::TextRun(run) = &mut child.node_type else { continue };
        // 번호·조판 부호 표지처럼 글이 아닌 마디는 글자 자리가 없다.
        if run.char_start.is_none() {
            continue;
        }
        let length = run.text.chars().count();
        if length > 0 && from >= at && from + length <= at + count {
            run.style.color = 0x0000FF; // BGR: 빨간색
            run.style.italic = true;
            // 문서 글자가 아니다 — 누르면 누름틀 영역이 필드 시작을 돌려준다.
            run.char_start = None;
            child.editor_only = true;
            marked += length;
            let (left, right) = (child.bbox.x, child.bbox.x + child.bbox.width);
            span = Some(span.map_or((left, right), |(l, r)| (l.min(left), r.max(right))));
        }
        from += length;
    }
    if marked != count {
        note("guide_lost");
    }
    span.map(|(left, right)| (left, right - left))
}

/// 시험·진단: 구성한 줄의 보이는 글.
#[cfg(test)]
pub(super) fn shown(composed: &ComposedParagraph, line: usize) -> String {
    composed.lines[line].runs.iter().map(|run| crate::renderer::composer::effective_text_for_metrics(run).to_string()).collect()
}
