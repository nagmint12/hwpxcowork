//! 한컴 Print로 확인한 HWPX 결측 언어 슬롯의 기본 조회 문맥.

use std::borrow::Cow;

use crate::model::{
    document::{DocInfo, Document},
    style::{CharShape, Font},
};

/// 글자모양 표가 없는 HWPX는 0번 run 참조도 해소할 수 없다. 한컴 Print는
/// 이를 10pt 기본 글자로 복구한다. 원본 IR에 속성을 추가하지 않는다.
pub(crate) fn missing_char_table(document: &Document) -> bool {
    document.layout_profile().hwpx_container() && document.doc_info.char_shapes.is_empty()
}

/// 명시한 다른 언어의 face를 비어 있는 영문 슬롯으로 복제하지 않는다.
/// 원본 0번 참조의 기본값만 제공하며 원본 IR과 직렬화는 변경하지 않는다.
pub(crate) fn missing_latin_default(document: &Document) -> Option<&'static str> {
    (document.layout_profile().hwpx_container()
        && document
            .doc_info
            .font_faces
            .get(1)
            .is_some_and(Vec::is_empty)
        && document
            .doc_info
            .char_shapes
            .iter()
            .any(|shape| shape.font_ids[1] == 0))
    .then_some("한컴바탕")
}

/// [hwpx-cowork] 2026-12-23 글꼴을 고르는 규칙. 목록 조판은 한/글처럼 영문 이름의 대체 글꼴을 못 찾는 것으로 본다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum FontRule {
    Body,
    Lists,
}

/// 목록 조판의 글꼴이 본문과 다를 수 있는 문서인가.
pub(super) fn lists_choose_differently(document: &Document) -> bool {
    document.doc_info.font_faces.iter().flatten().any(super::hancom_font_choice::substitute_is_unlisted)
}

pub(super) fn lookup_context(document: &Document, rule: FontRule) -> Cow<'_, DocInfo> {
    match try_lookup_context(document, &super::storage::Unbounded, rule) {
        Ok(lookup) => lookup,
        Err(never) => match never {},
    }
}

pub(super) fn try_lookup_context<'a, S: super::storage::Storage>(
    document: &'a Document,
    storage: &S,
    rule: FontRule,
) -> Result<Cow<'a, DocInfo>, S::Error> {
    let choose = match rule {
        FontRule::Body => super::hancom_font_choice::choose,
        FontRule::Lists => super::hancom_font_choice::choose_for_lists,
    };
    let info = try_missing_context(document, storage)?;
    // [hwpx-cowork] 2026-12-10 한/글 2022 의 글꼴 고르기 차례를 조회 사본에 싣는다.
    // 유형을 적는 형식(HWPX·HWP5)만 — HWP3 글꼴 목록에는 유형이 없다.
    if matches!(
        document.provenance.format,
        crate::model::provenance::SourceFormat::Hwpx | crate::model::provenance::SourceFormat::Hwp5
    ) {
        let picks: Vec<(usize, usize, Font)> = info
            .font_faces
            .iter()
            .enumerate()
            .flat_map(|(lang, fonts)| {
                fonts.iter().enumerate().filter_map(move |(id, font)| {
                    choose(font, lang).map(|pick| (lang, id, pick))
                })
            })
            .collect();
        if !picks.is_empty() {
            let mut owned = match info {
                Cow::Borrowed(borrowed) => storage.clone_doc_info(borrowed)?,
                Cow::Owned(owned) => owned,
            };
            for (lang, id, pick) in picks {
                owned.font_faces[lang][id] = pick;
            }
            return Ok(Cow::Owned(owned));
        }
    }
    Ok(info)
}

fn try_missing_context<'a, S: super::storage::Storage>(
    document: &'a Document,
    storage: &S,
) -> Result<Cow<'a, DocInfo>, S::Error> {
    if missing_char_table(document) {
        let mut info = storage.clone_doc_info(&document.doc_info)?;
        storage.push(
            &mut info.char_shapes,
            CharShape {
                base_size: 1000,
                ..Default::default()
            },
        )?;
        let extra = 7usize.saturating_sub(info.font_faces.len());
        storage.reserve(&mut info.font_faces, extra)?;
        info.font_faces.resize_with(7, Vec::new);
        for fonts in &mut info.font_faces {
            if fonts.is_empty() {
                // 결측 표의 최초 Print는 Gulim을 사용한다. Save가 나중에
                // 기록한 한컴바탕 선언으로 원래 Print를 바꾸지 않는다.
                storage.push(
                    fonts,
                    Font {
                        name: storage.string("굴림")?,
                        alt_type: 1,
                        default_name: Some(storage.string("Gulim")?),
                        ..Default::default()
                    },
                )?;
            }
        }
        return Ok(Cow::Owned(info));
    }
    let Some(name) = missing_latin_default(document) else {
        return Ok(Cow::Borrowed(&document.doc_info));
    };
    let mut info = storage.clone_doc_info(&document.doc_info)?;
    storage.reserve(&mut info.font_faces[1], 1)?;
    info.font_faces[1].push(Font {
        name: storage.string(name)?,
        alt_type: 1,
        default_name: Some(storage.string("Haansoft Batang")?),
        ..Default::default()
    });
    Ok(Cow::Owned(info))
}
