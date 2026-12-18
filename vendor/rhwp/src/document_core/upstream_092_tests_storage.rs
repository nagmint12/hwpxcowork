//! [hwpx-cowork] 2026-12-07 upstream rhwp v0.9.2 에서 옮긴 고침의 시험(storage 갈래).
//! 꼴은 upstream_092_tests.rs 머리말을 따른다 — 업스트림 `tests/cases/*.rs` 의 기대값을 우리 판의 API 로 옮긴
//! lib 시험이다(Cargo.toml `[[test]]` 대상은 늘리지 않는다). 업스트림 시험이 큰 표본(`samples/exam_kor.hwp` 10MB 등)을
//! 읽는 것은 같은 결함을 드러내는 합성 문서로 바꿨다. 옮긴 목록·전후 결과는
//! `artifacts/rhwp-092-port-20261207/PORT-LOG-storage.md`.

#[allow(unused_imports)]
use crate::document_core::DocumentCore;
#[allow(unused_imports)]
use serde_json::Value;

use crate::document_core::hyperlink::HyperlinkTarget;
use crate::model::control::{Control, Field, FieldType};
use crate::model::shape::ShapeObject;
use crate::model::style::FillType;
use std::io::{Cursor, Read};

/// 1×1 PNG (업스트림 issue_9766 시험과 같은 바이트).
const PNG: &[u8] = &[
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 4, 0,
    0, 0, 181, 28, 12, 2, 0, 0, 0, 11, 73, 68, 65, 84, 120, 218, 99, 252, 255, 31, 0, 3, 3, 2, 0,
    239, 191, 151, 217, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
];

fn json_usize(json: &str, key: &str) -> usize {
    let value: Value = serde_json::from_str(json).expect("응답 JSON");
    value[key]
        .as_u64()
        .unwrap_or_else(|| panic!("{key}: {json}")) as usize
}

fn zip_text(hwpx: &[u8], name: &str) -> String {
    let mut zip = zip::ZipArchive::new(Cursor::new(hwpx)).expect("zip");
    let mut xml = String::new();
    zip.by_name(name)
        .unwrap_or_else(|e| panic!("{name}: {e}"))
        .read_to_string(&mut xml)
        .expect("utf-8");
    xml
}

// ── #9569 HWP 그림 deflate 재사용 때 gzip 꼬리 빼기 ─────────────────────────────
// 업스트림 tests/cases/hwpx_bindata_save_passthrough.rs::hwp_source_reuses_stored_deflate_stream 은
// samples/exam_kor.hwp(10MB)를 읽는다. 같은 조건(HWP5 저장 스트림 = raw deflate + gzip 꼬리 8바이트)을
// 리졸버로 합성해 저장 경로(`reusable_deflate`)를 그대로 지난다.

#[derive(Debug)]
struct Hwp5StreamWithTrailer {
    payload: Vec<u8>,
    stored: Vec<u8>,
}

impl crate::model::bin_data::BinDataResolver for Hwp5StreamWithTrailer {
    fn resolve(&self, _key: &str) -> Vec<u8> {
        self.payload.clone()
    }
    fn resolve_limited(&self, _key: &str, max_bytes: usize) -> Option<Vec<u8>> {
        (self.payload.len() <= max_bytes).then(|| self.payload.clone())
    }
    fn resolve_raw(&self, _key: &str) -> Option<crate::model::bin_data::StoredBinData> {
        Some(crate::model::bin_data::StoredBinData {
            bytes: self.stored.clone(),
            compressed: true,
        })
    }
}

/// BinData/ 아래 deflate 엔트리의 (이름, 압축 바이트, 해제 바이트).
fn bin_data_entries(zip_bytes: &[u8]) -> Vec<(String, Vec<u8>, Vec<u8>)> {
    let mut archive = zip::ZipArchive::new(Cursor::new(zip_bytes.to_vec())).expect("zip");
    let mut entries = Vec::new();
    for index in 0..archive.len() {
        let (name, raw) = {
            let mut entry = archive.by_index_raw(index).expect("raw entry");
            let name = entry.name().expect("entry name").into_owned();
            if !name.starts_with("BinData/")
                || entry.compression() != zip::CompressionMethod::Deflated
            {
                continue;
            }
            let mut raw = Vec::new();
            entry.read_to_end(&mut raw).expect("read raw");
            (name, raw)
        };
        let mut content = Vec::new();
        archive
            .by_index(index)
            .expect("entry")
            .read_to_end(&mut content)
            .expect("read content");
        entries.push((name, raw, content));
    }
    entries
}

#[test]
fn hwp_stored_deflate_with_gzip_trailer_is_reused_without_the_trailer() {
    use std::io::Write;
    // 그림 내용: 압축이 실제로 일어날 만큼의 바이트
    let payload: Vec<u8> = (0..4096u32).map(|i| (i % 251) as u8 ^ (i / 97) as u8).collect();
    let mut encoder = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
    encoder.write_all(&payload).unwrap();
    let deflate = encoder.finish().unwrap();
    let mut crc = flate2::Crc::new();
    crc.update(&payload);
    // HWP5 저장 스트림 = raw deflate + gzip 꼬리(CRC-32, 원래 크기)
    let mut stored = deflate.clone();
    stored.extend_from_slice(&crc.sum().to_le_bytes());
    stored.extend_from_slice(&(payload.len() as u32).to_le_bytes());

    let mut core = DocumentCore::new_empty();
    core.create_blank_document_native().unwrap();
    core.insert_picture_native(0, 0, 0, &[], PNG, 1000, 1000, 1, 1, "png", "그림", None, None)
        .unwrap();
    let doc = core.document_mut();
    assert_eq!(doc.bin_data_content.len(), 1, "그림 BinData 하나");
    doc.bin_data_content[0].data = crate::model::bin_data::BinDataBytes::Lazy {
        resolver: std::sync::Arc::new(Hwp5StreamWithTrailer {
            payload: payload.clone(),
            stored,
        }),
        key: "BIN0001.png".to_string(),
    };

    let saved = core.export_hwpx_native().expect("HWPX 저장");
    let entries = bin_data_entries(&saved);
    let (name, raw, content) = entries
        .iter()
        .find(|(_, _, content)| *content == payload)
        .expect("그림 엔트리");
    assert!(
        *raw == deflate,
        "{name}: HWPX 엔트리는 원본 deflate 스트림까지만 담아야 한다(꼬리 {}바이트 포함 여부: {})",
        raw.len() as isize - deflate.len() as isize,
        raw.len() == deflate.len() + 8
    );
    assert_eq!(*content, payload);

    // 다시 열어 저장해도 같은 그림
    let reopened = DocumentCore::from_bytes(&saved).expect("다시 열기");
    let again = bin_data_entries(&reopened.export_hwpx_native().expect("다시 저장"));
    assert!(again.iter().any(|(_, raw2, content2)| *content2 == payload && *raw2 == deflate));
}

// ── #9874(a) 셀·글상자 그림 넣기·옮기기의 char_count += 8 ───────────────────────────
// 업스트림 tests/cases/issue_9766_cell_picture_hyperlink_roundtrip.rs 그대로.

#[test]
fn cell_picture_insertion_keeps_existing_link_in_both_storage_formats() {
    let mut source = DocumentCore::new_empty();
    source.create_blank_document_native().unwrap();
    source.create_table_native(0, 0, 0, 1, 1).unwrap();
    let (parent, outer) = source.document().sections[0]
        .paragraphs
        .iter()
        .enumerate()
        .find_map(|(pi, paragraph)| {
            paragraph
                .controls
                .iter()
                .position(|control| matches!(control, Control::Table(_)))
                .map(|control| (pi, control))
        })
        .unwrap();
    let outer_path = [(outer, 0, 0)];
    source
        .create_table_in_cell_by_path_native(0, parent, &outer_path, 0, 1, 1, None, None, false)
        .unwrap();
    let target = HyperlinkTarget {
        section: 0,
        para: parent,
        cell_path: vec![outer_path[0], (0, 0, 0)],
    };
    let text = "앞링크 / 뒤링크 / 그림";
    source
        .insert_text_in_cell_by_path(0, parent, &target.cell_path, 0, text)
        .unwrap();
    source
        .insert_hyperlink_native(&target, 0, 3, "https://example.org/old")
        .unwrap();
    let before = source.hyperlinks_native(&target).unwrap();

    for offset in [9, text.chars().count()] {
        let mut doc = DocumentCore::from_bytes(&source.export_hwpx_native().unwrap()).unwrap();
        assert_eq!(doc.hyperlinks_native(&target).unwrap(), before);
        doc.insert_picture_in_cell_native(
            0,
            parent,
            offset,
            &target.cell_path,
            PNG,
            720,
            720,
            1,
            1,
            "png",
            "sample",
            None,
            None,
        )
        .unwrap();
        assert_eq!(doc.hyperlinks_native(&target).unwrap(), before);

        for hwpx in [false, true] {
            let save = |doc: &DocumentCore| {
                if hwpx {
                    doc.export_hwpx_native()
                } else {
                    doc.export_hwp_with_adapter_snapshot()
                }
                .unwrap()
            };
            let first = DocumentCore::from_bytes(&save(&doc)).unwrap();
            let again = DocumentCore::from_bytes(&save(&first)).unwrap();
            for reopened in [first, again] {
                assert_eq!(
                    reopened.hyperlinks_native(&target).unwrap(),
                    before,
                    "offset {offset}, HWPX {hwpx}"
                );
                assert_eq!(
                    reopened
                        .get_control_image_data_native(0, parent, &target.cell_path, 1)
                        .unwrap(),
                    PNG
                );
            }
        }
    }
}

/// [hwpx-cowork] 업스트림은 셀 넣기만 고쳤다. 띄운 그림 옮기기(`relocate_floating_picture_native`)도
/// 원본 문단에서는 `remove_control` 이 char_count 를 8 줄이는데 도착 문단은 늘리지 않았다 — 같은 결함.
#[test]
fn relocated_floating_picture_moves_its_eight_unit_slot() {
    let mut doc = DocumentCore::new_empty();
    doc.create_blank_document_native().unwrap();
    doc.insert_text_native(0, 0, 0, "가나다라").unwrap();
    doc.split_paragraph_native(0, 0, 2, None).unwrap();
    let made = doc
        .insert_picture_native(0, 0, 1, &[], PNG, 1500, 1500, 1, 1, "png", "옮길 그림", None, None)
        .unwrap();
    let control = json_usize(&made, "controlIdx");
    let count = |doc: &DocumentCore, para: usize| doc.document().sections[0].paragraphs[para].char_count;
    let (src_before, dst_before) = (count(&doc, 0), count(&doc, 1));

    doc.relocate_floating_picture_native(0, 0, &[], control, 0, 1, 1, &[], 0, 0)
        .unwrap();
    assert_eq!(count(&doc, 0), src_before - 8, "원본 문단은 8칸 줄어든다");
    assert_eq!(count(&doc, 1), dst_before + 8, "도착 문단은 8칸 늘어난다");
    let dst = &doc.document().sections[0].paragraphs[1];
    assert_eq!(dst.text, "다라");
    assert!(matches!(dst.controls.first(), Some(Control::Picture(_))));

    // 저장 뒤에도 그림이 도착 문단에 남고 글이 그대로다.
    for bytes in [doc.export_hwpx_native().unwrap(), doc.export_hwp_native().unwrap()] {
        let reopened = DocumentCore::from_bytes(&bytes).unwrap();
        let p = &reopened.document().sections[0].paragraphs;
        assert_eq!(p[0].text, "가나");
        assert_eq!(p[1].text, "다라");
        assert!(p[1].controls.iter().any(|c| matches!(c, Control::Picture(_))));
        assert_eq!(p[1].char_count, dst_before + 8);
    }
}

// ── #9874(b) find_link 중복 ID 거절 ─────────────────────────────────────────────
// 업스트림 tests/cases/issue_9764_duplicate_hyperlink_id.rs 그대로.

fn save_link_doc(doc: &DocumentCore, hwpx: bool) -> Vec<u8> {
    if hwpx {
        doc.export_hwpx_native()
    } else {
        doc.export_hwp_with_adapter_snapshot()
    }
    .unwrap()
}

#[test]
fn duplicate_link_ids_reject_mutations_without_affecting_unique_links() {
    let mut doc = DocumentCore::new_empty();
    doc.create_blank_document_native().unwrap();
    let target = HyperlinkTarget::body(0, 0);
    doc.insert_text_native(0, 0, 0, "Old / Next / Third").unwrap();
    let first = doc
        .insert_hyperlink_native(&target, 0, 3, "https://example.org/first")
        .unwrap();
    let second = doc
        .insert_hyperlink_native(&target, 6, 10, "https://example.org/second")
        .unwrap();
    let third = doc
        .insert_hyperlink_native(&target, 13, 18, "https://example.org/third")
        .unwrap();
    let controls = &mut doc.document_mut().sections[0].paragraphs[0].controls;
    let field = controls
        .iter_mut()
        .find_map(|control| match control {
            Control::Field(field) if field.field_id == second => Some(field),
            _ => None,
        })
        .unwrap();
    field.field_id = first;

    for input_hwpx in [false, true] {
        let mut reopened = DocumentCore::from_bytes(&save_link_doc(&doc, input_hwpx)).unwrap();
        let before = reopened.hyperlinks_native(&target).unwrap();
        let ids: Vec<_> = before.iter().map(|link| link.field_id).collect();
        assert_eq!(ids, [first, first, third], "입력 HWPX {input_hwpx}");
        let before_bytes = save_link_doc(&reopened, false);

        for result in [
            reopened.update_hyperlink_native(&target, first, "https://example.org/wrong"),
            reopened.replace_hyperlink_text_native(&target, first, "Wrong"),
        ] {
            assert!(result.unwrap_err().to_string().contains("필드 ID가 중복"));
        }
        assert!(reopened
            .remove_hyperlink_native(&target, first)
            .unwrap_err()
            .to_string()
            .contains("필드 ID가 중복"));
        assert_eq!(reopened.hyperlinks_native(&target).unwrap(), before);
        assert_eq!(save_link_doc(&reopened, false), before_bytes);

        reopened
            .update_hyperlink_native(&target, third, "https://example.org/updated")
            .unwrap();
        for output_hwpx in [false, true] {
            let first_open = DocumentCore::from_bytes(&save_link_doc(&reopened, output_hwpx)).unwrap();
            let second_open =
                DocumentCore::from_bytes(&save_link_doc(&first_open, output_hwpx)).unwrap();
            for candidate in [first_open, second_open] {
                let links = candidate.hyperlinks_native(&target).unwrap();
                assert_eq!(&links[..2], &before[..2]);
                assert_eq!(links[2].field_id, third);
                assert_eq!(links[2].text, "Third");
                assert_eq!(links[2].uri, "https://example.org/updated");
            }
        }
    }
}

// ── #9889 hp:chart 의 shapeComment ─────────────────────────────────────────────
// 업스트림 tests/cases/issue_9889_hwpx_chart_shape_comment.rs 그대로(표본은 우리 나무에도 있는 tests/fixtures).

const ONE_CHART: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/fixtures/inline-control-move/chart-before.hwpx"
);
const CONTAINER_CHARTS: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/fixtures/container_charts/container-charts.hwpx"
);
const CHART_DESCRIPTION: &str = "분기별 매출 차트";

fn open_path(path: &str) -> DocumentCore {
    let bytes = std::fs::read(path).unwrap_or_else(|e| panic!("read {path}: {e}"));
    DocumentCore::from_bytes(&bytes).expect("표본 열기")
}

fn chart_elements(xml: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut rest = xml;
    while let Some(start) = rest.find("<hp:chart ") {
        let end = start + rest[start..].find("</hp:chart>").expect("차트 끝") + "</hp:chart>".len();
        out.push(&rest[start..end]);
        rest = &rest[end..];
    }
    out
}

fn is_chart(control: &Control) -> bool {
    matches!(control, Control::Shape(s) if matches!(&**s, ShapeObject::Ole(o) if o.chart_id_ref.is_some()))
}

fn description_of(control: &Control) -> String {
    match control {
        Control::Shape(shape) => shape.common().description.clone(),
        other => panic!("도형이 아님: {other:?}"),
    }
}

#[test]
fn body_chart_description_survives_hwpx_save() {
    let mut core = open_path(ONE_CHART);
    let index = core.document().sections[0].paragraphs[0]
        .controls
        .iter()
        .position(is_chart)
        .expect("본문 차트");
    core.set_shape_properties_native(
        0,
        0,
        index,
        &format!(r#"{{"description":"{CHART_DESCRIPTION}"}}"#),
    )
    .expect("설명 쓰기");

    let saved = core.export_hwpx_native().expect("HWPX 저장");
    let xml = zip_text(&saved, "Contents/section0.xml");
    let charts = chart_elements(&xml);
    assert_eq!(charts.len(), 1, "{xml}");
    assert!(
        charts[0].ends_with(&format!(
            "<hp:outMargin left=\"0\" right=\"0\" top=\"0\" bottom=\"0\"/><hp:shapeComment>{CHART_DESCRIPTION}</hp:shapeComment></hp:chart>"
        )),
        "설명은 outMargin 뒤 차트 끝에: {}",
        charts[0]
    );

    let reopened = DocumentCore::from_bytes(&saved).expect("다시 열기");
    let control = &reopened.document().sections[0].paragraphs[0].controls[index];
    assert_eq!(description_of(control), CHART_DESCRIPTION);
}

#[test]
fn cell_chart_description_survives_hwpx_save() {
    let mut core = open_path(CONTAINER_CHARTS);
    let (table, cell_para, inner) = {
        let para = &core.document().sections[0].paragraphs[0];
        let mut found = None;
        'outer: for (table_index, control) in para.controls.iter().enumerate() {
            let Control::Table(table) = control else { continue };
            for (cell_para, paragraph) in table.cells[0].paragraphs.iter().enumerate() {
                if let Some(inner) = paragraph.controls.iter().position(is_chart) {
                    found = Some((table_index, cell_para, inner));
                    break 'outer;
                }
            }
        }
        found.expect("셀 0 차트")
    };
    let path = format!(r#"[{{"controlIndex":{table},"cellIndex":0,"cellParaIndex":{cell_para}}}]"#);
    core.set_cell_shape_properties_by_path_native(
        0,
        0,
        &path,
        inner,
        &format!(r#"{{"description":"{CHART_DESCRIPTION}"}}"#),
    )
    .expect("셀 차트 설명 쓰기");

    let saved = core.export_hwpx_native().expect("HWPX 저장");
    let reopened = DocumentCore::from_bytes(&saved).expect("다시 열기");
    let Control::Table(table) = &reopened.document().sections[0].paragraphs[0].controls[table] else {
        panic!("표가 아님")
    };
    assert_eq!(
        description_of(&table.cells[0].paragraphs[cell_para].controls[inner]),
        CHART_DESCRIPTION
    );
}

#[test]
fn chart_without_description_writes_no_shape_comment() {
    let core = open_path(CONTAINER_CHARTS);
    let saved = core.export_hwpx_native().expect("HWPX 저장");
    let xml = zip_text(&saved, "Contents/section0.xml");
    let charts = chart_elements(&xml);
    assert!(!charts.is_empty());
    for chart in charts {
        assert!(!chart.contains("shapeComment"), "{chart}");
    }
}

// ── #9887 채우기 '없음'이 저장 뒤 되살아남 ───────────────────────────────────────
// 업스트림 tests/cases/issue_9887_hwpx_shape_fill_none.rs 그대로.

/// COLORREF(0x00BBGGRR) 노랑. HWPX 에는 `#FFFF00` 으로 쓰인다.
const YELLOW: u32 = 0x0000_FFFF;

fn yellow_rect() -> (DocumentCore, usize, usize) {
    let mut core = DocumentCore::new_empty();
    core.create_blank_document_native().expect("빈 문서");
    let made = core
        .create_shape_control_native(
            0,
            0,
            0,
            9000,
            6000,
            0,
            2000,
            false,
            "InFrontOfText",
            "rectangle",
            false,
            false,
            &[],
        )
        .expect("사각형");
    let (para, control) = (json_usize(&made, "paraIdx"), json_usize(&made, "controlIdx"));
    set_shape(
        &mut core,
        para,
        control,
        &format!(r#"{{"fillType":"solid","fillBgColor":{YELLOW}}}"#),
    );
    (core, para, control)
}

fn set_shape(core: &mut DocumentCore, para: usize, control: usize, props: &str) {
    core.set_shape_properties_native(0, para, control, props)
        .unwrap_or_else(|e| panic!("{props}: {e:?}"));
}

fn saved_rect_xml(hwpx: &[u8]) -> String {
    let xml = zip_text(hwpx, "Contents/section0.xml");
    let start = xml.find("<hp:rect").expect("저장본에 사각형");
    let end = start + xml[start..].find("</hp:rect>").expect("사각형 끝");
    xml[start..end].to_string()
}

fn reopened_fill(bytes: &[u8], para: usize, control: usize) -> (FillType, String) {
    let core = DocumentCore::from_bytes(bytes).expect("다시 열기");
    let props: Value = serde_json::from_str(
        &core
            .get_shape_properties_native(0, para, control)
            .expect("속성 조회"),
    )
    .expect("속성 JSON");
    let fill_type = match &core.document().sections[0].paragraphs[para].controls[control] {
        Control::Shape(shape) => shape.drawing().expect("그리기 개체").fill.fill_type,
        other => panic!("도형이 아님: {other:?}"),
    };
    (fill_type, props["fillType"].as_str().expect("fillType").to_string())
}

#[test]
fn removed_fill_stays_removed_after_hwpx_save() {
    let (mut core, para, control) = yellow_rect();
    set_shape(&mut core, para, control, r#"{"fillType":"none"}"#);

    let hwpx = core.export_hwpx_native().expect("HWPX 저장");
    let rect = saved_rect_xml(&hwpx);
    assert!(!rect.contains("fillBrush"), "채우기 없는 사각형에 붓이 남음: {rect}");
    assert_eq!(reopened_fill(&hwpx, para, control), (FillType::None, "none".into()));
}

#[test]
fn removed_fill_sent_with_its_old_color_stays_removed() {
    let (mut core, para, control) = yellow_rect();
    set_shape(
        &mut core,
        para,
        control,
        &format!(r#"{{"fillType":"none","fillBgColor":{YELLOW},"fillPatColor":0,"fillPatType":-1}}"#),
    );

    let hwpx = core.export_hwpx_native().expect("HWPX 저장");
    assert!(!saved_rect_xml(&hwpx).contains("fillBrush"));
    assert_eq!(reopened_fill(&hwpx, para, control), (FillType::None, "none".into()));
}

#[test]
fn solid_fill_still_round_trips_through_hwpx() {
    let (core, para, control) = yellow_rect();

    let hwpx = core.export_hwpx_native().expect("HWPX 저장");
    let rect = saved_rect_xml(&hwpx);
    assert!(rect.contains(r##"faceColor="#FFFF00""##), "{rect}");
    assert_eq!(reopened_fill(&hwpx, para, control), (FillType::Solid, "solid".into()));
}

#[test]
fn removed_fill_stays_removed_after_hwp_save() {
    let (mut core, para, control) = yellow_rect();
    set_shape(&mut core, para, control, r#"{"fillType":"none"}"#);

    let hwp = core.export_hwp_native().expect("HWP 저장");
    assert_eq!(reopened_fill(&hwp, para, control), (FillType::None, "none".into()));
}

// ── #9906 서로 엇갈린 필드 범위 ─────────────────────────────────────────────────
// 업스트림 tests/cases/issue_9906_crossing_field_ranges.rs 그대로.

const LINK: (usize, usize) = (1, 3);

fn with_link_and_memo(memo: (usize, usize)) -> DocumentCore {
    let mut core = DocumentCore::new_empty();
    core.create_blank_document_native().unwrap();
    core.insert_text_native(0, 0, 0, "가나다라마바").unwrap();
    core.insert_hyperlink_native(&HyperlinkTarget::body(0, 0), LINK.0, LINK.1, "https://a.example")
        .unwrap();
    core.insert_memo_at(0, 0, memo.0, memo.1, "작성자", "m").unwrap();
    core
}

/// (링크 범위, 메모 범위)
fn spans(core: &DocumentCore) -> (Vec<(usize, usize)>, Vec<(usize, usize)>) {
    let para = &core.document().sections[0].paragraphs[0];
    let (mut links, mut memos) = (Vec::new(), Vec::new());
    for range in &para.field_ranges {
        let Some(Control::Field(field)) = para.controls.get(range.control_idx) else {
            continue;
        };
        let span = (range.start_char_idx, range.end_char_idx);
        match field.field_type {
            FieldType::Hyperlink => links.push(span),
            FieldType::Memo => memos.push(span),
            _ => {}
        }
    }
    (links, memos)
}

fn check_crossing(memo: (usize, usize)) {
    let core = with_link_and_memo(memo);
    let expected = (vec![LINK], vec![memo]);
    assert_eq!(spans(&core), expected, "편집 직후 {memo:?}");
    for (format, bytes) in [
        ("HWP", core.export_hwp_native().unwrap()),
        ("HWPX", core.export_hwpx_native().unwrap()),
    ] {
        let reopened = DocumentCore::from_bytes(&bytes).unwrap();
        assert_eq!(spans(&reopened), expected, "{format} {memo:?}");
    }
}

#[test]
fn a_memo_crossing_the_end_of_a_link_keeps_its_range() {
    check_crossing((2, 4));
}

#[test]
fn a_memo_crossing_the_start_of_a_link_keeps_its_range() {
    check_crossing((0, 2));
}

#[test]
fn nested_ranges_are_unchanged() {
    check_crossing((0, 4));
    check_crossing((1, 2));
}

fn hwpx_section_paragraphs(body: &str) -> Vec<crate::model::paragraph::Paragraph> {
    let xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<hs:sec xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section">{body}</hs:sec>"#
    );
    crate::parser::hwpx::section::parse_hwpx_section(&xml)
        .expect("구역 XML")
        .paragraphs
}

/// HWPX 파서 직접: 같은 문단 안에서 엇갈린 링크(1..3)·메모(2..4) 는 fieldEnd 의 beginIDRef 로 짝짓는다.
#[test]
fn hwpx_crossing_field_ends_pair_by_begin_id_ref() {
    let paras = hwpx_section_paragraphs(
        r#"<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>가</hp:t><hp:ctrl><hp:fieldBegin id="1" type="HYPERLINK" name="" fieldid="1"/></hp:ctrl><hp:t>나</hp:t><hp:ctrl><hp:fieldBegin id="2" type="MEMO" name="" fieldid="2"/></hp:ctrl><hp:t>다</hp:t><hp:ctrl><hp:fieldEnd beginIDRef="1" fieldid="1"/></hp:ctrl><hp:t>라</hp:t><hp:ctrl><hp:fieldEnd beginIDRef="2" fieldid="2"/></hp:ctrl><hp:t>마</hp:t></hp:run></hp:p>"#,
    );
    let mut got = spans_of(&paras[0]);
    got.sort_by_key(|(_, s, e)| (*s, *e));
    assert_eq!(got, vec![(FieldType::Hyperlink, 1, 3), (FieldType::Memo, 2, 4)]);
}

/// beginIDRef 가 없으면(0) 예전처럼 가장 최근에 열린 필드와 짝짓는다(업스트림과 같은 물러남).
#[test]
fn hwpx_field_end_without_begin_id_ref_falls_back_to_lifo() {
    let paras = hwpx_section_paragraphs(
        r#"<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>가</hp:t><hp:ctrl><hp:fieldBegin id="1" type="HYPERLINK" name="" fieldid="1"/></hp:ctrl><hp:t>나</hp:t><hp:ctrl><hp:fieldBegin id="2" type="MEMO" name="" fieldid="2"/></hp:ctrl><hp:t>다</hp:t><hp:ctrl><hp:fieldEnd beginIDRef="0" fieldid="0"/></hp:ctrl><hp:t>라</hp:t><hp:ctrl><hp:fieldEnd beginIDRef="0" fieldid="0"/></hp:ctrl><hp:t>마</hp:t></hp:run></hp:p>"#,
    );
    let mut got = spans_of(&paras[0]);
    got.sort_by_key(|(_, s, e)| (*s, *e));
    assert_eq!(got, vec![(FieldType::Hyperlink, 1, 4), (FieldType::Memo, 2, 3)]);
}

/// [hwpx-cowork] 우리 쪽 다문단 필드 경계(orphan_field_ends)와 함께: 앞 문단에서 시작한 메모가 다음 문단에서
/// 끝나고 그 문단 안에 링크가 따로 있으면, 링크 범위는 그대로이고 메모 끝은 고아 끝 표지로 남는다(대조군).
#[test]
fn hwpx_multi_paragraph_memo_end_stays_orphan_next_to_a_link() {
    let paras = hwpx_section_paragraphs(
        r#"<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>가</hp:t><hp:ctrl><hp:fieldBegin id="10" type="MEMO" name="" fieldid="10"/></hp:ctrl><hp:t>나</hp:t></hp:run></hp:p><hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>다</hp:t><hp:ctrl><hp:fieldBegin id="20" type="HYPERLINK" name="" fieldid="20"/></hp:ctrl><hp:t>라</hp:t><hp:ctrl><hp:fieldEnd beginIDRef="20" fieldid="20"/></hp:ctrl><hp:t>마</hp:t><hp:ctrl><hp:fieldEnd beginIDRef="10" fieldid="10"/></hp:ctrl><hp:t>바</hp:t></hp:run></hp:p>"#,
    );
    assert!(paras[0].field_ranges.is_empty(), "메모는 앞 문단에서 닫히지 않는다");
    assert_eq!(spans_of(&paras[1]), vec![(FieldType::Hyperlink, 1, 2)]);
    assert_eq!(paras[1].orphan_field_ends.len(), 1);
    assert_eq!(paras[1].orphan_field_ends[0].begin_id_ref, 10);
    assert_eq!(paras[1].orphan_field_ends[0].char_idx, 3);
}

fn spans_of(para: &crate::model::paragraph::Paragraph) -> Vec<(FieldType, usize, usize)> {
    para.field_ranges
        .iter()
        .filter_map(|r| match para.controls.get(r.control_idx) {
            Some(Control::Field(f)) => Some((f.field_type, r.start_char_idx, r.end_char_idx)),
            _ => None,
        })
        .collect()
}

// ── #9897 누름틀 명령의 길이 붙은 값 ────────────────────────────────────────────
// 업스트림 tests/cases/issue_9897_clickhere_wstring_values.rs 그대로.

const CLICKHERE_CASES: [(&str, &str); 5] = [
    ("x HelpState:wstring:1:y", "M"),
    ("G", "x Direction:wstring:1:y"),
    ("G", "x HelpState:wstring:1:y"),
    ("G", "x Name:wstring:1:z"),
    ("  가 ", "  가 "),
];

fn with_clickhere(guide: &str, memo: &str) -> DocumentCore {
    let mut core = DocumentCore::new_empty();
    core.create_blank_document_native().expect("빈 문서");
    core.insert_text_native(0, 0, 0, "앞뒤").expect("글 넣기");
    core.insert_click_here_field_at(0, 0, 1, guide, memo, "", true)
        .expect("누름틀 넣기");
    core
}

fn first_field(core: &DocumentCore) -> Field {
    core.document().sections[0].paragraphs[0]
        .controls
        .iter()
        .find_map(|control| match control {
            Control::Field(field) => Some(field.clone()),
            _ => None,
        })
        .expect("누름틀")
}

fn read_clickhere(core: &DocumentCore) -> (Option<String>, Option<String>) {
    let field = first_field(core);
    (
        field.guide_text().map(str::to_string),
        field.memo_text().map(str::to_string),
    )
}

fn clickhere_expected(guide: &str, memo: &str) -> (Option<String>, Option<String>) {
    (Some(guide.to_string()), Some(memo.to_string()))
}

#[test]
fn guide_and_memo_read_back_as_inserted() {
    for (guide, memo) in CLICKHERE_CASES {
        assert_eq!(
            read_clickhere(&with_clickhere(guide, memo)),
            clickhere_expected(guide, memo),
            "{guide:?} {memo:?}"
        );
    }
}

#[test]
fn guide_and_memo_survive_hwp_and_hwpx_saves() {
    for (guide, memo) in CLICKHERE_CASES {
        let core = with_clickhere(guide, memo);
        let hwp = DocumentCore::from_bytes(&core.export_hwp_native().expect("HWP 저장"))
            .expect("HWP 다시 열기");
        assert_eq!(read_clickhere(&hwp), clickhere_expected(guide, memo), "HWP {guide:?} {memo:?}");
        let hwpx = DocumentCore::from_bytes(&core.export_hwpx_native().expect("HWPX 저장"))
            .expect("HWPX 다시 열기");
        assert_eq!(read_clickhere(&hwpx), clickhere_expected(guide, memo), "HWPX {guide:?} {memo:?}");
    }
}

#[test]
fn hancom_command_reads_as_before() {
    // 한컴 정답지 꼴(값 뒤 공백 두 개, 빈 메모)과 길이가 맞지 않는 명령은 지금처럼 읽는다.
    let mut field = first_field(&with_clickhere("G", "M"));
    field.command =
        "Clickhere:set:48:Direction:wstring:6:여기에 입력 HelpState:wstring:0:  ".to_string();
    assert_eq!(field.guide_text(), Some("여기에 입력"));
    assert_eq!(field.memo_text(), None);
    field.command =
        "Clickhere:set:40:Direction:wstring:9:여기에 입력 HelpState:wstring:0:  ".to_string();
    assert_eq!(field.guide_text(), Some("여기에 입력"), "길이가 틀린 명령은 키워드로 자른다");
}

/// [hwpx-cowork] 읽기·쓰기 대칭 — `build_clickhere_command` 가 만든 명령을 같은 값으로 읽는다
/// (BMP 밖 글자는 UTF-16 두 단위).
#[test]
fn build_clickhere_command_reads_back_symmetrically() {
    for (guide, memo) in CLICKHERE_CASES.into_iter().chain([("𠀀 확장 한자", "😀 메모")]) {
        let mut field = first_field(&with_clickhere("G", "M"));
        field.command = Field::build_clickhere_command(guide, memo);
        assert_eq!(field.guide_text(), Some(guide), "{guide:?}");
        assert_eq!(field.memo_text(), Some(memo), "{memo:?}");
    }
}

// ── #9667 HWPX 그림 lock → 공통 개체 속성 ─────────────────────────────────────────
// 업스트림 tests/cases/issue_9667_picture_lock.rs 는 업스트림 편집 API(그림 속성의 locked·setControlLock)에
// 기대므로, 우리 판에서는 파서 고침이 드러나는 부분만 옮긴다: 잠근 그림을 HWPX 로 저장해 다시 열면 개체 정보
// (h2022 — `common.locked`)가 잠김이고, 그 문서를 HWP 로 저장해 다시 열어도(비트 30) 잠김이다.

#[test]
fn hwpx_picture_lock_reaches_common_object_attributes() {
    use crate::document_core::commands::h2022_object::ObjAddr;
    let mut core = DocumentCore::new_empty();
    core.create_blank_document_native().unwrap();
    let made = core
        .insert_picture_native(0, 0, 0, &[], PNG, 2500, 1800, 1, 1, "png", "잠글 그림", None, None)
        .unwrap();
    let addr = ObjAddr {
        sec: 0,
        ppi: json_usize(&made, "paraIdx"),
        path: vec![],
        ci: json_usize(&made, "controlIdx"),
    };
    core.h2022_set_object_lock_native(&addr, true).unwrap();
    let locked_info = |core: &DocumentCore| -> bool {
        let info: Value =
            serde_json::from_str(&core.h2022_object_info_native(&addr).unwrap()).unwrap();
        info["locked"].as_bool().unwrap()
    };
    assert!(locked_info(&core), "편집 직후");

    let hwpx = core.export_hwpx_native().unwrap();
    let from_hwpx = DocumentCore::from_bytes(&hwpx).unwrap();
    assert!(locked_info(&from_hwpx), "HWPX 다시 열기 — 개체 정보");
    assert!(from_hwpx.h2022_object_locked_native(&addr), "HWPX 다시 열기 — 클릭 적중 보호");
    let Some(Control::Picture(pic)) =
        from_hwpx.document().sections[0].paragraphs[addr.ppi].controls.get(addr.ci)
    else {
        panic!("그림이 아님")
    };
    assert!(pic.lock && pic.common.locked && pic.common.attr & (1 << 30) != 0);

    // HWPX 에서 연 잠긴 그림을 HWP 로 저장해도 잠김(HWP 는 attr 비트 30)
    let via_hwp = DocumentCore::from_bytes(&from_hwpx.export_hwp_native().unwrap()).unwrap();
    assert!(locked_info(&via_hwp), "HWPX → HWP 다시 열기");
    // 다시 HWPX 로
    let back = DocumentCore::from_bytes(&via_hwp.export_hwpx_native().unwrap()).unwrap();
    assert!(locked_info(&back), "HWPX → HWP → HWPX 다시 열기");

    // 풀린 그림은 풀린 채
    let mut unlocked = from_hwpx;
    unlocked.h2022_set_object_lock_native(&addr, false).unwrap();
    let again = DocumentCore::from_bytes(&unlocked.export_hwpx_native().unwrap()).unwrap();
    assert!(!locked_info(&again), "푼 뒤 HWPX 다시 열기");
}

// ── #9292(71e204933) content.hpf metadata 블록을 XML 이벤트로 찾기 ───────────────────
// 업스트림은 serializer content.rs 단위 시험과 document_info_api 의 metadata 왕복으로 본다.
// 문자열 find 가 놓치던 꼴(속성 붙은 여는 태그·주석 속 닫는 태그·빈 태그)을 저장 함수에 직접 준다.

fn content_hpf_with(original: &str) -> String {
    let out = crate::serializer::hwpx::content::write_content_hpf(
        &["Contents/section0.xml".to_string()],
        &[],
        &[],
        Some(original.as_bytes()),
    )
    .expect("serialize");
    String::from_utf8(out).expect("utf8")
}

#[test]
fn metadata_block_with_attributes_or_comments_is_kept_verbatim() {
    let head = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes" ?><opf:package xmlns:opf="http://www.idpf.org/2007/opf/">"#;
    let tail = r#"<opf:manifest/><opf:spine/></opf:package>"#;
    for meta in [
        // 여는 태그에 속성
        r#"<opf:metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><opf:title/><opf:meta name="creator" content="text">손규현</opf:meta></opf:metadata>"#,
        // 주석 안의 닫는 태그
        r#"<opf:metadata><!-- </opf:metadata> --><opf:meta name="creator" content="text">손규현</opf:meta></opf:metadata>"#,
        // 따옴표 속성 값 안의 닫는 태그
        r#"<opf:metadata><opf:meta name="creator" content="text" note="</opf:metadata>">손규현</opf:meta></opf:metadata>"#,
    ] {
        let s = content_hpf_with(&format!("{head}{meta}{tail}"));
        assert!(s.contains(meta), "원본 metadata 블록을 그대로 옮겨야 한다: {s}");
        assert!(!s.contains(">rhwp<"), "원본이 있으면 기본 지은이를 쓰지 않는다: {s}");
    }
    // 빈 태그(자기 닫힘)도 원본 그대로
    let s = content_hpf_with(&format!("{head}<opf:metadata/>{tail}"));
    assert!(s.contains("<opf:metadata/>") && !s.contains(">rhwp<"), "{s}");
}

#[test]
fn metadata_block_still_falls_back_without_original_block() {
    let s = content_hpf_with(r#"<opf:package xmlns:opf="http://www.idpf.org/2007/opf/"><opf:manifest/></opf:package>"#);
    assert!(s.contains(r#"<opf:meta name="creator" content="text">rhwp</opf:meta>"#), "{s}");
}

// ── #9318 WMF DIB 색상표 길이를 레코드 크기로 ───────────────────────────────
// 업스트림 tests/cases/issue_9285_wmf_dib_color_table_record_bound.rs 의 합성 WMF 부분.
// (실문서 부분은 samples/issue9285 표본이 우리 나무에 없어 옮기지 않았다.)

mod wmf_9285 {
    use crate::wmf::converter::{SVGPlayer, WMFConverter};

    const SRCPAINT: u32 = 0x00EE_0086;
    const TAIL_FILL: (u8, u8, u8) = (0x12, 0x80, 0xC4);

    fn header() -> Vec<u8> {
        let mut b = Vec::new();
        b.extend_from_slice(&0x9AC6_CDD7u32.to_le_bytes());
        b.extend_from_slice(&0u16.to_le_bytes());
        for v in [0i16, 0, 100, 100] {
            b.extend_from_slice(&v.to_le_bytes());
        }
        b.extend_from_slice(&96u16.to_le_bytes()); // inch
        b.extend_from_slice(&0u32.to_le_bytes());
        b.extend_from_slice(&0u16.to_le_bytes());
        b.extend_from_slice(&1u16.to_le_bytes()); // type = memory metafile
        b.extend_from_slice(&9u16.to_le_bytes()); // header size (words)
        b.extend_from_slice(&0x0300u16.to_le_bytes());
        b.extend_from_slice(&0u32.to_le_bytes());
        b.extend_from_slice(&1u16.to_le_bytes()); // number of objects
        b.extend_from_slice(&0u32.to_le_bytes());
        b.extend_from_slice(&0u16.to_le_bytes());
        assert_eq!(b.len(), 40);
        b
    }

    fn record(func: u16, params: &[u8]) -> Vec<u8> {
        assert_eq!(params.len() % 2, 0, "레코드 매개변수는 워드 단위다");
        let words = 3 + params.len() / 2;
        let mut b = Vec::new();
        b.extend_from_slice(&(words as u32).to_le_bytes());
        b.extend_from_slice(&func.to_le_bytes());
        b.extend_from_slice(params);
        b
    }

    /// `META_DIBSTRETCHBLT`(0x0B41) — 8×8 1비트 DIB 를 `SRCPAINT` 로 옮긴다.
    fn mask_stretch_blt(with_color_table: bool) -> Vec<u8> {
        let mut p = Vec::new();
        p.extend_from_slice(&SRCPAINT.to_le_bytes());
        for v in [8i16, 8, 0, 0] {
            p.extend_from_slice(&v.to_le_bytes()); // SrcHeight, SrcWidth, YSrc, XSrc
        }
        for v in [40i16, 40, 10, 10] {
            p.extend_from_slice(&v.to_le_bytes()); // DestHeight, DestWidth, YDest, XDest
        }
        p.extend_from_slice(&40u32.to_le_bytes()); // BITMAPINFOHEADER
        p.extend_from_slice(&8i32.to_le_bytes());
        p.extend_from_slice(&8i32.to_le_bytes());
        p.extend_from_slice(&1u16.to_le_bytes()); // planes
        p.extend_from_slice(&1u16.to_le_bytes()); // 1비트
        p.extend_from_slice(&0u32.to_le_bytes()); // BI_RGB
        p.extend_from_slice(&32u32.to_le_bytes()); // ImageSize
        p.extend_from_slice(&0i32.to_le_bytes());
        p.extend_from_slice(&0i32.to_le_bytes());
        p.extend_from_slice(&0u32.to_le_bytes()); // ColorUsed
        p.extend_from_slice(&0u32.to_le_bytes());
        if with_color_table {
            p.extend_from_slice(&[0, 0, 0, 0]); // 0 = 검정
            p.extend_from_slice(&[0xFF, 0xFF, 0xFF, 0]); // 1 = 흰색
        }
        for row in 0..8u8 {
            let bits = if row < 4 { 0xF0 } else { 0x0F };
            p.extend_from_slice(&[bits, 0, 0, 0]); // 8×8 1비트, 4바이트 정렬
        }
        record(0x0B41, &p)
    }

    fn solid_brush(rgb: (u8, u8, u8)) -> Vec<u8> {
        let mut p = Vec::new();
        p.extend_from_slice(&0u16.to_le_bytes()); // BS_SOLID
        p.extend_from_slice(&[rgb.0, rgb.1, rgb.2, 0]);
        p.extend_from_slice(&0u16.to_le_bytes()); // hatch
        record(0x02FC, &p)
    }

    fn select_object(index: u16) -> Vec<u8> {
        record(0x012D, &index.to_le_bytes())
    }

    fn rectangle() -> Vec<u8> {
        let mut p = Vec::new();
        for v in [90i16, 90, 60, 60] {
            p.extend_from_slice(&v.to_le_bytes());
        }
        record(0x041B, &p)
    }

    fn mask_then_rectangle(with_color_table: bool) -> Vec<u8> {
        let mut b = header();
        for part in [
            mask_stretch_blt(with_color_table),
            solid_brush(TAIL_FILL),
            select_object(0),
            rectangle(),
            record(0x0000, &[]),
        ] {
            b.extend_from_slice(&part);
        }
        b
    }

    fn to_svg(bytes: &[u8], what: &str) -> String {
        let bytes = WMFConverter::new(bytes, SVGPlayer::new())
            .run()
            .unwrap_or_else(|e| panic!("{what}: WMF 변환은 성공해야 한다: {e:?}"));
        String::from_utf8(bytes).expect("SVG 는 UTF-8 이다")
    }

    fn has_tail_fill(svg: &str) -> bool {
        let (r, g, b) = TAIL_FILL;
        let lower = svg.to_ascii_lowercase();
        lower.contains(&format!("#{r:02x}{g:02x}{b:02x}"))
            || lower.replace(' ', "").contains(&format!("rgb({r},{g},{b})"))
    }

    #[test]
    fn one_bit_dib_without_color_table_keeps_the_record_boundary() {
        // 대조군: 색상표를 명시한 같은 비트. 기존 해석이 그대로여야 한다.
        let explicit = to_svg(&mask_then_rectangle(true), "색상표 있는 1비트 DIB");
        assert!(has_tail_fill(&explicit), "색상표 있는 마스크 뒤의 사각형이 그려져야 한다:\n{explicit}");

        // 색상표 없는 마스크: 레코드에 남은 크기가 헤더 + 픽셀뿐이므로 색상표는 0항목이다.
        let bare = to_svg(&mask_then_rectangle(false), "색상표 없는 1비트 DIB");
        assert!(has_tail_fill(&bare), "색상표 없는 마스크 뒤의 레코드도 변환돼야 한다:\n{bare}");
    }

    /// 업스트림은 변환기(`src/wmf/converter/bitmap.rs`)에서 색상표 없는 1비트 DIB 에 흑백 기본 색상표를 주어
    /// 결과를 색상표 명시본과 같게 만든다. 그 파일은 storage 갈래의 고칠 목록 밖이라 아직 옮기지 않았다.
    #[test]
    #[ignore = "[hwpx-cowork] 2026-12-07 converter/bitmap.rs 흑백 기본 색상표 — storage 갈래 목록 밖(메인 판단)"]
    fn one_bit_dib_without_color_table_draws_like_black_and_white_table() {
        let explicit = to_svg(&mask_then_rectangle(true), "색상표 있는 1비트 DIB");
        let bare = to_svg(&mask_then_rectangle(false), "색상표 없는 1비트 DIB");
        assert_eq!(
            bare, explicit,
            "색상표 없는 1비트 DIB 는 흑백 색상표(0 = 검정, 1 = 흰색)를 명시한 것과 같게 그려야 한다"
        );
    }
}
