//! [hwpx-cowork] 조판 부호 보기 — 부호 표지를 제자리(글자 사이)에 끼워 그린다(한/글 2022 실측, 2026-10-30).
//!
//! 한/글은 조판 부호 보기를 켜면 부호마다 `[이름]` 표지를 부호가 있는 자리에 제 폭으로 그리고, 그 뒤 내용을 표지 폭만큼
//! 오른쪽으로 민다. 표지는 **화면에만** 있다 — 줄 나눔은 보기를 켜든 끄든 같고(부호가 백 개여도 줄을 나누지 않고 오른쪽
//! 여백·쪽 밖으로 넘친다), 저장 lineseg 도 같다. 그래서 줄을 다 배치한 뒤(조판이 끝난 뒤) 이 줄 노드만 고친다:
//!   1) 틈 부호(감추기·선·자리차지 표 …)는 그 틈 뒤 글자(또는 글자처럼 취급한 개체) 앞에, 칸을 차지하는 것(글자처럼
//!      취급한 표·그림·수식, 각주, 자동 번호)의 표지는 그 개체 뒤에 놓는다 — `가나[표] [표]다라`.
//!   2) 글 조각이 부호 자리를 가운데 품으면 그 자리에서 둘로 나눈다(글자 경계값은 그대로 옮겨 싣는다).
//!   3) 표지보다 뒤(논리 차례)인 노드를 표지 폭만큼 민다. 캐럿·적중 판정은 이 노드들을 읽으므로 함께 옮겨 간다.
//!   4) 문단 끝 표시(↵)는 표지 뒤로 — 끝 글 조각 뒤에 표지가 오면 빈 끝 조각을 새로 둔다.
//!
//! 표지 모양(2026-12-03 한/글 2022 화면 실측 — `artifacts/followup-20261203/labellook/hangul/`): 주황 #FF6F00, 글꼴은 문서와
//! 관계없이 바탕체(BatangChe — 고정폭이라 한글 1em·ASCII 0.5em 이 곧 그 글꼴 전진폭), 크기·장평·기울임·굵게는 부호가 든 run 의
//! 글자 모양을 따르고 자간·글자색은 따르지 않는다. 그 run 의 밑줄·취소선·음영은 표지 아래로도 이어진다.
//! 폭: 한글 음절 1em, `[ ] ( )`·공백 같은 ASCII 0.5em (× 글자 크기 × 장평).

use super::super::render_tree::*;
use super::super::style_resolver::ResolvedStyleSet;
use super::text_measurement::resolved_to_text_style;
use super::{CellContext, LayoutEngine};
use crate::model::code_gaps::{GapCode, GapCodeItem, SlotLabel};
use crate::model::control::Control;
use crate::model::paragraph::Paragraph;
use crate::renderer::PathCommand;

/// 한/글 조판 부호 표지 색 #FF6F00 (ColorRef = 0x00BBGGRR).
/// [hwpx-cowork] 2026-12-03 한/글 2022 화면(보이는 전용 창 PrintWindow, 150%·400%) 실측: 표지 글자 속 픽셀이 모두 RGB(255,111,0)
/// (10pt·20pt·400% 같음 — `labellook/hangul/z150/all`, `r2/all_z400`). 10-30 의 #FF8000 은 눈대중이었다.
pub(crate) const CODE_LABEL_COLOR: u32 = 0x0000_6FFF;

/// [hwpx-cowork] 2026-12-03 표지 글꼴 — 한/글 2022 는 문서 글꼴과 관계없이 바탕체로 그린다(실측: 글꼴 이름을 모두 궁서로 바꾼 사본·
/// 맑은 고딕 run 에서도 표지는 그대로, 400% 글자 모양이 batang.ttc 바탕체와 IoU 0.80~0.97, 함초롬바탕 0.36~0.82;
/// `[`·`]` 왼쪽 여백 17.2·13.9px = 바탕체 17.8·13.3px, 바탕(비례) 21.4·15.2px).
pub(crate) const CODE_LABEL_FONT: &str = "바탕체";

/// 표지 글자 경계값 — 한글 음절 등 ASCII 밖 글자 1em, ASCII 0.5em
pub(crate) fn code_label_positions(text: &str, em: f64) -> Vec<f64> {
    let mut out = Vec::with_capacity(text.chars().count() + 1);
    let mut x = 0.0;
    out.push(x);
    for ch in text.chars() {
        x += if ch.is_ascii() { em * 0.5 } else { em };
        out.push(x);
    }
    out
}

/// 표지 글자 모양 — 부호가 든 run 의 글자 모양에서 크기·장평·굵게·기울임과 밑줄·취소선·음영만, 글꼴은 바탕체, 색은 주황.
/// [hwpx-cowork] 2026-12-03 한/글 2022 화면 실측(`labellook/hangul/r2/style2`, `z150/style`): 굵게(가짜 굵게 +1px)·기울임·크기 20pt·
/// 장평 50·200 은 표지에도, 자간 ±30·글자색·글꼴은 표지에 안 감. 밑줄·취소선·음영(노랑)은 표지 아래로 이어진다(글줄 하나로 보임).
/// 글꼴 쪽 속성(HFT 재생·측정 글꼴 등)은 run 것을 가져오지 않는다 — 표지 글꼴이 바탕체 하나라서.
pub(crate) fn code_label_style(styles: &ResolvedStyleSet, char_shape_id: u32) -> crate::renderer::TextStyle {
    let run = resolved_to_text_style(styles, char_shape_id, 0);
    let mut s = crate::renderer::TextStyle::default();
    s.font_family = CODE_LABEL_FONT.to_string();
    s.font_size = run.font_size;
    s.resolved_font_size = run.resolved_font_size;
    s.ratio = run.ratio;
    s.bold = run.bold;
    s.italic = run.italic;
    s.color = CODE_LABEL_COLOR;
    s.underline = run.underline;
    s.underline_shape = run.underline_shape;
    s.underline_color = run.underline_color;
    s.top_underline_font_size = run.top_underline_font_size;
    s.strikethrough = run.strikethrough;
    s.strike_shape = run.strike_shape;
    // 취소선 색 0 은 그리는 쪽이 '글자색'으로 읽는다(svg·web_canvas·paint 같음) — 표지 글자색(주황)이 아니라 run 이 실제로 그린 선 색이
    // 이어지게 run 의 실제 색을 넣는다. 그 색이 검정(0)이면 0 과 구별되게 RGB(1,1,1)(한/글 화면: 표지를 지나는 취소선은 검정).
    let strike = if run.strike_color != 0 { run.strike_color } else { run.color };
    s.strike_color = if strike == 0 { 0x0001_0101 } else { strike };
    s.shade_color = run.shade_color;
    s
}

/// 노드와 자손을 x 로 dx 만큼 옮긴다(직선·경로는 제 좌표도)
pub(crate) fn translate_subtree_x(node: &mut RenderNode, dx: f64) {
    if dx == 0.0 {
        return;
    }
    node.bbox.x += dx;
    match &mut node.node_type {
        RenderNodeType::Line(line) => {
            line.x1 += dx;
            line.x2 += dx;
        }
        RenderNodeType::Path(path) => {
            for cmd in path.commands.iter_mut() {
                match cmd {
                    PathCommand::MoveTo(x, _) | PathCommand::LineTo(x, _) => *x += dx,
                    PathCommand::CurveTo(x1, _, x2, _, x, _) => {
                        *x1 += dx;
                        *x2 += dx;
                        *x += dx;
                    }
                    PathCommand::ArcTo(_, _, _, _, _, x, _) => *x += dx,
                    PathCommand::ClosePath => {}
                }
            }
        }
        _ => {}
    }
    for child in node.children.iter_mut() {
        translate_subtree_x(child, dx);
    }
}

/// 끼울 표지 하나
struct PendingLabel {
    /// 논리 차례 — (2 × 논리 자리, 틈 안 차례) 는 틈 부호, (2 × 논리 자리 + 1, 0) 은 칸 뒤 표지
    key: (usize, usize),
    /// 밀기 전 자리
    anchor_x: f64,
    text: String,
    style: crate::renderer::TextStyle,
    positions: Vec<f64>,
    marker: FieldMarkerType,
}

/// 글 조각 하나의 (자식 번호, 글자 시작, 글자 수)
fn text_run_span(node: &RenderNode) -> Option<(usize, usize)> {
    match &node.node_type {
        RenderNodeType::TextRun(tr) if tr.field_marker == FieldMarkerType::None => {
            tr.char_start.map(|s| (s, tr.text.chars().count()))
        }
        _ => None,
    }
}

/// 노드가 가리키는 개체 컨트롤 번호(그림·수식·양식·각주 표지 …)
fn node_control_index(node: &RenderNode, para_index: usize) -> Option<usize> {
    match &node.node_type {
        RenderNodeType::Image(n) if n.para_index == Some(para_index) => n.control_index,
        RenderNodeType::Equation(n) if n.para_index == Some(para_index) => n.control_index,
        RenderNodeType::Group(n) if n.para_index == Some(para_index) => n.control_index,
        RenderNodeType::Rectangle(n) if n.para_index == Some(para_index) => n.control_index,
        RenderNodeType::Ellipse(n) if n.para_index == Some(para_index) => n.control_index,
        RenderNodeType::Path(n) if n.para_index == Some(para_index) => n.control_index,
        RenderNodeType::Line(n) if n.para_index == Some(para_index) => n.control_index,
        // [hwpx-cowork] 2026-12-15 인라인 차트(RawSvg)·양식 개체도 표지 앵커·밀기 대상
        RenderNodeType::RawSvg(n) => n.control_ref.as_ref().filter(|r| r.para_index == para_index).map(|r| r.control_index),
        RenderNodeType::FormObject(n) if n.para_index == para_index => Some(n.control_index),
        RenderNodeType::FootnoteMarker(n) if n.para_index == para_index => Some(n.control_index),
        _ => None,
    }
}

/// 이 줄의 표지 끼우기 입력
pub(crate) struct CodeLabelLine<'a> {
    pub para: &'a Paragraph,
    pub styles: &'a ResolvedStyleSet,
    /// 줄 첫 글자 번호
    pub line_start: usize,
    /// 줄 끝 글자 번호(다음 줄 첫 글자 — 강제 줄 바꿈 글자 앞)
    pub line_end: usize,
    /// 줄 끝 자리(`line_end`) 의 틈도 이 줄 것인가 — 문단 마지막 줄·강제 줄 바꿈 줄
    pub owns_end: bool,
    /// 빈 누름틀 안내문 (필드 컨트롤 번호, x, 폭) — [누름틀 시작] 은 안내문 앞, [누름틀 끝] 은 뒤
    pub guides: &'a [(usize, f64, f64)],
    /// [hwpx-cowork] 2026-12-02 이 줄의 칸 차지 개체(컨트롤 번호)를 아는 길(글 계획 줄)이면 그 목록 — 같은 글자 자리에 놓인
    /// 글자처럼 표 둘이 서로 다른 줄에 있을 때 줄 소속을 글자 범위로 가를 수 없다(probe_objects_tacsq 문단 26).
    pub objects: Option<&'a [usize]>,
    /// [hwpx-cowork] 2026-12-04 이 줄이 맡는 틈 부호의 논리 자리 범위 [lo, hi](양끝 포함). None = 줄 글자 범위의 틈 부호 모두.
    /// 글자처럼 표만 든 문단은 표마다 따로 놓여(줄 노드 없음) 표 하나가 한 '줄' 몫이다 — 그 표 앞 틈의 부호만 그 표 줄에 놓는다
    /// (`push_tac_table_slot_label`). 글자 범위로는 가를 수 없다(글자가 없어 모든 부호의 글자 번호가 같다).
    pub gap_logical: Option<(usize, usize)>,
    pub section_index: usize,
    pub para_index: usize,
    pub cell_ctx: &'a Option<CellContext>,
    pub y: f64,
    pub line_height: f64,
    pub baseline: f64,
}

impl LayoutEngine {
    /// [hwpx-cowork] 조판 부호 보기 표지를 줄에 끼운다(조판 부호 보기가 켜져 있을 때만 부른다). 끼운 표지 폭의 합을 돌려준다.
    pub(crate) fn insert_code_labels(
        &self,
        tree: &mut PageLayoutContext,
        col_node: &mut RenderNode,
        line_node: &mut RenderNode,
        ln: CodeLabelLine<'_>,
    ) -> f64 {
        let para = ln.para;
        let gaps = para.gap_codes();
        let slots: Vec<SlotLabel> = para.slot_labels();
        if gaps.is_empty() && slots.is_empty() {
            return 0.0;
        }
        let text_positions = para.control_text_positions();
        let text_len = para.text.chars().count();
        let inline: Vec<(usize, usize)> = para
            .controls
            .iter()
            .enumerate()
            .filter(|(_, c)| c.is_logical_inline())
            .map(|(i, _)| (i, text_positions.get(i).copied().unwrap_or(text_len).min(text_len)))
            .collect();
        let logical_positions = para.logical_control_positions();
        // 글자 s 의 논리 자리 — 그 글자 앞(같은 글자 번호 포함)의 칸 차지 개체 수만큼 밀린다
        let logical_of_char = |s: usize| s + inline.iter().filter(|(_, p)| *p <= s).count();
        let in_line = |k: usize| (k >= ln.line_start && k < ln.line_end) || (k == ln.line_end && ln.owns_end);
        // 이 줄 몫의 틈 부호 — 글자 범위 + (주면) 논리 자리 범위
        let gap_in_line = |g: &GapCode| {
            in_line(g.text_pos) && ln.gap_logical.map_or(true, |(lo, hi)| g.logical >= lo && g.logical <= hi)
        };

        // 이 줄 글 조각의 글자 경계값
        struct RunGeom {
            start: usize,
            count: usize,
            x: f64,
            width: f64,
            positions: Vec<f64>,
        }
        let runs: Vec<RunGeom> = line_node
            .children
            .iter()
            .filter_map(|c| {
                let (start, count) = text_run_span(c)?;
                let RenderNodeType::TextRun(tr) = &c.node_type else { return None };
                if tr.section_index != Some(ln.section_index) {
                    return None;
                }
                Some(RunGeom { start, count, x: c.bbox.x, width: c.bbox.width, positions: tr.replay_positions_for(&tr.text).into_owned() })
            })
            .collect();
        // 글자 k 앞 x — 그 글자를 품은 조각 > 빈 조각 > 앞 조각 끝
        let char_x = |k: usize| -> Option<f64> {
            if let Some(r) = runs.iter().find(|r| r.start <= k && k < r.start + r.count) {
                return Some(r.x + r.positions.get(k - r.start).copied().unwrap_or(0.0));
            }
            if let Some(r) = runs.iter().find(|r| r.count == 0 && r.start == k) {
                return Some(r.x);
            }
            runs.iter()
                .filter(|r| r.start + r.count <= k && r.count > 0)
                .map(|r| r.x + r.positions.last().copied().unwrap_or(0.0))
                .fold(None, |m: Option<f64>, v| Some(m.map_or(v, |m| m.max(v))))
        };
        // 글자 p 바로 뒤 x (p 를 품은 조각 안에서)
        // [hwpx-cowork] 2026-12-02 조각 끝 글자면 그 조각이 그린 오른쪽 끝 — 자동 번호 자리표(' ')는 번호 글('1')로 그려져 폭이
        // 자리표 글자 경계값(공백 0.5em)과 다르다(10pt '1' 7.4px vs 6.7px). 보기 끔에서 뒤 글은 그린 번호 끝에서 시작하므로
        // 표지도 그 자리(한/글: 번호 칸 바로 뒤 `[쪽 번호]`)에 — 종전에는 번호 잉크와 0.7px 겹치고 뒤 글과 0.7px 떴다.
        let char_end_x = |p: usize| -> Option<f64> {
            runs.iter().find(|r| r.start <= p && p < r.start + r.count).map(|r| {
                let at = r.x + r.positions.get(p - r.start + 1).copied().unwrap_or(0.0);
                if p + 1 == r.start + r.count { at.max(r.x + r.width) } else { at }
            })
        };
        // 칸 차지 개체 ci 의 상자(이 줄 노드 → 단 노드의 글자처럼 취급한 표 → 인라인 도형 자리)
        // 칸 차지 개체 ci 의 칸(바깥 여백 포함 — 다음 글자가 시작하는 자리까지) (왼쪽 x, 폭).
        // 이 줄 노드 → 단 노드의 글자처럼 취급한 표 → 인라인 도형 자리
        let margins = |ci: usize| -> (f64, f64) {
            use super::paragraph_layout::tac_object_outer_margins_px;
            match para.controls.get(ci) {
                Some(Control::Table(t)) => (
                    crate::renderer::hwpunit_to_px(t.outer_margin_left as i32, self.dpi),
                    crate::renderer::hwpunit_to_px(t.outer_margin_right as i32, self.dpi),
                ),
                Some(Control::Picture(p)) => {
                    let m = tac_object_outer_margins_px(&p.common, self.dpi);
                    (m.0, m.1)
                }
                Some(Control::Shape(s)) => {
                    let m = tac_object_outer_margins_px(s.common(), self.dpi);
                    (m.0, m.1)
                }
                Some(Control::Equation(e)) => {
                    // [hwpx-cowork] The equation's flow includes its outer
                    // margins. Its slot label belongs after that full frame,
                    // immediately before the following text (codes oracle).
                    let m = tac_object_outer_margins_px(&e.common, self.dpi);
                    (m.0, m.1)
                }
                _ => (0.0, 0.0),
            }
        };
        let object_box = |line_node: &RenderNode, col_node: &RenderNode, tree: &PageLayoutContext, ci: usize| -> Option<(f64, f64)> {
            let (ml, mr) = margins(ci);
            if let Some(n) = line_node.children.iter().find(|c| node_control_index(c, ln.para_index) == Some(ci)) {
                return Some((n.bbox.x - ml, n.bbox.width + ml + mr));
            }
            if ln.cell_ctx.is_none() {
                if let Some(n) = col_node.children.iter().rev().find(|c| {
                    matches!(&c.node_type, RenderNodeType::Table(t)
                        if t.para_index == Some(ln.para_index) && t.control_index == Some(ci) && t.section_index == Some(ln.section_index))
                }) {
                    return Some((n.bbox.x - ml, n.bbox.width + ml + mr));
                }
            }
            if let Some(Control::Shape(s)) = para.controls.get(ci) {
                if let Some((x, _)) = tree.get_inline_shape_position(ln.section_index, ln.para_index, ci, ln.cell_ctx.as_ref()) {
                    let w = crate::renderer::hwpunit_to_px(s.common().width as i32, self.dpi);
                    return Some((x - ml, w + ml + mr));
                }
            }
            None
        };
        let label = |text: &str, char_shape_id: u32, key: (usize, usize), anchor_x: f64, marker: FieldMarkerType| -> PendingLabel {
            let style = code_label_style(ln.styles, char_shape_id);
            let ratio = if style.ratio > 0.0 { style.ratio } else { 1.0 };
            let positions = code_label_positions(text, style.font_size * ratio);
            PendingLabel { key, anchor_x, text: text.to_string(), style, positions, marker }
        };

        let mut labels: Vec<PendingLabel> = Vec::new();
        // (1) 틈 부호 — 틈 뒤 칸(글자 또는 개체) 앞
        let mut gap_index = 0usize;
        let mut prev_logical = usize::MAX;
        // 빈 누름틀 안내문이 있는 틈: 그 필드 시작까지는 안내문 앞, 뒤는 안내문 뒤(= 틈 뒤 칸 x)
        for g in gaps.iter() {
            if g.logical != prev_logical {
                gap_index = 0;
                prev_logical = g.logical;
            } else {
                gap_index += 1;
            }
            if !gap_in_line(g) {
                continue;
            }
            let next_inline = inline
                .iter()
                .find(|(ci, _)| logical_positions.get(*ci).copied() == Some(g.logical))
                .map(|(ci, _)| *ci);
            let mut anchor = next_inline
                .and_then(|ci| object_box(line_node, col_node, tree, ci).map(|(x, _)| x))
                .or_else(|| char_x(g.text_pos))
                .unwrap_or(line_node.bbox.x);
            // 빈 누름틀 안내문: 같은 틈에서 그 필드 시작(포함)까지는 안내문 앞, 그 뒤([누름틀 끝] 등)는 안내문 뒤.
            // [hwpx-cowork] 2026-12-02 누름틀만 든 빈 문단: 뒤 글이 없으면 틈 뒤 칸 x(char_x)가 빈 조각 = 안내문 머리라
            // [누름틀 끝] 이 안내문 앞에 붙었다(시작·끝·안내문). 한/글 2022 실측(codes-audit-20261202 codeonly 문단 39):
            // `[누름틀 시작]` 안내문 `[누름틀 끝]` 차례 — 끝 쪽은 안내문 오른쪽 끝보다 앞에 두지 않는다.
            for &(field_ci, gx, gw) in ln.guides {
                let begin_idx = gaps
                    .iter()
                    .filter(|o| o.logical == g.logical)
                    .position(|o| o.item == GapCodeItem::Control(field_ci));
                if let Some(bi) = begin_idx {
                    if gap_index <= bi {
                        anchor = gx;
                    } else {
                        anchor = anchor.max(gx + gw);
                    }
                }
            }
            let cs = para.char_shape_at_stream(para.gap_code_stream_pos(g));
            labels.push(label(
                &g.label,
                cs,
                (2 * g.logical, gap_index),
                anchor,
                FieldMarkerType::CodeLabel(g.logical, gap_index),
            ));
        }
        // (2) 칸 뒤 표지 — 개체·각주·자동 번호 다음
        let utf16 = para.control_utf16_positions();
        for s in slots.iter() {
            let anchor = match s.placeholder_char {
                Some(p) => {
                    // [hwpx-cowork] 2026-12-02 문단 끝 자리표(마지막 줄이 끝 자리를 가질 때)도 이 줄 것 — 틈 부호와 같은 `in_line`.
                    if !in_line(p) {
                        continue;
                    }
                    match char_end_x(p) {
                        Some(x) => x,
                        None => continue,
                    }
                }
                None if ln.objects.is_some_and(|objs| !objs.contains(&s.control_idx)) => continue,
                None => match object_box(line_node, col_node, tree, s.control_idx) {
                    Some((x, w)) => {
                        // 이 줄 것인지: 줄의 개체 목록을 알면 그 목록, 아니면 개체 자리가 이 줄 글자 범위
                        let tp = text_positions.get(s.control_idx).copied().unwrap_or(text_len);
                        if ln.objects.is_none() && !in_line(tp) {
                            continue;
                        }
                        x + w
                    }
                    None => continue,
                },
            };
            let cs = para.char_shape_at_stream(utf16.get(s.control_idx).copied().unwrap_or(0));
            labels.push(label(&s.label, cs, (2 * s.logical + 1, 0), anchor, FieldMarkerType::SlotLabel(s.logical)));
        }
        if labels.is_empty() {
            return 0.0;
        }
        labels.sort_by_key(|l| l.key);

        // (3) 글 조각이 표지 자리를 가운데 품으면 나눈다
        let mut cuts: Vec<usize> = Vec::new();
        for g in gaps.iter().filter(|g| gap_in_line(g)) {
            cuts.push(g.text_pos);
        }
        for s in slots.iter() {
            if let Some(p) = s.placeholder_char {
                cuts.push(p + 1);
            }
        }
        cuts.sort_unstable();
        cuts.dedup();
        if !cuts.is_empty() {
            let old = std::mem::take(&mut line_node.children);
            for child in old {
                let Some((s, n)) = text_run_span(&child) else {
                    line_node.children.push(child);
                    continue;
                };
                let inner: Vec<usize> = cuts.iter().copied().filter(|&k| k > s && k < s + n).collect();
                let splittable = match &child.node_type {
                    RenderNodeType::TextRun(tr) => {
                        tr.char_overlap.is_none()
                            && tr.style.tab_leaders.is_empty()
                            && tr.display_text.as_ref().map_or(true, |d| d.chars().count() == n)
                            && tr.rotation == 0.0
                            && !tr.is_vertical
                    }
                    _ => false,
                };
                if inner.is_empty() || !splittable {
                    line_node.children.push(child);
                    continue;
                }
                let RenderNodeType::TextRun(tr) = &child.node_type else { unreachable!() };
                let pos = tr.replay_positions_for(&tr.text).into_owned();
                let chars: Vec<char> = tr.text.chars().collect();
                let disp: Option<Vec<char>> = tr.display_text.as_ref().map(|d| d.chars().collect());
                let mut bounds = vec![0usize];
                bounds.extend(inner.iter().map(|k| k - s));
                bounds.push(n);
                for w in bounds.windows(2) {
                    let (a, b) = (w[0], w[1]);
                    let mut piece = child.clone();
                    piece.id = tree.next_id();
                    let pa = pos.get(a).copied().unwrap_or(0.0);
                    let pb = pos.get(b).copied().unwrap_or(pa);
                    piece.bbox.x = child.bbox.x + pa;
                    piece.bbox.width = (pb - pa).max(0.0);
                    if let RenderNodeType::TextRun(pt) = &mut piece.node_type {
                        pt.text = chars[a..b].iter().collect();
                        pt.display_text = disp.as_ref().map(|d| d[a..b].iter().collect());
                        pt.char_start = Some(s + a);
                        pt.layout_positions = Some(pos[a..=b].iter().map(|v| v - pa).collect());
                        pt.style.line_x_offset += pa;
                        if b != n {
                            pt.is_para_end = false;
                            pt.is_line_break_end = false;
                        }
                    }
                    line_node.children.push(piece);
                }
            }
        }

        // (4) 표지 자리 — 앞 표지 폭만큼 밀린 자리
        let mut placed: Vec<(f64, f64)> = Vec::with_capacity(labels.len());
        let mut acc = 0.0;
        for l in labels.iter() {
            let w = l.positions.last().copied().unwrap_or(0.0);
            placed.push((l.anchor_x + acc, w));
            acc += w;
        }
        let total = acc;
        let shift_for_key = |key: (usize, usize)| -> f64 {
            labels.iter().zip(placed.iter()).filter(|(l, _)| l.key < key).map(|(_, p)| p.1).sum()
        };
        let shift_for_x = |x: f64| -> f64 {
            labels.iter().zip(placed.iter()).filter(|(l, _)| l.anchor_x <= x + 0.01).map(|(_, p)| p.1).sum()
        };
        let inline_logical = |ci: usize| -> Option<usize> {
            para.controls.get(ci).filter(|c| c.is_logical_inline()).and(logical_positions.get(ci).copied())
        };

        // (5) 뒤 노드 밀기
        // [hwpx-cowork] 2026-12-02 빈 누름틀 안내문 머리의 폭 없는 조각(빈 필드 캐럿 앵커·글 없는 문단의 끝 조각)은 글자 차례가 아니라
        // 자리로 민다 — 그 자리는 [누름틀 시작] 뒤·안내문 앞이다(위 (1)의 차례와 같음). 글자 차례로 밀면 [누름틀 끝] 폭까지 더해져
        // 그 표지 안으로 들어갔다.
        let at_guide_head = |child: &RenderNode| {
            ln.guides.iter().any(|&(_, gx, _)| (child.bbox.x - gx).abs() < 0.01)
        };
        for child in line_node.children.iter_mut() {
            let key = match &child.node_type {
                RenderNodeType::TextRun(tr)
                    if tr.field_marker == FieldMarkerType::None && tr.char_start.is_some() && tr.text.is_empty() && at_guide_head(child) =>
                {
                    None
                }
                RenderNodeType::TextRun(tr) if tr.field_marker == FieldMarkerType::None && tr.char_start.is_some() => {
                    Some((2 * logical_of_char(tr.char_start.unwrap_or(0)), usize::MAX))
                }
                _ => node_control_index(child, ln.para_index).and_then(inline_logical).map(|l| (2 * l, usize::MAX)),
            };
            let dx = match key {
                Some(k) => shift_for_key(k),
                None => shift_for_x(child.bbox.x),
            };
            translate_subtree_x(child, dx);
        }
        // 글자처럼 취급한 표(단 노드)·인라인 도형(뒤 패스가 그린다)
        for (ci, _) in inline.iter() {
            let Some(l) = logical_positions.get(*ci).copied() else { continue };
            let tp = text_positions.get(*ci).copied().unwrap_or(text_len);
            if ln.objects.map_or(!in_line(tp), |objs| !objs.contains(ci)) {
                continue;
            }
            let dx = shift_for_key((2 * l, usize::MAX));
            if dx == 0.0 {
                continue;
            }
            match para.controls.get(*ci) {
                Some(Control::Table(_)) if ln.cell_ctx.is_none() => {
                    if let Some(n) = col_node.children.iter_mut().rev().find(|c| {
                        matches!(&c.node_type, RenderNodeType::Table(t)
                            if t.para_index == Some(ln.para_index) && t.control_index == Some(*ci) && t.section_index == Some(ln.section_index))
                    }) {
                        translate_subtree_x(n, dx);
                    }
                    if let Some((x, y)) = tree.get_inline_shape_position(ln.section_index, ln.para_index, *ci, None) {
                        tree.set_inline_shape_position(ln.section_index, ln.para_index, *ci, None, x + dx, y);
                    }
                }
                Some(Control::Shape(_)) => {
                    if let Some((x, y)) = tree.get_inline_shape_position(ln.section_index, ln.para_index, *ci, ln.cell_ctx.as_ref()) {
                        tree.set_inline_shape_position(ln.section_index, ln.para_index, *ci, ln.cell_ctx.as_ref(), x + dx, y);
                    }
                }
                _ => {}
            }
        }

        // (6) 문단 끝 표시(↵·↓)는 표지 뒤로
        let end_idx = line_node.children.iter().position(|c| {
            matches!(&c.node_type, RenderNodeType::TextRun(tr) if (tr.is_para_end || tr.is_line_break_end) && tr.field_marker == FieldMarkerType::None)
        });
        if let Some(ei) = end_idx {
            let end_x = line_node.children[ei].bbox.x + line_node.children[ei].bbox.width;
            let last_label_right = placed
                .iter()
                .filter(|(x, _)| *x + 0.01 >= end_x)
                .map(|(x, w)| x + w)
                .fold(None, |m: Option<f64>, v| Some(m.map_or(v, |m| m.max(v))));
            if let Some(right) = last_label_right {
                let mut end = line_node.children[ei].clone();
                if let RenderNodeType::TextRun(tr) = &mut line_node.children[ei].node_type {
                    tr.is_para_end = false;
                    tr.is_line_break_end = false;
                }
                end.id = tree.next_id();
                end.bbox.x = right;
                end.bbox.width = 0.0;
                end.children.clear();
                if let RenderNodeType::TextRun(tr) = &mut end.node_type {
                    let start = tr.char_start.unwrap_or(0) + tr.text.chars().count();
                    tr.char_start = Some(start);
                    tr.text = String::new();
                    tr.display_text = None;
                    tr.layout_positions = None;
                    tr.char_overlap = None;
                    tr.border_fill_id = 0;
                    tr.style.tab_leaders.clear();
                }
                line_node.children.push(end);
            }
        }

        // (6b) 틈 끝 캐럿 자리(기본 캐럿 = 부호 뒤·다음 글자 앞): 글자 k 에서 시작하는 조각 앞에 폭 없는 자리 조각을 둔다 —
        // 캐럿 조회가 같은 자리에서 끝나는 앞 조각(표지 앞)을 먼저 집지 않게(빈 누름틀 앵커와 같은 방식)
        let mut anchor_ks: Vec<usize> = gaps.iter().filter(|g| gap_in_line(g)).map(|g| g.text_pos).collect();
        // 자동 번호(쪽 번호 등)는 번호 + 표지가 한 부호 — 그 뒤 캐럿은 표지 뒤
        anchor_ks.extend(slots.iter().filter_map(|s| s.placeholder_char).map(|p| p + 1).filter(|k| in_line(*k)));
        anchor_ks.sort_unstable();
        anchor_ks.dedup();
        for k in anchor_ks {
            let starts_here = line_node.children.iter().find(|c| {
                matches!(&c.node_type, RenderNodeType::TextRun(tr)
                    if tr.field_marker == FieldMarkerType::None && tr.char_start == Some(k) && !tr.text.is_empty())
            });
            let Some(src) = starts_here else { continue };
            let mut anchor = src.clone();
            anchor.id = tree.next_id();
            anchor.bbox.width = 0.0;
            anchor.children.clear();
            if let RenderNodeType::TextRun(tr) = &mut anchor.node_type {
                tr.text = String::new();
                tr.display_text = None;
                tr.layout_positions = None;
                tr.char_overlap = None;
                tr.border_fill_id = 0;
                tr.is_para_end = false;
                tr.is_line_break_end = false;
                tr.style.tab_leaders.clear();
            }
            line_node.children.push(anchor);
        }

        // (7) 표지 노드
        for (l, (x, w)) in labels.into_iter().zip(placed.into_iter()) {
            // [hwpx-cowork] 2026-12-15 인라인 차트 전용 줄 등 line_height 가 0인 줄에서도 표지 클릭·선택이 되게 글꼴 높이 보장
            let label_h = if ln.line_height > 0.5 { ln.line_height } else { l.style.font_size.max(12.0) };
            let node = RenderNode::new(
                tree.next_id(),
                RenderNodeType::TextRun(TextRunNode {
                    text: l.text,
                    style: l.style,
                    char_shape_id: None,
                    para_shape_id: None,
                    section_index: Some(ln.section_index),
                    para_index: Some(ln.para_index),
                    char_start: None,
                    cell_context: ln.cell_ctx.clone(),
                    is_para_end: false,
                    is_line_break_end: false,
                    rotation: 0.0,
                    is_vertical: false,
                    char_overlap: None,
                    border_fill_id: 0,
                    baseline: ln.baseline,
                    field_marker: l.marker,
                    layout_positions: Some(l.positions),
                    display_text: None,
                }),
                BoundingBox::new(x, ln.y, w, label_h),
            )
            .with_editor_only();
            line_node.children.push(node);
        }
        total
    }
}

impl LayoutEngine {
    /// [hwpx-cowork] 글자처럼 취급한 표를 품은 문단(글 조각이 단 노드에 바로 들어간다) — 같은 y 의 조각을 한 줄로 묶어 표지를 끼운다
    pub(crate) fn insert_code_labels_inline_table_para(
        &self,
        tree: &mut PageLayoutContext,
        col_node: &mut RenderNode,
        first_child: usize,
        para: &Paragraph,
        styles: &ResolvedStyleSet,
        section_index: usize,
        para_index: usize,
    ) {
        if first_child > col_node.children.len() {
            return;
        }
        // 이 문단의 글 조각·각주 표지(표 노드는 단 노드에 남긴다)
        let mine = |c: &RenderNode| match &c.node_type {
            RenderNodeType::TextRun(tr) => tr.para_index == Some(para_index) && tr.section_index == Some(section_index) && tr.cell_context.is_none(),
            RenderNodeType::FootnoteMarker(m) => m.para_index == para_index,
            _ => false,
        };
        let mut taken: Vec<RenderNode> = Vec::new();
        let mut rest: Vec<RenderNode> = Vec::new();
        for c in col_node.children.drain(first_child..) {
            if mine(&c) {
                taken.push(c);
            } else {
                rest.push(c);
            }
        }
        col_node.children.extend(rest);
        if taken.is_empty() {
            return;
        }
        // y 로 줄 묶기
        let mut ys: Vec<f64> = Vec::new();
        for c in &taken {
            if !ys.iter().any(|y| (y - c.bbox.y).abs() < 0.5) {
                ys.push(c.bbox.y);
            }
        }
        ys.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let text_len = para.text.chars().count();
        let last_y = *ys.last().unwrap_or(&0.0);
        let mut out: Vec<RenderNode> = Vec::new();
        for (gi, y) in ys.iter().enumerate() {
            let mut line = RenderNode::new(tree.next_id(), RenderNodeType::Column(0), BoundingBox::new(0.0, *y, 0.0, 0.0));
            let mut i = 0;
            while i < taken.len() {
                if (taken[i].bbox.y - y).abs() < 0.5 {
                    line.children.push(taken.remove(i));
                } else {
                    i += 1;
                }
            }
            let spans: Vec<(usize, usize)> = line.children.iter().filter_map(text_run_span).collect();
            let line_start = if gi == 0 { 0 } else { spans.iter().map(|s| s.0).min().unwrap_or(0) };
            let line_end = if (*y - last_y).abs() < 0.5 { text_len } else { spans.iter().map(|s| s.0 + s.1).max().unwrap_or(line_start) };
            let (lh, base) = line
                .children
                .iter()
                .find_map(|c| match &c.node_type {
                    RenderNodeType::TextRun(tr) => Some((c.bbox.height, tr.baseline)),
                    _ => None,
                })
                .unwrap_or((16.0, 13.0));
            line.bbox.x = line.children.iter().map(|c| c.bbox.x).fold(f64::INFINITY, f64::min);
            let none_ctx: Option<CellContext> = None;
            self.insert_code_labels(
                tree,
                col_node,
                &mut line,
                CodeLabelLine {
                    para,
                    styles,
                    line_start,
                    line_end,
                    owns_end: (*y - last_y).abs() < 0.5,
                    guides: &[],
                    objects: None,
                    gap_logical: None,
                    section_index,
                    para_index,
                    cell_ctx: &none_ctx,
                    y: *y,
                    line_height: lh,
                    baseline: base,
                },
            );
            out.extend(line.children);
        }
        col_node.children.extend(out);
    }
}

impl LayoutEngine {
    /// [hwpx-cowork] 표 쪽 항목으로 따로 놓인 글자처럼 취급한 표(표만 든 문단 등) — 조판 부호 보기면 표 바로 뒤(바깥 여백 다음)에
    /// `[표]` 표지를 둔다(한/글 `가나[표] [표]다라`). 표 줄의 기준선(표 높이의 85%)에 앉힌다.
    pub(crate) fn push_tac_table_slot_label(
        &self,
        tree: &mut PageLayoutContext,
        col_node: &mut RenderNode,
        para: &Paragraph,
        styles: &ResolvedStyleSet,
        section_index: usize,
        para_index: usize,
        control_index: usize,
    ) {
        let Some(Control::Table(t)) = para.controls.get(control_index) else { return };
        if !t.common.treat_as_char {
            return;
        }
        let Some(logical) = para.logical_control_positions().get(control_index).copied() else { return };
        let marker = FieldMarkerType::SlotLabel(logical);
        let already = |n: &RenderNode| {
            matches!(&n.node_type, RenderNodeType::TextRun(tr)
                if tr.field_marker == marker && tr.para_index == Some(para_index) && tr.section_index == Some(section_index) && tr.cell_context.is_none())
        };
        if col_node.children.iter().any(|c| already(c) || c.children.iter().any(already)) {
            return;
        }
        let Some(tb) = col_node.children.iter().rev().find(|c| {
            matches!(&c.node_type, RenderNodeType::Table(n)
                if n.para_index == Some(para_index) && n.control_index == Some(control_index) && n.section_index == Some(section_index))
        }).map(|c| c.bbox) else { return };
        let om_r = crate::renderer::hwpunit_to_px(t.outer_margin_right as i32, self.dpi);
        // [hwpx-cowork] 2026-12-04 글자처럼 표만 든 문단(글자 없음)은 표마다 이 길로 따로 놓여 문단 줄 노드가 없다 — 그래서 종전에는
        // `[표]` 만 붙고 같은 문단의 다른 부호 표지([쪽 번호 위치]·[메모 시작]·[메모 끝]·[책갈피] …)가 빠졌다(12-02 점검
        // `artifacts/codes-audit-20261202/2-engine-code-labels.md` '글자처럼 표만 든 문단 — 문단 줄 노드가 없다'; 운영 문서 첫 문단
        // [쪽 번호 위치]·빈 메모 뒤 글자처럼 표, 12-04 사용자 보고). 한/글 2022 실측 규칙(`3-hangul-reference.md` §1·표): 부호 표지는
        // 글 흐름 제자리(틈 뒤 칸 앞)에 놓이고 뒤 칸(글자처럼 표)을 표지 폭만큼 민다, 글자처럼 표의 `[표]` 는 표 칸 뒤.
        // 이 표 한 칸을 한 줄로 보고 공통 `insert_code_labels` 를 부른다 — 이 표 앞 틈의 부호(앞 글자처럼 표 뒤 ~ 이 표)와,
        // 마지막 글자처럼 표면 그 뒤 틈의 부호까지. 표 밀기·캐럿 자리(`set_inline_shape_position`)·`[표]` 자리는 그 함수 그대로.
        // 보기를 끄면 이 함수를 부르지 않는다(그리기 나무·줄 나눔 그대로). 글이 있는 문단은 글 줄이 표지를 갖는다(종전대로).
        // 글자처럼 표 말고 다른 칸 차지 개체(그림·수식·각주 …)가 함께 든 문단은 이 길이 그 개체 자리를 모르므로 종전대로 `[표]` 만.
        let logical_positions = para.logical_control_positions();
        let inline_ctrls: Vec<usize> = (0..para.controls.len()).filter(|&i| para.controls[i].is_logical_inline()).collect();
        let only_tac_tables = inline_ctrls
            .iter()
            .all(|&i| matches!(para.controls.get(i), Some(Control::Table(tt)) if tt.common.treat_as_char));
        if para_has_no_text_chars(para) && only_tac_tables && !para.gap_codes().is_empty() {
            let order = inline_ctrls.iter().position(|&i| i == control_index);
            if let Some(order) = order {
                let lo = if order == 0 {
                    0
                } else {
                    logical_positions.get(inline_ctrls[order - 1]).copied().map_or(0, |l| l + 1)
                };
                let hi = if order + 1 == inline_ctrls.len() { usize::MAX } else { logical };
                // 줄 x = 표 칸 오른쪽 끝(바깥 여백 다음) — 뒤 칸이 없는 틈(마지막 표 뒤 부호)의 자리. 표 앞 부호는 표 칸 왼쪽(공통 함수가 표 상자로 잼).
                let mut line = RenderNode::new(
                    tree.next_id(),
                    RenderNodeType::Column(0),
                    BoundingBox::new(tb.x + tb.width + om_r, tb.y, 0.0, tb.height),
                );
                let objs = [control_index];
                let none_ctx: Option<CellContext> = None;
                self.insert_code_labels(
                    tree,
                    col_node,
                    &mut line,
                    CodeLabelLine {
                        para,
                        styles,
                        line_start: 0,
                        line_end: para.text.chars().count(),
                        owns_end: true,
                        guides: &[],
                        objects: Some(&objs),
                        gap_logical: Some((lo, hi)),
                        section_index,
                        para_index,
                        cell_ctx: &none_ctx,
                        y: tb.y,
                        line_height: tb.height,
                        // 표지 기준선 = 표 아래 테두리(아래 `[표]` 와 같음 — 한/글 2022 300% 실측)
                        baseline: tb.height,
                    },
                );
                col_node.children.extend(line.children);
                return;
            }
        }
        let cs = para.char_shape_at_stream(para.control_utf16_positions().get(control_index).copied().unwrap_or(0));
        let style = code_label_style(styles, cs);
        let ratio = if style.ratio > 0.0 { style.ratio } else { 1.0 };
        let positions = code_label_positions("[표]", style.font_size * ratio);
        let w = positions.last().copied().unwrap_or(0.0);
        let node = RenderNode::new(
            tree.next_id(),
            RenderNodeType::TextRun(TextRunNode {
                text: "[표]".to_string(),
                style,
                char_shape_id: None,
                para_shape_id: None,
                section_index: Some(section_index),
                para_index: Some(para_index),
                char_start: None,
                cell_context: None,
                is_para_end: false,
                is_line_break_end: false,
                rotation: 0.0,
                is_vertical: false,
                char_overlap: None,
                border_fill_id: 0,
                // [hwpx-cowork] 2026-12-03 기준선 = 표 아래 테두리(글자처럼 개체가 앉는 줄 기준선) — 한/글 2022 300% 실측
                // (`labellook/hangul/r2/codeonly_z300/p27_0_on.png`: `[` 위 끝 + 바탕체 0.796em = 640.5px, 표 아래 테두리 640~642px;
                // 바깥 아래 여백 283HU 는 더하지 않는다). 글이 함께 있는 줄(`가나 표 [표]다라`)의 기준선도 표 아래 끝이다. 전에는 표 높이의 85%.
                baseline: tb.height,
                field_marker: marker,
                layout_positions: Some(positions),
                display_text: None,
            }),
            BoundingBox::new(tb.x + tb.width + om_r, tb.y, w, tb.height),
        )
        .with_editor_only();
        col_node.children.push(node);
    }
}

impl LayoutEngine {
    /// [hwpx-cowork] 2026-12-02 부호만 든 문단의 빈 줄(표·그림·도형 앵커 줄, 글머리표 앵커 줄, 저장 줄 계획의 빈 host 줄 …)에
    /// 그 문단의 조판 부호 표지를 끼운다(보기가 켜져 있을 때만). 한/글 2022 실측(artifacts/codes-audit-20261202/3-hangul-reference.md
    ///: 부호만 든 문단은 그 문단 글자 모양의 빈 줄 하나이고, 보기를 켜면 표지가 그 줄 맨 앞(칸 1)부터 글 흐름 차례로 놓인다 —
    /// 자리차지 표·그림만 든 문단도 같다(줄 horzsize 0). 줄 나눔·줄 자리는 보기와 무관하다(저장 lineseg 같음).
    /// 빈 줄을 짓는 길마다 따로 셈하지 않도록 한 자리에서 `insert_code_labels` 를 부른다 — 글 조각이 없으니 모든 부호가 이 줄 것이다
    /// (`line_end` = 글 끝, `owns_end`). 글이 있는 문단은 글 줄이 표지를 갖는다 — 부르는 쪽이 글 없는 문단에만 쓴다.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn insert_empty_line_code_labels(
        &self,
        tree: &mut PageLayoutContext,
        col_node: &mut RenderNode,
        line_node: &mut RenderNode,
        para: &Paragraph,
        styles: &ResolvedStyleSet,
        section_index: usize,
        para_index: usize,
        cell_ctx: &Option<CellContext>,
    ) -> f64 {
        if !self.show_control_codes.get() {
            return 0.0;
        }
        let y = line_node.bbox.y;
        let line_height = line_node.bbox.height;
        let baseline = line_node
            .children
            .iter()
            .find_map(|c| match &c.node_type {
                RenderNodeType::TextRun(tr) if tr.field_marker == FieldMarkerType::None => Some(tr.baseline),
                _ => None,
            })
            .or(match &line_node.node_type {
                RenderNodeType::TextLine(tl) => Some(tl.baseline),
                _ => None,
            })
            .unwrap_or(line_height * 0.85);
        let text_len = para.text.chars().count();
        self.insert_code_labels(
            tree,
            col_node,
            line_node,
            CodeLabelLine {
                para,
                styles,
                line_start: 0,
                line_end: text_len,
                owns_end: true,
                guides: &[],
                objects: None,
                gap_logical: None,
                section_index,
                para_index,
                cell_ctx,
                y,
                line_height,
                baseline,
            },
        )
    }
}

/// [hwpx-cowork] 2026-12-02 글자(공백 포함)가 하나도 없는 문단 — 그 문단의 모든 부호가 빈 줄 하나에 놓인다(조판 부호 보기 표지).
pub(crate) fn para_has_no_text_chars(para: &Paragraph) -> bool {
    !para.text.chars().any(|c| c > '\u{001F}' && c != '\u{FFFC}' && !c.is_whitespace())
}
