//! [hwpx-cowork] Hancom 2022 FontDB: conditional, language-specific selection.
//! Data comes from a generated routing table, not inferred from engine screenshots.
//! A substitution edge is followed only when the requested glyph is absent.
use std::{cell::RefCell, collections::HashMap, sync::OnceLock};
use serde::Deserialize;
use super::{font_metrics_local::{LocalFontFace, LOCAL_FONT_FACES}, local_font_width::find_local_face};

#[derive(Deserialize)]
// [hwpx-cowork] 2026-11-07: project routing schema, not a FontDB section/row
// replica. Offline provenance/private/representative rows never enter WASM.
struct Database {
    #[serde(rename = "primaryRouting")]
    primary: FontDb,
    #[serde(rename = "secondaryRouting")]
    secondary: Option<FontDb>,
    #[serde(rename = "faceStyles")]
    styles: Vec<FaceStyle>,
}
#[derive(Deserialize)]
struct FontDb {
    #[serde(rename = "defaultChains")]
    defaults: Vec<DefaultRow>,
    #[serde(rename = "missingGlyphRoutes")]
    substitutions: Vec<Substitution>,
    #[serde(rename = "hftSlotNames")]
    hft: Vec<HftDefinition>,
}
#[derive(Deserialize)]
struct HftDefinition { #[serde(rename = "slot")] lang: usize, names: Vec<String>,
    /// [hwpx-cowork] 2026-12-11 한/글 글꼴 정의 줄 글 — `hft_system_name`.
    #[serde(default)] text: String }
#[derive(Deserialize)]
struct DefaultRow {
    #[serde(rename = "slot")]
    lang: usize,
    // [hwpx-cowork] An explicit scalar policy must not reorder other symbols.
    #[serde(rename = "codepoint")]
    code: Option<u32>,
    #[serde(rename = "families")]
    faces: Vec<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Substitution { #[serde(rename = "slot")] lang: usize, source: String, #[serde(rename = "sourceKind")] kind: String, target: String, target_kind: String }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FaceStyle { #[serde(rename = "metricIndex")] index: usize, #[serde(rename = "basename")] file: String, family: String,
    #[serde(rename = "paintName")] full: String, weight: u16, italic: bool, #[serde(rename = "width")] width_class: u16, zero_advance: Vec<u32> }

fn db() -> &'static Database {
    static DB: OnceLock<Database> = OnceLock::new();
    DB.get_or_init(|| serde_json::from_str(include_str!("hancom_fontdb_data.json"))
        .expect("generated Hancom FontDB must be valid"))
}

/// An explicit HFT language slot is distinct from a representative UI font.
/// Rep Fonts describes setting all seven slots together; it must not silently
/// rewrite a fontRef that the document already supplies for one language.
pub(crate) fn has_native_hft_binding(name: &str, lang: usize) -> bool {
    let matches = |source: &FontDb| source.hft.iter().any(|r| r.lang == lang
        && r.names.iter().any(|alias| alias == name));
    matches(&db().primary) || db().secondary.as_ref().is_some_and(matches)
}

/// [hwpx-cowork] 2026-12-11 한/글 2022 실측(HFT 유형): 이 슬롯에 쓸 레코드가 없는 HFT 이름은
/// 그 슬롯의 글꼴 정의 줄을 차례로 보아 그 이름을 부분 글자로 품은 **첫 줄**의 이름이다
/// (대소문자 구별 — 그 줄이 자기 줄이어도 멈춘다). 한/글 2022 는 문서 대체 글꼴·대체 글꼴 목록보다 먼저 이 이름의
/// 레코드를 찾는다. 실측:
/// 고딕 기호 → HY둥근고딕, 고딕 한자 → 한양중고딕, 필기 기호 → #필기, Gothic 한글·영문·일어 → 고딕.
pub(crate) fn hft_system_name(name: &str, lang: usize) -> Option<&'static str> {
    let name = name.trim();
    if name.is_empty() { return None; }
    db().primary.hft.iter().find(|r| r.lang == lang && r.text.contains(name))
        .and_then(|r| r.names.first()).map(String::as_str)
}

/// [hwpx-cowork] 2026-12-10 FontDB 대체 글꼴 목록의 경로만(기본 글꼴 목록 없이) 따라가
/// 이 PC 에 있는 첫 대상 `(이름, TTF 인지)`. 한/글 2022 는 선언 유형 하나(`kind` "T"·"H")의 경로를
/// 잇달아 따르고 대상이 있는지 본다 — 실측 '백묵 바탕',T → '바탕',T.
pub(crate) fn route_target(name: &str, kind: &str, lang: usize) -> Option<(&'static str, bool)> {
    fn walk(name: &str, kind: &str, lang: usize, seen: &mut Vec<(String, String)>) -> Option<(&'static str, bool)> {
        if seen.len() > 64 || seen.iter().any(|(n, k)| n == name && k == kind) { return None; }
        seen.push((name.to_string(), kind.to_string()));
        let primary = &db().primary;
        let has_key = primary.substitutions.iter().any(|r| r.lang == lang && r.kind == kind && matches_source(name, &r.source));
        let source = if has_key { Some(primary) } else { db().secondary.as_ref() }?;
        for row in source.substitutions.iter().filter(|r| r.lang == lang && r.kind == kind && matches_source(name, &r.source)) {
            let ttf = row.target_kind == "T";
            if (ttf && super::local_font_width::local_face_exists_for_lang(&row.target, lang)) || (!ttf && has_native_hft_binding(&row.target, lang)) {
                return Some((row.target.as_str(), ttf));
            }
            if let Some(hit) = walk(&row.target, &row.target_kind, lang, seen) { return Some(hit); }
        }
        None
    }
    walk(name.trim(), kind, lang, &mut Vec::new())
}

fn style_of(face: &LocalFontFace) -> Option<&'static FaceStyle> {
    let index = LOCAL_FONT_FACES.iter().position(|f| std::ptr::eq(f, face))?;
    let style = db().styles.get(index)?;
    // A metrics regeneration must not silently attach a different font's style.
    (style.index == index && face.file.split('#').next()?.eq_ignore_ascii_case(&style.file)).then_some(style)
}

/// Full/PostScript aliases identify a file; CSS/GDI family names identify a
/// style family. Supply both in this order, before unrelated default fonts.
pub(crate) fn family_alias(name: &str) -> Option<&'static str> {
    Some(&style_of(find_local_face(name)?)?.family)
}

pub(crate) fn css_weight(name: &str) -> Option<u16> {
    Some(style_of(find_local_face(name)?)?.weight)
}

pub(crate) fn css_stretch(name: &str) -> Option<&'static str> {
    match style_of(find_local_face(name)?)?.width_class {
        1 => Some("ultra-condensed"), 2 => Some("extra-condensed"), 3 => Some("condensed"),
        4 => Some("semi-condensed"), 6 => Some("semi-expanded"), 7 => Some("expanded"),
        8 => Some("extra-expanded"), 9 => Some("ultra-expanded"), _ => None,
    }
}

thread_local! {
    static STYLES: RefCell<HashMap<(String, bool, bool), Option<usize>>> = RefCell::new(HashMap::new());
    static CANDIDATES: RefCell<HashMap<(String, usize, Option<u32>), Vec<&'static str>>> = RefCell::new(HashMap::new());
}

fn face_style(family: &str, bold: bool, italic: bool) -> Option<&'static FaceStyle> {
    let key = (family.to_string(), bold, italic);
    let index = STYLES.with(|cache| {
        if let Some(hit) = cache.borrow().get(&key) { return *hit; }
        let selected = find_local_face(family).and_then(style_of).map(|base| {
            let weight = if bold { base.weight.max(700) } else { base.weight };
            let italic = italic || base.italic;
            // Exact named design wins over same-family siblings with equal
            // weight (e.g. OS/2 widthClass 3 condensed vs widthClass 5 regular).
            if base.weight == weight && base.italic == italic { return base.index; }
            db().styles.iter().filter(|s| s.family == base.family && s.italic == italic && s.width_class == base.width_class)
                .min_by_key(|s| (s.weight.abs_diff(weight), s.index))
                .unwrap_or(base).index
        });
        cache.borrow_mut().insert(key, selected);
        selected
    })?;
    db().styles.get(index)
}

fn matches_source(requested: &str, source: &str) -> bool {
    if requested == source { return true; }
    let Some(a) = find_local_face(requested) else { return false; };
    let Some(b) = find_local_face(source) else { return false; };
    std::ptr::eq(a, b) || style_of(a).zip(style_of(b)).is_some_and(|(a,b)| a.family == b.family)
}

/// Ordered edges, preserving duplicate rows. 2024 may fill an absent 2022 key;
/// it cannot replace a present key merely because a glyph is not covered.
pub(crate) fn fallback_candidates(family: &str, lang: usize) -> Vec<&'static str> {
    fallback_candidates_for_char(family, lang, None)
}

// [hwpx-cowork] 2026-12-10 사용자 지시: U+2024 만 HCR Batang 부터 시작하던 2026-11-06 표시 정책을 걷었다 —
// 모든 글자가 한/글 기본 글꼴 목록 그대로(한/글 2022 = Haansoft Batang).
fn fallback_candidates_for_char(family: &str, lang: usize, c: Option<char>) -> Vec<&'static str> {
    fallback_candidates_from(family, "T", lang, c)
}

/// [hwpx-cowork] 2026-12-10 한/글 2022 실측:
/// HFT 프로그램에 없는 글자는 그 HFT 이름의 대체 길(종류 H — 예 `한양신명조,H=명조,H`·`명조,H=바탕,T`)을
/// 따라간 뒤 슬롯 기본 목록으로 간다 — 한양신명조 문서의 그리스·키릴·간격 수식 글자 폭이 바탕 폭과 같다(Α 824·δ 596·ˇ 412).
/// 길에 놓인 HFT(종류 H) 이름은 그 프로그램이 글자를 가질 때 그 자리에서 고른다 — `(이름, HFT 인가)` 차례.
pub(crate) fn hft_route_candidates(hft_name: &str, lang: usize, c: char) -> Vec<(&'static str, bool)> {
    let mut out: Vec<(&'static str, bool)> = Vec::new();
    let mut visited: Vec<(String, String)> = Vec::new();
    fn visit(name: &str, kind: &str, lang: usize, out: &mut Vec<(&'static str, bool)>, visited: &mut Vec<(String, String)>) {
        if visited.iter().any(|(n, k)| n == name && k == kind) || visited.len() > 128 { return; }
        visited.push((name.to_string(), kind.to_string()));
        let primary = &db().primary;
        let has_key = primary.substitutions.iter().any(|r| r.lang == lang && r.kind == kind && matches_source(name, &r.source));
        let source = if has_key { Some(primary) } else { db().secondary.as_ref() };
        let Some(source) = source else { return; };
        for row in source.substitutions.iter().filter(|r| r.lang == lang && r.kind == kind && matches_source(name, &r.source)) {
            let entry = (row.target.as_str(), row.target_kind == "H");
            if (row.target_kind == "T" || row.target_kind == "H") && !out.contains(&entry) { out.push(entry); }
            visit(&row.target, &row.target_kind, lang, out, visited);
        }
    }
    visit(hft_name, "H", lang, &mut out, &mut visited);
    for name in fallback_candidates_from("\u{2}", "T", lang, Some(c)) {
        if !out.contains(&(name, false)) { out.push((name, false)); }
    }
    out.retain(|(face, hft)| *hft || !super::excluded_symbol_font(face) || wingdings_symbol_scalar(face, Some(c)));
    out
}

/// [hwpx-cowork] 2026-12-19 한/글 2022 실측:
/// 기호 슬롯 기본 목록의 Wingdings 는 그 기호 코드 페이지 U+F000–F0FF 글자에서만 대체 글꼴이다 — 맑은 고딕·한양중고딕 문서의
/// U+F020–F0FF 223자가 모두 Wingdings 전진폭(원래 글꼴 em 으로 다시 셈)과 같다(F0FC 맑은 고딕 10pt 784·한양중고딕 788).
/// 앞선 사슬 글꼴이 가진 글자(Segoe UI Symbol 의 F006–F009·F010–F013)는 그 글꼴 폭이고, Wingdings cmap 에 없는
/// F000–F005·F00A–F00F·F014–F01F·F07F 는 0.5em = Wingdings `.notdef` 전진(아래 `WINGDINGS_NOTDEF_EM`) — GDI 는 기호
/// 코드 페이지 안의 빈 코드에 .notdef 폭을 준다. 그 밖의 글자에는 종전 제외를 지킨다 — Wingdings 의 옛 cmap 은
/// 글자·숫자(0x20–0xFF)도 그림 기호로 그린다.
fn wingdings_symbol_scalar(face: &str, c: Option<char>) -> bool {
    c.is_some_and(|c| ('\u{F000}'..='\u{F0FF}').contains(&c))
        && face.trim().trim_matches(['\'', '"']).eq_ignore_ascii_case("Wingdings")
}

/// wingding.ttf 의 `.notdef`(글리프 0) hmtx 전진 1024/2048 — 폭 표(`font_metrics_local.rs`)는 cmap 글자만 싣는다.
const WINGDINGS_NOTDEF_EM: f64 = 1024.0 / 2048.0;

/// [hwpx-cowork] 2026-12-19 대체 사슬의 이 글꼴이 글자 `c` 의 폭을 주는가 — 보통은 cmap(`covered`), Wingdings 는 기호 코드
/// 페이지 안 빈 코드도 `.notdef` 폭(`wingdings_symbol_scalar`). 측정·그리기 같은 선택.
fn covered_in_chain(family: &str, c: char, bold: bool, italic: bool) -> Option<GlyphSelection> {
    covered(family, c, bold, italic).or_else(|| {
        if !wingdings_symbol_scalar(family, Some(c)) { return None; }
        let style = face_style(family, false, false)?;
        Some(GlyphSelection { paint_family: &style.full, metric_face: LOCAL_FONT_FACES.get(style.index)?,
            advance_em: WINGDINGS_NOTDEF_EM, requested_family: false })
    })
}

/// [hwpx-cowork] 2026-12-19 `covered_in_chain` 의 폭만(설치 글꼴 폭 표 사슬 — `missing_glyph_policy::default_fallback_em`).
pub(crate) fn chain_face_advance_em(family: &str, c: char) -> Option<f64> {
    find_local_face(family).and_then(|face| face.advance_em(c))
        .or_else(|| (wingdings_symbol_scalar(family, Some(c)) && find_local_face(family).is_some()).then_some(WINGDINGS_NOTDEF_EM))
}

/// [hwpx-cowork] 2026-12-19 글자 하나의 대체 사슬(그 글자에만 쓰는 기본 목록 줄·Wingdings 기호 범위 포함) — 폭을 잴 때 쓴다.
pub(crate) fn fallback_candidates_for_scalar(family: &str, lang: usize, c: char) -> Vec<&'static str> {
    fallback_candidates_for_char(family, lang, Some(c))
}

fn fallback_candidates_from(family: &str, start_kind: &str, lang: usize, c: Option<char>) -> Vec<&'static str> {
    let code = c.map(|c| c as u32);
    let key = (if start_kind == "T" { family.to_string() } else { format!("{start_kind}\u{1}{family}") }, lang, code);
    CANDIDATES.with(|cache| {
        if let Some(hit) = cache.borrow().get(&key) { return hit.clone(); }
        let mut output = Vec::new();
        let mut visited = Vec::new();
        fn visit(name: &str, kind: &str, lang: usize, out: &mut Vec<&'static str>, visited: &mut Vec<(String,String)>) {
            if visited.iter().any(|(n,k)| n == name && k == kind) { return; }
            visited.push((name.to_string(), kind.to_string()));
            if visited.len() > 128 { return; }
            let primary = &db().primary;
            let has_key = primary.substitutions.iter().any(|r| r.lang == lang && r.kind == kind && matches_source(name, &r.source));
            let source = if has_key { Some(primary) } else { db().secondary.as_ref() };
            if let Some(source) = source {
                for row in source.substitutions.iter().filter(|r| r.lang == lang && r.kind == kind && matches_source(name, &r.source)) {
                    if row.target_kind == "T" && !out.contains(&row.target.as_str()) { out.push(&row.target); }
                    visit(&row.target, &row.target_kind, lang, out, visited);
                }
            }
        }
        visit(family.split(',').next().unwrap_or(family).trim(), start_kind, lang, &mut output, &mut visited);
        let defaults_for = |source: &'static FontDb| source.defaults.iter()
            .find(|r| code.is_some() && r.lang == lang && r.code == code)
            .or_else(|| source.defaults.iter().find(|r| r.lang == lang && r.code.is_none()));
        let defaults = defaults_for(&db().primary)
            .or_else(|| defaults_for(db().secondary.as_ref()?));
        if let Some(defaults) = defaults {
            for name in &defaults.faces {
                if !output.contains(&name.as_str()) { output.push(name); }
            }
        }
        // [hwpx-cowork] Apply the product exclusion to all slots, including scalar-specific defaults.
        // 2026-12-19 기호 슬롯의 Wingdings 기호 범위 글자만 예외(`wingdings_symbol_scalar` — 한/글 2022 실측).
        output.retain(|face| !super::excluded_symbol_font(face) || wingdings_symbol_scalar(face, c));
        cache.borrow_mut().insert(key, output.clone());
        output
    })
}

#[derive(Clone, Copy)]
pub(crate) struct GlyphSelection {
    pub paint_family: &'static str,
    pub metric_face: &'static LocalFontFace,
    pub advance_em: f64,
    /// [hwpx-cowork] The glyph comes from the requested face's own GDI family
    /// (style linking only: Regular/Bold/Italic). Backends reproduce this choice
    /// from the document's family name plus bold/italic, so paint must keep that
    /// name. Only a different family (missing glyph) needs a physical face name.
    pub requested_family: bool,
}

fn face_advance(style: &FaceStyle, c: char) -> Option<f64> {
    LOCAL_FONT_FACES.get(style.index)?.advance_em(c)
        .or_else(|| style.zero_advance.binary_search(&(c as u32)).ok().map(|_| 0.0))
}

fn covered(family: &str, c: char, bold: bool, italic: bool) -> Option<GlyphSelection> {
    let paint = face_style(family, bold, italic)?;
    let paint_face = LOCAL_FONT_FACES.get(paint.index)?;
    let paint_advance = face_advance(paint, c)?;
    // Hancom's Bold property changes the outline, not the regular advance.
    // Preserve a genuine italic design when choosing that regular metric face.
    let metric = db().styles.iter().filter(|s| s.family == paint.family && s.italic == paint.italic && s.width_class == paint.width_class)
        .min_by_key(|s| (s.weight.abs_diff(400), s.index)).unwrap_or(paint);
    let metric_face = &LOCAL_FONT_FACES[metric.index];
    let metric_advance = face_advance(metric, c);
    Some(GlyphSelection { paint_family: &paint.full,
        metric_face: if metric_advance.is_some() { metric_face } else { paint_face },
        advance_em: metric_advance.unwrap_or(paint_advance), requested_family: false })
}

/// [hwpx-cowork] 2026-11-10 성능: 문자열 키 해시용 FxHash 계열 해셔(결정적·암호용 아님).
/// 같은 프로세스 안 캐시 조회만 빠르게 한다 — 결과·순회 순서를 소비하는 곳에는 쓰지 않는다.
#[derive(Default, Clone, Copy)]
pub(crate) struct FastHasher(u64);
impl std::hash::Hasher for FastHasher {
    fn finish(&self) -> u64 { self.0 }
    fn write(&mut self, bytes: &[u8]) {
        let mut chunks = bytes.chunks_exact(8);
        for chunk in &mut chunks {
            self.write_u64(u64::from_le_bytes(chunk.try_into().unwrap_or([0; 8])));
        }
        let rest = chunks.remainder();
        if !rest.is_empty() {
            let mut tail = [0u8; 8];
            tail[..rest.len()].copy_from_slice(rest);
            self.write_u64(u64::from_le_bytes(tail) ^ ((rest.len() as u64) << 59));
        }
    }
    fn write_u8(&mut self, n: u8) { self.write_u64(u64::from(n)); }
    fn write_u16(&mut self, n: u16) { self.write_u64(u64::from(n)); }
    fn write_u32(&mut self, n: u32) { self.write_u64(u64::from(n)); }
    fn write_u64(&mut self, n: u64) { self.0 = (self.0.rotate_left(5) ^ n).wrapping_mul(0x51_7c_c1_b7_27_22_0a_95); }
    fn write_usize(&mut self, n: usize) { self.write_u64(n as u64); }
}
pub(crate) type FastBuild = std::hash::BuildHasherDefault<FastHasher>;

type GlyphKey = (char, bool, bool, usize);
thread_local! {
    // [hwpx-cowork] 2026-11-10 성능: `select_glyph` 는 정적 표(LOCAL_FONT_FACES·FontDB·HFT/TTF 자료)와
    // 그 위의 순수 기억(STYLES·CANDIDATES·FACE_CACHE)만 읽는 순수 함수다 — 같은 (글꼴 목록, 글자, 진하게,
    // 기울임, 언어) 는 언제나 같은 선택이다. 0.9.0 병합 엔진은 저장 줄 재현·자간 격자·렌더 정규화가 글자마다
    // 이 선택을 여러 번 묻는다(59쪽 `2025년_전체종합보고서` 점진 열기 Node WASM 실측: select_glyph 포함 ≈400ms/회,
    // 그중 `covered` 의 스타일 목록 선형 탐색 자기 시간 ≈235ms/회 — fork 0.8.7 은 ≈93ms). 답을 기억해 같은
    // 계산을 되풀이하지 않는다. 바깥 키는 글꼴 목록 문자열(빌린 &str 로 조회 — 할당 없음).
    static GLYPHS: RefCell<(usize, HashMap<String, HashMap<GlyphKey, Option<GlyphSelection>, FastBuild>, FastBuild>)> =
        RefCell::new((0, HashMap::default()));
}
/// 기억 항목 상한(넘으면 비우고 다시 채운다 — 결과는 같고 메모리만 묶는다).
const GLYPH_MEMO_LIMIT: usize = 1 << 18;

/// [hwpx-cowork] One choice for advance, SVG, Canvas and CanvasKit. Actual
/// coverage is evidence; font-name similarity alone cannot replace a glyph.
pub(crate) fn select_glyph(family: &str, c: char, bold: bool, italic: bool, lang: usize) -> Option<GlyphSelection> {
    let key = (c, bold, italic, lang);
    // 조회 borrow 는 계산 전에 끝난다 — 계산이 HFT→TTF 로 이 함수를 다시 불러도 겹치지 않는다.
    if let Some(hit) = GLYPHS.with(|memo| memo.borrow().1.get(family).and_then(|faces| faces.get(&key).copied())) {
        return hit;
    }
    let selected = select_glyph_uncached(family, c, bold, italic, lang);
    GLYPHS.with(|memo| {
        let mut memo = memo.borrow_mut();
        if memo.0 >= GLYPH_MEMO_LIMIT {
            memo.1.clear();
            memo.0 = 0;
        }
        memo.0 += 1;
        if let Some(faces) = memo.1.get_mut(family) {
            faces.insert(key, selected);
        } else {
            let mut faces = HashMap::default();
            faces.insert(key, selected);
            memo.1.insert(family.to_string(), faces);
        }
    });
    selected
}

/// [hwpx-cowork] 2026-12-10 한/글 2022 실측:
/// 글꼴에 없는 글자를 대체 TTF 로 잴 때 한/글은 그 대체 글꼴을 **원래 글꼴의 em**(TTF unitsPerEm·HFT 설계 em —
/// 휴먼명조 512·함초롬바탕 1000·바탕 1024·SPSMJ 1000) 픽셀 높이, 보통 굵기의 GDI 글꼴로 만들어 정수 폭을 읽고,
/// 그 정수를 em 으로 나눠 글자 크기에 곱한다. 굵게·기울임·글자 크기·장평·상대 크기·첨자와 무관한 정수 하나다
/// (2026-12-11 — ㍷·㍸ 6사례 30,800문단·123,200글자 모두 일치, 굵게도 보통 굵기 폭).
/// 그 정수는 **힌팅이 들어간 값**이다 — hmtx 를 26.6 으로 반올림한 값(종전 규칙, 휴먼명조·바탕 143/143)과 대개 같지만
/// 글꼴·em·글자에 따라 ±1~2 다르다(함초롬돋움 em 1000 의 ㍷ = 969, hmtx 970 → 1064HU 와 1068HU; 비힌팅으로는 6사례 18.6%만 맞음).
/// 힌팅은 셈으로 흉내 내지 않고 이 PC 의 GDI 로 잰 차이 표를 더한다.
/// 원래 글꼴 자신(E = unitsPerEm)도 대체 길이면 같은 표를 읽는다(차이가 없으면 종전과 같은 hmtx/upm).
fn gdi_em_advance(choice: GlyphSelection, c: char, em: Option<u32>) -> GlyphSelection {
    let Some(e) = em.filter(|e| *e > 0) else { return choice; };
    let face = choice.metric_face;
    let (Some(adv), upm) = (face.advance(c), u32::from(face.upm)) else { return choice; };
    if upm == 0 || (f64::from(adv) / f64::from(upm) - choice.advance_em).abs() > 1e-9 { return choice; }
    let v = (i64::from(adv) * i64::from(e) * 64 * 2 + i64::from(upm)) / (2 * i64::from(upm));
    let w = ((v + 32) >> 6) + i64::from(gdi_hint_delta(face.file, e, c as u32));
    if upm == e && w == i64::from(adv) { return choice; }
    GlyphSelection { advance_em: w as f64 / f64::from(e), ..choice }
}

/// [hwpx-cowork] 2026-12-11 (글꼴 파일, em) → 코드 오름차순 (코드, GDI 힌팅 폭 − 비힌팅 셈). 생성물 — 손으로 고치지 않는다.
/// 2026-12-12 표는 이진 꼴(`gdi_hinted_widths.bin`, JSON 1.38MB → 175KB — 값 같음), 꼴은 생성기 머리 주석.
fn gdi_hint_delta(file: &str, em: u32, cp: u32) -> i32 {
    static TABLE: OnceLock<HashMap<(String, u32), Vec<(u32, i32)>>> = OnceLock::new();
    let table = TABLE.get_or_init(|| decode_gdi_hint_table(include_bytes!("gdi_hinted_widths.bin")).expect("generated GDI hinted widths"));
    table.get(&(file.to_string(), em))
        .and_then(|v| v.binary_search_by_key(&cp, |r| r.0).ok().map(|i| v[i].1))
        .unwrap_or(0)
}

/// 이진 폭 차이 표 읽기 — 'GHW1', LEB128 varint, 토큰 = 코드 차이 × 4 + k(+1·−1·+2·zigzag 값).
fn decode_gdi_hint_table(data: &[u8]) -> Option<HashMap<(String, u32), Vec<(u32, i32)>>> {
    struct R<'a> { d: &'a [u8], p: usize }
    impl R<'_> {
        fn n(&mut self) -> Option<u64> {
            let (mut v, mut sh) = (0u64, 0u32);
            loop {
                let x = *self.d.get(self.p)?;
                self.p += 1;
                v |= u64::from(x & 0x7F) << sh;
                if x & 0x80 == 0 { return Some(v); }
                sh += 7;
                if sh > 63 { return None; }
            }
        }
        fn s(&mut self) -> Option<&str> {
            let k = self.n()? as usize;
            let raw = self.d.get(self.p..self.p.checked_add(k)?)?;
            self.p += k;
            std::str::from_utf8(raw).ok()
        }
    }
    if data.get(..4)? != b"GHW1" { return None; }
    let mut r = R { d: data, p: 4 };
    r.s()?;
    let mut t = HashMap::new();
    for _ in 0..r.n()? {
        let file = r.s()?.to_string();
        r.n()?; // upm
        for _ in 0..r.n()? {
            let em = u32::try_from(r.n()?).ok()?;
            let count = r.n()? as usize;
            let (mut prev, mut v) = (0u64, Vec::with_capacity(count));
            for _ in 0..count {
                let tok = r.n()?;
                prev += tok >> 2;
                let d = match tok & 3 {
                    0 => 1,
                    1 => -1,
                    2 => 2,
                    _ => { let z = r.n()?; ((z >> 1) as i64 ^ -((z & 1) as i64)) as i32 }
                };
                v.push((u32::try_from(prev).ok()?, d));
            }
            t.entry((file.clone(), em)).or_insert(v);
        }
    }
    Some(t)
}

/// [hwpx-cowork] 2026-12-11 대체 길의 다른 HFT 폭도 원래 HFT 설계 단위 정수로 다시 반올림(`hft_ttf::requantize` — 한/글 2022 실측).
/// TTF 대체의 같은 규칙은 `gdi_em_advance`.
fn hft_em_advance(choice: GlyphSelection, from_em: Option<u32>, to_em: Option<u32>) -> GlyphSelection {
    GlyphSelection { advance_em: super::hft_ttf::requantize(choice.advance_em, from_em, to_em), ..choice }
}

/// 이 글꼴 목록의 원래 글꼴 em — HFT 프로그램이면 설계 em, 설치 TTF 면 unitsPerEm.
fn primary_em(primary: &str) -> Option<u32> {
    if super::hft_ttf::is_native(primary) { return super::hft_ttf::design_em(primary); }
    find_local_face(primary).map(|f| u32::from(f.upm))
}

fn select_glyph_uncached(family: &str, c: char, bold: bool, italic: bool, lang: usize) -> Option<GlyphSelection> {
    // [hwpx-cowork] Metric-only HFT keys never become paint families. The
    // mapped TTF recurses through ordinary coverage/style selection below.
    if let Some(choice) = super::hft_ttf::select_glyph(family,c,bold,italic) { return Some(choice); }
    let primary = family.split(',').next()?.trim().trim_matches(|c| c == '\'' || c == '"');
    // [hwpx-cowork] 2026-12-10 한/글 2022 실측: 원본 HFT 프로그램에 없는 글자는 표시용 대리 TTF 가 아니라
    // 그 HFT 이름의 대체 길(종류 H)·슬롯 기본 목록에서 잰다(`hft_route_candidates`). 길이 아무것도 못 찾으면 종전대로.
    if super::hft_ttf::is_native(primary) {
        if let Some(name) = super::hft_ttf::face_name(primary) {
            for (cand, hft) in hft_route_candidates(name, lang, c) {
                let choice = if hft {
                    match super::hft_ttf::metric_key_for_slot(cand, lang) {
                        Some(key) => Some(key).filter(|key| super::hft_ttf::program_covers(key, c))
                            .and_then(|key| super::hft_ttf::select_glyph(key, c, bold, italic)
                                .map(|ch| hft_em_advance(ch, super::hft_ttf::design_em(key), primary_em(primary)))),
                        // [hwpx-cowork] 2026-12-11 같은 이름 TTF 로 묶인 HFT 이름 — 그 HFT 글꼴의 글자·폭(`route_width`)을 원래 em 으로 다시 반올림, 그리기는 그 TTF.
                        None => super::hft_ttf::route_width(cand, lang, c).and_then(|(ttf, w, em)| {
                            let ch = covered(ttf, c, bold, italic)?;
                            Some(hft_em_advance(GlyphSelection { advance_em: w, ..ch }, Some(em), primary_em(primary)))
                        }),
                    }
                } else { covered_in_chain(cand, c, bold, italic).map(|ch| gdi_em_advance(ch, c, primary_em(primary))) };
                if choice.is_some() { return choice; }
            }
        }
    }
    let primary_available = find_local_face(primary).is_some();
    for (index, name) in family.split(',').map(|s| s.trim().trim_matches(|c| c == '\'' || c == '"')).enumerate() {
        // A document substFont replaces an absent font program. It is not the
        // missing-glyph chain of an installed primary (2022/2024 calibration:
        // KoPubDotum Bold + ◦ uses Haansoft Batang, not declared HCR Dotum).
        // [hwpx-cowork] The second member of an internal extracted-HFT chain
        // is the established stand-in for undecoded ranges, not a document's
        // substFont overriding an installed primary's ordinary fallback.
        // [hwpx-cowork] Wingdings is valid as the requested face, never as a text substitute.
        if index > 0 && super::excluded_symbol_font(name) { continue; }
        if index > 0 && primary_available && !super::hft_ttf::is_native(primary) { break; }
        if find_local_face(name).is_some_and(|f| f.advance_em(c).is_some() && style_of(f).is_none()) {
            // Stale style metadata cannot disprove existing coverage.
            return None;
        }
        if let Some(choice) = covered(name, c, bold, italic) {
            return Some(GlyphSelection { requested_family: index == 0, ..choice });
        }
    }
    let em = primary_em(primary);
    for name in fallback_candidates_for_char(family, lang, Some(c)) {
        if let Some(choice) = covered_in_chain(name, c, bold, italic) { return Some(gdi_em_advance(choice, c, em)); }
    }
    None
}

pub(crate) fn advance_em(family: &str, c: char, bold: bool, italic: bool, lang: usize) -> Option<f64> {
    Some(select_glyph(family, c, bold, italic, lang)?.advance_em)
}

pub(crate) fn glyph_lang(c: char) -> usize {
    if c.is_ascii() || c == '\u{00b7}' { 1 } else { super::style_resolver::detect_lang_category(c) }
}

#[cfg(test)]
mod tests {
    use super::*;
    /// [hwpx-cowork] 2026-12-12 이진 폭 표 = 예전 JSON 표(커밋 147f7e138d)와 같은 값 — 묶음 204·글자 166,234,
    /// 토큰 k 의 네 갈래(+1·−1·+2·zigzag 값 −2·−12·6)를 그 JSON 의 값으로 확인한다.
    #[test]
    fn gdi_hint_table_binary_matches_former_json_values() {
        let t = decode_gdi_hint_table(include_bytes!("gdi_hinted_widths.bin")).unwrap();
        assert_eq!(t.len(), 204);
        assert_eq!(t.values().map(Vec::len).sum::<usize>(), 166_234);
        assert_eq!(gdi_hint_delta("ahn_b.ttf", 12, 12368), -1);
        assert_eq!(gdi_hint_delta("HBATANG.TTF", 12, 520), -2);
        assert_eq!(gdi_hint_delta("HBATANG.TTF", 12, 1809), -12);
        assert_eq!(gdi_hint_delta("HBATANG.TTF", 12, 3977), 6);
        assert_eq!(gdi_hint_delta("HBATANG.TTF", 12, 0x41), 0);
        assert!(decode_gdi_hint_table(b"GHW1\x05ab").is_none());
    }
    #[test]
    fn fontdb_2022_keeps_covered_glyphs_and_follows_symbol_edges_only_on_missing() {
        assert!(select_glyph("Tahoma", '\u{2024}', false, false, 5).unwrap().paint_family.contains("Tahoma"));
        let choice = select_glyph("한컴 고딕", '\u{2024}', true, false, 5).unwrap();
        assert_eq!(choice.paint_family, "HCR Dotum Bold");
        assert_eq!(choice.metric_face.advance_em('\u{2024}'), Some(0.288));
        assert!(select_glyph("한컴 고딕", '.', true, false, 1).unwrap().paint_family.contains("Hancom Gothic"));
        // [hwpx-cowork] 2026-12-10: U+2024 도 한/글 글꼴 설정 기본 목록 그대로 — 한/글 2022 실측 Haansoft Batang.
        assert_eq!(select_glyph("Arial", '\u{2024}', false, false, 5).unwrap().paint_family, "Haansoft Batang");
    }
    /// [hwpx-cowork] 2026-12-11 한/글 2022 실측: HGPEACH.HFT 에 없는 KS 밖 음절은 `복숭아,H=휴먼중간팸체,H` —
    /// 같은 설계 TTF(HMKMP upm 512)의 폭을 복숭아 em 1000 정수로 다시 반올림(11pt 갂 708 HU·갥 752 HU).
    #[test]
    fn fontdb_hft_route_reads_a_same_design_ttf_bound_hft_name() {
        let peach = "HFTMETRIC:HGPEACH.HFT:돋움:0:0";
        assert!(!super::super::hft_ttf::program_covers(peach, '갂'));
        assert_eq!(advance_em(peach, '갂', false, false, 0), Some(0.643));
        assert_eq!(advance_em(peach, '갥', false, false, 0), Some(0.682));
        // 그 TTF 를 직접 쓰는 문서는 TTF 그대로(바뀌지 않는다).
        assert_eq!(advance_em("휴먼중간팸체", '갂', false, false, 0), Some(329.0 / 512.0));
    }
    #[test]
    fn fontdb_2022_uses_font_advances_not_unicode_halfwidth_assumptions() {
        assert_eq!(advance_em("휴먼명조", '\u{00b7}', false, false, 1), Some(1.0));
        assert_eq!(advance_em("DotumChe", '\u{300c}', false, false, 5), Some(1.0));
        assert_eq!(advance_em("Tahoma", '\u{2024}', true, false, 5), advance_em("Tahoma", '\u{2024}', false, false, 5));
        let italic = select_glyph("Times New Roman", '\u{2024}', false, true, 5).unwrap();
        assert!(italic.paint_family.contains("Italic"));
        assert!(italic.metric_face.file.to_lowercase().contains("timesi"));
    }
    #[test]
    fn fontdb_style_rows_align_with_the_generated_metrics() {
        for face in &LOCAL_FONT_FACES { assert!(style_of(face).is_some(), "{}: regenerate the font table after gen-font-metrics", face.file); }
    }
    #[test]
    fn fontdb_does_not_merge_a_semilight_gdi_family_into_the_regular_family() {
        assert_eq!(select_glyph("Malgun Gothic Semilight", '\u{2024}', false, false, 5).unwrap().paint_family, "Haansoft Batang");
        assert_eq!(select_glyph("Malgun Gothic", '\u{2024}', false, false, 5).unwrap().paint_family, "HCR Dotum");
    }
    #[test]
    fn fontdb_direct_font_advances_are_not_canvas_fit_targets() {
        let style = super::super::TextStyle { font_metric_trusted: true, ..Default::default() };
        assert_eq!(super::super::canvas_cluster_fit(&style, "a", 10.0, 20.0, None, false), None);
        assert_eq!(super::super::canvas_cluster_fit(&style, "a", 10.0, 20.0, None, true), None);
    }
    #[test]
    fn fontdb_name_resolution_preserves_tahoma_and_uses_language_defaults_when_absent() {
        use super::super::style_resolver::{resolve_font_substitution_decision, FontSubstitutionBoundary};
        for lang in 0..7 {
            assert!(resolve_font_substitution_decision("Tahoma", 1, lang).is_none());
        }
        let latin = resolve_font_substitution_decision("RegressionMissingFont", 1, 1).unwrap();
        assert_eq!(latin.0, "한컴바탕");
        assert_eq!(latin.1, FontSubstitutionBoundary::HancomFontDb);
        let hanja = resolve_font_substitution_decision("RegressionMissingFont", 1, 2).unwrap();
        assert_eq!(hanja.0, "함초롬바탕");
    }
    #[test]
    fn fontdb_exact_design_is_not_replaced_by_a_same_weight_noncondensed_sibling() {
        assert_eq!(select_glyph("SamsungOneUILatin 500C", '\u{2024}', false, false, 5).unwrap().paint_family, "SamsungOneUILatin 500C");
        assert_eq!(select_glyph("SamsungOneUILatin 700C", '\u{2024}', false, false, 5).unwrap().paint_family, "SamsungOneUILatin 700C");
    }
    #[test]
    fn fontdb_document_substitute_is_not_a_missing_glyph_fallback() {
        assert_eq!(select_glyph("KoPub돋움체 Bold,함초롬돋움", '\u{25e6}', false, false, 5).unwrap().paint_family, "Haansoft Batang");
        assert_eq!(advance_em("KoPub돋움체 Bold,함초롬돋움", '\u{25e6}', false, false, 5), Some(1.0));
        assert_eq!(select_glyph("RegressionMissingFont,함초롬돋움", '\u{2024}', false, false, 5).unwrap().paint_family, "HCR Dotum");
        assert!(has_native_hft_binding("한양신명조", 5));
        assert!(!has_native_hft_binding("가는한", 5));
    }
    #[test]
    fn fontdb_styled_face_keeps_its_family_before_unrelated_css_fallbacks() {
        assert_eq!(family_alias("Times New Roman Italic"), Some("Times New Roman"));
        let chain = super::super::render_font_family_chain("Times New Roman Italic");
        assert!(chain.find("'Times New Roman'").unwrap() < chain.find("'한컴바탕'").unwrap());
        assert_eq!(css_stretch("SamsungOneUILatin 500C"), Some("condensed"));
        assert_eq!(css_weight("SamsungOneUILatin 700C"), Some(700));
    }
    /// [hwpx-cowork] 2026-11-06: style family = Windows(GDI) name 1. The Mac name 1
    /// of KoPubWorld/Nanum fonts is the typographic family, which merged
    /// Light/Medium/Bold: Bold text on a Light face was drawn with the Bold file,
    /// and NanumSquare Bold was measured with another weight's advances.
    #[test]
    fn fontdb_style_family_is_the_gdi_family_not_the_typographic_family() {
        assert_eq!(family_alias("KoPubWorld돋움체 Light"), Some("KoPubWorldDotum Light"));
        assert_eq!(family_alias("KoPubWorld바탕체 Light"), Some("KoPubWorldBatang Light"));
        // A GDI family without a Bold member: the Bold property keeps the Light file.
        let light_bold = select_glyph("KoPubWorld돋움체 Light", '가', true, false, 0).unwrap();
        assert_eq!(light_bold.paint_family, "KoPubWorldDotum Light");
        assert!(light_bold.requested_family);
        // A heavier named design keeps its own advances.
        for (family, c) in [("나눔스퀘어 Bold", 'C'), ("나눔스퀘어 Bold", 'B'), ("KoPubWorld돋움체 Bold", '가')] {
            assert_eq!(advance_em(family, c, false, false, 1), find_local_face(family).unwrap().advance_em(c), "{family} {c}");
        }
        // Style linking inside one GDI family is unchanged (Hancom Gothic Regular/Bold).
        let gothic_bold = select_glyph("한컴 고딕", '가', true, false, 0).unwrap();
        assert!(gothic_bold.paint_family.contains("Bold") && gothic_bold.requested_family);
        assert!(!select_glyph("한컴 고딕", '\u{2024}', true, false, 5).unwrap().requested_family);
    }
}
