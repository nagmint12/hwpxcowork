//! [hwpx-cowork] 2026-12-07 upstream rhwp v0.9.2 에서 옮긴 고침의 시험(render 갈래).
//! 꼴은 upstream_092_tests.rs 머리말을 따른다 — 업스트림 `tests/cases/*.rs` 의 기대값을
//! lib 시험으로 옮기고(Cargo.toml `[[test]]` 대상은 늘리지 않는다), 2MB 넘는 업스트림 표본은
//! 같은 조건의 합성 문서로 대신한다. 옮긴 목록·전후 결과는
//! `artifacts/rhwp-092-port-20261207/PORT-LOG-render.md`.

#[allow(unused_imports)]
use crate::document_core::DocumentCore;
use crate::model::control::Control;
use crate::renderer::render_tree::{BoundingBox, NodeId, RenderNode, RenderNodeType};
#[allow(unused_imports)]
use serde_json::Value;

fn sample(name: &str) -> Vec<u8> {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("samples/hwpx/upstream-092")
        .join(name);
    std::fs::read(&path)
        .unwrap_or_else(|error| panic!("표본 {} 읽기 실패: {error}", path.display()))
}

// ── #9929 쪽을 넘긴 문단 조각의 글자처럼 그림(인라인 로고) 중복 ─────────────────────
// 업스트림 tests/cases/issue_6737_inline_tac_table_own_line_axis.rs 의 #9929 부분 그대로.
// 표본 samples/issue6737/156487948-marine-pollution-law.hwp(57,344 바이트,
// SHA-256 a1eb5fc5…) 를 samples/hwpx/upstream-092/ 에 그대로 옮겼다.
fn collect_logos<'a>(
    node: &'a RenderNode,
    parent_line: Option<NodeId>,
    logos: &mut Vec<(usize, Option<NodeId>, &'a RenderNode)>,
) {
    if let RenderNodeType::Image(image) = &node.node_type {
        let control = image.control_index.filter(|control| {
            matches!(control, 2 | 3)
                && image.section_index == Some(0)
                && image.para_index == Some(0)
                && image.cell_context.is_none()
        });
        if let Some(control) = control {
            logos.push((control, parent_line, node));
        }
    }
    let line = matches!(&node.node_type, RenderNodeType::TextLine(_)).then_some(node.id);
    for child in &node.children {
        collect_logos(child, line, logos);
    }
}

#[test]
fn partial_paragraph_draws_each_inline_logo_once() {
    let core = DocumentCore::from_bytes(&sample("156487948-marine-pollution-law.hwp"))
        .expect("문서 로드");
    let first_page = core.build_page_render_tree(0).expect("1쪽 render tree");
    let mut logos = Vec::new();
    collect_logos(&first_page.root, None, &mut logos);
    logos.sort_by_key(|&(control, _, _)| control);
    let [(2, Some(left_line), left), (3, Some(right_line), right)] = logos.as_slice() else {
        let locations: Vec<_> = logos
            .iter()
            .map(|(control, line, node)| (control, line, node.bbox.x, node.bbox.y))
            .collect();
        panic!("두 로고가 1쪽 글줄에 각각 한 번 있어야 한다: {locations:?}");
    };
    assert_eq!(left_line, right_line, "두 로고의 저장 줄이 같다");
    assert!(
        left.bbox.x + left.bbox.width < right.bbox.x,
        "두 로고의 순서와 간격"
    );

    for page in 1..core.page_count() {
        let later_page = core
            .build_page_render_tree(page)
            .expect("후속 쪽 render tree");
        let mut later_logos = Vec::new();
        collect_logos(&later_page.root, None, &mut later_logos);
        assert!(later_logos.is_empty(), "로고가 후속 쪽에 중복됐다");
    }
}

// ── #9318 쪽을 넘긴 표 조각의 cellzone 배경 ────────────────────────────────
// 업스트림 tests/cases/issue_886_cellzone_fill_and_display_alias.rs 의
// `issue_886_partial_table_paints_cellzone_fill` 검사(포함·차례·이어받은 조각)를 옮긴다.
// 업스트림 표본(14.6MB HWP)은 쓰지 않고, 같은 조건 — 쪽을 넘기는 표, 칸 자신은 채우기가 없고
// cellzone 만 면색을 줌 — 을 빈 문서에 합성한다. 한컴 2022 Print 근거는 업스트림 PR #9318.
const ZONE_FILL: u32 = 0x00BF_FAFA; // ColorRef(BGR) — 업스트림 표본의 #FAFABF

/// 빈 문서에 `rows`×2 표를 넣고, 면색만 있는 BorderFill 을 더해 `zone_rows` 행마다
/// (행, 0)~(행, 1) cellzone 을 건다. (core, 표 문단 번호, zone 면색 BorderFill id).
fn doc_with_zoned_table(rows: u16, zone_rows: &[u16]) -> (DocumentCore, usize) {
    use crate::model::style::{Fill, FillType, SolidFill};
    use crate::model::table::TableZone;
    let mut core = DocumentCore::new_empty();
    core.create_blank_document_native().unwrap();
    core.create_table_native(0, 0, 0, rows, 2).unwrap();
    let mut document = core.document().clone();
    let mut zone_bf = document.doc_info.border_fills[0].clone();
    zone_bf.raw_data = None;
    zone_bf.fill = Fill {
        fill_type: FillType::Solid,
        solid: Some(SolidFill {
            background_color: ZONE_FILL,
            pattern_color: 0,
            pattern_type: 0,
        }),
        ..Default::default()
    };
    document.doc_info.border_fills.push(zone_bf);
    let zone_bf_id = document.doc_info.border_fills.len() as u16;
    let para_index = document.sections[0]
        .paragraphs
        .iter()
        .position(|p| p.controls.iter().any(|c| matches!(c, Control::Table(_))))
        .expect("표 문단");
    let table = document.sections[0].paragraphs[para_index]
        .controls
        .iter_mut()
        .find_map(|c| match c {
            Control::Table(t) => Some(t.as_mut()),
            _ => None,
        })
        .unwrap();
    // 새 표의 기본 쪽 나눔은 '나누지 않음'이라 쪽을 넘기지 않는다. 표본처럼 쪽을 넘겨
    // 조각이 생기게 '셀 단위로 나눔'을 준다(빈 한 줄 칸은 행 안에서 갈리지 않는다).
    table.page_break = crate::model::table::TablePageBreak::CellBreak;
    // 표본의 전제: zone 칸 자신의 BorderFill 에는 면색이 없다.
    for cell in &table.cells {
        let own = &document.doc_info.border_fills[usize::from(cell.border_fill_id) - 1];
        assert!(own.fill.solid.is_none() || own.fill.fill_type != FillType::Solid);
    }
    table.zones = zone_rows
        .iter()
        .map(|&row| TableZone {
            start_col: 0,
            start_row: row,
            end_col: 1,
            end_row: row,
            border_fill_id: zone_bf_id,
        })
        .collect();
    core.set_document(document);
    (core, para_index)
}

/// 이 표(구역 0·문단)의 표 노드들.
fn table_nodes(node: &RenderNode, para: usize) -> Vec<&RenderNode> {
    let mut out = Vec::new();
    if let RenderNodeType::Table(t) = &node.node_type {
        if t.section_index == Some(0) && t.para_index == Some(para) && t.cell_context.is_none() {
            out.push(node);
        }
    }
    for child in &node.children {
        out.extend(table_nodes(child, para));
    }
    out
}

fn covers(outer: &BoundingBox, inner: &BoundingBox) -> bool {
    outer.x <= inner.x + 0.5
        && outer.y <= inner.y + 0.5
        && outer.x + outer.width >= inner.x + inner.width - 0.5
        && outer.y + outer.height >= inner.y + inner.height - 0.5
}

fn is_zone_fill(node: &RenderNode) -> bool {
    matches!(&node.node_type, RenderNodeType::Rectangle(rect)
        if rect.style.fill_color == Some(ZONE_FILL))
}

/// 쪽마다 (쪽, 그 쪽 표 조각) 을 모은다.
fn fragments(core: &DocumentCore, para: usize) -> Vec<(u32, RenderNode)> {
    let mut out = Vec::new();
    for page in 0..core.page_count() {
        let tree = core.build_page_render_tree(page).expect("render tree");
        for node in table_nodes(&tree.root, para) {
            out.push((page, node.clone()));
        }
    }
    out
}

/// zone 행 칸마다 그 칸을 덮는 zone 면색 사각형이 칸보다 먼저(아래에) 있고 칸 밖으로
/// 넘치지 않는지 본다. 검사한 (쪽, 행) 목록과 쪽마다의 zone 면색 사각형 수를 돌려준다.
fn check_zone_cells(
    frags: &[(u32, RenderNode)],
    zone_rows: &[u16],
) -> (Vec<(u32, u16)>, Vec<usize>) {
    let mut checked = Vec::new();
    let mut fill_counts = Vec::new();
    for (page, node) in frags {
        fill_counts.push(node.children.iter().filter(|c| is_zone_fill(c)).count());
        for (cell_index, cell) in node.children.iter().enumerate() {
            let RenderNodeType::TableCell(meta) = &cell.node_type else {
                continue;
            };
            if !zone_rows.contains(&meta.row) {
                continue;
            }
            let fill = node
                .children
                .iter()
                .enumerate()
                .find(|(_, child)| is_zone_fill(child) && covers(&child.bbox, &cell.bbox));
            let Some((fill_index, fill)) = fill else {
                panic!(
                    "{}쪽 zone 칸 (행 {}, 열 {}) {:?} 을 덮는 zone 면색 사각형이 없다",
                    page + 1,
                    meta.row,
                    meta.col,
                    cell.bbox
                );
            };
            assert!(fill_index < cell_index, "zone 배경이 칸보다 먼저(아래에) 칠해진다");
            // zone 은 한 행 두 칸 전체다 — 사각형의 세로는 그 칸과 같다.
            assert!(
                (fill.bbox.y - cell.bbox.y).abs() <= 0.5
                    && (fill.bbox.height - cell.bbox.height).abs() <= 0.5,
                "zone 배경 {:?} 의 세로가 zone 칸 {:?} 과 같다",
                fill.bbox,
                cell.bbox
            );
            checked.push((*page, meta.row));
        }
    }
    (checked, fill_counts)
}

#[test]
fn split_table_fragment_paints_cellzone_fill() {
    // 80행 표는 A4 한 쪽(본문 약 930px)에 들어가지 않아 둘 이상의 조각이 된다.
    let zone_rows = [2u16, 70];
    let (core, para) = doc_with_zoned_table(80, &zone_rows);
    let frags = fragments(&core, para);
    assert!(frags.len() >= 2, "표가 쪽을 넘겨 조각으로 나뉘어야 시험이 성립한다: {}", frags.len());
    let (checked, fill_counts) = check_zone_cells(&frags, &zone_rows);
    let first_page = frags[0].0;
    // 두 zone 모두 두 칸씩 검사했고, 70행 zone 은 이어받은 조각에 놓인다.
    assert_eq!(checked.len(), 4, "zone 칸 4개를 검사했다: {checked:?}");
    assert!(
        checked.iter().any(|&(page, row)| row == 70 && page > first_page),
        "70행 zone 이 이어받은 조각에 놓인다: {checked:?}"
    );
    // zone 하나는 그 행이 놓인 조각에서 한 번만 칠한다(중복·다른 조각으로 번짐 없음).
    assert_eq!(fill_counts.iter().sum::<usize>(), zone_rows.len(), "{fill_counts:?}");
}

#[test]
fn unsplit_table_cellzone_fill_is_unchanged() {
    // 대조군: 쪽을 넘기지 않는 표는 비분할 경로(table_layout 4-2)가 원래도 칠한다.
    let zone_rows = [1u16];
    let (core, para) = doc_with_zoned_table(3, &zone_rows);
    let frags = fragments(&core, para);
    assert_eq!(frags.len(), 1, "나뉘지 않은 표");
    let (checked, fill_counts) = check_zone_cells(&frags, &zone_rows);
    assert_eq!(checked.len(), 2);
    assert_eq!(fill_counts, vec![1]);
}

// ── #9292 칸·머리말 안 직선 끝점을 경로로 옮기기 ─────────────────────────────
// 업스트림 tests/cases/line_endpoint_by_path.rs 의 `line_endpoints_move_in_a_header` 를 옮기고,
// 같은 API 의 표 칸 경로와 본문 컨트롤을 건드리지 않는지(반례)를 더한다.
fn line_shapes(paragraphs: &[crate::model::paragraph::Paragraph]) -> Vec<&crate::model::shape::ShapeObject> {
    paragraphs
        .iter()
        .flat_map(|p| &p.controls)
        .filter_map(|c| match c {
            Control::Shape(s) => Some(s.as_ref()),
            _ => None,
        })
        .collect()
}

/// 본문 0번 문단에 직선(8000×3000, 오프셋 5000/6000)을 만들어 복사해 두고 (문단, 컨트롤) 을 준다.
fn blank_with_copied_line(core: &mut DocumentCore) -> (usize, usize) {
    core.create_blank_document_native().unwrap();
    let line = core
        .create_shape_control_native(
            0, 0, 0, 8000, 3000, 5000, 6000, false, "InFrontOfText", "line", false, false, &[],
        )
        .unwrap();
    let line: Value = serde_json::from_str(&line).unwrap();
    let (para, ctrl) = (
        line["paraIdx"].as_u64().unwrap() as usize,
        line["controlIdx"].as_u64().unwrap() as usize,
    );
    core.copy_control_native(0, para, &[], ctrl).unwrap();
    (para, ctrl)
}

fn line_of(shape: &crate::model::shape::ShapeObject) -> crate::model::shape::LineShape {
    match shape {
        crate::model::shape::ShapeObject::Line(l) => l.clone(),
        _ => panic!("직선이 아니다"),
    }
}

#[test]
fn line_endpoints_move_in_a_header() {
    // 한컴 12.30은 머리말을 고치며 고른 머리말 직선의 끝점을 끌어 옮긴다.
    let mut doc = DocumentCore::new_empty();
    blank_with_copied_line(&mut doc);
    let header: Value =
        serde_json::from_str(&doc.create_header_footer_native(0, true, 0).unwrap()).unwrap();
    let host = header["paraIndex"].as_u64().unwrap() as usize;
    let header_ctrl = header["controlIndex"].as_u64().unwrap() as usize;
    let pasted = doc
        .paste_internal_in_cell_by_path_native(0, host, &[(header_ctrl, 0, 0)], 0)
        .unwrap();
    assert!(pasted.contains("\"ok\":true"), "{pasted}");
    let path = format!(r#"[{{"controlIndex":{header_ctrl},"cellIndex":0,"cellParaIndex":0}}]"#);
    // 끝점을 왼쪽 아래로 끌어 선의 방향을 바꾼다.
    assert_eq!(
        doc.move_line_endpoint_by_path_native(0, host, &path, 0, 9000, 1000, 2000, 5000)
            .unwrap(),
        r#"{"ok":true}"#
    );
    let header_line = |core: &DocumentCore| -> crate::model::shape::LineShape {
        let header = core.document().sections[0]
            .paragraphs
            .iter()
            .flat_map(|p| &p.controls)
            .find_map(|c| match c {
                Control::Header(h) => Some(h),
                _ => None,
            })
            .expect("머리말이 없다");
        line_of(line_shapes(&header.paragraphs)[0])
    };
    let moved = header_line(&doc);
    assert_eq!(
        (
            moved.common.horizontal_offset,
            moved.common.vertical_offset,
            moved.common.width,
            moved.common.height
        ),
        (2000, 1000, 7000, 4000)
    );
    let (start, end) = if moved.started_right_or_bottom {
        (moved.end, moved.start)
    } else {
        (moved.start, moved.end)
    };
    assert_eq!((start.x, start.y, end.x, end.y), (7000, 0, 0, 4000));
    for bytes in [doc.export_hwp_native().unwrap(), doc.export_hwpx_native().unwrap()] {
        let core = DocumentCore::from_bytes(&bytes).unwrap();
        let reopened = header_line(&core);
        assert_eq!((reopened.common.width, reopened.common.height), (7000, 4000));
        // 같은 형식으로 다시 저장해 열어도 그대로다.
        let resaved = if bytes.starts_with(b"PK") {
            core.export_hwpx_native()
        } else {
            core.export_hwp_native()
        }
        .unwrap();
        let again = header_line(&DocumentCore::from_bytes(&resaved).unwrap());
        assert_eq!((again.common.width, again.common.height), (7000, 4000));
    }
    // 본문 경로가 아닌 개체는 직선이어야 한다.
    assert!(doc
        .move_line_endpoint_by_path_native(0, host, &path, 9, 0, 0, 1, 1)
        .is_err());
}

#[test]
fn line_endpoints_move_in_a_table_cell_and_leave_the_body_line() {
    // 표 칸 경로(편집기가 고친 쓰임새)와 반례: 본문의 원래 직선은 그대로, 빈 경로는 거절.
    let mut doc = DocumentCore::new_empty();
    blank_with_copied_line(&mut doc);
    // 표를 넣으면 본문 문단 번호가 바뀔 수 있으므로 본문 직속 직선은 훑어서 찾는다.
    let body_lines = |core: &DocumentCore| -> Vec<(i64, i64, u32, u32)> {
        line_shapes(&core.document().sections[0].paragraphs)
            .into_iter()
            .map(|s| {
                let l = line_of(s);
                (
                    i64::from(l.common.horizontal_offset),
                    i64::from(l.common.vertical_offset),
                    l.common.width,
                    l.common.height,
                )
            })
            .collect()
    };
    let body_before = body_lines(&doc);
    assert_eq!(body_before.len(), 1, "본문 직선 하나");
    let table: Value =
        serde_json::from_str(&doc.create_table_native(0, 0, 0, 2, 2).unwrap()).unwrap();
    let table_para = table["paraIdx"].as_u64().unwrap() as usize;
    let table_ctrl = table["controlIdx"].as_u64().unwrap() as usize;
    let pasted = doc
        .paste_internal_in_cell_by_path_native(0, table_para, &[(table_ctrl, 3, 0)], 0)
        .unwrap();
    assert!(pasted.contains("\"ok\":true"), "{pasted}");
    // 짧은 꼴 열쇠(controlIdx…)도 받는다 — 편집기의 CellPathLike 두 꼴.
    let path = format!(r#"[{{"controlIdx":{table_ctrl},"cellIdx":3,"cellParaIdx":0}}]"#);
    let cell_line_ctrl = doc.document().sections[0].paragraphs[table_para].controls[table_ctrl]
        .clone();
    let Control::Table(t) = cell_line_ctrl else { panic!("표가 아니다") };
    let inner = t.cells[3].paragraphs[0]
        .controls
        .iter()
        .position(|c| matches!(c, Control::Shape(_)))
        .expect("칸 안 직선");
    assert_eq!(
        doc.move_line_endpoint_by_path_native(0, table_para, &path, inner, 300, 900, 1500, 100)
            .unwrap(),
        r#"{"ok":true}"#
    );
    let Control::Table(t) = &doc.document().sections[0].paragraphs[table_para].controls[table_ctrl]
    else {
        panic!("표가 아니다")
    };
    let moved = line_of(line_shapes(&t.cells[3].paragraphs)[0]);
    assert_eq!(
        (
            moved.common.horizontal_offset,
            moved.common.vertical_offset,
            moved.common.width,
            moved.common.height
        ),
        (300, 100, 1200, 800)
    );
    // 본문 직속 직선은 바뀌지 않는다(경로판이 본문 컨트롤로 새지 않음).
    assert_eq!(body_lines(&doc), body_before);
    // 빈 경로는 본문 API 의 몫이라 거절한다.
    assert!(doc
        .move_line_endpoint_by_path_native(0, table_para, "[]", inner, 0, 0, 1, 1)
        .is_err());
}
