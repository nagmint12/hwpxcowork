//! [hwpx-cowork] 2026-12-10 한/글 2022 가 문서 글꼴 선언 하나를 언어 슬롯마다 실제 (이름, 유형)으로
//! 고르는 차례. 조판·그리기가 읽는 글꼴 조회 사본(`missing_fonts::try_lookup_context`)에서만 쓰고
//! 원본 IR·직렬화는 바꾸지 않는다.
//!
//! 근거(한/글 2022 12.0.0.3146 실측 — 사례마다 새 한/글 프로세스, 사례 18개):
//! - 있음 판정 `e`: 1 = 그 언어의 TTF 가 설치됨,
//!   2 = FontDB 에 그 언어의 HFT 가 정의됨. 실측 `한양신명조` 한·영·한자·일·외·기호 = 2,
//!   사용자 = 0 · `휴먼명조` 한 = 3, 사용자 = 1 · `한양중고딕` 외 = 0.
//! - 한/글 2022 바로 쓰기: `e == 0` 이면 고르기로. `e == 선언 유형`이거나 TTF(1)만 있으면
//!   그 이름·`e`. `e == 3` 이면 TTF(실측: 휴먼명조 TTF·HFT 선언 모두 TTF 레코드). TTF 만 있는 HFT 선언도
//!   TTF(HY신명조 HFT → TTF). HFT 만 있는(`e == 2`) 이름의 대표(REP, 0) 선언은 그 HFT 를 바로 쓴다
//!   (문서 대체 글꼴이 있어도 — 사례 16). TTF(1) 선언이면 고르기로.
//! - 한/글 2022 고르기: ① 문서 대체 글꼴이 그 언어에 있으면(`e ≠ 0`) 그것(3 → TTF) — 사례 3·4·14·15·17.
//!   ② FontDB 대체 글꼴 목록의 선언 유형 경로('백묵 바탕',T → '바탕',T).
//!   ③ 그래도 없으면 `e` 가 0 이 아니고 선언 유형과 다를 때 같은 이름의 그 유형(사례 0·9·13 — TTF 로 선언한
//!   한양신명조·한양중고딕 = HFT), 아니면 언어 기본 글꼴(기존 FontDB 기본 경로가 맡는다 — 사례 5·6).
//!
//! 이 PC 에 TTF 가 있는(`e & 1`) 이름은 바꾸지 않는다 — 실측(사례 7·8·10·11·12)과 엔진이 이미 같다.
//! TTF 비트는 언어 문자 집합까지 본다(`local_face_exists_for_lang` — 사례 18~20 Times New Roman).

use crate::model::style::{Font, SubstFont};
use crate::renderer::{
    hancom_fontdb,
    hft_ttf::metric_key_for_slot,
    local_font_width::{is_english_name_of_korean_face, local_face_exists_for_lang},
};

const TTF: u8 = 1;
const HFT: u8 = 2;

/// 한/글 있음 판정의 두 비트에 해당하는 엔진 값.
fn exists(name: &str, lang: usize) -> u8 {
    let name = name.trim();
    if name.is_empty() {
        return 0;
    }
    (local_face_exists_for_lang(name, lang) as u8) | ((hancom_fontdb::has_native_hft_binding(name, lang) as u8) << 1)
}

/// 한/글 2022 실측: HFT 로 선언한 이름이 이 언어 슬롯에서 실제로 쓰는 HFT 이름(생성물 `hft_slot_links.json`).
fn slot_link(name: &str, lang: usize) -> Option<&'static str> {
    #[derive(serde::Deserialize)]
    struct Links { links: std::collections::HashMap<String, std::collections::HashMap<String, String>> }
    static LINKS: std::sync::OnceLock<Links> = std::sync::OnceLock::new();
    let links = LINKS.get_or_init(|| serde_json::from_str(include_str!("../hft_slot_links.json")).expect("generated HFT slot links"));
    links.links.get(name)?.get(&lang.to_string()).map(String::as_str)
}

fn chosen(font: &Font, name: &str, alt_type: u8) -> Font {
    Font {
        name: name.to_string(),
        alt_type,
        default_name: (name == font.name.trim()).then(|| font.default_name.clone()).flatten(),
        ..Default::default()
    }
}

/// 문서 대체 글꼴이 이 언어에 있으면 한/글이 고르는 (이름, 유형).
fn usable_substitute(subst: Option<&SubstFont>, lang: usize) -> Option<(&str, u8)> {
    let subst = subst.filter(|s| !s.is_embedded)?;
    let face = subst.face.trim();
    match exists(face, lang) {
        0 => None,
        e => Some((face, if e & 1 != 0 { TTF } else { HFT })),
    }
}

/// [hwpx-cowork] 2026-12-23 문서 대체 글꼴이 한/글이 못 찾는 이름인가 — 한글 이름이 따로 있는 설치 글꼴의 영문 이름. 한/글 2022 실측
/// (`q66_names`, 없는 글꼴의 대체 글꼴로만 적음): `HCR Batang`·`HCR Dotum`·`Batang`·`Malgun Gothic` 은 한컴바탕, 같은 글꼴의 한글
/// 이름과 한글 이름이 없는 `Calibri`·`Palatino Linotype` 은 그 글꼴. HFT 로도 정의된 이름은 재지 않아 종전대로 둔다.
pub(super) fn substitute_is_unlisted(font: &Font) -> bool {
    font.subst_font.as_ref().filter(|subst| !subst.is_embedded).is_some_and(|subst| {
        let face = subst.face.trim();
        is_english_name_of_korean_face(face) && (0..7).all(|lang| exists(face, lang) & HFT == 0)
    })
}

/// 못 찾는 대체 글꼴을 뺀 [`choose`]. 본문도 같은 규칙이지만 지금은 목록 조판만 쓴다(본문 줄이 바뀌는 문서 122개 — 본문 단계에서 합친다).
pub(super) fn choose_for_lists(font: &Font, lang: usize) -> Option<Font> {
    if !substitute_is_unlisted(font) {
        return choose(font, lang);
    }
    let bare = Font { subst_font: None, ..font.clone() };
    Some(choose(&bare, lang).unwrap_or(bare))
}

/// 한/글이 이 선언을 이 언어에서 다른 (이름, 유형)으로 고르면 그 레코드, 같으면 `None`.
pub(super) fn choose(font: &Font, lang: usize) -> Option<Font> {
    if font.is_embedded || font.native_program.is_some() {
        return None;
    }
    let name = font.name.trim();
    let e = exists(name, lang);
    let declared = font.alt_type;
    // [hwpx-cowork] 2026-12-11 한/글 2022 실측 연결값(`hft_slot_links.json`): HFT 로 선언한
    // 이름 457개를 문서마다 새 한/글에서 열어 슬롯마다 실제로 쓴 HFT. 영문 별칭의 한자·일어·외국어·기호·사용자 슬롯은
    // 이름마다 갈린다 — HY Gyeongothic·Ahn Narrow·HY Junggothic 은 그 슬롯의 `명조` HFT(HJMJ·JPMJ·FLMJ·SPMJ·USER)를 쓰고
    // (HY Junggothic 도 한양중고딕 HFT 가 아니다), Konghan Narrow·Ganeunhan 은 HFT 를 쓰지 않는다(TTF 언어 기본). 한/글 2022 의
    // 고르기가 돌려주는 레코드는 두 갈래가 같아 그 차례로는 가를 수 없어 실측 값으로 잇는다. 표에 있는 슬롯이
    // 그 이름 자신이 아닌 HFT 일 때만 그 HFT 로 시작하고(없는 글자는 그 HFT 의 길 — 엔진의 기존 길), 표에 없는 슬롯·이름은 종전 길.
    if declared == HFT {
        if let Some(link) = slot_link(name, lang).filter(|link| *link != name) {
            let linked = Font { name: link.to_string(), ..font.clone() };
            // 이은 HFT 의 유형 고르기(그 언어의 TTF 가 있으면 TTF 등)는 같은 차례로 — 표가 다시 다른 이름으로 잇는 일은 없지만
            // (실측 표의 대상은 모두 그 슬롯에서 자기 자신) 돌고 도는 일을 막는다.
            if slot_link(link, lang).is_some_and(|next| next != link) {
                return Some(chosen(&linked, link, HFT));
            }
            return Some(choose(&linked, lang).unwrap_or_else(|| chosen(&linked, link, HFT)));
        }
    }
    // [hwpx-cowork] 2026-12-11 한/글 2022 전수 실측:
    // 그 언어의 TTF 가 있으면 HFT 선언도 TTF 레코드다(휴먼고딕 영문 = HMKMG.TTF 폭 2,948자, 휴먼옛체 한글 = TTF 1596/1596
    // · HFT 627/1596). 이름은 그대로 두고 유형만 TTF 로 — 기존 HFT 투영 규칙(휴먼고딕 → 돋움)으로 가지 않게.
    if name.is_empty() || e & 1 != 0 {
        return (!name.is_empty() && declared == HFT).then(|| chosen(font, name, TTF));
    }
    // [hwpx-cowork] 2026-12-11 한/글 2022 전수 실측(FontDB 에 HFT 행은 있지만 파일이 설치되지 않은 영문 HFT
    // 11개, 2,774자씩): 프로그램이 없는 HFT 는 쓸 수 없는 이름처럼 고른다(경로 → 언어 기본 = 한컴바탕 폭).
    // 프로그램 = 생성된 HFT 폭(`hft_ttf`) 또는 손으로 옮긴 옛 HFT 폭 표(`font_metrics_data` legacy).
    let hft_program = metric_key_for_slot(name, lang).is_some()
        || crate::renderer::font_metrics_data::legacy_hft_metric_face(name).is_some();
    if e == HFT && declared == HFT && hft_program {
        return None;
    }
    // [hwpx-cowork] 2026-12-11 한/글 2022 실측: 이 슬롯에 쓸 HFT 레코드가 없는 HFT 선언은 문서 대체 글꼴·
    // 대체 글꼴 목록보다 먼저 이 슬롯의 글꼴 정의 줄 가운데 그 이름을 품은 첫 줄의 이름으로 고른다 — 그 이름이 이 슬롯에서
    // 쓸 수 있을 때만(아니면 아래 길). 영문 별칭(Ahn Narrow → 가는안상수체·가는안상수체영문)도, 한글 이름의 다른 슬롯(고딕 기호 →
    // HY둥근고딕 — 없는 글자는 그 HFT 의 대체 길 명조 → 바탕: ˇ 412)도 이 한 규칙이다. 맞는 줄이 없으면(Human Myeongjo
    // 영문·Gothic 기호·샘물 기호) 종전 길 그대로 언어 기본(한컴바탕).
    if declared == HFT {
        let known = |alias: &str| exists(alias, lang) != 0
            && (exists(alias, lang) & 1 != 0 || metric_key_for_slot(alias, lang).is_some()
                || crate::renderer::font_metrics_data::legacy_hft_metric_face(alias).is_some());
        if let Some(sys) = hancom_fontdb::hft_system_name(name, lang).filter(|sys| *sys != name && known(sys)) {
            let aliased = Font { name: sys.to_string(), ..font.clone() };
            return Some(choose(&aliased, lang).unwrap_or_else(|| chosen(&aliased, sys, declared)));
        }
    }
    if e == HFT && declared == 0 {
        return Some(chosen(font, name, HFT));
    }
    // 고르기: 선언이 TTF 인 HFT 이름, 또는 이 언어에 없는 이름.
    if let Some((face, kind)) = usable_substitute(font.subst_font.as_ref(), lang) {
        return Some(chosen(font, face, kind));
    }
    if e == HFT && declared != HFT {
        if let Some((target, ttf)) = hancom_fontdb::route_target(name, "T", lang) {
            return Some(chosen(font, target, if ttf { TTF } else { HFT }));
        }
        return Some(chosen(font, name, HFT));
    }
    // [hwpx-cowork] 2026-12-11 한/글 2022 전수 실측(HFT 선언 이름 34개의 영문 슬롯, 한글 HFT 만 정의된 샘물·
    // 복숭아·태 헤드라인D 등): 이 언어에 HFT 도 TTF 도 없는 HFT 선언은 ② HFT 대체 경로, 없으면 ③ 언어 기본 글꼴(첫째로
    // 있는 것 — 한컴바탕: a 552·b 596·m 916). 기존 HFT 투영 규칙(샘물 → 돋움)으로 가지 않는다.
    if declared == HFT {
        if let Some((target, ttf)) = hancom_fontdb::route_target(name, "H", lang) {
            return Some(chosen(font, target, if ttf { TTF } else { HFT }));
        }
        if let Some(face) = hancom_fontdb::fallback_candidates("\u{2}", lang).into_iter()
            .find(|face| local_face_exists_for_lang(face, lang))
        {
            return Some(chosen(font, face, TTF));
        }
    }
    // 이 언어에 없는 이름 — 쓸 수 없는 문서 대체 글꼴은 한/글이 지나친다. FontDB 경로·언어 기본은
    // 기존 조회(`resolve_font_substitution_decision`)가 맡는다.
    font.subst_font.is_some().then(|| Font { subst_font: None, ..font.clone() })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn font(name: &str, alt_type: u8, subst: Option<(&str, u8)>) -> Font {
        Font {
            name: name.to_string(),
            alt_type,
            subst_font: subst.map(|(face, font_type)| SubstFont {
                face: face.to_string(),
                font_type,
                is_embedded: false,
                bin_item_id_ref: String::new(),
                resolved_bin_data_id: None,
            }),
            ..Default::default()
        }
    }

    fn pick(f: &Font, lang: usize) -> (String, u8) {
        choose(f, lang).map_or((f.name.clone(), f.alt_type), |c| (c.name, c.alt_type))
    }

    // 기대값 = 한/글 2022 실측(슬롯 값).
    // 글꼴 설치를 가정하지 않는 사례만: HFT 정의는 저장소 FontDB 자료, 없는 이름은 어디에도 없다.
    #[test]
    fn ttf_declared_hft_only_name_uses_its_hft() {
        let f = font("한양신명조", TTF, None);
        assert_eq!(pick(&f, 0), ("한양신명조".into(), HFT));
        assert_eq!(pick(&f, 1), ("한양신명조".into(), HFT));
        // 사용자 슬롯은 HFT 정의가 없다 — 기존 기본 경로로 남는다.
        assert_eq!(pick(&f, 6), ("한양신명조".into(), TTF));
    }

    // [hwpx-cowork] 2026-12-11 한/글 2022 전수 실측: HFT 선언의 영문 슬롯
    // — 그 언어의 HFT 행이 없으면 같은 이름 TTF(휴먼고딕 = HMKMG.TTF, 저장소 폭 표에 있음), 그것도 없으면 언어 기본(한컴바탕).
    #[test]
    fn hft_declaration_without_slot_hft_uses_same_name_ttf_or_language_default() {
        assert_eq!(pick(&font("휴먼고딕", HFT, None), 1), ("휴먼고딕".into(), TTF));
        assert_eq!(pick(&font("샘물", HFT, None), 1), ("한컴바탕".into(), TTF));
        // 한글 슬롯은 HFT 프로그램 그대로.
        assert_eq!(pick(&font("샘물", HFT, None), 0), ("샘물".into(), HFT));
    }

    /// [hwpx-cowork] 2026-12-11 한/글 2022 전수 실측: 영문 별칭은 그 이름이 묶인 슬롯(한글)에서만 같은 묶음의
    /// 한글 이름 폭(Ahn Narrow 가 672 = 가는안상수체), 다른 슬롯은 언어 기본(Human Myeongjo '!' 456 = 한컴바탕).
    #[test]
    fn english_hft_alias_uses_its_slot_binding_only() {
        assert_eq!(pick(&font("Ahn Narrow", HFT, None), 0).0, "가는안상수체");
        // 묶음이 없는 슬롯은 별칭을 쓰지 않는다(언어 기본은 뒤 조회 `resolve_font_substitution_decision` 이 고른다).
        assert_ne!(pick(&font("Ahn Narrow", HFT, None), 1).0, "가는안상수체");
        assert_ne!(pick(&font("Human Myeongjo", HFT, None), 1).0, "휴먼명조");
    }

    // 한/글 2022 실측(슬롯마다 쓴 HFT): 영문 별칭의 슬롯 2~6 은 이름마다 갈린다.
    #[test]
    fn english_alias_other_slots_follow_measured_links() {
        for lang in 2..=6 {
            assert_eq!(pick(&font("HY Gyeongothic", HFT, None), lang), ("명조".into(), HFT), "HY Gyeongothic {lang}");
            assert_eq!(pick(&font("Ahn Narrow", HFT, None), lang), ("명조".into(), HFT), "Ahn Narrow {lang}");
            // 한양중고딕 HFT 가 정의된 슬롯이어도 영문 별칭은 그 슬롯의 명조 HFT 다.
            assert_eq!(pick(&font("HY Junggothic", HFT, None), lang), ("명조".into(), HFT), "HY Junggothic {lang}");
            // Konghan Narrow 는 이 슬롯들에서 HFT 를 쓰지 않는다(종전 길).
            assert_ne!(pick(&font("Konghan Narrow", HFT, None), lang).0, "명조", "Konghan Narrow {lang}");
        }
        assert_eq!(pick(&font("Ahn Narrow", HFT, None), 1).0, "가는안상수체영문");
        assert_eq!(pick(&font("HY Gyeongothic", HFT, None), 0).0, "한양견고딕");
    }

    #[test]
    fn representative_declaration_uses_hft_before_document_substitute() {
        let f = font("한양신명조", 0, Some(("없는글꼴다라", TTF)));
        assert_eq!(pick(&f, 0), ("한양신명조".into(), HFT));
    }

    /// [hwpx-cowork] 한/글 2022 실측 `q66_names`: 대체 글꼴은 한글 이름으로 적은 것만 찾고, 한글 이름이 없는 글꼴은 영문 이름으로 찾는다.
    #[test]
    fn english_names_of_korean_faces_are_not_found_as_substitutes() {
        let pick = |subst: &str| choose_for_lists(&font("없는글꼴가나", TTF, Some((subst, TTF))), 1).map(|f| f.name);
        for english in ["HCR Batang", "HCR Dotum", "Batang", "Malgun Gothic"] {
            assert_eq!(pick(english).as_deref(), Some("없는글꼴가나"), "{english}");
        }
        for found in ["함초롬바탕", "함초롬돋움", "바탕", "맑은 고딕", "Calibri", "Palatino Linotype"] {
            assert_eq!(pick(found).as_deref(), Some(found));
        }
        // 본문은 아직 종전대로다.
        assert_eq!(choose(&font("없는글꼴가나", TTF, Some(("HCR Batang", TTF))), 1).unwrap().name, "HCR Batang");
    }

    #[test]
    fn missing_document_substitute_is_skipped() {
        let f = font("한양신명조", TTF, Some(("없는글꼴다라", TTF)));
        assert_eq!(pick(&f, 0), ("한양신명조".into(), HFT));
        let missing = font("없는글꼴가나", TTF, Some(("없는글꼴다라", TTF)));
        let chosen = choose(&missing, 0).expect("unusable substitute dropped");
        assert_eq!((chosen.name.as_str(), chosen.alt_type, chosen.subst_font.is_none()), ("없는글꼴가나", TTF, true));
    }

    // 실측 사례 20: 문서 대체 글꼴 Times New Roman 은 한글·한자·일어 슬롯에서 건너뛰고 그 밖 슬롯에서 쓴다.
    // (글꼴 표는 저장소의 생성물 — 실행하는 PC 의 설치 글꼴과 무관하다.)
    #[test]
    fn latin_only_substitute_is_skipped_in_cjk_slots() {
        let f = font("한양신명조", TTF, Some(("Times New Roman", TTF)));
        assert_eq!(pick(&f, 0), ("한양신명조".into(), HFT));
        assert_eq!(pick(&f, 2), ("한양신명조".into(), HFT));
        assert_eq!(pick(&f, 3), ("한양신명조".into(), HFT));
        assert_eq!(pick(&f, 1), ("Times New Roman".into(), TTF));
        assert_eq!(pick(&f, 4), ("Times New Roman".into(), TTF));
        assert_eq!(pick(&f, 6), ("Times New Roman".into(), TTF));
    }

    #[test]
    fn hft_document_substitute_for_missing_name() {
        let f = font("없는글꼴가나", HFT, Some(("한양신명조", HFT)));
        assert_eq!(pick(&f, 1), ("한양신명조".into(), HFT));
    }

    #[test]
    fn declared_hft_with_hft_program_is_kept() {
        assert!(choose(&font("한양신명조", HFT, None), 0).is_none());
        assert!(choose(&font("없는글꼴가나", TTF, None), 0).is_none());
    }
}
