//! [hwpx-cowork] 일반 글줄의 실제 글꼴 메트릭. WORD 호환과 HWP201X 글꼴 줄 높이.

use super::find_active_char_shape;
// [hwpx-cowork] 2026-11-28 줄 메트릭 K8: 줄 간격은 K5m 들머리 `line_spacing::spacing`(= compute_line_spacing_hwp, 결과 그대로).
use crate::model::control::Control;
use crate::model::paragraph::{LineSeg, Paragraph};
use crate::model::style::LineSpacingType;
use crate::renderer::font_metrics_word::LOCAL_WORD_FONT_METRICS;
use crate::renderer::local_font_width::find_local_face;
use crate::renderer::style_resolver::{detect_lang_category, ResolvedCharStyle, ResolvedStyleSet};
use crate::renderer::typeset::paragraph::grid::mul_div;
use crate::renderer::HWPUNIT_PER_INCH;
use std::ops::Range;

#[derive(Default)]
pub(super) struct WordLineMetrics {
    pub height: i32,
    pub baseline: i32,
    native_font_height: bool,
    /// [hwpx-cowork] 2026-12-23 빈칸과 아스키 문장 부호를 영문 슬롯 글꼴로 잰다(한/글 2022 실측 q31, 공개 문서의 `9.99`·`9,999` 줄). 목록 조판만
    /// 켠다 — 본문 길은 종전(한글 슬롯) 그대로다.
    list_items: bool,
}

impl WordLineMetrics {
    /// [hwpx-cowork] 2026-11-27 줄 메트릭: 글자 항목 하나의 글꼴 메트릭.
    /// 크기는 글자 모양 기준 크기(언어별 상대 크기가 아님), 글꼴은 그 언어 슬롯. 글꼴의 위·아래·여유를
    /// 1024 단위로 맞춘 뒤 각각 크기에 비례해 HU 로 반올림하고 높이 = 위 + 아래, 기준점 = 위.
    /// adjustLineheightToFont 면 CJK 글꼴일 때 (위+아래)의 15% 를 양쪽에, 거짓이면 여유를 위에 더한다.
    /// fontLineHeight 만(adjustLineheightToFont 끔)이면 원래 위·아래. 지운 것(한/글 실측에 없는 조건): 위/아래 첨자·글자 위치면
    /// 줄 전체를 글자 크기 규칙으로 돌리기, fontLineHeight 갈래의 비CJK·언어>1·
    /// 굵게·기울임 제외, 기준점 max(위, 85%). 남긴 것은 글꼴 선택 입력뿐 — 이 PC 에 그 face 가 없거나,
    /// 글자가 그 face 에 없거나(대체 face 로 그림), 원본이 HFT 라 표시 face 의 TTF 메트릭이 원본 값이 아닐 때는 None.
    ///
    fn include(
        &mut self,
        style: &ResolvedCharStyle,
        character: Option<char>,
        dpi: f64,
    ) -> Option<()> {
        // [hwpx-cowork] 2026-11-27 줄 메트릭: 글리프 없는 낮은 부호 항목(문단 끝 CR·줄 나눔 LF·탭 — `character` None)은
        // 호환 adjustLineheightToFont 가 꺼져 있으면 글꼴 경로를 타지 않고 H = 기준 크기,
        // B = mul_div(H, 85, 100)이다(켜져 있으면 CR·LF 도 글꼴 경로). fontLineHeight 만 켠 문단은 꺼진 쪽이다.
        // 한/글 2022 재저장 HU(probe_objects_paraflow9·11 font-35 KoPub바탕체 Light 11.5pt): 글자 위 977 보다 CR/LF 의 978(=85%×1150)이
        // 줄 기준선, font-31 20pt Bold 도 1700. 높이는 글자 1265·2199 가 기준 크기보다 커서 그대로.
        if character.is_none() && self.native_font_height {
            let size = (style.font_size * HWPUNIT_PER_INCH / dpi).round() as i32;
            if size <= 0 {
                return None;
            }
            self.height = self.height.max(size);
            self.baseline = self.baseline.max(mul_div(size, 85, 100));
            return Some(());
        }
        let lang = match character {
            // 한/글의 글자 언어: U+02AF 까지는 모두 라틴이다(줄바꿈 없는 빈칸 U+00A0 도).
            Some(ch) if self.list_items && u32::from(ch) < 0x2b0 => 1,
            other => other.map_or(0, detect_lang_category),
        };
        // [hwpx-cowork] 2026-12-23 HFT 글꼴의 기록은 위 819·아래 205(1024분율) 하나다 — 글꼴에 어울리는 줄 높이를 켠 문단에서 HFT 글자만 든
        // 줄의 기준선은 크기의 0.8배(문단 끝 표지가 든 끝 줄은 그 0.85배가 이긴다). 한/글 2022 가 저장 줄 없이 지은 공개 문서의 칸 7크기
        // (800·900·1000·1100·1200·1300: 640·720·800·880·960·1040). 목록 조판만 켠다.
        if self.list_items && self.native_font_height && character.is_some() && style.source_hft_for_lang(lang) {
            let size = (style.font_size * HWPUNIT_PER_INCH / dpi).round() as i32;
            self.height = self.height.max(mul_div(size, 819, 1024) + mul_div(size, 205, 1024));
            self.baseline = self.baseline.max(mul_div(size, 819, 1024));
            return (size > 0).then_some(());
        }
        let face = find_local_face(style.font_family_for_lang(lang))?;
        if character.is_some_and(|ch| !ch.is_whitespace() && face.advance(ch).is_none()) {
            return None;
        }
        if style.source_hft_for_lang(lang) {
            return None;
        }
        let index = LOCAL_WORD_FONT_METRICS
            .binary_search_by_key(&face.file, |(file, _)| *file)
            .ok()?;
        let (_, (ascent, descent, gap, cjk)) = LOCAL_WORD_FONT_METRICS[index];
        if face.upm == 0 {
            return None;
        }
        let size = (style.font_size * HWPUNIT_PER_INCH / dpi).round() as i32;
        if size <= 0 {
            return None;
        }
        // TTF 단위를 1024 단위로 반올림해 맞춘다.
        let unit = |v: i32| (f64::from(v) * 1024.0 / f64::from(face.upm)).round() as i32;
        let (mut above, mut below) = (unit(ascent), unit(descent));
        if !self.native_font_height {
            // [hwpx-cowork] 글자 항목 글꼴 메트릭. 1024 단위 값에서 15%를 먼저 반올림해 양쪽에 더한다. 11/16pt는 2203/3205HU.
            // 라틴(CJK 아님)은 위쪽 외부 여백을 위에 더한다(한/글 2022 실측: hhea 전진과 위쪽 외부 여백).
            if cjk {
                let pad = mul_div(above + below, 15, 100);
                above += pad;
                below += pad;
            } else {
                above += unit(gap);
            }
        }
        // [hwpx-cowork]. fontLineHeight: KoPubWorld바탕 Light 11pt 1694HU, 함초롬돋움 16pt 2082HU.
        let above = mul_div(size, above, 1024);
        let below = mul_div(size, below, 1024);
        self.height = self.height.max(above + below);
        self.baseline = self.baseline.max(above);
        Some(())
    }

    pub(super) fn apply_to(
        &self,
        line: &mut LineSeg,
        spacing_type: LineSpacingType,
        spacing_value: f64,
        dpi: f64,
    ) {
        line.line_height = self.height;
        line.text_height = self.height;
        line.baseline_distance = self.baseline;
        // [hwpx-cowork]. 2082HU 글줄의 180% 추가 간격은 1664HU.
        // [hwpx-cowork] WORD 180%도 기준 높이를 먼저 4HU 단위로 자른다.
        // 한/글 2022에서 2203HU는 +1760HU, 3205HU는 +2564HU이다.
        line.line_spacing = self.line_spacing(spacing_type, spacing_value, dpi);
    }

    pub(super) fn line_spacing(&self, spacing_type: LineSpacingType, spacing_value: f64, dpi: f64) -> i32 {
        // [hwpx-cowork] 2026-11-26 R5C: 줄 간격 한 식(`compute_line_spacing_hwp`).
        super::line_spacing::spacing(spacing_type, spacing_value, self.height, dpi)
    }
}

/// [hwpx-cowork]. 한/글 본문 그림의 기준선·높이는 글자 줄의 본체와 하단 여유를 별도로 쓴다.
/// WORD 11pt 글줄 2203/1409, 그림 2203 → 2203/2203, 2204 → 2998/2204.
#[derive(Clone, Copy)]
pub(crate) struct PictureTextMetrics {
    pub height: i32,
    pub baseline: i32,
}

impl PictureTextMetrics {
    // [hwpx-cowork] 그림 높이를 합치기 전의 글자 기준을 배치·frame·저장 줄이 공유한다.
    pub(crate) fn line_spacing(self, kind: LineSpacingType, value: f64, dpi: f64) -> i32 {
        super::line_spacing::spacing(kind, value, self.height, dpi)
    }

    /// [hwpx-cowork] 2026-11-26 R5C: 줄에 글자 항목이 없으면(개체만 든 줄) 글자 디센트를 더하지 않는다 — 줄 높이는 항목마다
    /// 높이·기준점을 모으므로 디센트는 글자 항목에서만 온다. 한/글 2022 값 probe_objects_compatlimitw cell-0-false 문단 2
    /// (MS_WORD 글자처럼 표 4245 만 든 줄): 줄 높이 4245·기준선 4245·글자만 높이 0(글자가 있으면 대로 4245 + 794).
    pub fn with_picture(self, picture_height: i32, has_text: bool) -> (i32, i32) {
        if !has_text && picture_height >= self.height {
            return (picture_height, picture_height);
        }
        let height = if picture_height > self.height {
            picture_height.saturating_add(self.height - self.baseline)
        } else {
            self.height
        };
        (height, self.baseline.max(picture_height))
    }
}

/// [hwpx-cowork] 2026-11-26 R5C: 글자처럼 개체(차지 높이 `object_height`)가 든 줄의 높이·기준선 — 글자 항목 높이와
/// 개체 차지 높이를 모으는 한 식. 개체 기준점은 차지 높이 × 85%(보통) 또는 100%(개체 호환
/// adjustBaselineOfObjectToBottom —·). 줄 짓는 곳(틀·스칼라·인라인 흐름)이 같은 함수를 쓴다.
pub(crate) fn object_row_metrics(
    text_height: i32,
    text_baseline: i32,
    has_text: bool,
    object_height: i32,
    bottom_baseline: bool,
) -> (i32, i32) {
    if bottom_baseline {
        return PictureTextMetrics { height: text_height, baseline: text_baseline }
            .with_picture(object_height, has_text);
    }
    if object_height > text_height {
        (object_height, super::baseline_distance_hwp(object_height))
    } else {
        (text_height, text_baseline)
    }
}

/// [hwpx-cowork] 2026-11-26 R5C: 개체 기준점을 차지 높이 아래끝(100%)에 두는 문단인가 — 개체 호환 비트 8
/// (adjustBaselineOfObjectToBottom, MS_WORD 묶음)이고 문단 세로 정렬이 글꼴 기준일 때.
pub(crate) fn bottom_object_baseline(para: &Paragraph, styles: &ResolvedStyleSet) -> bool {
    styles.flow_options.bottom_object_baseline
        && styles
            .para_styles
            .get(para.para_shape_id as usize)
            .is_some_and(|style| style.vertical_alignment == 0)
}

/// [hwpx-cowork] 2026-11-26 R5C: 줄 글자 항목의 높이·기준선 — 글꼴 메트릭을 쓰는 문단(WORD 호환·
/// fontLineHeight)이면 그 메트릭, 아니면 None(호출자가 글자 크기 규칙을 쓴다). 인라인 흐름의 글자 상자가 틀 경로의
/// `for_row` 와 같은 항목 값을 쓰게 한다. `character` 가 None 이면 문단 끝 표지 등 글리프 없는 항목.
pub(crate) fn text_item_metrics(
    paragraph: &Paragraph,
    styles: &ResolvedStyleSet,
    char_shape_id: u32,
    character: Option<char>,
    dpi: f64,
) -> Option<(i32, i32)> {
    text_item_metrics_in(paragraph, styles, char_shape_id, character, false, dpi)
}

/// [`text_item_metrics`] 에 목록 조판의 글꼴 슬롯(`list_items`)을 더한 것.
pub(super) fn text_item_metrics_in(
    paragraph: &Paragraph,
    styles: &ResolvedStyleSet,
    char_shape_id: u32,
    character: Option<char>,
    list_items: bool,
    dpi: f64,
) -> Option<(i32, i32)> {
    let native_font_height = font_metric_mode(paragraph, styles)?;
    let style = styles.char_styles.get(char_shape_id as usize)?;
    let mut metrics = WordLineMetrics { native_font_height, list_items, ..Default::default() };
    metrics.include(style, character.filter(|ch| !ch.is_control()), dpi)?;
    (metrics.height > 0).then_some((metrics.height, metrics.baseline))
}

/// [hwpx-cowork] 2026-12-24 글꼴의 위·아래 몫(글자 크기에 대한 비). HFT 와 이 PC 에 없는 글꼴은 `None`.
pub(crate) fn font_rise_and_fall(style: &ResolvedCharStyle, character: Option<char>, dpi: f64) -> Option<(f64, f64)> {
    let mut metrics = WordLineMetrics { native_font_height: true, ..Default::default() };
    metrics.include(style, Some(character?), dpi)?;
    let size = style.font_size * HWPUNIT_PER_INCH / dpi;
    Some((f64::from(metrics.baseline) / size, f64::from(metrics.height - metrics.baseline) / size))
}

/// [hwpx-cowork] 2026-11-26 R5C: 글자 항목에 글꼴 메트릭을 쓰는 문단 — Some(true) = fontLineHeight(A-09), Some(false) = WORD
/// 호환, None = 글자 크기 규칙. 한/글은 줄 항목마다 정하므로 문단에 조판 부호(표·그림·머리말·필드)가 있어도 같다
/// (종전 엔진은 조판 부호 없는 문단만 — probe_objects_compatlimitw 의 MS_WORD 표·머리말 문단이 1100 이던 원인).
/// [hwpx-cowork] 2026-11-27 줄 메트릭: 글꼴 경로 조건은 (문단 fontLineHeight 또는
/// 호환 adjustLineheightToFont) 뿐이다. adjustLineheightToFont 가 켜지면 fontLineHeight 와 관계없이 그 갈래.
/// 지운 것(한/글에 없는 조건): 문단 머리(번호·글머리표) 문단 제외(머리표는 줄 높이의 시작값일 뿐 글자 항목 높이와 무관),
/// fontLineHeight 의 세로 정렬 0 조건.
pub(crate) fn font_metric_mode(paragraph: &Paragraph, styles: &ResolvedStyleSet) -> Option<bool> {
    if styles.flow_options.adjust_lineheight_to_font {
        return Some(false);
    }
    styles
        .para_styles
        .get(paragraph.para_shape_id as usize)
        .is_some_and(|style| style.font_line_height)
        .then_some(true)
}

pub(crate) fn bottom_picture_text_metrics(
    para: &Paragraph, styles: &ResolvedStyleSet, dpi: f64,
) -> Option<PictureTextMetrics> {
    if !styles.flow_options.bottom_object_baseline
        || styles.para_styles.get(para.para_shape_id as usize)?.vertical_alignment != 0
        || !matches!(para.controls.as_slice(), [Control::Picture(p)] if p.common.treat_as_char
            && !p.common.affect_line_spacing && p.caption.is_none())
    {
        return None;
    }
    // 실측한 같은 서식의 글과 그림. 혼합 서식은 물리 줄마다 글꼴을 다시 모아야 한다.
    let id = para.char_shapes.first()?.char_shape_id;
    if para.char_shapes.iter().any(|cs| cs.char_shape_id != id) { return None; }
    let style = styles.char_styles.get(id as usize)?;
    if styles.word_compat_target {
        let mut word = WordLineMetrics::default();
        for ch in para.text.chars().filter(|ch| !ch.is_control() && *ch != '\u{fffc}') {
            word.include(style, Some(ch), dpi)?;
        }
        word.include(style, None, dpi)?;
        return Some(PictureTextMetrics { height: word.height, baseline: word.baseline });
    }
    let height = (style.font_size * HWPUNIT_PER_INCH / dpi).round() as i32;
    Some(PictureTextMetrics { height, baseline: super::baseline_distance_hwp(height) })
}

pub(super) fn for_row(
    paragraph: &Paragraph,
    styles: &ResolvedStyleSet,
    text: &[char],
    range: Range<usize>,
    includes_end: bool,
    dpi: f64,
) -> Option<WordLineMetrics> {
    // [hwpx-cowork] 가로 일반 글줄의 글꼴 메트릭. 2026-11-26 R5C: 조판 부호가 있는 문단도 — 줄 항목마다 정한다
    // (`font_metric_mode`). WORD 떠 있는 그림 앵커 글줄(2203+1760HU)도 같은 갈래로 든다.
    let native_font_height = font_metric_mode(paragraph, styles)?;
    let mut metrics = WordLineMetrics { native_font_height, ..Default::default() };
    for (offset, &character) in text.get(range.clone())?.iter().enumerate() {
        // [hwpx-cowork] 2026-11-26 R5C: 개체 자리표는 글자 항목이 아니다 — 글자처럼 개체는 차지 높이로 줄에 든다.
        if character == '\u{fffc}' {
            continue;
        }
        let style_id = paragraph.char_shape_id_at(range.start + offset)?;
        let style = styles.char_styles.get(style_id as usize)?;
        metrics.include(style, (!character.is_control()).then_some(character), dpi)?;
    }
    if includes_end || metrics.height == 0 {
        let utf16 = paragraph.char_count.saturating_sub(1);
        let style_id = find_active_char_shape(&paragraph.char_shapes, utf16);
        metrics.include(styles.char_styles.get(style_id as usize)?, None, dpi)?;
    }
    (metrics.height > 0).then_some(metrics)
}
