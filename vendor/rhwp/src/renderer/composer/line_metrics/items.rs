//! [hwpx-cowork] 2026-11-28 줄 메트릭 K3b(구조 정리 1단계 — 결과 그대로): `composer/line_breaking.rs` 에서 옮긴 줄 메트릭 몫
//!
//! 모듈 자리는 `composer::line_breaking` 의 하위 모듈(`line_breaking.rs` 의 `#[path]`) — 몸통은 옮기기만 했다:
//! 보이는 범위를 그대로 두려고 `fn`→`pub(super) fn`, `pub(super)`→`pub(in crate::renderer::composer)`,
//! 이 파일에서만 보이던 구조체·칸·메서드 → `pub(super)`, 몸통의 `super::`(composer)→`super::super::` 로만 적었다.
//! 예전 이름은 `line_breaking` 의 glob 다시 내보내기가 살린다.

use super::*;

/// 문단이 참조하는 글자모양 중 가장 큰 글꼴 크기(px). 글자모양이 없으면 None.
///
/// 글자가 없는 문단(글자처럼 취급되는 표·그림만 든 문단)은 줄에 글자 폭이 없어 `max_font_size` 가
/// 0 으로 떨어지고, 그러면 줄간격 기준이 12px 하드코딩으로 내려간다. 한컴은 그 문단의
/// 글자모양 높이를 그대로 줄간격 기준으로 쓴다(실측: 14pt 문단 표 줄 spacing 912 HU, 12px 폴백은 585).
/// [hwpx-cowork] 글자 없이 줄 바꿈(Shift+Enter)만 있는 줄의 글자 크기 = 그 줄 바꿈 글자의 글자모양 크기.
/// 한/글 실측(재수강 분석보고서 표 54개, 2026-10-29): `[자리차지 표][줄 바꿈](1pt) + 주: …(9pt)` 문단의 첫 줄은
/// textheight 100·spacing 12 이고 다음 줄은 vertpos + 112 에 온다 — 표 바로 아래에 주석이 붙는다. 문단에서 가장 큰
/// 글자(9pt)로 재면 이 줄이 900+92 를 차지해 표와 주석 사이에 한 줄(약 13px)이 빈다.
pub(super) fn line_break_char_font_size_px(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    lb: &LineBreakResult,
) -> Option<f64> {
    // [hwpx-cowork] 마지막 Shift+Enter가 만든 빈 물리 줄도 그 위치의 글자
    // 모양을 쓴다. 문단 최대 크기로 폴백하면 앞의 20pt 머리말 앵커가
    // 10pt 마지막 빈 줄까지 키운다. 명시적인 끝 위치의 run 모양도 보존한다.
    let char_index = if lb.has_line_break && lb.end_idx > lb.start_idx {
        lb.end_idx - 1
    } else if lb.start_idx == lb.end_idx
        && lb.start_idx > 0
        && para.text.chars().nth(lb.start_idx - 1) == Some('\n')
    {
        lb.start_idx
    } else {
        return None;
    };
    let utf16 = char_index_to_utf16_offset(para, char_index);
    let id = crate::renderer::composer::find_active_char_shape(&para.char_shapes, utf16);
    styles
        .char_styles
        .get(id as usize)
        .map(|style| style.font_size)
        .filter(|fs| *fs > 0.0)
}

/// [hwpx-cowork] 2026-12-01 줄 항목 하나의 글자 높이 근거: 원시 자리 `utf16_pos` 의 항목(글자·조판 부호·문단 끝 표지)은
/// 그 자리를 덮는 글자 모양 참조(`find_active_char_shape`)의 크기를 줄 높이에 낸다. 문단 단위 최댓값
/// [`paragraph_font_size_px`](항목을 가진 참조만 — 같은 규칙을 참조 쪽에서 셈)와 줄 단위 부호 항목
/// [`marker_item_char_font_sizes_with_storage`]가 이 규칙을 같이 쓴다.
pub(crate) fn item_font_size_px(para: &Paragraph, styles: &ResolvedStyleSet, utf16_pos: u32) -> Option<f64> {
    let id = find_active_char_shape(&para.char_shapes, utf16_pos);
    styles
        .char_styles
        .get(id as usize)
        .map(|style| style.font_size)
        .filter(|fs| *fs > 0.0)
}

pub(crate) fn paragraph_font_size_px(para: &Paragraph, styles: &ResolvedStyleSet) -> Option<f64> {
    // [hwpx-cowork] 2026-11-30 mwtyja: 줄 지표는 줄에 놓인 항목(글자·조판 부호·문단 끝 표지)마다 그 항목의
    // 글자 모양 높이로 정한다. 그래서 **항목을 하나라도 가진 글자 모양 참조만** 고른다: 참조 k 가 가진 원시 자리는
    // [k 의 시작, k+1 의 시작) ∩ [0, char_count) 이고, 문단 끝 표지(char_count − 1)는 마지막 참조가 가진다. 같은 자리에서 바로
    // 다음 참조로 덮이는 빈 run 의 모양은 항목이 없어 고르지 않는다. 한/글 2022 줄 기록 mwtyja9x90f1e0 구역 0 문단 2
    // ([빈 run 14pt][글자처럼 표 run 11pt]): 줄 간격 660(= 1100 × 60%), 종전 엔진 840(빈 run 1400 × 60%) — 뒤 18줄 +184.
    // 남은 일: 줄 지표는 줄마다 그 줄의 항목으로 정해지는데 이 함수는 문단 단위(모든 줄의 항목) 최댓값이다.
    let end = para.char_count.max(1);
    let owns_item = |index: usize| {
        let start = para.char_shapes[index].start_pos;
        let next = para.char_shapes.get(index + 1).map_or(end, |next| next.start_pos.min(end));
        start < next
    };
    let owning: Vec<_> = (0..para.char_shapes.len())
        .filter(|&index| owns_item(index))
        .map(|index| &para.char_shapes[index])
        .collect();
    let shapes: Box<dyn Iterator<Item = &crate::model::paragraph::CharShapeRef>> = if owning.is_empty() {
        Box::new(para.char_shapes.iter())
    } else {
        Box::new(owning.into_iter())
    };
    shapes
        .filter_map(|cs| styles.char_styles.get(cs.char_shape_id as usize))
        .map(|style| style.font_size)
        .filter(|fs| *fs > 0.0)
        .fold(None, |acc: Option<f64>, fs| {
            Some(acc.map_or(fs, |a| a.max(fs)))
        })
}

/// 표시되지 않는 문단 끝 문자도 마지막 줄의 글자모양 높이를 소유한다.
/// 문자 수는 확장 제어를 포함한 원본 UTF-16 축이므로 표시 문자열 길이로 대신하지 않는다.
pub(crate) fn paragraph_end_font_size_px(para: &Paragraph, styles: &ResolvedStyleSet) -> f64 {
    let Some(end_pos) = para.char_count.checked_sub(1) else {
        return 0.0;
    };
    let id = find_active_char_shape(&para.char_shapes, end_pos);
    styles
        .char_styles
        .get(id as usize)
        .map(|style| style.font_size)
        .unwrap_or(0.0)
}

/// 비-글자취급 개체(표·그림·도형)의 기준 문자 위치(텍스트 문자 인덱스)와 그 문자의 글꼴 크기(px).
///
/// 개체가 글자처럼 흐르지 않아도 기준 문자는 문단 텍스트의 한 글자이고, 한컴은 그 글자의
/// 글자모양을 줄 높이에 넣는다. 한컴 저장본에서 첫 줄의 개체 기준 문자 글자모양이 그 줄의
/// 다른 글자보다 클 때 저장 줄 높이는 언제나 기준 문자 쪽 크기다(`samples/`·10k 코퍼스 HWP
/// 표본 스캔 11/11, 반례 0 — 예: 1600/1200 → 1600, 2000/1400 → 2000). 기준 문자가 더 작으면
/// 텍스트 크기가 남는다(71건). 글자처럼 취급하는 개체는 개체 높이로 줄을 만드는 별도 경로가
/// 소유한다.
pub(super) fn floating_anchor_char_font_sizes(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
) -> Vec<(usize, f64)> {
    match floating_anchor_char_font_sizes_with_storage(para, styles, &crate::storage::Unbounded) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(crate) fn floating_anchor_char_font_sizes_with_storage<S: crate::storage::Storage>(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    storage: &S,
) -> Result<Vec<(usize, f64)>, S::Error> {
    Ok({
        if para.controls.is_empty() || para.char_shapes.is_empty() {
            return Ok(Vec::new());
        }
        let text_positions = para.try_control_text_positions(storage)?;
        let utf16_positions = para.control_utf16_positions_with_storage(storage)?;
        storage.collect(
            para.controls
                .iter()
                .zip(text_positions)
                .zip(utf16_positions)
                .filter(|((ctrl, _), _)| match ctrl {
                    Control::Table(table) => !table.common.treat_as_char,
                    Control::Picture(pic) => !pic.common.treat_as_char,
                    Control::Shape(shape) => !shape.common().treat_as_char,
                    // [hwpx-cowork] 한/글 2022 실측: 머리말/꼬리말 앵커도 글자 상자를 소유한다.
                    Control::Header(_) | Control::Footer(_) => true,
                    _ => false,
                })
                .filter_map(|((_, text_pos), utf16_pos)| {
                    let id = find_active_char_shape(&para.char_shapes, utf16_pos);
                    styles
                        .char_styles
                        .get(id as usize)
                        .map(|style| style.font_size)
                        .filter(|fs| *fs > 0.0)
                        .map(|fs| (text_pos, fs))
                }),
        )?
    })
}

/// [hwpx-cowork] 2026-12-19 글자처럼 취급한 표·그림·수식 run 의 글자 모양 크기(px) — 그 개체가 든 줄의 **줄 간격 기준**에만 든다
/// (줄 높이는 개체 차지 높이·글자 항목이 정한다). 반환 = (텍스트 문자 인덱스, UTF-16 원시 자리, 크기).
/// 한/글 2022 실측 시험지 e2objrun(문단 180%, 글 10pt): [글][그림 3000×1000 run 17pt][글] → 줄 1000·간격 1360(17pt — 높이는 그대로),
/// [그림 run 17pt][글] 같음, [표 20000×1500 run 15pt][빈칸 10pt]·[표 run 15pt][글]·[글][표 run 15pt][글] → 1500·1200(15pt), [글][수식 run 17pt][글]
/// → 1500·1360, 대조 [그림 run 1pt][글 17pt] → 1700·1360. 개체가 제 줄로 넘어간 문단([글][단보다 넓은 표 run 15pt][문단 끝 10pt])은
/// 글 줄 1000·800, 표 줄 3000·1200 — 개체 run 은 개체가 든 줄에만. 말뭉치(2단계 한/글 재저장): 30-1 p26 [표 run 15pt][' ' 14pt] 160%
/// → 간격 900, 25-1 p248 [글 12pt][수식 run 18pt]×3 → 1080. 도형·양식 개체는 재지 않아 넣지 않는다.
pub(crate) fn tac_object_run_font_sizes_with_storage<S: crate::storage::Storage>(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    storage: &S,
) -> Result<Vec<(usize, u32, f64)>, S::Error> {
    if para.controls.is_empty() || para.char_shapes.is_empty() {
        return Ok(Vec::new());
    }
    let text_positions = para.try_control_text_positions(storage)?;
    let utf16_positions = para.control_utf16_positions_with_storage(storage)?;
    storage.collect(
        para.controls
            .iter()
            .zip(text_positions)
            .zip(utf16_positions)
            .filter(|((ctrl, _), _)| tac_object_run_control(ctrl))
            .filter_map(|((_, text_pos), utf16_pos)| {
                item_font_size_px(para, styles, utf16_pos).map(|fs| (text_pos, utf16_pos, fs))
            }),
    )
}

/// [hwpx-cowork] 2026-12-19 `tac_object_run_font_sizes_with_storage` 이 세는 개체 — 글자처럼 취급한 표·그림·수식(실측한 종류).
pub(crate) fn tac_object_run_control(control: &Control) -> bool {
    match control {
        Control::Table(table) => table.common.treat_as_char,
        Control::Picture(picture) => picture.common.treat_as_char,
        Control::Equation(equation) => equation.common.treat_as_char,
        _ => false,
    }
}

/// [hwpx-cowork] 2026-12-19 글자 크기 `font_px` 를 기준으로 한 줄 간격(HU) — 틀·스칼라 줄 짓기와 같은 식(`frame_metrics_for_line`).
pub(crate) fn line_spacing_for_font_px(
    line_spacing_type: LineSpacingType,
    line_spacing_value: f64,
    font_px: f64,
    dpi: f64,
) -> i32 {
    super::line_spacing::spacing(
        line_spacing_type,
        line_spacing_value,
        font_size_to_line_height(font_px, dpi).max(1),
        dpi,
    )
}

/// [hwpx-cowork] 2026-11-30 Z-ctrlrun-height: 줄 나눔에서 폭 0 으로 지나가는 부호 항목(구역 정의·단 정의·필드 시작)의
/// 자리(텍스트 문자 인덱스)와 그 자리 글자 모양 크기(px). 줄 높이에는 줄에 놓인 항목마다 그 항목의 글자 모양 높이가
/// 든다 — 폭 0 인 부호도 줄의 항목이다. 한/글 2022 줄 기록(사용자 문서, 글은 옮기지 않음):
/// mwepphsad88f56·mwqbi1v881f95f 구역 0 문단 0 = [구역·단 정의만 든 17pt run][12pt·11pt 글] → 줄 높이 1700(엔진 1200·1100,
/// 뒤 줄 모두 −900·−1080), mwk6n90e88937c 문단 0 = [메모 필드 시작만 든 16pt run][10pt 글] → 1600(엔진 1000).
/// 개체 기준 문자(`floating_anchor_char_font_sizes`)와 따로 둔다 — 그 목록은 '앵커 + 줄 바꿈만 있는 줄' 규칙도 읽는다.
/// [hwpx-cowork] 2026-12-18 고른 부호 = 줄 항목 부호 판정 하나(`control_is_line_marker_item`) — 종전 목록(구역·단 정의·필드)에
/// 빠져 있던 쪽 번호 위치·책갈피 등도 실측으로 든다(그 판정의 주석).
pub(crate) fn marker_item_char_font_sizes_with_storage<S: crate::storage::Storage>(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    storage: &S,
) -> Result<Vec<(usize, f64)>, S::Error> {
    if para.controls.is_empty() || para.char_shapes.is_empty() {
        return Ok(Vec::new());
    }
    let text_positions = para.try_control_text_positions(storage)?;
    let utf16_positions = para.control_utf16_positions_with_storage(storage)?;
    storage.collect(
        para.controls
            .iter()
            .zip(text_positions)
            .zip(utf16_positions)
            .filter(|((ctrl, _), _)| control_is_line_marker_item(ctrl))
            .filter_map(|((_, text_pos), utf16_pos)| {
                item_font_size_px(para, styles, utf16_pos).map(|fs| (text_pos, fs))
            }),
    )
}

/// [hwpx-cowork] 2026-12-18 줄 항목 부호(`control_is_line_marker_item`)의 원시 자리(UTF-16)와 그 자리 글자 모양 크기(px) — 줄(행)의
/// 원시 범위와 견주는 틀 채우기(`line_build.rs`)용. 그 길은 개체를 U+FFFC 토큰으로 바꾼 투영 문단의 글자 축으로 줄을 짓고, 토큰으로
/// 두지 않는 부호(구역·단 정의·필드)는 그 축에 자리가 없어 원래 문단의 원시 축으로 센다.
pub(crate) fn marker_item_utf16_font_sizes_with_storage<S: crate::storage::Storage>(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    storage: &S,
) -> Result<Vec<(u32, f64)>, S::Error> {
    if para.controls.is_empty() || para.char_shapes.is_empty() {
        return Ok(Vec::new());
    }
    let utf16_positions = para.control_utf16_positions_with_storage(storage)?;
    storage.collect(
        para.controls
            .iter()
            .zip(utf16_positions)
            .filter(|(ctrl, _)| control_is_line_marker_item(ctrl))
            .filter_map(|(_, utf16_pos)| item_font_size_px(para, styles, utf16_pos).map(|fs| (utf16_pos, fs))),
    )
}

/// `range` 줄에 놓인 개체 기준 문자의 가장 큰 글꼴 크기(px). 문단 끝 기준 문자는 마지막 줄 소속이다.
pub(super) fn floating_anchor_font_size_px(
    anchors: &[(usize, f64)],
    range: Range<usize>,
    is_last_line: bool,
    text_len: usize,
) -> f64 {
    anchors
        .iter()
        .filter(|(pos, _)| range.contains(pos) || (is_last_line && *pos == text_len))
        .map(|(_, fs)| *fs)
        .fold(0.0, f64::max)
}

/// [#8167] 글자처럼 취급한 도형이 줄에서 차지하는 상자(HU) — 도형 크기에 바깥 여백을 더한다.
/// 한/글 저장 줄은 이 상자 높이를 줄 높이로 쓴다(samples HWPX 의 바깥 여백 있는 글자처럼
/// 사각형 78줄 전부 `vertsize = 높이 + 위 + 아래 여백`). 배치도 같은 상자로 줄 안 폭과
/// 기준선 자리를 센다(`tac_object_outer_margins_px`).
///
/// [hwpx-cowork] 2026-11-17 위/아래 캡션도 그 줄의 점유 높이다 — 그림(`picture_flow_extra_height_hu`)과 같은 규칙
/// (`tac_caption_extra_height_hu`). 한/글 2022 재저장 X08(글자처럼 차트 38268×17008, 아래 캡션 간격 850·10pt 한 줄)의
/// 그 줄 vertsize 18958 = 17008 + 850 + 1100(캡션 줄 높이, 마지막 줄 줄간격 제외), baseline 16114 = 0.85 × 18958.
/// 배치(`inline_shape_box_height`·`tac_object_box_height_px`)는 이미 같은 상자를 쓰고 있었다 — 줄 높이만 캡션을 빠뜨려
/// 뒤 문단이 캡션 몫(1950HU)만큼 올라오고 캡션이 다음 줄과 겹쳐 그려졌다. 왼/오른쪽 캡션은 높이를 늘리지 않는다.
pub(super) fn tac_shape_box_hu(shape: &crate::model::shape::ShapeObject) -> (i32, i32) {
    let common = shape.common();
    let margin = &common.margin;
    // [hwpx-cowork] 2026-11-25: 평행 그림자가 도형 상자 밖으로 나간 몫도 차지 상자(줄 폭·높이)에 든다.
    // 한/글 2022 실측(tacobj·tacobj2·tacobj3, 사각형 20000×3000 + 11pt): 오른아래 600 → 줄 4200·뒤 그림 x +1200,
    // 왼위 −600 → 4200·x +1200, 왼위 +600 → 3000·x 그대로.
    let (shadow_l, shadow_r, shadow_t, shadow_b) = shape.shadow_extent_hu();
    (
        // [hwpx-cowork] 2026-11-24 왼/오른 캡션 폭 + 간격도 줄의 폭(`tac_caption_extra_width_hu`).
        (shape.flow_width_hu() + i32::from(margin.left) + i32::from(margin.right))
            .saturating_add(tac_caption_extra_width_hu(shape.caption()))
            .saturating_add(shadow_l + shadow_r),
        (shape.flow_height_hu() + i32::from(margin.top) + i32::from(margin.bottom))
            .saturating_add(tac_caption_extra_height_hu(shape.caption()))
            .saturating_add(shadow_t + shadow_b),
    )
}

pub(super) fn inline_control_line_height_hwp(para: &Paragraph) -> Option<i32> {
    para.controls
        .iter()
        .filter_map(|ctrl| match ctrl {
            Control::Picture(pic) if pic.common.treat_as_char => {
                Some(super::super::inline_picture_occupied_size_hu(pic).1)
            }
            Control::Shape(shape) if shape.common().treat_as_char => {
                Some(tac_shape_box_hu(shape).1)
            }
            Control::Table(table) if table.common.treat_as_char => Some(table.seat_height() as i32),
            // [hwpx-cowork] 2026-11-04 수식 줄 높이 = sz.height + 바깥 여백 위·아래(한/글 실측).
            Control::Equation(eq) if eq.common.treat_as_char => {
                Some(crate::renderer::equation::flow_occupied_metrics_hwp(eq).1)
            }
            Control::Form(form) if form.common.treat_as_char => Some(form_occupied_size_hwp(form).1),
            _ => None,
        })
        .filter(|height| *height > 0)
        .max()
}

/// [hwpx-cowork] 2026-11-04 수식이 든 줄의 기준선: 둘레 글자 기준선, 수식 기준선, (수식 아닌 글자처럼 개체가
/// 글자보다 높으면) 그 개체 높이의 85%(종전 규칙) 가운데 큰 것.
pub(super) fn combined_equation_row_baseline(
    text_baseline: i32,
    text_line_height: i32,
    other_object_height: i32,
    equation_baseline: i32,
) -> i32 {
    let object_baseline = if other_object_height > text_line_height {
        baseline_distance_hwp(other_object_height)
    } else {
        0
    };
    text_baseline.max(object_baseline).max(equation_baseline)
}

#[derive(Clone, Copy, Default)]
pub(super) struct InlineRowMetrics {
    pub(super) height: i32,
    pub(super) height_without_intrinsic_ascent: i32,
    pub(super) intrinsic_ascent: Option<i32>,
    pub(super) spacing_height: Option<i32>,
}

impl InlineRowMetrics {
    pub(super) fn include(&mut self, height: i32, ascent: Option<i32>, spacing_height: Option<i32>) {
        self.height = self.height.max(height);
        self.intrinsic_ascent = self.intrinsic_ascent.max(ascent);
        self.spacing_height = self.spacing_height.max(spacing_height);
        if ascent.is_none() {
            self.height_without_intrinsic_ascent = self.height_without_intrinsic_ascent.max(height);
        }
    }

    // [hwpx-cowork] X1: each item contributes its occupied height,
    // baseline and spacing height. The line takes independent maxima and
    // adds the text descender once when an object extends a bottom-aligned row.
    pub(super) fn finish(
        self,
        mut row: FrameRowMetrics,
        has_text: bool,
        bottom_object_baseline: bool,
        alignment: u8,
        spacing_type: LineSpacingType,
        spacing_value: f64,
        dpi: f64,
    ) -> FrameRowMetrics {
        let text_height = row.line_height;
        let text_ascent = row.baseline_distance;
        let mut height = text_height.max(self.height);
        if bottom_object_baseline && has_text && text_height < height {
            height = height.saturating_add(text_height.saturating_sub(text_ascent));
        }
        let object_ascent = if bottom_object_baseline {
            self.height_without_intrinsic_ascent
        } else {
            baseline_distance_hwp(self.height_without_intrinsic_ascent)
        };
        row.line_height = height;
        row.text_height = height;
        row.baseline_distance = match alignment {
            1 => 0,
            2 => height / 2,
            3 => height,
            _ => text_ascent.max(object_ascent).max(self.intrinsic_ascent.unwrap_or(0)),
        };
        let spacing_height = if spacing_type == LineSpacingType::Percent {
            text_height.max(self.spacing_height.unwrap_or(0))
        } else {
            height
        };
        // [hwpx-cowork] 2026-11-28 줄 메트릭 K8: 줄 메트릭 들머리(K5m)로 — 결과 그대로.
        row.line_spacing = line_spacing::spacing(spacing_type, spacing_value, spacing_height, dpi);
        row
    }
}

pub(super) fn row_has_visible_text(chars: &[char]) -> bool {
    chars.iter().any(|ch| !ch.is_whitespace() && !ch.is_control() && *ch != '\u{fffc}')
}

/// [hwpx-cowork] 2026-11-04 글자처럼 양식의 몫 = sz + 바깥 여백(음수 0) — 한/글 실측(var-sweep forms form1·2:
/// 줄 높이 = sz.height + 위 + 아래, 줄 폭 차지 = sz.width + 좌 + 우).
pub(super) fn form_occupied_size_hwp(form: &crate::model::control::FormObject) -> (i32, i32) {
    let m = &form.common.margin;
    (
        (form.width as i32)
            .saturating_add(i32::from(m.left).max(0))
            .saturating_add(i32::from(m.right).max(0)),
        (form.height as i32)
            .saturating_add(i32::from(m.top).max(0))
            .saturating_add(i32::from(m.bottom).max(0)),
    )
}

/// 수식이 아닌 글자처럼 개체의 가장 큰 줄 높이(없으면 0).
pub(super) fn non_equation_inline_height_hwp(para: &Paragraph) -> i32 {
    para.controls
        .iter()
        .filter(|control| !matches!(control, Control::Equation(_)))
        .filter_map(|control| inline_control_size_hwp(control).map(|(_, h)| h))
        .max()
        .unwrap_or(0)
}

/// [hwpx-cowork] 2026-11-04 한/글: 글자처럼 수식이 든 줄의 기준선 = max(둘레 글자 기준선, 위 여백 + sz.height ×
/// baseLine%). 줄 높이와 따로 정해진다(baseLine 150 이면 기준선이 줄 높이 아래 — 앞뒤 글이 줄 밖으로 내려감,
/// var-sweep equation s1_1·s1_7 baseLine 25/50/100/150/1000). `range` 가 None 이면 문단 전체.
pub(super) fn inline_equation_baseline_hwp(para: &Paragraph, range: Option<Range<usize>>, text_len: usize) -> Option<i32> {
    para.controls
        .iter()
        .zip(para.control_text_positions())
        .filter_map(|(control, position)| match control {
            Control::Equation(eq) if eq.common.treat_as_char => {
                let on_line = range.as_ref().map_or(true, |r| {
                    r.contains(&position) || (r.end == text_len && position >= text_len)
                });
                on_line.then(|| crate::renderer::equation::flow_occupied_metrics_hwp(eq).2)
            }
            _ => None,
        })
        .max()
}

pub(super) fn inline_control_size_hwp(ctrl: &Control) -> Option<(i32, i32)> {
    match inline_control_size_hwp_with_storage(ctrl, &crate::storage::Unbounded) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(crate) fn inline_control_size_hwp_with_storage<S: crate::storage::Storage>(
    ctrl: &Control,
    storage: &S,
) -> Result<Option<(i32, i32)>, S::Error> {
    Ok({
        let (width, height) = match ctrl {
            Control::Picture(pic) if pic.common.treat_as_char => {
                super::super::inline_picture_occupied_size_hu(pic)
            }
            Control::Shape(shape) if shape.common().treat_as_char => tac_shape_box_hu(shape),
            Control::Table(table) if table.common.treat_as_char => {
                // [#5785 후속] 선언 폭 우선 — 원시 열 합은 행별 구획이 다른 표에서 과대집계된다.
                let width = table.flow_width_hu_with_storage(storage)? as i32;
                (width, table.seat_height() as i32)
            }
            // [hwpx-cowork] 한/글 2022 실측: 수식·양식은 바깥 여백 포함, 한 축이 0이어도 나머지 축 점유.
            Control::Equation(eq) if eq.common.treat_as_char => {
                let (width, height, _) = crate::renderer::equation::flow_occupied_metrics_hwp(eq);
                (width, height)
            }
            Control::Form(form) if form.common.treat_as_char => form_occupied_size_hwp(form),
            _ => return Ok(None),
        };

        let keeps_one_axis = matches!(ctrl, Control::Form(_) | Control::Equation(_));
        if (width > 0 && height > 0) || (keeps_one_axis && (width > 0 || height > 0)) {
            Some((width.max(0), height.max(0)))
        } else {
            None
        }
    })
}

/// [hwpx-cowork] 2026-11-30 mwoip 첫 갈림: 폭·높이가 없어도 줄에 놓인 항목인 조판 부호.
///
///   넘쳐도 줄에 넣는 첫 항목 자리는 줄의 첫 원시 자리뿐이다 —
///   그래서 이 부호 뒤의 넘치는 글자처럼 개체는 폭 판정을 받아 그 앞에서 줄이 끊긴다(부호만 든 줄은 글자 높이로 쌓인다).
/// - 빠짐: 구역 정의·단 정의 — 문단 앞머리의
///   구역·단 정의 부호는 줄의 첫 자리로 세지 않는다(그 뒤 넓은 표도 같은 줄). 머리말·꼬리말은 인라인 틀 입력이 따로 폭 0 토큰으로 둔다.
/// - 실측: 한/글 2022 줄 기록 `tests/fixtures/layout/probe_objects_tallline_hangul.json`(감추기 + 바깥 폭 단+2 표 → 줄
///   [0,8) 감추기만 · [8,…) 표; 표가 줄 첫 항목·폭 안 표·높이만 넘친 표는 한 줄)·`probe_objects_tallline2_hangul.json`
///   (새 번호·쪽 번호 위치·책갈피·감추기 둘 = 같은 규칙; 부호 뒤 긴 낱말·글은 빈 줄 없이 글자 단위) · 구역 첫 문단
///   [secd][cold][넓은 표][글] 변형( — 줄 0 = [0,24)).
/// 줄 짓기의 두 길(개체만 든 문단의 합성 줄 `line_build/reflow.rs`, 인라인 틀 입력 `line_breaking/inline_frame_input.rs`)과
/// 줄 높이(`typeset/paragraph/format.rs` 안내 줄 판정)가 이 한 판정을 쓴다.
pub(crate) fn control_is_zero_width_line_item(control: &Control) -> bool {
    matches!(
        control,
        Control::PageHide(_)
            | Control::PageNumberPos(_)
            | Control::PageNumCtrl(_)
            | Control::NewNumber(_)
            | Control::Bookmark(_)
            // [hwpx-cowork] upstream v0.9.2 #9518: 찾아보기 표지도 같은 폭 0 줄 항목이다 — 한/글 2022 
            // `indexmark_only_wide_table`(표지 + 단보다 넓은 TAC 표, 글 없음): 줄 0 = 표지만(글자 높이), 표는 다음 줄.
            | Control::IndexMark(_)
    )
}

/// [hwpx-cowork] 2026-12-19 글 없는 개체 문단의 줄 나눔·줄 소유 물음의 표지 — 폭 0 줄 항목 부호(`control_is_zero_width_line_item`)
/// + 머리말·꼬리말 정의 부호. 머리말·꼬리말도 본문에 8 유닛 자리를 차지하는 폭 0 줄 내용이라, 그 뒤 남은 폭에 들지 않는 글자처럼
/// 개체는 다음 줄로 가고 부호만 든 줄이 글자 높이로 남는다(인라인 틀 입력 `inline_frame_input` 은 이미 같은 토큰으로 둔다).
/// 한/글 2022 실측 시험지 e2tacctl(-wide)([꼬리말·머리말 부호][단보다 넓은 TAC 표 42000 + 바깥 여백 566 > 42520], 문단 180%·11pt):
/// 줄 0 = 부호만(textpos 0, 글 높이 1100·간격 880), 줄 1 = 표(textpos 8, vpos 위 간격 + 1980) — 감추기 부호와 같다. 말뭉치 18-2
/// 2단계 p1011(꼬리말 + 표 42454 + 바깥 282 > 42520 — 한/글 줄 0 = 1300·780, 표 줄 2580). 줄 높이·간격 기준(`control_is_line_marker_item`)
/// 에는 넣지 않는다 — 글줄과 함께 든 머리말·꼬리말 부호의 높이는 실측하지 않았다.
pub(crate) fn control_is_row_marker(control: &Control) -> bool {
    matches!(control, Control::Header(_) | Control::Footer(_)) || control_is_zero_width_line_item(control)
}

/// [hwpx-cowork] 2026-12-18 줄 항목 부호 — 그 자리 글자 모양의 높이가 그 줄의 높이·줄 간격 기준에 드는 폭 0 조판 부호(줄 집계 ←
/// item_metrics: 줄에 놓인 항목마다 그 항목의 글자 모양 높이). 줄 나눔 물음(`control_is_zero_width_line_item` — 문단 앞머리 구역·단 정의는
/// 첫 위치 표지가 건너뛴다)과 다른 물음이다: 구역·단 정의도 줄의 항목이라 높이·간격에는 든다.
/// 한/글 2022 실측 `probe_objects_lineitems`(글자 모양 8 을 본뜬 15·17pt 부호 run, 문단 180%): 글줄 [쪽 번호 위치·책갈피·단 정의
/// 17pt][10pt 글] → 줄 1700·간격 1360(종전 엔진 1000·800 — 단 정의는 종전부터 같음), [글][쪽 번호 위치 17pt][글] 도 같음; 그림 줄
/// [단 정의·쪽 번호 위치·책갈피 15pt][그림 1pt]·[그림 1pt][쪽 번호 위치 15pt] → 간격 1200(= 1500 × 80%, 종전 엔진 단 정의 80);
/// 표 줄 [쪽 번호 위치 15pt][표 1pt] → 1200. 종전 실측: 구역·단 정의·필드 시작(Z-ctrlrun-height), 쪽 감추기(tallline).
/// 글줄 짓기(`marker_item_char_font_sizes_with_storage`)·개체만 든 문단의 합성 줄(`line_build/reflow.rs`)·그리기 계획
/// (`inline_flow.rs`)이 이 한 판정을 쓴다.
pub(crate) fn control_is_line_marker_item(control: &Control) -> bool {
    matches!(control, Control::SectionDef(_) | Control::ColumnDef(_) | Control::Field(_))
        || control_is_zero_width_line_item(control)
}

/// 줄의 점유 상자는 표 본체와 바깥 여백을 함께 포함한다.
/// 별도 줄의 너비 판정과 같은 줄의 높이 발행이 동일한 메트릭을 소비한다.
pub(super) fn inline_control_occupied_size_hwp(
    control: &Control,
    styles: &ResolvedStyleSet,
    dpi: f64,
) -> Option<(i32, i32)> {
    match inline_control_occupied_size_hwp_with_storage(
        control,
        styles,
        dpi,
        &crate::storage::Unbounded,
    ) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(crate) fn inline_control_occupied_size_hwp_with_storage<S: crate::storage::Storage>(
    control: &Control,
    styles: &ResolvedStyleSet,
    dpi: f64,
    storage: &S,
) -> Result<Option<(i32, i32)>, S::Error> {
    Ok({
        if let Control::Table(table) = control {
            if let Some(measured) =
                super::super::measured_reflow_inline_table_with_storage(table, styles, dpi, storage)?
            {
                let Some(width) = i32::try_from(table.flow_width_hu_with_storage(storage)?)
                    .ok()
                    .map(|width| {
                        width
                            .saturating_add(i32::from(table.outer_margin_left))
                            .saturating_add(i32::from(table.outer_margin_right))
                            // [hwpx-cowork] 2026-11-24 왼/오른 캡션 폭 + 간격(`tac_caption_extra_width_hu`).
                            .saturating_add(tac_caption_extra_width_hu(table.caption.as_ref()))
                    })
                else {
                    return Ok(None);
                };
                // [hwpx-cowork] 2026-11-09 펼친 투명 래퍼는 외곽 프레임까지 줄이 소유한다.
                let height = px_to_hwpunit(
                    super::super::measured_inline_table_whole_height(table, &measured, styles, dpi),
                    dpi,
                )
                    .saturating_add(i32::from(table.outer_margin_top))
                    .saturating_add(i32::from(table.outer_margin_bottom));
                return Ok((width > 0 && height > 0).then_some((width, height)));
            }
        }

        let Some((mut width, mut height)) = inline_control_size_hwp_with_storage(control, storage)?
        else {
            return Ok(None);
        };
        if let Control::Table(table) = control {
            // 줄은 실제로 그리는 표를 담는다. 편집으로 셀 내용이 선언 높이를 넘으면 행이
            // 자라고, 행 합이 선언보다 작으면 한/글은 그 행 높이로 그리고 다음 줄을 잇는다
            // (선언 8160HU·행 합 7536HU 결재문서 표, 한/글 2020 Print). 선언값으로 줄을
            // 발행하면 뒤 내용이 그 차이만큼 내려간다.
            // [hwpx-cowork] 2026-11-20 같은 측정기 — 쪽 나눔 동안은 문서의 칸 줄 구성 기억을 쓴다.
            let measured = super::super::measure_tac_table_with_storage(table, styles, dpi, storage)?;
            // 위/아래 캡션도 인라인 개체가 소유하는 물리 상자다. 표 본체만
            // 발행하면 캡션 글줄에 다음 개체가 놓이고 저장 줄도 그 높이로 굳는다.
            // [hwpx-cowork] 2026-11-09 펼친 투명 래퍼는 외곽 프레임까지 줄이 소유한다.
            let measured_hu = (super::super::measured_inline_table_whole_height(table, &measured, styles, dpi)
                * 7200.0
                / dpi)
                .round() as i32;
            if measured_hu > 0 {
                height = measured_hu;
            }
            width = width
                .saturating_add(i32::from(table.outer_margin_left))
                .saturating_add(i32::from(table.outer_margin_right))
                // [hwpx-cowork] 2026-11-24 왼/오른 캡션 폭 + 간격(`tac_caption_extra_width_hu`).
                .saturating_add(tac_caption_extra_width_hu(table.caption.as_ref()));
            height = height
                .saturating_add(i32::from(table.outer_margin_top))
                .saturating_add(i32::from(table.outer_margin_bottom));
        }
        Some((width, height))
    })
}

/// 줄 간격 기준(S)에 드는 글자처럼 개체의 높이. [hwpx-cowork] 2026-11-26 R5C: 글자처럼 개체가
/// affectLSpacing(공통 속성 비트 2)이면 그 차지 높이가 간격 기준, 개체 종류와 무관. 종전 엔진은 수식만 넣었다 —
/// 한/글 2022 값 probe_objects_r5cline r5c-affect2003(그림 2003, 180%): 간격 1600(틀 경로 줄 기록 종전 880 = 글자 1100 기준).
/// `occupied_height_hwp` = 그 개체가 줄에 든 차지 높이(줄 높이 계산과 같은 값).
pub(super) fn inline_control_spacing_height_hwp(control: &Control, occupied_height_hwp: i32) -> Option<i32> {
    let common = match control {
        Control::Equation(equation) => &equation.common,
        Control::Picture(picture) => &picture.common,
        Control::Shape(shape) => shape.common(),
        Control::Table(table) => &table.common,
        _ => return None,
    };
    (common.treat_as_char && common.affect_line_spacing && occupied_height_hwp > 0)
        .then_some(occupied_height_hwp)
}

/// [hwpx-cowork] 글자처럼 취급한 그림이 줄에서 차지하는 높이 중 그림 본체 밖의 몫 — 바깥 여백(위·아래)과 위/아래 캡션
/// (간격 + 캡션 줄 높이, 캡션 마지막 줄의 줄간격은 빼고). 한/글은 이것을 그 줄의 높이로 저장한다
/// (testdata/매크로테스트용_저장: 그림 21260 + 캡션 간격 850 + 캡션 1000 + 아래 여백 283 = vertsize 23393, PDF 에서 캡션은
/// 그림 바로 아래 간격 850 뒤, 여백은 캡션 아래). 빠뜨리면 저장 줄 없는 그림 문단(편집기·AI 가 넣은 그림)이 1.9px 남짓
/// 작게 재어져, 한/글은 다음 쪽으로 넘기는 그림을 쪽 끝에 눌러 담는다. 왼/오른쪽 캡션은 높이를 늘리지 않는다.
pub(crate) fn picture_flow_extra_height_hu(pic: &crate::model::image::Picture) -> i32 {
    let margin = i32::from(pic.common.margin.top) + i32::from(pic.common.margin.bottom);
    margin.saturating_add(tac_caption_extra_height_hu(pic.caption.as_ref()))
}

/// [hwpx-cowork] 2026-11-17 글자처럼 취급한 개체(그림·도형·차트·OLE)의 위/아래 캡션이 줄에서 차지하는 높이 — 캡션 간격 +
/// 캡션 줄 높이 합(줄마다 줄 높이 + 줄간격, 마지막 줄의 줄간격은 뺀다). 왼/오른쪽 캡션·줄 없는 캡션은 0. 그림 규칙
/// (`picture_flow_extra_height_hu`, 한/글 실측 21260 + 850 + 1000 + 283)을 도형 계열과 함께 쓰려고 떼어 냈다.
pub(crate) fn tac_caption_extra_height_hu(caption: Option<&crate::model::shape::Caption>) -> i32 {
    use crate::model::shape::CaptionDirection;
    caption.map_or(0, |cap| {
        if !matches!(cap.direction, CaptionDirection::Top | CaptionDirection::Bottom) {
            return 0;
        }
        let segs: Vec<&LineSeg> = cap.paragraphs.iter().flat_map(|p| p.line_segs.iter()).collect();
        let lines: i32 = segs.iter().map(|s| s.line_height.saturating_add(s.line_spacing)).sum();
        let summed = lines - segs.last().map_or(0, |s| s.line_spacing);
        // [hwpx-cowork] upstream v0.9.2 #9393 계열: 캡션 문단의 앞 간격(과 문단 사이 간격)은 저장 vpos 에 적혀 있고
        // 한/글은 그것까지 캡션 높이로 줄에 싣는다 — 한/글 2022 156562368 4쪽 pi66: 줄 높이 26780 = 그림 24769 +
        // 캡션 간격 311 + 캡션 1700(앞 간격 500 = 저장 vpos 500 + 줄 높이 1200; 줄 높이 합만 재면 1200 → −500).
        // 저장 줄 끝(마지막 vpos + 줄 높이)을 쓰되 줄 높이 합보다 작으면(모두 vpos 0 인 합성 줄 등) 종전 값을 둔다.
        // 대조: 같은 문서 pi83(앞 간격 0) 한/글 25986 = 24403 + 283 + 1300 — 두 셈이 같다.
        let stored_extent = segs.last().map_or(0, |last| {
            let first_vpos = segs.first().map_or(0, |s| s.vertical_pos);
            last.vertical_pos
                .saturating_add(last.line_height)
                .saturating_sub(first_vpos.min(0))
        });
        let text = summed.max(stored_extent);
        if text > 0 {
            i32::from(cap.spacing).saturating_add(text)
        } else {
            0
        }
    })
}

/// [hwpx-cowork] 2026-11-24 글자처럼 취급한 개체의 왼/오른 캡션이 줄에서 차지하는 폭 — 캡션 폭 + 캡션 간격.
/// 한/글 2022(12.0.0.3146) COM 실측(tests/fixtures/layout/probe_objects_captalign_hangul.json, 단 폭 42520):
/// 가운데 정렬 문단의 그림(20000)·표(21000)는 캡션 폭 8503 + 간격 850 을 더한 상자 전체를 가운데에 두고
/// (오른 캡션: 그림 x 201·표 194px, 왼 캡션: 그림 326·표 319px — 개체만 가운데에 둔 엔진은 263.5·256.9),
/// 양쪽 정렬 문단의 왼 캡션 그림은 줄 시작 + 8503 + 850(238px)에 놓인다. 위/아래 캡션은 0(높이 쪽 —
/// `tac_caption_extra_height_hu`). 한/글이 개체에 잡는 자리(안쪽 크기 + 바깥 여백 4변 + 캡션 — 옆 캡션은 폭에, 위·아래
/// 캡션은 높이에)와 같은 상자다. 캡션 간격이 들어가는 것은 위 실측이 정한다.
pub(crate) fn tac_caption_extra_width_hu(caption: Option<&crate::model::shape::Caption>) -> i32 {
    use crate::model::shape::CaptionDirection;
    caption.map_or(0, |cap| {
        if matches!(cap.direction, CaptionDirection::Left | CaptionDirection::Right) {
            (cap.width as i32).max(0).saturating_add(i32::from(cap.spacing).max(0))
        } else {
            0
        }
    })
}

/// [#7160] 프레임 채움 전용 — **글자처럼 취급 표**도 인라인 토큰으로 싣는다.
///
/// 일반 경로는 표를 `control 배치 경로`에 두려고 제외하지만, 저장 줄이 없는 host 는
/// 이 채움이 줄 경계의 유일한 소유자다. 표 폭을 안 실으면 줄에 남은 폭보다 넓은 표가
/// 줄바꿈 없이 앞 글자 뒤에 붙는다(`distribution_doc.hwpx` 3쪽 — 표가 본문 오른쪽 밖으로 나간다).
pub(super) fn flow_inline_controls_with_tac_tables(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    dpi: f64,
) -> Vec<FlowInlineControl> {
    match flow_inline_controls_with_tac_tables_with_storage(
        para,
        styles,
        dpi,
        &crate::storage::Unbounded,
    ) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(super) fn flow_inline_controls_with_tac_tables_with_storage<S: crate::storage::Storage>(
    para: &Paragraph,
    styles: &ResolvedStyleSet,
    dpi: f64,
    storage: &S,
) -> Result<Vec<FlowInlineControl>, S::Error> {
    Ok({
        let text_len = para.text.chars().count();
        let mut controls = flow_inline_controls_with_storage(para, styles, storage)?;
        for ((control, char_position), utf16_position) in para
            .controls
            .iter()
            .zip(para.try_control_text_positions(storage)?)
            .zip(para.control_utf16_positions_with_storage(storage)?)
        {
            let Control::Table(table) = control else {
                continue;
            };
            if !table.common.treat_as_char || char_position >= text_len {
                continue;
            }
            let Some((width_hwp, height_hwp)) =
                inline_control_occupied_size_hwp_with_storage(control, styles, dpi, storage)?
            else {
                continue;
            };
            storage.push(
                &mut controls,
                FlowInlineControl {
                    char_position,
                    utf16_position,
                    width_hwp,
                    height_hwp,
                    baseline_distance_hwp: None,
                    spacing_height_hwp: inline_control_spacing_height_hwp(control, height_hwp),
                },
            )?;
        }
        storage.bytes(std::mem::size_of_val(controls.as_slice()))?;
        controls.sort_by_key(|control| control.char_position);
        controls
    })
}

pub(super) fn flow_inline_baseline_hwp(control: &Control, _height_hwp: i32) -> Option<i32> {
    match control {
        // 현재 브랜치의 공통 수식 메트릭을 일반 흐름과 편집 프레임이 함께 소비한다.
        Control::Equation(equation) => {
            let baseline = crate::renderer::equation::flow_occupied_metrics_hwp(equation).2;
            (baseline > 0).then_some(baseline)
        }
        _ => None,
    }
}
