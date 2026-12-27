//! [hwpx-cowork] 한/글 2022 일반 가로 본문 줄 격자. 원본 줄 속성은 보존한다.
//! [hwpx-cowork] 2026-11-26 R6C: 줄 하나의 칸(본체·칸·줄 위 덧붙임)은 줄 간격·격자 계산 한 식(`line_cell`)으로 — 문단 종류(조판 부호 유무)와
//! 무관하게 줄마다(구역 줄 격자 입력으로). 글줄 조판(`at_height`)·인라인 흐름 줄(`inline_flow::push_row`)·그리기(저장 줄의
//! 덧붙임 — `paragraph_layout`)가 같은 함수를 쓴다. 근거는 격자 입력과
//! 한/글 2022 값 probe_objects_r6c{grid,vpos,vposg}_hangul.json(예측 45/45 맞음).

use super::metrics::FormattedParagraph;
use crate::model::{
    compatibility::FlowOptions,
    control::Control,
    paragraph::Paragraph,
    style::{HeadType, LineSpacingType},
};
use crate::renderer::{
    hwpunit_to_px,
    style_resolver::{ResolvedParaStyle, ResolvedStyleSet},
    typeset::TypesetState,
};
use crate::storage::Storage;

///
///
/// adjustVertPosOfLine). `grid` 는 이 줄에 실제로 걸리는 격자(HU, 0 = 없음).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub(crate) struct LineGridRule {
    pub(crate) grid: i32,
    pub(crate) base_on_grid: bool,
    pub(crate) no_grid_at_no_spacing: bool,
    pub(crate) adjust_vert_pos: bool,
}

/// [hwpx-cowork] 2026-11-26 R6C: 줄 간격·격자 계산에 쓰는 줄 하나 — 줄 높이 H, 줄 간격 S(원래 줄 간격),
///
#[derive(Clone, Copy, Debug, PartialEq)]
#[derive(serde::Serialize, serde::Deserialize)] // [hwpx-cowork] 조판 묶음
pub(crate) struct LineGridLine {
    pub(crate) height: i32,
    pub(crate) spacing: i32,
    pub(crate) baseline: i32,
    pub(crate) kind: LineSpacingType,
    pub(crate) value: i32,
    pub(crate) valign: u8,
}

/// [hwpx-cowork] 2026-11-26 R6C: 줄 간격·격자 계산 결과 — 본체(쪽에 드는가에 쓰는 높이), 칸(다음 줄까지의 전진),
/// 줄 위 덧붙임(줄 기록: 줄 안 글자·글자처럼 개체를 이만큼 아래에 놓는다 — 줄 위끝 vpos 는 그대로).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct LineCell {
    pub(crate) body: i32,
    pub(crate) pitch: i32,
    pub(crate) top_extra: i32,
}

impl LineGridRule {
    /// 본문 문단 하나의 격자 입력. `section_grid` = 구역 줄 격자(가로쓰기·원고지 아님일 때만 — `section_line_grid`).
    pub(crate) fn for_paragraph(section_grid: i32, flow: FlowOptions, style: Option<&ResolvedParaStyle>) -> Self {
        Self {
            grid: if style.is_some_and(|s| s.snap_to_line_grid) { section_grid.max(0) } else { 0 },
            base_on_grid: flow.base_line_spacing_on_line_grid,
            no_grid_at_no_spacing: flow.no_linegrid_at_no_linespacing,
            adjust_vert_pos: flow.adjust_vert_pos_of_line,
        }
    }

    /// 격자·호환 비트 어느 것도 줄 칸을 바꾸지 않는다(종전 경로 그대로).
    pub(crate) fn is_inert(self) -> bool {
        self.grid <= 0 && !self.adjust_vert_pos
    }

    // [hwpx-cowork] X1: 재저장과 본문 편집에서 함께 확인하는 줄 간격·격자 계산의 기본 격자 갈래.
    pub(crate) fn supports_saved_body_grid(self, style: &ResolvedParaStyle) -> bool {
        self.grid > 0
            && !self.base_on_grid
            && !self.adjust_vert_pos
            && matches!(style.head_type, HeadType::None)
            && matches!(style.line_spacing_type, LineSpacingType::Percent | LineSpacingType::Fixed)
    }
}

impl LineGridLine {
    pub(crate) fn of_style(height: i32, spacing: i32, baseline: i32, style: &ResolvedParaStyle, dpi: f64) -> Self {
        let value = match style.line_spacing_type {
            LineSpacingType::Percent => style.line_spacing.round() as i32,
            _ => (style.line_spacing * crate::renderer::HWPUNIT_PER_INCH / dpi).round() as i32,
        };
        Self { height, spacing, baseline, kind: style.line_spacing_type, value, valign: style.vertical_alignment }
    }
}

/// 구역 줄 격자(HU) — 가로쓰기이고 원고지 정서법이 아닌 구역만(원고지 칸 격자는 따로 — `SectionDef::cell_grid`).
pub(crate) fn section_line_grid(section: &crate::model::document::SectionDef) -> i32 {
    if section.line_grid > 0 && section.text_direction == 0 && !section.wonggoji_format() {
        i32::from(section.line_grid)
    } else {
        0
    }
}

/// 문단 목록 첫 문단의 구역 정의에서 줄 격자를 읽는다(`section_line_grid`).
pub(crate) fn paragraphs_line_grid(paragraphs: &[Paragraph]) -> i32 {
    paragraphs
        .first()
        .and_then(|p| {
            p.controls.iter().find_map(|c| match c {
                Control::SectionDef(d) => Some(section_line_grid(d)),
                _ => None,
            })
        })
        .unwrap_or(0)
}

/// 정수 비례 반올림(`mul_div`) — 0.5 는 0 에서 먼 쪽(한/글 기준값 r6cvpos: −1403 × 50% = −702, 797 × 50% = 399).
pub(crate) fn mul_div(value: i32, num: i32, den: i32) -> i32 {
    let product = i64::from(value) * i64::from(num);
    let den = i64::from(den);
    let half = den / 2;
    let q = if product >= 0 { (product + half) / den } else { (product - half) / den };
    q.clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32
}

/// 격자 g 의 다음 배수로 올림(정확한 배수면 그대로).
pub(crate) fn ceil_to_grid(value: i32, g: i32) -> i32 {
    if g <= 0 {
        return value;
    }
    let n = i64::from(value);
    let g = i64::from(g);
    ((n.div_euclid(g) + i64::from(n.rem_euclid(g) != 0)) * g).clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32
}

// [hwpx-cowork] X1: 줄 배치의 쪽 본문 격자 선행량. 단을 넘어도 띠 원점은 같은 쪽 좌표다.
pub(crate) fn column_alignment(page_body_offset: f64, step: i32, dpi: f64) -> f64 {
    if step <= 0 {
        return 0.0;
    }
    let offset = (page_body_offset * crate::renderer::HWPUNIT_PER_INCH / dpi).round() as i32;
    hwpunit_to_px(ceil_to_grid(offset, step).saturating_sub(offset), dpi)
}

/// [hwpx-cowork] 2026-11-26 R6C: 줄 간격·격자 계산 — 줄 하나의 본체·칸·줄 위 덧붙임(설명은 `LineCell`). 결정 차례:
/// ① 기본 갈래(baseLineSpacingOnLineGrid 꺼짐): 본체 = G(H), 칸 = G(H + S), 덧붙임 = 칸 > H + S 이면 (칸 − (H + S))/2 — 줄 칸을 격자 칸 가운데에.
/// ② baseLineSpacingOnLineGrid 갈래(MS_WORD 묶음): 고정 간격이면 격자를 끄고, 칸 = (간격 값 < 1 ∧ 구역 호환 옵션) 이면 H + S,
///    비율이면 max(G(H), g × 비율/100), 그 밖 max(G(H), H + S); 덧붙임 = 칸 > H 이면 (칸 − H)/2 — 줄 본체를 칸 가운데에.
/// ③ adjustVertPosOfLine(문단 호환 옵션)이면 줄 간격 종류·세로 정렬로 덧붙임을 다시 정한다(P = 칸):
///    비율: 격자 없고 P < H 일 때만 — 글꼴 기준 0.8P − B · 위 0 · 가운데 50%(P − H) · 아래 P − H.
///    고정: 글꼴 기준 0.8P − B · 위 P − H ≥ 1 이면 20% · 가운데 50% · 아래 P − H > 0 이면 80%, 아니면 P − H.
///    최소: (격자 없거나 칸 = H + S) 이고 P > H 이면 P − H. 여백만: 그대로.
/// 한/글 2022 값: r6cgrid(① 550·200·50 — 조판 부호 문단도 같음), r6cvpos(③ 24사례), r6cvposg(② 98 · ③ 797).
pub(crate) fn line_cell(rule: LineGridRule, line: LineGridLine) -> LineCell {
    let h = line.height;
    let natural = h.saturating_add(line.spacing);
    let mut g = rule.grid.max(0);
    let (body, pitch, mut top_extra) = if !rule.base_on_grid {
        let pitch = ceil_to_grid(natural, g);
        let extra = if g > 0 && pitch > natural { (pitch - natural) / 2 } else { 0 };
        (ceil_to_grid(h, g), pitch, extra)
    } else {
        if line.kind == LineSpacingType::Fixed {
            g = 0;
        }
        let body = ceil_to_grid(h, g);
        let pitch = if line.value < 1 && rule.no_grid_at_no_spacing {
            natural
        } else if g == 0 {
            natural
        } else if line.kind == LineSpacingType::Percent {
            body.max(mul_div(g, line.value, 100))
        } else {
            body.max(natural)
        };
        let extra = if g > 0 && pitch > h { (pitch - h) / 2 } else { 0 };
        (body, pitch, extra)
    };
    if rule.adjust_vert_pos {
        let room = pitch - h;
        let baseline_at_80 = || mul_div(pitch, 80, 100) - line.baseline;
        match line.kind {
            LineSpacingType::Percent => {
                if g == 0 && h > pitch {
                    top_extra = match line.valign {
                        0 => baseline_at_80(),
                        1 => 0,
                        3 => room,
                        _ => mul_div(room, 50, 100),
                    };
                }
            }
            LineSpacingType::Fixed => {
                top_extra = match line.valign {
                    0 => baseline_at_80(),
                    1 => if room < 1 { 0 } else { mul_div(room, 20, 100) },
                    3 => if room > 0 { mul_div(room, 80, 100) } else { room },
                    _ => mul_div(room, 50, 100),
                };
            }
            LineSpacingType::Minimum => {
                if (g == 0 || pitch == natural) && pitch > h {
                    top_extra = room;
                }
            }
            LineSpacingType::SpaceOnly => {}
        }
    }
    LineCell { body, pitch, top_extra }
}

// [hwpx-cowork] 2026-11-28 단 K7(결과 그대로): `is_plain_column_text` 는 단 다시 채우기 쪽
// `typeset/section/column_text.rs` 로 옮겼다(몸통 그대로). 옛 이름은 이 다시 내보내기가 살린다.

pub(in crate::renderer::typeset) fn at_height<S: Storage>(
    st: &TypesetState,
    current_height: f64,
    natural: &FormattedParagraph,
    para: &Paragraph,
    paragraphs: &[Paragraph],
    styles: &ResolvedStyleSet,
    dpi: f64,
    storage: &S,
) -> Result<Option<FormattedParagraph>, S::Error> {
    let step = paragraphs_line_grid(paragraphs);
    if step <= 0 {
        return Ok(None);
    }
    let Some(style) = styles.para_styles.get(para.para_shape_id as usize) else {
        return Ok(None);
    };
    let rule = LineGridRule::for_paragraph(step, styles.flow_options, Some(style));
    let hu = |px: f64| crate::renderer::px_to_hwpunit(px, dpi);
    if rule.grid <= 0
        || st.col_count != 1
        || !matches!(style.head_type, HeadType::None)
        || st.current_endnote_flow
        || st.wrap_around_cs >= 0
        || natural.tac_outer_margin_v_px != 0.0
    {
        return Ok(None);
    }
    // [hwpx-cowork] consumes the formatter's natural rows. 2026-12-27: 저장된 세로 위치로 칸을 확인하지 않는다 — 한/글은 그 자리를 읽지 않고 줄마다 칸을 센다(시험지 `b2_grid` 를 다시 저장한 것:
    // 구역 첫 문단이 1,980 만 나아가 떠 있는 표가 450 위에 섰다).
    let uses_stored_lines = !para.lines_are_built()
        && (0..para.line_segs.len()).all(|i| {
            !crate::renderer::composer::line_metrics_regenerated(para, i)
        });
    let mut paint = match &natural.computed_paragraph {
        Some(c) => crate::storage::try_clone(c, storage)?,
        None => crate::renderer::composer::compose_paragraph_in_context_with_storage(
            para, styles, storage,
        )?,
    };
    let px = |v| hwpunit_to_px(v, dpi);
    let ceil_grid = |v: i32| ceil_to_grid(v, step);
    if paint.grid_spacing.is_some() || paint.lines.is_empty()
        || paint.lines.len() != natural.line_count()
        || (uses_stored_lines && paint.lines.len() != para.line_segs.len())
        || paint.lines.iter().enumerate().any(|(i, l)| {
            l.line_height <= 0
                || l.line_height != hu(natural.line_heights[i])
                || l.line_spacing != hu(natural.line_spacings[i])
                || l.line_height.saturating_add(l.line_spacing) <= 0
        })
    {
        return Ok(None);
    }

    let mut heights = storage.vec(paint.lines.len())?;
    let mut spacings = storage.vec(paint.lines.len())?;
    let mut extras = storage.vec(paint.lines.len())?;
    let mut advance = 0.0;
    for line in &mut paint.lines {
        // [hwpx-cowork] 2026-11-26: 줄마다 한 식(`line_cell`) — 본체·칸·줄 위 덧붙임.
        let cell = line_cell(
            rule,
            LineGridLine::of_style(line.line_height, line.line_spacing, line.baseline_distance, style, dpi),
        );
        heights.push(px(cell.body));
        spacings.push(px(cell.pitch - cell.body));
        // 한/글 저장 글높이 1100HU는 그대로이고, 180%의 다음 줄 위끝은 2400HU.
        line.line_spacing = cell.pitch - line.line_height;
        extras.push(cell.top_extra);
        advance += px(cell.pitch);
    }
    // [hwpx-cowork] 2026-11-26 R6C: 문단 위·아래 간격은 기본 갈래만 격자 배수로 올린다(둘째 갈래는 그대로).
    let snap_spacing = |v: i32| if rule.base_on_grid { v } else { ceil_grid(v) };
    let before = snap_spacing(hu(natural.spacing_before));
    // [hwpx-cowork] 2026-11-26 R6C: 첫 줄 위끝을 격자 배수로 올리는 것(카드 A-06 — G(앞 흐름 끝))은 기본 갈래만이다. 둘째 갈래(MS_WORD)는
    // 앞 흐름 끝 그대로 — 한/글 2022 값 r6cvposg: 고정 800 두 줄(끝 1600) 뒤 격자 비율 100 문단 첫 줄 vpos 1600(G 면 2400).
    let lead = if rule.base_on_grid {
        before
    } else {
        hu(column_alignment(current_height, step, dpi)).saturating_add(before)
    };
    let (spacing_before, spacing_after) = (px(lead), px(snap_spacing(hu(natural.spacing_after))));
    paint.grid_spacing = Some((spacing_before, spacing_after));
    paint.line_top_extra = extras;
    let last_gap = *spacings.last().expect("nonempty grid lines");
    Ok(Some(FormattedParagraph {
        exact_reflow_text_box: !uses_stored_lines || natural.exact_reflow_text_box,
        computed_paragraph: Some(paint),
        total_height: spacing_before + advance + spacing_after,
        line_heights: heights,
        line_spacings: spacings,
        spacing_before,
        spacing_after,
        height_for_fit: spacing_before + advance - last_gap,
        tac_outer_margin_v_px: 0.0,
    }))
}

pub(super) fn publish<S: Storage>(
    st: &mut TypesetState,
    index: usize,
    fmt: &FormattedParagraph,
    storage: &S,
) -> Result<(), S::Error> {
    if let Some(comp) = fmt
        .computed_paragraph
        .as_ref()
        .filter(|p| p.grid_spacing.is_some())
    {
        st.record_grid_paragraph_with_storage(index, comp, storage)?;
    }
    Ok(())
}

#[cfg(test)]
mod line_cell_tests {
    //! 고정형 — 2026-11-26 R6C(한국 표준시 10:00 작성). 기대값은 한/글 2022(12.0.0.3146) 한/글 조판 값(줄 기록,
    //! scripts/layout-ref-oracle.py — tests/fixtures/layout/probe_objects_r6c{grid,vpos,vposg}_hangul.json·probe_objects_r5cline_hangul.json).
    //! 쪽 그림·조판 비교가 아니라 줄 간격·격자 계산 한 식의 값 대조다(정수 HU).
    use super::*;

    fn line(height: i32, spacing: i32, baseline: i32, kind: LineSpacingType, value: i32, valign: u8) -> LineGridLine {
        LineGridLine { height, spacing, baseline, kind, value, valign }
    }
    const A: LineGridRule = LineGridRule { grid: 1200, base_on_grid: false, no_grid_at_no_spacing: false, adjust_vert_pos: false };
    const WORD: LineGridRule = LineGridRule { grid: 0, base_on_grid: true, no_grid_at_no_spacing: true, adjust_vert_pos: true };

    #[test]
    fn hwp201x_grid_centres_line_pitch() {
        use LineSpacingType::*;
        // r5cline·r6cgrid: 11pt 180%·118%·100%, 그림 3000 줄, 고정 800.
        for (l, pitch, extra) in [
            (line(1100, 880, 935, Percent, 180, 0), 2400, 210),
            (line(3000, 880, 2550, Percent, 180, 0), 4800, 460),
            (line(1100, 200, 935, Percent, 118, 0), 2400, 550),
            (line(3000, 200, 2550, Percent, 118, 0), 3600, 200),
            (line(1100, 0, 935, Percent, 100, 0), 1200, 50),
            (line(1100, -300, 935, Fixed, 800, 0), 1200, 200),
        ] {
            let cell = line_cell(A, l);
            assert_eq!((cell.pitch, cell.top_extra), (pitch, extra), "{l:?}");
        }
        // 격자 끔(r6cgrid r6c-n-*): 칸 = H + S, 덧붙임 0.
        let off = LineGridRule { grid: 0, ..A };
        assert_eq!(line_cell(off, line(1100, 200, 935, Percent, 118, 0)), LineCell { body: 1100, pitch: 1300, top_extra: 0 });
    }

    #[test]
    fn adjust_vert_pos_of_line_distributes_room() {
        use LineSpacingType::*;
        // r6cvpos(MS_WORD, 격자 끔): H 2203·B 1409. 세로 정렬 글꼴 기준·위·가운데·아래.
        let cases = [
            (Percent, 80, -440, [1, 0, -220, -440]),
            (Percent, 160, 1320, [0, 0, 0, 0]),
            (Fixed, 800, -1403, [-769, 0, -702, -1403]),
            (Fixed, 3000, 797, [991, 159, 399, 638]),
            (Minimum, 3000, 797, [797, 797, 797, 797]),
            (SpaceOnly, 600, 600, [0, 0, 0, 0]),
        ];
        for (kind, value, spacing, want) in cases {
            for (valign, &w) in want.iter().enumerate() {
                let baseline = [1409, 0, 1101, 2203][valign];
                let cell = line_cell(WORD, line(2203, spacing, baseline, kind, value, valign as u8));
                assert_eq!(cell.top_extra, w, "{kind:?} {value} valign {valign}");
            }
        }
    }

    #[test]
    fn word_line_grid_branch() {
        use LineSpacingType::*;
        //
        //
        let grid = LineGridRule { grid: 1200, ..WORD };
        for (kind, value, spacing, valign, baseline, pitch, extra) in [
            (Percent, 100, 0, 0, 1409, 2400, 98),
            (Percent, 80, -440, 2, 1101, 2400, 98),
            (Percent, 180, 1760, 0, 1409, 2400, 98),
            (Fixed, 800, -1403, 0, 1409, 800, -769),
            (Fixed, 3000, 797, 2, 1101, 3000, 399),
            (Minimum, 3000, 797, 0, 1409, 3000, 797),
        ] {
            let cell = line_cell(grid, line(2203, spacing, baseline, kind, value, valign));
            assert_eq!((cell.pitch, cell.top_extra), (pitch, extra), "{kind:?} {value}");
        }
    }
}
