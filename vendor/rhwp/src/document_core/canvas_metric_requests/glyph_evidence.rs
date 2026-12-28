//! [hwpx-cowork] 2026-12-28 글자 폭 요청의 '글자 모양 + 글자' 기억.
//!
//! 전체에 글자 모양 서식을 주면 문단별 기억(`MetricRequestMemo::paragraphs`)이 모두 빗나가 1,002쪽 보고서의 글자 140만 개마다
//! 폭의 근거를 다시 따졌다(약 1초). 요청의 답은 '글자 모양 번호·언어 슬롯·글자'에서 나오고 그 문서의 서로 다른 짝은
//! 355개뿐이다 — 짝마다 한 번만 따진다. 두 층이다.
//! 1. [`GlyphEvidence::asks_nothing`]: 문단의 모든 글자가 '요청 없음'으로 확인된 짝이면 문단을 구성하지 않고 끝낸다.
//! 2. [`GlyphEvidence::requests_of`]: 그 밖의 문단은 종전처럼 구성하되 글자의 답은 짝의 기억에서 찾는다.
//!
//! 앞뒤 글자를 보는 글자(자모 조합·아랍어 결합형·이어진 붙임표)와 원문이 아닌 표시 계약을 가진 글자는 기억하지 않고
//! 부르는 쪽이 종전 길(`trace_char_width_decisions`)로 따진다. 글자 모양 번호의 값이 바뀌면 문단별 기억과 함께 비운다.

use super::{request_for, CanvasMetricRequest};
use crate::model::paragraph::Paragraph;
use crate::renderer::{
    composer::{single_scalar_display_char, ComposedTextRun, SpaceMetric},
    layout::{char_width_decision, resolved_to_text_style},
    style_resolver::{detect_lang_category, ResolvedStyleSet, LANG_COUNT},
    supplemental_metrics::{accepts_prepared_glyph_advance, MetricError},
    TextStyle,
};
use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;
use unicode_segmentation::UnicodeSegmentation;

/// 글자 한 자리의 표지: 0 = 아직 모름, 그 밖에는 `KNOWN`(과 `ASKS`)에 언어 슬롯을 더한 값.
const KNOWN: u8 = 0x80;
/// 요청을 내거나, 이 글자만 보고는 답할 수 없다.
const ASKS: u8 = 0x40;
const LANG: u8 = 0x07;

// 크기 한도 — 넘으면 비우고 다시 모은다(답은 같고 시간만 더 든다).
const MAX_PAGES: usize = 16 * 1024;
const MAX_SHAPES: usize = 4 * 1024;
const MAX_STYLES: usize = 1024;
const MAX_GLYPHS: usize = 64 * 1024;

type Request = Arc<(CanvasMetricRequest, TextStyle)>;

/// 글자 모양 하나에서 확인한 글자들.
struct ShapeGlyphs {
    /// 언어가 글자에서 정해지는 글자(BMP). 256자씩 쓰는 쪽만 만든다.
    pages: Vec<Option<Box<[u8; 256]>>>,
    /// ASCII 문장부호는 앞 글자의 언어를 따른다 — 슬롯마다 (확인한 글자, 요청하는 글자).
    punctuation: [(u128, u128); LANG_COUNT],
}

impl Default for ShapeGlyphs {
    fn default() -> Self {
        Self { pages: (0..256).map(|_| None).collect(), punctuation: Default::default() }
    }
}

/// 런의 글자 스타일을 정하는 것 모두(글자 모양, 슬롯, 새로 짠 줄인가, 공백 규칙).
type RunKey = (u32, usize, bool, u8);

struct RunGlyphs {
    style: TextStyle,
    requests: HashMap<char, Option<Request>>,
}

#[derive(Default)]
pub(super) struct GlyphEvidence {
    /// 측정 환경 표지와 구역 탭 폭. 달라지면 비운다.
    environment: Option<(u64, u64)>,
    /// 저장 줄과 새로 짠 줄의 글자 스타일 한 벌.
    styles: HashMap<(u32, usize), [TextStyle; 2]>,
    shapes: HashMap<u32, ShapeGlyphs>,
    pages: usize,
    runs: HashMap<RunKey, RunGlyphs>,
    glyphs: usize,
    /// 구성하지 않고 '요청 없음'으로 끝낸 문단 수(진단용).
    pub(super) skipped: u64,
}

/// 폭의 근거가 앞뒤 글자나 원문 밖의 표시 계약에 달린 글자(붙임표는 부르는 쪽이 따로 본다).
fn depends_on_context(ch: char) -> bool {
    // 자모(옛한글 확장 포함)는 이웃과 한 묶음이 되고, 혼자면 글꼴이 바뀐다(`conjoining_jamo`).
    matches!(ch, '\u{1100}'..='\u{11FF}' | '\u{A960}'..='\u{A97F}' | '\u{D7B0}'..='\u{D7FF}')
        // 고정폭 빈칸·소프트 하이픈은 런의 리터럴 표지가 스타일을 바꾼다.
        || matches!(ch, '\u{2007}' | '\u{00AD}')
        // `arabic_context::advances` 가 이 구간의 글자가 하나라도 있으면 런 전체의 결합형을 본다.
        || matches!(ch as u32, 0x0600..=0x08ff)
}

/// 앞뒤를 보지 않는 글자 하나가 화면 폭을 요청하는가 — `own_requests` 의 글자 판정과 같은 조건이다.
fn asks(style: &TextStyle, ch: char) -> bool {
    if ch.is_whitespace() || ch.is_control() || crate::renderer::enclosed_pua(ch).is_some() {
        return false;
    }
    let decision = char_width_decision(&[ch], &[1], 0, style, false);
    accepts_prepared_glyph_advance(decision.width_source) && !decision.dash_leader
}

fn slot_styles<'a>(
    cache: &'a mut HashMap<(u32, usize), [TextStyle; 2]>,
    styles: &ResolvedStyleSet,
    shape: u32,
    lang: usize,
) -> &'a [TextStyle; 2] {
    if cache.len() >= MAX_STYLES && !cache.contains_key(&(shape, lang)) {
        cache.clear();
    }
    cache.entry((shape, lang)).or_insert_with(|| {
        let mut stored = resolved_to_text_style(styles, shape, lang);
        stored.supplemental_metrics = None;
        let mut regenerated = stored.clone();
        regenerated.regenerated_font_metrics = true;
        [stored, regenerated]
    })
}

impl GlyphEvidence {
    pub(super) fn clear(&mut self) {
        *self = Self { environment: self.environment, skipped: self.skipped, ..Self::default() };
    }

    pub(super) fn sync(&mut self, environment: (u64, u64)) {
        if self.environment != Some(environment) {
            self.clear();
            self.environment = Some(environment);
        }
    }

    /// 문단의 글이 요청을 하나도 내지 않는 것이 확실한가. 거짓은 '모름'이다(부르는 쪽이 문단을 구성해 따진다).
    ///
    /// 문단 구성(`compose_paragraph_for_metric_requests`)이 만드는 런은 글자 모양이 이 문단의 것 가운데 하나이고, 언어 슬롯은
    /// 글자에서 정해지거나(`detect_lang_category`) 중립 글자면 이 문단에 나온 슬롯 또는 한글이다(`try_split_runs_by_lang`).
    /// 그래서 문단의 모든 글자 모양 × 모든 글자가 '요청 없음'이면 줄이 어디서 나뉘든 요청이 없다. 구성이 글자를 더하는
    /// 문단(개체·필드)은 받지 않는다. 표시 글로 바뀌거나 묶음이 되는 글자는 요청에서 빠질 뿐이다.
    pub(super) fn asks_nothing(&mut self, para: &Paragraph, styles: &ResolvedStyleSet) -> bool {
        if para.char_shapes.is_empty()
            || !para.controls.is_empty()
            || !para.ctrl_data_records.is_empty()
            || !para.field_ranges.is_empty()
            || !para.orphan_field_ends.is_empty()
            || !para.layout_field_values.is_empty()
            || para.layout_cell_grid.is_some()
        {
            return false;
        }
        if self.pages > MAX_PAGES || self.shapes.len() > MAX_SHAPES {
            self.shapes.clear();
            self.pages = 0;
        }
        // 한글 슬롯은 문장부호만 있는 런의 기본값이다.
        let mut langs = 1_u8;
        let mut punctuation = 0_u128;
        for (index, shape) in para.char_shapes.iter().enumerate() {
            let shape = shape.char_shape_id;
            if para.char_shapes[..index].iter().any(|before| before.char_shape_id == shape) {
                continue;
            }
            let glyphs = self.shapes.entry(shape).or_default();
            for ch in para.text.chars() {
                let code = ch as usize;
                if code < 0x80 && !ch.is_ascii_alphanumeric() {
                    if ch.is_ascii_punctuation() {
                        punctuation |= 1 << code;
                    }
                    continue;
                }
                if code > 0xffff {
                    return false;
                }
                let page = match &mut glyphs.pages[code >> 8] {
                    Some(page) => page,
                    empty => {
                        self.pages += 1;
                        empty.insert(Box::new([0; 256]))
                    }
                };
                let mark = &mut page[code & 0xff];
                if *mark == 0 {
                    let lang = detect_lang_category(ch);
                    // 표시 글자가 공백이면 공백 규칙이 끼어든다 — 이 글자만으로 답하지 않는다.
                    let unsure = depends_on_context(ch)
                        || (!ch.is_whitespace() && single_scalar_display_char(ch).is_whitespace());
                    let asked = unsure
                        || slot_styles(&mut self.styles, styles, shape, lang)
                            .iter()
                            .any(|style| asks(style, ch));
                    *mark = KNOWN | if asked { ASKS } else { 0 } | lang as u8;
                }
                if *mark & ASKS != 0 {
                    return false;
                }
                langs |= 1 << (*mark & LANG);
            }
        }
        if punctuation != 0 {
            for shape in &para.char_shapes {
                let shape = shape.char_shape_id;
                let glyphs = self.shapes.entry(shape).or_default();
                for lang in (0..LANG_COUNT).filter(|lang| langs & (1 << lang) != 0) {
                    let (known, asking) = &mut glyphs.punctuation[lang];
                    let mut fresh = punctuation & !*known;
                    while fresh != 0 {
                        let code = fresh.trailing_zeros();
                        fresh &= fresh - 1;
                        // 이어진 붙임표(3개 이상)는 요청에서 빠지고 폭의 근거는 한 글자일 때와 같으므로 한 글자의 답이면 된다.
                        let ch = char::from(code as u8);
                        if slot_styles(&mut self.styles, styles, shape, lang)
                            .iter()
                            .any(|style| asks(style, ch))
                        {
                            *asking |= 1 << code;
                        }
                        *known |= 1 << code;
                    }
                    if *asking & punctuation != 0 {
                        return false;
                    }
                }
            }
        }
        self.skipped += 1;
        true
    }

    /// 런의 요청을 글자 차례대로 더한다. 앞뒤를 보는 글자나 특별한 계약이 있는 런이면 아무것도 더하지 않고 거짓.
    pub(super) fn requests_of(
        &mut self,
        run: &ComposedTextRun,
        styles: &ResolvedStyleSet,
        seen: &mut BTreeSet<String>,
        requests: &mut Vec<(CanvasMetricRequest, TextStyle)>,
    ) -> Result<bool, MetricError> {
        if run.neutral_space_origin.is_some()
            || run.literal_figure_space
            || run.literal_soft_hyphen
            || run.inserted_control_text
            || run.text.contains("--")
            || run.text.chars().any(depends_on_context)
        {
            return Ok(false);
        }
        let space = match run.space_metric {
            SpaceMetric::Stored => 0,
            SpaceMetric::HancomRegenerated => 1,
            SpaceMetric::HalfCell => 2,
            SpaceMetric::KoPubJustified => 3,
        };
        let key = (run.char_style_id, run.lang_index, run.regenerated_font_metrics, space);
        if self.glyphs >= MAX_GLYPHS || (self.runs.len() >= MAX_STYLES && !self.runs.contains_key(&key)) {
            self.runs.clear();
            self.glyphs = 0;
        }
        let known = self.runs.entry(key).or_insert_with(|| {
            let mut style = run.text_style(styles);
            style.supplemental_metrics = None;
            RunGlyphs { style, requests: HashMap::new() }
        });
        for cluster in run.text.graphemes(true) {
            let mut chars = cluster.chars();
            let (Some(ch), None) = (chars.next(), chars.next()) else { continue };
            if !known.requests.contains_key(&ch) {
                let request = if asks(&known.style, ch) {
                    Some(Arc::new(request_for(&known.style, cluster)?))
                } else {
                    None
                };
                self.glyphs += 1;
                known.requests.insert(ch, request);
            }
            if let Some(Some(request)) = known.requests.get(&ch) {
                if seen.insert(request.0.key.clone()) {
                    requests.push((**request).clone());
                }
            }
        }
        Ok(true)
    }
}
