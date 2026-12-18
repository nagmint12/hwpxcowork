//! [hwpx-cowork] 2026-12-07 upstream rhwp v0.9.2 에서 옮긴 고침의 시험(editing 갈래).
//! 꼴은 upstream_092_tests.rs 머리말을 따른다 — 업스트림 `tests/cases/*.rs` 의 기대값을 우리 판의
//! DocumentCore API 로 옮긴 lib 시험이다(Cargo.toml `[[test]]` 대상은 늘리지 않는다).
//! 옮긴 목록·수정 전후 결과는 `artifacts/rhwp-092-port-20261207/PORT-LOG-editing.md`.

use crate::document_core::DocumentCore;
use crate::model::control::Control;
use crate::renderer::render_tree::{RenderNode, RenderNodeType};
use serde_json::{json as jv, Value};

fn json(s: &str) -> Value {
    serde_json::from_str(s).expect("JSON")
}

fn blank() -> DocumentCore {
    let mut doc = DocumentCore::new_empty();
    doc.create_blank_document_native().unwrap();
    doc
}

/// 빈 문서에 양쪽 머리말을 만들고 (문서, 머리말을 품은 본문 문단, 머리말 컨트롤)을 돌려준다.
fn doc_with_header() -> (DocumentCore, usize, usize) {
    let mut doc = blank();
    doc.create_header_footer_native(0, true, 0).unwrap();
    let info = json(&doc.get_header_footer_native(0, true, 0).unwrap());
    let host = info["paraIndex"].as_u64().unwrap() as usize;
    let hf = info["controlIndex"].as_u64().unwrap() as usize;
    (doc, host, hf)
}

/// 렌더 노드 아래에서 글에 `pred` 가 맞는 첫 글자 런 노드.
fn find_run<'a>(node: &'a RenderNode, pred: &dyn Fn(&str) -> bool) -> Option<&'a RenderNode> {
    if let RenderNodeType::TextRun(run) = &node.node_type {
        if pred(&run.text) {
            return Some(node);
        }
    }
    node.children.iter().find_map(|child| find_run(child, pred))
}

fn collect_text(node: &RenderNode, text: &mut String) {
    if let RenderNodeType::TextRun(run) = &node.node_type {
        text.push_str(&run.text);
    }
    for child in &node.children {
        collect_text(child, text);
    }
}

// ── #9200 (341f36138e) 머리말 안 표 캡션 클릭 ─────────────────────────────────────
// 업스트림 tests/cases/header_footer_table_paths.rs::header_table_caption_is_hit_in_header_edit.

/// 머리말 첫 문단에 1×2 표를 만들고 칸에 `hp`·`hq`를 넣는다.
fn doc_with_header_table() -> (DocumentCore, usize, usize) {
    let (mut doc, host, hf) = doc_with_header();
    doc.create_table_in_cell_by_path_native(0, host, &[(hf, 0, 0)], 0, 1, 2, None, None, true)
        .unwrap();
    doc.insert_text_in_cell_by_path(0, host, &[(hf, 0, 0), (0, 0, 0)], 0, "hp")
        .unwrap();
    doc.insert_text_in_cell_by_path(0, host, &[(hf, 0, 0), (0, 1, 0)], 0, "hq")
        .unwrap();
    (doc, host, hf)
}

/// 빈 문서 본문 표에 넣은 아래 캡션("표 1"). 머리말 표에 옮겨 단다.
fn bottom_caption() -> crate::model::shape::Caption {
    let mut doc = blank();
    let created = json(&doc.create_table_native(0, 0, 0, 1, 1).unwrap());
    let para = created["paraIdx"].as_u64().unwrap() as usize;
    let control = created["controlIdx"].as_u64().unwrap() as usize;
    doc.set_table_properties_native(0, para, control, r#"{"hasCaption":true,"captionDirection":3}"#)
        .unwrap();
    match &doc.document().sections[0].paragraphs[para].controls[control] {
        Control::Table(table) => table.caption.clone().expect("캡션"),
        _ => panic!("표가 아니다"),
    }
}

#[test]
fn header_table_caption_is_hit_in_header_edit() {
    let (mut doc, host, hf) = doc_with_header_table();
    let mut model = doc.document().clone();
    let Control::Header(header) = &mut model.sections[0].paragraphs[host].controls[hf] else {
        panic!("머리말이 아니다");
    };
    let Some(Control::Table(table)) = header.paragraphs[0].controls.first_mut() else {
        panic!("머리말 표가 없다");
    };
    table.caption = Some(bottom_caption());
    doc.set_document(model);

    let tree = doc.build_page_tree_cached(0).unwrap();
    let header = tree
        .root
        .children
        .iter()
        .find(|n| matches!(n.node_type, RenderNodeType::Header))
        .expect("머리말 노드");
    let run = find_run(header, &|t| t.contains('표')).expect("머리말 표 캡션 줄");
    let b = &run.bbox;
    // 캡션 줄을 누르면 머리말 문단이 아니라 그 캡션(셀 65534) 글이다.
    let hit = json(
        &doc.hit_test_in_header_footer_target_native(
            0,
            0,
            true,
            0,
            b.x + b.width / 2.0,
            b.y + b.height / 2.0,
        )
        .unwrap(),
    );
    assert_eq!(hit["parentParaIndex"], host as u64, "{hit}");
    assert_eq!(
        hit["cellPath"],
        jv!([
            {"controlIndex": hf, "cellIndex": 0, "cellParaIndex": 0},
            {"controlIndex": 0, "cellIndex": 65534, "cellParaIndex": 0}
        ]),
        "{hit}"
    );
    assert_eq!(hit["paraIndex"], 0, "{hit}");
}

// ── #9772 (d54705fe79) #9694 Canvas 글꼴 측정 요청 번호 ─────────────────────────────
// 업스트림 tests/cases/issue_9694_canvas_metric_ticket.rs 그대로(공개 경로 → crate 경로).
mod canvas_ticket {
    use crate::document_core::{CanvasMetricBatch, CanvasMetricReply, DocumentCore};
    use crate::renderer::supplemental_metrics::{MetricBackend, MetricContext, MetricError};

    fn context(fonts: u64) -> MetricContext {
        MetricContext {
            document_generation: 7,
            font_generation: fonts,
            backend: MetricBackend::Canvas2d,
        }
    }

    fn replies(batch: &CanvasMetricBatch, advance: f64) -> Vec<CanvasMetricReply> {
        batch
            .requests
            .iter()
            .map(|request| CanvasMetricReply {
                key: request.key.clone(),
                cluster: request.cluster.clone(),
                font: request.font.clone(),
                resolved_font: request.font.clone(),
                measured_advance_px: advance,
            })
            .collect()
    }

    #[test]
    fn same_document_object_never_reuses_canvas_reply_tickets() {
        let mut core = DocumentCore::new_empty();
        let fill_blank = |core: &mut DocumentCore| {
            core.create_blank_document_native().unwrap();
            core.insert_text_native(0, 0, 0, "가😀🫠").unwrap();
        };
        fill_blank(&mut core);
        let source = core.export_hwpx_native().unwrap();
        let expected = context(9);
        for reset in ["fonts", "blank", "load"] {
            if reset == "load" {
                core.load_bytes(&source, None).unwrap();
            } else {
                fill_blank(&mut core);
            }
            let old = core.collect_canvas_metric_requests(expected).unwrap();
            assert_eq!(old.requests.len(), 2, "{reset}");
            match reset {
                "fonts" => {
                    core.collect_canvas_metric_requests(context(10)).unwrap();
                }
                "blank" => fill_blank(&mut core),
                "load" => core.load_bytes(&source, None).unwrap(),
                _ => unreachable!(),
            }
            let current = core.collect_canvas_metric_requests(expected).unwrap();
            assert_eq!(current.requests.len(), old.requests.len());
            for (previous, latest) in old.requests.iter().zip(&current.requests) {
                assert_eq!(previous.key, latest.key);
                assert_eq!(previous.cluster, latest.cluster);
                assert_eq!(previous.font, latest.font);
            }
            assert_eq!(
                core.register_canvas_metric_replies(expected, old.revision, replies(&old, 37.0)),
                Err(MetricError::ContextMismatch),
                "{reset}: an old batch must not consume its replacement"
            );
            assert!(current.revision > old.revision, "{reset}: newer ticket");
            assert!(core
                .register_canvas_metric_replies(expected, current.revision, replies(&current, 24.0))
                .unwrap());
        }
    }
}

// ── #9772 (d54705fe79) #9691 머리말·꼬리말 미리 보기 쪽 = 문서 전체 쪽 번호 ─────────────
// 업스트림 tests/cases/issue_9691_header_footer_preview_page.rs(HwpDocument → DocumentCore).
#[test]
fn later_section_preview_uses_the_global_page_for_hwp_and_hwpx() {
    let mut source = blank();
    source.insert_text_native(0, 0, 0, "FIRST-BODY").unwrap();
    source.insert_page_break_native(0, 0, 10).unwrap();
    source.insert_text_native(0, 1, 0, "SECOND-BODY").unwrap();
    source.split_section_native(0, 1, 11).unwrap();
    source.insert_text_native(1, 0, 0, "THIRD-BODY").unwrap();
    source.create_header_footer_native(1, true, 2).unwrap();
    source
        .insert_text_in_header_footer_native(1, true, 2, 0, 0, "ODD-HEADER")
        .unwrap();
    source.create_header_footer_native(1, true, 1).unwrap();
    source
        .insert_text_in_header_footer_native(1, true, 1, 0, 0, "EVEN-HEADER")
        .unwrap();
    source.create_header_footer_native(1, false, 1).unwrap();
    source
        .insert_text_in_header_footer_native(1, false, 1, 0, 0, "EVEN-FOOTER")
        .unwrap();

    for bytes in [source.export_hwp_native().unwrap(), source.export_hwpx_native().unwrap()] {
        let doc = DocumentCore::from_bytes(&bytes).unwrap();
        assert_eq!(doc.page_count(), 3);
        for (section, expected_page) in [(0usize, 0u32), (1, 2)] {
            let preview = json(&doc.get_header_footer_preview_page_native(section).unwrap());
            assert_eq!(
                preview,
                jv!({"ok": true, "pageIndex": expected_page, "sectionIdx": section})
            );
        }
        let normal = doc.render_page_svg_native(2).unwrap();
        let mut normal_text = String::new();
        collect_text(&doc.build_page_tree(2).unwrap().root, &mut normal_text);
        assert!(normal_text.contains("THIRD-BODY"), "{normal_text:?}");
        assert!(normal_text.contains("ODD-HEADER"), "{normal_text:?}");

        for (is_header, text) in [(true, "EVEN-HEADER"), (false, "EVEN-FOOTER")] {
            assert!(doc
                .build_header_footer_edit_preview_tree(0, 1, is_header, 1)
                .is_err());
            let preview = doc
                .build_header_footer_edit_preview_tree(2, 1, is_header, 1)
                .unwrap();
            let mut preview_text = String::new();
            collect_text(&preview.root, &mut preview_text);
            assert!(preview_text.contains("THIRD-BODY"), "{preview_text:?}");
            assert!(preview_text.contains(text), "{preview_text:?}");
            assert!(!preview_text.contains("FIRST-BODY"), "{preview_text:?}");
        }
        assert_eq!(doc.render_page_svg_native(2).unwrap(), normal);
    }
}

// ── #9680 (623fdeafe9) #9623 새 메모가 지운 메모의 답글 관계를 물려받지 않는다 ─────────────
// 업스트림 tests/cases/issue_9623_new_memo_stale_reply_link.rs 그대로.
mod memo_stale_reply {
    use super::{blank, json};
    use crate::document_core::DocumentCore;
    use crate::model::memo_extended::live_links;
    use serde_json::Value;

    fn memo(text: &str) -> String {
        format!(r#"{{"author":"검사","text":"{text}"}}"#)
    }

    /// 넣기 결과의 (필드 id, 메모 번호)
    fn ids(result: &str) -> (u32, u32) {
        let value = json(result);
        (
            value["id"].as_u64().unwrap() as u32,
            value["index"].as_u64().unwrap() as u32,
        )
    }

    /// (id, 부모 id)를 id 차례로
    fn parents(core: &DocumentCore) -> Vec<(u64, Option<u64>)> {
        let list: Value = json(&core.get_memo_list_json());
        let mut out: Vec<_> = list
            .as_array()
            .unwrap()
            .iter()
            .map(|memo| (memo["id"].as_u64().unwrap(), memo["parentId"].as_u64()))
            .collect();
        out.sort();
        out
    }

    /// 문단 넷에 메모 1(문단 1), 메모 2(문단 2)와 그 답글 3 을 단 뒤, 문단 1 끝에서 문단 3 머리까지 선택해
    /// 지워 메모 2·3 의 부호가 든 문단 2 를 통째로 없앤 문서(남는 문단: 0 = 첫째, 1 = 부모 메모 문단 + 넷째 문단 글).
    /// 모델에는 (3, 2) 가 남는다.
    ///
    /// [hwpx-cowork] 업스트림 시험은 `delete_text_native` 로 문단 2 의 글을 지워 메모를 없앤다. 우리 fork 는
    /// '메모는 사용자가 메모 조판 부호를 지울 때만 지운다'(2026-12-03 사용자 규칙 — 글 지우기·IME·문단 합치기는 메모를
    /// 남김)라 그 길로는 메모가 사라지지 않는다. 그래서 메모 부호를 실제로 지우는 사용자 길 — 메모 시작·끝 부호를
    /// 모두 품은 여러 문단 선택 지우기(`delete_range_native`) — 로 같은 '부호째 사라진 메모의 낡은 답글 관계'를 만든다.
    fn doc_with_stale_reply_link() -> DocumentCore {
        let mut core = blank();
        for (para, text) in ["첫째 문단 글", "부모 메모 문단", "답글 달 문단", "넷째 문단 글"]
            .iter()
            .enumerate()
        {
            if para > 0 {
                let end = core.document().sections[0].paragraphs[para - 1]
                    .text
                    .chars()
                    .count();
                core.split_paragraph_native(0, para - 1, end, None).unwrap();
            }
            core.insert_text_native(0, para, 0, text).unwrap();
        }
        core.insert_memo_json_native(0, 1, 0, 2, &memo("부모")).unwrap();
        let (other, _) = ids(&core.insert_memo_json_native(0, 2, 0, 2, &memo("다른")).unwrap());
        core.insert_memo_reply_json_native(other, &memo("답글")).unwrap();
        assert_eq!(
            core.document().memo_parents,
            vec![(3, 2)],
            "전제: 메모 1·2 와 2 의 답글 3"
        );
        let end_of_first = core.document().sections[0].paragraphs[1].text.chars().count();
        core.delete_range_native(0, 1, end_of_first, 3, 0, None).unwrap();
        assert_eq!(core.document().sections[0].paragraphs.len(), 2, "전제: 문단 2 가 통째로 사라진다");
        assert_eq!(parents(&core), vec![(1, None)], "전제: 메모 1 만 남는다");
        assert_eq!(
            core.document().memo_parents,
            vec![(3, 2)],
            "전제: 글 지우기로 사라진 메모의 답글 관계가 모델에 남는다"
        );
        core
    }

    #[test]
    fn new_memo_does_not_inherit_the_reply_link_of_a_memo_deleted_with_its_text() {
        let mut core = doc_with_stale_reply_link();
        // 합쳐진 문단 1 의 '넷째' (부모 메모 문단 = 8 글자 뒤)
        let (first, _) = ids(&core.insert_memo_json_native(0, 1, 8, 10, &memo("새 메모")).unwrap());
        let (second, _) =
            ids(&core.insert_memo_json_native(0, 0, 0, 2, &memo("또 새 메모")).unwrap());
        assert_eq!((first, second), (2, 3), "전제: 새 메모 둘이 사라진 id 2·3 을 다시 받는다");
        assert_eq!(
            parents(&core),
            vec![(1, None), (2, None), (3, None)],
            "따로 단 새 메모 둘은 서로 답글이 아니다"
        );
        assert!(live_links(core.document()).is_empty(), "저장되는 답글 관계도 없다");
        for (format, bytes) in [
            ("HWP", core.export_hwp_native().unwrap()),
            ("HWPX", core.export_hwpx_native().unwrap()),
        ] {
            let reopened = DocumentCore::from_bytes(&bytes).unwrap();
            assert_eq!(
                parents(&reopened),
                vec![(1, None), (2, None), (3, None)],
                "{format} 저장 뒤 다시 열어도 답글이 아니다"
            );
        }
        // 진짜 답글은 그대로 단다
        let (reply, _) = ids(&core.insert_memo_reply_json_native(2, &memo("진짜 답글")).unwrap());
        assert_eq!(live_links(core.document()), vec![(reply, 2)]);
    }

    #[test]
    fn new_memo_in_a_table_cell_does_not_inherit_a_stale_reply_link() {
        // 표 칸 안의 메모(cellPath 로 넣는 길)도 같다.
        // [hwpx-cowork] 업스트림은 `delete_text_in_cell_native` 로 칸의 글을 지워 메모를 없앤다 — 우리 규칙에서는 메모가
        // 남으므로, 칸 문단 셋 가운데 메모 문단을 칸 안 여러 문단 선택 지우기(`delete_range_native` + 칸 문맥)로 통째로 지운다.
        let mut core = blank();
        let table = json(&core.create_table_native(0, 0, 0, 1, 1).unwrap());
        let para = table["paraIdx"].as_u64().unwrap() as usize;
        let control = table["controlIdx"].as_u64().unwrap() as usize;
        for (cell_para, text) in ["첫 칸 문단", "칸 안의 글", "끝 칸 문단"].iter().enumerate() {
            if cell_para > 0 {
                let end = core.get_cell_paragraph_ref(0, para, control, 0, cell_para - 1)
                    .unwrap()
                    .text
                    .chars()
                    .count();
                core.split_paragraph_in_cell_native(0, para, control, 0, cell_para - 1, end, None)
                    .unwrap();
            }
            core.insert_text_in_cell_native(0, para, control, 0, cell_para, 0, text)
                .unwrap();
        }
        let middle = [(control, 0, 1)];
        let (other, _) = ids(&core
            .insert_memo_by_path(0, para, &middle, 0, 2, "검사", "다른")
            .unwrap());
        let (reply, _) = ids(&core.insert_memo_reply_json_native(other, &memo("답글")).unwrap());
        assert_eq!(core.document().memo_parents, vec![(reply, other)]);
        let end_of_first = "첫 칸 문단".chars().count();
        core.delete_range_native(0, 0, end_of_first, 2, 0, Some((para, control, 0)))
            .unwrap();
        assert!(parents(&core).is_empty(), "전제: 메모 문단과 함께 메모 둘이 사라진다");
        assert_eq!(core.document().memo_parents, vec![(reply, other)], "전제: 낡은 관계가 남는다");
        let path = [(control, 0, 0)];
        let (first, _) = ids(&core
            .insert_memo_by_path(0, para, &path, 0, 2, "검사", "새 메모")
            .unwrap());
        let (second, _) = ids(&core
            .insert_memo_by_path(0, para, &path, 3, 4, "검사", "또 새 메모")
            .unwrap());
        assert_eq!((first, second), (other, reply), "전제: 사라진 id 를 다시 받는다");
        assert_eq!(
            parents(&core),
            vec![(first as u64, None), (second as u64, None)],
            "칸 안에서 따로 단 새 메모 둘은 서로 답글이 아니다"
        );
        assert!(live_links(core.document()).is_empty());
    }

    #[test]
    fn new_memo_keeps_live_reply_links_when_memo_numbers_and_field_ids_differ() {
        // 관계는 필드 id 로 적힌다. 메모 번호("index")는 누름틀 같은 다른 필드가 있으면 필드 id 와 달라진다.
        let mut core = blank();
        core.insert_text_native(0, 0, 0, "이름:  끝").unwrap();
        core.insert_click_here_field_at(0, 0, 4, "이름", "", "name", true)
            .unwrap();
        let end = core.document().sections[0].paragraphs[0].text.chars().count();
        core.split_paragraph_native(0, 0, end, None).unwrap();
        core.insert_text_native(0, 1, 0, "메모를 달 글과 또 다른 글").unwrap();
        let (parent, parent_number) =
            ids(&core.insert_memo_json_native(0, 1, 0, 2, &memo("부모")).unwrap());
        let (reply, reply_number) =
            ids(&core.insert_memo_reply_json_native(parent, &memo("답글")).unwrap());
        assert_ne!(parent, parent_number, "전제: 메모의 필드 id 와 번호가 다르다");
        assert_eq!(core.document().memo_parents, vec![(reply, parent)]);
        let (_, next_number) =
            ids(&core.insert_memo_json_native(0, 1, 6, 8, &memo("새 메모")).unwrap());
        assert_eq!(
            (next_number, reply_number + 1),
            (reply, next_number),
            "전제: 새 메모의 번호가 살아 있는 답글의 필드 id 와 같다"
        );
        assert_eq!(
            live_links(core.document()),
            vec![(reply, parent)],
            "살아 있는 답글 관계는 그대로"
        );
    }

    #[test]
    fn failed_memo_insertion_keeps_the_stale_reply_link_untouched() {
        // 관계는 메모를 실제로 넣은 뒤에만 지운다 — 거절된 넣기는 관계를 바꾸지 않는다.
        let mut core = doc_with_stale_reply_link();
        let len = core.document().sections[0].paragraphs[1].text.chars().count();
        assert!(core
            .insert_memo_json_native(0, 1, 0, len + 5, &memo("범위 밖"))
            .is_err());
        assert_eq!(core.document().memo_parents, vec![(3, 2)]);
        assert_eq!(parents(&core), vec![(1, None)]);
    }
}

// ── #9292 (0adeca439f, ba76940d0) #9211 머리말 영역 밖으로 넘친 머리말 표 ─────────────
// 업스트림 tests/cases/header_table_overflow_hit.rs(HwpDocument → DocumentCore).

/// 머리말에 6×2 표를 넣고 마지막 칸에 "AB"를 넣은 문서.
fn doc_with_tall_header_table() -> DocumentCore {
    let (mut doc, host, hf) = doc_with_header();
    let created = json(
        &doc.create_table_in_cell_by_path_native(0, host, &[(hf, 0, 0)], 0, 6, 2, None, None, false)
            .unwrap(),
    );
    let mut cell: Vec<(usize, usize, usize)> = created["cellPath"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| {
            let at = |k: &str| e[k].as_u64().unwrap() as usize;
            (at("controlIndex"), at("cellIndex"), at("cellParaIndex"))
        })
        .collect();
    let last = cell.last_mut().unwrap();
    *last = (last.0, 11, 0);
    doc.insert_text_in_cell_by_path(0, host, &cell, 0, "AB").unwrap();
    doc
}

#[test]
fn overflowing_header_table_cell_is_a_header_hit_not_a_body_cell() {
    let doc = doc_with_tall_header_table();
    let tree = doc.build_page_tree_cached(0).unwrap();
    let run = find_run(&tree.root, &|t| t.contains("AB")).expect("글자 런");
    let (x, y) = (
        run.bbox.x + run.bbox.width / 2.0,
        run.bbox.y + run.bbox.height / 2.0,
    );
    let info = json(&doc.get_page_info_native(0).unwrap());
    let area = &info["headerArea"];
    let bottom = area["y"].as_f64().unwrap() + area["height"].as_f64().unwrap();
    assert!(y > bottom, "마지막 칸 {y} 이 머리말 영역 아래 끝 {bottom} 을 넘는다");

    // 넘친 칸도 머리말이다.
    let hf = json(&doc.hit_test_header_footer_native(0, x, y).unwrap());
    assert_eq!(hf["hit"], true, "{hf}");
    assert_eq!(hf["isHeader"], true, "{hf}");

    // 본문 히트는 머리말 표 칸을 본문 표 주소로 주지 않는다.
    let body = json(&doc.hit_test_native(0, x, y).unwrap());
    assert!(
        body.get("parentParaIndex").is_none() && body.get("cellPath").is_none(),
        "본문 히트가 머리말 표 칸을 줬다: {body}"
    );

    // 본문 한가운데는 여전히 머리말이 아니다.
    let mid = info["height"].as_f64().unwrap() / 2.0;
    let miss = json(&doc.hit_test_header_footer_native(0, x, mid).unwrap());
    assert_eq!(miss["hit"], false, "{miss}");
}

/// [hwpx-cowork] 정상 대조군: 머리말 영역 안의 머리말 글과 본문 글은 고침 전과 같다.
#[test]
fn header_area_and_body_hits_are_unchanged_without_overflow() {
    let (mut doc, _, _) = doc_with_header();
    doc.insert_text_in_header_footer_native(0, true, 0, 0, 0, "HEAD").unwrap();
    doc.insert_text_native(0, 0, 0, "BODYTEXT").unwrap();
    let tree = doc.build_page_tree_cached(0).unwrap();
    let center = |text: &str| {
        let run = find_run(&tree.root, &|t| t.contains(text)).expect("글자 런");
        (
            run.bbox.x + run.bbox.width / 2.0,
            run.bbox.y + run.bbox.height / 2.0,
        )
    };
    let (hx, hy) = center("HEAD");
    let hit = json(&doc.hit_test_header_footer_native(0, hx, hy).unwrap());
    assert_eq!((hit["hit"].clone(), hit["isHeader"].clone()), (jv!(true), jv!(true)), "{hit}");
    let (bx, by) = center("BODYTEXT");
    let miss = json(&doc.hit_test_header_footer_native(0, bx, by).unwrap());
    assert_eq!(miss["hit"], false, "{miss}");
    let body = json(&doc.hit_test_native(0, bx, by).unwrap());
    assert_eq!(body["paragraphIndex"], 0, "{body}");
}

// ── #9376 (9ee9a5b0b1) 구역 시작 번호를 바꾸면 캡션 번호를 다시 매긴다 ────────────────
// 업스트림 tests/cases/section_settings_hancom.rs::section_object_start_numbers_renumber_captions_on_edit
// — 업스트림 시험지(two-sections.hwpx)는 작업 나무에 없어 구역 둘짜리 합성 문서로 같은 계약을 본다.

/// 문서 차례의 표 캡션 번호(본문 표만).
fn table_caption_numbers(core: &DocumentCore) -> Vec<u16> {
    use crate::model::control::AutoNumberType;
    let mut out = Vec::new();
    for section in &core.document().sections {
        for para in &section.paragraphs {
            for control in &para.controls {
                let Control::Table(table) = control else { continue };
                let Some(caption) = &table.caption else { continue };
                for cp in &caption.paragraphs {
                    for c in &cp.controls {
                        if let Control::AutoNumber(an) = c {
                            if an.number_type == AutoNumberType::Table {
                                out.push(an.assigned_number);
                            }
                        }
                    }
                }
            }
        }
    }
    out
}

fn two_sections_with_captioned_tables() -> DocumentCore {
    let mut core = blank();
    core.insert_text_native(0, 0, 0, "첫 구역 둘째 구역").unwrap();
    core.split_section_native(0, 0, 5).unwrap();
    assert_eq!(core.document().sections.len(), 2, "전제: 구역 둘");
    for section in [1, 0] {
        for _ in 0..2 {
            let created = json(&core.create_table_native(section, 0, 0, 1, 1).unwrap());
            let para = created["paraIdx"].as_u64().unwrap() as usize;
            let control = created["controlIdx"].as_u64().unwrap() as usize;
            core.set_table_properties_native(
                section,
                para,
                control,
                r#"{"hasCaption":true,"captionDirection":3}"#,
            )
            .unwrap();
        }
    }
    core
}

#[test]
fn section_object_start_numbers_renumber_captions_on_edit() {
    let source = two_sections_with_captioned_tables();
    let hwpx = DocumentCore::from_bytes(&source.export_hwpx_native().unwrap()).unwrap();
    let hwp = DocumentCore::from_bytes(&source.export_hwp_native().unwrap()).unwrap();
    for (name, mut core) in [("편집 문서", source), ("HWPX", hwpx), ("HWP", hwp)] {
        assert_eq!(table_caption_numbers(&core), vec![1, 2, 3, 4], "{name}: 전제");
        // 한컴 12.30: 구역의 표 시작 번호 7 은 그 구역 첫 표를 표 7 로 매기고 뒤 표는 잇는다.
        core.set_section_def_native(1, r#"{"tableNum":7}"#).unwrap();
        assert_eq!(table_caption_numbers(&core), vec![1, 2, 7, 8], "{name}");
        core.set_section_def_all_native(r#"{"tableNum":0}"#).unwrap();
        assert_eq!(table_caption_numbers(&core), vec![1, 2, 3, 4], "{name}: 시작 번호 지움");
        core.set_section_def_native(0, r#"{"tableNum":3}"#).unwrap();
        assert_eq!(table_caption_numbers(&core), vec![3, 4, 5, 6], "{name}: 앞 구역에 이어");
    }
}

/// [hwpx-cowork] 반례: 시작 번호가 아닌 구역 설정(여백 등)만 바꾸면 번호를 다시 매기지 않는다.
#[test]
fn section_def_without_object_start_numbers_keeps_caption_numbers() {
    let mut core = two_sections_with_captioned_tables();
    // 저장된 번호가 문서 셈과 다르게 남은 상태를 만들어, 다시 매기면 드러나게 한다.
    if let Some(Control::Table(table)) = core.document_mut().sections[1]
        .paragraphs
        .iter_mut()
        .flat_map(|p| p.controls.iter_mut())
        .find(|c| matches!(c, Control::Table(t) if t.caption.is_some()))
    {
        for cp in &mut table.caption.as_mut().unwrap().paragraphs {
            for c in &mut cp.controls {
                if let Control::AutoNumber(an) = c {
                    an.assigned_number = 42;
                }
            }
        }
    }
    let before = table_caption_numbers(&core);
    assert!(before.contains(&42), "전제: {before:?}");
    core.set_section_def_native(1, r#"{"hideHeader":true}"#).unwrap();
    assert_eq!(table_caption_numbers(&core), before);
}

// ── #9376 (9ee9a5b0b1) 연결선 다시 잇기 — 끝점이 바뀐 연결선만 ───────────────────────
// 업스트림 tests/cases/connector_midpoint.rs 의 unrelated_connector_update_keeps_a_moved_midpoint·
// moving_a_connected_shape_reroutes_the_connector(가운데 점 옮기기 API 는 우리 판에 없어 그 줄만 뺐다).
mod connectors {
    use super::{blank, json};
    use crate::document_core::DocumentCore;
    use crate::model::control::Control;
    use crate::model::shape::{ConnectorData, LineShape, ShapeObject};

    /// 위·가운데·아래 사각형과, 위 사각형 오른쪽(1)에서 가운데 사각형 `end_index` 연결점으로 잇는 연결선.
    fn connected(kind: &str, end_index: u32) -> (DocumentCore, usize, usize, Vec<u32>) {
        let mut doc = blank();
        let mut ids = Vec::new();
        for (x, y) in [(5000, 5000), (30000, 22000), (5000, 40000)] {
            let made = json(
                &doc.create_shape_control_native(
                    0, 0, 0, 6000, 4500, x, y, false, "InFrontOfText", "rectangle", false, false,
                    &[],
                )
                .unwrap(),
            );
            let (para, ctrl) = (
                made["paraIdx"].as_u64().unwrap() as usize,
                made["controlIdx"].as_u64().unwrap() as usize,
            );
            let Control::Shape(shape) = &doc.document().sections[0].paragraphs[para].controls[ctrl]
            else {
                panic!("사각형이 아니다");
            };
            ids.push(shape.drawing().unwrap().inst_id);
        }
        let made = json(
            &doc.create_shape_control_native(
                0, 0, 0, 19000, 17000, 11000, 7250, false, "InFrontOfText", kind, false, false,
                &[],
            )
            .unwrap(),
        );
        let (para, ctrl) = (
            made["paraIdx"].as_u64().unwrap() as usize,
            made["controlIdx"].as_u64().unwrap() as usize,
        );
        doc.update_connector_subject_ids(0, para, ctrl, ids[0], 1, ids[1], end_index);
        doc.recalculate_connector_routing(0, para, ctrl, 1, end_index);
        doc.update_connectors_in_section(0);
        (doc, para, ctrl, ids)
    }

    fn line(core: &DocumentCore, para: usize, ctrl: usize) -> &LineShape {
        let Control::Shape(shape) = &core.document().sections[0].paragraphs[para].controls[ctrl]
        else {
            panic!("연결선이 아니다");
        };
        let ShapeObject::Line(line) = shape.as_ref() else {
            panic!("연결선이 아니다");
        };
        line
    }

    fn line_mut(core: &mut DocumentCore, para: usize, ctrl: usize) -> &mut LineShape {
        let Control::Shape(shape) =
            &mut core.document_mut().sections[0].paragraphs[para].controls[ctrl]
        else {
            panic!("연결선이 아니다");
        };
        let ShapeObject::Line(line) = shape.as_mut() else {
            panic!("연결선이 아니다");
        };
        line
    }

    fn connector(core: &DocumentCore, para: usize, ctrl: usize) -> (ConnectorData, [u32; 4]) {
        let line = line(core, para, ctrl);
        let c = &line.common;
        (
            line.connector.clone().expect("연결 정보가 없다"),
            [c.horizontal_offset, c.vertical_offset, c.width, c.height],
        )
    }

    fn inner(conn: &ConnectorData) -> Vec<(i32, i32)> {
        conn.control_points[1..3].iter().map(|p| (p.x, p.y)).collect()
    }

    #[test]
    fn unrelated_connector_update_keeps_a_moved_midpoint() {
        // 한/글 저장본처럼 가운데 점을 옮긴 연결선은, 이은 도형이 그대로면 연결선 갱신 뒤에도 그 자리에 있다.
        let (mut doc, para, ctrl, _) = connected("connector-stroke", 3);
        for point in &mut line_mut(&mut doc, para, ctrl)
            .connector
            .as_mut()
            .unwrap()
            .control_points[1..3]
        {
            point.x += 5000;
        }
        let moved = inner(&connector(&doc, para, ctrl).0);
        let mut reopened = DocumentCore::from_bytes(&doc.export_hwp_native().unwrap()).unwrap();
        reopened.update_connectors_in_section(0);
        assert_eq!(inner(&connector(&reopened, para, ctrl).0), moved);
    }

    /// [hwpx-cowork] 같은 세션에서도: 끝점이 그대로인 연결선은 제어점·원본 그리기 정보(raw_rendering)를 지킨다.
    #[test]
    fn unchanged_connector_keeps_control_points_and_raw_rendering() {
        let (mut doc, para, ctrl, _) = connected("connector-arc", 3);
        {
            let line = line_mut(&mut doc, para, ctrl);
            for point in &mut line.connector.as_mut().unwrap().control_points[1..3] {
                point.y += 700;
            }
            line.drawing.shape_attr.raw_rendering = vec![1, 2, 3, 4];
        }
        let before = format!("{:?}", line(&doc, para, ctrl));
        doc.update_connectors_in_section(0);
        assert_eq!(format!("{:?}", line(&doc, para, ctrl)), before);
    }

    #[test]
    fn moving_a_connected_shape_reroutes_the_connector() {
        let (mut doc, para, ctrl, ids) = connected("connector-stroke", 3);
        let (routed, [_, _, width, _]) = connector(&doc, para, ctrl);
        line_mut(&mut doc, para, ctrl).drawing.shape_attr.raw_rendering = vec![9, 9];
        // 가운데 사각형을 오른쪽으로 750 옮기면 끝점이 바뀌어 가운데 선이 새 두 끝점의 가운데로 돌아간다.
        let middle = doc.document_mut().sections[0]
            .paragraphs
            .iter_mut()
            .flat_map(|p| p.controls.iter_mut())
            .find_map(|c| match c {
                Control::Shape(s) if s.drawing().is_some_and(|d| d.inst_id == ids[1]) => Some(s),
                _ => None,
            })
            .expect("가운데 사각형이 없다");
        middle.common_mut().horizontal_offset += 750;
        doc.update_connectors_in_section(0);
        let (rerouted, [_, _, new_width, _]) = connector(&doc, para, ctrl);
        assert_eq!(new_width, width + 750);
        assert_eq!(rerouted.control_points[1].x, (new_width / 2) as i32);
        assert_eq!(rerouted.control_points[1].y, routed.control_points[1].y);
        assert!(
            line(&doc, para, ctrl).drawing.shape_attr.raw_rendering.is_empty(),
            "끝점이 바뀐 연결선은 다시 그린다"
        );
    }
}

// ── #9195 (eb9311d9d6, 595643294) 본문 칸 찾기가 머리말·꼬리말·바탕쪽 표를 건너뛴다 ─────────
// 업스트림 tests/cases/body_cell_lookup_skips_header_table.rs(HwpDocument → DocumentCore). 선택 상자
// (get_selection_rects_in_cell, text_editing.rs) 부분은 이 갈래 파일 밖이라 뺐다.
mod body_cell_lookup {
    use super::json;
    use crate::document_core::DocumentCore;

    #[derive(Debug, Clone, Copy)]
    struct Area {
        y: f64,
        bottom: f64,
    }

    fn boxes(text: &str) -> Vec<Area> {
        json(text)
            .as_array()
            .unwrap()
            .iter()
            .map(|b| {
                let y = b["y"].as_f64().unwrap();
                Area {
                    y,
                    bottom: y + b["h"].as_f64().unwrap(),
                }
            })
            .collect()
    }

    fn inside(y: f64, area: Area) {
        assert!(y >= area.y - 0.5 && y <= area.bottom + 0.5, "{y} 은 {area:?} 안");
    }

    fn path_json(path: &[(usize, usize, usize)]) -> String {
        serde_json::to_string(
            &path
                .iter()
                .map(|&(c, cell, p)| {
                    serde_json::json!({"controlIndex": c, "cellIndex": cell, "cellParaIndex": p})
                })
                .collect::<Vec<_>>(),
        )
        .unwrap()
    }

    /// 본문 "첫 줄" 뒤 1×2 표와, 같은 문단·컨트롤 번호의 머리말 1×2 표. 두 표의 둘째 칸에는 1×1 표가 있다.
    fn doc_with_same_address_tables() -> (DocumentCore, usize, usize, usize, usize) {
        let mut doc = super::blank();
        doc.insert_text_native(0, 0, 0, "첫 줄").unwrap();
        let created = json(&doc.create_table_native(0, 0, 3, 1, 2).unwrap());
        let para = created["paraIdx"].as_u64().unwrap() as usize;
        let control = created["controlIdx"].as_u64().unwrap_or(0) as usize;
        doc.insert_text_in_cell_native(0, para, control, 0, 0, 0, "bp").unwrap();
        doc.create_table_in_cell_by_path_native(0, para, &[(control, 1, 0)], 0, 1, 1, None, None, false)
            .unwrap();

        doc.create_header_footer_native(0, true, 0).unwrap();
        let info = json(&doc.get_header_footer_native(0, true, 0).unwrap());
        let host = info["paraIndex"].as_u64().unwrap() as usize;
        let hf = info["controlIndex"].as_u64().unwrap() as usize;
        for _ in 0..para {
            doc.split_paragraph_in_header_footer_native(0, true, 0, 0, 0, None).unwrap();
        }
        let header = json(
            &doc.create_table_in_cell_by_path_native(
                0,
                host,
                &[(hf, 0, para)],
                0,
                1,
                2,
                None,
                None,
                false,
            )
            .unwrap(),
        );
        // 머리말 표도 같은 문단·컨트롤 번호다.
        assert_eq!(header["cellPath"][1]["controlIndex"].as_u64(), Some(control as u64));
        let cell = |index: usize| vec![(hf, 0, para), (control, index, 0)];
        doc.insert_text_in_cell_by_path(0, host, &cell(0), 0, "hp").unwrap();
        doc.create_table_in_cell_by_path_native(0, host, &cell(1), 0, 1, 1, None, None, false)
            .unwrap();
        (doc, para, control, host, hf)
    }

    /// 머리말 경로 캐럿 줄의 (위, 아래). 머리말 경로 조회는 그 머리말 노드 안에서만 찾는다.
    fn header_caret(doc: &DocumentCore, para: usize, control: usize, host: usize, hf: usize) -> Area {
        let caret = json(
            &doc.get_cursor_rect_by_path_native(
                0,
                host,
                &path_json(&[(hf, 0, para), (control, 0, 0)]),
                1,
            )
            .unwrap(),
        );
        let y = caret["y"].as_f64().unwrap();
        Area {
            y,
            bottom: y + caret["height"].as_f64().unwrap(),
        }
    }

    #[test]
    fn body_cell_caret_and_boxes_stay_in_body_table() {
        let (doc, para, control, host, hf) = doc_with_same_address_tables();
        let header = header_caret(&doc, para, control, host, hf);
        let body = boxes(&doc.get_table_cell_bboxes_from_page(0, para, control, 0).unwrap());
        assert_eq!(body.len(), 2, "본문 표 칸 둘");
        // 본문 표 칸은 머리말 표 아래에 있다.
        for cell in &body {
            assert!(cell.y >= header.bottom, "본문 칸 {cell:?} / 머리말 {header:?}");
        }

        let caret = json(
            &doc.get_cursor_rect_in_cell_native(0, para, control, 0, 0, 1)
                .unwrap(),
        );
        inside(caret["y"].as_f64().unwrap(), body[0]);

        // 둘째 칸의 1×1 표 칸(깊이 2)도 본문 표에서 찾는다.
        let nested = json(
            &doc.get_cursor_rect_by_path_native(0, para, &path_json(&[(control, 1, 0), (0, 0, 0)]), 0)
                .unwrap(),
        );
        inside(nested["y"].as_f64().unwrap(), body[1]);
        let nested_boxes = boxes(
            &doc.get_table_cell_bboxes_by_path_native(
                0,
                para,
                &path_json(&[(control, 1, 0), (0, 0, 0)]),
            )
            .unwrap(),
        );
        assert_eq!(nested_boxes.len(), 1);
        inside(nested_boxes[0].y, body[1]);
    }

    #[test]
    fn header_cell_caret_stays_in_header_table() {
        let (doc, para, control, host, hf) = doc_with_same_address_tables();
        let header = header_caret(&doc, para, control, host, hf);
        let body = boxes(&doc.get_table_cell_bboxes_from_page(0, para, control, 0).unwrap());
        // 머리말 칸 캐럿은 본문 표 위, 머리말에 있다.
        assert!(header.bottom <= body[0].y, "머리말 {header:?} / 본문 {body:?}");
    }
}
